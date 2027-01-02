// What the charm effects need from the fight, and the enemy side of their direct damage.
import type { AudioPos } from "../engine/audio";
import type { AudioSourceSpec } from "../engine/spatial";
import { type Box, type Collider, Layer, polyOverlapsPoly, type Vec2, type World } from "../engine/physics";
import type { SpriteFlash } from "../engine/spriteFlash";
import { AttackTypes, type HealthManager } from "../enemy/healthManager";
import type { FxLayer } from "../render/fx";

/** An enemy GameObject as the charm effects see it (an FSM scene's GO, or a training dummy). */
export interface TargetNode {
  readonly x: number;
  readonly y: number;
  health: HealthManager | null;
  flash: SpriteFlash;
  parent: TargetNode | null;
  destroyed?: boolean;
  /** ExtraDamageableProxy: who takes its damage over time. */
  passTo?: TargetNode | null;
  readonly z?: number;
  /** EnemyDreamnailReaction: convoTitle and convoAmount. */
  dream?: { title: string; amount: number } | null;
  /** Recoil.RecoilByDirection (0 right, 2 left). */
  recoilBy?(dir: number, magnitude: number): void;
  sendEvent(name: string): void;
}

export interface Target { collider: Collider; node: TargetNode }

export interface SoundOptions { volume?: number; pitch?: number; at?: AudioPos; loop?: boolean; spec?: AudioSourceSpec }
export interface SoundHandle { stop(): void; gain?: { value: number }; rate?: { value: number } }

export interface CharmHost {
  world: World;
  fx: FxLayer;
  /** Colliders on the Enemies layer, each with its GameObject. */
  targets(): Target[];
  /** Enemy Attack, Projectiles and Attack colliders (layers 22, 12 and 17) the Dreamshield meets. */
  projectiles(): Collider[];
  /** One-shot on a spawned audio player (or a looping source) at `at`. */
  sound(name: string, o?: SoundOptions): SoundHandle | null;
  shake(event: string): void;
}

export const range = (a: number, b: number) => a + Math.random() * (b - a);
export const DEG = Math.PI / 180;

export function colliderPoly(c: Collider): Vec2[] {
  if (c.poly) return c.poly;
  const b = c.box;
  return [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
}

/** CircleCollider2D overlap with a collider's exact shape. */
export function circleHits(c: Collider, x: number, y: number, r: number) {
  const b = c.box;
  const dx = Math.max(b.x0 - x, 0, x - b.x1), dy = Math.max(b.y0 - y, 0, y - b.y1);
  if (dx * dx + dy * dy > r * r) return false;
  if (!c.poly) return true;
  let inside = true, sign = 0;
  for (let i = 0; i < c.poly.length; i++) {
    const p = c.poly[i], q = c.poly[(i + 1) % c.poly.length];
    const ex = q.x - p.x, ey = q.y - p.y;
    const cross = ex * (y - p.y) - ey * (x - p.x);
    if (cross !== 0) {
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) inside = false;
    }
    const t = Math.max(0, Math.min(1, ((x - p.x) * ex + (y - p.y) * ey) / (ex * ex + ey * ey || 1)));
    if (Math.hypot(x - p.x - t * ex, y - p.y - t * ey) <= r) return true;
  }
  return inside;
}

/** A circle as a polygon, for the shared hit loop. */
export function circlePoly(x: number, y: number, r: number): Vec2[] {
  return Array.from({ length: 16 }, (_, i) => ({ x: x + r * Math.cos((i * Math.PI) / 8), y: y + r * Math.sin((i * Math.PI) / 8) }));
}

export function bounds(poly: Vec2[]): Box {
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** A trigger polygon touching solid terrain. */
export function touchesTerrain(world: World, poly: Vec2[]) {
  const b = bounds(poly);
  for (const c of world.query(b.x0, b.y0, b.x1, b.y1)) {
    if (c.layer !== Layer.TERRAIN || c.enabled === false || c.isTrigger) continue;
    const q = c.box;
    if (q.x0 < b.x1 && q.x1 > b.x0 && q.y0 < b.y1 && q.y1 > b.y0 && polyOverlapsPoly(colliderPoly(c), poly)) return true;
  }
  return false;
}

/** Physics2D.Linecast against terrain. */
export function terrainBetween(world: World, a: Vec2, b: Vec2) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
  return d > 1e-6 && !!world.raycast(a, { x: dx / d, y: dy / d }, d, 1 << Layer.TERRAIN);
}

/** CheckInvincibility, which objects tagged "Spell Vulnerable" skip. */
export function isInvincible(n: TargetNode | null) {
  return !!n?.health && n.health.invincible && !n.health.spellVulnerable();
}

/**
 * The GetHP / SetHP / InstaDeath chain of Weaversong and Dreamshield: damage without a hit (no evasion, no recoil,
 * no soul) on the collider's object, its parent and its grandparent.
 */
export function directDamage(node: TargetNode, damage: number) {
  let n: TargetNode | null = node;
  for (let i = 0; i < 3 && n; i++, n = n.parent) {
    n.flash.play("flashFocusHeal");
    n.sendEvent("TOOK DAMAGE");
    const hm = n.health;
    if (!hm) continue;
    hm.hp -= damage;
    if (hm.hp <= 0) hm.Die(0, AttackTypes.Generic, false);
  }
}
