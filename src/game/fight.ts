// One fight: hero + arena + enemies, running Unity's frame order.
//   [FixedUpdate -> physics -> collision/trigger callbacks] x N (50 Hz accumulator, scaled time)
//   input -> Update -> coroutines -> LateUpdate (animators) -> render
import type { AudioSystem } from "../engine/audio";
import { type Coroutine, CoroutineRunner, waitUnscaled } from "../engine/coroutine";
import type { Input } from "../engine/input";
import { type Box, type Collider, FIXED_DT, Layer, MAX_DT, polyOverlapsBox, type Vec2, type World } from "../engine/physics";
import type { SpriteLibrary } from "../engine/tk2d";
import { Time } from "../engine/time";
import { roundToInt } from "../enemy/healthManager";
import { AttackTypes, type HealthManager, type HitInstance } from "../enemy/healthManager";
import { KNIGHT_BODY } from "../hero/constants";
import { HeroController, type HeroEvent } from "../hero/heroController";
import type { NailSlash } from "../hero/nailSlash";
import { SpellControl } from "../hero/spells";
import { FxLayer } from "../render/fx";
import { type Drawable, sortDrawables, View } from "../render/view";
import type { Loadout } from "./loadout";

export interface Enemy {
  name: string;
  /** Custom nail-hit routing (FSM scenes: damages_enemy parent/grandparent rules). */
  nailHit?(s: NailSlash, c: Collider, hit: Omit<HitInstance, "source"> & { source: Vec2 }): void;
  /** Spell / generic damage routing without a per-swing limit. */
  damageTarget?(c: Collider, hit: Omit<HitInstance, "source"> & { source: Vec2 }): void;
  clearSlash?(s: NailSlash): void;
  isBoss?: boolean;
  /** Colliders the nail/spells can hit (layer 11). */
  hurtColliders(): Collider[];
  /** Colliders that damage the hero. */
  damageColliders(): Collider[];
  health: HealthManager | null;
  position(): Vec2;
  /** Removed from the fight when false. */
  active: boolean;
  fixedUpdate?(): void;
  update?(dt: number): void;
  lateUpdate?(dt: number): void;
  drawables(): Drawable[];
}

export interface Arena {
  name: string;
  world: World;
  /** Camera clamp region. */
  bounds: Box;
  spawn: { x: number; groundY: number; faceRight: boolean };
  /** Static scenery (background/foreground sprites), already sorted or sortable. */
  scenery(view: View): Drawable[];
  /** Called once when the fight starts: spawn enemies, start battle logic. */
  start(fight: Fight): void;
  update?(fight: Fight, dt: number): void;
  /** Optional camera override (CameraLockArea). */
  cameraTarget?(fight: Fight, hero: Vec2): Vec2;
  backgroundColor?: string;
}

export interface DebugOptions {
  hitboxes: boolean;
  timeScale: number;
  paused: boolean;
}

export type FightOutcome = { result: "victory" | "death" | "quit"; time: number; hitsTaken: number };

export class Fight {
  readonly co = new CoroutineRunner();
  readonly hero: HeroController;
  readonly view: View;
  readonly world: World;
  enemies: Enemy[] = [];
  readonly debug: DebugOptions = { hitboxes: false, timeScale: 1, paused: false };
  onEnd: ((o: FightOutcome) => void) | null = null;
  onHeroEvent: ((e: HeroEvent, data?: unknown) => void) | null = null;
  /** Elapsed fight time (scaled). */
  elapsed = 0;
  hitsTaken = 0;
  ended = false;
  /** Fraction of a fixed step since the last physics update (Rigidbody2D interpolation). */
  renderAlpha = 1;
  /** Hit cracks, ghost slashes, slash impacts… */
  readonly fx: FxLayer;

  private acc = 0;
  private stepFrames = 0;
  private timeSlowedCount = 0;
  private shake = { t: 0, mag: 0 };
  private slashHits = new Map<NailSlash, Set<Collider>>();
  private trace: { x: number; y: number; kind: string }[] = [];
  private fps = 60;
  private fpsAcc = { t: 0, n: 0 };

  constructor(
    ctx: CanvasRenderingContext2D,
    readonly arena: Arena,
    readonly input: Input,
    readonly lib: SpriteLibrary,
    readonly audio: AudioSystem | null,
    readonly loadout: Loadout,
    spellLib: SpriteLibrary | null = null,
    hitFx: FxLayer | null = null,
  ) {
    this.fx = hitFx ?? new FxLayer(null);
    this.view = new View(ctx);
    this.world = arena.world;
    Time.timeScale = 1;
    Time.time = 0;
    this.hero = new HeroController(
      {
        world: this.world,
        input,
        co: this.co,
        freezeMoment: (d, w, u, t) => this.FreezeMoment(d, w, u, t),
        sfx: (name, volume) => this.sfx(name, volume),
        loop: (name, playing) => this.loop(name, playing),
        emit: (e, data) => this.heroEvent(e, data),
      },
      lib,
    );
    this.hero.playerData.applyLoadout(loadout);
    if (spellLib) this.hero.spells = new SpellControl(this.hero, spellLib);
    const s = arena.spawn;
    this.hero.spawn(s.x, s.groundY, s.faceRight);
    this.view.x = this.hero.body.x;
    this.view.y = this.hero.body.y;
    arena.start(this);
  }

  sfx(name: string, volume = 1) {
    this.audio?.play(name, { volume });
  }

  private loops = new Map<string, { stop(): void }>();

  /** Start/stop a looping AudioSource. */
  loop(name: string, playing: boolean) {
    const cur = this.loops.get(name);
    if (playing && !cur && !this.debug.paused) {
      const h = this.audio?.play(name, { loop: true });
      if (h) this.loops.set(name, h);
    } else if (!playing && cur) {
      cur.stop();
      this.loops.delete(name);
    }
  }

  /** Stop every looping sound (pause, end of fight). */
  stopLoops() {
    for (const l of this.loops.values()) l.stop();
    this.loops.clear();
  }

  private heroEvent(e: HeroEvent, data?: unknown) {
    if (e === "damaged") {
      const d = data as { amount?: number } | undefined;
      if (d?.amount) this.hitsTaken++;
    }
    if (e === "shake") this.cameraShake((data as { big?: boolean })?.big ? 0.35 : 0.2, 0.25);
    if (e === "death") this.co.start(this.deathSequence());
    if (e === "damaged" && (data as { amount?: number })?.amount) {
      this.hero.spells?.onHeroDamaged();
      // Knight/Effects/Damage Effect "Knight Damage" FSM: Hit Crack + GhostDark slashes + AverageShake
      this.fx.heroDamage(this.hero.body.x, this.hero.body.y);
    }
    if (e === "thunk") {
      const p = data as Vec2;
      this.fx.play("Thunk", p.x, p.y, { sx: 1, sy: 1, rot: Math.random() * Math.PI * 2 });
    }
    this.onHeroEvent?.(e, data);
  }

  private *deathSequence(): Coroutine {
    yield* waitUnscaled(2.85); // HeroController.DEATH_WAIT
    this.end("death");
  }

  end(result: FightOutcome["result"]) {
    if (this.ended) return;
    this.ended = true;
    this.stopLoops();
    this.onEnd?.({ result, time: this.elapsed, hitsTaken: this.hitsTaken });
  }

  cameraShake(mag: number, time: number) {
    this.shake = { t: Math.max(this.shake.t, time), mag: Math.max(this.shake.mag, mag) };
  }

  // ---- GameManager.FreezeMoment / SetTimeScale

  *FreezeMoment(rampDown: number, wait: number, rampUp: number, target: number): Coroutine {
    this.timeSlowedCount++;
    yield* this.SetTimeScaleOver(target, rampDown);
    for (let t = 0; t < wait; t += Time.unscaledDeltaTime) yield;
    yield* this.SetTimeScaleOver(1, rampUp);
    this.timeSlowedCount--;
  }

  /** GameManager.FreezeMoment(int type) */
  freezeMomentType(type: number) {
    const presets: Record<number, [number, number, number, number]> = {
      0: [0.01, 0.35, 0.1, 0],
      1: [0.04, 0.03, 0.04, 0],
      2: [0.25, 2, 0.25, 0.15],
      3: [0.01, 0.25, 0.1, 0],
    };
    const p = presets[type];
    if (p) this.co.start(this.FreezeMoment(...p));
  }

  private *SetTimeScaleOver(newScale: number, duration: number): Coroutine {
    const last = Time.timeScale;
    for (let t = 0; t < duration; t += Time.unscaledDeltaTime) {
      this.SetTimeScale(last + (newScale - last) * Math.min(1, Math.max(0, t / duration)));
      yield;
    }
    this.SetTimeScale(newScale);
  }

  private SetTimeScale(s: number) {
    if (this.timeSlowedCount > 1) s = Math.min(s, Time.timeScale);
    Time.timeScale = s > 0.01 ? s : 0;
  }

  // ---- frame loop

  stepFrame() {
    this.stepFrames++;
  }

  frame(realDt: number) {
    this.fpsAcc.t += realDt;
    this.fpsAcc.n++;
    if (this.fpsAcc.t >= 1) {
      this.fps = this.fpsAcc.n / this.fpsAcc.t;
      this.fpsAcc = { t: 0, n: 0 };
    }
    let unscaled = Math.min(realDt, MAX_DT);
    if (this.debug.paused) {
      if (this.stepFrames <= 0) {
        this.render();
        return;
      }
      this.stepFrames--;
      unscaled = 1 / 60;
    }
    this.simulate(unscaled * this.debug.timeScale);
    this.render();
  }

  /** Render the current state immediately (tools). */
  renderNow() {
    this.render();
  }

  /** Run frames synchronously (tests). */
  advance(frames: number, dt = 1 / 60) {
    for (let i = 0; i < frames; i++) this.simulate(dt);
  }

  private simulate(unscaled: number) {
    Time.unscaledDeltaTime = unscaled;
    Time.unscaledTime += unscaled;
    const dt = Math.min(unscaled, MAX_DT) * Time.timeScale;
    this.acc += dt;
    Time.inFixedStep = true;
    Time.deltaTime = FIXED_DT;
    while (this.acc >= FIXED_DT) {
      this.fixedStep();
      this.acc -= FIXED_DT;
    }
    Time.inFixedStep = false;
    Time.deltaTime = dt;
    Time.time += dt;
    Time.frameCount++;
    if (!this.ended && !this.hero.cState.dead) this.elapsed += dt;

    this.input.update();
    const hero = this.hero;
    hero.update(dt);
    hero.spells?.update(dt);
    for (const e of this.enemies) e.update?.(dt);
    this.arena.update?.(this, dt);
    hero.animCtrl.update();
    hero.runCoroutines(dt);
    this.co.tick();
    this.fx.update(dt);
    // LateUpdate
    hero.lateUpdate();
    hero.animCtrl.animator.update(dt);
    for (const s of Object.values(hero.slashes)) s.anim.update(dt);
    for (const e of this.enemies) e.lateUpdate?.(dt);
    this.enemies = this.enemies.filter((e) => e.active);

    if (this.shake.t > 0) {
      this.shake.t -= unscaled;
      const m = this.shake.mag * Math.max(0, Math.min(1, this.shake.t / 0.1));
      this.view.shakeX = (Math.random() * 2 - 1) * m;
      this.view.shakeY = (Math.random() * 2 - 1) * m;
      if (this.shake.t <= 0) this.shake.mag = 0;
    } else {
      this.view.shakeX = this.view.shakeY = 0;
    }
  }

  private fixedStep() {
    const hero = this.hero;
    hero.fixedUpdate();
    hero.spells?.fixedUpdate();
    for (const s of Object.values(hero.slashes)) s.fixedUpdate();
    for (const e of this.enemies) e.fixedUpdate?.();
    hero.physicsStep();
    if (hero.spells) {
      hero.spells.afterPhysics();
      hero.spells.stepProjectiles(FIXED_DT, (x, y, dx) => !!this.world.raycast({ x, y }, { x: Math.sign(dx) || 1, y: 0 }, Math.abs(dx) + 0.3, 1 << Layer.TERRAIN));
      // spell hit boxes ("damages_enemy" with attackType Spell): TakeDamage every step while overlapping
      for (const h of hero.spells.hits()) {
        for (const e of this.enemies) {
          for (const c of e.hurtColliders()) {
            if (c.enabled === false || !polyOverlapsBox(h.poly, c.box)) continue;
            const hit = {
              source: h.source, attackType: h.attackType, circleDirection: false, damageDealt: h.damage,
              direction: h.direction, ignoreInvulnerable: false, magnitudeMultiplier: h.magnitude, multiplier: 1,
            };
            if (e.damageTarget) e.damageTarget(c, hit);
            else e.health?.Hit(hit);
          }
        }
      }
    }

    // NailSlash + damages_enemy against enemies
    for (const s of Object.values(hero.slashes)) {
      if (!s.polyEnabled) {
        this.slashHits.delete(s);
        for (const e of this.enemies) e.clearSlash?.(s);
        continue;
      }
      const poly = s.worldPoly();
      for (const e of this.enemies) {
        for (const c of e.hurtColliders()) {
          if (c.enabled === false || !polyOverlapsBox(poly, c.box)) continue;
          s.onTrigger(c);
          let set = this.slashHits.get(s);
          if (!set) this.slashHits.set(s, (set = new Set()));
          if (!set.has(c)) {
            set.add(c);
            this.nailHit(s, e, c);
          }
        }
      }
    }

    // Sharp Shadow: "Set Sharp Shadow Damage" = nailDamage (×1.5 rounded with Dashmaster), attackType SharpShadow
    if (hero.sharpShadowActive) {
      const pd = hero.playerData;
      const dmg = pd.equipped(31) ? roundToInt(pd.nailDamage * 1.5) : pd.nailDamage;
      const sb = hero.sharpShadowBox();
      for (const e of this.enemies) {
        for (const c of e.hurtColliders()) {
          if (c.enabled === false || !overlaps(sb, c.box)) continue;
          const hit = {
            source: { x: hero.body.x, y: hero.body.y }, attackType: AttackTypes.SharpShadow, circleDirection: false, damageDealt: dmg,
            direction: hero.cState.facingRight ? 0 : 180, ignoreInvulnerable: false, magnitudeMultiplier: 0, multiplier: 1,
          };
          if (e.damageTarget) e.damageTarget(c, hit);
          else e.health?.Hit(hit);
        }
      }
    }

    // HeroBox vs damagers
    const hb = hero.heroBoxBounds();
    for (const e of this.enemies) {
      for (const c of e.damageColliders()) {
        if (c.enabled === false || !c.damage || c.damage.amount <= 0) continue;
        if (overlaps(hb, c.box)) hero.CheckForDamage(c, (c.box.x0 + c.box.x1) / 2);
      }
    }

    if (this.debug.hitboxes) {
      const st = hero.cState;
      this.trace.push({
        x: hero.body.x,
        y: hero.body.y + KNIGHT_BODY.colliderOffset.y - KNIGHT_BODY.colliderSize.y / 2,
        kind: st.dashing ? "dash" : st.wallSliding ? "wall" : st.onGround ? "ground" : "air",
      });
      if (this.trace.length > 150) this.trace.shift();
    }
  }

  /** The slash's "damages_enemy" FSM → TakeDamage → HealthManager.Hit. */
  private nailHit(s: NailSlash, e: Enemy, c: Collider) {
    const pd = this.hero.playerData;
    // Attacks/"Set Slash Damage": nailDamage, ×1.5 rounded with Unbreakable Strength
    let damage = pd.nailDamage;
    if (pd.equipped(25)) damage = roundToInt(damage * 1.5);
    let mult = 1;
    if (pd.equipped(6) && pd.health === 1 && pd.healthBlue === 0) mult = 1.75; // Fury of the Fallen
    const p = s.worldPos();
    const hit = {
      source: { x: p.x, y: p.y },
      attackType: AttackTypes.Nail,
      circleDirection: false,
      damageDealt: damage,
      direction: s.slashAngle,
      ignoreInvulnerable: false,
      magnitudeMultiplier: pd.equipped(15) ? 1.75 : 1, // Heavy Blow
      multiplier: mult,
    };
    if (e.nailHit) e.nailHit(s, c, hit);
    else e.health?.Hit(hit);
  }

  // ---- render

  private render() {
    const view = this.view;
    view.resize();
    const ctx = view.ctx;
    const hero = this.hero;
    const alpha = Math.min(1, this.acc / FIXED_DT);
    this.renderAlpha = alpha;
    const hx = hero.body.prevX + (hero.body.x - hero.body.prevX) * alpha;
    const hy = hero.body.prevY + (hero.body.y - hero.body.prevY) * alpha;

    // camera
    const target = this.arena.cameraTarget?.(this, { x: hx, y: hy }) ?? { x: hx, y: hy };
    const b = this.arena.bounds;
    const vw = view.viewWidth, vh = view.height / view.ppu;
    const tx = clamp(target.x, b.x0 + vw / 2, b.x1 - vw / 2);
    const ty = clamp(target.y, b.y0 + vh / 2, b.y1 - vh / 2);
    const k = 1 - Math.pow(1 - 0.2, Time.unscaledDeltaTime * 60);
    view.x += (tx - view.x) * k;
    view.y += (ty - view.y) * k;

    view.screen();
    ctx.fillStyle = this.arena.backgroundColor ?? "#0d0f14";
    ctx.fillRect(0, 0, view.width, view.height);

    const list: Drawable[] = [...this.arena.scenery(view)];
    for (const e of this.enemies) list.push(...e.drawables());
    // Knight (sorting layer Default, order 0, z 0.004)
    list.push({
      sortLayer: 0, order: 0, z: 0.004,
      draw: (v) => {
        v.setDepth(0.004);
        const flash = hero.flash.fx;
        this.lib.draw(v.ctx, hero.animCtrl.animator.spriteFrame, hx, hy, hero.body.scaleX * KNIGHT_BODY.spriteScaleX, 1, 1, {
          color: hero.spriteColor,
          flash,
        });
        for (const s of Object.values(hero.slashes)) {
          if (!s.meshEnabled) continue;
          const p = s.worldPos();
          this.lib.draw(v.ctx, s.anim.spriteFrame, p.x + (hx - hero.body.x), p.y + (hy - hero.body.y), s.worldScaleX(), s.scale.y);
        }
        hero.drawEffects(v, hx - hero.body.x, hy - hero.body.y);
        hero.spells?.draw(v);
        this.fx.draw(v);
      },
    });
    sortDrawables(list);
    for (const d of list) d.draw(view);

    if (this.debug.hitboxes) this.drawDebug(hx - hero.body.x, hy - hero.body.y);
    view.screen();
  }

  private drawDebug(ox: number, oy: number) {
    const view = this.view;
    const ctx = view.ctx;
    const hero = this.hero;
    view.setDepth(0);
    const lw = 1.5 / view.ppu;
    ctx.lineWidth = lw;
    // terrain
    ctx.strokeStyle = "rgba(80,200,255,0.6)";
    for (const c of this.world.colliders) {
      if (c.layer !== Layer.TERRAIN || c.enabled === false) continue;
      ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
    }
    // trail
    const colors: Record<string, string> = { ground: "#5ad17a", air: "#6fa8ff", dash: "#ffd34d", wall: "#d78bff" };
    for (const s of this.trace) {
      ctx.fillStyle = colors[s.kind];
      ctx.fillRect(s.x - 1.5 / view.ppu, s.y - 1.5 / view.ppu, 3 / view.ppu, 3 / view.ppu);
    }
    // hero collider + hurtbox
    const cb = hero.body.bounds;
    ctx.strokeStyle = "#39ff88";
    ctx.strokeRect(cb.x0 + ox, cb.y0 + oy, cb.x1 - cb.x0, cb.y1 - cb.y0);
    const hb = hero.heroBoxBounds();
    ctx.strokeStyle = "#ffe14d";
    ctx.setLineDash([4 / view.ppu, 3 / view.ppu]);
    ctx.strokeRect(hb.x0 + ox, hb.y0 + oy, hb.x1 - hb.x0, hb.y1 - hb.y0);
    ctx.setLineDash([]);
    for (const s of Object.values(hero.slashes)) {
      if (!s.meshEnabled && !s.polyEnabled) continue;
      const poly = s.worldPoly();
      ctx.beginPath();
      poly.forEach((p, i) => (i ? ctx.lineTo(p.x + ox, p.y + oy) : ctx.moveTo(p.x + ox, p.y + oy)));
      ctx.closePath();
      ctx.strokeStyle = s.polyEnabled ? "#ff3c3c" : "rgba(255,60,60,0.35)";
      ctx.stroke();
    }
    hero.drawDebug(view, ox, oy);
    hero.spells?.drawDebug(view);
    // enemies
    for (const e of this.enemies) {
      ctx.strokeStyle = "#ff8a3c";
      for (const c of e.hurtColliders()) if (c.enabled !== false) ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
      ctx.strokeStyle = "#ff3cdc";
      ctx.setLineDash([3 / view.ppu, 3 / view.ppu]);
      for (const c of e.damageColliders()) if (c.enabled !== false && c.damage?.amount) ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
      ctx.setLineDash([]);
    }
  }

  stats() {
    return { fps: this.fps };
  }
}

function overlaps(a: Box, b: Box) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function clamp(v: number, lo: number, hi: number) {
  return lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v));
}

