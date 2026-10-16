// Minimal stand-in for Unity's Physics2D (Box2D) tuned for axis-aligned arenas.
//
// What we reproduce:
//  - Rigidbody2D integration: v += g * gravityScale * dt, then x += v * dt (semi-implicit Euler)
//  - continuous collision against static boxes, removing velocity into the contact normal
//  - a small resting gap ("skin") like Box2D's polygon radius, so ray-based checks behave
//  - OnCollisionEnter2D / Stay2D / Exit2D with contact normals (pointing from the other collider to us)
//  - Physics2D.Raycast / BoxCast with queriesStartInColliders = false
//  - trigger overlap tests (polygon vs box) for hitboxes

export const Layer = {
  TERRAIN: 8,
  PLAYER: 9,
  ENEMIES: 11,
  HERO_ATTACK: 17,
  HERO_BOX: 20,
} as const;

export const GRAVITY = -60; // Physics2DSettings.m_Gravity.y
export const FIXED_DT = Math.fround(2822399 / 141120000); // TimeManager fixed timestep (≈0.02)
export const MAX_DT = 0.3333333432674408; // TimeManager "Maximum Allowed Timestep"

const SKIN = 0.01; // Box2D b2_polygonRadius (2 * linearSlop)
const TOUCH_EPS = 0.005;

export interface Vec2 { x: number; y: number }
export interface Box { x0: number; y0: number; x1: number; y1: number }

export interface Collider {
  box: Box;
  layer: number;
  name: string;
  isTrigger?: boolean;
  /** Arbitrary tags, e.g. "NonSlider", "SteepSlope", "BigBouncer", "NonBouncer". */
  tags?: Set<string>;
  /** DamageHero component / "damages_hero" FSM on this object. */
  damage?: { amount: number; hazardType: number; shadowDashHazard?: boolean; viaFsm?: boolean };
  /** Disabled colliders are ignored by queries and contacts. */
  enabled?: boolean;
  /** Back-reference to whatever owns this collider (enemy, gate…). */
  owner?: unknown;
  /** Rigidbody this collider is attached to (ignored by that body's own sweep). */
  body?: Body;
  /** Not seen by raycasts/boxcasts (a solver-only proxy shape). */
  noQuery?: boolean;
  /** Not solid for Body.step (query-only shape). */
  noContact?: boolean;
  /** PhysicsMaterial2D friction (Physics2D's default material, FrictionlessSurface, is 0). */
  friction?: number;
}

export interface RayHit { point: Vec2; distance: number; collider: Collider; normal: Vec2 }

export interface ContactEvent { collider: Collider; normal: Vec2 }

export function boxCenter(b: Box): Vec2 {
  return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
}

export function layerMask(...layers: number[]) {
  return layers.reduce((m, l) => m | (1 << l), 0);
}

export class World {
  colliders: Collider[] = [];

  add(c: Collider) {
    this.colliders.push(c);
    return c;
  }

  /** Physics2D.Raycast. `dir` need not be normalised (Unity normalises it). */
  raycast(origin: Vec2, dir: Vec2, distance: number, mask: number): RayHit | null {
    const len = Math.hypot(dir.x, dir.y);
    if (len === 0) return null;
    const d = { x: dir.x / len, y: dir.y / len };
    let best: RayHit | null = null;
    for (const c of this.colliders) {
      if (!(mask & (1 << c.layer)) || c.enabled === false || c.noQuery) continue;
      const hit = rayBox(origin, d, distance, c.box);
      if (hit && (!best || hit.t < best.distance)) {
        best = { point: { x: origin.x + d.x * hit.t, y: origin.y + d.y * hit.t }, distance: hit.t, collider: c, normal: hit.n };
      }
    }
    return best;
  }

  /** Physics2D.BoxCast (axis-aligned, angle 0). */
  boxcast(origin: Vec2, size: Vec2, dir: Vec2, distance: number, mask: number): RayHit | null {
    const len = Math.hypot(dir.x, dir.y);
    const d = { x: dir.x / len, y: dir.y / len };
    const hx = size.x / 2, hy = size.y / 2;
    let best: RayHit | null = null;
    for (const c of this.colliders) {
      if (!(mask & (1 << c.layer)) || c.enabled === false || c.noQuery) continue;
      const e = { x0: c.box.x0 - hx, y0: c.box.y0 - hy, x1: c.box.x1 + hx, y1: c.box.y1 + hy };
      const hit = rayBox(origin, d, distance, e);
      if (hit && (!best || hit.t < best.distance)) {
        const cx = origin.x + d.x * hit.t, cy = origin.y + d.y * hit.t;
        best = { point: { x: cx - hit.n.x * hx, y: cy - hit.n.y * hy }, distance: hit.t, collider: c, normal: hit.n };
      }
    }
    return best;
  }
}

/** Ray vs AABB; rays starting inside the box ignore it (queriesStartInColliders = false). */
function rayBox(o: Vec2, d: Vec2, maxT: number, b: Box): { t: number; n: Vec2 } | null {
  if (o.x > b.x0 && o.x < b.x1 && o.y > b.y0 && o.y < b.y1) return null;
  let tmin = -Infinity, tmax = Infinity;
  let n: Vec2 = { x: 0, y: 0 };
  if (Math.abs(d.x) < 1e-12) {
    if (o.x < b.x0 || o.x > b.x1) return null;
  } else {
    const t1 = (b.x0 - o.x) / d.x, t2 = (b.x1 - o.x) / d.x;
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > tmin) { tmin = lo; n = { x: d.x > 0 ? -1 : 1, y: 0 }; }
    tmax = Math.min(tmax, hi);
  }
  if (Math.abs(d.y) < 1e-12) {
    if (o.y < b.y0 || o.y > b.y1) return null;
  } else {
    const t1 = (b.y0 - o.y) / d.y, t2 = (b.y1 - o.y) / d.y;
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > tmin) { tmin = lo; n = { x: 0, y: d.y > 0 ? -1 : 1 }; }
    tmax = Math.min(tmax, hi);
  }
  if (tmax < tmin || tmin < 0 || tmin > maxT) return null;
  return { t: tmin, n };
}

/** Dynamic Rigidbody2D with one BoxCollider2D (the Knight). */
export class Body {
  /** Transform position (pivot). */
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  gravityScale = 1;
  scaleX = 1;
  /** PhysicsMaterial2D friction of this body's collider (0 = FrictionlessSurface, e.g. the Knight). */
  friction = 0;
  /** Previous physics position, for Rigidbody2D interpolation when rendering. */
  prevX = 0;
  prevY = 0;
  private contacts = new Map<Collider, Vec2>();

  constructor(public offset: Vec2, public size: Vec2, public edgeRadius = 0, public collideMask = layerMask(Layer.TERRAIN)) {}

  /** Collider2D.bounds */
  get bounds(): Box {
    const cx = this.x + this.offset.x * this.scaleX, cy = this.y + this.offset.y;
    const hx = this.size.x / 2 + this.edgeRadius, hy = this.size.y / 2 + this.edgeRadius;
    return { x0: cx - hx, y0: cy - hy, x1: cx + hx, y1: cy + hy };
  }

  /** One physics step. Returns collision callbacks in Unity order (enter, stay, exit). */
  step(world: World, dt: number) {
    this.prevX = this.x;
    this.prevY = this.y;
    this.vy += GRAVITY * this.gravityScale * dt;

    const solids = world.colliders.filter((c) => !c.isTrigger && c.enabled !== false && !c.noContact && c.body !== this && this.collideMask & (1 << c.layer));
    const b0 = this.bounds;
    const hx = (b0.x1 - b0.x0) / 2, hy = (b0.y1 - b0.y0) / 2;
    let cx = (b0.x0 + b0.x1) / 2, cy = (b0.y0 + b0.y1) / 2;

    [cx, cy] = this.depenetrate(solids, hx, hy, cx, cy);

    let remaining = 1;
    for (let iter = 0; iter < 4 && remaining > 0; iter++) {
      const dx = this.vx * dt * remaining, dy = this.vy * dt * remaining;
      if (dx === 0 && dy === 0) break;
      let bestT = Infinity, bestN: Vec2 | null = null, bestE: Box | null = null, bestC: Collider | null = null;
      for (const s of solids) {
        const e = { x0: s.box.x0 - hx - SKIN, y0: s.box.y0 - hy - SKIN, x1: s.box.x1 + hx + SKIN, y1: s.box.y1 + hy + SKIN };
        const hit = sweep(cx, cy, dx, dy, e);
        if (hit && hit.t < bestT) { bestT = hit.t; bestN = hit.n; bestE = e; bestC = s; }
      }
      if (!bestN || !bestE) {
        cx += dx; cy += dy;
        break;
      }
      cx += dx * bestT; cy += dy * bestT;
      // snap exactly onto the skin boundary so later strict tests are stable
      if (bestN.x < 0) cx = bestE.x0; else if (bestN.x > 0) cx = bestE.x1;
      if (bestN.y < 0) cy = bestE.y0; else if (bestN.y > 0) cy = bestE.y1;
      // Box2D contact: the normal impulse removes the approaching velocity; friction (mixed as sqrt(a * b)) can
      // remove at most mu times that from the tangential velocity
      const mu = Math.sqrt(this.friction * (bestC?.friction ?? 0));
      if (bestN.x !== 0 && this.vx * bestN.x < 0) {
        if (mu > 0) this.vy -= Math.sign(this.vy) * Math.min(Math.abs(this.vy), mu * Math.abs(this.vx));
        this.vx = 0;
      }
      if (bestN.y !== 0 && this.vy * bestN.y < 0) {
        if (mu > 0) this.vx -= Math.sign(this.vx) * Math.min(Math.abs(this.vx), mu * Math.abs(this.vy));
        this.vy = 0;
      }
      remaining *= 1 - bestT;
    }
    this.x = cx - this.offset.x * this.scaleX;
    this.y = cy - this.offset.y;

    return this.updateContacts(solids);
  }

  private depenetrate(solids: Collider[], hx: number, hy: number, cx: number, cy: number): [number, number] {
    for (const s of solids) {
      const px = Math.min(cx + hx - s.box.x0, s.box.x1 - (cx - hx));
      const py = Math.min(cy + hy - s.box.y0, s.box.y1 - (cy - hy));
      if (px <= 1e-6 || py <= 1e-6) continue;
      if (px < py) {
        const dir = cx < (s.box.x0 + s.box.x1) / 2 ? -1 : 1;
        cx += dir * (px + SKIN);
      } else {
        const dir = cy < (s.box.y0 + s.box.y1) / 2 ? -1 : 1;
        cy += dir * (py + SKIN);
      }
    }
    return [cx, cy];
  }

  private updateContacts(solids: Collider[]) {
    const b = this.bounds;
    const now = new Map<Collider, Vec2>();
    for (const s of solids) {
      const gapX = Math.max(s.box.x0 - b.x1, b.x0 - s.box.x1);
      const gapY = Math.max(s.box.y0 - b.y1, b.y0 - s.box.y1);
      if (gapY <= SKIN + TOUCH_EPS && gapX < -1e-4) {
        now.set(s, { x: 0, y: b.y0 >= s.box.y1 - TOUCH_EPS - SKIN ? 1 : -1 });
      } else if (gapX <= SKIN + TOUCH_EPS && gapY < -1e-4) {
        now.set(s, { x: b.x0 >= s.box.x1 - TOUCH_EPS - SKIN ? 1 : -1, y: 0 });
      }
    }
    const enter: ContactEvent[] = [], stay: ContactEvent[] = [], exit: ContactEvent[] = [];
    for (const [c, n] of now) (this.contacts.has(c) ? stay : enter).push({ collider: c, normal: n });
    for (const [c, n] of this.contacts) if (!now.has(c)) exit.push({ collider: c, normal: n });
    this.contacts = now;
    return { enter, stay, exit };
  }
}

/** Swept point vs expanded box. Strict containment on the non-moving axis avoids snagging on seams. */
function sweep(cx: number, cy: number, dx: number, dy: number, e: Box): { t: number; n: Vec2 } | null {
  const EPS = 1e-7;
  let tmin = -Infinity, tmax = Infinity, n: Vec2 = { x: 0, y: 0 };
  if (dx === 0) {
    if (!(cx > e.x0 + EPS && cx < e.x1 - EPS)) return null;
  } else {
    const t1 = (e.x0 - cx) / dx, t2 = (e.x1 - cx) / dx;
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > tmin) { tmin = lo; n = { x: dx > 0 ? -1 : 1, y: 0 }; }
    tmax = Math.min(tmax, hi);
  }
  if (dy === 0) {
    if (!(cy > e.y0 + EPS && cy < e.y1 - EPS)) return null;
  } else {
    const t1 = (e.y0 - cy) / dy, t2 = (e.y1 - cy) / dy;
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > tmin) { tmin = lo; n = { x: 0, y: dy > 0 ? -1 : 1 }; }
    tmax = Math.min(tmax, hi);
  }
  if (tmax <= tmin + EPS || tmin < -EPS || tmin > 1) return null;
  return { t: Math.max(0, tmin), n };
}

/** Any (possibly concave) simple polygon vs axis-aligned box, e.g. a PolygonCollider2D trigger like Battle Range. */
export function polygonOverlapsBox(poly: Vec2[], b: Box): boolean {
  // a polygon vertex inside the box
  for (const p of poly) if (p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1) return true;
  // the box centre inside the polygon (even-odd)
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], c = poly[j];
    if ((a.y > cy) !== (c.y > cy) && cx < ((c.x - a.x) * (cy - a.y)) / (c.y - a.y) + a.x) inside = !inside;
  }
  if (inside) return true;
  // an edge crossing the box
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (segmentHitsBox(poly[j], poly[i], b)) return true;
  return false;
}

function segmentHitsBox(p: Vec2, q: Vec2, b: Box): boolean {
  let t0 = 0, t1 = 1;
  const dx = q.x - p.x, dy = q.y - p.y;
  for (const [den, num] of [[-dx, p.x - b.x0], [dx, b.x1 - p.x], [-dy, p.y - b.y0], [dy, b.y1 - p.y]] as const) {
    if (den === 0) {
      if (num < 0) return false;
    } else {
      const t = num / den;
      if (den < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** SAT test: convex polygon (world space) vs axis-aligned box. */
export function polyOverlapsBox(poly: Vec2[], b: Box): boolean {
  const boxPts = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
  const axes: Vec2[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], c = poly[(i + 1) % poly.length];
    axes.push({ x: -(c.y - a.y), y: c.x - a.x });
  }
  for (const ax of axes) {
    let p0 = Infinity, p1 = -Infinity, q0 = Infinity, q1 = -Infinity;
    for (const p of poly) { const d = p.x * ax.x + p.y * ax.y; p0 = Math.min(p0, d); p1 = Math.max(p1, d); }
    for (const p of boxPts) { const d = p.x * ax.x + p.y * ax.y; q0 = Math.min(q0, d); q1 = Math.max(q1, d); }
    if (p1 < q0 || q1 < p0) return false;
  }
  return true;
}
