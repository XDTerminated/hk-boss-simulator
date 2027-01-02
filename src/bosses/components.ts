// The C# components only a few fights use (reference/decompiled/*.cs). kit.ts has the common ones.
import { FIXED_DT, type Box, Layer, type Vec2 } from "../engine/physics";
import type { GO } from "../fsm/gameObject";
import { Time } from "../engine/time";
import { hitTaker } from "../fsm/actions";
import { hook, type Fields, type Kit, type ObjNode } from "./kit";

const DEG = Math.PI / 180;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const nameOf = (r: unknown) => (typeof r === "string" ? r.slice(r.indexOf("|") + 1) : "");

/** A component's reference to another component: found by its object's name in this tree. */
function part(go: GO, ref: unknown): GO | null {
  const name = nameOf(ref);
  if (!name) return null;
  const find = (g: GO): GO | null => {
    if (g.name === name) return g;
    for (const c of g.children) {
      const r = find(c);
      if (r) return r;
    }
    return null;
  };
  return find(go);
}

/** StartCoroutine: yields are seconds to wait, 0 = the next frame. */
function script(go: GO) {
  let gen: Generator<number> | null = null, wait = 0;
  const step = () => {
    const g = gen, r = g?.next();
    if (!r || gen !== g) return;
    if (r.done) gen = null;
    else wait = r.value;
  };
  hook(go, "onUpdate", (dt) => gen && (wait -= dt) <= 0 && step());
  hook(go, "onDisable", () => (gen = null));
  return {
    start(g: Generator<number>) {
      gen = g;
      step();
    },
    stop: () => void (gen = null),
  };
}

/** ProjectileSquash / FaceAngle of a flying blob. */
function stretch(go: GO, factor: number, minX: number, maxY: number, scale: number) {
  const { vx, vy } = go.body!, v = Math.hypot(vx, vy) * factor * 0.01;
  go.rot = Math.atan2(vy, vx) / DEG;
  go.sx = Math.max(1 + v, minX) * scale;
  go.sy = Math.min(1 - v, maxY) * scale;
}

const sides = (n: Vec2) => (Math.abs(n.x) < 0.5 ? (n.y >= 0.75 ? 0 : 180) : n.x >= 0.75 ? 270 : 90);

type Handler = (kit: Kit, go: GO, f: Fields, n: ObjNode) => void;

const HANDLERS: Record<string, Handler> = {
  EventRegister(kit, go, f) {
    if (f.subscribedEvent) kit.w.graph.registers.push({ go, event: f.subscribedEvent });
  },

  EnemyKillEventListener(_kit, go, f) {
    if (f.killEvent) go.registerHandlers.push(() => go.health?.Hit({
      source: { x: go.x, y: go.y }, attackType: 1, circleDirection: false, direction: 0, damageDealt: 9999, multiplier: 1, magnitudeMultiplier: 0, ignoreInvulnerable: true,
    }));
  },

  ExtraDamageableProxy(kit, go, f) {
    go.passTo = kit.ids.get(String(f.passTo).split("|")[0]) ?? kit.find(nameOf(f.passTo));
  },

  LineOfSightDetector(kit, go, f) {
    kit.lineOfSight(go, (f.alertRanges as unknown[]).map((r) => part(go, r)));
  },

  /** (Uumuu: its FSM takes the component off while it can be hurt, and puts it back) */
  BounceShroom(_kit, go) {
    go.shroom = true;
    go.messages.set("AddComponent", () => (go.shroom = true));
    go.messages.set("DestroyComponent", () => (go.shroom = false));
  },

  TrackTriggerObjects: (_kit, go) => void (go.triggerEvents = true),

  DeactivateAfterDelay(_kit, go, f) {
    let t = 0, at = { x: 0, y: 0 };
    const home = { x: go.lx, y: go.ly };
    hook(go, "onEnable", () => {
      t = f.time;
      if (!f.stayInPlace) return;
      [go.lx, go.ly] = [home.x, home.y];
      at = { x: go.x, y: go.y };
    });
    hook(go, "onUpdate", (dt) => {
      if (t <= 0) return go.setActive(false);
      t -= dt;
      if (f.stayInPlace) go.setPosition(at.x, at.y);
    });
  },

  DeactivateIfPlayerdataFalse(kit, go, f) {
    hook(go, "onEnable", () => kit.pd.get(f.boolName) || go.setActive(false));
  },

  EndBossSceneTimer(kit, go, f) {
    const s = script(go);
    hook(go, "onEnable", () => s.start((function* () {
      yield f.delay;
      kit.w.graph.ended = true;
    })()));
  },

  // ---- water

  /** The splash's size, and either way round. */
  SplashAnimator(_kit, go, f) {
    hook(go, "onEnable", () => {
      go.sx = go.sy = rnd(f.scaleMin, f.scaleMax);
      if (Math.random() < 0.5) go.sx = -go.sx;
    });
  },

  /** Whatever touches it takes the damage, every physics step it stays in (the water under Flukemarm kills what falls in). */
  DamageEnemies(_kit, go, f) {
    const inside = new Set<GO>(), skip = new Set<number>([Layer.HERO_BOX, Layer.PLAYER, 26, 31]);
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => skip.has(o.layer) || o.tag === "Geo" || inside.add(o));
    go.onTriggerExit.add((o) => inside.delete(o));
    hook(go, "onDisable", () => inside.clear());
    hook(go, "onFixedUpdate", () => {
      for (const o of [...inside]) {
        if (o.destroyed || !o.activeInHierarchy || !o.colliderEnabled) {
          inside.delete(o);
          continue;
        }
        if (f.damageDealt <= 0) continue;
        o.sendEvent("TAKE DAMAGE");
        hitTaker(o, {
          source: go, attackType: f.attackType, circleDirection: !!f.circleDirection, damageDealt: f.damageDealt, direction: f.direction,
          ignoreInvulnerable: !!f.ignoreInvuln, magnitudeMultiplier: f.magnitudeMult, multiplier: 1,
        });
      }
    });
  },

  /** A corpse that falls into the acid: a splash, half a second of sinking, then it fades in a cloud of bubbles. */
  AcidCorpseSplash(kit, go, f) {
    const detector = part(go, f.corpseDetector);
    if (!detector) return;
    detector.triggerEvents = true;
    detector.onTriggerEnter.add((o) => {
      const corpse = o.components.get("Corpse") as { Acid(): void } | undefined;
      if (!corpse) return;
      corpse.Acid();
      kit.fight.sfx(nameOf(f.splashSound.Clip), f.splashSound.Volume, rnd(f.splashSound.PitchMin, f.splashSound.PitchMax), { x: o.x, y: o.y, z: o.z });
      const at = { x: o.x, y: detector.worldBox()?.y1 ?? o.y };
      kit.spawn(nameOf(f.acidSplashPrefab), at, 0, o.z - 0.1);
      kit.spawn(nameOf(f.acidSteamPrefab), at, 0, o.z);
      const clouds = [f.bubCloudPrefab, f.sporeCloudPrefab].map((c) => c && kit.spawn(nameOf(c), at, 0, o.z));
      for (const c of clouds) c?.particles?.burst(0);
      let sink = 0, fade = 0;
      hook(o, "onFixedUpdate", () => {
        if (!o.body || sink > 0.5) return;
        o.body.vx *= 0.1;
        o.body.vy *= 0.1;
        if ((sink += FIXED_DT) > 0.5) o.body.kinematic = true;
      });
      hook(o, "onUpdate", (dt) => {
        if (sink <= 0.5 || fade > 1) return;
        const a = 1 - Math.min(1, fade);
        o.color = [a, a, a, a];
        if ((fade += dt) > 1) for (const c of clouds) c?.particles?.stop?.();
      });
    });
  },

  /** Drops fall off the Knight for 0.4 s after he leaves the water. */
  Dripper(kit, go, f) {
    const s = script(go), hero = kit.fight.hero.body, prefab = (f.spatterPrefab as string).split("|")[1];
    hook(go, "onEnable", () => s.start((function* () {
      yield 0.04;
      for (let t = 0; t <= 0.4; t += 0.025) {
        yield 0.025;
        kit.fling(prefab, { x: hero.x + rnd(-0.5, 0.5), y: hero.y - 0.5 + rnd(-0.8, 0.8) }, 1, 0, 1, 90, 90);
      }
      go.recycle();
    })()));
  },

  // ---- movement

  FaceAngleSimple(_kit, go, f) {
    const face = () => go.body && (go.rot = Math.atan2(go.body.vy, go.body.vx) / DEG + f.angleOffset);
    hook(go, "onEnable", face);
    if (f.everyFrame) hook(go, "onUpdate", face);
  },

  KeepRotation(_kit, go, f) {
    hook(go, "onUpdate", () => (go.rot = f.angle));
  },

  SpinSelf(_kit, go, f) {
    // a random angle, then AddTorque(velocity.x × factor) on the second FixedUpdate
    let steps = 0;
    hook(go, "onEnable", () => steps || (go.rot = Math.floor(rnd(0, 360))));
    hook(go, "onFixedUpdate", () => {
      if (steps++ === 1 && go.body?.rigid?.I) go.angularVelocity += (go.body.vx * f.spinFactor * FIXED_DT) / go.body.rigid.I / DEG;
    });
  },

  HiveKnightStinger(_kit, go, f) {
    const home = { x: go.lx, y: go.ly }, a = f.direction * DEG;
    let t = 0;
    hook(go, "onEnable", () => {
      const p = go.parent;
      go.setPosition((p?.x ?? 0) + home.x * (p?.worldScaleX ?? 1), (p?.y ?? 0) + home.y * (p?.worldScaleY ?? 1));
      t = 2;
    });
    hook(go, "onUpdate", (dt) => {
      go.setVelocity(20 * Math.cos(a), 20 * Math.sin(a));
      if (t > 0) t -= dt;
      else go.setActive(false);
    });
  },

  CycloneDust(_kit, go, f) {
    let on = false;
    hook(go, "onEnable", () => {
      on = false;
      go.particles?.stop?.();
    });
    hook(go, "onUpdate", () => {
      const low = (go.parent?.y ?? 0) < f.dustY;
      if (low === on) return;
      on = low;
      if (on) go.particles?.burst(0);
      else go.particles?.stop?.();
    });
  },

  CorpseBitEnd(_kit, go, f) {
    let t = f.timer as number;
    hook(go, "onUpdate", (dt) => {
      if (t <= 0 || (t -= dt) > 0 || !go.body) return;
      go.body.kinematic = true;
      go.setVelocity(0, 0);
      go.angularVelocity = 0;
      go.bounceFactor = 0;
      go.colliderEnabled = false;
    });
  },

  /** The Knight can't stand on it: whatever touches it is driven down along its sides. */
  SteepSlope(kit, go) {
    const h = kit.fight.hero, shape = go.poly;
    if (go.solidCollider) {
      // (the room's solids are boxes: this one is pushed out of by its real outline instead)
      const c = go.solidCollider;
      go.solidCollider = null;
      kit.a.scene.world.colliders = kit.a.scene.world.colliders.filter((x) => x !== c);
      kit.a.scene.world.invalidate();
      go.box = null;
    }
    const outline = shape ?? kit.solidOutline.get(go);
    if (!outline) return;
    hook(go, "onFixedUpdate", () => {
      go.poly = outline;
      const p = go.worldPoly()!;
      go.poly = null;
      const m = pushOut(h.body.bounds, p);
      if (!m) return;
      h.body.x += m.x;
      h.body.y += m.y;
      h.body.vy = -20;
      h.superDash?.cancel();
    });
  },

  // ---- shots and summons

  BrokenVesselGlob(_kit, go) {
    let t = 0;
    hook(go, "onEnable", () => {
      go.sx = go.sy = 2;
      go.find("Gas Attack")?.particles?.burst(0);
      go.setVelocity(null, -17.5);
      t = 5;
    });
    hook(go, "onUpdate", (dt) => {
      stretch(go, 2, 1, 2, 2);
      if (t >= 0) t -= dt;
      else go.recycle();
    });
    hook(go, "onFixedUpdate", () => go.body && (go.body.vy += 25 * FIXED_DT));
  },

  GrimmballControl(kit, go, f) {
    const s = script(go), flame = part(go, f.ptFlame), smoke = part(go, f.ptSmoke);
    let hit = false, fired = false, life = 0;
    const c = {
      Force: 0, TweenY: 0,
      Fire() {
        if (fired) return;
        fired = true;
        life = 0;
        const dy = c.TweenY + rnd(-0.2, 0.2);
        let t = -1, prev = 0; // (iTween: starts on the next frame)
        kit.w.graph.tweens.push({
          go, type: "move",
          step: () => {
            if (t < 0) {
              t = 0;
              return false;
            }
            const k = Math.min(1, t / 0.7), y = dy * Math.sin((k * Math.PI) / 2);
            go.setPosition(go.x, go.y + y - prev);
            prev = y;
            t += Time.deltaTime;
            return k >= 1;
          },
        });
      },
    };
    const end = () => {
      if (hit) return;
      hit = true;
      fired = false;
      s.start((function* () {
        flame?.particles?.stop?.();
        smoke?.particles?.stop?.();
        go.colliderEnabled = false;
        const from = go.sx;
        for (let t = 0; t < 0.5; t += Time.deltaTime) {
          go.sx = go.sy = from * (1 - t / 0.5);
          go.body!.vx *= 0.85;
          go.body!.vy *= 0.85;
          yield 0;
        }
        go.recycle();
      })());
    };
    go.components.set("GrimmballControl", c);
    hook(go, "onEnable", () => {
      c.Force = c.TweenY = 0;
      hit = fired = false;
      go.colliderEnabled = true;
      flame?.particles?.burst(0);
      smoke?.particles?.burst(0);
      go.sx = go.sy = 1;
    });
    hook(go, "onFixedUpdate", () => {
      if (!fired || !go.body) return;
      go.body.vx += c.Force * FIXED_DT;
      if ((life += FIXED_DT) >= f.maxLifeTime) end();
    });
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => o.layer === Layer.TERRAIN && end());
  },

  FakeBat(kit, go) {
    const grimm = () => kit.find("Grimm Boss") ?? kit.find("Nightmare Grimm Boss") ?? go, s = script(go);
    let state: "asleep" | "dormant" | "in" | "out" = "asleep", turn = 0;
    const face = (d: number, snap: boolean) => {
      if (Math.sign(go.sx) === d || (!snap && turn > 0)) return;
      if (!snap) {
        go.anim?.playFromFrame("Bat TurnToFly", 0);
        turn = 0.5;
      }
      go.setScaleX(Math.abs(go.sx) * d);
    };
    const push = (a: Vec2, max: Vec2) => {
      const b = go.body!;
      b.vx = Math.max(-max.x, Math.min(max.x, b.vx + (a.x / FIXED_DT) * Time.deltaTime));
      b.vy = Math.max(-max.y, Math.min(max.y, b.vy + (a.y / FIXED_DT) * Time.deltaTime));
    };
    function* out(): Generator<number> {
      const g = grimm(), b = go.body!;
      state = "out";
      go.setPosition(g.x, g.y);
      go.meshVisible = true;
      go.anim?.play("Bat Fly");
      let dir: number | null = null;
      for (;;) {
        const d: number = dir ?? Math.floor(rnd(0, 4)), side = d % 2 === 0;
        const a = side
          ? { x: d === 2 ? rnd(-5, -3) : rnd(3, 5), y: -rnd(0.5, 2) }
          : { x: -rnd(1, 4), y: d === 1 ? rnd(2, 3) : rnd(-3, -2) };
        if (side) b.vx *= 0.5;
        else b.vy *= 0.3;
        a.x *= 0.5;
        a.y *= 0.5;
        for (let t = 0.2; t > 0; t -= Time.deltaTime) {
          face(b.vx > 0 ? 1 : -1, false);
          push(a, { x: 15, y: 10 });
          yield 0;
        }
        dir = null;
        for (let t = rnd(0.5, 1.5); dir === null && t > 0; t -= Time.deltaTime) {
          face(b.vx > 0 ? 1 : -1, false);
          push(a, { x: Math.abs(a.x * 10), y: Math.abs(a.y * 10) });
          dir = go.x < 73 ? 0 : go.x > 99 ? 2 : go.y < 8 ? 1 : go.y > 15 ? 3 : null;
          if (dir === null) yield 0;
        }
      }
    }
    function* back(): Generator<number> {
      const g = grimm();
      state = "in";
      face(g.x - go.body!.vx > 0 ? 1 : -1, true);
      go.setVelocity(0, 0);
      for (;;) {
        const dx = g.x - go.x, dy = g.y - go.y, d = Math.hypot(dx, dy), step = 25 * Time.deltaTime;
        if (d <= step) break;
        go.setPosition(go.x + (dx / d) * step, go.y + (dy / d) * step);
        yield 0;
      }
      go.setPosition(g.x, g.y);
      go.anim?.play("Bat End");
      while (go.anim?.playing) yield 0;
      go.meshVisible = false;
      go.setPosition(go.x, -50);
      state = "dormant";
    }
    const size = rnd(0.7, 0.9);
    go.sx = go.sy = size;
    hook(go, "onUpdate", (dt) => (turn -= dt));
    const all = (name: string, fn: () => void) => {
      const st = kit.w.graph.statics, prev = st.get(name);
      st.set(name, () => {
        prev?.();
        if (go.activeInHierarchy) fn();
      });
    };
    all("NotifyAllBossAwake", () => (state = "dormant"));
    all("SendAllOut", () => state === "dormant" && s.start(out()));
    all("BringAllIn", () => s.start(back()));
  },

  SpawnJarControl(kit, go, f) {
    const s = script(go), pt = (r: unknown) => part(go, r)?.particles;
    let enemy: string | null = null, hp = 0;
    go.components.set("SpawnJarControl", { set: (e: string | null, h: number) => ([enemy, hp] = [e, h]) });
    hook(go, "onEnable", () => s.start((function* () {
      go.colliderEnabled = go.meshVisible = false;
      go.setPosition(go.x, f.spawnY);
      go.lz = 0.01;
      pt(f.readyDust)?.burst(0);
      yield 0.5;
      go.colliderEnabled = go.meshVisible = true;
      go.setVelocity(0, -25);
      go.angularVelocity = Math.random() < 0.5 ? 300 : -300;
      pt(f.readyDust)?.stop?.();
      pt(f.dustTrail)?.burst(0);
      while (go.y > f.breakY) yield 0;
      go.setPosition(go.x, f.breakY);
      kit.fx.cameraEvent("EnemyKillShake");
      pt(f.dustTrail)?.stop?.();
      pt(f.ptBreakS)?.burst(0);
      pt(f.ptBreakL)?.burst(0);
      kit.spawn("Strike Nail R", { x: go.x, y: go.y }, 0, go.z);
      go.colliderEnabled = go.meshVisible = false;
      go.setVelocity(0, 0);
      go.angularVelocity = 0;
      const b = f.breakSound, clips = b.Clips as string[];
      kit.fight.sfx(nameOf(clips[Math.floor(rnd(0, clips.length))]), b.Volume, rnd(b.PitchMin, b.PitchMax), { x: go.x, y: go.y, z: go.z });
      const e = enemy ? kit.spawn(enemy, { x: go.x, y: go.y }, 0, go.z) : null;
      if (e) {
        if (e.health) e.health.hp = hp;
        e.tag = "Boss";
      }
      yield 2;
      go.recycle();
    })()));
  },

  EnemySpawner(kit, go, f) {
    // flies in from the background, then the real enemy takes its place
    let t = 0, prev = 0, started = false;
    const spawned: ((enemy: GO) => void)[] = [];
    go.components.set("EnemySpawner", { spawned });
    const a = [f.startColor, f.endColor].map((c) => [c.r, c.g, c.b, c.a]);
    go.color = a[0] as GO["color"];
    go.registerHandlers.push(() => go.setActive(false));
    hook(go, "onUpdate", (dt) => {
      if (!started) {
        started = true;
        if (Math.random() > f.spawnChance) return go.setActive(false);
      }
      const k = Math.min(1, t / f.easeTime), e = Math.sin((k * Math.PI) / 2); // (iTween runs a frame behind)
      go.setPosition(go.x + f.moveBy[0] * (e - prev), go.y + f.moveBy[1] * (e - prev));
      go.lz += f.moveBy[2] * (e - prev);
      prev = e;
      t += dt;
      const c = Math.min(1, t / f.easeTime);
      go.color = a[0].map((v, i) => v + (a[1][i] - v) * c) as GO["color"];
      if (t <= f.easeTime) return;
      const s = kit.spawn(nameOf(f.enemyPrefab), { x: go.x, y: go.y }, 0, go.z);
      if (s) {
        s.sx = go.sx;
        s.sy = go.sy;
        s.syncBodyShape();
        const v = s.fsm("chaser")?.vars.get("Start Alert");
        if (v) v.value = true;
        for (const h of spawned) h(s);
      }
      go.setActive(false);
    });
  },

  MegaJellyZap(kit, go, f) {
    const s = script(go), attack = part(go, f.ptAttack), antic = part(go, f.ptAntic), anim = part(go, f.anim);
    const sound = (e: Fields) => e?.Clip && kit.fight.sfx(nameOf(e.Clip), e.Volume, rnd(e.PitchMin, e.PitchMax), { x: go.x, y: go.y, z: go.z });
    const fade = (up: boolean) => go.children.forEach((c) => (c.components.get("ColorFader") as { Fade(up: boolean): void } | undefined)?.Fade(up));
    hook(go, "onEnable", () => s.start(f.type === 0 ? (function* () {
      go.colliderEnabled = false;
      attack?.particles?.stop?.();
      antic?.particles?.burst(0);
      fade(true);
      yield 0.5;
      sound(f.zapBugPt1);
      go.colliderEnabled = true;
      attack?.particles?.burst(0);
      yield 1;
      sound(f.zapBugPt2);
      fade(false);
      attack?.particles?.stop?.();
      antic?.particles?.stop?.();
      go.colliderEnabled = false;
      yield 1;
      go.recycle();
    })() : (function* () {
      if (anim) anim.meshVisible = false;
      go.colliderEnabled = false;
      attack?.particles?.stop?.();
      go.setScaleX(Math.random() < 0.5 ? 1 : -1);
      go.rot = rnd(0, 360);
      yield rnd(0, 0.5);
      anim?.anim?.play("Zap Antic");
      if (anim) anim.meshVisible = true;
      yield 0.8;
      go.colliderEnabled = true;
      attack?.particles?.burst(0);
      anim?.anim?.play("Zap");
      yield 1;
      attack?.particles?.stop?.();
      go.colliderEnabled = false;
      anim?.anim?.play("Zap End");
      while (anim?.anim?.playing) yield 0;
      if (anim) anim.meshVisible = false;
      yield 0.5;
      go.setActive(false);
    })()));
  },

  PaintBullet(kit, go, f) {
    const s = script(go), splat = part(go, f.splatEffect), impact = part(go, f.impactParticle), trail = part(go, f.trailParticle);
    let active = false, scale = 1;
    const paint = (c: Fields) => {
      go.color = [c.r, c.g, c.b, c.a];
      if (splat) splat.color = [c.r, c.g, c.b, c.a];
    };
    const hit = (n: Vec2 | null) => {
      if (!active) return;
      active = false;
      s.start((function* () {
        go.sx = go.sy = scale;
        go.body!.kinematic = true;
        go.setVelocity(0, 0);
        go.angularVelocity = 0;
        go.meshVisible = false;
        impact?.particles?.burst(0);
        trail?.particles?.stop?.();
        splat?.setActive(true);
        go.rot = n ? sides(n) : 0;
        const clips = f.splatClips as string[];
        kit.fight.sfx(nameOf(clips[Math.floor(rnd(0, clips.length - 1))]), 1, 1, { x: go.x, y: go.y, z: go.z });
        yield 0;
        go.colliderEnabled = false;
        yield 1;
        go.recycle();
      })());
    };
    go.messages.set("SetColourBlue", () => paint(f.colourBlue));
    go.messages.set("SetColourRed", () => paint(f.colourRed));
    hook(go, "onEnable", () => {
      active = go.meshVisible = go.colliderEnabled = true;
      scale = rnd(f.scaleMin, f.scaleMax);
      trail?.particles?.burst(0);
      go.body!.kinematic = false;
      go.setVelocity(0, 0);
      paint([f.colourBlue, f.colourRed, f.colourPink][f.colour] ?? f.colourBlue);
    });
    hook(go, "onUpdate", () => active && stretch(go, f.stretchFactor, f.stretchMinX, f.stretchMaxY, scale));
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => o === kit.w.heroBoxGO && hit(null));
    go.onCollisionEnter.add((c) => hit(c.normal));
  },

  // ---- corpses

  Corpse: (kit, go, f) => corpse(kit, go, f, false),
  CorpseChunker: (kit, go, f) => corpse(kit, go, f, true),

  // ---- looks

  ColorFader(_kit, go, f) {
    const s = script(go), rgba = (c: Fields) => [c.r, c.g, c.b, c.a], base = f.useInitialColour ? [...go.color] : [1, 1, 1, 1];
    const mix = (c: number[]) => (go.color = c.map((v, i) => v * base[i]) as GO["color"]);
    mix(rgba(f.downColour));
    go.components.set("ColorFader", {
      Fade: (up: boolean) => s.start((function* () {
        const from = [...go.color], to = rgba(up ? f.upColour : f.downColour), time = up ? f.upTime : f.downTime;
        if (up && f.upDelay > 0) yield f.upDelay;
        for (let t = 0; t < time; t += Time.deltaTime) {
          mix(from.map((v, i) => v + (to[i] - v) * (t / time)));
          yield 0;
        }
        mix(to);
      })()),
    });
  },

  SpriteTweenColorNeutral(_kit, go) {
    let t = -1, from: number[] = [];
    go.messages.set("ColorReturnNeutral", () => ([t, from] = [0, [...go.color]]));
    hook(go, "onUpdate", (dt) => {
      if (t < 0) return;
      const k = Math.min(1, (t += dt) / 0.25);
      go.color = from.map((v) => v + (1 - v) * k) as GO["color"];
      if (k >= 1) t = -1;
    });
  },

  FadeGroup(_kit, go, f) {
    const s = script(go), names = new Set([...f.spriteRenderers, ...f.texts].map(nameOf)), list: GO[] = [];
    const collect = (g: GO) => {
      if (names.has(g.name)) list.push(g);
      g.children.forEach(collect);
    };
    const fade = (to: number, time: number) => {
      if (!list.length) collect(go);
      const from = list.map((g) => g.color[3]);
      s.start((function* () {
        for (let t = 0; ; t += Time.deltaTime) {
          const k = time > 0 ? Math.min(1, t / time) : 1;
          list.forEach((g, i) => (g.color = [g.color[0], g.color[1], g.color[2], from[i] + (to - from[i]) * k]));
          if (k >= 1) return;
          yield 0;
        }
      })());
    };
    go.components.set("FadeGroup", {
      FadeUp: () => fade(f.fullAlpha, f.fadeInTime),
      FadeDown: (fast?: boolean) => fade(f.downAlpha ?? 0, fast ? f.fadeOutTimeFast : f.fadeOutTime),
    });
  },

  // ---- hazard respawns

  HazardRespawnMarker(_kit, go, f) {
    go.components.set("HazardRespawnMarker", { right: !!f.respawnFacingRight });
  },

  HazardRespawnTrigger(kit, go, f) {
    let off = false;
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => {
      if (off || o.layer !== Layer.PLAYER) return;
      // the reference names the marker's component: take the trigger's own child, else the nearest of that name
      const name = nameOf(f.respawnMarker), near = (p: GO) => Math.hypot(p.x - go.x, p.y - go.y);
      const m = kit.ids.get(String(f.respawnMarker).split("|")[0]) ?? go.children.find((p) => p.name === name)
        ?? kit.w.graph.objects.filter((p) => p.name === name && !p.destroyed).sort((p, q) => near(p) - near(q))[0];
      if (m) kit.fight.arena.hazardRespawn = { x: m.x, y: m.y, faceRight: !!(m.components.get("HazardRespawnMarker") as { right: boolean } | undefined)?.right };
      if (f.fireOnce) off = true;
    });
  },
};

function corpse(kit: Kit, go: GO, f: Fields, chunker: boolean) {
  let state: "air" | "death" | "landed" | "done" = "air", t = 0;
  const pt = (r: unknown) => part(go, r)?.particles;
  const has = (clip: string) => !!go.lib?.clips.has(clip);
  const land = () => {
    if (state !== "air") return;
    if (has("Death Land")) go.anim!.play("Death Land");
    part(go, f.landEffects)?.setActive(true);
    state = "landed";
    t = 1;
    if (!chunker) return;
    go.setVelocity(0, 0);
    const s = kit.a.data.tables[nameOf(f.splatAudioClipTable)];
    if (s?.options?.length) kit.fight.sfx(nameOf(s.options[Math.floor(rnd(0, s.options.length))].Clip), 1, rnd(s.pitchMin ?? 1, s.pitchMax ?? 1), { x: go.x, y: go.y, z: go.z });
    kit.fx.spawnBlood({ x: go.x, y: go.y }, 30, 30, 5, 30, 60, 120, go.z);
    kit.fx.cameraEvent("EnemyKillShake");
    part(go, f.effects)?.setActive(true);
    const c = part(go, f.chunks);
    if (c) {
      c.setActive(true);
      c.setParent(null);
      for (const p of c.children) {
        const s = rnd(15, 20), a = rnd(60, 120) * DEG;
        p.setVelocity(s * Math.cos(a), s * Math.sin(a));
      }
    }
    go.meshVisible = false;
  };
  go.components.set("Corpse", { Acid: land });
  let fresh = true;
  hook(go, "onUpdate", (dt) => {
    if (fresh) {
      fresh = false;
      if (f.resetRotation) go.rot = 0;
      if (f.massless) state = "death";
      else if (has("Death Air")) go.anim!.play("Death Air");
      if (f.instantChunker && !f.breaker) land();
    }
    if (state === "death" && !go.anim?.playing) go.destroy();
    else if (state === "air" && go.y < -10) go.destroy();
    else if (state === "landed" && (t -= dt) <= 0) {
      state = "done";
      pt(f.corpseSteam)?.stop?.();
      pt(f.corpseFlame)?.stop?.();
    }
  });
  const touch = (c: { normal: Vec2 }) => c.normal.y > 0.5 && land();
  go.onCollisionEnter.add(touch);
  go.onCollisionStay.add(touch);
}

/** The shortest way out of a convex outline for a box, or null. */
function pushOut(b: Box, p: Vec2[]): Vec2 | null {
  const q = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
  const axes = [{ x: 1, y: 0 }, { x: 0, y: 1 }, ...p.map((a, i) => {
    const c = p[(i + 1) % p.length], l = Math.hypot(c.x - a.x, c.y - a.y) || 1;
    return { x: (c.y - a.y) / l, y: (a.x - c.x) / l };
  })];
  let best = Infinity, out: Vec2 | null = null;
  for (const n of axes) {
    const A = q.map((v) => v.x * n.x + v.y * n.y), B = p.map((v) => v.x * n.x + v.y * n.y);
    const up = Math.max(...B) - Math.min(...A), down = Math.max(...A) - Math.min(...B);
    if (up <= 0 || down <= 0) return null;
    const d = Math.min(up, down), s = up < down ? d : -d;
    if (d < best) [best, out] = [d, { x: n.x * s, y: n.y * s }];
  }
  return out;
}

/** True when the component is one of these. */
export function bossComponent(kit: Kit, go: GO, n: ObjNode, name: string, f: Fields): boolean {
  const h = HANDLERS[name];
  h?.(kit, go, f, n);
  return !!h;
}

/** Components with nothing to do here: text, menus, build types, memory, darkness. */
export const IGNORED = new Set([
  "ActionButtonIcon", "AreaTitleController", "AwakenChildren", "CameraControlAnimationEvents", "ChangeFontByLanguage", "CorpseFungusExplode", "DeactivateGameObjectPerBuildType",
  "DeactivateInDarknessWithoutLantern", "EnemyPusher", "EnviroRegion", "FinishingRigidBody", "GlowResponse", "InvAnimateUpAndDown", "ParticleSystemAutoDisable",
  "PerBuildTypeOnEnableResponse", "PlayMakerCollisionStay", "ReduceParticleEffects", "SetTextMeshProGameText", "TextContainer", "TextMeshPro", "ColourPainter",
]);
