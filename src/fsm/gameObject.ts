// Minimal Unity GameObject model for FSM-driven entities.
import { Body, type Box, type Collider, type ContactEvent, Layer, collisionMask, type RigidShape, type Vec2, type World } from "../engine/physics";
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
const NON_BOUNCER = new Set(["NonBouncer"]), SHROOM = new Set(["BounceShroom"]);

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
  /** Never active so far: the body isn't simulated yet and the object moves with its parents (a corpse and its pieces). */
  asleep = false;
  /** BoxCollider2D (local space) — the object's own collider. */
  box: BoxColliderDef | null = null;
  /** Rigidbody2D.simulated: off, the body neither moves nor touches anything. */
  simulated = true;
  /** PolygonCollider2D trigger (local points), e.g. Battle Range; CircleCollider2D triggers are 24-gons. */
  poly: Vec2[] | null = null;
  colliderEnabled = true;
  /** Which Collider2D components this object (or this further collider of it) stands for; unset on hand-built objects. */
  kinds: Set<string> | null = null;

  /** GetComponent<BoxCollider2D>() and its kin, when an object has several colliders. */
  colliderPart(kind: "box" | "circle" | "polygon"): GO | null {
    if (!this.kinds) return this;
    return [this as GO, ...this.moreColliders].find((p) => p.kinds?.has(kind)) ?? null;
  }
  /** `poly` belongs to a solid collider, not a trigger. */
  polySolid = false;
  /** Solid colliders of a child without a rigidbody: part of the parent's body (Moss Charger's hit shapes). Local points. */
  solidPolys: Vec2[][] | null = null;
  /** NonBouncer.active: the nail neither recoils nor bounces off it. */
  nonBouncer = false;
  /** BounceShroom: the nail throws the Knight back further, and a downward slash bounces him high. */
  shroom = false;
  /** The Knight's own physics body, for actions aimed at him (his object here has none). */
  outsideBody: Body | null = null;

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
  /** SpriteRenderer: blend mode of its material (UI/BlendModes/Screen…) and sorting order. */
  spriteBlend: GlobalCompositeOperation | null = null;
  spriteOrder = 0;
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
  readonly messages = new Map<string, (arg?: any, arg2?: any) => unknown>();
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
  /** EventRegister.OnReceivedEvent */
  registerHandlers: ((event: string) => void)[] = [];
  /** Native (C#-component) handlers for events sent to this object. */
  nativeEvents: ((name: string) => void)[] = [];
  /** Native handlers for SetFsmBool/Int/String aimed at FSMs we don't simulate (CameraShake, Area Title…). */
  /** FSM variables of FSMs that are not ported as such, by "fsm/variable" (GetFsmBool & co. read them). */
  nativeVars = new Map<string, unknown>();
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
  audioHandle: { stop(): void; gain?: { value: number } } | null = null;

  // PlayMakerUnity2DProxy delegate lists (actions register on enter, remove on exit)
  readonly onCollisionEnter = new Set<(c: ContactEvent) => void>();
  readonly onCollisionStay = new Set<(c: ContactEvent) => void>();
  readonly onCollisionExit = new Set<(c: ContactEvent) => void>();
  readonly onTriggerEnter = new Set<(other: GO) => void>();
  readonly onTriggerStay = new Set<(other: GO) => void>();
  readonly onTriggerExit = new Set<(other: GO) => void>();
  /** Objects currently inside this trigger. */
  triggerContacts = new Set<GO>();
  /** The same for the colliders of children that belong to this object's Rigidbody2D. */
  readonly childContacts = new Map<GO, Set<GO>>();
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
  /** FixedUpdate of the same kind. */
  onFixedUpdate: ((dt: number) => void) | null = null;
  /** ExtraDamageableProxy.passTo */
  passTo: GO | null = null;

  constructor(name: string, readonly graph: SceneGraph) {
    this.name = name;
  }

  // ---- hierarchy / transform

  addChild(c: GO) {
    c.parent = this;
    this.children.push(c);
    return c;
  }

  /** Transform.parent = p: the world position, rotation and scale stay. */
  setParent(p: GO | null) {
    const x = this.x, y = this.y, z = this.z, sx = this.worldScaleX * (this.ry === 180 ? -1 : 1), sy = this.worldScaleY, rot = this.worldRot;
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
    p?.addChild(this);
    this.sx = p ? sx / p.worldScaleX : sx;
    this.sy = p ? sy / p.worldScaleY : sy;
    this.rot = p ? rot - p.worldRot : rot;
    this.lz = z - (p?.z ?? 0);
    this.setPosition(x, y);
  }

  /** First activation: the rigidbody starts where the transform is. */
  wakeBody() {
    if (!this.asleep) return;
    const x = this.x, y = this.y;
    this.asleep = false;
    this.setPosition(x, y);
  }

  /** GameObject.SetActive: OnEnable runs when the object becomes active in the hierarchy. */
  setActive(v: boolean) {
    const was = this.activeInHierarchy;
    if (was && !v) this.notifyDisable();
    this.activeSelf = v;
    if (!was && this.activeInHierarchy) {
      const enable = (g: GO) => {
        if (!g.activeSelf) return;
        g.wakeBody();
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
    if (this.body && !this.asleep) return this.body.x;
    return this.parent ? this.parent.x + this.localOffset(this.parent)[0] : this.lx;
  }
  get y(): number {
    if (this.body && !this.asleep) return this.body.y;
    return this.parent ? this.parent.y + this.localOffset(this.parent)[1] : this.ly;
  }

  /** Local position in the parent's frame: scaled, then rotated by the parent's world rotation. */
  private localOffset(p: GO, lx = this.lx, ly = this.ly): [number, number] {
    const ox = lx * p.worldScaleX, oy = ly * p.worldScaleY;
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

  /** Inverse of localOffset: un-rotate by the parent's rotation, then un-scale. */
  private toLocal(p: GO, x: number, y: number): [number, number] {
    let ox = x - p.x, oy = y - p.y;
    const r = p.worldRot;
    if (r !== 0) {
      const c = Math.cos((r * Math.PI) / 180), s = Math.sin((r * Math.PI) / 180);
      [ox, oy] = [ox * c + oy * s, -ox * s + oy * c];
    }
    return [ox / p.worldScaleX, oy / p.worldScaleY];
  }

  /** Transform.localPosition (a rigidbody's follows from where the body is). */
  get localPosition(): Vec2 {
    if (!this.parent) return { x: this.x, y: this.y };
    const [x, y] = this.body && !this.asleep ? this.toLocal(this.parent, this.x, this.y) : [this.lx, this.ly];
    return { x, y };
  }

  setLocalPosition(x: number, y: number) {
    const [ox, oy] = this.parent ? this.localOffset(this.parent, x, y) : [x, y];
    this.setPosition((this.parent?.x ?? 0) + ox, (this.parent?.y ?? 0) + oy);
  }

  setPosition(x: number, y: number) {
    const body = this.asleep ? null : this.body;
    const dx = x - this.x, dy = y - this.y;
    // children with their own rigidbodies follow the parent transform
    const moveBodies = (g: GO) => {
      for (const c of g.children) {
        if (c.body && !c.asleep) {
          c.body.x += dx;
          c.body.y += dy;
          c.body.prevX += dx;
          c.body.prevY += dy;
        } else moveBodies(c);
      }
    };
    if (!body) moveBodies(this);
    if (this.parent && !body) {
      [this.lx, this.ly] = this.toLocal(this.parent, x, y);
    } else {
      this.lx = x;
      this.ly = y;
    }
    if (body) {
      body.x = body.prevX = x;
      body.y = body.prevY = y;
    }
  }

  /** GameObject.layer: a body then meets what its new layer meets. */
  setLayer(layer: number) {
    this.layer = layer;
    if (this.body) this.body.collideMask = collisionMask(layer);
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
    if (!this.body || (!this.box && !this.body.rigid)) return;
    const ax = Math.abs(this.worldScaleX), ay = Math.abs(this.worldScaleY);
    if (this.box) {
      this.body.offset = { x: this.box.offset.x * ax, y: this.box.offset.y * ay };
      this.body.size = { x: this.box.size.x * ax, y: this.box.size.y * ay };
    }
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
  enableRotation(opts: { polys?: Vec2[][]; angularDamping?: number; frozen?: boolean } = {}) {
    if (!this.body) return;
    this.rigidPolys = opts.polys ?? null;
    this.body.setRigidShapes([]);
    this.body.rigid!.angularDamping = opts.angularDamping ?? 0.05;
    this.body.rigid!.frozen = !!opts.frozen;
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
    if (this.colliderEnabled && this.circle) {
      const k = Math.max(Math.abs(sx), Math.abs(sy)), o = this.circle.offset;
      out.push({ kind: "circle", c: { x: o.x * sx, y: o.y * sy }, r: this.circle.r * k, friction: this.circle.friction ?? 0 });
    }
    for (const c of this.children) {
      if (c.solidPolys && !c.body && c.activeSelf && !c.destroyed && c.colliderEnabled) {
        const a = (c.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
        for (const p of c.solidPolys) out.push({
          kind: "poly", friction,
          v: p.map((q) => ({ x: (c.lx + q.x * c.sx * cos - q.y * c.sy * sin) * sx, y: (c.ly + q.x * c.sx * sin + q.y * c.sy * cos) * sy })),
        });
      }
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
    for (const c of this.children) if ((c.circle || c.solidPolys) && !c.body && c.activeSelf && !c.destroyed && c.colliderEnabled) k += `,${c.id}`;
    return k;
  }

  /** A child collider of the free body was enabled, disabled or destroyed (Box2D then rebuilds the mass data). */
  rigidShapesChanged() {
    return !!this.body?.rigid && this.compoundKey() !== this.rigidChildKey;
  }

  /**
   * Children with solid boxes and no Rigidbody2D of their own belong to this body (Broken Vessel's "Stun Hitbox", the
   * Hollow Knight's "Colliders", terrain detectors): registered by the kit, the active ones count.
   */
  solidParts: GO[] = [];
  /** A further Collider2D of an object that has several, kept on a child of its own: whose it is. */
  colliderOf: GO | null = null;
  /** The objects that hold this object's further colliders. */
  moreColliders: GO[] = [];
  /** This child's solid collider on such a body (local box). */
  partBox: { offset: Vec2; size: Vec2 } | null = null;

  /** Fit the body's box round every solid collider it has right now; false when there is none. */
  syncParts(): boolean {
    const b = this.body!, own = this.colliderEnabled && !!this.box && !this.box.isTrigger;
    if (!this.solidParts.length) return own;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (go: GO, k: { offset: Vec2; size: Vec2 }) => {
      const cx = go.x + k.offset.x * go.worldScaleX, cy = go.y + k.offset.y * go.worldScaleY;
      const hw = (k.size.x * Math.abs(go.worldScaleX)) / 2, hh = (k.size.y * Math.abs(go.worldScaleY)) / 2;
      x0 = Math.min(x0, cx - hw); x1 = Math.max(x1, cx + hw); y0 = Math.min(y0, cy - hh); y1 = Math.max(y1, cy + hh);
    };
    if (own) add(this, this.box!);
    for (const p of this.solidParts) {
      if (p.destroyed || p.body || !p.partBox || !p.activeInHierarchy || !p.colliderEnabled) continue;
      if (Math.abs(p.y - this.y) > 50) continue; // put away far above (False Knight's head until he is stunned)
      let a = p.parent;
      while (a && a !== this && !a.body) a = a.parent;
      if (a === this) add(p, p.partBox);
    }
    if (x0 === Infinity) return false;
    b.scaleX = Math.sign(this.worldScaleX) || 1;
    const ox = ((x0 + x1) / 2 - this.x) * b.scaleX, oy = (y0 + y1) / 2 - this.y, w = x1 - x0, h = y1 - y0;
    if (Math.abs(ox - b.offset.x) + Math.abs(oy - b.offset.y) + Math.abs(w - b.size.x) + Math.abs(h - b.size.y) > 1e-9) b.reshaped = true;
    b.offset = { x: ox, y: oy };
    b.size = { x: w, y: h };
    return true;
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
    return { name: this.name, ...shape, layer: this.layer, isTrigger: true, owner: this.colliderOf ?? this, enabled: this.colliderEnabled && this.activeInHierarchy, tags: (this.colliderOf ?? this).nonBouncer ? NON_BOUNCER : (this.colliderOf ?? this).shroom ? SHROOM : undefined };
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
  /** EventRegister components: an event name, and who hears it. */
  registers: { go: GO; event: string }[] = [];
  /** The boss scene is over (EndBossSceneTimer, EndGGBossScene). */
  ended = false;
  /** Recoil.RecoilByDirection (FsmWorld). */
  beginRecoil: (go: GO, dir: number, magnitude: number) => void = () => {};
  /** Static methods by name (CallStaticMethod). */
  readonly statics = new Map<string, () => void>();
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

  /** EventRegister.SendEvent */
  sendToRegister(event: string, except: GO | null = null) {
    for (const r of [...this.registers]) {
      if (r.event !== event || r.go === except || r.go.destroyed) continue;
      r.go.sendEventRecursive(event);
      for (const h of r.go.registerHandlers) h(event);
    }
  }

  allFsms() {
    return this.objects.flatMap((o) => o.fsms);
  }
}
