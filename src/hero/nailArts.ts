// Port of the Knight's "Nail Arts" FSM (Great Slash, Dash Slash, Cyclone Slash) and of the objects it drives:
//   Knight/Attacks/Great Slash, Dash Slash: "Control Collider" (hit window counted in FixedUpdates), "nailart_damage"
//     (nailDamage × 2.5, rounded; × 1.75 with Fury; Unbreakable Strength has no effect) and "damages_enemy"
//     (attackType Nail; knockback below).
//   Knight/Attacks/Cyclone Slash: Hits/Hit L and Hit R (nailDamage × 1.25), on until CYCLONE END.
//   Charm Effects/"Enemy Recoil Up" sets Great Slash's magnitude to 1.5 (Heavy Blow 2); Dash Slash keeps 1.5. Cyclone's
//   Control Collider [Init] puts Hit L / Hit R back to 1 every time it starts, Heavy Blow or not.
// None of them has LimitSendEvents, so repeated hits are spaced only by the enemy's own hit evasion (0.2 s).
// Charging (HeroController.Update) lives in heroController.ts.
import type { AudioPos } from "../engine/audio";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { AttackTypes, roundToInt } from "../enemy/healthManager";
import type { Drawable, View } from "../render/view";
import type { HeroController } from "./heroController";
import type { SpellHitEvent } from "./spells";
import { CHARMS } from "./states";

type Pt = { x: number; y: number };

const GREAT_POLY: Pt[] = [
  { x: -3.019, y: 0.3456 }, { x: -3.255, y: -1.6065 }, { x: -1.5724, y: -2.043 },
  { x: -0.0084, y: -1.3803 }, { x: 2.1643, y: 2.2506 }, { x: -1.103, y: 1.574 },
];
const DASH_POLY: Pt[] = [
  { x: -3.1622, y: 0.533 }, { x: -4.6547, y: 0.245 }, { x: -5.0622, y: 0.0061 }, { x: -4.2844, y: -0.4475 },
  { x: -1.6385, y: -0.8307 }, { x: 1.292, y: -0.8072 }, { x: 1.3377, y: 0.7849 },
];
const CYCLONE_POLY: Pt[] = [
  { x: -2.5968, y: 0.323 }, { x: -0.025, y: 0.6602 }, { x: -0.0163, y: -0.6716 }, { x: -2.6218, y: -0.5721 }, { x: -3.3742, y: -0.1173 },
];
/** "Control Collider" puts both slashes at Start Pos (not where the prefab has them). */
const SLASH_POS: Pt = { x: -0.68, y: 0 };
const SLASH_SCALE = 1.316208;
const CYCLONE_POS: Pt = { x: 0, y: -0.3629 };
const CYCLONE_SCALE: Pt = { x: 1.4403, y: 1.9107 };

/** Great Slash / Dash Slash object. */
class ArtSlash {
  active = false;
  collider = false;
  damage = 0;
  direction = 0;
  readonly anim: SpriteAnimator;
  private frameCount = 0;
  private phase: "Check Start" | "Enable" | "Disable" = "Check Start";

  constructor(lib: SpriteLibrary, private clip: string, readonly poly: Pt[], private onFrame: number, private offFrame: number) {
    this.anim = new SpriteAnimator(lib);
  }

  activate(direction: number, damage: number) {
    this.active = true;
    this.collider = false;
    this.direction = direction;
    this.damage = damage;
    this.anim.playFromFrame(this.clip, 0);
    this.phase = "Check Start";
    this.frameCount = 1; // IntAddV2.OnEnter
    this.compare();
  }

  deactivate() {
    this.active = this.collider = false;
  }

  /** IntAddV2 counts in FixedUpdate… */
  fixedUpdate() {
    if (this.active && this.phase !== "Disable") this.frameCount++;
  }

  /** …IntCompare reads it in Update. */
  compare() {
    if (!this.active) return;
    if (this.phase === "Check Start" && this.frameCount >= this.onFrame) {
      this.phase = "Enable";
      this.collider = true;
      this.frameCount++;
    }
    if (this.phase === "Enable" && this.frameCount >= this.offFrame) {
      this.phase = "Disable";
      this.collider = false;
    }
  }

  lateUpdate(dt: number) {
    if (!this.active) return;
    this.anim.update(dt);
    if (this.phase === "Disable" && !this.anim.playing) this.deactivate();
  }
}

type State =
  | "Inactive" | "Cyclone Start" | "Cyclone Spin" | "Cyclone Extend" | "Cyclone End"
  | "G Slash" | "Stop Move" | "Dash Slash Ready" | "Dash Slash";

export class NailArts {
  state: State = "Inactive";
  /** HeroController.nailArt_cyclone */
  cyclone = false;
  private t = 0;
  private timer = 0;
  private cycloneTimer = 0;
  private yVelocity = 0;
  private shakeDelay = 0;
  readonly great: ArtSlash;
  readonly dash: ArtSlash;
  private cycloneAnim: SpriteAnimator;
  cycloneActive = false;
  private cycloneHits = false;
  private cycloneDamage = 0;
  private sharpFlash: SpriteAnimator | null = null;
  /** The cyclone's audio player: parented to the Knight, moved 60 units away from the listener over 1 s at the end. */
  private sound: { stop(): void } | null = null;
  private soundZ = 0;
  private soundMoving = false;

  /** artChargeEffect / artChargedEffect.activeSelf, switched by HeroController.Update */
  chargeEffect = false;
  chargedEffect = false;
  private chargeAnim: SpriteAnimator;
  private chargedAnim: SpriteAnimator;
  /** Library with the "Sharp Flash" clip (set by the fight). */
  spellLib: SpriteLibrary | null = null;

  constructor(private hero: HeroController, private lib: SpriteLibrary) {
    this.chargeAnim = new SpriteAnimator(lib);
    this.chargedAnim = new SpriteAnimator(lib);
    this.great = new ArtSlash(lib, "NA Big Slash Effect", GREAT_POLY, 7, 18);
    this.dash = new ArtSlash(lib, "NA Dash Slash Effect", DASH_POLY, 0, 9);
    this.cycloneAnim = new SpriteAnimator(lib);
  }

  /** "nailart_damage": GetNailDamage × Multiplier, × 1.75 with Fury, nearest int. */
  private damage(multiplier: number) {
    return roundToInt(Math.fround(this.hero.playerData.nailDamage * multiplier * (this.hero.furyActive ? 1.75 : 1)));
  }

  private facingLeft() {
    return this.hero.body.scaleX > 0;
  }

  setChargeEffect(on: boolean) {
    if (on && !this.chargeEffect) this.chargeAnim.playFromFrame("NA Charge", 0);
    this.chargeEffect = on;
  }

  setChargedEffect(on: boolean) {
    if (on && !this.chargedEffect) this.chargedAnim.playFromFrame("NA Charged Effect", 0);
    this.chargedEffect = on;
  }

  // ------------------------------------------------------------ events

  /** HERO DAMAGED / FSM CANCEL → Cancel All. */
  cancelAll() {
    const active = this.state !== "Inactive" && this.state !== "Dash Slash Ready";
    this.cyclone = false;
    this.sound?.stop();
    this.sound = null;
    this.great.deactivate();
    this.dash.deactivate();
    this.cycloneActive = this.cycloneHits = false;
    this.state = "Inactive";
    if (active) {
      // the same event sends Spell Control to its own Cancel All, which gives control back
      this.hero.RegainControl();
      this.hero.animCtrl.releaseOverride();
    }
  }

  /** ProxyFSM "HeroCtrl-DashEnd" → DASH END. */
  onDashEnd() {
    if (this.state !== "Dash Slash Ready") return;
    const h = this.hero;
    // DSlash Start
    h.RelinquishControlNotVelocity();
    this.flash();
    // Facing? 2 → Dash Slash
    const left = this.facingLeft();
    this.go("Dash Slash");
    this.dash.activate(left ? 180 : 0, this.damage(2.5));
    h.env.sfx("hero_nail_art_great_slash");
    this.shakeDelay = 0.15;
    h.animCtrl.playOverride("NA Dash Slash", false);
    h.body.vx = left ? -20 : 20;
    h.body.vy = 0;
    this.decelerate();
  }

  // ------------------------------------------------------------ per frame

  /** Update, after HeroController.Update. */
  update(dt: number) {
    const h = this.hero, attack = h.input.actions.attack;
    this.t = Math.fround(this.t + dt);
    if (this.shakeDelay > 0 && (this.shakeDelay -= dt) <= 0) h.env.emit("shake", "EnemyKillShake");
    if (this.soundMoving) this.soundZ = Math.min(60, this.soundZ + 60 * dt);
    switch (this.state) {
      case "Inactive":
        if (attack.wasReleased) this.canNailArt();
        break;
      case "Cyclone Start":
        if (attack.wasPressed) {
          // Hover Start → Cyclone Start
          h.body.vy = Math.max(-4, h.body.vy);
          this.cycloneStart();
        }
        break;
      case "Cyclone Spin":
        if (this.tickCyclone(dt)) this.cycloneEnd();
        else if (attack.wasPressed) {
          this.go("Cyclone Extend");
          this.yVelocity = h.body.vy = Math.max(-4, h.body.vy);
          h.ResetHardLandingTimer();
          this.timer = Math.fround(this.timer - 0.3);
          h.animCtrl.playOverride("NA Cyclone", false);
          if (this.tickCyclone(dt)) this.cycloneEnd();
        }
        break;
      case "Cyclone Extend":
        this.yVelocity = Math.max(-4, h.body.vy);
        if (this.tickCyclone(dt)) this.cycloneEnd();
        else if (this.t >= 0.25) this.spin(dt);
        break;
      case "G Slash":
        if (this.t >= 0.075) this.go("Stop Move");
        break;
    }
    this.great.compare();
    this.dash.compare();
  }

  /** SetVelocity2d (everyFrame) / DecelerateXY of the active state, and the collider frame counters. */
  fixedUpdate() {
    const b = this.hero.body;
    if (this.state === "G Slash" || this.state === "Stop Move") b.vx = b.vy = 0;
    else if (this.state === "Dash Slash") {
      b.vy = 0;
      this.decelerate();
    } else if (this.state === "Cyclone Extend") b.vy = this.yVelocity;
    this.great.fixedUpdate();
    this.dash.fixedUpdate();
  }

  /** LateUpdate, after the Knight's animator: animation-complete events. */
  lateUpdate(dt: number) {
    const h = this.hero;
    this.great.lateUpdate(dt);
    this.dash.lateUpdate(dt);
    if (this.cycloneActive) {
      this.cycloneAnim.update(dt);
      if (!this.cycloneHits && !this.cycloneAnim.playing) this.cycloneActive = false;
    }
    if (this.chargeEffect) this.chargeAnim.update(dt);
    if (this.chargedEffect) this.chargedAnim.update(dt);
    if (this.sharpFlash) {
      this.sharpFlash.update(dt);
      if (!this.sharpFlash.playing) this.sharpFlash = null;
    }
    if (h.animCtrl.animator.playing) return;
    switch (this.state) {
      case "Cyclone Start": // Activate Slash → Play Audio → Cyclone Spin
        this.cycloneActive = this.cycloneHits = true;
        this.cycloneDamage = this.damage(1.25);
        this.cycloneAnim.playFromFrame("Cyclone Effect", 0);
        h.env.emit("shake", "EnemyKillShake");
        this.startSound();
        this.spin(dt);
        break;
      case "Cyclone End":
        this.cyclone = false;
        this.regainControl();
        break;
      case "Stop Move":
        h.ResetHardLandingTimer();
        this.regainControl();
        break;
      case "G Slash":
        this.go("Stop Move");
        break;
      case "Dash Slash":
        h.ResetHardLandingTimer();
        h.body.vx = h.body.vy = 0;
        this.regainControl();
        break;
    }
  }

  // ------------------------------------------------------------ states

  private go(s: State) {
    this.state = s;
    this.t = 0;
  }

  private canNailArt() {
    const h = this.hero, pd = h.playerData;
    const dashing = h.cState.dashing;
    if (!h.CanNailArt()) return;
    if (dashing) {
      if (pd.hasUpwardSlash) this.go("Dash Slash Ready"); // Has Dash?
      return;
    }
    if (h.cState.wallSliding) h.FlipSprite();
    h.RelinquishControlNotVelocity();
    // Move Choice, then Has Cyclone? / Has G Slash?: an art the Knight lacks falls back to the other one
    const a = h.input.actions;
    const wantCyclone = a.down.isPressed || a.up.isPressed;
    if (!pd.hasCyclone && !pd.hasDashSlash) return this.regainControl();
    this.flash();
    if (wantCyclone ? pd.hasCyclone : !pd.hasDashSlash) this.cycloneStart();
    else {
      const left = this.facingLeft();
      this.go("G Slash");
      h.env.sfx("hero_nail_art_great_slash");
      this.great.activate(left ? 180 : 0, this.damage(2.5));
      this.shakeDelay = 0.15;
      h.animCtrl.playOverride("NA Big Slash", false);
      h.body.vx = h.body.vy = 0;
    }
  }

  private cycloneStart() {
    this.go("Cyclone Start");
    this.cyclone = true;
    this.hero.animCtrl.playOverride("NA Cyclone Start", false);
    this.cycloneTimer = this.timer = 0;
  }

  private spin(dt: number) {
    this.go("Cyclone Spin");
    this.hero.animCtrl.playOverride("NA Cyclone", false);
    if (this.tickCyclone(dt)) this.cycloneEnd();
  }

  /** FloatAdd (per second) on both timers; true once either runs out. */
  private tickCyclone(dt: number) {
    this.timer = Math.fround(this.timer + dt);
    this.cycloneTimer = Math.fround(this.cycloneTimer + dt);
    return this.timer >= Math.fround(0.45) || this.cycloneTimer >= Math.fround(1.2);
  }

  private cycloneEnd() {
    this.go("Cyclone End");
    this.soundMoving = true;
    // CYCLONE END → Deactivate Hit
    this.cycloneHits = false;
    this.cycloneAnim.playFromFrame("Cyclone Effect End", 0);
    this.hero.animCtrl.playOverride("NA Cyclone End", false);
  }

  private regainControl() {
    this.hero.RegainControl();
    this.hero.animCtrl.releaseOverride();
    this.go("Inactive");
  }

  private decelerate() {
    const b = this.hero.body;
    b.vx = Math.fround(b.vx * 0.75);
    if (Math.abs(b.vx) < 0.001) b.vx = 0;
  }

  /** SD Sharp Flash */
  private flash() {
    if (!this.spellLib) return;
    this.sharpFlash = new SpriteAnimator(this.spellLib);
    this.sharpFlash.playFromFrame("Sharp Flash", 0);
  }

  private startSound() {
    this.soundZ = 0;
    this.soundMoving = false;
    const b = this.hero.body;
    const at = { get x() { return b.x; }, get y() { return b.y; } } as { x: number; y: number; z?: number };
    Object.defineProperty(at, "z", { get: () => this.soundZ });
    this.sound = this.hero.env.sfxAt("hero_nail_art_cyclone_slash_long", at as AudioPos);
  }

  // ------------------------------------------------------------ combat / drawing

  hits(): SpellHitEvent[] {
    const out: SpellHitEvent[] = [];
    const h = this.hero.body;
    const heavy = this.hero.playerData.equipped(CHARMS.heavyBlow);
    for (const s of [this.great, this.dash]) {
      if (!s.collider || s.damage <= 0) continue;
      const source = { x: h.x + h.scaleX * SLASH_POS.x, y: h.y + SLASH_POS.y };
      out.push({
        poly: s.poly.map((p) => ({ x: source.x + h.scaleX * SLASH_SCALE * p.x, y: source.y + SLASH_SCALE * p.y })),
        damage: s.damage, direction: s.direction, attackType: AttackTypes.Nail,
        magnitude: s === this.great && heavy ? 2 : 1.5, source, tag: "Nail Attack", key: s === this.great ? "Great Slash" : "Dash Slash",
      });
    }
    if (this.cycloneHits) {
      // "Hits" undoes the Knight's mirroring: Hit L is always on the left (180°), Hit R on the right (0°)
      const source = { x: h.x, y: h.y + CYCLONE_POS.y };
      for (const side of [1, -1]) {
        out.push({
          poly: CYCLONE_POLY.map((p) => ({ x: source.x + side * CYCLONE_SCALE.x * p.x, y: source.y + CYCLONE_SCALE.y * p.y })),
          damage: this.cycloneDamage, direction: side > 0 ? 180 : 0, attackType: AttackTypes.Nail,
          magnitude: 1, source, tag: "Nail Attack", key: side > 0 ? "Cyclone Hit L" : "Cyclone Hit R",
        });
      }
    }
    return out;
  }

  drawDebug(ctx: CanvasRenderingContext2D) {
    ctx.strokeStyle = "#ff3c3c";
    for (const h of this.hits()) {
      ctx.beginPath();
      h.poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
    }
  }

  /** Slash and charge effects, at the Knight's interpolated position. */
  draw(v: View, hx: number, hy: number) {
    const s = this.hero.body.scaleX;
    if (this.chargedEffect) this.lib.draw(v.ctx, this.chargedAnim.spriteFrame, hx, hy - 0.4904, 1.5044 * s, 1.5044, 0.791);
    if (this.chargeEffect) this.lib.draw(v.ctx, this.chargeAnim.spriteFrame, hx + 0.0579 * s, hy + 0.5, 1.5044 * s, 1.5044);
    for (const a of [this.great, this.dash]) {
      if (a.active) this.lib.draw(v.ctx, a.anim.spriteFrame, hx + s * SLASH_POS.x, hy + SLASH_POS.y, s * SLASH_SCALE, SLASH_SCALE);
    }
    if (this.cycloneActive) this.lib.draw(v.ctx, this.cycloneAnim.spriteFrame, hx, hy + CYCLONE_POS.y, s * CYCLONE_SCALE.x, CYCLONE_SCALE.y);
  }

  /** SD Sharp Flash: sorting layer "Over", order 3. */
  drawables(hx: number, hy: number, overLayer: number): Drawable[] {
    const f = this.sharpFlash, lib = this.spellLib;
    if (!f || !lib) return [];
    const z = 0.004 - 0.1;
    return [{
      sortLayer: overLayer, order: 3, z,
      draw: (v) => {
        v.setDepth(z);
        lib.draw(v.ctx, f.spriteFrame, hx, hy - 0.3532, 8.8426 * this.hero.body.scaleX, 8.8425);
      },
    }];
  }
}
