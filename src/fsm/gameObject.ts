// Minimal Unity GameObject model for FSM-driven entities.
import { Body, type Box, type Collider, type ContactEvent, Layer, type RigidShape, type Vec2, type World } from "../engine/physics";
import { SpriteFlash } from "../engine/spriteFlash";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { HealthManager } from "../enemy/healthManager";
import type { AudioSourceSpec } from "../engine/spatial";
import type { FsmHost } from "./host";
import type { Fsm, GlobalVars } from "./runtime";

/** Minimal particle-emitter state driven by SetParticleEmission* actions. */
export interface ParticleEmitter {
  emitting: boolean;
  rate: number;
  speed: number;
  burst(n: number): void;
  /** ParticleSystem.Stop */
  stop?(): void;
}

export interface BoxColliderDef { offset: Vec2; size: Vec2; isTrigger: boolean }

/** tk2d sprite-definition collider, per library frame: a box (ColliderType.Box), null (None) or undefined (Unset). */
export type SpriteCollider = { offset: Vec2; size: Vec2 } | null | undefined;

/** A Unity Sprite drawn by a SpriteRenderer (centred on its pivot). */
export interface StaticSprite { img: HTMLImageElement | null; w: number; h: number; ppu: number; pivot: [number, number] }

let nextId = 1;

export class GO {
  readonly id = nextId++;
  name: string;
  tag = "Untagged";
  layer = 0;
  activeSelf = true;
  destroyed = false;
  parent: GO | null = null;
  children: GO[] = [];

  /** Local transform (relative to parent; world when parent is null). */
  lx = 0;
  ly = 0;
  lz = 0;
  sx = 1;
  sy = 1;
  rot = 0; // degrees, z
  /** Euler y rotation; 180 mirrors the object (and its children) along x, like a negative x scale. */
  ry = 0;

  /** Rigidbody2D (dynamic) + BoxCollider2D. */
  body: Body | null = null;
  bodyCollidesWith = 0;
  /** BoxCollider2D (local space) — the object's own collider. */
  box: BoxColliderDef | null = null;
  /** PolygonCollider2D trigger (local points), e.g. Battle Range; CircleCollider2D triggers are 24-gons. */
  poly: Vec2[] | null = null;
  colliderEnabled = true;

  // rendering
  lib: SpriteLibrary | null = null;
  anim: SpriteAnimator | null = null;
  meshVisible = true;
  /** Renderer.sortingLayer value. */
  sortLayer = 0;
  /** A world-space TextMeshPro label centred at (0, y): em height in units. */
  label: { text: string; y: number; em: number; alpha: number } | null = null;
  readonly flash = new SpriteFlash();
  color: [number, number, number, number] = [1, 1, 1, 1];
  spriteScaleX = 1;
  spriteScaleY = 1;
  /** SpriteRenderer art (barrels, floor pieces…); drawn when there is no tk2d animator. */
  sprite: StaticSprite | null = null;
  /** tk2dSprite boxCollider2D driven by the shown sprite (tk2dBaseSprite.UpdateCollider), by library frame. */
  spriteColliders: SpriteCollider[] | null = null;
  /**
   * Rigidbody2D angular velocity (degrees/s). With free rotation (enableRotation) the body's solver owns it and the
   * transform rotation; actions writing either are picked up before the next physics step.
   */
  angularVelocity = 0;
  /** Touching ground this physics step (a contact with an upward normal). */
  grounded = false;
  /** Rotational inertia for AddTorque2d on bodies whose rotation is not simulated (free bodies use their shapes'). */
  inertia = 0;
  /** PolygonCollider2D paths (local, unscaled) of a free-rotation body; null = its BoxCollider2D. */
  rigidPolys: Vec2[][] | null = null;
  /** CircleCollider2D on this object: on a child without a rigidbody it is part of the parent's body (Staff Head). */
  circle: { offset: Vec2; r: number; friction?: number } | null = null;
  /** go.rot / angularVelocity as last synced with the free body (to detect writes by actions). */
  rigidRotSeen = NaN;
  rigidAvSeen = NaN;
  private rigidChildKey = "";
  /** Native components by type name (Walker, AlertRange, LineOfSightDetector…) for GetComponent & co. */
  readonly components = new Map<string, unknown>();
  /** AudioSource.pitch */
  audioPitch = 1;
  /** MonoBehaviour methods reachable through SendMessage (flashArmoured, FreezeMoment…). */
  readonly messages = new Map<string, (arg?: unknown) => unknown>();
  /** An Attack-layer object the nail can strike and pogo off (Falling Barrel): listed with the hurt colliders. */
  nailTarget = false;
  /** Track trigger contacts for this object's collider (it has trigger handlers, possibly added later). */
  triggerEvents = false;
  /** ObjectPool recycle (RecycleSelf, RecycleAfter2dtkAnimation); destroys the object unless overridden. */
  onRecycle: (() => void) | null = null;
  /** MonoBehaviour.OnEnable / OnDisable of native components (DeactivateAfter2dtkAnimation, CameraLockArea…). */
  onEnable: (() => void) | null = null;
  onDisable: (() => void) | null = null;

  health: HealthManager | null = null;
  damageHero: { amount: number; hazardType: number; shadowDashHazard: boolean } | null = null;
  /** HealthManager "battleScene" link. */
  battleScene: GO | null = null;

  fsms: Fsm[] = [];
  /** Native (C#-component) handlers for events sent to this object. */
  nativeEvents: ((name: string) => void)[] = [];
  /** Native handlers for SetFsmBool/Int/String aimed at FSMs we don't simulate (CameraShake, Area Title…). */
  nativeVarSetters: ((fsm: string, variable: string, value: unknown) => void)[] = [];
  /** World terrain collider driven by SetCollider (battle gates). */
  terrainCollider: Collider | null = null;
  /** Other physics-world colliders owned by this object (removed on destroy). */
  worldColliders: Collider[] = [];
  /**
   * The object's own box is also a solid world collider (FK Terrain Block): FsmWorld keeps the collider's box on
   * the object and enables it while the object is active and its collider enabled.
   */
  solidCollider: Collider | null = null;
  particles: ParticleEmitter | null = null;

  // AudioSource
  /** The AudioSource's spatial settings (null: the object has no AudioSource we know of; plays 2D). */
  audioSpec: AudioSourceSpec | null = null;
  audioClip: string | null = null;
  audioLoop = false;
  audioVolume = 1;
  audioHandle: { stop(): void } | null = null;

  // PlayMakerUnity2DProxy delegate lists (actions register on enter, remove on exit)
  readonly onCollisionEnter = new Set<(c: ContactEvent) => void>();
  readonly onCollisionStay = new Set<(c: ContactEvent) => void>();
  readonly onCollisionExit = new Set<(c: ContactEvent) => void>();
  readonly onTriggerEnter = new Set<(other: GO) => void>();
  readonly onTriggerStay = new Set<(other: GO) => void>();
  readonly onTriggerExit = new Set<(other: GO) => void>();
  /** Objects currently inside this trigger. */
  triggerContacts = new Set<GO>();
  /** Recoil component (enemy knockback when hit). */
  recoil: { speedBase: number; duration: number; state: 0 | 1; dir: number; speed: number; time: number; sweeping: boolean; preventUp?: boolean } | null = null;
  /** EnemyDreamnailReaction: convoTitle and convoAmount. */
  dream: { title: string; amount: number } | null = null;
  recoilBy: ((dir: number, magnitude: number) => void) | undefined = undefined;
  /** ObjectBounce.bounceFactor (0 = no ObjectBounce component). */
  bounceFactor = 0;
  /** ObjectBounce's sound, when it has one. */
  onBounce: (() => void) | null = null;
  /** ObjectBounce private state: speed/direction sampled every 4th FixedUpdate; lastPos starts at (0,0) as in Unity. */
  objectBounce = { speed: 0, velocity: { x: 0, y: 0 } as Vec2, lastPos: { x: 0, y: 0 } as Vec2, stepCounter: 0 };
  /** Velocity before the last physics step. */
  preStepVel: Vec2 = { x: 0, y: 0 };
  /**
   * A second collider on this rigidbody on its own layer (the flies' "EnemyDetector", layer 24 "Bouncer", which
   * collides with other Bouncers). `real` is the actual box (for raycasts); `proxy` is the same contact expressed
   * for this port's single-box sweep: the other body's main box must stay detector-width away.
   */
  detector: { offset: Vec2; size: Vec2; real: Collider; proxy: Collider } | null = null;
  /** Per-frame hook for small native MonoBehaviours (Corpse, SpinSelfSimple...). */
  onUpdate: ((dt: number) => void) | null = null;

  constructor(name: string, readonly graph: SceneGraph) {
    this.name = name;
  }

  // ---- hierarchy / transform

  addChild(c: GO) {
    c.parent = this;
    this.children.push(c);
    return c;
  }

  /** GameObject.SetActive: OnEnable runs when the object becomes active in the hierarchy. */
  setActive(v: boolean) {
    const was = this.activeInHierarchy;
    if (was && !v) this.notifyDisable();
    this.activeSelf = v;
    if (!was && this.activeInHierarchy) {
      const enable = (g: GO) => {
        if (!g.activeSelf) return;
        g.onEnable?.();
        for (const f of [...g.fsms]) f.onEnable();
        for (const c of g.children) enable(c);
      };
      enable(this);
    }
  }

  private notifyDisable() {
    const disable = (g: GO) => {
      if (!g.activeSelf) return;
      g.onDisable?.();
      for (const f of [...g.fsms]) f.onDisable();
      g.flash?.cancel(); // SpriteFlash.OnDisable
      for (const c of g.children) disable(c);
    };
    disable(this);
  }

  get activeInHierarchy(): boolean {
    return !this.destroyed && this.activeSelf && (!this.parent || this.parent.activeInHierarchy);
  }

  /** World scale (product of the chain); a 180° y rotation mirrors x. */
  get worldScaleX(): number {
    return this.sx * (this.ry === 180 ? -1 : 1) * (this.parent ? this.parent.worldScaleX : 1);
  }
  get worldScaleY(): number {
    return this.sy * (this.parent ? this.parent.worldScaleY : 1);
  }

  // Rigidbody objects live in world space (Unity moves the transform from the body).
  get x(): number {
    if (this.body) return this.body.x;
    return this.parent ? this.parent.x + this.localOffset(this.parent)[0] : this.lx;
  }
  get y(): number {
    if (this.body) return this.body.y;
    return this.parent ? this.parent.y + this.localOffset(this.parent)[1] : this.ly;
  }

  /** Local position in the parent's frame: scaled, then rotated by the parent's world rotation. */
  private localOffset(p: GO): [number, number] {
    const ox = this.lx * p.worldScaleX, oy = this.ly * p.worldScaleY;
    const r = p.worldRot;
    if (r === 0) return [ox, oy];
    const c = Math.cos((r * Math.PI) / 180), s = Math.sin((r * Math.PI) / 180);
    return [ox * c - oy * s, ox * s + oy * c];
  }

  /** Interpolated render position (Rigidbody2D interpolation). */
  renderX(alpha: number): number {
    if (this.body) return this.body.prevX + (this.body.x - this.body.prevX) * alpha;
    return this.parent ? this.parent.renderX(alpha) + this.localOffset(this.parent)[0] : this.lx;
  }
  renderY(alpha: number): number {
    if (this.body) return this.body.prevY + (this.body.y - this.body.prevY) * alpha;
    return this.parent ? this.parent.renderY(alpha) + this.localOffset(this.parent)[1] : this.ly;
  }
  get z(): number {
    return this.parent ? this.parent.z + this.lz : this.lz;
  }

  setPosition(x: number, y: number) {
    const dx = x - this.x, dy = y - this.y;
    // children with their own rigidbodies follow the parent transform
    const moveBodies = (g: GO) => {
      for (const c of g.children) {
        if (c.body) {
          c.body.x += dx;
          c.body.y += dy;
          c.body.prevX += dx;
          c.body.prevY += dy;
        } else moveBodies(c);
      }
    };
    if (!this.body) moveBodies(this);
    if (this.parent && !this.body) {
      // inverse of localOffset: un-rotate by the parent's rotation, then un-scale
      let ox = x - this.parent.x, oy = y - this.parent.y;
      const r = this.parent.worldRot;
      if (r !== 0) {
        const c = Math.cos((r * Math.PI) / 180), s = Math.sin((r * Math.PI) / 180);
        [ox, oy] = [ox * c + oy * s, -ox * s + oy * c];
      }
      this.lx = ox / this.parent.worldScaleX;
      this.ly = oy / this.parent.worldScaleY;
    } else {
      this.lx = x;
      this.ly = y;
    }
    if (this.body) {
      this.body.x = this.body.prevX = x;
      this.body.y = this.body.prevY = y;
    }
  }

  setScaleX(v: number) {
    this.sx = v;
    this.syncBodyShape();
  }

  setScaleY(v: number) {
    this.sy = v;
    this.syncBodyShape();
  }

  /** Keep the physics body's collider in sync with transform scale. */
  syncBodyShape() {
    if (!this.body || !this.box) return;
    const ax = Math.abs(this.worldScaleX), ay = Math.abs(this.worldScaleY);
    this.body.offset = { x: this.box.offset.x * ax, y: this.box.offset.y * ay };
    this.body.size = { x: this.box.size.x * ax, y: this.box.size.y * ay };
    this.body.scaleX = Math.sign(this.worldScaleX) || 1;
    if (this.body.rigid) {
      this.rigidChildKey = this.compoundKey();
      this.body.setRigidShapes(this.bodyShapes());
    }
  }

  /**
   * Free the Rigidbody2D's rotation (constraints without freezeRotation): its collider (BoxCollider2D, or the given
   * PolygonCollider2D paths) and the circle colliders of child objects become rotating shapes solved like Box2D,
   * starting from the current transform rotation. Angular drag: Rigidbody2D.angularDamping.
   */
  enableRotation(opts: { polys?: Vec2[][]; angularDamping?: number } = {}) {
    if (!this.body) return;
    this.rigidPolys = opts.polys ?? null;
    this.body.setRigidShapes([]);
    this.body.rigid!.angularDamping = opts.angularDamping ?? 0.05;
    this.syncBodyShape();
    this.syncRigidPose();
  }

  /** Teleport the free body to the transform's rotation and angular velocity (activation, SetRotation…). */
  syncRigidPose() {
    const r = this.body?.rigid;
    if (!r) return;
    r.angle = ((this.rot + (this.parent ? this.parent.worldRot : 0)) * Math.PI) / 180;
    r.w = (this.angularVelocity * Math.PI) / 180;
    this.rigidRotSeen = this.rot;
    this.rigidAvSeen = this.angularVelocity;
    r.wake();
  }

  /** Collider geometry of the free body in body space: pivot at the origin, transform scale applied, unrotated. */
  bodyShapes(): RigidShape[] {
    const sx = this.worldScaleX, sy = this.worldScaleY;
    const friction = this.body?.friction ?? 0;
    const out: RigidShape[] = [];
    const polys = this.rigidPolys ?? (this.box ? [[
      { x: this.box.offset.x - this.box.size.x / 2, y: this.box.offset.y - this.box.size.y / 2 },
      { x: this.box.offset.x + this.box.size.x / 2, y: this.box.offset.y - this.box.size.y / 2 },
      { x: this.box.offset.x + this.box.size.x / 2, y: this.box.offset.y + this.box.size.y / 2 },
      { x: this.box.offset.x - this.box.size.x / 2, y: this.box.offset.y + this.box.size.y / 2 },
    ]] : []);
    if (this.colliderEnabled) for (const p of polys) out.push({ kind: "poly", v: p.map((q) => ({ x: q.x * sx, y: q.y * sy })), friction });
    for (const c of this.children) {
      if (!c.circle || c.body || !c.activeSelf || c.destroyed || !c.colliderEnabled) continue;
      // the child's offset is in its own (rotated, scaled) frame; its position is in this object's scaled frame
      const r = (c.rot * Math.PI) / 180, ox = c.circle.offset.x * c.sx, oy = c.circle.offset.y * c.sy;
      const lx = c.lx + ox * Math.cos(r) - oy * Math.sin(r), ly = c.ly + ox * Math.sin(r) + oy * Math.cos(r);
      const scale = Math.max(Math.abs(c.sx * sx), Math.abs(c.sy * sy));
      out.push({ kind: "circle", c: { x: lx * sx, y: ly * sy }, r: c.circle.r * scale, friction: c.circle.friction ?? 0 });
    }
    return out;
  }

  private compoundKey() {
    let k = this.colliderEnabled ? "1" : "0";
    for (const c of this.children) if (c.circle && !c.body && c.activeSelf && !c.destroyed && c.colliderEnabled) k += `,${c.id}`;
    return k;
  }

  /** A child collider of the free body was enabled, disabled or destroyed (Box2D then rebuilds the mass data). */
  rigidShapesChanged() {
    return !!this.body?.rigid && this.compoundKey() !== this.rigidChildKey;
  }

  /** World-space AABB of the BoxCollider2D. */
  worldBox(): Box | null {
    const b = this.box;
    if (!b) return null;
    const sx = this.worldScaleX, sy = this.worldScaleY, x = this.x, y = this.y;
    // cached until the transform or collider changes (most objects are at rest most of the time; boxes are
    // never modified by callers)
    const k = this.boxKey;
    if (this.boxCache && k[0] === x && k[1] === y && k[2] === sx && k[3] === sy && k[4] === b.offset.x && k[5] === b.offset.y
      && k[6] === b.size.x && k[7] === b.size.y) return this.boxCache;
    const cx = x + b.offset.x * sx, cy = y + b.offset.y * sy;
    const hw = (b.size.x * Math.abs(sx)) / 2, hh = (b.size.y * Math.abs(sy)) / 2;
    k[0] = x; k[1] = y; k[2] = sx; k[3] = sy; k[4] = b.offset.x; k[5] = b.offset.y; k[6] = b.size.x; k[7] = b.size.y;
    return (this.boxCache = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh });
  }

  private boxCache: Box | null = null;
  private boxKey = new Float64Array(8);
  private shapeCache: { box: Box; poly?: Vec2[] } | null = null;
  private shapeBox: Box | null = null;
  private shapeRot = NaN;

  worldPoly(): Vec2[] | null {
    if (!this.poly) return null;
    const sx = this.worldScaleX, sy = this.worldScaleY, r = (this.worldRot * Math.PI) / 180;
    const c = Math.cos(r), s = Math.sin(r), x = this.x, y = this.y;
    return this.poly.map((p) => ({ x: x + p.x * sx * c - p.y * sy * s, y: y + p.x * sx * s + p.y * sy * c }));
  }

  get velocity(): Vec2 {
    return this.body ? { x: this.body.vx, y: this.body.vy } : { x: 0, y: 0 };
  }

  setVelocity(x: number | null, y: number | null) {
    if (!this.body) return;
    if (x !== null) this.body.vx = x;
    if (y !== null) this.body.vy = y;
  }

  // ---- components

  setAnimation(lib: SpriteLibrary, defaultClip?: string, spriteColliders?: SpriteCollider[]) {
    this.lib = lib;
    this.anim = new SpriteAnimator(lib, defaultClip);
    if (spriteColliders) {
      this.spriteColliders = spriteColliders;
      this.anim.onSpriteChanged = (f) => this.applySpriteCollider(f);
    }
  }

  /**
   * tk2dBaseSprite.UpdateCollider (Physics2D): a Box sprite sets the BoxCollider2D offset/size and re-enables it,
   * None disables it, Unset leaves it alone. (tk2dSprite._scale is 1 for every sprite this is used on.)
   */
  applySpriteCollider(frame: number) {
    const d = this.spriteColliders?.[frame];
    if (d === undefined) return;
    if (d === null) {
      this.colliderEnabled = false;
      return;
    }
    this.box = { offset: d.offset, size: d.size, isTrigger: this.box?.isTrigger ?? false };
    this.colliderEnabled = true;
    this.syncBodyShape();
  }

  /** Object.Recycle (pooled prefabs); destroys unless the pool overrides it. */
  recycle() {
    if (this.onRecycle) this.onRecycle();
    else this.destroy();
  }

  addBody(world: World, box: BoxColliderDef, gravityScale: number, collidesWith = 1 << Layer.TERRAIN) {
    this.box = box;
    this.body = new Body({ x: 0, y: 0 }, { x: 1, y: 1 }, 0, collidesWith);
    this.body.gravityScale = gravityScale;
    this.bodyCollidesWith = collidesWith;
    this.body.x = this.body.prevX = this.lx;
    this.body.y = this.body.prevY = this.ly;
    this.syncBodyShape();
    void world;
  }

  fsm(name: string) {
    return this.fsms.find((f) => f.name === name);
  }

  /** FSMUtility.SendEventToGameObject — every FSM on this object. */
  sendEvent(name: string, sentBy: Fsm | null = null) {
    for (const h of this.nativeEvents) h(name);
    for (const f of [...this.fsms]) f.processEventFrom(name, sentBy);
  }

  /** SendEventToGameObject(…, isRecursive): this object's FSMs, then every child's. */
  sendEventRecursive(name: string) {
    this.sendEvent(name);
    for (const c of [...this.children]) if (c.activeInHierarchy) c.sendEventRecursive(name);
  }

  find(childName: string): GO | null {
    for (const c of this.children) if (c.name === childName) return c;
    return null;
  }

  destroy() {
    if (this.destroyed) return;
    if (this.activeInHierarchy) this.notifyDisable();
    this.destroyed = true;
    this.audioHandle?.stop();
    // colliders this object owns in the physics world go with it
    const world = this.graph.world;
    const owned = new Set<Collider>();
    if (this.detector) owned.add(this.detector.real).add(this.detector.proxy);
    if (this.terrainCollider) owned.add(this.terrainCollider);
    for (const c of this.worldColliders) owned.add(c);
    if (this.solidCollider) owned.add(this.solidCollider);
    if (owned.size) {
      for (const c of owned) c.enabled = false;
      world.colliders = world.colliders.filter((c) => !owned.has(c));
    }
    for (const c of [...this.children]) c.destroy();
    this.graph.remove(this);
  }

  /** A pseudo Collider for hit tests (nail etc.). */
  hurtCollider(): Collider | null {
    const shape = this.hitShape();
    if (!shape) return null;
    return { name: this.name, ...shape, layer: this.layer, isTrigger: true, owner: this, enabled: this.colliderEnabled && this.activeInHierarchy };
  }

  /** The collider hit tests use: the PolygonCollider2D / CircleCollider2D when the object has one, else its box. */
  hitShape(): { box: Box; poly?: Vec2[] } | null {
    const poly = this.worldPoly();
    if (!poly) return this.worldShape();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of poly) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    return { box: { x0, y0, x1, y1 }, poly };
  }

  /** World z rotation (degrees) including parents. */
  get worldRot(): number {
    return this.rot + (this.parent ? this.parent.worldRot : 0);
  }

  /**
   * The BoxCollider2D in world space: its bounds, plus the exact rotated quad when the object is rotated
   * (e.g. a spinning barrel), so hit tests use the real shape.
   */
  worldShape(): { box: Box; poly?: Vec2[] } | null {
    const box = this.worldBox();
    if (!box || !this.box) return null;
    const r = this.worldRot;
    // same transform as last time (worldBox returned its cached box) → same shape
    if (this.shapeCache && this.shapeBox === box && this.shapeRot === r) return this.shapeCache;
    this.shapeBox = box;
    this.shapeRot = r;
    if (Math.abs(r % 360) < 1e-6) return (this.shapeCache = { box });
    const sx = this.worldScaleX, sy = this.worldScaleY;
    const c = Math.cos((r * Math.PI) / 180), s = Math.sin((r * Math.PI) / 180);
    const { offset: o, size: z } = this.box;
    const poly: Vec2[] = new Array(4);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < 4; i++) {
      const u = i === 0 || i === 3 ? -0.5 : 0.5, v = i < 2 ? -0.5 : 0.5;
      const lx = (o.x + u * z.x) * sx, ly = (o.y + v * z.y) * sy;
      const px = this.x + lx * c - ly * s, py = this.y + lx * s + ly * c;
      poly[i] = { x: px, y: py };
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
    return (this.shapeCache = { box: { x0, y0, x1, y1 }, poly });
  }
}

/** One iTween on an object: `step` runs once per Update and returns true when it has completed. */
export interface Tween { go: GO; type: string; step(): boolean }

/** All GameObjects of a fight, plus lookup helpers used by FSM actions. */
export class SceneGraph {
  objects: GO[] = [];
  /** Factories for prefabs referenced by CreateObject / SpawnObjectFromGlobalPool, keyed by prefab name. */
  prefabs = new Map<string, (pos: Vec2, rotZ: number) => GO | null>();
  host!: FsmHost;
  globals!: GlobalVars;
  /** Object.Destroy(go, delay) */
  pendingDestroy: { go: GO; t: number }[] = [];
  /** Running iTween components (they outlive the FSM state that started them unless it stops them). */
  tweens: Tween[] = [];
  /** Collider2D.gameObject for a physics-world collider (FsmWorld adds stand-ins for scene terrain). */
  colliderGO: (c: Collider) => GO | null = (c) => (c.owner instanceof GO ? c.owner : null);

  constructor(readonly world: World) {}

  create(name: string, parent: GO | null = null) {
    const go = new GO(name, this);
    if (parent) parent.addChild(go);
    this.objects.push(go);
    return go;
  }

  remove(go: GO) {
    this.objects = this.objects.filter((o) => o !== go);
    if (go.parent) go.parent.children = go.parent.children.filter((c) => c !== go);
  }

  findByName(name: string) {
    return this.objects.find((o) => o.name === name && !o.destroyed) ?? null;
  }

  findByTag(tag: string) {
    return this.objects.find((o) => o.tag === tag && !o.destroyed && o.activeInHierarchy) ?? null;
  }

  /** Resolve a scene path like "_Enemies/Giant Fly/Snore" (prefix path segments may be absent). */
  findByPath(path: string) {
    const parts = path.split("/");
    const leaf = parts[parts.length - 1];
    const candidates = this.objects.filter((o) => o.name === leaf && !o.destroyed);
    if (candidates.length <= 1) return candidates[0] ?? null;
    for (const c of candidates) {
      let p: GO | null = c.parent;
      let i = parts.length - 2;
      let ok = true;
      while (i >= 0 && p) {
        if (p.name !== parts[i]) { ok = false; break; }
        p = p.parent;
        i--;
      }
      if (ok) return c;
    }
    return candidates[0];
  }

  allFsms() {
    return this.objects.flatMap((o) => o.fsms);
  }
}
