// Subset of PlayerData.cs used in fights. Method bodies follow the decompiled originals.
import type { Loadout } from "../game/loadout";

export class PlayerData {
  // abilities
  canDash = true;
  hasShadowDash = true;
  hasWalljump = true;
  hasDoubleJump = true;
  hasSuperDash = false;
  hasDreamNail = false;
  hasNailArt = false;
  hasCyclone = false;
  hasDashSlash = false; // Great Slash (sic: the game's field names are swapped)
  hasUpwardSlash = false; // Dash Slash

  // spells: 0 = none, 1 = base, 2 = upgraded
  fireballLevel = 1;
  quakeLevel = 1;
  screamLevel = 1;

  // health / soul
  maxHealthBase = 5;
  maxHealth = 5;
  health = 5;
  healthBlue = 0;
  joniHealthBlue = 0;
  damagedBlue = false;
  prevHealth = 5;
  blockerHits = 4;
  /** Geo picked up in this fight (every fight starts from 0). */
  geo = 0;
  MPCharge = 0;
  maxMP = 99;
  MPReserve = 0;
  MPReserveMax = 0;
  soulLimited = false;

  nailSmithUpgrades = 0;
  nailDamage = 5;
  overcharmed = false;

  /** equippedCharm_N */
  private charms = new Set<number>();

  equipped(id: number) {
    return this.charms.has(id);
  }

  setCharms(ids: Iterable<number>) {
    this.charms = new Set(ids);
  }

  get CurrentMaxHealth() {
    return this.maxHealth;
  }

  applyLoadout(l: Loadout) {
    this.canDash = l.abilities.mothwingCloak;
    this.hasShadowDash = l.abilities.mothwingCloak && l.abilities.shadeCloak;
    this.hasWalljump = l.abilities.mantisClaw;
    this.hasDoubleJump = l.abilities.monarchWings;
    this.hasSuperDash = l.abilities.crystalHeart;
    this.hasDreamNail = l.abilities.dreamNail;
    this.hasCyclone = l.nailArts.cyclone;
    this.hasDashSlash = l.nailArts.greatSlash;
    this.hasUpwardSlash = l.nailArts.dashSlash;
    this.hasNailArt = this.hasCyclone || this.hasDashSlash || this.hasUpwardSlash;
    this.fireballLevel = l.spells.fireball;
    this.quakeLevel = l.spells.quake;
    this.screamLevel = l.spells.scream;
    this.nailSmithUpgrades = l.nailLevel;
    this.nailDamage = 5 + 4 * l.nailLevel;
    this.maxHealthBase = l.masks;
    this.MPReserveMax = l.soulVessels * 33;
    this.setCharms(l.charms);
    this.overcharmed = l.overcharmed;
    this.reset();
  }

  /** Full heal + soul state at the start of a fight (CharmUpdate + MaxHealth). */
  reset() {
    this.maxHealth = this.maxHealthBase + (this.equipped(23) ? 2 : 0); // Fragile/Unbreakable Heart
    if (this.equipped(27)) {
      // Joni's Blessing: health converted to lifeblood
      this.joniHealthBlue = Math.trunc(this.maxHealth * 1.4);
      this.maxHealth = 1;
    } else {
      this.joniHealthBlue = 0;
    }
    this.MaxHealth();
    this.geo = 0;
    this.MPCharge = 0;
    this.MPReserve = 0;
    this.maxMP = this.soulLimited ? 66 : 99;
  }

  TakeHealth(amount: number) {
    if (amount > 0 && this.health === this.maxHealth && this.health !== this.CurrentMaxHealth) this.health = this.CurrentMaxHealth;
    if (this.healthBlue > 0) {
      const num = amount - this.healthBlue;
      this.damagedBlue = true;
      this.healthBlue -= amount;
      if (this.healthBlue < 0) this.healthBlue = 0;
      if (num > 0) this.TakeHealth(num);
    } else {
      this.damagedBlue = false;
      this.health = this.health - amount <= 0 ? 0 : this.health - amount;
    }
  }

  AddHealth(amount: number) {
    this.health = this.health + amount >= this.maxHealth ? this.maxHealth : this.health + amount;
    if (this.health >= this.CurrentMaxHealth) this.health = this.maxHealth;
  }

  AddMPCharge(amount: number) {
    let result = false;
    this.maxMP = this.soulLimited ? 66 : 99;
    if (this.MPCharge + amount > this.maxMP) {
      if (this.MPReserve < this.MPReserveMax) {
        this.MPReserve += amount - (this.maxMP - this.MPCharge);
        result = true;
        if (this.MPReserve > this.MPReserveMax) this.MPReserve = this.MPReserveMax;
      }
      this.MPCharge = this.maxMP;
    } else {
      this.MPCharge += amount;
      result = true;
    }
    return result;
  }

  TakeMP(amount: number) {
    if (amount <= this.MPCharge) {
      this.MPCharge -= amount;
      if (this.MPCharge < 0) this.MPCharge = 0;
    } else {
      this.MPCharge = 0;
    }
  }

  /** TakeReserveMP */
  TakeReserveMP(amount: number) {
    this.MPReserve -= amount;
    if (this.MPReserve < 0) this.MPReserve = 0;
  }

  UpdateBlueHealth() {
    this.healthBlue = 0;
    if (this.equipped(8)) this.healthBlue += 2; // Lifeblood Heart
    if (this.equipped(9)) this.healthBlue += 4; // Lifeblood Core
    this.healthBlue += this.joniHealthBlue;
  }

  MaxHealth() {
    this.prevHealth = this.health;
    this.health = this.CurrentMaxHealth;
    this.blockerHits = 4;
    this.UpdateBlueHealth();
  }
}
