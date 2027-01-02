// Port of the Knight's "Superdash" FSM (Crystal Heart) and of the objects it drives:
//   SuperDash Damage: box on the Knight, 10 Generic damage (magnitude 1.5) while he flies
//   Effects/SD Burst: the launch blast left behind, 10 Generic damage (magnitude 2) for 0.2 s
//   SD Crystal Gen G1/G2 (ground) and W1/W2 (wall): crystals growing away from him while he charges
import { FIXED_DT, Layer, layerMask, type Vec2 } from "../engine/physics";
import { KNIGHT } from "../engine/audioSources";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { AttackTypes } from "../enemy/healthManager";
import type { Drawable, View } from "../render/view";
import { type CharmSprite, KNIGHT_TREE } from "./charmAssets";
import { DEG, range } from "./charmHost";
import type { ParticleGroup } from "./charmParticles";
import type { CharmEffects } from "./charms";
import type { HeroController } from "./heroController";
import type { SpellHitEvent } from "./spells";

const TERRAIN = layerMask(Layer.TERRAIN);
const SPEED = 30;
const CHARGE_TIME = 0.8;
const CANCELABLE_TIME = 0.2;
const DAMAGE = 10;

const DAMAGE_BOX: Vec2[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({ x: -0.0264 + 0.7495 * i, y: -0.6943 + 0.5849 * j }));
const BURST_POS = { x: 5, y: -0.4542 };
const BURST_SCALE = 3;
const BURST_POLY: Vec2[] = [
  { x: -1.4901, y: 0.9835 }, { x: 0.0461, y: 1.1535 }, { x: 0.5865, y: 0.1519 },
  { x: 0.0734, y: -1.016 }, { x: -1.4669, y: -0.8209 }, { x: -1.6844, y: 0.0828 },
];

// ------------------------------------------------------------------------------------------ crystals

/** SD Crystal prefab ("Control" FSM). */
class Crystal {
  done = false;
  private readonly anim: SpriteAnimator;
  private frames = 0;
  private cancelled = false;
  private readonly z = range(0.005, 0.006);

  constructor(lib: SpriteLibrary, private x: number, private y: number, private tilt: number, private sy: number) {
    this.sx = sy;
    this.anim = new SpriteAnimator(lib);
    this.anim.playFromFrame("SD Crys Grow", 0);
  }
  private sx: number;

  /** Pause (one frame) → Init: random width, height and tilt. */
  update() {
    if (++this.frames !== 2) return;
    this.sx = range(1, 1.2) * (Math.random() < 0.5 ? -1 : 1);
    this.sy += range(-0.2, 0.2);
    this.tilt += range(-12, 12);
  }
  ready() {
    if (!this.cancelled) this.anim.play("SD Crys Flash");
  }
  cancel() {
    this.cancelled = true;
    this.anim.play("SD Crys Shrink");
  }
  lateUpdate(dt: number) {
    this.anim.update(dt);
    if (this.cancelled && !this.anim.playing) this.done = true;
  }
  drawable(): Drawable {
    return {
      sortLayer: 0, order: 0, z: this.z,
      draw: (v) => {
        v.setDepth(this.z);
        this.anim.lib.draw(v.ctx, this.anim.spriteFrame, this.x, this.y, this.sx, this.sy, 1, undefined, this.tilt * DEG);
      },
    };
  }
}

/** SD Crystal Gen: moves 3 units in 0.8 s while there is ground (or wall) ahead, dropping a crystal every 0.09 s. */
class CrystalGen {
  private t = 0;
  private timer = 0;
  private scale = 0.5;
  private moving = true;
  private noFloor = 0;

  constructor(private x: number, private y: number, private dx: number, private dy: number, private wallX: number, private tilt: number,
    private touching: (x0: number, y0: number, x1: number, y1: number) => boolean) {}

  update(dt: number): { x: number; y: number; tilt: number; scale: number } | null {
    this.t += dt;
    if (this.moving) {
      const d = (3 / CHARGE_TIME) * Math.min(dt, Math.max(0, CHARGE_TIME - this.t + dt));
      this.x += this.dx * d;
      this.y += this.dy * d;
      // Floor Check: a trigger half a unit ahead; two frames without contact stop the generator for good
      const cx = this.x + this.dx * 0.5, cy = this.y + (this.dy ? this.dy * 0.5 : 0.0868);
      const hw = this.dy ? 0.745 : 0.14415, hh = 0.15285;
      this.noFloor = this.touching(cx - hw, cy - hh, cx + hw, cy + hh) ? 0 : this.noFloor + dt / FIXED_DT;
      if (this.noFloor > 2) this.moving = false;
    }
    this.timer += dt;
    if (this.timer < 0.09) return null;
    this.timer = 0;
    const c = { x: this.x + this.wallX, y: this.y, tilt: this.tilt, scale: this.scale };
    this.scale += 0.12;
    return c;
  }
}

// ------------------------------------------------------------------------------------------ Superdash

type State =
  | "Inactive" | "Ground Charge" | "Charge Cancel Ground" | "Ground Charged" | "Wall Charge" | "Wall Charged"
  | "Dashing" | "Cancelable" | "Air Cancel" | "Hit Wall";

/** An effect that plays one clip and disappears. */
type Fx = SpriteAnimator | null;

export class SuperDash {
  state: State = "Inactive";
  /** CameraTarget.superDashing */
  cameraDash = false;
  /** CameraShake bools */
  rumble1 = false;
  rumble2 = false;
  private t = 0;
  private speed = 0;
  private zeroLastFrame = false;
  private zeroTimer = 0;
  private rayFrame = 0;
  private grounded = true;
  private damageOn = false;
  private charging = false;
  private flying = false;

  private burst: { x: number; y: number; s: number; t: number; dir: number; anim: SpriteAnimator } | null = null;
  private trail: Fx = null;
  private chargeFx: Fx = null;
  private chargeWall = false;
  /** color_fader on the charge effect: 1, or fading out over 0.05 s. */
  private chargeAlpha = 1;
  private chargeFading = false;
  private bling: Fx = null;
  private brake: Fx = null;
  private sharp: Fx = null;
  /** SD Charge Glow: alpha up over 0.8 s, down over 0.1 s. */
  private glow = 0;
  private glowUp = false;
  private glowFrom = 0;
  private glowT = 0;
  private burstGlow = -1;
  private gens: CrystalGen[] = [];
  private crystals: Crystal[] = [];
  private pulse: ParticleGroup | null = null;

  constructor(private hero: HeroController, private lib: SpriteLibrary, private charms: CharmEffects, private spellLib: SpriteLibrary | null) {}

  private get host() {
    return this.charms.host;
  }

  private go(s: State) {
    this.state = s;
    this.t = 0;
  }

  // ------------------------------------------------------------ events

  /** HERO DAMAGED → Cancel (Spell Control gives control back on the same event). */
  cancel() {
    const active = this.state !== "Inactive";
    this.endEffects();
    if (!active) return;
    this.trail = null;
    this.hero.RegainControl();
    this.hero.animCtrl.releaseOverride();
    this.go("Inactive");
  }

  /** OnCollisionEnter2D / OnCollisionStay2D while flying: a wall is touched. */
  hitWall() {
    if (this.state !== "Dashing" && this.state !== "Cancelable") return;
    const h = this.hero, b = h.body;
    this.go("Hit Wall");
    this.particle("Dust Wall Impact").emit(true);
    this.flying = false;
    h.env.sfx("hero_super_dash_impact_wall");
    h.cState.superDashOnWall = true;
    h.cState.superDashing = false;
    this.host.fx.play("Block", b.x - 0.2993 * b.scaleX, b.y - 0.9571, { sx: -3.0795 * b.scaleX, sy: 4.157, z: -0.096 });
    this.damageOn = false;
    this.host.shake("BigShake");
    h.startWithWallslide = true;
    this.endTrail();
    h.AffectedByGravityPublic(false);
    h.animCtrl.playOverride("SD Hit Wall", false);
    this.cameraDash = false;
  }

  // ------------------------------------------------------------ per frame

  /** Update, after HeroController.Update. */
  update(dt: number) {
    const h = this.hero, c = h.cState, sd = h.input.actions.superDash;
    this.t = Math.fround(this.t + dt);
    switch (this.state) {
      case "Inactive":
        if (sd.wasPressed && h.CanSuperDash()) this.start();
        break;
      case "Ground Charge":
        if (this.rayFrame++ % 2 === 0) this.grounded = this.groundRays();
        if (sd.wasReleased || !this.grounded || h.body.vy < -0.1) this.cancelGround();
        else if (this.t >= CHARGE_TIME) this.charged(false);
        break;
      case "Wall Charge":
        if (sd.wasReleased || !this.wallRays()) this.cancelWall();
        else if (this.t >= CHARGE_TIME) this.charged(true);
        break;
      case "Ground Charged":
        if (this.rayFrame++ % 2 === 0) this.grounded = this.ray(0, 0, 0, -1, 2);
        if (!sd.isPressed || !this.grounded) this.launch(false);
        break;
      case "Wall Charged":
        if (!sd.isPressed) this.launch(true);
        break;
      case "Dashing":
      case "Cancelable": {
        const early = this.state === "Dashing";
        if (early && this.zeroLastFrame) {
          this.airCancel();
          break;
        }
        if (!early && (h.input.actions.jump.wasPressed || sd.wasPressed)) {
          this.airCancel();
          break;
        }
        // Zero Timer: something other than a wall is holding the Knight
        this.zeroLastFrame = Math.abs(h.body.vx) <= 0.1;
        if (this.zeroLastFrame) this.zeroTimer = Math.fround(this.zeroTimer + dt);
        if (this.zeroTimer > 0.05) this.airCancel();
        else if (early && this.t >= CANCELABLE_TIME) this.go("Cancelable");
        break;
      }
      case "Air Cancel":
        if (this.t >= 0.54) this.regainControl();
        break;
      case "Hit Wall":
        if (this.t >= 0.5) this.regainControl();
        break;
    }
    h.env.loop("hero_super_dash_charge", this.charging && !c.dead);
    h.env.loop("hero_super_dash_loop", this.flying && !c.dead);
    this.updateEffects(dt);
  }

  /** SetVelocity2d / DecelerateV2 of the active state. */
  fixedUpdate() {
    const b = this.hero.body;
    switch (this.state) {
      case "Charge Cancel Ground":
        b.vx = 0; // SetVelocity2d (x 0, y None): he falls if the floor is gone
        break;
      case "Dashing":
      case "Cancelable":
        b.vx = this.speed;
        b.vy = 0;
        break;
      case "Air Cancel":
        b.vx = Math.fround(b.vx * 0.9);
        b.vy = Math.fround(b.vy * 0.9);
        break;
    }
    // HeroController.FixedUpdate: superDashOnWall
    if (this.hero.cState.superDashOnWall) b.vx = b.vy = 0;
  }

  /** LateUpdate, after the Knight's animator. */
  lateUpdate(dt: number) {
    for (const a of [this.trail, this.chargeFx, this.bling, this.brake, this.sharp, this.burst?.anim]) a?.update(dt);
    if (this.trail && !this.trail.playing) this.trail = null;
    if (this.bling && !this.bling.playing) this.bling = null;
    if (this.brake && !this.brake.playing) this.brake = null;
    if (this.sharp && !this.sharp.playing) this.sharp = null;
    if (this.burst && !this.burst.anim.playing) this.burst = null;
    for (const c of this.crystals) c.lateUpdate(dt);
    this.crystals = this.crystals.filter((c) => !c.done);
    if (this.hero.animCtrl.animator.playing) return;
    if (this.state === "Charge Cancel Ground" || this.state === "Air Cancel") this.regainControl();
  }

  /** "SD Sharp Flash" switched on (Crystal Heart's charge, Spell Control's Q1/Q2 Effect). */
  sharpFlash() {
    if (!this.spellLib || this.sharp) return; // (already active)
    this.sharp = new SpriteAnimator(this.spellLib);
    this.sharp.playFromFrame("Sharp Flash", 0);
  }

  // ------------------------------------------------------------ states

  private start() {
    const h = this.hero, b = h.body, c = h.cState;
    h.RelinquishControl();
    const wall = !c.onGround;
    this.go(wall ? "Wall Charge" : "Ground Charge");
    this.charging = true;
    this.rumble1 = true;
    this.chargeFx = new SpriteAnimator(this.lib);
    this.chargeFx.playFromFrame("SD Fx Charge", 0);
    this.chargeWall = wall;
    this.chargeAlpha = 1;
    this.chargeFading = false;
    this.setGlow(true);
    const touching = (x0: number, y0: number, x1: number, y1: number) =>
      this.host.world.query(x0, y0, x1, y1).some((k) => k.layer === Layer.TERRAIN && k.enabled !== false && !k.isTrigger &&
        k.box.x0 < x1 && k.box.x1 > x0 && k.box.y0 < y1 && k.box.y1 > y0);
    if (wall) {
      c.superDashOnWall = true;
      h.AffectedByGravityPublic(false);
      h.animCtrl.playOverride("SD Wall Charge", false);
      const r = b.scaleX > 0, x = r ? -0.5 : 0.5, turn = r ? -90 : 90;
      this.gens = [
        new CrystalGen(b.x, b.y - 0.69, 0, 1, x, 10 + turn, touching),
        new CrystalGen(b.x, b.y - 1.42, 0, -1, x, -10 + turn, touching),
      ];
      if (!this.wallRays()) this.cancelWall();
    } else {
      c.freezeCharge = true;
      h.animCtrl.playOverride("SD Charge Ground", false);
      this.gens = [
        new CrystalGen(b.x, b.y - 1.42, 1, 0, 0, -10, touching),
        new CrystalGen(b.x, b.y - 1.42, -1, 0, 0, 10, touching),
      ];
      this.rayFrame = 1;
      this.grounded = this.groundRays();
      if (!this.grounded) this.cancelGround();
    }
  }

  private cancelGround() {
    this.hero.body.vx = 0;
    this.go("Charge Cancel Ground");
    this.stopCharge();
    this.hero.animCtrl.playOverride("SD Charge Ground End", false);
  }

  private cancelWall() {
    const h = this.hero;
    this.stopCharge();
    h.startWithWallslide = true;
    this.regainControl();
  }

  /** SUPERDASH CANCEL: what an unfinished charge leaves behind. */
  private stopCharge() {
    const c = this.hero.cState;
    this.charging = this.rumble1 = this.rumble2 = false;
    c.freezeCharge = c.superDashOnWall = false;
    this.chargeFx?.stop();
    this.chargeFading = true;
    this.setGlow(false);
    this.pulse?.emit(false);
    this.gens = [];
    for (const k of this.crystals) k.cancel();
  }

  private charged(wall: boolean) {
    const h = this.hero;
    this.go(wall ? "Wall Charged" : "Ground Charged");
    this.rayFrame = 0;
    this.grounded = true;
    h.env.sfx("hero_super_dash_ready");
    h.flash.play("FlashingSuperDash");
    if (!wall) this.sharpFlash();
    this.bling = new SpriteAnimator(this.lib);
    this.bling.playFromFrame("SD Fx Bling", 0);
    this.rumble1 = false;
    this.rumble2 = true;
    this.host.shake("AverageShake");
    this.chargeFx = null;
    this.pulse ??= this.particle("SD Pulse Pt");
    this.pulse.emit(true);
    // SUPERDASH READY
    this.gens = [];
    for (const k of this.crystals) k.ready();
  }

  /** Direction → (G) Right / Left → Dash Start. */
  private launch(wall: boolean) {
    const h = this.hero, b = h.body, c = h.cState;
    if (wall) {
      this.particle("SD Crystal Burst W").emit(true);
      c.superDashOnWall = false;
      h.FlipSprite();
    } else this.particle("SD Crystal Burst GR").emit(true); // both directions, as in the game
    this.speed = c.facingRight ? SPEED : -SPEED;
    this.zeroLastFrame = false;
    this.zeroTimer = 0;
    h.env.sfx("hero_super_dash_burst");
    this.host.sound(Math.random() < 0.5 ? "crystal_break_1" : "crystal_break_2", { at: { x: b.x, y: b.y, z: 0.004 }, pitch: 1.15, spec: KNIGHT });
    // SUPERDASH BLAST
    this.crystals = [];
    this.charging = this.rumble1 = this.rumble2 = false;
    this.flying = true;
    b.y += 0.01;
    h.animCtrl.playOverride("SD Dash", false);
    c.freezeCharge = false;
    c.superDashing = true;
    const s = b.scaleX, anim = new SpriteAnimator(this.lib);
    anim.playFromFrame("SD Fx Burst", 0);
    this.burst = { x: b.x + s * BURST_POS.x, y: b.y + BURST_POS.y, s, t: 0, dir: s > 0 ? 0 : 180, anim };
    this.trail = new SpriteAnimator(this.lib);
    this.trail.playFromFrame("SD Trail", 0);
    h.flash.cancel();
    this.host.shake("SuperDashShake");
    this.cameraDash = true;
    h.AffectedByGravityPublic(false);
    b.vx = this.speed;
    this.damageOn = true;
    this.setGlow(false);
    this.burstGlow = 0;
    this.pulse?.emit(false);
    this.go("Dashing");
  }

  /** HeroController.CancelSuperDash ("SLOPE CANCEL"). */
  slopeCancel() {
    if (this.state === "Dashing" || this.state === "Cancelable") this.airCancel();
  }

  private airCancel() {
    const h = this.hero;
    this.go("Air Cancel");
    h.env.sfx("hero_super_dash_air_brake");
    this.flying = false;
    this.brake = new SpriteAnimator(this.lib);
    this.brake.playFromFrame("SD Break", 0);
    h.cState.superDashing = false;
    this.endTrail();
    this.host.shake("EnemyKillShake");
    h.animCtrl.playOverride("SD Air Brake", false);
    h.body.vx = Math.fround(h.body.vx * 0.9);
    h.body.vy = Math.fround(h.body.vy * 0.9);
    this.cameraDash = false;
    this.damageOn = false;
  }

  private regainControl() {
    const h = this.hero;
    this.damageOn = false;
    h.cState.superDashOnWall = h.cState.superDashing = false;
    this.go("Inactive");
    h.RegainControl();
    h.animCtrl.releaseOverride();
  }

  /** Everything the Cancel state switches off. */
  private endEffects() {
    const c = this.hero.cState;
    if (this.state !== "Inactive") this.hero.flash.cancel();
    this.stopCharge();
    this.cameraDash = this.damageOn = this.flying = false;
    c.superDashing = false;
    this.chargeFx = null;
  }

  private endTrail() {
    this.trail?.play("SD Trail End");
  }

  // ------------------------------------------------------------ rays (local to the Knight, mirrored with him)

  private ray(x: number, y: number, dx: number, dy: number, distance: number) {
    const b = this.hero.body;
    return !!this.host.world.raycast({ x: b.x + b.scaleX * x, y: b.y + y }, { x: dx * b.scaleX, y: dy }, distance, TERRAIN);
  }
  /** SD Ground 1 / 2 */
  private groundRays() {
    return this.ray(-0.214, -1.17, 0, -1, 1) || this.ray(0.236, -1.17, 0, -1, 1);
  }
  /** SD Check Top / Bot: both have to see the wall. */
  private wallRays() {
    return this.ray(0, -0.089, -1, 0, 0.75) && this.ray(0, -1.17, -1, 0, 0.75);
  }

  // ------------------------------------------------------------ combat

  hits(): SpellHitEvent[] {
    const out: SpellHitEvent[] = [], b = this.hero.body;
    if (this.damageOn) {
      out.push({
        poly: DAMAGE_BOX.map((p) => ({ x: b.x + b.scaleX * p.x, y: b.y + p.y })), damage: DAMAGE, direction: this.speed > 0 ? 0 : 180,
        attackType: AttackTypes.Generic, magnitude: 1.5, source: { x: b.x, y: b.y }, key: "SuperDash Damage",
      });
    }
    const q = this.burst;
    if (q && q.t < 0.2) {
      out.push({
        poly: BURST_POLY.map((p) => ({ x: q.x + q.s * BURST_SCALE * p.x, y: q.y + BURST_SCALE * p.y })), damage: DAMAGE, direction: q.dir,
        attackType: AttackTypes.Generic, magnitude: 2, source: { x: q.x, y: q.y }, key: "SD Burst",
      });
    }
    return out;
  }

  // ------------------------------------------------------------ effects

  private groups = new Map<string, ParticleGroup>();
  private particle(name: string) {
    let g = this.groups.get(name);
    if (!g) {
      const b = this.hero.body;
      g = this.charms.particles.spawn(KNIGHT_TREE, () => ({ x: b.x, y: b.y, z: 0.004, sx: b.scaleX }), { only: (n) => n === name, manual: true });
      this.groups.set(name, g);
    }
    return g;
  }

  private setGlow(up: boolean) {
    if (up === this.glowUp) return;
    this.glowUp = up;
    this.glowFrom = this.glow;
    this.glowT = 0;
  }

  private updateEffects(dt: number) {
    this.glowT += dt;
    const k = Math.min(1, this.glowT / (this.glowUp ? 0.8 : 0.1));
    this.glow = this.glowFrom + ((this.glowUp ? 1 : 0) - this.glowFrom) * k;
    if (this.burstGlow >= 0 && (this.burstGlow += dt) >= 0.25) this.burstGlow = -1;
    if (this.chargeFading && this.chargeFx && (this.chargeAlpha -= dt / 0.05) <= 0) this.chargeFx = null;
    if (this.burst) this.burst.t += dt;
    for (const c of this.crystals) c.update();
    for (const g of this.gens) {
      const c = g.update(dt);
      if (c) this.crystals.push(new Crystal(this.lib, c.x, c.y, c.tilt, c.scale));
    }
  }

  /** Effects parented to the Knight (and the burst), drawn just in front of him. */
  draw(v: View, hx: number, hy: number) {
    const ctx = v.ctx, lib = this.lib;
    const q = this.burst;
    if (q) lib.draw(ctx, q.anim.spriteFrame, q.x, q.y, q.s * BURST_SCALE, BURST_SCALE);
    if (!this.trail && !this.chargeFx && !this.bling && !this.brake) return;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.scale(this.hero.body.scaleX, 1);
    const a = Math.max(0, this.chargeAlpha);
    if (this.chargeFx && this.chargeWall) lib.draw(ctx, this.chargeFx.spriteFrame, 2.135, -0.37, 2, 2, a, undefined, -90 * DEG);
    else if (this.chargeFx) lib.draw(ctx, this.chargeFx.spriteFrame, 0.2414, 0.96, 2, 2, a);
    if (this.trail) lib.draw(ctx, this.trail.spriteFrame, 5.8222, -0.528, -1.5044, 1.5044);
    if (this.bling) lib.draw(ctx, this.bling.spriteFrame, 0.0579, 0.5, 2.2958, 2.2958);
    if (this.brake) lib.draw(ctx, this.brake.spriteFrame, -1.1857, -0.3663, 1.5044, 1.5044);
    ctx.restore();
  }

  drawables(hx: number, hy: number, overLayer: number): Drawable[] {
    const out = this.crystals.map((c) => c.drawable());
    const { haze_purple, haze_pink } = this.charms.art.sprites;
    // light_effect_v02 with UI/BlendModes/Screen; the sprites carry their renderer's colour
    const glow = (s: CharmSprite | undefined, scale: number, alpha: number) => {
      if (!s?.img || alpha <= 0) return;
      const z = 0.004 - 0.733, w = (s.w / s.ppu) * scale, h = (s.h / s.ppu) * scale;
      out.push({
        sortLayer: overLayer, order: 0, z,
        draw: (v) => {
          v.setDepth(z);
          v.ctx.save();
          v.ctx.globalCompositeOperation = "screen";
          v.ctx.globalAlpha = alpha;
          v.ctx.translate(hx, hy);
          v.ctx.scale(1, -1);
          v.ctx.drawImage(s.img!, -w / 2, -h / 2, w, h);
          v.ctx.restore();
        },
      });
    };
    glow(haze_purple, 12.1729, 0.528 * this.glow);
    if (this.burstGlow >= 0) glow(haze_pink, 30.8636, 1 - this.burstGlow / 0.25);
    const f = this.sharp, lib = this.spellLib;
    if (f && lib) {
      const z = 0.004 - 0.1;
      out.push({
        sortLayer: overLayer, order: 3, z,
        draw: (v) => {
          v.setDepth(z);
          lib.draw(v.ctx, f.spriteFrame, hx, hy - 0.3532, 8.8426 * this.hero.body.scaleX, 8.8425);
        },
      });
    }
    return out;
  }
}
