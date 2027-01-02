// Runs a SceneGraph of FSM-driven GameObjects inside a Fight (implements the Enemy hooks).
import { KNIGHT_Z } from "../engine/audioSources";
import { type Box, type Collider, FIXED_DT, GRAVITY, Layer, layersCollide, polygonOverlapsBox, polygonsOverlap, type Vec2, type World } from "../engine/physics";
import { Time } from "../engine/time";
import { AttackTypes, HealthManager, type HitInstance, roundToInt } from "../enemy/healthManager";
import type { Enemy, Fight } from "../game/fight";
import type { TargetNode } from "../hero/charmHost";
import type { NailSlash } from "../hero/nailSlash";
import type { Drawable } from "../render/view";
import { loadJson } from "../engine/assets";
import { tinted } from "../render/prefabFx";
import "./actions";
import "./bossActions";
import { GO, SceneGraph } from "./gameObject";
import type { FsmHost } from "./host";
import { Fsm, GlobalVars } from "./runtime";
import type { FsmData } from "./types";

/** A collider taking part in trigger messages this physics step. */
interface TriggerShape { go: GO; box: Box; poly: Vec2[] | null; layer: number; isTrigger: boolean; rb: GO | null }

const DEG = Math.PI / 180;
const CLASH_LAYER = 16;

/** Blocker Shield/Pusher children Hit L, Hit R, Hit U: [cardinal direction, x mirror, PolygonCollider2D path]. */
const PUSHER_SIDE = [[-2.7236, -0.9537], [-2.5512, 0.0202], [-2.4568, 0.9653], [-1.8259, 1.4407], [-0.0681, 0.9039], [-0.0384, -3.106], [-1.4822, -2.5839], [-2.3851, -1.6204]];
const PUSHER_HITS: [number, number, number[][]][] = [
  [2, 1, PUSHER_SIDE],
  [0, -1, PUSHER_SIDE],
  [1, 1, [[-0.039, 2.1255], [-1.7896, 1.4165], [-0.0249, 0.8331], [1.6876, 1.4241]]],
];

export class FsmWorld implements Enemy {
  readonly name = "scene";
  active = true;
  health = null;
  readonly graph: SceneGraph;
  readonly globals = new GlobalVars();
  readonly heroGO: GO;
  /** Knight/HeroBox: the trigger the game's damage and "Player"-tag checks see (layer 20 Hero Box). */
  readonly heroBoxGO: GO;
  readonly cameraGO: GO;
  /** Stand-ins for the Knight's slash objects (tag "Nail Attack", layer 17, with a damages_enemy "direction"). */
  private slashProxies = new Map<NailSlash, GO>();
  /** Stand-ins for static world colliders (terrain) seen by trigger handlers. */
  private colliderProxies = new Map<Collider, GO>();
  /** Per-slash CheckSendEventLimit: targets already hit by the current swing. */
  private slashTargets = new Map<NailSlash, Set<GO>>();

  constructor(readonly fight: Fight, world: World, host: Omit<FsmHost, "hero" | "camera">) {
    this.graph = new SceneGraph(world);
    this.graph.globals = this.globals;
    this.heroGO = this.graph.create("Knight");
    this.heroGO.tag = "Player";
    this.heroGO.layer = Layer.PLAYER;
    this.heroGO.setPosition = (x, y) => {
      const b = this.fight.hero.body;
      b.prevX += x - b.x;
      b.prevY += y - b.y;
      b.x = this.heroGO.lx = x;
      b.y = this.heroGO.ly = y;
    };
    this.heroBoxGO = this.graph.create("HeroBox", this.heroGO);
    this.heroBoxGO.tag = "Player";
    this.heroBoxGO.layer = Layer.HERO_BOX;
    // _GameCameras/CameraParent (tag CameraParent, carries the CameraShake FSM) with its tk2dCamera child
    // (tag MainCamera) 38.1 units in front of the gameplay plane
    this.cameraGO = this.graph.create("CameraParent");
    this.cameraGO.tag = "CameraParent";
    const cam = this.graph.create("tk2dCamera", this.cameraGO);
    cam.tag = "MainCamera";
    cam.lz = -38.1;
    this.graph.beginRecoil = (go, dir, magnitude) => go.recoil?.state === 0 && this.startRecoil(go, dir, magnitude);
    this.graph.host = { ...host, hero: this.heroGO, camera: this.cameraGO };
    this.globals.get("CameraParent").value = this.cameraGO;
    this.globals.get("HeroLightObject").value = null;
    this.graph.colliderGO = (c) => {
      if (c.owner instanceof GO) return c.owner;
      for (const go of this.graph.objects) if (go.terrainCollider === c || go.solidCollider === c || go.worldColliders.includes(c)) return go;
      return this.colliderProxy(c);
    };
    this.syncHero();
  }

  /** Attach an FSM (JSON dump) to a GameObject. */
  addFsm(go: GO, data: FsmData, overrides?: Record<string, unknown>) {
    return new Fsm(go, data, this.graph, this.globals, overrides);
  }

  /**
   * HealthManager wired to the fight (hit effects, soul, death).
   * `hitEffects` replaces the default IHitEffectReciever (InfectedEnemyEffects: flashInfected + enemy_damage), e.g.
   * EnemyHitEffectsArmoured; `sendHitTo` is HealthManager.sendHitTo.
   */
  addHealth(go: GO, hp: number, opts: {
    enemyType?: number;
    onDeath?: (dir: number | null, type: AttackTypes) => void;
    onHit?: (h: HitInstance, dir: number) => void;
    hitEffects?: (h: HitInstance, dir: number) => void;
    sendHitTo?: GO;
    /** HealthManager.effectOrigin and its strikeNailPrefab ("Strike Nail R", nail and Generic hits). */
    effectOrigin?: Vec2;
    strikeEffect?: boolean;
  } = {}) {
    const f = this.fight;
    const hm = new HealthManager(hp, {
      sendEvent: (n) => go.sendEvent(n),
      position: () => ({ x: go.x, y: go.y }),
      hero: f.hero,
      freezeMoment: (t) => f.freezeMomentType(t),
      sendHitTo: opts.sendHitTo ? () => opts.sendHitTo!.sendEvent("HIT") : undefined,
      stunDamage: () => (go.fsm("Stun Control") ?? go.fsm("Stun"))?.processEventFrom("STUN DAMAGE", null),
      onHitEffects: (h, dir) => {
        if (!opts.hitEffects) go.flash.play("flashInfected");
        const eo = opts.effectOrigin ?? { x: 0, y: 0 };
        if (h.attackType === AttackTypes.Nail || h.attackType === AttackTypes.NailBeam) {
          const mx = (h.source.x + go.x) / 2 + eo.x, my = (h.source.y + go.y) / 2 + eo.y;
          const mz = (KNIGHT_Z + go.z) / 2;
          if (opts.strikeEffect) f.fx.strike(mx, my, mz);
          f.fx.nailImpact(mx, my, dir, mz);
        } else if (h.attackType === AttackTypes.Generic && opts.strikeEffect) {
          f.fx.strike(go.x + eo.x, go.y + eo.y, 0.0031);
        } else if (h.attackType === AttackTypes.Spell) {
          f.prefabFx.spawn("Fireball Hit", { x: go.x + eo.x, y: go.y + eo.y, z: 0.0031 });
        } else if (h.attackType === AttackTypes.SharpShadow) {
          f.prefabFx.spawn("Sharp Shadow Impact", { x: go.x + eo.x, y: go.y + eo.y, z: go.z }, { rot: Math.random() * 30 - 15 });
        }
        if (opts.hitEffects) opts.hitEffects(h, dir);
        else f.sfx("enemy_damage", 1, 0.75 + Math.random() * 0.5, { x: go.x, y: go.y, z: go.z }); // Audio Player Actor at transform.position
        if (go.recoil && go.recoil.state === 0) this.startRecoil(go, dir, h.magnitudeMultiplier);
        opts.onHit?.(h, dir);
      },
      onBlocked: () => {
        f.shake.event("EnemyKillShake");
        f.sfx("sword_hit_reject", 1, 0.75 + Math.random() * 0.5, { x: go.x, y: go.y, z: go.z });
      },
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
    hm.spellVulnerable = () => go.tag === "Spell Vulnerable";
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

  /** Unity calls Start on everything new before the frame's first FixedUpdate or Update, so no FSM sees another one's first step. */
  private startNew() {
    for (const go of this.live()) for (const f of go.fsms) f.startNew();
  }

  fixedUpdate() {
    this.syncHero();
    this.startNew();
    for (const go of this.live()) {
      for (const f of go.fsms) f.fixedUpdate();
      go.onFixedUpdate?.(FIXED_DT);
    }
    this.updateBlockerPusher();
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
    this.syncWorldColliders();
    for (const go of this.graph.objects) this.syncDetector(go);
    for (const go of this.live()) {
      if (!go.body || !go.simulated) continue;
      const rigid = go.body.rigid;
      if (rigid) {
        // free rotation: transform rotation / angular velocity written by actions (SetRotation, AddTorque2d…) reach
        // the body; a child collider that came or went rebuilds its shapes and mass
        if (go.rigidShapesChanged()) go.syncBodyShape();
        if (go.rot !== go.rigidRotSeen) {
          rigid.angle = ((go.rot + (go.parent ? go.parent.worldRot : 0)) * Math.PI) / 180;
          rigid.wake();
        }
        if (go.angularVelocity !== go.rigidAvSeen) {
          rigid.w = (go.angularVelocity * Math.PI) / 180;
          rigid.wake();
        }
      }
      if (rigid ? rigid.empty : !go.syncParts()) {
        // (a collider that is missing or a trigger touches nothing either) a dynamic Rigidbody2D without an enabled collider still moves under gravity, it just touches nothing
        const b = go.body;
        if (rigid) rigid.integrateFree(b, FIXED_DT, GRAVITY);
        else {
          b.prevX = b.x;
          b.prevY = b.y;
          if (!b.kinematic) b.vy += GRAVITY * b.gravityScale * FIXED_DT;
          if (b.drag && !b.kinematic) {
            b.vx /= 1 + FIXED_DT * b.drag;
            b.vy /= 1 + FIXED_DT * b.drag;
          }
          b.x += b.vx * FIXED_DT;
          b.y += b.vy * FIXED_DT;
        }
        if (rigid) this.syncRigidTransform(go);
        continue;
      }
      go.preStepVel = { x: go.body.vx, y: go.body.vy };
      const { enter, stay, exit } = go.body.step(world, FIXED_DT);
      if (rigid) this.syncRigidTransform(go);
      go.grounded = false;
      for (const c of enter) {
        if (c.normal.y > 0.5) go.grounded = true;
        if (go.bounceFactor) this.objectBounce(go, c.normal);
        for (const h of [...go.onCollisionEnter]) h(c);
      }
      for (const c of stay) {
        if (c.normal.y > 0.5) go.grounded = true;
        for (const h of [...go.onCollisionStay]) h(c);
      }
      for (const c of exit) for (const h of [...go.onCollisionExit]) h(c);
      this.syncDetector(go);
    }
    // Free bodies rotate inside their solver (contact torque, friction, angular drag). A frozen-rotation body ignores
    // angular velocity; only a kinematic one turns by it.
    for (const go of this.live()) {
      if (!go.body || go.body.rigid || !go.body.kinematic || go.angularVelocity === 0) continue;
      go.rot += go.angularVelocity * FIXED_DT;
    }
  }

  /** The free body's pose and spin back onto the transform (Rigidbody2D → Transform sync). */
  private syncRigidTransform(go: GO) {
    const r = go.body!.rigid!;
    go.rot = go.rigidRotSeen = (r.angle * 180) / Math.PI - (go.parent ? go.parent.worldRot : 0);
    go.angularVelocity = go.rigidAvSeen = (r.w * 180) / Math.PI;
  }

  /**
   * Colliders owned by objects follow them: an object's solid box (FK Terrain Block) is placed on the object and
   * every owned collider is enabled only while the object is active (deactivating "Break Floor" removes its boxes).
   */
  private syncWorldColliders() {
    for (const go of this.graph.objects) {
      if (!go.solidCollider && !go.terrainCollider && !go.worldColliders.length) continue;
      const on = go.activeInHierarchy && !go.destroyed;
      if (go.solidCollider) {
        const b = go.worldBox();
        if (b) go.solidCollider.box = b;
        if (!go.solidCollider.movable) {
          // its box follows the object: keep it out of World's static grid
          go.solidCollider.movable = true;
          this.graph.world.invalidate();
        }
        go.solidCollider.enabled = on && go.colliderEnabled;
      }
      if (go.terrainCollider) go.terrainCollider.enabled = on && go.colliderEnabled;
      for (const c of go.worldColliders) c.enabled = on;
    }
  }

  /** SendEventByName to every FSM (BroadcastAll) from the Knight's own FSMs, which this port doesn't run. */
  broadcast(event: string) {
    for (const f of this.graph.allFsms()) if (f.active) f.processEventFrom(event, null);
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

  /** Proxy GameObject for a slash (created once per slash object). */
  private slashProxy(sl: NailSlash) {
    let go = this.slashProxies.get(sl);
    if (!go) {
      go = this.graph.create(sl.def.name, this.heroGO);
      go.tag = "Nail Attack";
      go.layer = Layer.HERO_ATTACK;
      new Fsm(go, {
        gameObject: sl.def.name, name: "damages_enemy", startState: "Idle", events: [], globalTransitions: [],
        variables: { Float: { direction: 0 }, Int: { damageDealt: 0 } }, states: [{ name: "Idle", transitions: [], actions: [] }],
      }, this.graph, this.globals);
      // its child "Clash Tink" (nail_clash_tink on the enemy's nail reads the slash through GetParent)
      this.graph.create("Clash Tink", go).layer = CLASH_LAYER;
      this.slashProxies.set(sl, go);
    }
    return go;
  }

  private hitProxies = new Map<string, GO>();
  private hitProxy(key: string, tag: string) {
    let go = this.hitProxies.get(key);
    if (!go) {
      go = new GO(key, this.graph);
      go.tag = tag;
      go.layer = Layer.HERO_ATTACK;
      new Fsm(go, {
        gameObject: key, name: "damages_enemy", startState: "Idle", events: [], globalTransitions: [],
        variables: { Float: { direction: 0 }, Int: { damageDealt: 0 } }, states: [{ name: "Idle", transitions: [], actions: [] }],
      }, this.graph, this.globals);
      this.hitProxies.set(key, go);
    }
    return go;
  }

  private colliderProxy(c: Collider) {
    let go = this.colliderProxies.get(c);
    if (!go) {
      go = new GO(c.name, this.graph);
      go.layer = c.layer;
      this.colliderProxies.set(c, go);
    }
    return go;
  }

  /** Every collider that can take part in a trigger message this step. */
  private triggerShapes(): TriggerShape[] {
    const out = this.shapesScratch;
    out.length = 0;
    const hero = this.fight.hero;
    out.push({ go: this.heroGO, box: hero.body.bounds, poly: null, layer: Layer.PLAYER, isTrigger: false, rb: this.heroGO });
    out.push({ go: this.heroBoxGO, box: hero.heroBoxBounds(), poly: null, layer: Layer.HERO_BOX, isTrigger: true, rb: this.heroGO });
    for (const sl of Object.values(hero.slashes)) {
      if (!sl.polyEnabled) continue;
      const go = this.slashProxy(sl);
      go.fsms[0].vars.get("direction")!.value = sl.slashAngle;
      // Attacks/"Set Slash Damage": nailDamage (×1.5 rounded with Unbreakable Strength), read by ReceivedDamage
      const pd = hero.playerData;
      go.fsms[0].vars.get("damageDealt")!.value = pd.equipped(25) ? roundToInt(pd.nailDamage * 1.5) : pd.nailDamage;
      const poly = sl.worldPoly();
      out.push({ go, box: polyBounds(poly), poly, layer: Layer.HERO_ATTACK, isTrigger: true, rb: this.heroGO });
      const clash = sl.clashPoly();
      out.push({ go: go.children[0], box: polyBounds(clash), poly: clash, layer: CLASH_LAYER, isTrigger: true, rb: this.heroGO });
    }
    // spells, nail arts and beams: one object per collider, gone once the hit box is
    const live = new Set<string>();
    for (const h of this.fight.stepHits) {
      if (!h.tag || !h.key || h.damage <= 0) continue;
      live.add(h.key);
      const go = this.hitProxy(h.key, h.tag);
      go.fsms[0].vars.get("direction")!.value = h.direction;
      go.fsms[0].vars.get("damageDealt")!.value = h.damage;
      out.push({ go, box: polyBounds(h.poly), poly: h.poly, layer: Layer.HERO_ATTACK, isTrigger: true, rb: this.heroGO });
    }
    for (const [k, go] of this.hitProxies) {
      if (live.has(k)) continue;
      go.destroyed = true;
      this.hitProxies.delete(k);
    }
    const owned = this.ownedScratch;
    owned.clear();
    for (const go of this.graph.objects) {
      if (go.terrainCollider) owned.set(go.terrainCollider, go);
      if (go.solidCollider) owned.set(go.solidCollider, go);
      for (const c of go.worldColliders) owned.set(c, go);
      if (go === this.heroGO || go === this.heroBoxGO || go.tag === "Nail Attack" || go.solidCollider) continue;
      if (!go.colliderEnabled || !go.simulated || !go.activeInHierarchy) continue;
      const sh = colliderShape(go);
      if (!sh) continue;
      out.push({ go: go.colliderOf ?? go, box: sh.box, poly: sh.poly, layer: go.layer, isTrigger: sh.isTrigger, rb: rigidbodyOf(go) });
    }
    return out;
  }

  private shapesScratch: TriggerShape[] = [];
  private ownedScratch = new Map<Collider, GO>();
  private worldShapes = new Map<Collider, TriggerShape>();

  /**
   * Static physics-world colliders near `box` (hundreds in a room: found through the World's grid), each as one
   * reusable shape refreshed in place. Called after triggerShapes() (which fills ownedScratch).
   */
  private worldShapesNear(box: Box): TriggerShape[] {
    const out = this.nearScratch;
    out.length = 0;
    for (const c of this.graph.world.query(box.x0, box.y0, box.x1, box.y1)) {
      if (c.enabled === false || c.body || c.noQuery) continue;
      let sh = this.worldShapes.get(c);
      if (!sh) this.worldShapes.set(c, (sh = { go: this.heroGO, box: c.box, poly: null, layer: c.layer, isTrigger: false, rb: null }));
      sh.go = this.ownedScratch.get(c) ?? this.colliderProxy(c);
      sh.box = c.box;
      sh.layer = c.layer;
      sh.isTrigger = !!c.isTrigger;
      out.push(sh);
    }
    return out;
  }

  private nearScratch: TriggerShape[] = [];

  /**
   * OnTriggerEnter2D / Stay2D / Exit2D (PlayMakerUnity2DProxy delegates and native handlers) for objects that listen
   * for them: pairs whose layers interact (Physics2D matrix), at least one trigger, at least one rigidbody, and not
   * two colliders of the same rigidbody.
   */
  private triggers() {
    let shapes: TriggerShape[] | null = null;
    for (const go of this.live()) {
      if (!go.triggerEvents && !go.onTriggerEnter.size && !go.onTriggerStay.size && !go.onTriggerExit.size) continue;
      shapes ??= this.triggerShapes();
      this.triggersOf(go, go, go.triggerContacts, shapes);
      for (const k of go.moreColliders) this.triggersOf(go, k, k.triggerContacts, shapes);
      // a Rigidbody2D's object gets the messages of its children's colliders as well (a dung ball's Nail Detector)
      if (go.body) this.childTriggers(go, go, shapes);
    }
  }

  private childTriggers(body: GO, parent: GO, shapes: TriggerShape[]) {
    for (const part of parent.children) {
      if (part.body || part.destroyed || part.colliderOf === body) continue;
      let contacts = body.childContacts.get(part);
      if (part.box || part.poly) {
        if (!contacts) body.childContacts.set(part, (contacts = new Set()));
        this.triggersOf(body, part, contacts, shapes);
      }
      this.childTriggers(body, part, shapes);
    }
  }

  /** Contacts of `part`'s collider, told to `go` (the same object, or the one with the Rigidbody2D it belongs to). */
  private triggersOf(go: GO, part: GO, contacts: Set<GO>, shapes: TriggerShape[]) {
    if (!part.colliderEnabled || !part.activeInHierarchy) {
      if (contacts.size) this.exitAll(go, contacts);
      return;
    }
    const sh = colliderShape(part);
    if (!sh) return;
    const { box, poly, isTrigger } = sh;
    const rb = rigidbodyOf(part);
    const now = new Set<GO>();
    // moving shapes first, then nearby static colliders (in collider order), as before
    for (const list of [shapes, this.worldShapesNear(box)]) for (const o of list) {
      if (!overlaps(box, o.box)) continue; // cheapest test first: most shapes are far away
      if (o.go === part || o.go === part.colliderOf || (!isTrigger && !o.isTrigger) || (!rb && !o.rb) || (rb && rb === o.rb)) continue;
      if (!layersCollide(part.layer, o.layer)) continue;
      // exact shapes: polygon triggers and rotated boxes (a spinning Falling Barrel)
      if (poly && o.poly ? !polygonsOverlap(poly, o.poly) : poly ? !polygonOverlapsBox(poly, o.box) : o.poly && !polygonOverlapsBox(o.poly, box)) continue;
      now.add(o.go);
    }
    for (const o of now) {
      if (go.destroyed || !go.activeInHierarchy) break;
      if (!contacts.has(o)) {
        contacts.add(o);
        for (const h of [...go.onTriggerEnter]) h(o);
      } else {
        for (const h of [...go.onTriggerStay]) h(o);
      }
    }
    for (const o of [...contacts]) {
      if (now.has(o)) continue;
      contacts.delete(o);
      for (const h of [...go.onTriggerExit]) h(o);
    }
  }

  private exitAll(go: GO, contacts: Set<GO>) {
    for (const o of [...contacts]) {
      contacts.delete(o);
      for (const h of [...go.onTriggerExit]) h(o);
    }
  }

  update(dt: number) {
    this.syncHero();
    this.startNew();
    this.fight.cameraZoom = this.cameraGO.children[0].lz + 38.1; // tweens on the main camera's z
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
    for (const t of [...this.graph.tweens]) {
      if (!t.go.destroyed && !t.go.activeInHierarchy) continue; // a disabled component doesn't update
      if (t.go.destroyed || t.step()) this.graph.tweens = this.graph.tweens.filter((x) => x !== t);
    }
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
    go.onBounce?.();
  }

  // ---------------------------------------------------------------- Recoil component

  private startRecoil(go: GO, dir: number, magnitude: number) {
    const r = go.recoil!;
    if (dir === 1 && r.preventUp) return;
    r.state = 1;
    r.dir = dir;
    r.speed = r.speedBase * magnitude;
    r.time = r.duration;
    r.sweeping = true;
    if (dir === 0 || dir === 2) go.sendEvent("RECOIL HORIZONTAL");
    go.sendEvent(dir === 2 ? "HIT LEFT" : dir === 0 ? "HIT RIGHT" : dir === 3 ? "HIT DOWN" : "HIT UP");
  }

  private pusher = { serial: 0, time: 0, touched: new Set<string>() };

  /**
   * Knight/Charm Effects/Blocker Shield/Pusher (Baldur Shell): active for 0.2 s after a blocked hit. Its Hit L/R/U
   * triggers ("push_enemy") BeginRecoil enemies that have a Recoil component (magnitude 2, no damage).
   */
  private updateBlockerPusher() {
    const p = this.pusher, hero = this.fight.hero;
    if (hero.blockerPushSerial !== p.serial) {
      p.serial = hero.blockerPushSerial;
      p.time = 0.2;
      p.touched.clear();
    }
    if (p.time <= 0) return;
    p.time -= FIXED_DT;
    for (const [dir, sx, shape] of PUSHER_HITS) {
      const poly = shape.map(([x, y]) => ({ x: hero.body.x + 0.04 + 0.6938 * sx * x, y: hero.body.y - 0.17 + 0.6938 * y }));
      for (const go of this.live()) {
        if (go.layer !== Layer.ENEMIES || !go.recoil || p.touched.has(`${dir}:${go.id}`)) continue;
        const b = go.worldBox();
        if (!b || !polygonOverlapsBox(poly, b)) continue;
        p.touched.add(`${dir}:${go.id}`);
        if (go.recoil.state === 0) this.startRecoil(go, dir, 2);
      }
    }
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
      if ((go.layer !== Layer.ENEMIES && !go.nailTarget) || (!go.box && !go.poly) || !go.colliderEnabled || !go.simulated) continue;
      // anything on the Enemies layer can be struck; damage routes up to a HealthManager
      const c = go.hurtCollider();
      if (c) out.push(c);
    }
    return out;
  }

  node(c: Collider): TargetNode {
    const go = c.owner as GO;
    go.recoilBy ??= (dir, magnitude) => {
      if (go.recoil?.state === 0) this.startRecoil(go, dir, magnitude);
    };
    return go;
  }

  damageColliders(): Collider[] {
    const out: Collider[] = [];
    for (const go of this.live()) {
      const own = go.colliderOf ?? go;
      // HeroBox asks for an FSM called "damages_hero" before the DamageHero component
      const f = own.fsm("damages_hero"), int = (n: string) => Number(f!.vars.get(n)?.value ?? 0);
      const damage = f ? { amount: int("damageDealt"), hazardType: int("hazardType"), viaFsm: true } : own.damageHero;
      if (!damage || damage.amount <= 0 || (!go.box && !go.poly) || !go.colliderEnabled || !own.simulated) continue;
      const shape = go.hitShape()!;
      out.push({ name: own.name, ...shape, layer: go.layer, isTrigger: true, owner: own, damage: { ...damage } });
    }
    return out;
  }

  /** What the Dreamshield's trigger can meet: a nailed barrel (layer 17) no longer damages the Knight but still counts. */
  shieldColliders(): Collider[] {
    const out: Collider[] = [];
    for (const go of this.live()) {
      if ((!go.box && !go.poly) || !go.colliderEnabled || (go.layer !== Layer.PROJECTILES && go.layer !== Layer.HERO_ATTACK && go.layer !== Layer.ENEMY_ATTACK)) continue;
      out.push({ name: go.name, ...go.hitShape()!, layer: go.layer, isTrigger: true, owner: go });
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
      if (!go.meshVisible) continue;
      const label = go.label;
      if (label && label.alpha > 0) out.push({
        sortLayer: go.sortLayer, order: 1, z: go.z,
        draw: (v) => {
          v.setDepth(go.z);
          const ctx = v.ctx;
          ctx.save();
          ctx.translate(go.x, go.y + label.y);
          ctx.scale(0.01, -0.01);
          ctx.globalAlpha = label.alpha;
          ctx.font = `700 ${label.em * 100}px "Trajan Pro", TrajanPro-Bold, serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "#fff";
          ctx.fillText(label.text, 0, 0);
          ctx.restore();
        },
      });
      if (go.anim && go.lib) {
        const lib = go.lib;
        out.push({
          sortLayer: go.sortLayer, order: 0, z: go.z,
          draw: (v) => {
            v.setDepth(go.z);
            lib.draw(v.ctx, go.anim!.spriteFrame, go.renderX(alpha), go.renderY(alpha), go.worldScaleX * go.spriteScaleX, go.worldScaleY * go.spriteScaleY, 1, {
              color: go.color,
              flash: go.flash.fx,
            }, go.worldRot * DEG);
          },
        });
      } else if (go.sprite?.img) {
        const sp = go.sprite;
        out.push({
          sortLayer: go.sortLayer, order: go.spriteOrder, z: go.z,
          draw: (v) => {
            v.setDepth(go.z);
            const ctx = v.ctx;
            const w = sp.w / sp.ppu, h = sp.h / sp.ppu;
            ctx.save();
            ctx.translate(go.renderX(alpha), go.renderY(alpha));
            if (go.worldRot) ctx.rotate(go.worldRot * DEG);
            ctx.scale(go.worldScaleX, -go.worldScaleY);
            if (go.color[3] !== 1) ctx.globalAlpha = go.color[3];
            if (go.spriteBlend) ctx.globalCompositeOperation = go.spriteBlend;
            ctx.drawImage(tinted(sp.img!.src, sp.img!, go.color), -sp.pivot[0] * w, -(1 - sp.pivot[1]) * h, w, h);
            ctx.restore();
          },
        });
      }
    }
    return out;
  }
}

function overlaps(a: Box, b: Box) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function polyBounds(poly: Vec2[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

/**
 * An object's collider for trigger tests: its PolygonCollider2D (a trigger), else its BoxCollider2D — the exact
 * rotated quad when the object is rotated, as Physics2D overlaps it.
 */
function colliderShape(go: GO): { box: Box; poly: Vec2[] | null; isTrigger: boolean } | null {
  const poly = go.worldPoly();
  if (poly) return { box: polyBounds(poly), poly, isTrigger: !go.polySolid };
  if (go.rot === 0 && (!go.parent || go.parent.worldRot === 0)) {
    // the common case: an upright box (no quad to build)
    const box = go.worldBox();
    return box ? { box, poly: null, isTrigger: !!go.box?.isTrigger } : null;
  }
  const s = go.worldShape();
  if (!s) return null;
  return { box: s.box, poly: s.poly ?? null, isTrigger: !!go.box?.isTrigger };
}

/** The Rigidbody2D a collider belongs to: its own object's, else the closest ancestor's. */
function rigidbodyOf(go: GO): GO | null {
  for (let g: GO | null = go; g; g = g.parent) if (g.body) return g;
  return null;
}

export function loadFsm(url: string): Promise<FsmData> {
  return loadJson<FsmData>(url);
}

export { Time };
