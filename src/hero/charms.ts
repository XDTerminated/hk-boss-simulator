// The charms with their own objects or FSMs (Knight/Charm Effects and the prefabs it spawns): Baldur Shell, Spore Shroom,
// Defender's Crest, Flukenest, Thorns of Agony, Glowing Womb, Hiveblood, Grubberfly's Elegy, Kingsoul, Dreamshield,
// Weaversong and Carefree Melody. Charms that only change numbers live where those numbers are used.
import { FIXED_DT, type Vec2 } from "../engine/physics";
import { SpriteAnimator } from "../engine/tk2d";
import { AttackTypes, roundToInt } from "../enemy/healthManager";
import type { Drawable, View } from "../render/view";
import { type CharmArt, type CharmSprite, type Curve, evalCurve, KNIGHT_TREE } from "./charmAssets";
import { type CharmHost, circleHits, DEG, isInvincible, range, type SoundHandle, type TargetNode, touchesTerrain } from "./charmHost";
import { CharmParticles, type ParticleGroup } from "./charmParticles";
import { type CharmObject, DungFluke, Fluke, Hatchling, OrbitShield, Weaverling } from "./companions";
import type { HeroController } from "./heroController";
import type { SpellHitEvent } from "./spells";
import { CHARMS } from "./states";

const randomInt = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));

// ------------------------------------------------------------------------------------------ damage over time

/** ExtraDamageable.GetDamageOfType + its flash. */
const EXTRA_DAMAGE = {
  Spore: { damage: 1, flash: "flashSporeQuick" },
  Dung: { damage: 1, flash: "flashDungQuick" },
  Dung2: { damage: 2, flash: "flashDungQuick" },
} as const;
export type ExtraDamageType = keyof typeof EXTRA_DAMAGE;

export interface CloudDef {
  x: number; y: number; r: number;
  /** DamageEffectTicker.damageInterval */
  interval: number;
  type: ExtraDamageType;
  life: number;
  /** When the collider is on (default: all its life). */
  on?: number; off?: number;
  /** Tint of the six Impact Lines. */
  lines?: [number, number, number];
  /** Lines at fixed angles and one scale instead of six random ones. */
  fixedLines?: { count: number; step: number; sx: number; sy: number };
  particles?: { key: string; path?: string; scale?: number; only?: string; z?: number };
}

class Cloud {
  private t = 0;
  private timer = 0;
  done = false;
  private pt: ParticleGroup | null = null;

  constructor(private fx: CharmEffects, private d: CloudDef) {
    const p = d.particles;
    if (p) {
      const s = p.scale ?? 1, only = p.only;
      this.pt = fx.particles.spawn(p.key, { x: d.x, y: d.y, z: p.z ?? -0.001, sx: s, sy: s }, { path: p.path, only: only ? (n) => n === only : undefined });
    }
  }

  update(dt: number) {
    const d = this.d;
    this.t += dt;
    if (this.t >= d.life) {
      this.done = true;
      if (this.pt) this.pt.destroyed = true;
      return;
    }
    // DamageEffectTicker.Update: one tick for everything inside per interval
    this.timer += dt;
    if (this.timer < d.interval) return;
    this.timer -= d.interval;
    if (this.t < (d.on ?? 0) || this.t > (d.off ?? Infinity)) return;
    for (const { collider, node } of this.fx.host.targets()) {
      if (circleHits(collider, d.x, d.y, d.r)) this.fx.extraDamage(node, d.type);
    }
  }
}

// ------------------------------------------------------------------------------------------ Grubberfly's Elegy

const BEAM_POLY: Vec2[] = [
  { x: -2.5477, y: -0.2735 }, { x: -1.6684, y: 0.2882 }, { x: -0.57, y: 0.717 }, { x: 0.785, y: 0.8595 },
  { x: -0.2458, y: -1.2983 }, { x: -1.0813, y: -1.2427 }, { x: -2.0077, y: -1.101 }, { x: -2.5024, y: -0.8201 },
];
const BEAM_BOX: Vec2[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({ x: -0.4656 + 1.60165 * i, y: -0.3411 + 0.4631 * j }));
type BeamDir = "L" | "R" | "U" | "D";

/** Grubberfly Beam L/R/U/D (and the red Fury variants). */
class Beam {
  private x: number;
  private y: number;
  private vx = 0;
  private vy = 0;
  private t = 0;
  private state: "Inactive" | "Active" | "Dissipate" | "Terrain Hit" = "Inactive";
  done = false;
  private damage: number;
  private readonly rot: number;
  private readonly sx: number;
  private readonly anim: SpriteAnimator;

  constructor(private fx: CharmEffects, private dir: BeamDir, private sy: number, private fury: boolean) {
    const b = fx.hero.body, pd = fx.hero.playerData;
    this.x = b.x;
    this.y = b.y - (dir === "U" ? 1 : 0); // Start Shift
    if (dir === "L") this.vx = -30;
    else if (dir === "R") this.vx = 30;
    else this.vy = dir === "U" ? 30 : -30;
    this.rot = (dir === "U" ? 270 : dir === "D" ? 90 : 0) * DEG;
    this.sx = dir === "R" ? -1 : 1;
    // PlayerData.beamDamage: HeroController.CharmUpdate sets it to half the nail damage (after Strength)
    const nail = pd.equipped(CHARMS.unbreakableStrength) ? roundToInt(pd.nailDamage * 1.5) : pd.nailDamage;
    this.damage = Math.min(90, Math.max(1, roundToInt(nail * 0.5)));
    if (fury) this.damage = roundToInt(Math.fround(this.damage * 1.5));
    this.anim = new SpriteAnimator(fx.art.libs.beam!, "Idle");
    fx.host.sound("hero_butterfly_blade", { at: { x: this.x, y: this.y } });
  }

  private place(pts: Vec2[]): Vec2[] {
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    return pts.map((p) => {
      const x = p.x * this.sx, y = p.y * this.sy;
      return { x: this.x + x * c - y * s, y: this.y + x * s + y * c };
    });
  }

  update(dt: number) {
    this.t = Math.fround(this.t + dt);
    if (this.state === "Inactive" && this.t >= 0.05) {
      this.state = "Active";
      this.t = 0;
    } else if (this.state === "Active" && this.t >= 0.18) {
      this.state = "Dissipate";
      this.anim.playFromFrame("End", 0);
    }
  }

  fixedUpdate() {
    if (this.state === "Terrain Hit") return;
    if (this.state === "Dissipate") {
      this.vx *= 0.85;
      this.vy *= 0.85;
    }
    this.x += this.vx * FIXED_DT;
    this.y += this.vy * FIXED_DT;
    // Terrain Detector (TERRAIN HIT is only heard in Active)
    if (this.state === "Active" && touchesTerrain(this.fx.host.world, this.place(BEAM_BOX))) this.stop();
  }

  private stop() {
    this.state = "Terrain Hit";
    this.vx = this.vy = 0;
    this.anim.playFromFrame("Impact", 0);
  }

  hit(): SpellHitEvent | null {
    if (this.state !== "Active") return null;
    const h: SpellHitEvent = {
      poly: this.place(BEAM_POLY), damage: this.damage, direction: { R: 0, U: 90, L: 180, D: 270 }[this.dir], attackType: AttackTypes.NailBeam,
      magnitude: 0.5, source: { x: this.x, y: this.y }, tag: "Nail Beam", key: `beam ${this.fx.serial(this)}`,
      sendEvent: (n) => {
        if (n !== "DEALT DAMAGE" || this.state !== "Active") return;
        this.stop();
        h.damage = 0;
      },
    };
    return h;
  }

  lateUpdate(dt: number) {
    this.anim.update(dt);
    if (!this.anim.playing && (this.state === "Dissipate" || this.state === "Terrain Hit")) this.done = true;
  }

  drawable(): Drawable {
    const lib = this.anim.lib;
    // (the wall impact is the white one for both)
    const color: [number, number, number, number] | undefined = this.fury && this.state !== "Terrain Hit" ? [1, 0, 0, 1] : undefined;
    const p = this.state === "Terrain Hit" ? this.place([{ x: -0.83, y: -0.45 }])[0] : { x: this.x, y: this.y };
    return {
      sortLayer: 0, order: 0, z: 0.004,
      draw: (v) => {
        v.setDepth(0.004);
        lib.draw(v.ctx, this.anim.spriteFrame, p.x, p.y, this.sx, this.sy, 1, color && { color }, this.rot);
      },
    };
  }
}

// ------------------------------------------------------------------------------------------ Thorns of Agony

/** Thorn Hit/Hit U; Hit R, D and L are the same polygon turned by −90°, 180° and 90°. */
const THORN_POLY: Vec2[] = [
  { x: 0.0415, y: 5.2791 }, { x: 1.5119, y: 5.0451 }, { x: 2.7897, y: 4.4672 }, { x: 3.8052, y: 3.6318 },
  { x: -0.0685, y: -0.1858 }, { x: -3.6528, y: 3.8783 }, { x: -2.8953, y: 4.3775 }, { x: -1.8027, y: 4.9413 },
];
const THORN_HITS: [string, number, (p: Vec2) => Vec2][] = [
  ["U", 90, (p) => p],
  ["R", 0, (p) => ({ x: p.y, y: -p.x })],
  ["D", 270, (p) => ({ x: -p.x, y: -p.y })],
  ["L", 180, (p) => ({ x: -p.y, y: p.x })],
];

/** Chance (percent) of Carefree Melody by hits taken since the last block. */
const CAREFREE_CHANCE = [0, 10, 20, 30, 50, 70, 80, 90];

interface Bit { img: CharmSprite; x: number; y: number; vx: number; vy: number; rot: number; spin: number; t: number }

/** Knight/Health "Hive Health Regen": what the HUD shows. */
export interface HiveState { phase: 0 | 1 | 2; t: number; mask: number }

export class CharmEffects {
  readonly particles: CharmParticles;
  private objects: CharmObject[] = [];
  private beams: Beam[] = [];
  private clouds: Cloud[] = [];
  private shield: OrbitShield | null = null;
  private frames = 0;
  private time = 0;
  private serials = new WeakMap<object, number>();
  private nextSerial = 1;
  /** DamageEffectTicker victims of this frame: an object takes at most one tick per frame. */
  private tickedFrame = new Set<TargetNode>();

  constructor(readonly hero: HeroController, readonly host: CharmHost, readonly art: CharmArt) {
    this.particles = new CharmParticles(art.particles, host.world);
  }

  serial(o: object) {
    let n = this.serials.get(o);
    if (!n) this.serials.set(o, (n = this.nextSerial++));
    return n;
  }

  private has(id: number) {
    return this.hero.playerData.equipped(id);
  }

  // ---------------------------------------------------------------- frame

  update(dt: number) {
    this.frames++;
    this.time += dt;
    this.tickedFrame.clear();
    if (!this.hero.cState.dead) {
      this.updateThorns(dt);
      this.updateKingsoul(dt);
      this.updateHive(dt);
      this.updateWomb(dt);
      this.spawnCompanions();
    }
    this.updateDung(dt); // (the trail has no death transition)
    this.updateSpore(dt);
    this.updateShell(dt);
    if (this.carefreeT >= 0 && (this.carefreeT += dt) >= 1) this.carefreeT = -1;
    for (const o of this.objects) o.update(dt);
    for (const b of this.beams) b.update(dt);
    for (const c of this.clouds) c.update(dt);
    this.objects = this.objects.filter((o) => !o.done);
    this.clouds = this.clouds.filter((c) => !c.done);
    for (const f of this.flashes) f.t += dt;
    this.flashes = this.flashes.filter((f) => f.t < 1);
    this.particles.update(dt);
  }

  /** After every enemy and the Knight have moved. */
  fixedUpdate() {
    for (const o of this.objects) o.fixedUpdate();
    for (const b of this.beams) b.fixedUpdate();
    for (const b of this.bits) {
      b.vy += -60 * FIXED_DT;
      b.x += b.vx * FIXED_DT;
      b.y += b.vy * FIXED_DT;
      b.rot += b.spin * FIXED_DT;
    }
    if (this.thorn !== "Idle") this.pinThorns();
  }

  lateUpdate(dt: number) {
    for (const o of this.objects) o.lateUpdate(dt);
    for (const b of this.beams) b.lateUpdate(dt);
    this.beams = this.beams.filter((b) => !b.done);
    if (this.shell) {
      this.shell.update(dt);
      if (!this.shell.playing && this.shellState !== "Up" && this.breakT < 0) {
        // Impact End
        if (this.shellState === "Hit") this.host.fx.hitCrack(this.hero.body.x, this.hero.body.y);
        this.shell = null;
        this.shellState = "Down";
      }
    }
  }

  hits(): SpellHitEvent[] {
    const out: SpellHitEvent[] = [];
    for (const b of this.beams) {
      const h = b.hit();
      if (h) out.push(h);
    }
    if (this.thorn === "Counter") {
      const b = this.hero.body, damage = this.hero.playerData.nailDamage;
      for (const [key, direction, turn] of THORN_HITS) {
        out.push({
          poly: THORN_POLY.map((p) => { const q = turn(p); return { x: b.x + q.x, y: b.y - 0.52 + q.y }; }),
          damage, direction, attackType: AttackTypes.Generic, magnitude: 1.5, source: { x: b.x, y: b.y - 0.52 }, key: `thorn ${key}`,
        });
      }
    }
    for (const o of this.objects) out.push(...o.hits());
    return out;
  }

  /** ExtraDamageable.RecieveExtraDamage */
  extraDamage(node: TargetNode, type: ExtraDamageType) {
    node = node.passTo ?? node;
    const hm = node.health;
    if (!hm || hm.isDead || isInvincible(node) || this.tickedFrame.has(node)) return;
    this.tickedFrame.add(node);
    const e = EXTRA_DAMAGE[type];
    this.host.sound("enemy_damage_over_time", { at: { x: node.x, y: node.y }, pitch: range(0.85, 1.15) });
    node.flash.play(e.flash);
    hm.ApplyExtraDamage(e.damage);
  }

  cloud(d: CloudDef) {
    this.clouds.push(new Cloud(this, d));
    if (!d.lines) return;
    const s = (d.particles?.scale ?? 1), fl = d.fixedLines;
    if (fl) {
      for (let i = 0; i < fl.count; i++) {
        this.host.fx.play("Impact Lines", d.x, d.y, { sx: fl.sx * s, sy: fl.sy * s, rot: i * fl.step * DEG, color: [...d.lines, 1], z: -0.001 });
      }
      return;
    }
    for (let i = 0; i < 6; i++) {
      const k = (Math.random() < 0.5 ? 1 : 1.25) * s;
      const sign = Math.random() < 0.5 ? -1 : 1;
      this.host.fx.play("Impact Lines", d.x, d.y, { sx: k * sign, sy: k * sign, rot: range(0, 360) * DEG, color: [...d.lines, 1], z: -0.001 });
    }
  }

  /** Dung Explosion (a Glowing Womb hatchling with Defender's Crest). */
  dungExplosion(x: number, y: number) {
    this.host.sound("explosion_4_wet", { at: { x, y }, pitch: range(0.85, 1.1) });
    this.host.shake("AverageShake");
    for (let i = 0; i < 12; i++) {
      this.host.fx.play("Impact Lines", x + 0.04, y - 0.02, { sx: 1.2, sy: 1.2, rot: i * 30 * DEG, color: [0.6544, 0.4663, 0.2647, 1], z: 0 });
    }
    this.flashes.push({ x, y, t: 0 });
    this.cloud({ x, y, r: 3, interval: 0.2, type: "Spore", life: 1, particles: { key: "Dung Explosion", z: 0 } });
  }

  /** Dung Explosion/orange flash: SimpleSpriteFade to (1, 1, 1, 0) over 1 s. */
  private flashes: { x: number; y: number; t: number }[] = [];

  // ---------------------------------------------------------------- companions

  private spawnCompanions() {
    const { libs } = this.art;
    if (this.has(38) && !this.shield && libs.shield && this.frames >= 2) {
      this.shield = new OrbitShield(this, libs.shield);
      this.objects.push(this.shield);
    }
    // Weaverling Control: Spawn Pause 1 s → three, each with its own loop
    if (this.has(39) && !this.weaversOut && libs.weaverling && this.time >= 1) {
      this.weaversOut = true;
      for (let i = 1; i <= 3; i++) this.objects.push(new Weaverling(this, libs.weaverling, `spider_buddy_loop_${i}`));
    }
  }
  private weaversOut = false;

  /** Hatchling Spawn: every 4 s, 8 soul, at most 4 alive. */
  private wombT = 0;
  private updateWomb(dt: number) {
    const lib = this.art.libs.hatchling, pd = this.hero.playerData;
    if (!this.has(22) || !lib || (this.wombT += dt) < 4) return;
    this.wombT = 0;
    if (this.hero.disablePause) return; // Can Hatch?
    if (pd.MPCharge < 8 || this.objects.filter((o) => o instanceof Hatchling).length >= 4) return;
    this.hero.TakeMP(8);
    this.objects.push(new Hatchling(this, lib));
  }

  // ---------------------------------------------------------------- Kingsoul / Hiveblood

  private kingsoulT = 0;
  private updateKingsoul(dt: number) {
    if (!this.has(36) || this.frames < 2) return;
    this.kingsoulT = Math.fround(this.kingsoulT + dt);
    if (this.kingsoulT < 2) return;
    this.kingsoulT = 0;
    if (this.hero.disablePause) return; // SOUL Check
    this.hero.AddMPCharge(4);
  }

  /** A mask growing back (HUD: Hive Health Recover1/Recover2 on the first empty mask). */
  readonly hive: HiveState = { phase: 0, t: 0, mask: 0 };
  /** The same with Joni's Blessing: lifeblood masks, 10 s + 10 s. */
  readonly hiveBlue: HiveState = { phase: 0, t: 0, mask: 0 };
  private hiveDelay = 0;
  private hiveHealing = false;

  private updateHive(dt: number) {
    if (!this.has(29)) return;
    const pd = this.hero.playerData;
    if (this.hiveDelay > 0) {
      if (--this.hiveDelay > 0) return;
      if (this.hiveJoni) {
        if (pd.healthBlue + 1 <= pd.joniHealthBlue) Object.assign(this.hiveBlue, { phase: 1, t: 0, mask: pd.maxHealth + pd.healthBlue });
      } else Object.assign(this.hive, { phase: 1, t: 0, mask: pd.health });
      return;
    }
    for (const [h, time] of [[this.hive, 5], [this.hiveBlue, 10]] as const) {
      if (!h.phase) continue;
      h.t = Math.fround(h.t + dt);
      if (h.t < time) continue;
      h.t = 0;
      if (h.phase === 1) {
        h.phase = 2;
        continue;
      }
      h.phase = 0;
      if (h === this.hive) {
        this.hiveHealing = true;
        this.hero.AddHealth(1);
        this.hiveHealing = false;
      } else {
        pd.healthBlue++;
        this.hero.healSerial++; // LOW HEALTH END
        this.hero.env.emit("healed");
      }
    }
  }
  private hiveJoni = false;

  // ---------------------------------------------------------------- hooks

  /** TakeDamage went through. `realMask`: a normal mask was lost; `blue`: a lifeblood one. */
  onDamaged(amount: number, realMask: boolean, blue: boolean) {
    if (amount > 0) this.joniBeam = false;
    if (!this.has(29)) return;
    this.hiveBlue.phase = 0;
    if (realMask) {
      this.hive.phase = 0;
      this.hiveJoni = false;
      this.hiveDelay = 2;
    } else if (blue && this.has(CHARMS.jonisBlessing)) {
      this.hiveJoni = true;
      this.hiveDelay = 3;
    }
  }

  onHealed() {
    if (!this.hiveHealing) this.hive.phase = 0;
  }

  /** Health "Low Health FX": Knight/Low Health Leak while one mask is left. */
  lowHealth(on: boolean) {
    const b = this.hero.body;
    this.leak ??= this.particles.spawn(KNIGHT_TREE, () => ({ x: b.x, y: b.y, z: 0.004, sx: b.scaleX }), { only: (n) => n === "Low Health Leak", manual: true });
    for (const s of this.leak.systems.values()) s.rate = 18;
    this.leak.emit(on);
  }
  private leak: ParticleGroup | null = null;

  private joniBeam = true;

  /** HeroController.Attack */
  onAttack(dir: "normal" | "up" | "down", wallSliding: boolean) {
    this.shield?.slash();
    if (!this.has(35) || !this.art.libs.beam) return;
    const pd = this.hero.playerData, sx = this.hero.body.scaleX;
    const joni = this.has(CHARMS.jonisBlessing), mantis = this.has(CHARMS.markOfPride) ? 1.35 : 1;
    const beam: BeamDir = dir === "up" && !wallSliding ? "U" : dir === "down" && !wallSliding ? "D" : (wallSliding ? sx > 0 : sx < 0) ? "R" : "L";
    const sy = (beam === "U" || beam === "D" ? sx : 1) * mantis;
    if (joni ? this.joniBeam : pd.health >= pd.CurrentMaxHealth) this.beams.push(new Beam(this, beam, sy, false));
    if (pd.health === 1 && this.has(CHARMS.furyOfTheFallen) && pd.healthBlue < 1) this.beams.push(new Beam(this, beam, sy, true));
  }

  /** FOCUS START / HERO FOCUS START */
  onFocusStart() {
    this.shield?.setFocus(true);
    if (this.has(CHARMS.baldurShell) && this.hero.playerData.blockerHits > 0) this.raiseShell();
  }
  /** FOCUS END */
  onFocusEnd() {
    if (this.shellState === "Up") this.lowerShell();
  }
  /** HERO FOCUS END */
  onHeroFocusEnd() {
    this.shield?.setFocus(false);
  }

  /** Spell Control "Spore Cooldown" bool, and the Spore Cooldown FSM's running 4.25 s wait. */
  private sporeBlocked = false;
  private sporeT = 0;
  private updateSpore(dt: number) {
    if (this.sporeT <= 0 || (this.sporeT -= dt) > 0) return;
    this.sporeBlocked = false;
    // ready again: flash + Spore / Dung Recharge particles
    const dung = this.has(10), b = this.hero.body;
    this.hero.flash.play(dung ? "flashDungQuick" : "flashSporeQuick");
    const name = dung ? "Dung Recharge" : "Spore Recharge";
    const g = this.particles.spawn(KNIGHT_TREE, () => ({ x: b.x, y: b.y, z: 0.004, sx: b.scaleX }), { path: "Charm Effects", only: (n) => n === name, manual: true });
    g.emit(true);
    g.destroyed = true;
  }
  /** Spell Control [Cancel All] (every HERO DAMAGED) clears the bool; the wait goes on. */
  onSpellsCancelled() {
    this.sporeBlocked = false;
  }
  /** Hero Death Anim broadcasts K HATCHLING END. */
  onHeroDeath() {
    for (const o of this.objects) if (o instanceof Hatchling) o.charmsEnd();
  }

  /** FOCUS COMPLETED → Spore Cloud / Dung Cloud, 4.25 s cooldown. */
  onFocusCompleted() {
    if (!this.has(17) || this.sporeBlocked) return;
    this.sporeBlocked = true;
    if (this.sporeT <= 0) this.sporeT = 4.25; // (SPORE ATTACK is ignored while the wait runs)
    const b = this.hero.body, dung = this.has(10), deep = this.has(CHARMS.deepFocus), scale = deep ? 1.35 : 1;
    if (!dung) this.host.sound("hero_shroom_charm_poof", { at: { x: b.x, y: b.y } });
    this.cloud({
      x: b.x, y: b.y, r: 6.06 * scale, interval: dung ? 0.2 : 0.15, type: dung ? "Dung2" : "Spore", life: 4.1,
      lines: dung ? [0.6691, 0.4845, 0] : [1, 0.9725, 0],
      particles: { key: dung ? "Knight Dung Cloud" : "Knight Spore Cloud", scale, only: deep ? "Pt Deep" : "Pt Normal" },
    });
  }

  // ---------------------------------------------------------------- Defender's Crest

  private dungLoop: SoundHandle | null = null;
  private dungPt: ParticleGroup | null = null;
  private dungT = -0.5;
  private updateDung(dt: number) {
    if (!this.has(10) || this.frames < 2) return;
    const b = this.hero.body;
    if (!this.dungPt) {
      this.dungLoop = this.host.sound("hero_dung_emit_loop", { at: { get x() { return b.x; }, get y() { return b.y; }, z: 0.004 }, loop: true });
      this.dungPt = this.particles.spawn(KNIGHT_TREE, () => ({ x: b.x, y: b.y, z: 0.004, sx: b.scaleX }), {
        path: "Charm Effects/Dung", only: (n) => n === "Particle 1", manual: true,
      });
      this.dungPt.emit(true);
    }
    this.dungT += dt;
    if (this.dungT < 0.75) return;
    this.dungT -= 0.75;
    this.cloud({ x: b.x, y: b.y - 0.55, r: 2.25, interval: 0.3, type: "Dung", life: 1.1, particles: { key: "Knight Dung Trail", z: 0.0071 } });
  }

  // ---------------------------------------------------------------- Flukenest

  /** Fireball Top "Flukes" / "Dung Fluke" instead of the ball. Returns false without the charm. */
  castFlukes(level: number, dir: 1 | -1) {
    const lib = this.art.libs.fluke;
    if (!this.has(11) || !lib) return false;
    const b = this.hero.body;
    this.host.sound("hero_fluke_cast", { at: { x: b.x, y: b.y } });
    if (this.has(10)) {
      this.objects.push(new DungFluke(this, lib, b.x, b.y + 0.5, dir, level >= 2 ? "Spell Fluke Dung Lv2" : "Spell Fluke Dung Lv1"));
      return true;
    }
    for (let i = level >= 2 ? 16 : 9; i > 0; i--) {
      const angle = dir > 0 ? range(20, 60) : range(120, 160);
      this.objects.push(new Fluke(this, lib, b.x, b.y + range(-0.5, 0.5), range(14, 22), angle, level >= 2));
    }
    return true;
  }

  // ---------------------------------------------------------------- Thorns of Agony

  private thorn: "Idle" | "Counter Start" | "Counter" = "Idle";
  private thornT = 0;
  private thornPos: Vec2 = { x: 0, y: 0 };

  /** THORN COUNTER: the recoil of a hit has just ended. */
  onRecoilEnd() {
    if (!this.has(12)) return;
    const h = this.hero;
    this.thorn = "Counter Start";
    this.thornT = 0;
    this.thornPos = { x: h.body.x, y: h.body.y };
    h.RelinquishControl();
    h.AffectedByGravityPublic(false);
    this.pinThorns();
    this.host.sound("hero_thorn_counter");
    h.animCtrl.playOverride("Thorn Attack");
  }

  private pinThorns() {
    const b = this.hero.body;
    b.x = this.thornPos.x;
    b.y = this.thornPos.y;
    b.vx = b.vy = 0;
  }

  private updateThorns(dt: number) {
    if (this.thorn === "Idle") return;
    const h = this.hero;
    this.thornT = Math.fround(this.thornT + dt);
    this.pinThorns();
    if (this.thorn === "Counter Start") {
      if (this.thornT < 0.06) return;
      this.thorn = "Counter";
      this.thornT = 0;
      this.host.shake("AverageShake");
    } else if (this.thornT >= 0.3 || !h.animCtrl.animator.playing) {
      this.thorn = "Idle";
      h.RegainControl();
      h.animCtrl.releaseOverride();
      h.AffectedByGravityPublic(true);
    }
  }

  // ---------------------------------------------------------------- Carefree Melody

  private hitsSinceShielded = 0;
  private carefreeT = -1;

  /** HeroController.TakeDamage, before Baldur Shell: true blocks the hit. */
  tryCarefree() {
    if (!this.has(40)) return false;
    if (this.hitsSinceShielded > 7) this.hitsSinceShielded = 7;
    if (randomInt(1, 99) > CAREFREE_CHANCE[this.hitsSinceShielded]) {
      this.hitsSinceShielded++;
      return false;
    }
    this.hitsSinceShielded = 0;
    this.carefreeT = 0;
    const b = this.hero.body;
    this.host.sound("carefree_melody_metallic", { at: { x: b.x, y: b.y }, pitch: 0.8 });
    this.particles.spawn(KNIGHT_TREE, () => ({ x: b.x, y: b.y, z: 0.004, sx: b.scaleX }), { path: "Brumm_shield" }).destroyed = true;
    return true;
  }

  /** Brumm_Shield AnimationClip. */
  private drawCarefree(v: View, hx: number, hy: number) {
    const clip = this.art.carefree, t = this.carefreeT;
    if (!clip || t < 0 || t > clip.length) return;
    const { sprites } = this.art, ctx = v.ctx;
    const at = (c: Curve[] | undefined, i: number, def: number) => (c ? evalCurve(c[i], t) : def);
    const draw = (s: CharmSprite | undefined, x: number, y: number, sx: number, sy: number, a: number) => {
      if (!s?.img || a <= 0) return;
      const w = s.w / s.ppu, h = s.h / s.ppu;
      ctx.save();
      ctx.globalAlpha = Math.min(1, a);
      ctx.translate(x, y);
      ctx.scale(sx, -sy);
      ctx.drawImage(s.img, -s.pivot[0] * w, -(1 - s.pivot[1]) * h, w, h);
      ctx.restore();
    };
    ctx.save();
    ctx.translate(hx, hy);
    ctx.scale(this.hero.body.scaleX, 1);
    ctx.translate(1.03, -0.81);
    const core = clip.curves.Shield_core;
    const frame = ["shield_core", "shield_core1", "shield_core2", "shield_core3"][at(core?.["0"], 0, 0)];
    if (frame) draw(sprites[frame], at(core?.pos, 0, -0.7908), at(core?.pos, 1, 0.5541), 2.2397, 2.2397, 1);
    for (const n of ["", " (1)"]) {
      const c = clip.curves[`Shield_ring/brumm_shield_pieces_0000_Layer-2${n}`];
      if (c) draw(sprites.shield_piece, -0.383 + at(c.pos, 0, 0), 0.4846 + at(c.pos, 1, 0), at(c.scale, 0, 1), at(c.scale, 1, 1), at(c["m_Color.a"], 0, 0));
    }
    const haze = clip.curves.haze2;
    if (haze) draw(sprites.haze_red, -0.94, 0.96, 6.0186, 5.2475, at(haze["m_Color.a"], 0, 0));
    ctx.restore();
  }

  // ---------------------------------------------------------------- Baldur Shell (Blocker Shield "Control")

  private shell: SpriteAnimator | null = null;
  private shellState: "Down" | "Up" | "Hit" = "Down";
  private breakT = -1;
  private bits: Bit[] = [];

  private raiseShell() {
    if (!this.art.libs.blocker || this.shellState !== "Down" || this.shell) return;
    this.shellState = "Up";
    this.shell = new SpriteAnimator(this.art.libs.blocker);
    this.shell.playFromFrame("Appear", 0);
    this.shellSound("blocker_close");
  }
  private lowerShell() {
    this.shellState = "Down";
    this.shell?.playFromFrame("Disappear", 0);
    this.shellSound("blocker_open");
  }
  private shellSound(name: string) {
    const b = this.hero.body;
    this.host.sound(name, { at: { x: b.x, y: b.y }, pitch: range(1, 1.15) });
  }

  /** BLOCKER HIT, with blockerHits already reduced. */
  onBlockerHit() {
    const b = this.hero.body;
    this.host.shake("AverageShake");
    this.shellState = "Hit"; // FOCUS START / FOCUS END are ignored from here on
    const left = this.hero.playerData.blockerHits;
    this.shell?.playFromFrame(left > 0 ? "Impact" : "Break", 0);
    if (left > 0) return;
    this.breakT = 0;
    this.host.fx.hitCrack(b.x, b.y);
  }

  private updateShell(dt: number) {
    if (this.breakT >= 0 && (this.breakT += dt) >= 0.83) {
      this.breakT = -1;
      this.shell = null;
      this.shellState = "Down";
      const b = this.hero.body;
      for (let i = 1; i <= 5; i++) {
        const img = this.art.sprites[`bit${i}`];
        if (!img) continue;
        for (let n = 0; n < 2; n++) {
          const speed = i === 3 || i === 5 ? range(20, 25) : range(15, 22), a = range(40, 140) * DEG;
          const vx = speed * Math.cos(a), vy = speed * Math.sin(a);
          this.bits.push({ img, x: b.x + range(-1, 1), y: b.y + range(-1, 1), vx, vy, rot: 0, spin: -vx * 10 * DEG, t: 0 });
        }
      }
    }
    for (const b of this.bits) b.t += dt;
    this.bits = this.bits.filter((b) => b.t < 2);
  }

  // ---------------------------------------------------------------- drawing

  /** Parts that move with the Knight, drawn just in front of him. */
  draw(v: View, hx: number, hy: number) {
    const s = this.hero.body.scaleX;
    if (this.shell) {
      v.setDepth(0.003);
      this.shell.lib.draw(v.ctx, this.shell.spriteFrame, hx + 0.15 * s, hy, s, 1);
    }
    this.drawCarefree(v, hx, hy);
    for (const b of this.bits) {
      const im = b.img, ctx = v.ctx, w = im.w / im.ppu, h = im.h / im.ppu;
      if (!im.img) continue;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.scale(1, -1);
      ctx.drawImage(im.img, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
  }

  drawables(alpha: number): Drawable[] {
    const out = this.particles.drawables();
    for (const o of this.objects) out.push(...o.drawables(alpha));
    for (const b of this.beams) out.push(b.drawable());
    const im = this.art.sprites.orange_flash;
    for (const f of this.flashes) {
      if (!im?.img) break;
      out.push({
        sortLayer: 0, order: 0, z: -0.01,
        draw: (v) => {
          v.setDepth(-0.01);
          const w = (im.w / im.ppu) * 3.0392, h = (im.h / im.ppu) * 3.0392;
          v.ctx.globalAlpha = 1 - f.t;
          v.ctx.drawImage(im.img!, f.x - w / 2, f.y - h / 2, w, h);
          v.ctx.globalAlpha = 1;
        },
      });
    }
    return out;
  }

  /** Hitboxes for the debug view. */
  get companions(): readonly CharmObject[] {
    return this.objects;
  }

  /** End of the fight, pause or the Knight's death: silence every loop. */
  stop() {
    this.dungLoop?.stop();
    this.dungLoop = null;
    for (const o of this.objects) o.stop();
  }
}
