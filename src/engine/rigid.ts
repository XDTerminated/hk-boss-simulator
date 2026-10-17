// Free-rotation Rigidbody2D (no freezeRotation) against the static world, solved the way Unity's Physics2D
// (Box2D 2.x) does it:
//  - contact manifolds from b2CollidePolygons / b2CollidePolygonAndCircle (reference face, incident edge clipped to
//    the side planes, up to two points with feature ids); every shape carries the contact offset (b2_polygonRadius)
//  - b2Island::Solve: integrate velocities (gravity, angular damping w /= 1 + h·drag), warm-started sequential
//    impulses (8 velocity iterations, 2-point block solver, Coulomb friction mixed as sqrt(f1·f2), restitution 0),
//    integrate positions about the centre of mass, non-linear position correction (3 iterations, Baumgarte 0.2,
//    slop 0.005, max correction 0.2)
//  - mass properties of the colliders scaled to the Rigidbody2D's mass 1 (useAutoMass off), so the centre of mass of
//    a compound body (Staff + its Staff Head circle) sits where the shapes put it
//  - sleeping after 0.5 s below 0.01 u/s and 2°/s; a sleeping body gets no OnCollisionStay2D
// Static colliders are the world's boxes; a zero-thickness box (a tile-map edge) is a two-sided segment whose
// contact normal faces the shape's centroid. Near solids a fast body is sub-stepped so that no shape moves more
// than ~40% of its thinnest width per solve: Box2D's continuous (TOI) pass in spirit, nothing tunnels through edges.
import type { Box, Collider, ContactEvent, Vec2, World } from "./physics";

export type RigidShape =
  | { kind: "poly"; v: Vec2[]; friction?: number }
  | { kind: "circle"; c: Vec2; r: number; friction?: number };

/** Physics2DSettings (globalgamemanagers) / Box2D constants. */
const CONTACT_OFFSET = 0.01; // m_DefaultContactOffset = b2_polygonRadius (every shape's skin)
const LINEAR_SLOP = 0.005;
const BAUMGARTE = 0.2;
const MAX_LINEAR_CORRECTION = 0.2;
const VELOCITY_ITERATIONS = 8;
const POSITION_ITERATIONS = 3;
const MAX_TRANSLATION = 2; // per step: m_MaxTranslationSpeed 100 u/s at 50 Hz
const MAX_ROTATION = 2 * Math.PI; // m_MaxRotationSpeed 360° per step
const TIME_TO_SLEEP = 0.5;
const LINEAR_SLEEP_TOL = 0.01;
const ANGULAR_SLEEP_TOL = (2 * Math.PI) / 180;
const MAX_CONDITION = 1000; // b2_blockSolve k_maxConditionNumber
const MAX_SUBSTEPS = 16;

/** What the solver reads and writes on the owning Body (transform pivot, centre-of-mass velocity). */
export interface RigidHost {
  x: number; y: number; vx: number; vy: number; prevX: number; prevY: number;
  gravityScale: number; kinematic: boolean; collideMask: number;
}

interface Shape {
  circle: boolean;
  /** body frame: transform pivot at the origin, transform scale applied, unrotated; polygons CCW */
  v: Vec2[]; n: Vec2[]; c: Vec2; r: number; friction: number; count: number;
  /** world frame, refreshed for the current pose */
  wv: Vec2[]; wn: Vec2[]; wc: Vec2; x0: number; y0: number; x1: number; y1: number;
}

interface MPoint {
  /** local point: body frame for a face-A manifold (static reference), world for face-B */
  lx: number; ly: number; id: number;
  ni: number; ti: number;
  rx: number; ry: number; nm: number; tm: number;
}

interface Manifold {
  col: Collider; shape: number; faceB: boolean;
  /** reference face normal / point: world for face A (static), body frame for face B */
  lnx: number; lny: number; lpx: number; lpy: number;
  rB: number; count: number; vcount: number; p: [MPoint, MPoint];
  friction: number;
  /** world normal (static → body) at solve start */
  nx: number; ny: number;
  k11: number; k12: number; k22: number; m11: number; m12: number; m22: number;
}

interface Warm { shape: number; id: number; ni: number; ti: number }

const NO_CONTACTS: { enter: ContactEvent[]; stay: ContactEvent[]; exit: ContactEvent[] } = Object.freeze({ enter: [], stay: [], exit: [] }) as never;

const newPoint = (): MPoint => ({ lx: 0, ly: 0, id: 0, ni: 0, ti: 0, rx: 0, ry: 0, nm: 0, tm: 0 });

/** A static box as a Box2D polygon (4 vertices CCW) or a two-sided segment (2 vertices). */
const SV: Vec2[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
const SN: Vec2[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
let sCount = 0;
/** Segment: the only face the shape may be separated along (the one facing its centroid), else -1. */
let sFace = -1;

function loadStatic(b: Box, cx: number, cy: number): boolean {
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  if (w < 1e-6 && h < 1e-6) return false;
  if (w < 1e-6 || h < 1e-6) {
    // tile-map edge: v0 → v1 with normal n (face 0) and v1 → v0 with −n (face 1)
    sCount = 2;
    if (w < 1e-6) {
      SV[0].x = b.x0; SV[0].y = b.y1; SV[1].x = b.x0; SV[1].y = b.y0; // downward: normal −x... (t = (0,−1) → n = (−1, 0))
    } else {
      SV[0].x = b.x0; SV[0].y = b.y0; SV[1].x = b.x1; SV[1].y = b.y0; // rightward: n = (0, −1)
    }
    const tx = SV[1].x - SV[0].x, ty = SV[1].y - SV[0].y, l = Math.hypot(tx, ty);
    SN[0].x = ty / l; SN[0].y = -tx / l;
    SN[1].x = -SN[0].x; SN[1].y = -SN[0].y;
    sFace = SN[0].x * (cx - SV[0].x) + SN[0].y * (cy - SV[0].y) >= 0 ? 0 : 1;
    return true;
  }
  sCount = 4;
  sFace = -1;
  SV[0].x = b.x0; SV[0].y = b.y0; SV[1].x = b.x1; SV[1].y = b.y0; SV[2].x = b.x1; SV[2].y = b.y1; SV[3].x = b.x0; SV[3].y = b.y1;
  SN[0].x = 0; SN[0].y = -1; SN[1].x = 1; SN[1].y = 0; SN[2].x = 0; SN[2].y = 1; SN[3].x = -1; SN[3].y = 0;
  return true;
}

/** Clip-vertex scratch (b2ClipVertex). */
interface CV { x: number; y: number; ia: number; ib: number; ta: number; tb: number }
const cv = (): CV => ({ x: 0, y: 0, ia: 0, ib: 0, ta: 0, tb: 0 });
const INC = [cv(), cv()], CL1 = [cv(), cv()], CL2 = [cv(), cv()];

/** b2ClipSegmentToLine */
function clipSegment(out: CV[], inp: CV[], nx: number, ny: number, offset: number, vertexIndexA: number): number {
  let n = 0;
  const d0 = nx * inp[0].x + ny * inp[0].y - offset, d1 = nx * inp[1].x + ny * inp[1].y - offset;
  if (d0 <= 0) Object.assign(out[n++], inp[0]);
  if (d1 <= 0) Object.assign(out[n++], inp[1]);
  if (d0 * d1 < 0) {
    const t = d0 / (d0 - d1), o = out[n++];
    o.x = inp[0].x + t * (inp[1].x - inp[0].x);
    o.y = inp[0].y + t * (inp[1].y - inp[0].y);
    o.ia = vertexIndexA; o.ib = inp[0].ib; o.ta = 0; o.tb = 1; // vertex of A, face of B
  }
  return n;
}

const featureKey = (ia: number, ib: number, ta: number, tb: number) => ia | (ib << 8) | (ta << 16) | (tb << 17);

export class Rigid {
  shapes: Shape[] = [];
  /** body rotation (radians, CCW) and angular velocity (rad/s) */
  angle = 0;
  w = 0;
  angularDamping = 0.05;
  mass = 1;
  invMass = 1;
  /** rotational inertia about the centre of mass */
  I = 0;
  invI = 0;
  /** centre of mass in the body frame */
  lcx = 0;
  lcy = 0;
  awake = true;
  private sleepTime = 0;
  private sleepX = 0;
  private sleepY = 0;
  private sleepA = 0;
  private boundR = 0;
  private minWidth = Infinity;
  /** touching contacts of the last step: collider → bit per shape (+ normals) */
  private touching = new Map<Collider, { mask: number; normals: Vec2[] }>();
  private warm = new Map<Collider, Warm[]>();
  private prevH = 0;

  /**
   * Replace the collider geometry (a collider added, removed or resized). Like b2Body::ResetMassData the pivot stays
   * put and the centre-of-mass velocity follows the new centre (v += w × Δc).
   */
  setShapes(host: RigidHost, defs: RigidShape[]) {
    const oldC = this.worldCenter(host);
    this.shapes = [];
    for (const d of defs) {
      if (d.kind === "circle") {
        this.shapes.push(makeShape(true, [], d.c, d.r, d.friction ?? 0));
        continue;
      }
      for (const part of convexParts(d.v)) this.shapes.push(makeShape(false, part, null, CONTACT_OFFSET, d.friction ?? 0));
    }
    // mass properties at density 1, scaled to mass 1 (Rigidbody2D.mass with useAutoMass off)
    let area = 0, cx = 0, cy = 0, I = 0;
    for (const s of this.shapes) {
      const m = s.circle ? shapeMassCircle(s) : shapeMassPoly(s);
      area += m.mass;
      cx += m.mass * m.cx;
      cy += m.mass * m.cy;
      I += m.I;
    }
    this.boundR = 0;
    this.minWidth = Infinity;
    for (const s of this.shapes) {
      if (s.circle) {
        this.boundR = Math.max(this.boundR, Math.hypot(s.c.x, s.c.y) + s.r);
        this.minWidth = Math.min(this.minWidth, 2 * s.r);
      } else {
        for (const p of s.v) this.boundR = Math.max(this.boundR, Math.hypot(p.x, p.y) + CONTACT_OFFSET);
        this.minWidth = Math.min(this.minWidth, polyMinWidth(s));
      }
    }
    this.mass = 1;
    this.invMass = 1;
    if (area > 0) {
      cx /= area;
      cy /= area;
      const Ic = I - area * (cx * cx + cy * cy);
      this.I = Ic / area;
    } else {
      cx = cy = 0;
      this.I = 0;
    }
    this.invI = this.I > 0 ? 1 / this.I : 0;
    this.lcx = cx;
    this.lcy = cy;
    const newC = this.worldCenter(host);
    host.vx += -this.w * (newC.y - oldC.y);
    host.vy += this.w * (newC.x - oldC.x);
    this.warm.clear();
    this.wake();
  }

  /** Centre of mass in world space. */
  worldCenter(host: { x: number; y: number }): Vec2 {
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    return { x: host.x + c * this.lcx - s * this.lcy, y: host.y + s * this.lcx + c * this.lcy };
  }

  wake() {
    this.awake = true;
    this.sleepTime = 0;
  }

  /** World AABB of the shapes at the current pose (Collider2D.bounds union). */
  bounds(host: { x: number; y: number }): Box {
    this.updateWorld(host.x, host.y, this.angle);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of this.shapes) {
      if (s.x0 < x0) x0 = s.x0;
      if (s.y0 < y0) y0 = s.y0;
      if (s.x1 > x1) x1 = s.x1;
      if (s.y1 > y1) y1 = s.y1;
    }
    if (x0 === Infinity) return { x0: host.x, y0: host.y, x1: host.x, y1: host.y };
    return { x0, y0, x1, y1 };
  }

  /** World polygons of the shapes (circles as their centre and radius), for debug drawing and tests. */
  worldShapes(host: { x: number; y: number }): ({ poly: Vec2[] } | { c: Vec2; r: number })[] {
    this.updateWorld(host.x, host.y, this.angle);
    return this.shapes.map((s) => (s.circle ? { c: { ...s.wc }, r: s.r } : { poly: s.wv.slice(0, s.count).map((p) => ({ ...p })) }));
  }

  /** A body with no enabled collider: gravity, damping and its own spin, no contacts. */
  integrateFree(host: RigidHost, dt: number, gravity: number) {
    host.prevX = host.x;
    host.prevY = host.y;
    if (!host.kinematic) {
      host.vy += gravity * host.gravityScale * dt;
      this.w *= 1 / (1 + dt * this.angularDamping);
    }
    const c = this.worldCenter(host);
    c.x += host.vx * dt;
    c.y += host.vy * dt;
    this.angle += this.w * dt;
    this.setCenter(host, c.x, c.y);
  }

  private setCenter(host: RigidHost, cx: number, cy: number) {
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    host.x = cx - (c * this.lcx - s * this.lcy);
    host.y = cy - (s * this.lcx + c * this.lcy);
  }

  /** One fixed step. Returns OnCollisionEnter2D / Stay2D / Exit2D per (world collider, own shape) pair. */
  step(host: RigidHost, world: World, dt: number, gravity: number) {
    host.prevX = host.x;
    host.prevY = host.y;
    if (host.kinematic) {
      host.x += host.vx * dt;
      host.y += host.vy * dt;
      this.angle += this.w * dt;
      return NO_CONTACTS;
    }
    if (!this.awake) {
      // b2Body: setting a velocity, moving the body or losing a touching contact wakes it
      let wakeUp = host.vx !== 0 || host.vy !== 0 || this.w !== 0 || host.x !== this.sleepX || host.y !== this.sleepY || this.angle !== this.sleepA;
      if (!wakeUp) for (const c of this.touching.keys()) if (c.enabled === false) { wakeUp = true; break; }
      if (!wakeUp) return NO_CONTACTS;
      this.wake();
    }

    // broad phase: every solid the body could reach this step (rotation can sweep the whole bounding circle)
    const g = Math.abs(gravity * host.gravityScale);
    const speed = Math.hypot(host.vx, host.vy);
    const motion = (speed + g * dt) * dt + Math.abs(this.w) * dt * this.boundR;
    const reach = this.boundR + motion + 0.1;
    const rx0 = host.x - reach, rx1 = host.x + reach, ry0 = host.y - reach, ry1 = host.y + reach;
    const solids = this.solids;
    solids.length = 0;
    for (const c of world.query(rx0, ry0, rx1, ry1)) {
      const b = c.box;
      if (b.x1 < rx0 || b.x0 > rx1 || b.y1 < ry0 || b.y0 > ry1) continue;
      if (c.isTrigger || c.enabled === false || c.noContact || c.body === (host as unknown) || !(host.collideMask & (1 << c.layer))) continue;
      solids.push(c);
    }
    // free flight is one Box2D step; near solids, sub-steps keep every shape from crossing a thin edge
    const n = solids.length ? Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(motion / Math.max(0.02, 0.4 * this.minWidth)))) : 1;
    const h = dt / n;
    const now = this.touchNow;
    now.clear();
    let solved = true;
    for (let i = 0; i < n; i++) {
      this.updateWorld(host.x, host.y, this.angle);
      const ms = this.collide(solids);
      for (const m of ms) {
        if (!m.count) continue;
        let t = now.get(m.col);
        if (!t) now.set(m.col, (t = { mask: 0, normals: [] }));
        t.mask |= 1 << m.shape;
        t.normals[m.shape] = this.manifoldNormal(m, host);
      }
      solved = this.solve(host, ms, h, gravity);
    }

    // b2Island sleep
    if (this.w * this.w > ANGULAR_SLEEP_TOL * ANGULAR_SLEEP_TOL || host.vx * host.vx + host.vy * host.vy > LINEAR_SLEEP_TOL * LINEAR_SLEEP_TOL) this.sleepTime = 0;
    else this.sleepTime += dt;
    if (this.sleepTime >= TIME_TO_SLEEP && solved) {
      this.awake = false;
      host.vx = host.vy = 0;
      this.w = 0;
      this.sleepX = host.x;
      this.sleepY = host.y;
      this.sleepA = this.angle;
    }

    // contact events per (collider, shape)
    const prev = this.touching;
    if (now.size === 0 && prev.size === 0) return NO_CONTACTS;
    const enter: ContactEvent[] = [], stay: ContactEvent[] = [], exit: ContactEvent[] = [];
    for (const [c, t] of now) {
      const pm = prev.get(c)?.mask ?? 0;
      for (let k = 0; k < this.shapes.length; k++) {
        if (!(t.mask & (1 << k))) continue;
        ((pm & (1 << k)) ? stay : enter).push({ collider: c, normal: t.normals[k] });
      }
    }
    for (const [c, t] of prev) {
      const nm = now.get(c)?.mask ?? 0;
      for (let k = 0; k < 31; k++) if ((t.mask & (1 << k)) && !(nm & (1 << k))) exit.push({ collider: c, normal: t.normals[k] ?? { x: 0, y: 1 } });
    }
    this.touchNow = prev;
    this.touching = now;
    return { enter, stay, exit };
  }

  private solids: Collider[] = [];
  private touchNow = new Map<Collider, { mask: number; normals: Vec2[] }>();

  /** Place the shapes at pose (pivot, angle); collide() expresses its manifolds relative to this pose. */
  private updateWorld(px: number, py: number, a: number) {
    const c = Math.cos(a), s = Math.sin(a);
    this.poseCos = c;
    this.poseSin = s;
    this.posePx = px;
    this.posePy = py;
    for (const sh of this.shapes) {
      if (sh.circle) {
        sh.wc.x = px + c * sh.c.x - s * sh.c.y;
        sh.wc.y = py + s * sh.c.x + c * sh.c.y;
        sh.x0 = sh.wc.x - sh.r; sh.x1 = sh.wc.x + sh.r; sh.y0 = sh.wc.y - sh.r; sh.y1 = sh.wc.y + sh.r;
        continue;
      }
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < sh.count; i++) {
        const v = sh.v[i], n = sh.n[i], wv = sh.wv[i], wn = sh.wn[i];
        wv.x = px + c * v.x - s * v.y;
        wv.y = py + s * v.x + c * v.y;
        wn.x = c * n.x - s * n.y;
        wn.y = s * n.x + c * n.y;
        if (wv.x < x0) x0 = wv.x;
        if (wv.y < y0) y0 = wv.y;
        if (wv.x > x1) x1 = wv.x;
        if (wv.y > y1) y1 = wv.y;
      }
      sh.wc.x = px + c * sh.c.x - s * sh.c.y;
      sh.wc.y = py + s * sh.c.x + c * sh.c.y;
      sh.x0 = x0; sh.y0 = y0; sh.x1 = x1; sh.y1 = y1;
    }
  }

  /** Narrow phase (b2Contact::Update): one manifold per (solid, shape) pair whose bounds come within the skins. */
  private collide(solids: Collider[]): Manifold[] {
    const out: Manifold[] = [];
    for (let k = 0; k < this.shapes.length; k++) {
      const sh = this.shapes[k];
      const R = sh.r + CONTACT_OFFSET;
      for (const col of solids) {
        const b = col.box;
        if (sh.x0 > b.x1 + R || sh.x1 < b.x0 - R || sh.y0 > b.y1 + R || sh.y1 < b.y0 - R) continue;
        if (!loadStatic(b, sh.wc.x, sh.wc.y)) continue;
        const m: Manifold = {
          col, shape: k, faceB: false, lnx: 0, lny: 0, lpx: 0, lpy: 0, rB: sh.r, count: 0, vcount: 0, p: [newPoint(), newPoint()],
          friction: Math.sqrt(sh.friction * (col.friction ?? 0)), nx: 0, ny: 0, k11: 0, k12: 0, k22: 0, m11: 0, m12: 0, m22: 0,
        };
        if (sh.circle ? this.collideCircle(sh, m) : this.collidePolygons(sh, m)) out.push(m);
      }
    }
    return out;
  }

  /** b2CollidePolygonAndCircle (A = the static polygon/segment, B = the circle). */
  private collideCircle(sh: Shape, m: Manifold): boolean {
    const cx = sh.wc.x, cy = sh.wc.y, radius = CONTACT_OFFSET + sh.r;
    let normalIndex = 0, separation = -Infinity;
    for (let i = 0; i < sCount; i++) {
      if (sFace >= 0 && i !== sFace) continue;
      const s = SN[i].x * (cx - SV[i].x) + SN[i].y * (cy - SV[i].y);
      if (s > radius) return false;
      if (s > separation) { separation = s; normalIndex = i; }
    }
    const v1 = SV[normalIndex], v2 = SV[(normalIndex + 1) % sCount];
    m.count = 1;
    const p = m.p[0];
    p.lx = sh.c.x; p.ly = sh.c.y; p.id = 0;
    if (separation < 1.1920929e-7) {
      m.lnx = SN[normalIndex].x; m.lny = SN[normalIndex].y;
      m.lpx = 0.5 * (v1.x + v2.x); m.lpy = 0.5 * (v1.y + v2.y);
      return true;
    }
    const u1 = (cx - v1.x) * (v2.x - v1.x) + (cy - v1.y) * (v2.y - v1.y);
    const u2 = (cx - v2.x) * (v1.x - v2.x) + (cy - v2.y) * (v1.y - v2.y);
    if (u1 <= 0 || u2 <= 0) {
      const v = u1 <= 0 ? v1 : v2;
      const dx = cx - v.x, dy = cy - v.y, d2 = dx * dx + dy * dy;
      if (d2 > radius * radius) return false;
      const l = Math.sqrt(d2) || 1;
      m.lnx = dx / l; m.lny = dy / l;
      m.lpx = v.x; m.lpy = v.y;
      return true;
    }
    const fx = 0.5 * (v1.x + v2.x), fy = 0.5 * (v1.y + v2.y);
    const s = (cx - fx) * SN[normalIndex].x + (cy - fy) * SN[normalIndex].y;
    if (s > radius) return false;
    m.lnx = SN[normalIndex].x; m.lny = SN[normalIndex].y;
    m.lpx = fx; m.lpy = fy;
    return true;
  }

  /** b2CollidePolygons (A = the static polygon/segment, B = the body's polygon), in world space. */
  private collidePolygons(sh: Shape, m: Manifold): boolean {
    const totalRadius = 2 * CONTACT_OFFSET;
    const bv = sh.wv, bn = sh.wn, bc = sh.count;
    // b2FindMaxSeparation(A, B)
    let edgeA = 0, sepA = -Infinity;
    for (let i = 0; i < sCount; i++) {
      if (sFace >= 0 && i !== sFace) continue;
      const nx = SN[i].x, ny = SN[i].y, vx = SV[i].x, vy = SV[i].y;
      let si = Infinity;
      for (let j = 0; j < bc; j++) {
        const d = nx * (bv[j].x - vx) + ny * (bv[j].y - vy);
        if (d < si) si = d;
      }
      if (si > sepA) { sepA = si; edgeA = i; }
    }
    if (sepA > totalRadius) return false;
    // b2FindMaxSeparation(B, A)
    let edgeB = 0, sepB = -Infinity;
    for (let i = 0; i < bc; i++) {
      const nx = bn[i].x, ny = bn[i].y, vx = bv[i].x, vy = bv[i].y;
      let si = Infinity;
      for (let j = 0; j < sCount; j++) {
        const d = nx * (SV[j].x - vx) + ny * (SV[j].y - vy);
        if (d < si) si = d;
      }
      if (si > sepB) { sepB = si; edgeB = i; }
    }
    if (sepB > totalRadius) return false;

    const flip = sepB > sepA + 0.1 * LINEAR_SLOP;
    const rv = flip ? bv : SV, rn = flip ? bn : SN, rc = flip ? bc : sCount;
    const iv = flip ? SV : bv, inn = flip ? SN : bn, ic = flip ? sCount : bc;
    const edge1 = flip ? edgeB : edgeA;
    // b2FindIncidentEdge
    const refN = rn[edge1];
    let index = 0, minDot = Infinity;
    for (let i = 0; i < ic; i++) {
      const d = refN.x * inn[i].x + refN.y * inn[i].y;
      if (d < minDot) { minDot = d; index = i; }
    }
    const i1 = index, i2 = (index + 1) % ic;
    Object.assign(INC[0], { x: iv[i1].x, y: iv[i1].y, ia: edge1, ib: i1, ta: 1, tb: 0 });
    Object.assign(INC[1], { x: iv[i2].x, y: iv[i2].y, ia: edge1, ib: i2, ta: 1, tb: 0 });

    const iv1 = edge1, iv2 = (edge1 + 1) % rc;
    const v11 = rv[iv1], v12 = rv[iv2];
    let tx = v12.x - v11.x, ty = v12.y - v11.y;
    const tl = Math.hypot(tx, ty);
    tx /= tl; ty /= tl;
    const nx = ty, ny = -tx;
    const frontOffset = nx * v11.x + ny * v11.y;
    const side1 = -(tx * v11.x + ty * v11.y) + totalRadius;
    const side2 = tx * v12.x + ty * v12.y + totalRadius;
    if (clipSegment(CL1, INC, -tx, -ty, side1, iv1) < 2) return false;
    if (clipSegment(CL2, CL1, tx, ty, side2, iv2) < 2) return false;

    // manifold in Box2D's local form: face A → normal/point in A's frame (world) and points in B's frame;
    // face B → normal/point in B's frame and points in A's frame (world)
    m.faceB = flip;
    const pc = this.poseCos, ps = this.poseSin, px = this.posePx, py = this.posePy;
    const toBx = (x: number, y: number) => pc * (x - px) + ps * (y - py);
    const toBy = (x: number, y: number) => -ps * (x - px) + pc * (y - py);
    const planeX = 0.5 * (v11.x + v12.x), planeY = 0.5 * (v11.y + v12.y);
    if (flip) {
      m.lnx = pc * nx + ps * ny; m.lny = -ps * nx + pc * ny;
      m.lpx = toBx(planeX, planeY); m.lpy = toBy(planeX, planeY);
    } else {
      m.lnx = nx; m.lny = ny;
      m.lpx = planeX; m.lpy = planeY;
    }
    let count = 0;
    for (let k = 0; k < 2; k++) {
      const c = CL2[k];
      const sep = nx * c.x + ny * c.y - frontOffset;
      if (sep > totalRadius) continue;
      const p = m.p[count++];
      if (flip) {
        p.lx = c.x; p.ly = c.y;
        p.id = featureKey(c.ib, c.ia, c.tb, c.ta);
      } else {
        p.lx = toBx(c.x, c.y); p.ly = toBy(c.x, c.y);
        p.id = featureKey(c.ia, c.ib, c.ta, c.tb);
      }
    }
    m.count = count;
    return count > 0;
  }

  /** The pose collide() works in (set by updateWorld). */
  private poseCos = 1;
  private poseSin = 0;
  private posePx = 0;
  private posePy = 0;

  /** World normal of a manifold (static → body), for the contact events. */
  private manifoldNormal(m: Manifold, host: RigidHost): Vec2 {
    if (!m.faceB) return { x: m.lnx, y: m.lny };
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    void host;
    return { x: -(c * m.lnx - s * m.lny), y: -(s * m.lnx + c * m.lny) };
  }

  /** b2Island::Solve for this body and its contacts over one (sub)step h. Returns whether positions are solved. */
  private solve(host: RigidHost, ms: Manifold[], h: number, gravity: number): boolean {
    const invM = this.invMass, invI = this.invI;
    // integrate velocities
    host.vy += h * gravity * host.gravityScale;
    this.w *= 1 / (1 + h * this.angularDamping);
    let vx = host.vx, vy = host.vy, w = this.w;
    let a = this.angle;
    const ca = Math.cos(a), sa = Math.sin(a);
    let cx = host.x + ca * this.lcx - sa * this.lcy, cy = host.y + sa * this.lcx + ca * this.lcy;

    // contact constraints (b2ContactSolver::InitializeVelocityConstraints, WarmStart)
    const dtRatio = this.prevH > 0 ? h / this.prevH : 1;
    this.prevH = h;
    const active: Manifold[] = [];
    for (const m of ms) {
      if (!m.count) continue;
      active.push(m);
      // b2WorldManifold::Initialize at the current pose
      let nx: number, ny: number;
      const pts = m.p;
      const rA = CONTACT_OFFSET, rB = m.rB;
      const old = this.warm.get(m.col);
      for (let j = 0; j < m.count; j++) {
        const p = pts[j];
        let qx: number, qy: number;
        if (!m.faceB) {
          nx = m.lnx; ny = m.lny;
          const clx = host.x + ca * p.lx - sa * p.ly, cly = host.y + sa * p.lx + ca * p.ly;
          const d = rA - ((clx - m.lpx) * nx + (cly - m.lpy) * ny);
          const ax = clx + d * nx, ay = cly + d * ny, bx = clx - rB * nx, by = cly - rB * ny;
          qx = 0.5 * (ax + bx); qy = 0.5 * (ay + by);
        } else {
          nx = ca * m.lnx - sa * m.lny; ny = sa * m.lnx + ca * m.lny;
          const plx = host.x + ca * m.lpx - sa * m.lpy, ply = host.y + sa * m.lpx + ca * m.lpy;
          const d = rB - ((p.lx - plx) * nx + (p.ly - ply) * ny);
          const bx = p.lx + d * nx, by = p.ly + d * ny, ax = p.lx - rA * nx, ay = p.ly - rA * ny;
          qx = 0.5 * (ax + bx); qy = 0.5 * (ay + by);
          nx = -nx; ny = -ny;
        }
        m.nx = nx; m.ny = ny;
        p.rx = qx - cx; p.ry = qy - cy;
        const rn = p.rx * ny - p.ry * nx;
        const kn = invM + invI * rn * rn;
        p.nm = kn > 0 ? 1 / kn : 0;
        const tx = ny, ty = -nx;
        const rt = p.rx * ty - p.ry * tx;
        const kt = invM + invI * rt * rt;
        p.tm = kt > 0 ? 1 / kt : 0;
        p.ni = p.ti = 0;
        if (old) for (const o of old) if (o.shape === m.shape && o.id === p.id) { p.ni = o.ni * dtRatio; p.ti = o.ti * dtRatio; break; }
      }
      m.vcount = m.count;
      if (m.count === 2) {
        const n1 = pts[0].rx * m.ny - pts[0].ry * m.nx, n2 = pts[1].rx * m.ny - pts[1].ry * m.nx;
        const k11 = invM + invI * n1 * n1, k22 = invM + invI * n2 * n2, k12 = invM + invI * n1 * n2;
        if (k11 * k11 < MAX_CONDITION * (k11 * k22 - k12 * k12)) {
          m.k11 = k11; m.k12 = k12; m.k22 = k22;
          const det = k11 * k22 - k12 * k12, id = det !== 0 ? 1 / det : 0;
          m.m11 = id * k22; m.m12 = -id * k12; m.m22 = id * k11;
        } else m.vcount = 1;
      }
      // warm start
      const tx = m.ny, ty = -m.nx;
      for (let j = 0; j < m.count; j++) {
        const p = pts[j];
        const Px = p.ni * m.nx + p.ti * tx, Py = p.ni * m.ny + p.ti * ty;
        vx += invM * Px; vy += invM * Py;
        w += invI * (p.rx * Py - p.ry * Px);
      }
    }

    // b2ContactSolver::SolveVelocityConstraints
    for (let it = 0; it < VELOCITY_ITERATIONS && active.length; it++) {
      for (const m of active) {
        const nx = m.nx, ny = m.ny, tx = ny, ty = -nx, pts = m.p;
        for (let j = 0; j < m.vcount; j++) {
          const p = pts[j];
          const dvx = vx - w * p.ry, dvy = vy + w * p.rx;
          const vt = dvx * tx + dvy * ty;
          let lambda = p.tm * -vt;
          const maxF = m.friction * p.ni;
          const ni = Math.max(-maxF, Math.min(p.ti + lambda, maxF));
          lambda = ni - p.ti;
          p.ti = ni;
          const Px = lambda * tx, Py = lambda * ty;
          vx += invM * Px; vy += invM * Py;
          w += invI * (p.rx * Py - p.ry * Px);
        }
        if (m.vcount === 1) {
          const p = pts[0];
          const dvx = vx - w * p.ry, dvy = vy + w * p.rx;
          const vn = dvx * nx + dvy * ny;
          let lambda = -p.nm * vn;
          const ni = Math.max(p.ni + lambda, 0);
          lambda = ni - p.ni;
          p.ni = ni;
          const Px = lambda * nx, Py = lambda * ny;
          vx += invM * Px; vy += invM * Py;
          w += invI * (p.rx * Py - p.ry * Px);
          continue;
        }
        // 2-point block solver (b2_blockSolve)
        const p1 = pts[0], p2 = pts[1];
        const ax = p1.ni, ay = p2.ni;
        const vn1 = (vx - w * p1.ry) * nx + (vy + w * p1.rx) * ny;
        const vn2 = (vx - w * p2.ry) * nx + (vy + w * p2.rx) * ny;
        const bx = vn1 - (m.k11 * ax + m.k12 * ay);
        const by = vn2 - (m.k12 * ax + m.k22 * ay);
        let xx = -(m.m11 * bx + m.m12 * by), xy = -(m.m12 * bx + m.m22 * by);
        let ok = xx >= 0 && xy >= 0;
        if (!ok) {
          xx = -p1.nm * bx; xy = 0;
          ok = xx >= 0 && m.k12 * xx + by >= 0;
        }
        if (!ok) {
          xx = 0; xy = -p2.nm * by;
          ok = xy >= 0 && m.k12 * xy + bx >= 0;
        }
        if (!ok) {
          xx = 0; xy = 0;
          ok = bx >= 0 && by >= 0;
        }
        if (ok) {
          const d1 = xx - ax, d2 = xy - ay;
          const P1x = d1 * nx, P1y = d1 * ny, P2x = d2 * nx, P2y = d2 * ny;
          vx += invM * (P1x + P2x); vy += invM * (P1y + P2y);
          w += invI * (p1.rx * P1y - p1.ry * P1x + p2.rx * P2y - p2.ry * P2x);
          p1.ni = xx; p2.ni = xy;
        }
      }
    }
    // store impulses (b2ContactSolver::StoreImpulses)
    this.warm.clear();
    for (const m of active) {
      let list = this.warm.get(m.col);
      if (!list) this.warm.set(m.col, (list = []));
      for (let j = 0; j < m.count; j++) list.push({ shape: m.shape, id: m.p[j].id, ni: m.p[j].ni, ti: m.p[j].ti });
    }

    // integrate positions (centre of mass), with Box2D's per-step translation/rotation limits
    const tx = h * vx, ty = h * vy;
    if (tx * tx + ty * ty > MAX_TRANSLATION * MAX_TRANSLATION) {
      const r = MAX_TRANSLATION / Math.hypot(tx, ty);
      vx *= r; vy *= r;
    }
    const rot = h * w;
    if (rot * rot > MAX_ROTATION * MAX_ROTATION) w *= MAX_ROTATION / Math.abs(rot);
    cx += h * vx; cy += h * vy; a += h * w;

    // b2ContactSolver::SolvePositionConstraints
    let solved = true;
    for (let it = 0; it < POSITION_ITERATIONS && active.length; it++) {
      let minSep = 0;
      for (const m of active) {
        for (let j = 0; j < m.count; j++) {
          const c = Math.cos(a), s = Math.sin(a);
          const bpx = cx - (c * this.lcx - s * this.lcy), bpy = cy - (s * this.lcx + c * this.lcy);
          const p = m.p[j];
          let nx: number, ny: number, qx: number, qy: number, sep: number;
          if (!m.faceB) {
            nx = m.lnx; ny = m.lny;
            qx = bpx + c * p.lx - s * p.ly; qy = bpy + s * p.lx + c * p.ly;
            sep = (qx - m.lpx) * nx + (qy - m.lpy) * ny - CONTACT_OFFSET - m.rB;
          } else {
            nx = c * m.lnx - s * m.lny; ny = s * m.lnx + c * m.lny;
            const plx = bpx + c * m.lpx - s * m.lpy, ply = bpy + s * m.lpx + c * m.lpy;
            qx = p.lx; qy = p.ly;
            sep = (qx - plx) * nx + (qy - ply) * ny - CONTACT_OFFSET - m.rB;
            nx = -nx; ny = -ny;
          }
          const rx = qx - cx, ry = qy - cy;
          if (sep < minSep) minSep = sep;
          const C = Math.max(-MAX_LINEAR_CORRECTION, Math.min(BAUMGARTE * (sep + LINEAR_SLOP), 0));
          const rn = rx * ny - ry * nx;
          const K = invM + invI * rn * rn;
          const impulse = K > 0 ? -C / K : 0;
          const Px = impulse * nx, Py = impulse * ny;
          cx += invM * Px; cy += invM * Py;
          a += invI * (rx * Py - ry * Px);
        }
      }
      solved = minSep >= -3 * LINEAR_SLOP;
      if (solved) break;
    }

    host.vx = vx; host.vy = vy;
    this.w = w;
    this.angle = a;
    this.setCenter(host, cx, cy);
    return solved;
  }
}

function makeShape(circle: boolean, verts: Vec2[], c: Vec2 | null, r: number, friction: number): Shape {
  const count = verts.length;
  const v = verts.map((p) => ({ x: p.x, y: p.y }));
  const n: Vec2[] = [];
  for (let i = 0; i < count; i++) {
    const a = v[i], b = v[(i + 1) % count];
    const ex = b.x - a.x, ey = b.y - a.y, l = Math.hypot(ex, ey) || 1;
    n.push({ x: ey / l, y: -ex / l });
  }
  let centroid = c ? { ...c } : { x: 0, y: 0 };
  if (!circle) {
    const m = shapeMassPoly({ v, count } as Shape);
    centroid = { x: m.cx, y: m.cy };
  }
  return {
    circle, v, n, c: centroid, r, friction, count,
    wv: v.map(() => ({ x: 0, y: 0 })), wn: v.map(() => ({ x: 0, y: 0 })), wc: { x: 0, y: 0 }, x0: 0, y0: 0, x1: 0, y1: 0,
  };
}

/** b2PolygonShape::ComputeMass at density 1: area, centroid, inertia about the body origin. */
function shapeMassPoly(s: Pick<Shape, "v" | "count">) {
  const v = s.v, count = s.count;
  let area = 0, cx = 0, cy = 0, I = 0;
  const sx = v[0].x, sy = v[0].y;
  for (let i = 0; i < count; i++) {
    const e1x = v[i].x - sx, e1y = v[i].y - sy;
    const j = i + 1 < count ? i + 1 : 0;
    const e2x = v[j].x - sx, e2y = v[j].y - sy;
    const D = e1x * e2y - e1y * e2x;
    const tri = 0.5 * D;
    area += tri;
    cx += (tri * (e1x + e2x)) / 3;
    cy += (tri * (e1y + e2y)) / 3;
    const intx2 = e1x * e1x + e2x * e1x + e2x * e2x;
    const inty2 = e1y * e1y + e2y * e1y + e2y * e2y;
    I += (0.25 / 3) * D * (intx2 + inty2);
  }
  if (area <= 0) return { mass: 0, cx: sx, cy: sy, I: 0 };
  cx /= area;
  cy /= area;
  const mcx = cx + sx, mcy = cy + sy;
  // I about the origin: shift from the reference vertex s
  const Io = I + area * (mcx * mcx + mcy * mcy - (cx * cx + cy * cy));
  return { mass: area, cx: mcx, cy: mcy, I: Io };
}

/** b2CircleShape::ComputeMass at density 1. */
function shapeMassCircle(s: Shape) {
  const mass = Math.PI * s.r * s.r;
  return { mass, cx: s.c.x, cy: s.c.y, I: mass * (0.5 * s.r * s.r + s.c.x * s.c.x + s.c.y * s.c.y) };
}

/** Smallest width of a convex polygon (over its face normals). */
function polyMinWidth(s: Shape) {
  let best = Infinity;
  for (let i = 0; i < s.count; i++) {
    const n = s.n[i];
    let lo = Infinity, hi = -Infinity;
    for (const p of s.v) {
      const d = p.x * n.x + p.y * n.y;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    best = Math.min(best, hi - lo);
  }
  return best + 2 * CONTACT_OFFSET;
}

const cross3 = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/**
 * A PolygonCollider2D path as convex pieces (Unity decomposes concave paths; Box2D polygons are convex, ≤ 8
 * vertices): counter-clockwise, ear-clipped into triangles, then merged back while the union stays convex
 * (Hertel–Mehlhorn).
 */
export function convexParts(path: Vec2[]): Vec2[][] {
  let pts = path.filter((p, i) => {
    const q = path[(i + 1) % path.length];
    return Math.hypot(p.x - q.x, p.y - q.y) > 0.5 * LINEAR_SLOP;
  });
  if (pts.length < 3) return [];
  let area = 0;
  for (let i = 0; i < pts.length; i++) area += cross3({ x: 0, y: 0 }, pts[i], pts[(i + 1) % pts.length]);
  if (area < 0) pts = [...pts].reverse();
  if (isConvex(pts) && pts.length <= 8) return [pts];
  // ear clipping
  const idx = pts.map((_, i) => i);
  const tris: number[][] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 1000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      if (cross3(pts[a], pts[b], pts[c]) <= 0) continue;
      let inside = false;
      for (const k of idx) {
        if (k === a || k === b || k === c) continue;
        if (cross3(pts[a], pts[b], pts[k]) >= 0 && cross3(pts[b], pts[c], pts[k]) >= 0 && cross3(pts[c], pts[a], pts[k]) >= 0) { inside = true; break; }
      }
      if (inside) continue;
      tris.push([a, b, c]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) tris.push([...idx]);
  // merge neighbours across shared edges while convex
  let polys = tris.map((t) => [...t]);
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < polys.length; i++) {
      for (let j = i + 1; j < polys.length; j++) {
        const m = mergeAcrossEdge(polys[i], polys[j]);
        if (m && m.length <= 8 && isConvex(m.map((k) => pts[k]))) {
          polys[i] = m;
          polys.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  polys = polys.filter((p) => p.length >= 3);
  return polys.map((p) => p.map((k) => pts[k]));
}

function mergeAcrossEdge(a: number[], b: number[]): number[] | null {
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i], a1 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      if (b[j] !== a1 || b[(j + 1) % b.length] !== a0) continue;
      // a: ... a0 a1 ...; b: ... a1 a0 ... → a up to a0, then b after a0 round to a1, then a after a1
      const out: number[] = [];
      for (let k = 0; k < a.length; k++) {
        const v = a[(i + 1 + k) % a.length]; // starts at a1
        out.push(v);
        if (v === a0) break;
      }
      for (let k = 2; k < b.length; k++) out.push(b[(j + k) % b.length]);
      return out;
    }
  }
  return null;
}

function isConvex(p: Vec2[]) {
  for (let i = 0; i < p.length; i++) if (cross3(p[i], p[(i + 1) % p.length], p[(i + 2) % p.length]) < -1e-9) return false;
  return true;
}
