// Unity ParticleSystem (Shuriken) simulator for the systems exported by tools/export_particles.py
// (public/extracted/particles: systems/<id>.json, textures/*.png, index.json).
//
// What is simulated, as Unity does it:
//  - main module: duration, looping, prewarm, start delay, playOnAwake, simulation speed, local/world simulation
//    space, scaling mode (Hierarchy / Local / Shape), max particles, start lifetime/speed/size (+3D)/rotation
//    (+flip)/color, gravity modifier × Physics.gravity (3D, from the PhysicsManager), stop action
//  - MinMaxCurve (constant, curve, random between two curves, random between two constants) with Unity's Hermite
//    AnimationCurve evaluation (stepped tangents, clamped ends); MinMaxGradient (color, gradient, two colors, two
//    gradients, random color) with separate color/alpha keys and blend/fixed modes
//  - emission: rate over time (curve over the system's normalized time), rate over distance, bursts (count curve,
//    cycles, interval, probability); emission spread across the frame with the emitter's interpolated position
//  - shapes: sphere, hemisphere, cone (base), box, circle (arc), single-sided edge, rectangle, the built-in Plane mesh (+ shape position /
//    rotation / scale, random direction, spherical direction, random position, align to direction)
//  - velocity over lifetime (local/world), force over lifetime (local/world, per-particle random), limit velocity
//    (magnitude curve + dampen), size over lifetime, rotation over lifetime, rotation by speed, color over lifetime,
//    texture sheet animation (grid, whole sheet / single row, random row, frame curve, start frame, cycles)
//  - collision: planes, and the 2D world (the physics world's colliders) with bounce, dampen, lifetime loss,
//    min/max kill speed and radius scale; sub emitters on birth, collision and death (bursts, inherit color/size)
//  - renderer: billboard and stretched billboard (length scale + speed scale), sorting layer / order / fudge,
//    max particle size (fraction of the viewport), material colour (Sprites: _Color, legacy particle shaders:
//    2 × _TintColor), blend (alpha, additive "lighter", additive soft "screen")
// Rendering is Canvas2D: one Drawable per system (sorted like a Unity renderer at its transform z), particles
// projected with the game camera's perspective, textures pre-tinted per colour (cached), no per-particle allocation.
import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
import type { Collider, World } from "../engine/physics";
import type { GO } from "../fsm/gameObject";
import { CAM_DIST, type Drawable, type View } from "./view";

export const PARTICLE_BASE = "/extracted/particles";

// ------------------------------------------------------------------------------------------------ data

type Keys = number[][];
interface MMCData { m: number; s: number; n?: number; c?: Keys; d?: Keys }
interface GradData { c: number[][]; a: number[][]; f?: number }
interface MMGData { m: number; c0?: number[]; c1?: number[]; g0?: GradData; g1?: GradData }
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface PSData {
  id: string;
  name: string;
  main: Raw;
  initial: Raw;
  modules: Record<string, Raw>;
  renderer: Raw | null;
}

/** Exported GameObject node (pruned to the branches that hold ParticleSystems). */
export interface PNode {
  n: string;
  id?: string;
  p?: number[];
  q?: number[];
  s?: number[];
  a?: boolean;
  k?: string[];
  x?: Record<string, Record<string, number>>;
  c?: PNode[];
}

export interface DebrisInfo {
  pathID: number;
  layer: number;
  scripts: string[];
  sprite?: string;
  spriteKeys?: string[];
  rigidbody?: { mass: number; gravityScale: number; angularDamping: number; constraints: number; bodyType: number };
  box?: { offset: number[]; size: number[]; friction: number; isTrigger: boolean };
  circle?: { offset: number[]; radius: number; friction: number; isTrigger: boolean };
  objectBounce?: { bounceFactor: number; speedThreshold: number };
  debrisParticle?: { randomSpriteIds: string[]; startZ: number; scaleMin: number; scaleMax: number; blackChance: number };
  finishingRigidBody?: { waitDuration: number; shrinkDuration: number; conclusion: number; persistOffScreen: number };
  autoRecycleSelf?: { afterEvent: number; timeToWait: number };
  deactivateAfterDelay?: { time: number };
  spatterOrange?: { sprites: string[]; scaleModifierMin: number; scaleModifierMax: number; splashScaleMin: number; splashScaleMax: number; fps: number };
  geoControl?: { type: number; sizes: { idleAnim: string; airAnim: string; value: number }[] };
  library?: { dir: string };
}

export interface PIndex {
  physics: { gravity3d: number[] };
  bloodPrefab: string | null;
  bloodDefaults: { speedMultiplier: number; amountMultiplier: number } | null;
  sortingLayers: string[];
  trees: Record<string, PNode>;
  prefabs: Record<string, string>;
  debris: Record<string, DebrisInfo>;
}

export interface SpriteMeta { file: string; w: number; h: number; ppu: number; pivot: [number, number] }

// ------------------------------------------------------------------------------------------------ curves

/** AnimationCurve (Unity Hermite: keys [time, value, inSlope, outSlope]; ends clamped; infinite tangent = step). */
class Curve {
  private readonly t: Float64Array;
  private readonly v: Float64Array;
  private readonly i: Float64Array;
  private readonly o: Float64Array;
  readonly n: number;
  constructor(keys: Keys) {
    const n = keys.length;
    this.n = n;
    this.t = new Float64Array(n);
    this.v = new Float64Array(n);
    this.i = new Float64Array(n);
    this.o = new Float64Array(n);
    keys.forEach((k, j) => {
      this.t[j] = k[0];
      this.v[j] = k[1];
      this.i[j] = k[2];
      this.o[j] = k[3];
    });
  }
  eval(x: number): number {
    const { t, v, n } = this;
    if (n === 0) return 1;
    if (n === 1 || x <= t[0]) return v[0];
    if (x >= t[n - 1]) return v[n - 1];
    let j = 0;
    while (j < n - 2 && x >= t[j + 1]) j++;
    const dt = t[j + 1] - t[j];
    if (dt <= 0) return v[j + 1];
    const m0 = this.o[j], m1 = this.i[j + 1];
    if (Math.abs(m0) >= 1e29 || Math.abs(m1) >= 1e29) return v[j];
    const s = (x - t[j]) / dt, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * v[j] + (s3 - 2 * s2 + s) * m0 * dt + (-2 * s3 + 3 * s2) * v[j + 1] + (s3 - s2) * m1 * dt;
  }
}

/** ParticleSystem.MinMaxCurve. */
export class MMC {
  readonly mode: number;
  readonly s: number;
  readonly n: number;
  private readonly c: Curve | null;
  private readonly d: Curve | null;
  constructor(data: MMCData | number | undefined, fallback = 0) {
    if (data === undefined || typeof data === "number") {
      this.mode = 0;
      this.s = typeof data === "number" ? data : fallback;
      this.n = this.s;
      this.c = this.d = null;
      return;
    }
    this.mode = data.m;
    this.s = data.s;
    this.n = data.n ?? data.s;
    this.c = data.c ? new Curve(data.c) : null;
    this.d = data.d ? new Curve(data.d) : null;
  }
  static constant(v: number) {
    return new MMC(v);
  }
  get isConstant() {
    return this.mode === 0;
  }
  /** t: curve time (0..1), r: the particle's random value for this property. */
  eval(t: number, r: number): number {
    switch (this.mode) {
      case 0: return this.s;
      case 1: return this.s * (this.c ? this.c.eval(t) : 1);
      case 2: {
        const a = this.d ? this.d.eval(t) : 0, b = this.c ? this.c.eval(t) : 0;
        return this.s * (a + (b - a) * r);
      }
      default: return this.n + (this.s - this.n) * r;
    }
  }
  /** Largest value the curve can return (burst counts, limits). */
  get max() {
    return this.mode === 3 ? Math.max(this.n, this.s) : this.s;
  }
}

class Gradient {
  private readonly ct: number[];
  private readonly cc: number[][];
  private readonly at: number[];
  private readonly av: number[];
  private readonly fixed: boolean;
  readonly constRgb: number[] | null;
  constructor(g: GradData) {
    this.ct = g.c.map((k) => k[0]);
    this.cc = g.c.map((k) => [k[1], k[2], k[3]]);
    this.at = g.a.map((k) => k[0]);
    this.av = g.a.map((k) => k[1]);
    this.fixed = g.f === 1;
    const c0 = this.cc[0];
    this.constRgb = this.cc.every((c) => c[0] === c0[0] && c[1] === c0[1] && c[2] === c0[2]) ? c0 : null;
  }
  private static sa = 0;
  private static sb = 0;
  private static sf = 0;
  /** Segment of t in the key times → (sa, sb, sf) (no allocation: called per particle per frame). */
  private static seg(times: number[], t: number, fixed: boolean) {
    const n = times.length;
    if (n === 1 || t <= times[0]) {
      Gradient.sa = Gradient.sb = 0;
      Gradient.sf = 0;
      return;
    }
    if (t >= times[n - 1]) {
      Gradient.sa = Gradient.sb = n - 1;
      Gradient.sf = 0;
      return;
    }
    let j = 0;
    while (j < n - 2 && t > times[j + 1]) j++;
    if (fixed) {
      Gradient.sa = Gradient.sb = j + 1;
      Gradient.sf = 0;
      return;
    }
    const d = times[j + 1] - times[j];
    Gradient.sa = j;
    Gradient.sb = j + 1;
    Gradient.sf = d > 0 ? (t - times[j]) / d : 0;
  }
  eval(t: number, out: Float64Array, o = 0) {
    Gradient.seg(this.ct, t, this.fixed);
    const ca = this.cc[Gradient.sa], cb = this.cc[Gradient.sb], f = Gradient.sf;
    out[o] = ca[0] + (cb[0] - ca[0]) * f;
    out[o + 1] = ca[1] + (cb[1] - ca[1]) * f;
    out[o + 2] = ca[2] + (cb[2] - ca[2]) * f;
    Gradient.seg(this.at, t, this.fixed);
    const x = Gradient.sa, y = Gradient.sb, g = Gradient.sf;
    out[o + 3] = this.av[x] + (this.av[y] - this.av[x]) * g;
  }
}

/** ParticleSystem.MinMaxGradient. */
export class MMG {
  static solid(rgb: readonly number[]) {
    return new MMG({ m: 0, c1: [rgb[0], rgb[1], rgb[2], 1] } as MMGData);
  }
  readonly mode: number;
  private readonly c0: number[];
  private readonly c1: number[];
  private readonly g0: Gradient | null;
  private readonly g1: Gradient | null;
  private readonly tmp = new Float64Array(8);
  /** RGB never changes (constant/two equal colours, or gradients with constant colour keys): tint once. */
  readonly constRgb: boolean;
  constructor(d: MMGData | undefined) {
    this.mode = d?.m ?? 0;
    this.c1 = d?.c1 ?? [1, 1, 1, 1];
    this.c0 = d?.c0 ?? this.c1;
    this.g1 = d?.g1 ? new Gradient(d.g1) : null;
    this.g0 = d?.g0 ? new Gradient(d.g0) : null;
    const same = (a: number[] | null, b: number[] | null) => !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
    switch (this.mode) {
      case 0: this.constRgb = true; break;
      case 1: this.constRgb = !!this.g1?.constRgb; break;
      case 2: this.constRgb = same(this.c0, this.c1); break;
      case 3: this.constRgb = same(this.g0?.constRgb ?? null, this.g1?.constRgb ?? null); break;
      default: this.constRgb = false;
    }
  }
  eval(t: number, r: number, out: Float64Array, o = 0) {
    switch (this.mode) {
      case 0: out[o] = this.c1[0]; out[o + 1] = this.c1[1]; out[o + 2] = this.c1[2]; out[o + 3] = this.c1[3]; return;
      case 1: this.g1!.eval(t, out, o); return;
      case 2: for (let k = 0; k < 4; k++) out[o + k] = this.c0[k] + (this.c1[k] - this.c0[k]) * r; return;
      case 3: {
        this.g0!.eval(t, this.tmp, 0);
        this.g1!.eval(t, this.tmp, 4);
        for (let k = 0; k < 4; k++) out[o + k] = this.tmp[k] + (this.tmp[4 + k] - this.tmp[k]) * r;
        return;
      }
      default: this.g1!.eval(r, out, o);
    }
  }
}

// ------------------------------------------------------------------------------------------------ math

/** 3×3 matrices, row-major. */
type M3 = Float64Array;
const m3 = () => new Float64Array(9);
function mul3(a: M3, b: M3, out: M3) {
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8];
  const b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7], b8 = b[8];
  out[0] = a0 * b0 + a1 * b3 + a2 * b6; out[1] = a0 * b1 + a1 * b4 + a2 * b7; out[2] = a0 * b2 + a1 * b5 + a2 * b8;
  out[3] = a3 * b0 + a4 * b3 + a5 * b6; out[4] = a3 * b1 + a4 * b4 + a5 * b7; out[5] = a3 * b2 + a4 * b5 + a5 * b8;
  out[6] = a6 * b0 + a7 * b3 + a8 * b6; out[7] = a6 * b1 + a7 * b4 + a8 * b7; out[8] = a6 * b2 + a7 * b5 + a8 * b8;
  return out;
}
function setRz(out: M3, deg: number) {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  out[0] = c; out[1] = -s; out[2] = 0;
  out[3] = s; out[4] = c; out[5] = 0;
  out[6] = 0; out[7] = 0; out[8] = 1;
  return out;
}
function setScale(out: M3, x: number, y: number, z: number) {
  out[0] = x; out[1] = 0; out[2] = 0;
  out[3] = 0; out[4] = y; out[5] = 0;
  out[6] = 0; out[7] = 0; out[8] = z;
  return out;
}
function quatToM3(q: number[], out: M3) {
  const [x, y, z, w] = q;
  out.set([
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ]);
  return out;
}
/** Unity Euler (degrees; applied Z, then X, then Y). */
function eulerToM3(e: number[], out: M3) {
  const tmp = m3(), rx = m3(), ry = m3(), rz = m3();
  const ax = ((e[0] ?? 0) * Math.PI) / 180, ay = ((e[1] ?? 0) * Math.PI) / 180;
  rx.set([1, 0, 0, 0, Math.cos(ax), -Math.sin(ax), 0, Math.sin(ax), Math.cos(ax)]);
  ry.set([Math.cos(ay), 0, Math.sin(ay), 0, 1, 0, -Math.sin(ay), 0, Math.cos(ay)]);
  setRz(rz, e[2] ?? 0);
  return mul3(ry, mul3(rx, rz, tmp), out);
}
function inv3(a: M3, out: M3): boolean {
  const det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
  if (Math.abs(det) < 1e-12) return false;
  const k = 1 / det;
  out[0] = (a[4] * a[8] - a[5] * a[7]) * k; out[1] = (a[2] * a[7] - a[1] * a[8]) * k; out[2] = (a[1] * a[5] - a[2] * a[4]) * k;
  out[3] = (a[5] * a[6] - a[3] * a[8]) * k; out[4] = (a[0] * a[8] - a[2] * a[6]) * k; out[5] = (a[2] * a[3] - a[0] * a[5]) * k;
  out[6] = (a[3] * a[7] - a[4] * a[6]) * k; out[7] = (a[1] * a[6] - a[0] * a[7]) * k; out[8] = (a[0] * a[4] - a[1] * a[3]) * k;
  return true;
}

/** Per-particle random values: a hash of the particle's seed and the property (Unity keeps one per property). */
function prand(seed: number, k: number) {
  let h = (seed ^ Math.imul(k + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const R_LIFE = 1, R_SPEED = 2, R_SIZE = 3, R_SIZEY = 4, R_ROT = 5, R_COLOR = 6, R_SOL = 7, R_ROL = 8, R_COL = 9, R_VX = 10, R_VY = 11,
  R_VZ = 12, R_FX = 13, R_FY = 14, R_FZ = 15, R_LIM = 16, R_ROW = 17, R_FRAME = 18, R_GRAV = 19, R_FLIP = 20, R_RBS = 21;

/** Legacy "Limit Velocity over Lifetime" dampen, made frame-rate independent against this reference rate. */
const DAMPEN_FPS = 60;

// ------------------------------------------------------------------------------------------------ compiled system

interface Burst { time: number; count: MMC; cycles: number; interval: number; probability: number }

export class PSys {
  readonly id: string;
  readonly name: string;
  readonly duration: number;
  readonly looping: boolean;
  readonly prewarm: boolean;
  readonly playOnAwake: boolean;
  readonly startDelay: MMC;
  readonly simSpeed: number;
  readonly worldSpace: boolean;
  readonly scaling: number;
  readonly stopAction: number;
  readonly maxParticles: number;
  readonly life: MMC;
  readonly speed: MMC;
  readonly size: MMC;
  readonly sizeY: MMC | null;
  readonly startRot: MMC;
  readonly flipRot: number;
  readonly startColor: MMG;
  readonly gravity: MMC;
  readonly shape: Raw | null;
  readonly shapeM: M3;
  readonly shapeScale: number[];
  readonly shapePos: number[];
  readonly emission: { rate: MMC; dist: MMC; bursts: Burst[] } | null;
  /** EmissionModule.enabled as serialized. */
  readonly emissionOn: boolean;
  readonly sol: { x: MMC; y: MMC | null } | null;
  readonly rol: MMC | null;
  readonly rbs: { z: MMC; range: number[] } | null;
  readonly col: MMG | null;
  readonly vol: { x: MMC; y: MMC; z: MMC; world: boolean } | null;
  readonly force: { x: MMC; y: MMC; z: MMC; world: boolean; perFrame: boolean } | null;
  readonly limit: { mag: MMC; dampen: number } | null;
  readonly uv: { tx: number; ty: number; wholeSheet: boolean; randomRow: boolean; row: number; fot: MMC; start: MMC; cycles: number } | null;
  readonly collision: Raw | null;
  readonly collisionCurves: { bounce: MMC; dampen: MMC; loss: MMC } | null;
  readonly subs: { id: string; type: number; props: number; probability: number }[];
  readonly render: {
    enabled: boolean; mode: number; lengthScale: number; velocityScale: number; layer: number; order: number; fudge: number;
    maxSize: number; minSize: number; blend: GlobalCompositeOperation; tint: number[]; tex: string | null;
  };
  /** The colour never changes over a particle's life (one pre-tinted texture per start colour). */
  readonly constRgb: boolean;

  constructor(d: PSData) {
    this.id = d.id;
    this.name = d.name;
    const m = d.main, i = d.initial, mods = d.modules;
    this.duration = Math.max(1e-4, m.lengthInSec ?? 5);
    this.looping = !!m.looping;
    this.prewarm = !!m.prewarm;
    this.playOnAwake = !!m.playOnAwake;
    this.startDelay = new MMC(m.startDelay);
    this.simSpeed = m.simulationSpeed ?? 1;
    this.worldSpace = m.moveWithTransform !== 0;
    this.scaling = m.scalingMode ?? 1;
    this.stopAction = m.stopAction ?? 0;
    this.maxParticles = Math.max(0, Math.min(i.maxNumParticles ?? 1000, 20000));
    this.life = new MMC(i.startLifetime, 5);
    this.speed = new MMC(i.startSpeed, 5);
    this.size = new MMC(i.startSize, 1);
    this.sizeY = i.size3D ? new MMC(i.startSizeY, 1) : null;
    this.startRot = new MMC(i.startRotation, 0);
    this.flipRot = i.randomizeRotationDirection ?? 0;
    this.startColor = new MMG(i.startColor);
    this.gravity = new MMC(i.gravityModifier, 0);
    const sh = mods.ShapeModule ?? null;
    this.shape = sh;
    this.shapeM = eulerToM3(sh?.m_Rotation ?? [0, 0, 0], m3());
    this.shapeScale = sh?.m_Scale ?? [1, 1, 1];
    this.shapePos = sh?.m_Position ?? [0, 0, 0];
    const em = mods.EmissionModule;
    this.emissionOn = em ? em.enabled !== false : false;
    this.emission = em ? {
      rate: new MMC(em.rateOverTime), dist: new MMC(em.rateOverDistance),
      bursts: (em.m_Bursts ?? []).slice(0, em.m_BurstCount ?? 99).map((b: Raw) => ({
        time: b.time ?? 0, count: new MMC(b.countCurve ?? (b.minCount !== undefined ? { m: 3, s: b.maxCount, n: b.minCount } : 0)),
        cycles: b.cycleCount ?? 1, interval: Math.max(1e-4, b.repeatInterval ?? 0.01), probability: b.probability ?? 1,
      })),
    } : null;
    const so = mods.SizeModule;
    this.sol = so ? { x: new MMC(so.curve, 1), y: so.separateAxes ? new MMC(so.y, 1) : null } : null;
    const ro = mods.RotationModule;
    this.rol = ro ? new MMC(ro.curve, 0) : null;
    const rb = mods.RotationBySpeedModule;
    this.rbs = rb ? { z: new MMC(rb.curve, 0), range: rb.range ?? [0, 1] } : null;
    this.col = mods.ColorModule ? new MMG(mods.ColorModule.gradient) : null;
    const ve = mods.VelocityModule;
    this.vol = ve ? { x: new MMC(ve.x), y: new MMC(ve.y), z: new MMC(ve.z), world: !!ve.inWorldSpace } : null;
    const fo = mods.ForceModule;
    this.force = fo ? { x: new MMC(fo.x), y: new MMC(fo.y), z: new MMC(fo.z), world: !!fo.inWorldSpace, perFrame: !!fo.randomizePerFrame } : null;
    const cl = mods.ClampVelocityModule;
    this.limit = cl ? { mag: new MMC(cl.magnitude, 1), dampen: cl.dampen ?? 1 } : null;
    const uv = mods.UVModule;
    this.uv = uv && (uv.mode ?? 0) === 0 ? {
      tx: Math.max(1, uv.tilesX ?? 1), ty: Math.max(1, uv.tilesY ?? 1), wholeSheet: (uv.animationType ?? 0) === 0,
      randomRow: (uv.rowMode ?? (uv.randomRow ? 1 : 0)) === 1, row: uv.rowIndex ?? 0,
      fot: new MMC(uv.frameOverTime, 0), start: new MMC(uv.startFrame, 0), cycles: uv.cycles ?? 1,
    } : null;
    this.collision = mods.CollisionModule ?? null;
    const cm = this.collision;
    this.collisionCurves = cm ? { bounce: new MMC(cm.m_Bounce, 1), dampen: new MMC(cm.m_Dampen, 0), loss: new MMC(cm.m_EnergyLossOnCollision, 0) } : null;
    this.subs = (mods.SubModule?.subEmitters ?? []).filter((s: Raw) => s.id).map((s: Raw) => ({ id: s.id, type: s.type, props: s.properties ?? 0, probability: s.probability ?? 1 }));
    const r = d.renderer ?? {};
    const mat = r.material ?? {};
    const shader: string = mat.shader ?? "";
    const legacy = shader.includes("Legacy Shaders/Particles");
    const blend: GlobalCompositeOperation = shader.includes("Additive (Soft)") ? "screen" : shader.includes("Additive") ? "lighter" : "source-over";
    let tint = [1, 1, 1, 1];
    if (legacy && !shader.includes("Additive (Soft)")) {
      const t = mat.colors?._TintColor ?? [0.5, 0.5, 0.5, 0.5];
      tint = [2 * t[0], 2 * t[1], 2 * t[2], 2 * t[3]];
    } else if (!legacy) tint = mat.colors?._Color ?? [1, 1, 1, 1];
    this.render = {
      enabled: r.enabled !== false && !!mat.texture, mode: r.renderMode ?? 0, lengthScale: r.lengthScale ?? 2, velocityScale: r.velocityScale ?? 0,
      layer: r.sortingLayer ?? 0, order: r.sortingOrder ?? 0, fudge: r.sortingFudge ?? 0, maxSize: r.maxParticleSize ?? 0.5,
      minSize: r.minParticleSize ?? 0, blend, tint, tex: mat.texture?.file ?? null,
    };
    this.constRgb = this.startColor.constRgb && (!this.col || this.col.constRgb);
  }
}

// ------------------------------------------------------------------------------------------------ library

let libPromise: Promise<ParticleLib | null> | null = null;

/** Exported particle data: index, compiled systems, textures and debris sprites (loaded once per page). */
export class ParticleLib {
  readonly systems = new Map<string, PSys>();
  readonly textures = new Map<string, HTMLImageElement | null>();
  readonly spriteImgs = new Map<string, HTMLImageElement | null>();
  sprites: Record<string, SpriteMeta> = {};
  private loading = new Map<string, Promise<void>>();

  constructor(readonly index: PIndex) {}

  /** The library, or null when the particles were never exported (the game then runs without them). */
  static load(): Promise<ParticleLib | null> {
    if (!libPromise) {
      libPromise = (async () => {
        try {
          const r = await fetch(assetUrl(`${PARTICLE_BASE}/index.json`));
          if (!r.ok) return null;
          const lib = new ParticleLib((await r.json()) as PIndex);
          try {
            const s = await fetch(assetUrl(`${PARTICLE_BASE}/sprites/sprites.json`));
            if (s.ok) lib.sprites = await s.json();
          } catch { /* no debris art */ }
          return lib;
        } catch {
          return null;
        }
      })();
    }
    return libPromise;
  }

  /** Load the library and every system (and texture) under the given trees / prefab names, plus debris art. */
  static async require(keys: string[], debris: string[] = []): Promise<ParticleLib | null> {
    const lib = await ParticleLib.load();
    if (!lib) return null;
    const ids = new Set<string>();
    const walk = (n: PNode) => {
      if (n.id) ids.add(n.id);
      for (const c of n.c ?? []) walk(c);
    };
    for (const k of keys) {
      const t = lib.tree(k);
      if (t) walk(t);
    }
    await Promise.all([...ids].map((id) => lib.loadSystem(id)));
    await Promise.all(debris.map((d) => lib.loadDebrisArt(d)));
    return lib;
  }

  tree(key: string): PNode | null {
    const k = this.index.trees[key] ? key : this.index.prefabs[key];
    return k ? this.index.trees[k] ?? null : null;
  }

  /** A node by tree key (scene "level48" or prefab name) and its path below the root ("Battle Scene/…/Roll Dust"). */
  node(key: string, path: string): PNode | null {
    let n = this.tree(key);
    if (!n || !path) return n;
    for (const part of path.split("/")) {
      n = n.c?.find((c) => c.n === part) ?? null;
      if (!n) return null;
    }
    return n;
  }

  private byId: Map<string, PNode> | null = null;
  /** The (first) exported object carrying a system (sub emitters keep their own transform's scale/rotation). */
  nodeById(id: string): PNode | null {
    if (!this.byId) {
      const m = new Map<string, PNode>();
      const walk = (n: PNode) => {
        if (n.id && !m.has(n.id)) m.set(n.id, n);
        for (const c of n.c ?? []) walk(c);
      };
      for (const t of Object.values(this.index.trees)) walk(t);
      this.byId = m;
    }
    return this.byId.get(id) ?? null;
  }

  system(id: string | undefined): PSys | null {
    return id ? this.systems.get(id) ?? null : null;
  }

  loadSystem(id: string): Promise<void> {
    let p = this.loading.get(id);
    if (!p) {
      p = (async () => {
        try {
          const r = await fetch(assetUrl(`${PARTICLE_BASE}/systems/${id}.json`));
          if (!r.ok) return;
          const sys = new PSys((await r.json()) as PSData);
          this.systems.set(id, sys);
          await Promise.all([...sys.subs.map((s) => this.loadSystem(s.id)), sys.render.tex ? this.loadTexture(sys.render.tex) : null]);
        } catch { /* missing system: that object has no particles */ }
      })();
      this.loading.set(id, p);
    }
    return p;
  }

  private async loadTexture(file: string) {
    if (this.textures.has(file)) return;
    this.textures.set(file, null);
    if (HEADLESS) return;
    try {
      this.textures.set(file, await loadImage(`${PARTICLE_BASE}/textures/${file}`));
    } catch { /* drawn as nothing */ }
  }

  async loadDebrisArt(name: string) {
    const d = this.index.debris[name];
    if (!d || HEADLESS) return;
    const keys = [...(d.spriteKeys ?? []), ...(d.spatterOrange?.sprites ?? [])];
    await Promise.all(keys.map(async (k) => {
      if (this.spriteImgs.has(k)) return;
      this.spriteImgs.set(k, null);
      const m = this.sprites[k];
      if (!m) return;
      try {
        this.spriteImgs.set(k, await loadImage(`${PARTICLE_BASE}/sprites/${m.file}`));
      } catch { /* none */ }
    }));
  }
}

// ------------------------------------------------------------------------------------------------ transforms

/**
 * Where a system is: the world position of its object, its parent's world frame (z rotation, signed x/y scale) and
 * its own local rotation / scale. GameObject-backed systems read it from the object every frame.
 */
export interface PSFrame {
  x: number; y: number; z: number;
  prot: number; psx: number; psy: number;
  rot: number; lsx: number; lsy: number; lsz: number;
  active: boolean;
  destroyed: boolean;
}

export function fixedFrame(x: number, y: number, z: number, init: Partial<PSFrame> = {}): PSFrame {
  return { x, y, z, prot: 0, psx: 1, psy: 1, rot: 0, lsx: 1, lsy: 1, lsz: 1, active: true, destroyed: false, ...init };
}

// ------------------------------------------------------------------------------------------------ instance

export interface PWorldEnv {
  /** Physics world for 2D world collision (null: no world collision). */
  world: World | null;
  /** Physics.gravity (3D). */
  gravity: number[];
}

const SUB_BIRTH = 0, SUB_COLLISION = 1, SUB_DEATH = 2;

/**
 * One ParticleSystem component. Implements the GameObject ParticleEmitter interface the FSM actions use
 * (PlayParticleEmitter → burst, SetParticleEmission → emitting, SetParticleEmissionRate/Speed → rate/speed, Stop).
 */
export class PSInstance {
  // ---- state (ParticleSystem.isPlaying / isEmitting / time)
  private playingFlag = false;
  private emittingFlag = false;
  private time = 0;
  private delay = 0;
  private acc = 0;
  private burstDone: number[] = [];
  private wasActive = false;
  private alivePrev = false;
  activated = false;
  /** EmissionModule.enabled (SetParticleEmission). */
  emissionEnabled = true;
  private rateOverride: MMC | null = null;
  private speedOverride: MMC | null = null;
  burstsOverride: Burst[] | null = null;
  maxOverride = -1;
  arcOverride = -1;
  startColorOverride: MMG | null = null;
  /** Extra hook when the system has stopped and every particle died (ParticleSystemAutoRecycle/Destroy). */
  onDead: (() => void) | null = null;
  /** SetParticleScale (parent's local x scale sign) / KeepWorldScalePositive, applied each Update. */
  scaleFix: "parent" | "grandParent" | "positive" | null = null;
  /** A sub emitter's system: emits only when its parent's particles trigger it. */
  noAutoPlay = false;
  /** The GameObject carrying this system (ParticleWorld.attach). */
  goRef: GO | null = null;
  /** Children systems (ParticleSystem.Play/Stop withChildren). */
  children: PSInstance[] = [];
  readonly subs: { inst: PSInstance; type: number; props: number; probability: number }[] = [];

  // ---- particles (SoA)
  n = 0;
  private cap = 0;
  private px = new Float32Array(0); private py = new Float32Array(0); private pz = new Float32Array(0);
  private vx = new Float32Array(0); private vy = new Float32Array(0); private vz = new Float32Array(0);
  private age = new Float32Array(0); private life = new Float32Array(0);
  private sx0 = new Float32Array(0); private sy0 = new Float32Array(0);
  private rot = new Float32Array(0); private rdir = new Float32Array(0);
  private cr = new Float32Array(0); private cg = new Float32Array(0); private cb = new Float32Array(0); private ca = new Float32Array(0);
  private seed = new Uint32Array(0);
  private row = new Float32Array(0);

  // ---- transform cache
  private readonly qRest: M3;
  private readonly full = m3();
  private readonly rotOnly = m3();
  private readonly local = m3();
  private readonly simInv = m3();
  private tx = 0; private ty = 0; private tz = 0;
  private ptx = NaN; private pty = 0; private ptz = 0;
  private sizeScale = 1;
  private readonly gSim = new Float64Array(3);
  private readonly c4 = new Float64Array(4);
  private readonly tmpA = m3();
  private readonly tmpB = m3();
  private readonly tmpC = m3();
  private readonly tmpD = m3();
  private readonly tmpE = m3();
  private readonly tmpF = m3();
  /** World colliders near this system's particles this frame (2D world collision broad phase). */
  private readonly nearColliders: Collider[] = [];
  private seedCounter = (Math.random() * 0xffffffff) >>> 0;
  private arcPhase = 0;
  readonly drawable: Drawable;

  constructor(
    readonly sys: PSys,
    readonly frame: PSFrame | (() => PSFrame),
    private readonly env: PWorldEnv,
    readonly lib: ParticleLib,
    /** local rotation without the z part the frame carries (node quaternion when it tilts out of the plane) */
    qRest: number[] | null = null,
    readonly name = sys.name,
  ) {
    this.qRest = qRest ? quatToM3(qRest, m3()) : setScale(m3(), 1, 1, 1);
    this.emissionEnabled = sys.emissionOn;
    for (const s of sys.subs) {
      const ss = lib.system(s.id);
      if (!ss) continue;
      const node = lib.nodeById(s.id);
      const sc = node?.s ?? [1, 1, 1];
      const inst = new PSInstance(ss, fixedFrame(0, 0, 0, { lsx: sc[0], lsy: sc[1], lsz: sc[2] }), env, lib, node?.q ?? null);
      inst.noAutoPlay = true;
      this.subs.push({ inst, type: s.type, props: s.props, probability: s.probability });
    }
    this.drawable = { sortLayer: sys.render.layer, order: sys.render.order, z: 0, draw: (v) => this.draw(v) };
  }

  private getFrame(): PSFrame {
    return typeof this.frame === "function" ? this.frame() : this.frame;
  }

  // ---- ParticleEmitter (gameObject.ts) adapter

  get emitting() {
    return this.emissionEnabled;
  }
  set emitting(v: boolean) {
    this.emissionEnabled = v;
  }
  get rate() {
    return (this.rateOverride ?? this.sys.emission?.rate)?.s ?? 0;
  }
  /** ParticleSystem.emissionRate = v (rateOverTime constant). */
  set rate(v: number) {
    this.rateOverride = MMC.constant(v);
  }
  get speed() {
    return (this.speedOverride ?? this.sys.speed).s;
  }
  /** ParticleSystem.startSpeed = v. */
  set speed(v: number) {
    this.speedOverride = MMC.constant(v);
  }
  setStartSpeed(min: number, max: number) {
    this.speedOverride = new MMC({ m: 3, s: max, n: min });
  }
  /** PlayParticleEmitter: Play() when not playing and emit ≤ 0, else Emit(emit). */
  burst(n: number) {
    if (!this.isPlaying && n <= 0) this.play();
    else if (n > 0) this.emit(n);
  }
  stop() {
    this.stopEmitting(true);
  }

  get isPlaying() {
    return this.playingFlag;
  }
  isAlive() {
    return this.playingFlag || this.n > 0 || this.subs.some((s) => s.inst.n > 0);
  }

  /** ParticleSystem.Play(withChildren). */
  play(withChildren = true) {
    if (!this.playingFlag) {
      this.playingFlag = true;
      this.emittingFlag = true;
      this.time = 0;
      this.acc = 0;
      this.arcPhase = 0;
      this.burstDone = [];
      this.delay = this.sys.startDelay.eval(0, Math.random());
      this.ptx = NaN;
      if (this.sys.prewarm && this.sys.looping) this.prewarm();
    }
    if (withChildren) for (const c of this.children) c.play(true);
  }

  /** ParticleSystem.Stop(withChildren, StopEmitting): particles live on. */
  stopEmitting(withChildren = true) {
    this.playingFlag = false;
    this.emittingFlag = false;
    if (withChildren) for (const c of this.children) c.stopEmitting(true);
  }

  /** Stop and remove every particle (object disabled). */
  clear() {
    this.playingFlag = false;
    this.emittingFlag = false;
    this.n = 0;
    for (const s of this.subs) s.inst.clear();
  }

  private prewarm() {
    this.syncTransform(this.getFrame());
    const step = 1 / 30;
    for (let t = 0; t < this.sys.duration; t += step) this.step(step);
  }

  /** ParticleSystem.Emit(count) at the current transform. */
  emit(count: number) {
    const f = this.getFrame();
    this.syncTransform(f);
    for (let i = 0; i < count; i++) this.spawn(1, this.time / this.sys.duration);
  }

  /** Emit `count` particles at a world point (sub emitters), optionally tinted by the parent particle. */
  emitAt(x: number, y: number, z: number, count: number, color: Float64Array | null) {
    const f = this.getFrame();
    f.x = x;
    f.y = y;
    f.z = z;
    this.syncTransform(f);
    this.ptx = NaN;
    for (let i = 0; i < count; i++) {
      const j = this.spawn(1, 0);
      if (j >= 0 && color) {
        this.cr[j] *= color[0];
        this.cg[j] *= color[1];
        this.cb[j] *= color[2];
        this.ca[j] *= color[3];
      }
    }
  }

  // ---- update (Update, scaled delta time)

  update(dt: number) {
    const f = this.getFrame();
    const active = f.active && !f.destroyed;
    if (!active) {
      if (this.wasActive) this.clear();
      this.wasActive = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (this.sys.playOnAwake && !this.noAutoPlay) this.play(false);
    }
    this.syncTransform(f);
    this.step(dt * this.sys.simSpeed);
    for (const s of this.subs) s.inst.update(dt);
    const alive = this.isAlive();
    if (alive) this.activated = true;
    if (this.alivePrev && !alive) {
      if (this.sys.stopAction !== 0) this.onStopAction?.(this.sys.stopAction);
      this.onDead?.();
    }
    this.alivePrev = alive;
  }

  /** SetParticleScale.Update / KeepWorldScalePositive.Update on the carrying object. */
  applyScaleFix() {
    const go = this.goRef;
    if (!go || !this.scaleFix || !go.activeInHierarchy) return;
    if (this.scaleFix === "positive") {
      if (go.worldScaleX < 0) go.sx = -go.sx;
      return;
    }
    // keep the local x scale's sign equal to the (grand)parent's local x scale sign; unparented: positive
    const p = this.scaleFix === "grandParent" ? go.parent?.parent : go.parent;
    if (!p) {
      if (go.sx < 0) go.sx = -go.sx;
      return;
    }
    const px = p.sx * (p.ry === 180 ? -1 : 1);
    if ((px < 0 && go.sx > 0) || (px > 0 && go.sx < 0)) go.sx = -go.sx;
  }

  /** ParticleSystemStopAction Disable (1) / Destroy (2). */
  onStopAction: ((action: number) => void) | null = null;

  private syncTransform(f: PSFrame) {
    // M = T · Rz(parent) · S(parent) · Rz(local) · Q(tilt) · S(local)
    const rp = setRz(this.tmpA, f.prot);
    const rl = mul3(setRz(this.tmpB, f.rot), this.qRest, this.tmpC);
    mul3(rp, rl, this.rotOnly);
    const sp = setScale(this.tmpB, f.psx, f.psy, 1);
    const ls = setScale(this.tmpD, f.lsx, f.lsy, f.lsz);
    const rl2 = mul3(rl, ls, this.tmpE);
    mul3(rp, mul3(sp, rl2, this.tmpF), this.full);
    mul3(rp, rl2, this.local);
    this.tx = f.x;
    this.ty = f.y;
    this.tz = f.z;
    const sc = this.sys.scaling;
    this.sizeScale = sc === 0 ? Math.abs(f.psx * f.lsx) : sc === 1 ? Math.abs(f.lsx) : 1;
    // local simulation space: world = W · p
    if (!this.sys.worldSpace) {
      const w = sc === 0 ? this.full : sc === 1 ? this.local : this.rotOnly;
      if (!inv3(w, this.simInv)) inv3(this.rotOnly, this.simInv);
    }
    // gravity in simulation space
    const g = this.env.gravity;
    if (this.sys.worldSpace) this.gSim.set(g);
    else {
      const a = this.simInv;
      this.gSim[0] = a[0] * g[0] + a[1] * g[1] + a[2] * g[2];
      this.gSim[1] = a[3] * g[0] + a[4] * g[1] + a[5] * g[2];
      this.gSim[2] = a[6] * g[0] + a[7] * g[1] + a[8] * g[2];
    }
  }

  private get posMatrix() {
    return this.sys.scaling === 1 ? this.local : this.full;
  }
  private get dirMatrix() {
    return this.sys.scaling === 0 ? this.full : this.sys.scaling === 1 ? this.local : this.rotOnly;
  }
  private get simMatrix() {
    return this.sys.scaling === 0 ? this.full : this.sys.scaling === 1 ? this.local : this.rotOnly;
  }

  private step(dt: number) {
    if (dt <= 0) return;
    this.simulate(dt);
    if (this.playingFlag) this.emitFrame(dt);
    // a finished non-looping system stays "playing" until its last particle dies
    if (this.playingFlag && !this.emittingFlag && this.n === 0) this.playingFlag = false;
    this.ptx = this.tx;
    this.pty = this.ty;
    this.ptz = this.tz;
  }

  // ---- emission

  private emitFrame(dt: number) {
    const sys = this.sys;
    if (this.delay > 0) {
      this.delay -= dt;
      if (this.delay > 0) return;
      dt = -this.delay;
      this.delay = 0;
    }
    const D = sys.duration;
    let t0 = this.time;
    let remaining = dt;
    // split at the end of the duration (loop wrap / end of emission)
    for (let guard = 0; remaining > 1e-9 && this.emittingFlag && guard < 1000; guard++) {
      const seg = Math.min(remaining, D - t0);
      const t1 = t0 + seg;
      if (this.emissionEnabled && sys.emission) this.emitRange(t0, t1, seg, dt, dt - remaining);
      remaining -= seg;
      if (t1 >= D - 1e-9) {
        if (sys.looping) {
          t0 = 0;
          this.burstDone = [];
        } else {
          t0 = D;
          this.emittingFlag = false;
        }
      } else t0 = t1;
    }
    this.time = t0;
  }

  /** Emission for system time [t0, t1) (seg seconds), the segment starting `offset` into this frame's `dt`. */
  private emitRange(t0: number, t1: number, seg: number, dt: number, offset: number) {
    const em = this.sys.emission!;
    const nt = t0 / this.sys.duration;
    // rate over time
    const rate = (this.rateOverride ?? em.rate).eval(nt, Math.random());
    let count = 0;
    if (rate > 0) {
      this.acc += rate * seg;
      count = Math.floor(this.acc);
      this.acc -= count;
    }
    // rate over distance (emitter movement this frame, shared out over the segment)
    const rd = em.dist.eval(nt, Math.random());
    if (rd > 0 && !Number.isNaN(this.ptx)) {
      const d = Math.hypot(this.tx - this.ptx, this.ty - this.pty, this.tz - this.ptz) * (seg / dt);
      this.acc += rd * d;
      const c = Math.floor(this.acc);
      this.acc -= c;
      count += c;
    }
    for (let k = 0; k < count; k++) {
      // spread over the segment: the k-th particle is born at fraction f of the frame
      const f = (offset + seg * ((k + 1) / count)) / dt;
      this.spawn(f, nt, dt);
    }
    // bursts
    const bursts = this.burstsOverride ?? em.bursts;
    for (let b = 0; b < bursts.length; b++) {
      const br = bursts[b];
      const cycles = br.cycles <= 0 ? Infinity : br.cycles;
      let done = this.burstDone[b] ?? 0;
      while (done < cycles) {
        const tb = br.time + done * br.interval;
        if (tb > t1 || (tb === t1 && t1 < this.sys.duration)) break;
        if (tb < t0 && !(t0 === 0 && tb === 0)) {
          done++;
          continue;
        }
        done++;
        if (br.probability < 1 && Math.random() > br.probability) continue;
        const n = Math.round(br.count.eval(nt, Math.random()));
        const f = (offset + Math.max(0, tb - t0)) / dt;
        for (let k = 0; k < n; k++) this.spawn(f, nt, dt);
      }
      this.burstDone[b] = done;
    }
  }

  private grow() {
    const cap = Math.max(16, this.cap * 2);
    const f32 = (a: Float32Array) => {
      const b = new Float32Array(cap);
      b.set(a);
      return b;
    };
    this.px = f32(this.px); this.py = f32(this.py); this.pz = f32(this.pz);
    this.vx = f32(this.vx); this.vy = f32(this.vy); this.vz = f32(this.vz);
    this.age = f32(this.age); this.life = f32(this.life);
    this.sx0 = f32(this.sx0); this.sy0 = f32(this.sy0);
    this.rot = f32(this.rot); this.rdir = f32(this.rdir);
    this.cr = f32(this.cr); this.cg = f32(this.cg); this.cb = f32(this.cb); this.ca = f32(this.ca);
    this.row = f32(this.row);
    const s = new Uint32Array(cap);
    s.set(this.seed);
    this.seed = s;
    this.cap = cap;
  }

  private readonly sp = new Float64Array(3);
  private readonly sd = new Float64Array(3);

  /**
   * Spawn one particle born at fraction `f` (0..1) of the frame (emitter position interpolated from the previous
   * frame; the particle then moves for the rest of the frame). Returns its index (-1 when at max particles).
   */
  private spawn(f: number, nt: number, dt = 0): number {
    const sys = this.sys;
    const max = this.maxOverride >= 0 ? this.maxOverride : sys.maxParticles;
    if (this.n >= max) return -1;
    if (this.n >= this.cap) this.grow();
    const i = this.n++;
    const seed = (this.seedCounter = (Math.imul(this.seedCounter, 1664525) + 1013904223) >>> 0);
    this.seed[i] = seed;
    this.sampleShape(seed);
    // shape space → world: position via the position matrix, direction via the direction matrix
    const P = this.posMatrix, Dm = this.dirMatrix, sp = this.sp, sd = this.sd;
    const back = 1 - f;
    const ex = Number.isNaN(this.ptx) ? this.tx : this.tx + (this.ptx - this.tx) * back;
    const ey = Number.isNaN(this.ptx) ? this.ty : this.ty + (this.pty - this.ty) * back;
    const ez = Number.isNaN(this.ptx) ? this.tz : this.tz + (this.ptz - this.tz) * back;
    let wx = ex + P[0] * sp[0] + P[1] * sp[1] + P[2] * sp[2];
    let wy = ey + P[3] * sp[0] + P[4] * sp[1] + P[5] * sp[2];
    let wz = ez + P[6] * sp[0] + P[7] * sp[1] + P[8] * sp[2];
    const speed = (this.speedOverride ?? sys.speed).eval(nt, prand(seed, R_SPEED));
    let vx = (Dm[0] * sd[0] + Dm[1] * sd[1] + Dm[2] * sd[2]) * speed;
    let vy = (Dm[3] * sd[0] + Dm[4] * sd[1] + Dm[5] * sd[2]) * speed;
    let vz = (Dm[6] * sd[0] + Dm[7] * sd[1] + Dm[8] * sd[2]) * speed;
    if (!sys.worldSpace) {
      // into simulation (local) space
      const a = this.simInv;
      const dx = wx - this.tx, dy = wy - this.ty, dz = wz - this.tz;
      wx = a[0] * dx + a[1] * dy + a[2] * dz;
      wy = a[3] * dx + a[4] * dy + a[5] * dz;
      wz = a[6] * dx + a[7] * dy + a[8] * dz;
      const ux = vx, uy = vy, uz = vz;
      vx = a[0] * ux + a[1] * uy + a[2] * uz;
      vy = a[3] * ux + a[4] * uy + a[5] * uz;
      vz = a[6] * ux + a[7] * uy + a[8] * uz;
    }
    const pre = back * dt; // the rest of the frame after birth
    this.px[i] = wx + vx * pre;
    this.py[i] = wy + vy * pre;
    this.pz[i] = wz + vz * pre;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.age[i] = pre;
    this.life[i] = Math.max(1e-4, sys.life.eval(nt, prand(seed, R_LIFE)));
    const s = sys.size.eval(nt, prand(seed, R_SIZE)) * this.sizeScale;
    this.sx0[i] = s;
    this.sy0[i] = sys.sizeY ? sys.sizeY.eval(nt, prand(seed, R_SIZEY)) * this.sizeScale : s;
    const flip = sys.flipRot > 0 && prand(seed, R_FLIP) < sys.flipRot * 0.5 ? -1 : 1;
    this.rdir[i] = flip;
    let r0 = sys.startRot.eval(nt, prand(seed, R_ROT)) * flip;
    if (sys.shape?.alignToDirection) r0 += Math.atan2(-vy, vx);
    this.rot[i] = r0;
    (this.startColorOverride ?? sys.startColor).eval(nt, prand(seed, R_COLOR), this.c4);
    this.cr[i] = this.c4[0];
    this.cg[i] = this.c4[1];
    this.cb[i] = this.c4[2];
    this.ca[i] = this.c4[3];
    const uv = sys.uv;
    this.row[i] = uv && !uv.wholeSheet ? (uv.randomRow ? Math.floor(prand(seed, R_ROW) * uv.ty) : uv.row) : 0;
    for (const s2 of this.subs) if (s2.type === SUB_BIRTH) this.fireSub(s2, i);
    return i;
  }

  /** Shape module: position (sp) and unit direction (sd) in the emitter's space. */
  private sampleShape(seed: number) {
    const sh = this.sys.shape, sp = this.sp, sd = this.sd;
    const rnd = Math.random;
    sp[0] = sp[1] = sp[2] = 0;
    sd[0] = 0;
    sd[1] = 0;
    sd[2] = 1;
    if (!sh) return;
    void seed;
    const type = sh.type ?? 4;
    const radius = sh.radius?.value ?? sh.radius ?? 1;
    const thk = Math.min(1, Math.max(0, sh.radiusThickness ?? 1));
    const arcDeg = this.arcOverride >= 0 ? this.arcOverride : sh.arc?.value ?? 360;
    const arcMode = sh.arc?.mode ?? 0;
    const arcAngle = () => {
      const a = (arcDeg * Math.PI) / 180;
      if (arcMode === 0) return rnd() * a;
      // loop / ping-pong / burst spread: walk round the arc (speed 1 arc per second by default)
      this.arcPhase += 0.05;
      const ph = this.arcPhase % 1;
      return (arcMode === 2 ? 1 - Math.abs(2 * ph - 1) : ph) * a;
    };
    const discR = () => radius * Math.sqrt((1 - thk) ** 2 + rnd() * (1 - (1 - thk) ** 2));
    switch (type) {
      case 0: case 1: case 2: case 3: { // sphere / hemisphere (shell when thickness 0)
        const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, rr = Math.sqrt(1 - z * z);
        sd[0] = rr * Math.cos(a);
        sd[1] = rr * Math.sin(a);
        sd[2] = type >= 2 ? Math.abs(z) : z;
        const r = type === 1 || type === 3 ? radius : radius * Math.cbrt((1 - thk) ** 3 + rnd() * (1 - (1 - thk) ** 3));
        sp[0] = sd[0] * r;
        sp[1] = sd[1] * r;
        sp[2] = sd[2] * r;
        break;
      }
      case 4: case 7: case 8: case 9: { // cone: from the base disc, opening by the cone angle
        const a = arcAngle(), r = type === 7 || type === 9 ? radius : discR();
        const k = radius > 0 ? r / radius : 0, ta = Math.tan(((sh.angle ?? 25) * Math.PI) / 180);
        sp[0] = Math.cos(a) * r;
        sp[1] = Math.sin(a) * r;
        sp[2] = 0;
        let dx = Math.cos(a) * k * ta, dy = Math.sin(a) * k * ta, dz = 1;
        const l = Math.hypot(dx, dy, dz);
        dx /= l; dy /= l; dz /= l;
        if (type >= 8) {
          const h = rnd() * (sh.length ?? 5);
          sp[0] += dx * h / dz;
          sp[1] += dy * h / dz;
          sp[2] = h;
        }
        sd[0] = dx; sd[1] = dy; sd[2] = dz;
        break;
      }
      case 5: case 15: case 16: { // box: volume of the shape-scale size, emitting along +z
        const s = this.sys.shapeScale;
        sp[0] = (rnd() - 0.5) * s[0];
        sp[1] = (rnd() - 0.5) * s[1];
        sp[2] = (rnd() - 0.5) * s[2];
        this.shapeXform(true);
        return;
      }
      case 10: case 11: case 17: { // circle / donut
        const a = arcAngle(), r = type === 11 ? radius : discR();
        sd[0] = Math.cos(a);
        sd[1] = Math.sin(a);
        sd[2] = 0;
        sp[0] = sd[0] * r;
        sp[1] = sd[1] * r;
        break;
      }
      case 12: { // single-sided edge along x, emitting +y
        sp[0] = (rnd() * 2 - 1) * radius;
        sd[0] = 0; sd[1] = 1; sd[2] = 0;
        break;
      }
      case 6: { // mesh, placement "edge": only Unity's built-in Plane (10 × 10 in XZ, 10 × 10 quads, normal +y) is used
        const tri = rnd() < 0.5, e = Math.floor(rnd() * 3), t = rnd();
        // the triangle (0,0) (1,0) (0,1) of a quad, or its other half
        const u = e === 0 ? t : e === 1 ? 0 : t, w = e === 0 ? 0 : e === 1 ? t : 1 - t;
        sp[0] = Math.floor(rnd() * 10) + (tri ? u : 1 - u) - 5;
        sp[2] = Math.floor(rnd() * 10) + (tri ? w : 1 - w) - 5;
        sd[0] = 0; sd[1] = 1; sd[2] = 0;
        break;
      }
      case 18: { // rectangle
        sp[0] = rnd() - 0.5;
        sp[1] = rnd() - 0.5;
        break;
      }
      default: break;
    }
    this.shapeXform(false);
  }

  /** Shape position/rotation/scale + random direction/position amounts. */
  private shapeXform(boxScaled: boolean) {
    const sh = this.sys.shape!, sp = this.sp, sd = this.sd;
    const s = this.sys.shapeScale, R = this.sys.shapeM, t = this.sys.shapePos;
    const x = boxScaled ? sp[0] : sp[0] * s[0], y = boxScaled ? sp[1] : sp[1] * s[1], z = boxScaled ? sp[2] : sp[2] * s[2];
    sp[0] = t[0] + R[0] * x + R[1] * y + R[2] * z;
    sp[1] = t[1] + R[3] * x + R[4] * y + R[5] * z;
    sp[2] = t[2] + R[6] * x + R[7] * y + R[8] * z;
    const dx = sd[0], dy = sd[1], dz = sd[2];
    sd[0] = R[0] * dx + R[1] * dy + R[2] * dz;
    sd[1] = R[3] * dx + R[4] * dy + R[5] * dz;
    sd[2] = R[6] * dx + R[7] * dy + R[8] * dz;
    const sph = sh.sphericalDirectionAmount ?? 0, rd = sh.randomDirectionAmount ?? 0, rp = sh.randomPositionAmount ?? 0;
    if (sph > 0) {
      const l = Math.hypot(sp[0], sp[1], sp[2]) || 1;
      for (let k = 0; k < 3; k++) sd[k] += (sp[k] / l - sd[k]) * sph;
    }
    if (rd > 0) {
      const zz = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, rr = Math.sqrt(1 - zz * zz);
      sd[0] += (rr * Math.cos(a) - sd[0]) * rd;
      sd[1] += (rr * Math.sin(a) - sd[1]) * rd;
      sd[2] += (zz - sd[2]) * rd;
    }
    if (sph > 0 || rd > 0) {
      const l = Math.hypot(sd[0], sd[1], sd[2]) || 1;
      sd[0] /= l; sd[1] /= l; sd[2] /= l;
    }
    if (rp > 0) for (let k = 0; k < 3; k++) sp[k] += (Math.random() * 2 - 1) * rp;
  }

  // ---- simulation

  private simulate(dt: number) {
    const sys = this.sys;
    const nsys = this.time / sys.duration;
    const g = this.gSim;
    const col = sys.collision;
    const D = this.dirMatrix, Inv = this.simInv, world = sys.worldSpace;
    const dampenK = sys.limit ? 1 - Math.pow(1 - Math.min(1, sys.limit.dampen), dt * DAMPEN_FPS) : 0;
    if (col && col.type !== 0) this.gatherColliders(dt);
    for (let i = 0; i < this.n; i++) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        this.kill(i);
        i--;
        continue;
      }
      const seed = this.seed[i];
      const t = this.age[i] / this.life[i];
      let vx = this.vx[i], vy = this.vy[i], vz = this.vz[i];
      // gravity (Physics.gravity × modifier)
      const gm = sys.gravity.mode === 0 ? sys.gravity.s : sys.gravity.eval(nsys, prand(seed, R_GRAV));
      if (gm !== 0) {
        vx += g[0] * gm * dt;
        vy += g[1] * gm * dt;
        vz += g[2] * gm * dt;
      }
      // force over lifetime
      const fo = sys.force;
      if (fo) {
        const rr = fo.perFrame ? Math.random() : -1;
        const fx = fo.x.eval(t, rr >= 0 ? rr : prand(seed, R_FX));
        const fy = fo.y.eval(t, rr >= 0 ? Math.random() : prand(seed, R_FY));
        const fz = fo.z.eval(t, rr >= 0 ? Math.random() : prand(seed, R_FZ));
        const a = this.toSim(fx, fy, fz, fo.world, D, Inv, world);
        vx += a[0] * dt;
        vy += a[1] * dt;
        vz += a[2] * dt;
      }
      // limit velocity over lifetime
      const li = sys.limit;
      if (li) {
        const lim = li.mag.eval(t, prand(seed, R_LIM));
        const sp = Math.hypot(vx, vy, vz);
        if (sp > lim && sp > 0) {
          const k = (sp - (sp - lim) * dampenK) / sp;
          vx *= k;
          vy *= k;
          vz *= k;
        }
      }
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.vz[i] = vz;
      // velocity over lifetime (added to the motion, not stored)
      let ox = 0, oy = 0, oz = 0;
      const vo = sys.vol;
      if (vo) {
        const o = this.toSim(vo.x.eval(t, prand(seed, R_VX)), vo.y.eval(t, prand(seed, R_VY)), vo.z.eval(t, prand(seed, R_VZ)), vo.world, D, Inv, world);
        ox = o[0];
        oy = o[1];
        oz = o[2];
      }
      const prevX = this.px[i], prevY = this.py[i], prevZ = this.pz[i];
      this.px[i] += (vx + ox) * dt;
      this.py[i] += (vy + oy) * dt;
      this.pz[i] += (vz + oz) * dt;
      // rotation over lifetime / by speed (radians per second)
      let av = 0;
      if (sys.rol) av += sys.rol.eval(t, prand(seed, R_ROL));
      if (sys.rbs) {
        const r = sys.rbs.range, sp = Math.hypot(vx + ox, vy + oy, vz + oz);
        av += sys.rbs.z.eval(Math.min(1, Math.max(0, (sp - r[0]) / ((r[1] - r[0]) || 1))), prand(seed, R_RBS));
      }
      if (av !== 0) this.rot[i] += av * this.rdir[i] * dt;
      if (col && this.collide(i, prevX, prevY, prevZ)) {
        i--; // killed: the last particle moved into slot i
      }
    }
  }

  /** Colliders the particles can reach this frame: bounds of the particles grown by their speed and size. */
  private gatherColliders(dt: number) {
    const near = this.nearColliders;
    near.length = 0;
    const w = this.env.world;
    if (!w || this.n === 0) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, m = 0;
    const local = !this.sys.worldSpace;
    for (let i = 0; i < this.n; i++) {
      let x = this.px[i], y = this.py[i];
      if (local) {
        const wp = this.worldPos(i);
        x = wp[0];
        y = wp[1];
      }
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const r = (Math.abs(this.vx[i]) + Math.abs(this.vy[i])) * dt + this.sx0[i];
      if (r > m) m = r;
    }
    m += 1;
    x0 -= m; y0 -= m; x1 += m; y1 += m;
    const mask = (this.sys.collision!.collidesWith?.m_Bits ?? -1) >>> 0;
    for (const co of w.colliders) {
      const b = co.box;
      if (b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1) continue;
      if (co.enabled === false || co.isTrigger || co.noContact || !((mask >>> co.layer) & 1)) continue;
      near.push(co);
    }
  }

  private readonly v3: [number, number, number] = [0, 0, 0];
  /** A module vector in world or local space → simulation space. */
  private toSim(x: number, y: number, z: number, inWorld: boolean, D: M3, Inv: M3, simWorld: boolean): [number, number, number] {
    const o = this.v3;
    const M = inWorld ? (simWorld ? null : Inv) : simWorld ? D : null;
    if (!M) {
      o[0] = x; o[1] = y; o[2] = z;
    } else {
      o[0] = M[0] * x + M[1] * y + M[2] * z;
      o[1] = M[3] * x + M[4] * y + M[5] * z;
      o[2] = M[6] * x + M[7] * y + M[8] * z;
    }
    return o;
  }

  /** Remove particle i (swap with the last, like Unity), firing death sub emitters. */
  private kill(i: number) {
    for (const s of this.subs) if (s.type === SUB_DEATH) this.fireSub(s, i);
    const j = --this.n;
    if (i === j) return;
    this.px[i] = this.px[j]; this.py[i] = this.py[j]; this.pz[i] = this.pz[j];
    this.vx[i] = this.vx[j]; this.vy[i] = this.vy[j]; this.vz[i] = this.vz[j];
    this.age[i] = this.age[j]; this.life[i] = this.life[j];
    this.sx0[i] = this.sx0[j]; this.sy0[i] = this.sy0[j];
    this.rot[i] = this.rot[j]; this.rdir[i] = this.rdir[j];
    this.cr[i] = this.cr[j]; this.cg[i] = this.cg[j]; this.cb[i] = this.cb[j]; this.ca[i] = this.ca[j];
    this.seed[i] = this.seed[j]; this.row[i] = this.row[j];
  }

  private readonly subColor = new Float64Array(4);
  private fireSub(s: { inst: PSInstance; type: number; props: number; probability: number }, i: number) {
    if (s.probability < 1 && Math.random() > s.probability) return;
    let color: Float64Array | null = null;
    if (s.props & 1) {
      this.particleColor(i, this.subColor);
      color = this.subColor;
    }
    const [x, y, z] = this.worldPos(i);
    // death/collision sub emitters emit their bursts
    let count = 0;
    for (const b of s.inst.sys.emission?.bursts ?? []) count += Math.round(b.count.eval(0, Math.random()));
    if (s.type === SUB_BIRTH && count === 0) count = 1;
    s.inst.emitAt(x, y, z, count, color);
  }

  private readonly wp: [number, number, number] = [0, 0, 0];
  private worldPos(i: number): [number, number, number] {
    const o = this.wp;
    if (this.sys.worldSpace) {
      o[0] = this.px[i];
      o[1] = this.py[i];
      o[2] = this.pz[i];
    } else {
      const W = this.simMatrix, x = this.px[i], y = this.py[i], z = this.pz[i];
      o[0] = this.tx + W[0] * x + W[1] * y + W[2] * z;
      o[1] = this.ty + W[3] * x + W[4] * y + W[5] * z;
      o[2] = this.tz + W[6] * x + W[7] * y + W[8] * z;
    }
    return o;
  }

  private particleColor(i: number, out: Float64Array) {
    out[0] = this.cr[i];
    out[1] = this.cg[i];
    out[2] = this.cb[i];
    out[3] = this.ca[i];
    const col = this.sys.col;
    if (col) {
      col.eval(this.age[i] / this.life[i], prand(this.seed[i], R_COL), this.c4);
      out[0] *= this.c4[0];
      out[1] *= this.c4[1];
      out[2] *= this.c4[2];
      out[3] *= this.c4[3];
    }
  }

  private particleSize(i: number): number {
    const sol = this.sys.sol;
    return this.sx0[i] * (sol ? sol.x.eval(this.age[i] / this.life[i], prand(this.seed[i], R_SOL)) : 1);
  }

  /** Particle state in world space for the collision module: x, y, z, vx, vy, vz, previous x, previous y. */
  private readonly cw = new Float64Array(8);

  /**
   * Collision module: planes, or the 2D world (the physics world's colliders). Local-space particles are taken to
   * world space and back. Returns true when the particle was killed.
   */
  private collide(i: number, prevX: number, prevY: number, prevZ: number): boolean {
    const c = this.sys.collision!;
    const w = this.cw;
    const local = !this.sys.worldSpace;
    const W = this.simMatrix;
    if (local) {
      const x = this.px[i], y = this.py[i], z = this.pz[i], vx = this.vx[i], vy = this.vy[i], vz = this.vz[i];
      w[0] = this.tx + W[0] * x + W[1] * y + W[2] * z;
      w[1] = this.ty + W[3] * x + W[4] * y + W[5] * z;
      w[2] = this.tz + W[6] * x + W[7] * y + W[8] * z;
      w[3] = W[0] * vx + W[1] * vy + W[2] * vz;
      w[4] = W[3] * vx + W[4] * vy + W[5] * vz;
      w[5] = W[6] * vx + W[7] * vy + W[8] * vz;
      w[6] = this.tx + W[0] * prevX + W[1] * prevY + W[2] * prevZ;
      w[7] = this.ty + W[3] * prevX + W[4] * prevY + W[5] * prevZ;
    } else {
      w[0] = this.px[i]; w[1] = this.py[i]; w[2] = this.pz[i];
      w[3] = this.vx[i]; w[4] = this.vy[i]; w[5] = this.vz[i];
      w[6] = prevX; w[7] = prevY;
    }
    const r = this.particleSize(i) * 0.5 * (c.radiusScale ?? 1);
    let nx = 0, ny = 0, nz = 0, hit = false;
    if (c.type === 0) {
      // planes: point in the emitter's local space, normal in its rotation frame (they move with the emitter)
      for (const pl of (c.planes ?? []) as { p: number[]; n: number[] }[]) {
        const F = this.full, R = this.rotOnly;
        const qx = this.tx + F[0] * pl.p[0] + F[1] * pl.p[1] + F[2] * pl.p[2];
        const qy = this.ty + F[3] * pl.p[0] + F[4] * pl.p[1] + F[5] * pl.p[2];
        const qz = this.tz + F[6] * pl.p[0] + F[7] * pl.p[1] + F[8] * pl.p[2];
        let ax = R[0] * pl.n[0] + R[1] * pl.n[1] + R[2] * pl.n[2];
        let ay = R[3] * pl.n[0] + R[4] * pl.n[1] + R[5] * pl.n[2];
        let az = R[6] * pl.n[0] + R[7] * pl.n[1] + R[8] * pl.n[2];
        const l = Math.hypot(ax, ay, az) || 1;
        ax /= l; ay /= l; az /= l;
        const d = (w[0] - qx) * ax + (w[1] - qy) * ay + (w[2] - qz) * az;
        if (d < r) {
          w[0] += (r - d) * ax;
          w[1] += (r - d) * ay;
          w[2] += (r - d) * az;
          nx = ax; ny = ay; nz = az;
          hit = true;
          break;
        }
      }
    } else {
      const x = w[0], y = w[1], px = w[6], py = w[7];
      for (const co of this.nearColliders) {
        const b = co.box;
        if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) continue;
        // the face the particle came through
        if (py >= b.y1 + r - 1e-4) { ny = 1; w[1] = b.y1 + r; }
        else if (py <= b.y0 - r + 1e-4) { ny = -1; w[1] = b.y0 - r; }
        else if (px <= b.x0 - r + 1e-4) { nx = -1; w[0] = b.x0 - r; }
        else if (px >= b.x1 + r - 1e-4) { nx = 1; w[0] = b.x1 + r; }
        else {
          // started inside: push out along the shallowest axis
          const dl = x - (b.x0 - r), dr = b.x1 + r - x, dd = y - (b.y0 - r), du = b.y1 + r - y, m = Math.min(dl, dr, dd, du);
          if (m === du) { ny = 1; w[1] = b.y1 + r; } else if (m === dd) { ny = -1; w[1] = b.y0 - r; } else if (m === dl) { nx = -1; w[0] = b.x0 - r; } else { nx = 1; w[0] = b.x1 + r; }
        }
        hit = true;
        break;
      }
    }
    if (!hit) return false;
    // reflect: normal component × bounce, then dampen (fraction of speed lost)
    const t = this.age[i] / this.life[i];
    const cc = this.sys.collisionCurves!;
    const bounce = cc.bounce.eval(t, Math.random());
    const dampen = cc.dampen.eval(t, Math.random());
    const loss = cc.loss.eval(t, Math.random());
    let vx = w[3], vy = w[4], vz = w[5];
    const vn = vx * nx + vy * ny + vz * nz;
    if (vn < 0) {
      vx -= (1 + bounce) * vn * nx;
      vy -= (1 + bounce) * vn * ny;
      vz -= (1 + bounce) * vn * nz;
    }
    vx *= 1 - dampen;
    vy *= 1 - dampen;
    vz *= 1 - dampen;
    if (local) {
      const a = this.simInv;
      const dx = w[0] - this.tx, dy = w[1] - this.ty, dz = w[2] - this.tz;
      this.px[i] = a[0] * dx + a[1] * dy + a[2] * dz;
      this.py[i] = a[3] * dx + a[4] * dy + a[5] * dz;
      this.pz[i] = a[6] * dx + a[7] * dy + a[8] * dz;
      this.vx[i] = a[0] * vx + a[1] * vy + a[2] * vz;
      this.vy[i] = a[3] * vx + a[4] * vy + a[5] * vz;
      this.vz[i] = a[6] * vx + a[7] * vy + a[8] * vz;
    } else {
      this.px[i] = w[0]; this.py[i] = w[1]; this.pz[i] = w[2];
      this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    }
    this.age[i] += loss * this.life[i];
    for (const s of this.subs) if (s.type === SUB_COLLISION) this.fireSub(s, i);
    const speed = Math.hypot(vx, vy, vz);
    if (this.age[i] >= this.life[i] || speed < (c.minKillSpeed ?? 0) || speed > (c.maxKillSpeed ?? 1e9)) {
      this.kill(i);
      return true;
    }
    return false;
  }

  // ---- render

  private static tints = new Map<string, Map<number, CanvasImageSource>>();

  /** The texture multiplied by an RGB colour (cached per 5-bit colour; white = the texture itself). */
  private tinted(img: HTMLImageElement, file: string, r: number, g: number, b: number): CanvasImageSource {
    const qr = Math.min(31, Math.round(r * 31)), qg = Math.min(31, Math.round(g * 31)), qb = Math.min(31, Math.round(b * 31));
    if (qr === 31 && qg === 31 && qb === 31) return img;
    let m = PSInstance.tints.get(file);
    if (!m) PSInstance.tints.set(file, (m = new Map()));
    const key = (qr << 10) | (qg << 5) | qb;
    let cv = m.get(key);
    if (!cv) {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const x = c.getContext("2d")!;
      x.drawImage(img, 0, 0);
      x.globalCompositeOperation = "multiply";
      x.fillStyle = `rgb(${(qr / 31) * 255},${(qg / 31) * 255},${(qb / 31) * 255})`;
      x.fillRect(0, 0, c.width, c.height);
      x.globalCompositeOperation = "destination-in";
      x.drawImage(img, 0, 0);
      cv = c;
      m.set(key, cv);
    }
    return cv;
  }

  /** Renderer sorting distance: the transform's z (+ sorting fudge). */
  updateDrawable() {
    this.drawable.z = this.tz + this.sys.render.fudge;
  }

  get particleCount() {
    let n = this.n;
    for (const s of this.subs) n += s.inst.particleCount;
    return n;
  }

  draw(v: View) {
    const sys = this.sys, rd = sys.render;
    if (this.n === 0 || !rd.enabled || HEADLESS || !rd.tex) return;
    const img = this.lib.textures.get(rd.tex);
    if (!img) return;
    const ctx = v.ctx;
    const ppu = v.ppu, cx = v.x + v.shakeX, cy = v.y + v.shakeY, hx = v.ox + v.width / 2, hy = v.oy + v.height / 2;
    const maxPx = rd.maxSize * v.height, minPx = rd.minSize * v.height;
    const x0 = v.ox, x1 = v.ox + v.width, y0 = v.oy, y1 = v.oy + v.height;
    const uv = sys.uv;
    const tw = img.naturalWidth / (uv?.tx ?? 1), th = img.naturalHeight / (uv?.ty ?? 1);
    const tint = rd.tint;
    const additive = rd.blend !== "source-over";
    ctx.globalCompositeOperation = rd.blend;
    const c = this.c4;
    const W = this.simMatrix, local = !sys.worldSpace;
    const stretched = rd.mode === 1;
    for (let i = 0; i < this.n; i++) {
      // world position
      let x = this.px[i], y = this.py[i], z = this.pz[i];
      if (local) {
        const lx = x, ly = y, lz = z;
        x = this.tx + W[0] * lx + W[1] * ly + W[2] * lz;
        y = this.ty + W[3] * lx + W[4] * ly + W[5] * lz;
        z = this.tz + W[6] * lx + W[7] * ly + W[8] * lz;
      }
      const dz = v.dist + z;
      if (dz <= 0.3) continue;
      const k = (CAM_DIST / dz) * ppu;
      const X = hx + (x - cx) * k, Y = hy - (y - cy) * k;
      const t = this.age[i] / this.life[i];
      const seed = this.seed[i];
      const sol = sys.sol;
      const sz = sol ? sol.x.eval(t, prand(seed, R_SOL)) : 1;
      let S = this.sx0[i] * sz * k;
      let SY = (sol?.y ? this.sy0[i] * sol.y.eval(t, prand(seed, R_SOL)) : this.sy0[i] * sz) * k;
      if (S > maxPx) { SY *= maxPx / S; S = maxPx; }
      if (S < minPx) { SY *= minPx / Math.max(S, 1e-6); S = minPx; }
      if (S < 0.25 && SY < 0.25) continue;
      const ext = Math.max(S, SY) * (stretched ? 4 : 1);
      if (X + ext < x0 || X - ext > x1 || Y + ext < y0 || Y - ext > y1) continue;
      // colour = start colour × colour over lifetime × material
      c[0] = this.cr[i]; c[1] = this.cg[i]; c[2] = this.cb[i]; c[3] = this.ca[i];
      if (sys.col) {
        const o = this.tmpCol;
        sys.col.eval(t, prand(seed, R_COL), o);
        c[0] *= o[0]; c[1] *= o[1]; c[2] *= o[2]; c[3] *= o[3];
      }
      let r = c[0] * tint[0], g = c[1] * tint[1], b = c[2] * tint[2], a = c[3] * tint[3];
      const mx = Math.max(r, g, b);
      if (mx > 1) {
        // brighter than the texture (legacy 2× tint): additive blends carry the excess in alpha
        if (additive) a *= mx;
        r /= mx; g /= mx; b /= mx;
      }
      if (a <= 0.004) continue;
      ctx.globalAlpha = a > 1 ? 1 : a;
      const src = this.tinted(img, rd.tex, r, g, b);
      // texture sheet frame
      let col = 0, row = 0;
      if (uv) {
        const frames = uv.wholeSheet ? uv.tx * uv.ty : uv.tx;
        const ft = uv.cycles === 1 ? t : (t * uv.cycles) % 1;
        let fr = Math.floor(uv.fot.eval(ft, prand(seed, R_FRAME)) * frames + uv.start.eval(0, prand(seed, R_FRAME)));
        fr = ((fr % frames) + frames) % frames;
        if (uv.wholeSheet) {
          col = fr % uv.tx;
          row = Math.floor(fr / uv.tx);
        } else {
          col = fr;
          row = this.row[i];
        }
      }
      if (stretched) {
        // stretched billboard: along the screen-space velocity, head at the particle, tail behind it
        let vx = this.vx[i], vy = this.vy[i];
        if (local) {
          const ux = vx, uy = vy, uz = this.vz[i];
          vx = W[0] * ux + W[1] * uy + W[2] * uz;
          vy = W[3] * ux + W[4] * uy + W[5] * uz;
        }
        const sp = Math.hypot(vx, vy);
        const len = (this.sx0[i] * sz * rd.lengthScale + sp * rd.velocityScale) * (CAM_DIST / dz) * ppu;
        const ca = sp > 1e-6 ? vx / sp : 1, sa = sp > 1e-6 ? -vy / sp : 0;
        ctx.setTransform(ca, sa, -sa, ca, X, Y);
        ctx.drawImage(src, col * tw, row * th, tw, th, -len, -S / 2, len, S);
        continue;
      }
      const rot = this.rot[i];
      if (rot !== 0) {
        // particle rotation is clockwise on screen
        const cs = Math.cos(rot), sn = Math.sin(rot);
        ctx.setTransform(cs, sn, -sn, cs, X, Y);
        ctx.drawImage(src, col * tw, row * th, tw, th, -S / 2, -SY / 2, S, SY);
      } else {
        ctx.setTransform(1, 0, 0, 1, X, Y);
        ctx.drawImage(src, col * tw, row * th, tw, th, -S / 2, -SY / 2, S, SY);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  private readonly tmpCol = new Float64Array(4);
}

// ------------------------------------------------------------------------------------------------ world

/** Every ParticleSystem of a fight (or of the Knight's death): update order, attaching, prefabs, drawables. */
export class ParticleWorld {
  readonly instances: PSInstance[] = [];
  private readonly list: Drawable[] = [];
  readonly env: PWorldEnv;

  constructor(readonly lib: ParticleLib, world: World | null) {
    this.env = { world, gravity: lib.index.physics?.gravity3d ?? [0, -9.81, 0] };
  }

  add(inst: PSInstance) {
    this.instances.push(inst);
    return inst;
  }

  /** A system on a free transform (not a GameObject). */
  create(id: string | undefined, frame: PSFrame | (() => PSFrame), qRest: number[] | null = null): PSInstance | null {
    const sys = this.lib.system(id);
    if (!sys) return null;
    return this.add(new PSInstance(sys, frame, this.env, this.lib, qRest));
  }

  /**
   * Attach the node's ParticleSystem to a GameObject: go.particles drives it (PlayParticleEmitter & co.); the object
   * takes the node's local rotation and scale. Child objects that already carry systems become its Play/Stop children.
   */
  attach(go: GO, node: PNode | null): PSInstance | null {
    if (!node?.id) return null;
    const sys = this.lib.system(node.id);
    if (!sys) return null;
    const q = node.q ?? [0, 0, 0, 1];
    const pureZ = Math.abs(q[0]) < 1e-6 && Math.abs(q[1]) < 1e-6;
    if (pureZ) go.rot = (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI;
    if (node.s) {
      go.sx = node.s[0];
      go.sy = node.s[1];
    }
    const lsz = node.s?.[2] ?? 1;
    const fr = fixedFrame(0, 0, 0);
    const frame = () => {
      fr.x = go.x;
      fr.y = go.y;
      fr.z = go.z;
      const p = go.parent;
      fr.prot = p ? p.worldRot : 0;
      fr.psx = p ? p.worldScaleX : 1;
      fr.psy = p ? p.worldScaleY : 1;
      fr.rot = go.rot;
      fr.lsx = go.sx * (go.ry === 180 ? -1 : 1);
      fr.lsy = go.sy;
      fr.lsz = lsz;
      fr.active = go.activeInHierarchy;
      fr.destroyed = go.destroyed;
      return fr;
    };
    const inst = new PSInstance(sys, frame, this.env, this.lib, pureZ ? null : q, node.n);
    const x = node.x ?? {};
    if (x.SetParticleScale) inst.scaleFix = x.SetParticleScale.greatGrandParent ? null : x.SetParticleScale.grandParent ? "grandParent" : "parent";
    else if (x.KeepWorldScalePositive) inst.scaleFix = "positive";
    inst.goRef = go;
    if (x.ParticleSystemAutoRecycle || x.ParticleSystemAutoDestroy) inst.onDead = () => (x.ParticleSystemAutoRecycle ? go.recycle() : go.destroy());
    inst.onStopAction = (a) => (a === 1 ? go.setActive(false) : a === 2 ? go.destroy() : undefined);
    go.particles = inst;
    // Play/Stop with children: systems already attached below this object
    const link = (g: GO) => {
      for (const c of g.children) {
        if (c.particles instanceof PSInstance) inst.children.push(c.particles);
        else link(c);
      }
    };
    link(go);
    // and this one under the closest ancestor system
    for (let p = go.parent; p; p = p.parent) {
      if (p.particles instanceof PSInstance) {
        p.particles.children.push(inst);
        break;
      }
    }
    return this.add(inst);
  }

  update(dt: number) {
    let dead = false;
    for (const inst of this.instances) {
      inst.applyScaleFix();
      inst.update(dt);
      if (inst.goRef?.destroyed && inst.n === 0) dead = true;
    }
    if (dead) {
      let k = 0;
      for (const inst of this.instances) if (!(inst.goRef?.destroyed && inst.n === 0)) this.instances[k++] = inst;
      this.instances.length = k;
    }
  }

  /** Drawables of the systems with live particles (the same array every frame). */
  drawables(): Drawable[] {
    const out = this.list;
    out.length = 0;
    for (const inst of this.instances) {
      if (inst.particleCount === 0) continue;
      if (inst.n > 0) {
        inst.updateDrawable();
        out.push(inst.drawable);
      }
      for (const s of inst.subs) {
        if (s.inst.n > 0) {
          s.inst.updateDrawable();
          s.inst.drawable.z = inst.drawable.z;
          out.push(s.inst.drawable);
        }
      }
    }
    return out;
  }

  get particleCount() {
    let n = 0;
    for (const i of this.instances) n += i.particleCount;
    return n;
  }
}
