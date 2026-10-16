// Minimal Unity GameObject model for FSM-driven entities.
import { Body, type Box, type Collider, type ContactEvent, Layer, type Vec2, type World } from "../engine/physics";
import { SpriteFlash } from "../engine/spriteFlash";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { HealthManager } from "../enemy/healthManager";
import type { FsmHost } from "./host";
import type { Fsm, GlobalVars } from "./runtime";

/** Minimal particle-emitter state driven by SetParticleEmission* actions. */
export interface ParticleEmitter {
  emitting: boolean;
  rate: number;
  speed: number;
  burst(n: number): void;
}

export interface BoxColliderDef { offset: Vec2; size: Vec2; isTrigger: boolean }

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

  /** Rigidbody2D (dynamic) + BoxCollider2D. */
  body: Body | null = null;
  bodyCollidesWith = 0;
  /** BoxCollider2D (local space) — the object's own collider. */
  box: BoxColliderDef | null = null;
  /** Polygon trigger (local points), e.g. Battle Range. */
  poly: Vec2[] | null = null;
  colliderEnabled = true;

  // rendering
  lib: SpriteLibrary | null = null;
  anim: SpriteAnimator | null = null;
  meshVisible = true;
  readonly flash = new SpriteFlash();
  color: [number, number, number, number] = [1, 1, 1, 1];
  spriteScaleX = 1;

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
  particles: ParticleEmitter | null = null;

  // AudioSource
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
  recoil: { speedBase: number; duration: number; state: 0 | 1; dir: number; speed: number; time: number; sweeping: boolean } | null = null;
  /** ObjectBounce.bounceFactor (0 = no ObjectBounce component). */
  bounceFactor = 0;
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

  get activeInHierarchy(): boolean {
    return !this.destroyed && this.activeSelf && (!this.parent || this.parent.activeInHierarchy);
  }

  /** World scale (product of the chain). */
  get worldScaleX(): number {
    return this.sx * (this.parent ? this.parent.worldScaleX : 1);
  }
  get worldScaleY(): number {
    return this.sy * (this.parent ? this.parent.worldScaleY : 1);
  }

  // Rigidbody objects live in world space (Unity moves the transform from the body).
  get x(): number {
    if (this.body) return this.body.x;
    return this.parent ? this.parent.x + this.lx * this.parent.worldScaleX : this.lx;
  }
  get y(): number {
    if (this.body) return this.body.y;
    return this.parent ? this.parent.y + this.ly * this.parent.worldScaleY : this.ly;
  }

  /** Interpolated render position (Rigidbody2D interpolation). */
  renderX(alpha: number): number {
    if (this.body) return this.body.prevX + (this.body.x - this.body.prevX) * alpha;
    return this.parent ? this.parent.renderX(alpha) + this.lx * this.parent.worldScaleX : this.lx;
  }
  renderY(alpha: number): number {
    if (this.body) return this.body.prevY + (this.body.y - this.body.prevY) * alpha;
    return this.parent ? this.parent.renderY(alpha) + this.ly * this.parent.worldScaleY : this.ly;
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
      this.lx = (x - this.parent.x) / this.parent.worldScaleX;
      this.ly = (y - this.parent.y) / this.parent.worldScaleY;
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
  }

  /** World-space AABB of the BoxCollider2D. */
  worldBox(): Box | null {
    if (!this.box) return null;
    const sx = this.worldScaleX, sy = this.worldScaleY;
    const cx = this.x + this.box.offset.x * sx, cy = this.y + this.box.offset.y * sy;
    const hw = (this.box.size.x * Math.abs(sx)) / 2, hh = (this.box.size.y * Math.abs(sy)) / 2;
    return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
  }

  worldPoly(): Vec2[] | null {
    if (!this.poly) return null;
    const sx = this.worldScaleX, sy = this.worldScaleY;
    return this.poly.map((p) => ({ x: this.x + p.x * sx, y: this.y + p.y * sy }));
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

  setAnimation(lib: SpriteLibrary, defaultClip?: string) {
    this.lib = lib;
    this.anim = new SpriteAnimator(lib, defaultClip);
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

  find(childName: string): GO | null {
    for (const c of this.children) if (c.name === childName) return c;
    return null;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.audioHandle?.stop();
    for (const c of this.children) c.destroy();
    this.graph.remove(this);
  }

  /** A pseudo Collider for hit tests (nail etc.). */
  hurtCollider(): Collider | null {
    const b = this.worldBox();
    if (!b) return null;
    return { name: this.name, box: b, layer: this.layer, isTrigger: true, owner: this, enabled: this.colliderEnabled && this.activeInHierarchy };
  }
}

/** All GameObjects of a fight, plus lookup helpers used by FSM actions. */
export class SceneGraph {
  objects: GO[] = [];
  /** Factories for prefabs referenced by CreateObject / SpawnObjectFromGlobalPool, keyed by prefab name. */
  prefabs = new Map<string, (pos: Vec2, rotZ: number) => GO | null>();
  host!: FsmHost;
  globals!: GlobalVars;
  /** Object.Destroy(go, delay) */
  pendingDestroy: { go: GO; t: number }[] = [];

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
