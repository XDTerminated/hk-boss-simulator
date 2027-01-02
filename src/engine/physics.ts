// Minimal stand-in for Unity's Physics2D (Box2D) tuned for axis-aligned arenas.
//
// What we reproduce:
//  - Rigidbody2D integration: v += g * gravityScale * dt, then x += v * dt (semi-implicit Euler)
//  - continuous collision against static boxes, removing velocity into the contact normal
//  - a small resting gap ("skin") like Box2D's polygon radius, so ray-based checks behave
//  - OnCollisionEnter2D / Stay2D / Exit2D with contact normals (pointing from the other collider to us)
//  - Physics2D.Raycast / BoxCast with queriesStartInColliders = false
//  - trigger overlap tests (polygon vs box) for hitboxes
//  - free-rotation bodies (rotated boxes, polygons, circles) with Box2D's contact solver: see rigid.ts
import { Rigid, type RigidShape } from "./rigid";

export type { RigidShape };

export const Layer = {
  TERRAIN: 8,
  PLAYER: 9,
  ENEMIES: 11,
  PROJECTILES: 12,
  HERO_DETECTOR: 13,
  HERO_ATTACK: 17,
  INTERACTIVE_OBJECT: 19,
  HERO_BOX: 20,
  ENEMY_ATTACK: 22,
  CORPSE: 26,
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
  /** How many TinkEffects answer the nail (hazards of the room). */
  tinks?: number;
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
  /** Exact convex shape in world space when it isn't an axis-aligned box (a rotated BoxCollider2D); `box` bounds it. */
  poly?: Vec2[];
  /**
   * Its box is moved or replaced at runtime (FK Terrain Block): kept out of World's static grid. Colliders attached
   * to a body count as moving too. A static collider whose box changes must set this.
   */
  movable?: boolean;
}

/** World broad-phase grid cell size (units). */
const CELL = 4;
const cellKey = (gx: number, gy: number) => (gx + 32768) * 65536 + (gy + 32768);

export interface RayHit { point: Vec2; distance: number; collider: Collider; normal: Vec2 }

export interface ContactEvent { collider: Collider; normal: Vec2 }

/**
 * Physics2DSettings.m_LayerCollisionMatrix (globalgamemanagers): bit j of row i set = layers i and j interact
 * (contacts and trigger messages). Layer names: 8 Terrain, 9 Player, 11 Enemies, 12 Projectiles, 13 Hero Detector,
 * 15 Enemy Detector, 17 Attack, 18 Particle, 20 Hero Box, 22 Enemy Attack, 24 Bouncer, 26 Corpse.
 */
export const LAYER_COLLISION_MATRIX = [
  134221807, 134221807, 134217931, 4294967295, 456, 134217931, 4294967295, 4294967295, 206462939, 35661259, 4043,
  2989655499, 2425487816, 712, 33554888, 134219976, 4194504, 2184845768, 403702216, 940704200, 139335880, 136448712,
  2282815944, 142610632, 419430600, 201476808, 436208072, 268206575, 84678856, 537397448, 200, 4331720,
];

/** Physics2D.GetIgnoreLayerCollision, inverted. */
export function layersCollide(a: number, b: number) {
  return ((LAYER_COLLISION_MATRIX[a] >>> b) & 1) === 1;
}

/** What a body on `layer` bumps into, as a mask. */
export function collisionMask(layer: number) {
  return LAYER_COLLISION_MATRIX[layer] | 0;
}

export function layerMask(...layers: number[]) {
  return layers.reduce((m, l) => m | (1 << l), 0);
}

export class World {
  colliders: Collider[] = [];
  /** Ways out through the floor: whoever falls in is put back (Fight). */
  readonly pits: Box[] = [];

  add(c: Collider) {
    this.colliders.push(c);
    return c;
  }

  // ---- broad phase: a uniform grid over the static colliders (rebuilt when the collider list changes); colliders
  // that move (attached to a body, or flagged `movable`) and huge ones are always candidates
  private grid = new Map<number, number[]>();
  private gridOf: Collider[] | null = null;
  private gridLen = -1;
  private loose: number[] = [];
  private stamp = new Uint32Array(0);
  private stampId = 0;
  private qScratch: number[] = [];

  private rebuildGrid() {
    this.grid.clear();
    this.loose = [];
    this.gridOf = this.colliders;
    this.gridLen = this.colliders.length;
    this.stamp = new Uint32Array(this.colliders.length);
    this.stampId = 0;
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i], b = c.box;
      const gx0 = Math.floor(b.x0 / CELL), gx1 = Math.floor(b.x1 / CELL), gy0 = Math.floor(b.y0 / CELL), gy1 = Math.floor(b.y1 / CELL);
      if (c.body || c.movable || (gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 64 || !Number.isFinite(gx0 + gx1 + gy0 + gy1)) {
        this.loose.push(i);
        continue;
      }
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const k = cellKey(gx, gy);
          let l = this.grid.get(k);
          if (!l) this.grid.set(k, (l = []));
          l.push(i);
        }
      }
    }
  }

  /**
   * Colliders whose cells overlap the region (callers still test the boxes), in `colliders` order so ties resolve
   * exactly as a full scan would. The returned array is reused by the next call.
   */
  query(x0: number, y0: number, x1: number, y1: number): Collider[] {
    if (this.gridOf !== this.colliders || this.gridLen !== this.colliders.length) this.rebuildGrid();
    const out = this.qOut;
    out.length = 0;
    const idx = this.qScratch;
    idx.length = 0;
    if (++this.stampId === 0xffffffff) { this.stamp.fill(0); this.stampId = 1; }
    const s = this.stampId, st = this.stamp;
    const gx0 = Math.floor(x0 / CELL), gx1 = Math.floor(x1 / CELL), gy0 = Math.floor(y0 / CELL), gy1 = Math.floor(y1 / CELL);
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 256 || !Number.isFinite(gx0 + gx1 + gy0 + gy1)) {
      for (const c of this.colliders) out.push(c);
      return out;
    }
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const l = this.grid.get(cellKey(gx, gy));
        if (l) for (const i of l) if (st[i] !== s) { st[i] = s; idx.push(i); }
      }
    }
    for (const i of this.loose) idx.push(i);
    if (idx.length > 1) idx.sort((a, b) => a - b);
    for (const i of idx) out.push(this.colliders[i]);
    return out;
  }
  private qOut: Collider[] = [];

  /** A collider's box was replaced or became movable: rebuild the broad-phase grid on the next query. */
  invalidate() {
    this.gridOf = null;
  }

  /** Physics2D.Raycast. `dir` need not be normalised (Unity normalises it). */
  raycast(origin: Vec2, dir: Vec2, distance: number, mask: number): RayHit | null {
    const len = Math.hypot(dir.x, dir.y);
    if (len === 0) return null;
    const d = { x: dir.x / len, y: dir.y / len };
    let best: RayHit | null = null;
    const ex = origin.x + d.x * distance, ey = origin.y + d.y * distance;
    const qx0 = Math.min(origin.x, ex), qx1 = Math.max(origin.x, ex), qy0 = Math.min(origin.y, ey), qy1 = Math.max(origin.y, ey);
    for (const c of this.query(qx0, qy0, qx1, qy1)) {
      const cb = c.box;
      if (cb.x1 < qx0 || cb.x0 > qx1 || cb.y1 < qy0 || cb.y0 > qy1) continue; // broad phase: ray segment bounds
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
  /** Rigidbody2D.linearDamping */
  drag = 0;
  /** Rigidbody2D.isKinematic: moves only by its velocity, no gravity, no contacts. */
  kinematic = false;
  /** Previous physics position, for Rigidbody2D interpolation when rendering. */
  prevX = 0;
  prevY = 0;
  /**
   * Free rotation (Rigidbody2D without freezeRotation): rotated convex/circle shapes solved like Box2D (rigid.ts);
   * vx/vy are then the centre-of-mass velocity. null = rotation frozen: the axis-aligned box path below.
   */
  rigid: Rigid | null = null;
  /** Its colliders were swapped since the last step: even a hair of overlap with the ground is resolved first. */
  reshaped = false;
  private contacts = new Map<Collider, Vec2>();

  constructor(public offset: Vec2, public size: Vec2, public edgeRadius = 0, public collideMask = layerMask(Layer.TERRAIN)) {}

  /** Collider2D.bounds */
  get bounds(): Box {
    if (this.rigid) return this.rigid.bounds(this);
    const cx = this.x + this.offset.x * this.scaleX, cy = this.y + this.offset.y;
    const hx = this.size.x / 2 + this.edgeRadius, hy = this.size.y / 2 + this.edgeRadius;
    return { x0: cx - hx, y0: cy - hy, x1: cx + hx, y1: cy + hy };
  }

  /** Free the rotation with these collider shapes (body space: pivot origin, scale applied, unrotated). */
  setRigidShapes(shapes: RigidShape[]) {
    if (!this.rigid) this.rigid = new Rigid();
    this.rigid.setShapes(this, shapes);
  }

  /** One physics step. Returns collision callbacks in Unity order (enter, stay, exit). */
  step(world: World, dt: number) {
    if (this.rigid) return this.rigid.step(this, world, dt, GRAVITY);
    this.prevX = this.x;
    this.prevY = this.y;
    if (this.kinematic) {
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      return NO_CONTACTS;
    }
    this.vy += GRAVITY * this.gravityScale * dt;
    if (this.drag) {
      this.vx /= 1 + dt * this.drag;
      this.vy /= 1 + dt * this.drag;
    }

    const b0 = this.bounds;
    const hx = (b0.x1 - b0.x0) / 2, hy = (b0.y1 - b0.y0) / 2;
    let cx = (b0.x0 + b0.x1) / 2, cy = (b0.y0 + b0.y1) / 2;

    // broad phase: only solids near the swept box can matter this step (scenes have hundreds of colliders)
    const mx = Math.abs(this.vx * dt) + SKIN + 0.1, my = Math.abs(this.vy * dt) + SKIN + 0.1;
    const rx0 = b0.x0 - mx, rx1 = b0.x1 + mx, ry0 = b0.y0 - my, ry1 = b0.y1 + my;
    const solids = this.solidsScratch;
    solids.length = 0;
    for (const c of world.query(rx0, ry0, rx1, ry1)) {
      const b = c.box;
      if (b.x1 < rx0 || b.x0 > rx1 || b.y1 < ry0 || b.y0 > ry1) continue;
      if (c.isTrigger || c.enabled === false || c.noContact || c.body === this || !(this.collideMask & (1 << c.layer))) continue;
      solids.push(c);
    }

    [cx, cy] = this.depenetrate(world, solids, hx, hy, cx, cy);

    // (an axis blocked by another moving body: it keeps its share of the velocity but can't advance into it)
    let blockX = false, blockY = false;
    let remaining = 1;
    for (let iter = 0; iter < 4 && remaining > 0; iter++) {
      const dx = blockX ? 0 : this.vx * dt * remaining, dy = blockY ? 0 : this.vy * dt * remaining;
      if (dx === 0 && dy === 0) break;
      let bestT = Infinity, bestNx = 0, bestNy = 0, bestC: Collider | null = null;
      for (const sd of solids) {
        const sb = sd.box;
        const t = sweep(cx, cy, dx, dy, sb.x0 - hx - SKIN, sb.y0 - hy - SKIN, sb.x1 + hx + SKIN, sb.y1 + hy + SKIN);
        if (t < 0) continue;
        // Beside the solid rather than over it (within the contact skin) and not moving towards it: the box slides
        // past. Without this a body pressed to one wall hangs on the corner of another collider that is almost flush
        // with it (Crossroads_04's gate at x 85.99989 and the ledge corner at x 86).
        if (sweepNy !== 0) {
          if ((cx - hx >= sb.x1 - 1e-4 && dx >= 0) || (cx + hx <= sb.x0 + 1e-4 && dx <= 0)) continue;
        } else if ((cy - hy >= sb.y1 - 1e-4 && dy >= 0) || (cy + hy <= sb.y0 + 1e-4 && dy <= 0)) continue;
        if (t < bestT) { bestT = t; bestNx = sweepNx; bestNy = sweepNy; bestC = sd; }
      }
      if (!bestC) {
        cx += dx; cy += dy;
        break;
      }
      cx += dx * bestT; cy += dy * bestT;
      // snap exactly onto the skin boundary so later strict tests are stable
      const eb = bestC.box;
      if (bestNx < 0) cx = eb.x0 - hx - SKIN; else if (bestNx > 0) cx = eb.x1 + hx + SKIN;
      if (bestNy < 0) cy = eb.y0 - hy - SKIN; else if (bestNy > 0) cy = eb.y1 + hy + SKIN;
      // Box2D contact: the normal impulse removes the approaching velocity; friction (mixed as sqrt(a * b)) can
      // remove at most mu times that from the tangential velocity
      const other = bestC.body;
      if (other && !other.kinematic && !other.rigid) {
        // two dynamic bodies (every Rigidbody2D in these fights has mass 1, restitution 0): the normal impulse gives
        // both the average of their normal velocities, if they were approaching
        if (bestNx !== 0) {
          if ((this.vx - other.vx) * bestNx < 0) this.vx = other.vx = (this.vx + other.vx) / 2;
          blockX = true;
        } else {
          if ((this.vy - other.vy) * bestNy < 0) this.vy = other.vy = (this.vy + other.vy) / 2;
          blockY = true;
        }
        remaining *= 1 - bestT;
        continue;
      }
      const mu = Math.sqrt(this.friction * (bestC.friction ?? 0));
      if (bestNx !== 0 && this.vx * bestNx < 0) {
        if (mu > 0) this.vy -= Math.sign(this.vy) * Math.min(Math.abs(this.vy), mu * Math.abs(this.vx));
        this.vx = 0;
      }
      if (bestNy !== 0 && this.vy * bestNy < 0) {
        if (mu > 0) this.vx -= Math.sign(this.vx) * Math.min(Math.abs(this.vx), mu * Math.abs(this.vy));
        this.vy = 0;
      }
      remaining *= 1 - bestT;
    }
    this.x = cx - this.offset.x * this.scaleX;
    this.y = cy - this.offset.y;

    return this.updateContacts(solids);
  }

  private solidsScratch: Collider[] = [];

  /**
   * Push the box out of solids it starts inside (a collider that appeared over it, e.g. a platform turning solid).
   * Every exit of every overlapped solid is a candidate; the nearest one that leaves the box clear of all solids
   * wins, so a thin floor below is never tunnelled through. Overlaps up to DEPEN_TOL are resting contacts, not
   * penetration. In a corner (floor and wall) the way out is a pair of one sideways and one vertical exit.
   * If nothing is clear, the box goes up over the highest overlapped solid.
   */
  private depenetrate(world: World, solids: Collider[], hx: number, hy: number, cx: number, cy: number): [number, number] {
    const pen = (b: Box, x: number, y: number) =>
      Math.min(Math.min(x + hx - b.x0, b.x1 - (x - hx)), Math.min(y + hy - b.y0, b.y1 - (y - hy)));
    const tol = this.reshaped ? 1e-6 - SKIN : DEPEN_TOL;
    this.reshaped = false;
    const overlapped = solids.filter((sd) => pen(sd.box, cx, cy) > tol);
    if (!overlapped.length) return [cx, cy];
    // (rare: checks every solid in the world, since an exit can land outside this step's broad-phase region)
    const inTheWay = (x: number, y: number) => {
      for (const o of world.colliders) {
        if (o.isTrigger || o.enabled === false || o.noContact || o.body === this || !(this.collideMask & (1 << o.layer))) continue;
        if (pen(o.box, x, y) > tol) return o.box;
      }
      return null;
    };
    const exits: [number, number][] = [];
    for (const { box: b } of overlapped) exits.push([b.x0 - hx - SKIN, cy], [b.x1 + hx + SKIN, cy], [cx, b.y0 - hy - SKIN], [cx, b.y1 + hy + SKIN]);
    // a wall made of several colliders, one behind the other: on through the next one
    for (let i = 0, n = exits.length; i < n; i++) {
      let [x, y] = exits[i];
      for (let k = 0; k < 6; k++) {
        const b = inTheWay(x, y);
        if (!b) break;
        if (x !== cx) x = x < cx ? Math.min(x, b.x0 - hx - SKIN) : Math.max(x, b.x1 + hx + SKIN);
        else y = y < cy ? Math.min(y, b.y0 - hy - SKIN) : Math.max(y, b.y1 + hy + SKIN);
      }
      if (x !== exits[i][0] || y !== exits[i][1]) exits.push([x, y]);
    }
    if (overlapped.length > 1) {
      const across = exits.filter((e) => e[1] === cy), along = exits.filter((e) => e[0] === cx);
      for (const h of across) for (const v of along) exits.push([h[0], v[1]]);
    }
    exits.sort((e1, e2) => Math.abs(e1[0] - cx) + Math.abs(e1[1] - cy) - (Math.abs(e2[0] - cx) + Math.abs(e2[1] - cy)));
    const best = exits.find(([x, y]) => !inTheWay(x, y));
    if (best) return best;
    return [cx, Math.max(...overlapped.map((sd) => sd.box.y1)) + hy + SKIN];
  }

  private contactsNext = new Map<Collider, Vec2>();

  private updateContacts(solids: Collider[]) {
    const b = this.bounds;
    const now = this.contactsNext;
    now.clear();
    for (const sd of solids) {
      const gapX = Math.max(sd.box.x0 - b.x1, b.x0 - sd.box.x1);
      const gapY = Math.max(sd.box.y0 - b.y1, b.y0 - sd.box.y1);
      if (gapY <= SKIN + TOUCH_EPS && gapX < -1e-4) {
        now.set(sd, b.y0 >= sd.box.y1 - TOUCH_EPS - SKIN ? N_UP : N_DOWN);
      } else if (gapX <= SKIN + TOUCH_EPS && gapY < -1e-4) {
        now.set(sd, b.x0 >= sd.box.x1 - TOUCH_EPS - SKIN ? N_RIGHT : N_LEFT);
      }
    }
    if (now.size === 0 && this.contacts.size === 0) return NO_CONTACTS;
    const enter: ContactEvent[] = [], stay: ContactEvent[] = [], exit: ContactEvent[] = [];
    for (const [c, n] of now) (this.contacts.has(c) ? stay : enter).push({ collider: c, normal: n });
    for (const [c, n] of this.contacts) if (!now.has(c)) exit.push({ collider: c, normal: n });
    // swap the two maps instead of allocating a new one each step
    this.contactsNext = this.contacts;
    this.contacts = now;
    return { enter, stay, exit };
  }
}

/** Overlap treated as resting contact rather than penetration by depenetrate(). */
const DEPEN_TOL = 0.02;

const NO_CONTACTS: { enter: ContactEvent[]; stay: ContactEvent[]; exit: ContactEvent[] } = Object.freeze({ enter: [], stay: [], exit: [] }) as never;
const N_UP: Vec2 = Object.freeze({ x: 0, y: 1 });
const N_DOWN: Vec2 = Object.freeze({ x: 0, y: -1 });
const N_RIGHT: Vec2 = Object.freeze({ x: 1, y: 0 });
const N_LEFT: Vec2 = Object.freeze({ x: -1, y: 0 });

/** Normal of the last successful sweep() (module scratch: no allocation per test). */
let sweepNx = 0, sweepNy = 0;

/**
 * Swept point vs expanded box (x0..x1, y0..y1). Strict containment on the non-moving axis avoids snagging on seams.
 * Returns the time of impact in [0, 1] (normal in sweepNx/sweepNy) or -1.
 */
function sweep(cx: number, cy: number, dx: number, dy: number, x0: number, y0: number, x1: number, y1: number): number {
  const EPS = 1e-7;
  let tmin = -Infinity, tmax = Infinity, nx = 0, ny = 0;
  if (dx === 0) {
    if (!(cx > x0 + EPS && cx < x1 - EPS)) return -1;
  } else {
    const t1 = (x0 - cx) / dx, t2 = (x1 - cx) / dx;
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > tmin) { tmin = lo; nx = dx > 0 ? -1 : 1; ny = 0; }
    tmax = Math.min(tmax, hi);
  }
  if (dy === 0) {
    if (!(cy > y0 + EPS && cy < y1 - EPS)) return -1;
  } else {
    const t1 = (y0 - cy) / dy, t2 = (y1 - cy) / dy;
    const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
    if (lo > tmin) { tmin = lo; nx = 0; ny = dy > 0 ? -1 : 1; }
    tmax = Math.min(tmax, hi);
  }
  if (tmax <= tmin + EPS || tmin < -EPS || tmin > 1) return -1;
  sweepNx = nx;
  sweepNy = ny;
  return Math.max(0, tmin);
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

/** Any two simple polygons (concave allowed, e.g. Battle Range vs a spinning barrel's rotated box). */
export function polygonsOverlap(a: Vec2[], b: Vec2[]): boolean {
  if (pointInPolygon(a[0], b) || pointInPolygon(b[0], a)) return true;
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) {
    for (let k = 0, l = b.length - 1; k < b.length; l = k++) if (segmentsCross(a[j], a[i], b[l], b[k])) return true;
  }
  return false;
}

function pointInPolygon(p: Vec2, poly: Vec2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], c = poly[j];
    if ((a.y > p.y) !== (c.y > p.y) && p.x < ((c.x - a.x) * (p.y - a.y)) / (c.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function segmentsCross(p: Vec2, q: Vec2, r: Vec2, s: Vec2) {
  const d = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
  if (d === 0) return false;
  const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / d;
  const u = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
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

/** SAT test: two convex polygons (world space). */
export function polyOverlapsPoly(a: Vec2[], b: Vec2[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const ax = -(q.y - p.y), ay = q.x - p.x;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const v of a) { const d = v.x * ax + v.y * ay; if (d < a0) a0 = d; if (d > a1) a1 = d; }
      for (const v of b) { const d = v.x * ax + v.y * ay; if (d < b0) b0 = d; if (d > b1) b1 = d; }
      if (a1 < b0 || b1 < a0) return false;
    }
  }
  return true;
}

/** Collider (its exact poly if it has one) vs an axis-aligned box. */
export function colliderOverlapsBox(c: Collider, b: Box): boolean {
  if (!(c.box.x0 < b.x1 && c.box.x1 > b.x0 && c.box.y0 < b.y1 && c.box.y1 > b.y0)) return false; // touching isn't overlapping
  return c.poly ? polyOverlapsBox(c.poly, b) : true;
}

/** Collider (its exact poly if it has one) vs a convex polygon. */
export function colliderOverlapsPoly(c: Collider, poly: Vec2[]): boolean {
  return c.poly ? polyOverlapsPoly(c.poly, poly) : polyOverlapsBox(poly, c.box);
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
