// Runs a SceneGraph of FSM-driven GameObjects inside a Fight (implements the Enemy hooks).
import { type Box, type Collider, FIXED_DT, Layer, polygonOverlapsBox, type Vec2, type World } from "../engine/physics";
import { Time } from "../engine/time";
import { AttackTypes, HealthManager, type HitInstance } from "../enemy/healthManager";
import type { Enemy, Fight } from "../game/fight";
import type { NailSlash } from "../hero/nailSlash";
import type { Drawable } from "../render/view";
import { assetUrl } from "../engine/assets";
import "./actions";
import { type GO, SceneGraph } from "./gameObject";
import type { FsmHost } from "./host";
import { Fsm, GlobalVars } from "./runtime";
import type { FsmData } from "./types";

export class FsmWorld implements Enemy {
  readonly name = "scene";
  active = true;
  health = null;
  readonly graph: SceneGraph;
  readonly globals = new GlobalVars();
  readonly heroGO: GO;
  readonly cameraGO: GO;
  /** Per-slash CheckSendEventLimit: targets already hit by the current swing. */
  private slashTargets = new Map<NailSlash, Set<GO>>();

  constructor(readonly fight: Fight, world: World, host: Omit<FsmHost, "hero" | "camera">) {
    this.graph = new SceneGraph(world);
    this.graph.globals = this.globals;
    this.heroGO = this.graph.create("Knight");
    this.heroGO.tag = "Player";
    this.heroGO.layer = Layer.PLAYER;
    // _GameCameras/CameraParent (tag CameraParent, carries the CameraShake FSM) with its tk2dCamera child
    // (tag MainCamera) 38.1 units in front of the gameplay plane
    this.cameraGO = this.graph.create("CameraParent");
    this.cameraGO.tag = "CameraParent";
    const cam = this.graph.create("tk2dCamera", this.cameraGO);
    cam.tag = "MainCamera";
    cam.lz = -38.1;
    this.graph.host = { ...host, hero: this.heroGO, camera: this.cameraGO };
    this.globals.get("CameraParent").value = this.cameraGO;
    this.globals.get("HeroLightObject").value = null;
    this.syncHero();
  }

  /** Attach an FSM (JSON dump) to a GameObject. */
  addFsm(go: GO, data: FsmData, overrides?: Record<string, unknown>) {
    return new Fsm(go, data, this.graph, this.globals, overrides);
  }

  /** HealthManager wired to the fight (hit effects, soul, death). */
  addHealth(go: GO, hp: number, opts: { enemyType?: number; onDeath?: (dir: number | null, type: AttackTypes) => void; onHit?: (h: HitInstance, dir: number) => void } = {}) {
    const f = this.fight;
    const hm = new HealthManager(hp, {
      sendEvent: (n) => go.sendEvent(n),
      position: () => ({ x: go.x, y: go.y }),
      hero: f.hero,
      freezeMoment: (t) => f.freezeMomentType(t),
      onHitEffects: (h, dir) => {
        go.flash.play("flashInfected");
        if (h.attackType === AttackTypes.Nail || h.attackType === AttackTypes.NailBeam) {
          f.fx.nailImpact((h.source.x + go.x) / 2, (h.source.y + go.y) / 2, dir);
        }
        f.sfx("enemy_damage", 1);
        if (go.recoil && go.recoil.state === 0) this.startRecoil(go, dir, h.magnitudeMultiplier);
        opts.onHit?.(h, dir);
      },
      onBlocked: () => f.sfx("sword_hit_reject"),
      onDeath: (dir, type) => {
        if (go.battleScene) {
          const bc = go.battleScene.fsm("Battle Control")?.vars.get("Battle Enemies");
          if (bc) bc.value = (bc.value as number) - 1;
        }
        opts.onDeath?.(dir, type);
      },
    });
    hm.enemyType = opts.enemyType ?? 0;
    go.health = hm;
    return hm;
  }

  private syncHero() {
    const h = this.fight.hero.body;
    this.heroGO.lx = h.x;
    this.heroGO.ly = h.y;
    this.heroGO.lz = 0.004;
    const v = this.fight.view;
    this.cameraGO.lx = v.x;
    this.cameraGO.ly = v.y;
  }

  private live() {
    return this.graph.objects.filter((o) => o.activeInHierarchy);
  }

  // ---------------------------------------------------------------- loop

  fixedUpdate() {
    this.syncHero();
    for (const go of this.live()) for (const f of go.fsms) f.fixedUpdate();
    // Recoil.FixedUpdate
    for (const go of this.live()) if (go.recoil) this.updateRecoil(go, FIXED_DT);
    // ObjectBounce.FixedUpdate: every 4th step, sample speed and the direction moved since the last sample
    for (const go of this.live()) {
      if (!go.bounceFactor || !go.body) continue;
      const ob = go.objectBounce;
      if (ob.stepCounter >= 3) {
        ob.velocity = { x: go.x - ob.lastPos.x, y: go.y - ob.lastPos.y };
        ob.lastPos = { x: go.x, y: go.y };
        ob.speed = Math.hypot(go.body.vx, go.body.vy);
        ob.stepCounter = 0;
      } else ob.stepCounter++;
    }
    // physics
    const world = this.graph.world;
    for (const go of this.graph.objects) this.syncDetector(go);
    for (const go of this.live()) {
      if (!go.body || !go.colliderEnabled) continue;
      go.preStepVel = { x: go.body.vx, y: go.body.vy };
      const { enter, stay, exit } = go.body.step(world, FIXED_DT);
      for (const c of enter) {
        if (go.bounceFactor) this.objectBounce(go, c.normal);
        for (const h of [...go.onCollisionEnter]) h(c);
      }
      for (const c of stay) for (const h of [...go.onCollisionStay]) h(c);
      for (const c of exit) for (const h of [...go.onCollisionExit]) h(c);
      this.syncDetector(go);
    }
  }

  afterPhysics() {
    this.triggers();
  }

  /** Add a detector child collider (e.g. the flies' EnemyDetector on layer 24) to a body GO. */
  addDetector(go: GO, offset: Vec2, size: Vec2, layer: number) {
    const world = this.graph.world;
    const zero = { x0: 0, y0: 0, x1: 0, y1: 0 };
    const real = world.add({ name: go.name + "/EnemyDetector", box: { ...zero }, layer, owner: go, body: go.body!, noContact: true });
    const proxy = world.add({ name: go.name + "/EnemyDetector proxy", box: { ...zero }, layer, owner: go, body: go.body!, noQuery: true });
    go.detector = { offset, size, real, proxy };
    go.body!.collideMask |= 1 << layer;
    this.syncDetector(go);
  }

  private syncDetector(go: GO) {
    const d = go.detector;
    if (!d) return;
    const on = go.activeInHierarchy && !go.destroyed && go.colliderEnabled;
    d.real.enabled = d.proxy.enabled = on;
    const sx = go.worldScaleX, sy = go.worldScaleY;
    const cx = go.x + d.offset.x * sx, cy = go.y + d.offset.y * sy;
    const hw = (d.size.x * Math.abs(sx)) / 2, hh = (d.size.y * Math.abs(sy)) / 2;
    d.real.box = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
    // proxy: detector-vs-detector contact seen from another body's main box (all detector bodies share a shape)
    const mb = go.body!.bounds;
    const mx = (mb.x0 + mb.x1) / 2, my = (mb.y0 + mb.y1) / 2;
    const px = 2 * hw - (mb.x1 - mb.x0) / 2, py = 2 * hh - (mb.y1 - mb.y0) / 2;
    const ox = mx - cx, oy = my - cy; // main-box centre relative to detector centre (same for the other body)
    d.proxy.box = { x0: cx + ox - px, y0: cy + oy - py, x1: cx + ox + px, y1: cy + oy + py };
  }

  /** Trigger colliders (Battle Range…) vs the Knight's collider. */
  private triggers() {
    const hb = this.fight.hero.body.bounds;
    for (const go of this.live()) {
      if (!go.onTriggerEnter.size && !go.onTriggerStay.size && !go.onTriggerExit.size) continue;
      const poly = go.worldPoly();
      const box = go.worldBox();
      const inside = poly ? polygonOverlapsBox(poly, hb) : box ? overlaps(box, hb) : false;
      const was = go.triggerContacts.has(this.heroGO);
      if (inside && !was) {
        go.triggerContacts.add(this.heroGO);
        for (const h of [...go.onTriggerEnter]) h(this.heroGO);
      } else if (inside) {
        for (const h of [...go.onTriggerStay]) h(this.heroGO);
      } else if (was) {
        go.triggerContacts.delete(this.heroGO);
        for (const h of [...go.onTriggerExit]) h(this.heroGO);
      }
    }
  }

  update(dt: number) {
    this.syncHero();
    for (const go of this.live()) {
      for (const f of go.fsms) f.update();
      go.health?.update();
      go.flash.update(dt);
      go.onUpdate?.(dt);
    }
    for (const p of this.graph.pendingDestroy) {
      p.t -= dt;
      if (p.t <= 0) p.go.destroy();
    }
    this.graph.pendingDestroy = this.graph.pendingDestroy.filter((p) => p.t > 0 && !p.go.destroyed);
  }

  lateUpdate(dt: number) {
    for (const go of this.live()) {
      for (const f of go.fsms) f.lateUpdate();
      go.anim?.update(dt);
    }
  }

  /** ObjectBounce.OnCollisionEnter2D: reflect the sampled direction about the contact normal. */
  private objectBounce(go: GO, n: Vec2) {
    const ob = go.objectBounce;
    const b = go.body!;
    if (!(ob.speed > 1)) return;
    const vl = Math.hypot(ob.velocity.x, ob.velocity.y);
    const d = vl > 1e-5 ? { x: ob.velocity.x / vl, y: ob.velocity.y / vl } : { x: 0, y: 0 };
    const dot = d.x * n.x + d.y * n.y;
    let r = { x: d.x - 2 * dot * n.x, y: d.y - 2 * dot * n.y };
    const rl = Math.hypot(r.x, r.y);
    r = rl > 1e-5 ? { x: r.x / rl, y: r.y / rl } : { x: 0, y: 0 };
    const s = ob.speed * (go.bounceFactor * (0.8 + Math.random() * 0.4));
    b.vx = r.x * s;
    b.vy = r.y * s;
  }

  // ---------------------------------------------------------------- Recoil component

  private startRecoil(go: GO, dir: number, magnitude: number) {
    const r = go.recoil!;
    r.state = 1;
    r.dir = dir;
    r.speed = r.speedBase * magnitude;
    r.time = r.duration;
    r.sweeping = true;
    if (dir === 0 || dir === 2) go.sendEvent("RECOIL HORIZONTAL");
    go.sendEvent(dir === 2 ? "HIT LEFT" : dir === 0 ? "HIT RIGHT" : dir === 3 ? "HIT DOWN" : "HIT UP");
  }

  private updateRecoil(go: GO, dt: number) {
    const r = go.recoil!;
    if (r.state !== 1) return;
    if (r.sweeping && go.body) {
      // Recoil.UpdatePhysics: Sweep(bodyCollider, dir, 3 rays, skin 0.1).Check against layer 8, then Translate
      const d = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }][r.dir];
      const dist = r.speed * dt;
      if (dist > 0) {
        const b = go.body.bounds;
        const ext = { x: (b.x1 - b.x0) / 2, y: (b.y1 - b.y0) / 2 };
        // ColliderOffset = collider.offset * localScale (the body's world offset); origin = transform.position
        const off = { x: (b.x0 + b.x1) / 2 - go.body.x, y: (b.y0 + b.y1) / 2 - go.body.y };
        const lead = { x: off.x + ext.x * d.x, y: off.y + ext.y * d.y };
        const side = { x: ext.x * Math.abs(d.y), y: ext.y * Math.abs(d.x) };
        const SKIN = 0.1;
        let clipped = dist;
        for (let i = 0; i < 3; i++) {
          const k = 2 * (i / 2) - 1;
          const o = { x: go.body.x + lead.x + side.x * k - d.x * SKIN, y: go.body.y + lead.y + side.y * k - d.y * SKIN };
          const hit = this.graph.world.raycast(o, d, clipped + SKIN, 1 << Layer.TERRAIN);
          if (hit && hit.distance - SKIN < clipped) clipped = hit.distance - SKIN;
        }
        if (dist - clipped > 1.1920929e-7) r.sweeping = false;
        if (clipped > 1.1920929e-7) {
          go.body.x += d.x * clipped;
          go.body.y += d.y * clipped;
        }
      }
    }
    r.time -= dt;
    if (r.time <= 0) r.state = 0;
  }

  // ---------------------------------------------------------------- combat hooks

  hurtColliders(): Collider[] {
    const out: Collider[] = [];
    for (const go of this.live()) {
      if (go.layer !== Layer.ENEMIES || !go.box || !go.colliderEnabled) continue;
      // anything on the Enemies layer can be struck; damage routes up to a HealthManager
      const c = go.hurtCollider();
      if (c) out.push(c);
    }
    return out;
  }

  damageColliders(): Collider[] {
    const out: Collider[] = [];
    for (const go of this.live()) {
      if (!go.damageHero || go.damageHero.amount <= 0 || !go.box || !go.colliderEnabled) continue;
      const b = go.worldBox()!;
      out.push({ name: go.name, box: b, layer: go.layer, isTrigger: true, owner: go, damage: { ...go.damageHero } });
    }
    return out;
  }

  position(): Vec2 {
    return { x: 0, y: 0 };
  }

  /**
   * The slash's "damages_enemy" FSM: TAKE DAMAGE + TakeDamage on the struck collider,
   * then its parent and grandparent (CheckSendEventLimit: once per target per swing).
   */
  nailHit(s: NailSlash, c: Collider, hit: Omit<HitInstance, "source"> & { source: Vec2 }) {
    const go = c.owner as GO;
    let set = this.slashTargets.get(s);
    if (!set) this.slashTargets.set(s, (set = new Set()));
    let target: GO | null = go;
    for (let i = 0; i < 3 && target; i++, target = target.parent) {
      if (set.has(target)) continue;
      set.add(target);
      target.sendEvent("TAKE DAMAGE");
      target.health?.Hit({ ...hit, source: hit.source });
    }
  }

  /** Spells: same parent chain, no per-swing limit (HealthManager evasion spaces the hits). */
  damageTarget(c: Collider, hit: Omit<HitInstance, "source"> & { source: Vec2 }) {
    let target: GO | null = c.owner as GO;
    const seen = new Set<GO>();
    for (let i = 0; i < 3 && target; i++, target = target.parent) {
      if (seen.has(target)) continue;
      seen.add(target);
      target.sendEvent("TAKE DAMAGE");
      target.health?.Hit({ ...hit, source: hit.source });
    }
  }

  clearSlash(s: NailSlash) {
    this.slashTargets.delete(s);
  }

  // ---------------------------------------------------------------- drawing

  drawables(): Drawable[] {
    const alpha = this.fight.renderAlpha;
    const out: Drawable[] = [];
    for (const go of this.live()) {
      if (!go.anim || !go.lib || !go.meshVisible) continue;
      const lib = go.lib;
      out.push({
        sortLayer: 0, order: 0, z: go.z,
        draw: (v) => {
          v.setDepth(go.z);
          lib.draw(v.ctx, go.anim!.spriteFrame, go.renderX(alpha), go.renderY(alpha), go.worldScaleX * go.spriteScaleX, go.worldScaleY, 1, {
            color: go.color,
            flash: go.flash.fx,
          });
        },
      });
    }
    return out;
  }

  /** Debug: active FSM states. */
  debugStates() {
    return this.live().flatMap((go) => go.fsms.map((f) => `${go.name}/${f.name}: ${f.stateName}`));
  }
}

function overlaps(a: Box, b: Box) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

export async function loadFsm(url: string): Promise<FsmData> {
  const res = await fetch(assetUrl(url));
  if (!res.ok) throw new Error(`missing ${url}`);
  return res.json();
}

export { Time };
