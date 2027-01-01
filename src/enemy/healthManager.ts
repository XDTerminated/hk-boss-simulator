// Port of HealthManager.cs (hit handling, invincibility, death bookkeeping).
import type { Vec2 } from "../engine/physics";
import { Time } from "../engine/time";

export enum AttackTypes { Nail, Generic, Spell, Acid, Splatter, RuinsWater, SharpShadow, NailBeam }

export interface HitInstance {
  source: { x: number; y: number; sendEvent?(name: string): void };
  attackType: AttackTypes;
  circleDirection: boolean;
  damageDealt: number;
  /** degrees: 0 right, 90 up, 180 left, 270 down */
  direction: number;
  ignoreInvulnerable: boolean;
  magnitudeMultiplier: number;
  multiplier: number;
}

/** Mathf.RoundToInt (banker's rounding). */
export function roundToInt(v: number) {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export function cardinalDirection(degrees: number) {
  return (((roundToInt(degrees / 90) % 4) + 4) % 4);
}

export interface HealthManagerHooks {
  /** FSMUtility.SendEventToGameObject(gameObject, name) */
  sendEvent(name: string): void;
  position(): Vec2;
  /** boxCollider offset/size (local), for block-effect placement */
  onHitEffects?(hit: HitInstance, dir: number): void;
  onBlocked?(hit: HitInstance, dir: number): void;
  onDeath?(attackDirection: number | null, attackType: AttackTypes): void;
  hero: { SoulGain(): void; recoilLeft(): void; recoilRight(): void };
  freezeMoment(type: number): void;
  /** HealthManager.sendHitTo: "HIT" sent to another object (FK's Head forwards its hits to the body). */
  sendHitTo?(): void;
  /** STUN DAMAGE to the FSM named "Stun Control" or "Stun" on the same object. */
  stunDamage?(): void;
}

export class HealthManager {
  hp: number;
  isDead = false;
  enemyType = 0;
  invincible = false;
  invincibleFromDirection = 0;
  hasSpecialDeath = false;
  damageOverride = false;
  preventInvincibleEffect = false;
  hasAlternateHitAnimation = false;
  private evasionByHitRemaining = -1;
  directionOfLastAttack = 0;

  constructor(hp: number, private hooks: HealthManagerHooks) {
    this.hp = hp;
  }

  update() {
    this.evasionByHitRemaining -= Time.deltaTime;
  }

  private actualDirection(h: HitInstance) {
    if (h.circleDirection) {
      const p = this.hooks.position();
      return (Math.atan2(p.y - h.source.y, p.x - h.source.x) * 180) / Math.PI;
    }
    return h.direction;
  }

  Hit(h: HitInstance) {
    if (this.isDead || this.evasionByHitRemaining > 0 || h.damageDealt <= 0) return false;
    h.source.sendEvent?.("DEALT DAMAGE");
    const dir = cardinalDirection(this.actualDirection(h));
    if (this.IsBlockingByDirection(dir, h.attackType)) this.Invincible(h);
    else this.TakeDamage(h);
    return true;
  }

  private Invincible(h: HitInstance) {
    const num = (this.directionOfLastAttack = cardinalDirection(this.actualDirection(h)));
    this.hooks.sendEvent("BLOCKED HIT");
    h.source.sendEvent?.("HIT LANDED");
    this.hooks.sendEvent("HIT");
    if (!this.preventInvincibleEffect) {
      if (h.attackType === AttackTypes.Nail) {
        if (num === 0) this.hooks.hero.recoilLeft();
        else if (num === 2) this.hooks.hero.recoilRight();
      }
      this.hooks.freezeMoment(1);
      this.hooks.onBlocked?.(h, num);
    }
    this.evasionByHitRemaining = 0.15;
  }

  private TakeDamage(h: HitInstance) {
    const num = (this.directionOfLastAttack = cardinalDirection(this.actualDirection(h)));
    this.hooks.sendEvent("HIT");
    h.source.sendEvent?.("HIT LANDED");
    this.hooks.sendEvent("TOOK DAMAGE");
    this.hooks.sendHitTo?.();
    if (h.attackType === AttackTypes.Nail && this.enemyType !== 3 && this.enemyType !== 6) this.hooks.hero.SoulGain();
    this.hooks.onHitEffects?.(h, num);
    this.SubtractHealth(roundToInt(h.damageDealt * h.multiplier));
    if (this.hp > 0) {
      this.NonFatalHit(h.ignoreInvulnerable);
      this.hooks.stunDamage?.();
    } else {
      this.Die(this.actualDirection(h), h.attackType, h.ignoreInvulnerable);
    }
  }

  /** Damage over time (ExtraDamageable): no evasion, hit effects or knockback. */
  ApplyExtraDamage(damage: number) {
    this.hooks.sendEvent("EXTRA DAMAGED");
    this.SubtractHealth(damage);
    if (this.hp <= 0) this.Die(null, AttackTypes.Generic, true);
  }

  SubtractHealth(damage: number) {
    if (this.damageOverride) damage = 1;
    this.hp = Math.max(this.hp - damage, -50);
  }

  private NonFatalHit(ignoreEvasion: boolean) {
    if (ignoreEvasion) return;
    if (!this.hasAlternateHitAnimation) this.evasionByHitRemaining = 0.2;
  }

  Die(attackDirection: number | null, attackType: AttackTypes, ignoreEvasion = false) {
    if (this.isDead) return;
    this.hooks.sendEvent("ZERO HP");
    if (this.hasSpecialDeath) {
      this.NonFatalHit(ignoreEvasion);
      return;
    }
    this.isDead = true;
    this.hooks.onDeath?.(attackDirection, attackType);
    this.SendDeathEvent();
  }

  /** HealthManager.OnDeath subscribers (SendDeathEvent). */
  readonly onDeathEvent: (() => void)[] = [];

  SendDeathEvent() {
    for (const h of this.onDeathEvent) h();
  }

  /** GameObject tagged "Spell Vulnerable": spells and Sharp Shadow ignore its invincibility. */
  spellVulnerable = false;

  IsBlockingByDirection(dir: number, type: AttackTypes) {
    if ((type === AttackTypes.Spell || type === AttackTypes.SharpShadow) && this.spellVulnerable) return false;
    if (!this.invincible) return false;
    const d = this.invincibleFromDirection;
    if (d === 0) return true;
    switch (dir) {
      case 0: return d === 1 || d === 5 || d === 8 || d === 10;
      case 1: return d === 2 || (d >= 5 && d <= 9);
      case 2: return d === 3 || d === 6 || d === 9 || d === 11;
      case 3: return d === 4 || (d >= 7 && d <= 11);
    }
    return false;
  }
}
