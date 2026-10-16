// Runs a SceneGraph of FSM-driven GameObjects inside a Fight (implements the Enemy hooks).
import { type Box, type Collider, FIXED_DT, Layer, polyOverlapsBox, type Vec2, type World } from "../engine/physics";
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
    this.cameraGO = this.graph.create("CameraParent");
    this.cameraGO.tag = "MainCamera";
    this.cameraGO.lz = -38.1;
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
    // physics
    const world = this.graph.world;
    for (const go of this.live()) {
      if (!go.body || !go.colliderEnabled) continue;
      go.preStepVel = { x: go.body.vx, y: go.body.vy };
      const { enter, stay, exit } = go.body.step(world, FIXED_DT);
      for (const c of enter) {
        if (go.bounceFactor && c.normal.y > 0.5 && -go.preStepVel.y > 1) go.body.vy = -go.preStepVel.y * go.bounceFactor;
        for (const h of [...go.onCollisionEnter]) h(c);
      }
      for (const c of stay) for (const h of [...go.onCollisionStay]) h(c);
      for (const c of exit) for (const h of [...go.onCollisionExit]) h(c);
    }
    this.triggers();
  }

  /** Trigger colliders (Battle Range…) vs the Knight's collider. */
  private triggers() {
    const hb = this.fight.hero.body.bounds;
    for (const go of this.live()) {
      if (!go.onTriggerEnter.size && !go.onTriggerStay.size && !go.onTriggerExit.size) continue;
      const poly = go.worldPoly();
      const box = go.worldBox();
      const inside = poly ? polyOverlapsBox(poly, hb) : box ? overlaps(box, hb) : false;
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

  // ---------------------------------------------------------------- Recoil component

  private startRecoil(go: GO, dir: number, magnitude: number) {
    const r = go.recoil!;
    r.state = 1;
    r.dir = dir;
    r.speed = r.speedBase * magnitude;
    r.time = r.duration;
    r.sweeping = true;
    go.sendEvent(dir === 2 ? "HIT LEFT" : dir === 0 ? "HIT RIGHT" : dir === 3 ? "HIT DOWN" : "HIT UP");
    if (dir === 0 || dir === 2) go.sendEvent("RECOIL HORIZONTAL");
  }

  private updateRecoil(go: GO, dt: number) {
    const r = go.recoil!;
    if (r.state !== 1) return;
    if (r.sweeping && go.body) {
      const d = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }][r.dir];
      let dist = r.speed * dt;
      const b = go.body.bounds;
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      const half = d.x !== 0 ? (b.x1 - b.x0) / 2 : (b.y1 - b.y0) / 2;
      const hit = this.graph.world.raycast({ x: cx, y: cy }, d, half + dist, 1 << Layer.TERRAIN);
      if (hit) {
        dist = Math.max(0, hit.distance - half - 0.01);
        r.sweeping = false;
      }
      go.body.x += d.x * dist;
      go.body.y += d.y * dist;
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
