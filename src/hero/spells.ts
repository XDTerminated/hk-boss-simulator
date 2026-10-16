// Port of the Knight's "Spell Control" FSM (reference/fsm/knight/Knight__Spell Control.json) plus the
// spell objects it drives (Fireball Top/Fireball, Q Slam, Q Fall Damage, Scr Heads, …).
// Timings, speeds, costs and damage values are the ones in the dumped FSMs / prefabs.
import { type Box, Layer, polyOverlapsBox, type Vec2 } from "../engine/physics";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { Time } from "../engine/time";
import { AttackTypes } from "../enemy/healthManager";
import type { View } from "../render/view";
import type { HeroController } from "./heroController";
import { ActorStates, CHARMS } from "./states";

type Poly = Vec2[];

/** A damaging child object (Hit L / Hit R / Hit U …) in its parent's local space. */
interface HitShape { pos: Vec2; scaleX: number; scaleY: number; poly: Poly; direction: number }

const SCR_HEADS_HITS: HitShape[] = [
  { pos: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, direction: 180, poly: [{ x: -2.551, y: 0.02 }, { x: -2.457, y: 1.427 }, { x: -1.151, y: 2.051 }, { x: -0.038, y: -3.106 }, { x: -2.589, y: -0.587 }] },
  { pos: { x: 0, y: 0 }, scaleX: -1, scaleY: 1, direction: 0, poly: [{ x: -2.551, y: 0.02 }, { x: -2.457, y: 1.427 }, { x: -1.151, y: 2.051 }, { x: -0.038, y: -3.106 }, { x: -2.589, y: -0.587 }] },
  { pos: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, direction: 90, poly: [{ x: -0.039, y: 2.588 }, { x: -1.158, y: 1.999 }, { x: 0.02, y: -2.479 }, { x: 1.061, y: 2.09 }] },
];
const SCR_HEADS2_HITS: HitShape[] = [
  { pos: { x: 0, y: -0.191 }, scaleX: 0.75, scaleY: 0.75, direction: 180, poly: [{ x: -2.457, y: 1.427 }, { x: -1.196, y: 2.077 }, { x: -0.127, y: -2.306 }, { x: -1.922, y: -0.516 }] },
  { pos: { x: 0, y: -0.191 }, scaleX: -0.75, scaleY: 0.75, direction: 0, poly: [{ x: -2.457, y: 1.427 }, { x: -1.196, y: 2.077 }, { x: -0.127, y: -2.306 }, { x: -1.922, y: -0.516 }] },
  { pos: { x: 0, y: -0.191 }, scaleX: 0.75, scaleY: 0.75, direction: 90, poly: [{ x: -0.08, y: 2.571 }, { x: -1.068, y: 2.078 }, { x: 0.02, y: -2.479 }, { x: 1.039, y: 2.079 }] },
];
const Q_SLAM_POLY: Poly = [{ x: -2.07, y: 0.466 }, { x: -0.003, y: 0.907 }, { x: -0.027, y: -1.504 }, { x: -5.779, y: -1.504 }, { x: -4.541, y: -0.661 }];
const Q_MEGA_POLY: Poly = [{ x: -1.551, y: 0.879 }, { x: -0.016, y: 1.586 }, { x: 0, y: -3.582 }, { x: -1.89, y: -3.622 }, { x: -2.184, y: -1.101 }];
const qSlamHits = (y: number): HitShape[] => [
  { pos: { x: 0, y }, scaleX: 1, scaleY: 1, direction: 180, poly: Q_SLAM_POLY },
  { pos: { x: 0, y }, scaleX: -1, scaleY: 1, direction: 0, poly: Q_SLAM_POLY },
];
const Q_MEGA_HITS: HitShape[] = [
  { pos: { x: 0, y: -0.55 }, scaleX: 1, scaleY: 1, direction: 180, poly: Q_MEGA_POLY },
  { pos: { x: 0, y: -0.55 }, scaleX: -1, scaleY: 1, direction: 0, poly: Q_MEGA_POLY },
];
const box2poly = (ox: number, oy: number, w: number, h: number): Poly => [
  { x: ox - w / 2, y: oy - h / 2 }, { x: ox + w / 2, y: oy - h / 2 }, { x: ox + w / 2, y: oy + h / 2 }, { x: ox - w / 2, y: oy + h / 2 },
];

export interface SpellHitEvent {
  poly: Poly;
  damage: number;
  direction: number;
  attackType: AttackTypes;
  magnitude: number;
  source: Vec2;
}

/**
 * A Knight child effect (Scr Heads, Q Slam…) or a projectile.
 * Hitboxes are live while `hitActive`; "Hit Box Control" turns them on/off on the clip's trigger frames.
 */
class SpellObject {
  anim: SpriteAnimator;
  x = 0;
  y = 0;
  scaleX = 1;
  scaleY = 1;
  vx = 0;
  done = false;
  hitActive = false;
  visible = true;
  /** Local scale; for hero children the world scale is derived from it in update(). */
  localScaleX = 1;
  /**
   * "Hit Box Control" objects set their local scale to +/-Init Scale from the hero's facing, so their world scale
   * is always positive. Other children inherit the Knight's x scale.
   */
  unmirrored = false;
  /** Unparented at spawn ("Unparent" in the effect's FSM): fixed in world space after the first update. */
  unparent = false;
  private placed = false;
  /** Removed by Cancel All / "Deactivate on Hit" when the hero is damaged. */
  cancelOnHit = false;
  private triggers = 0;

  constructor(
    lib: SpriteLibrary,
    clip: string,
    readonly hits: HitShape[],
    readonly damage: number,
    readonly attackType: AttackTypes,
    /** Follow the hero at this local offset (null = world-space projectile). */
    readonly follow: Vec2 | null,
    /** "Hit Box Control": activate on 1st trigger frame, deactivate on 2nd; or always-on. */
    readonly hitMode: "triggers" | "always",
    readonly magnitude = 1,
  ) {
    this.anim = new SpriteAnimator(lib);
    this.anim.playFromFrame(clip, 0);
    if (hitMode === "always") this.hitActive = true;
    const clipData = lib.clip(clip) as { events?: Record<string, string> };
    this.triggerFrames = Object.keys(clipData.events ?? {}).map(Number).sort((a, b) => a - b);
  }

  private triggerFrames: number[];
  private lastFrame = -1;

  update(dt: number, hero: HeroController) {
    this.anim.update(dt);
    if (this.hitMode === "triggers") {
      const f = this.anim.previousFrame;
      if (f !== this.lastFrame) {
        for (const tf of this.triggerFrames) {
          if (this.lastFrame < tf && f >= tf) {
            this.triggers++;
            this.hitActive = this.triggers === 1;
          }
        }
        this.lastFrame = f;
      }
    }
    if (this.follow && !(this.unparent && this.placed)) {
      // child of the Knight: world offset = Knight scale.x * local position (the Knight faces left at +1)
      const s = hero.body.scaleX;
      this.x = hero.body.x + this.follow.x * s;
      this.y = hero.body.y + this.follow.y;
      this.scaleX = this.unmirrored ? Math.abs(this.localScaleX) : this.localScaleX * s;
      this.placed = true;
    }
    if (!this.anim.playing && !this.anim.currentClip?.wrapMode.startsWith("Loop")) this.done = true;
  }

  worldPolys(): { poly: Poly; dir: number }[] {
    return this.hits.map((h) => ({
      // damages_enemy "direction" is used as-is (HitInstance.GetActualDirection, circleDirection false)
      dir: h.direction,
      poly: h.poly.map((p) => ({
        x: this.x + this.scaleX * (h.pos.x + h.scaleX * p.x),
        y: this.y + this.scaleY * (h.pos.y + h.scaleY * p.y),
      })),
    }));
  }

  draw(v: View, lib: SpriteLibrary) {
    if (!this.visible) return;
    lib.draw(v.ctx, this.anim.spriteFrame, this.x, this.y, this.scaleX, this.scaleY);
  }
}

function child(o: SpellObject, scaleX: number, scaleY: number, opts: { unmirrored?: boolean; unparent?: boolean } = {}) {
  o.localScaleX = scaleX;
  o.scaleX = scaleX;
  o.scaleY = scaleY;
  o.unmirrored = !!opts.unmirrored;
  o.unparent = !!opts.unparent;
  return o;
}

/** Fireball / Fireball2 Spiral (Fireball Control FSM). */
class Fireball extends SpellObject {
  age = 0;
  dissipating = false;
  readonly lv2: boolean;

  constructor(lib: SpriteLibrary, lv2: boolean, shaman: boolean, dir: 1 | -1) {
    const damage = lv2 ? (shaman ? 40 : 30) : shaman ? 20 : 15;
    const size = lv2 ? { ox: 1.1761, oy: 0.0545, w: 2.4179, h: 1.564 } : { ox: 0.5344, oy: -0.0179, w: 2.6111, h: 2.1246 };
    super(lib, lv2 ? "Ball Lv2" : "Ball", [{ pos: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, direction: dir > 0 ? 0 : 180, poly: box2poly(size.ox, size.oy, size.w, size.h) }],
      damage, AttackTypes.Spell, null, "always", 1.5);
    const base = lv2 ? 1.8 : 1;
    this.scaleX = base * (shaman ? 1.3 : 1) * dir;
    this.scaleY = base * (shaman ? 1.6 : 1);
    // Fireball Top / Fireball2 Top "Fire Speed"
    this.vx = (lv2 ? 45 : 40) * dir;
    this.lv2 = lv2;
  }

  step(dt: number, wallAhead: (x: number, y: number, dx: number, reach: number) => boolean) {
    this.age = Math.fround(this.age + dt);
    if (this.dissipating) {
      // Dissipate doesn't stop the ball: it keeps drifting through "Ball End"
      this.x += this.vx * dt;
      return;
    }
    const dx = this.vx * dt;
    // Vengeful Spirit has a Terrain Checker child (leading edge 1.078 x scale ahead); Shade Soul has none
    if (!this.lv2 && wallAhead(this.x, this.y, dx, 1.078 * Math.abs(this.scaleX))) {
      // Wall Impact
      this.vx = 0;
      this.hitActive = false;
      this.dissipating = true;
      this.anim.playFromFrame("Fireball Wall Impact", 0);
      return;
    }
    this.x += dx;
    // Fireball: Pause (1 frame) + Wait 0.45 -> Dissipate ("Ball End"); Fireball2 Spiral: Wait 0.475 -> Shrink
    if (this.age >= (this.lv2 ? 0.475 : 0.45 + 0.02)) {
      this.dissipating = true;
      this.hitActive = false;
      this.anim.playFromFrame("Ball End", 0);
    }
  }

  update(dt: number, hero: HeroController) {
    this.anim.update(dt);
    void hero;
    if (this.dissipating && !this.anim.playing) this.done = true;
  }
}

/** "focusMP_amount": focus always needs 33 soul; Spell Twister only changes "MP Cost" (spells). */
const FOCUS_MP = 33;

type State =
  | "Inactive" | "Button Down" | "Focus Start" | "Focus" | "Focus Heal" | "Focus Get Finish" | "Focus Cancel"
  | "Fireball Antic" | "Fireball Recoil" | "Quake Antic" | "Quake Down" | "Quake Land" | "Q2 Pillar"
  | "Scream Antic" | "Scream Burst" | "End Roar" | "Scream End";

export class SpellControl {
  state: State = "Inactive";
  private t = 0;
  private pressedUp = false;
  private pressedDown = false;
  private spellLevel = 1;
  private quakeAnticSpeed = 0;
  private didntHitFullHP = false;
  private refocusing = false;
  private graceTimer = 0;
  private startMP = 0;
  private timePerDrain = 0.027;
  private drainTimer = 0;
  private drained = 0;
  private qLanded = false;
  readonly objects: SpellObject[] = [];
  readonly fireballs: Fireball[] = [];
  /** Focus "Lines Anim" overlay */
  focusLines = false;

  constructor(private hero: HeroController, private lib: SpriteLibrary) {}

  private get pd() {
    return this.hero.playerData;
  }

  get mpCost() {
    return this.pd.equipped(CHARMS.spellTwister) ? 24 : 33; // Charm Effects/"Set Spell Cost"
  }

  private sfx(name: string, vol = 1) {
    this.hero.env.sfx(name, vol);
  }

  private go(s: State) {
    this.state = s;
    this.t = 0;
    this.enter(s);
  }

  // ------------------------------------------------------------ public hooks

  /**
   * Global transition HERO DAMAGED -> Reset Cam Zoom -> Cancel All (runs on every hit, casting or not).
   * Cancel All deactivates Q Slam, Q Charge and Q Fall Damage; Scr Heads / Scr Heads 2 turn themselves off
   * through their "Deactivate on Hit" FSMs.
   */
  onHeroDamaged() {
    this.hero.ResetHeroBoxSize();
    for (let i = this.objects.length - 1; i >= 0; i--) if (this.objects[i].cancelOnHit) this.objects.splice(i, 1);
    this.hero.env.loop("focus_health_charging", false);
    this.cancelAll();
  }

  private cancelAll() {
    const h = this.hero;
    h.cState.spellQuake = false;
    h.cState.focusing = false;
    h.cState.freezeCharge = false;
    this.focusLines = false;
    this.stopDrain();
    h.RegainControl();
    h.animCtrl.releaseOverride();
    h.AffectedByGravityPublic(true);
    h.ResetQuakeDamage();
    this.didntHitFullHP = false;
    this.state = "Inactive";
    this.t = 0;
  }

  // ------------------------------------------------------------ per-frame

  /** Update (after HeroController.Update). */
  update(dt: number) {
    const a = this.hero.input.actions;
    const anim = this.hero.animCtrl.animator;
    this.t = Math.fround(this.t + dt);
    this.tickDrain(dt);
    switch (this.state) {
      case "Inactive": {
        if (a.cast.wasPressed) this.go("Button Down");
        else if (a.cast.isPressed && this.didntHitFullHP && this.t === dt) this.canFocus();
        else if (a.quickCast.wasPressed) {
          this.pressedUp = a.up.isPressed;
          this.pressedDown = a.down.isPressed;
          this.canCast();
        }
        if (this.state === "Inactive") this.didntHitFullHP = false;
        break;
      }
      case "Button Down":
        if (!a.cast.isPressed) this.canCast();
        else if (this.t >= 0.25) this.canFocus();
        break;
      case "Focus Start":
        if (a.cast.wasReleased || !this.hero.cState.onGround) this.go("Focus Cancel");
        else if (this.t >= 0.25) {
          // Set Focus Speed / Deep Focus Speed
          this.timePerDrain = this.pd.equipped(CHARMS.quickFocus) ? 0.018 : 0.027;
          if (this.pd.equipped(CHARMS.deepFocus)) this.timePerDrain *= 1.65;
          this.go("Focus");
        }
        break;
      case "Focus":
        this.graceTimer = Math.fround(this.graceTimer + dt);
        if (a.cast.wasReleased || !a.cast.isPressed || !this.hero.cState.onGround) this.graceCheck();
        break;
      case "Focus Heal":
        if (this.t >= 0.2) {
          // Full HP?
          if (this.pd.health >= this.pd.maxHealth || this.pd.MPCharge < FOCUS_MP) {
            this.didntHitFullHP = false;
            this.go("Focus Get Finish");
          } else this.go("Focus");
        }
        break;
      case "Focus Get Finish":
        if (this.t >= 0.23) this.regainControl();
        break;
      case "Focus Cancel":
        if (!anim.playing) this.regainControl();
        break;
      case "Fireball Antic":
        if (!anim.playing) this.castFireball();
        break;
      case "Fireball Recoil":
        if (!anim.playing) this.spellEnd();
        break;
      case "Quake Antic":
        if (!anim.playing) {
          this.takeMP();
          this.hero.cState.spellQuake = true;
          this.sfx("hero_quake_spell_dash");
          this.go("Quake Down");
        }
        break;
      case "Quake Down":
        if (this.qLanded) this.go("Quake Land");
        break;
      case "Quake Land":
        if (this.spellLevel >= 2) {
          if (anim.previousFrame >= 7 || this.t >= 0.75) this.go("Q2 Pillar"); // "Quake Land 2" trigger frame
        } else if (!anim.playing || this.t >= 0.75) this.quakeFinish();
        break;
      case "Q2 Pillar":
        if (!anim.playing) this.quakeFinish();
        break;
      case "Scream Antic":
        if (!anim.playing) this.go("Scream Burst");
        break;
      case "Scream Burst":
        if (this.t >= 0.3) this.go("End Roar");
        break;
      case "End Roar":
        if (this.t >= 0.15) this.go("Scream End");
        break;
      case "Scream End":
        if (!anim.playing) this.spellEnd();
        break;
    }
    for (const o of this.objects) o.update(dt, this.hero);
    for (const f of this.fireballs) f.update(dt, this.hero);
    this.prune();
  }

  /** FixedUpdate: SetVelocity2d(everyFrame) actions of the active state. */
  fixedUpdate() {
    const b = this.hero.body;
    switch (this.state) {
      case "Focus Start":
      case "Focus":
      case "Focus Heal":
        b.vx = 0;
        break;
      case "Fireball Antic":
        b.vx = 0;
        b.vy = 0;
        break;
      case "Fireball Recoil":
        b.vy = 0;
        b.vx = this.hero.body.scaleX * 1 * 2; // Fireball Recoil Distance × hero scale × 2
        break;
      case "Quake Antic":
        // SetVelocity2d(y = Quake Antic Speed) then DecelerateV2(0.95), both every FixedUpdate
        b.vy = Math.fround(this.quakeAnticSpeed * Math.fround(0.95));
        b.vx = Math.fround(b.vx * Math.fround(0.95));
        break;
      case "Quake Down":
        b.vx = 0;
        b.vy = -50;
        break;
      case "Scream Burst":
        b.vx = 0;
        b.vy = 0;
        break;
    }
  }

  /** After the physics step: quake landing detection (CheckCollisionSide bottom / |vy| ≤ 0.2). */
  afterPhysics() {
    if (this.state === "Quake Down" && (this.hero.CheckTouchingGround() && this.hero.body.vy > -49 || Math.abs(this.hero.body.vy) <= 0.2)) this.qLanded = true;
  }

  stepProjectiles(dt: number, wallAhead: (x: number, y: number, dx: number, reach: number) => boolean) {
    for (const f of this.fireballs) f.step(dt, wallAhead);
  }

  private prune() {
    for (let i = this.objects.length - 1; i >= 0; i--) if (this.objects[i].done) this.objects.splice(i, 1);
    for (let i = this.fireballs.length - 1; i >= 0; i--) if (this.fireballs[i].done) this.fireballs.splice(i, 1);
  }

  // ------------------------------------------------------------ transitions

  private canFocus() {
    const h = this.hero;
    if (!h.CanFocus() || this.pd.MPCharge < FOCUS_MP) {
      this.state = "Inactive";
      return;
    }
    this.go("Focus Start");
  }

  private canCast() {
    const h = this.hero;
    if (!h.CanCast() || this.pd.MPCharge < this.mpCost) {
      this.state = "Inactive";
      return;
    }
    // Spell Choice → Has X? (falls back to fireball when the chosen spell isn't owned)
    // up: Has Scream? (else Has Fireball?); down: Has Quake? (else Has Fireball?)
    if (this.pressedUp) {
      if (this.pd.screamLevel > 0) return this.startScream();
    } else if (this.pressedDown && this.pd.quakeLevel > 0) return this.startQuake();
    if (this.pd.fireballLevel > 0) return this.startFireball();
    this.state = "Inactive";
  }

  private enter(s: State) {
    const h = this.hero;
    const a = h.input.actions;
    switch (s) {
      case "Button Down":
        this.pressedUp = a.up.isPressed;
        this.pressedDown = a.down.isPressed;
        break;
      case "Focus Start":
        this.graceTimer = 0;
        this.didntHitFullHP = true;
        this.refocusing = false;
        h.cState.freezeCharge = true;
        h.cState.focusing = true;
        h.RelinquishControl();
        h.animCtrl.playOverride(this.pd.equipped(28) ? "Slug Down" : "Focus");
        h.env.loop("focus_health_charging", true);
        break;
      case "Focus":
        this.startMP = this.pd.MPCharge;
        this.focusLines = true;
        this.startDrain();
        break;
      case "Focus Heal": {
        this.graceTimer = 0;
        this.refocusing = true;
        h.flash.play("flashFocusHeal");
        this.sfx("focus_health_heal");
        this.stopDrain();
        h.animCtrl.animator.playFromFrame("Focus Get", 0);
        h.env.emit("shake", { big: false });
        h.AddHealth(this.pd.equipped(CHARMS.deepFocus) ? 2 : 1);
        break;
      }
      case "Focus Get Finish":
        this.focusOff();
        h.animCtrl.animator.play("Focus Get Once");
        break;
      case "Focus Cancel":
        this.focusOff();
        h.animCtrl.animator.play("Focus End");
        break;
      case "Quake Down":
        this.qLanded = false;
        h.SetDamageModeFSM(1);
        h.animCtrl.animator.play(this.spellLevel >= 2 ? "Quake Fall 2" : "Quake Fall");
        {
          // Q Fall Damage: damages_enemy direction 180, magnitude 0
          const fall = new SpellObject(this.lib, "Quake Dash", [{ pos: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, direction: 180, poly: box2poly(0, -0.455, 1, 2.17) }],
            this.pd.equipped(CHARMS.shamanStone) ? 23 : 15, AttackTypes.Spell, { x: 0, y: 0 }, "always", 0);
          fall.visible = false;
          fall.cancelOnHit = true;
          this.objects.push(fall);
        }
        break;
      case "Quake Land": {
        // Q Fall Damage off, Q Slam on
        this.objects.length = 0;
        h.body.vx = h.body.vy = 0;
        const lv2 = this.spellLevel >= 2;
        this.sfx(lv2 ? "hero_void_quake_impact" : "hero_quake_spell_impact");
        h.env.emit("shake", { big: true });
        const shaman = this.pd.equipped(CHARMS.shamanStone);
        // Q Slam / Q Slam 2 "Hit Box Control": both play "Quake Blast"; hits live between its trigger frames
        const slam = child(new SpellObject(this.lib, "Quake Blast", qSlamHits(lv2 ? -0.59 : -0.17),
          lv2 ? (shaman ? 50 : 35) : shaman ? 30 : 20, AttackTypes.Spell, lv2 ? { x: 0.085, y: 2.156 } : { x: 0.03, y: 0.822 }, "triggers", 2),
          lv2 ? 1.7522729 : 1.386, lv2 ? 1.7522729 : 1.386, { unmirrored: true });
        slam.cancelOnHit = true;
        this.objects.push(slam);
        if (!lv2) {
          this.objects.push(child(new SpellObject(this.lib, "Quake 1 Pillar", [], 0, AttackTypes.Spell, { x: 0.041, y: 7.54 }, "triggers"), 4.199, 4.199));
        }
        h.animCtrl.animator.play(lv2 ? "Quake Land 2" : "Quake Land");
        break;
      }
      case "Q2 Pillar": {
        const pillar = child(new SpellObject(this.lib, "Quake 2 Pillar", [], 0, AttackTypes.Spell, { x: -0.14, y: 2.61 }, "triggers"), 2.04, 3.865);
        // Q Mega "Hit Box Control" sets the scale to its Init Scale (1.7523), not the prefab's 1.935
        const mega = child(new SpellObject(this.lib, "Quake 2 Mega", Q_MEGA_HITS, 15, AttackTypes.Spell, { x: 0.156, y: 6.22 }, "triggers", 2),
          1.7522729, 1.7522729, { unmirrored: true });
        this.objects.push(pillar, mega);
        break;
      }
      case "Scream Burst": {
        const lv2 = this.spellLevel >= 2;
        h.env.emit("shake", { big: true });
        this.takeMP();
        const shaman = this.pd.equipped(CHARMS.shamanStone);
        // Scr Heads: "Hit Box Control" (hits between Scream1's trigger frames, unmirrored scale 1.3).
        // Scr Heads 2 has no Hit Box Control: hits are live for the whole Scream2 clip and it mirrors with the Knight.
        // Both are moved to their FSM's "Init Pos".
        const heads = child(new SpellObject(this.lib, lv2 ? "Scream2" : "Scream1", lv2 ? SCR_HEADS2_HITS : SCR_HEADS_HITS,
          lv2 ? (shaman ? 30 : 20) : shaman ? 20 : 13, AttackTypes.Spell, lv2 ? { x: 0, y: 4.74 } : { x: 0, y: 2.59 }, lv2 ? "always" : "triggers", 1.5),
          lv2 ? 2.5203242 : 1.3, lv2 ? 2.5203242 : 1.3, { unmirrored: !lv2 });
        heads.cancelOnHit = true;
        // Scr Base / Scr Base 2: "Init Pos", then unparented
        const base = child(new SpellObject(this.lib, lv2 ? "Scream2 Base" : "Scream1 Base", [], 0, AttackTypes.Spell, lv2 ? { x: 0, y: 1.03 } : { x: 0, y: 0.34 }, "triggers"),
          lv2 ? 3.138 : 1.6, lv2 ? 3.138 : 1.6, { unparent: true });
        this.objects.push(base, heads);
        h.animCtrl.animator.play(lv2 ? "Scream 2" : "Scream");
        break;
      }
      case "Scream End":
        h.animCtrl.animator.play("Scream End");
        break;
    }
  }

  private focusOff() {
    const h = this.hero;
    h.ResetHeroBoxSize(); // Focus Get Finish 2 / Focus Cancel 2: SetBoxCollider2DSize(Hero Box)
    h.cState.focusing = false;
    this.focusLines = false;
    this.stopDrain();
    h.env.loop("focus_health_charging", false);
  }

  private graceCheck() {
    // Grace Check / First Grace Check: refund the MP spent this charge if released early
    const grace = this.refocusing ? 0.45 : 0.2;
    if (!(this.graceTimer > grace)) this.pd.MPCharge = this.startMP;
    this.go("Focus Cancel");
  }

  private regainControl() {
    const h = this.hero;
    h.cState.freezeCharge = false;
    this.focusLines = false;
    h.RegainControl();
    h.animCtrl.releaseOverride();
    // Back In?: keep focusing while the button is still held (unless HP was filled)
    this.state = "Inactive";
    this.t = 0;
    if (h.input.actions.cast.isPressed && this.didntHitFullHP) this.canFocus();
  }

  // ---- MP drain (HeroController.StartMPDrain / Update drain loop)

  private draining = false;

  private startDrain() {
    this.draining = true;
    this.drainTimer = 0;
    this.drained = 0;
  }

  private stopDrain() {
    this.draining = false;
  }

  private tickDrain(dt: number) {
    if (!this.draining) return;
    this.drainTimer = Math.fround(this.drainTimer + dt);
    while (this.drainTimer >= this.timePerDrain && this.draining) {
      this.drained++;
      this.drainTimer = Math.fround(this.drainTimer - this.timePerDrain);
      this.hero.TakeMP(1);
      if (this.drained === 33) {
        // "HeroCtrl-FocusCompleted" → FOCUS COMPLETED → Spore Cloud → Set HP Amount → Focus Heal
        this.go("Focus Heal");
      }
    }
  }

  private takeMP() {
    this.hero.TakeMP(this.mpCost);
  }

  // ---- spells

  private startFireball() {
    const h = this.hero;
    this.spellLevel = this.pd.fireballLevel;
    if (h.cState.wallSliding) h.FlipSprite();
    h.RelinquishControl();
    h.AffectedByGravityPublic(false);
    h.animCtrl.playOverride("Fireball Antic");
    this.go("Fireball Antic");
  }

  private castFireball() {
    const h = this.hero;
    h.animCtrl.animator.playFromFrame(this.spellLevel >= 2 ? "Fireball2 Cast" : "Fireball1 Cast", 0);
    this.takeMP();
    // Fireball Top: L or R from hero scale; spawn the ball at (±1.168, -0.543)
    const dir: 1 | -1 = h.body.scaleX < 0 ? 1 : -1;
    const shaman = this.pd.equipped(CHARMS.shamanStone);
    const fb = new Fireball(this.lib, this.spellLevel >= 2, shaman, dir);
    // Fireball Top spawns the ball at (+/-1.168, -0.543); Fireball2 Top at (+/-0.7, -0.543)
    fb.x = h.body.x + (this.spellLevel >= 2 ? 0.7 : 1.1683) * dir;
    fb.y = h.body.y - 0.5428;
    this.fireballs.push(fb);
    const blast = new SpellObject(this.lib, this.spellLevel >= 2 ? "Blast Lv2" : "Blast", [], 0, AttackTypes.Spell, null, "triggers");
    blast.x = h.body.x + 1.1683 * dir;
    blast.y = h.body.y - 0.5428;
    blast.scaleX = dir;
    this.objects.push(blast);
    this.sfx("hero_fireball");
    h.env.emit("shake", { big: false });
    this.go("Fireball Recoil");
  }

  private startQuake() {
    const h = this.hero;
    this.spellLevel = this.pd.quakeLevel;
    this.quakeAnticSpeed = h.cState.onGround ? 11 : 0;
    this.sfx("hero_quake_spell_prepare");
    h.CancelParryInvuln();
    h.RelinquishControl();
    h.AffectedByGravityPublic(false);
    h.animCtrl.playOverride("Quake Antic");
    const charge = child(new SpellObject(this.lib, "Quake Charge", [], 0, AttackTypes.Spell, { x: -0.612, y: 0.373 }, "triggers"), 3, 3);
    charge.cancelOnHit = true;
    this.objects.push(charge);
    this.go("Quake Antic");
  }

  private quakeFinish() {
    const h = this.hero;
    h.SetDamageModeFSM(0);
    h.cState.spellQuake = false;
    h.QuakeInvuln();
    this.spellEnd();
  }

  private startScream() {
    const h = this.hero;
    this.spellLevel = this.pd.screamLevel;
    h.RelinquishControl();
    this.sfx(this.spellLevel >= 2 ? "hero_void_scream_spell" : "hero_scream_spell");
    h.AffectedByGravityPublic(false);
    h.body.vx = h.body.vy = 0;
    h.animCtrl.playOverride("Scream Start");
    this.go("Scream Antic");
  }

  private spellEnd() {
    const h = this.hero;
    h.body.vx = 0;
    h.RegainControl();
    h.animCtrl.releaseOverride();
    h.body.gravityScale = 0.79;
    this.state = "Inactive";
    this.t = 0;
  }

  // ------------------------------------------------------------ combat / drawing

  /** Active spell hit shapes this physics step. */
  hits(): SpellHitEvent[] {
    const out: SpellHitEvent[] = [];
    for (const o of [...this.objects, ...this.fireballs]) {
      if (!o.hitActive || o.damage <= 0) continue;
      for (const w of o.worldPolys()) out.push({ poly: w.poly, damage: o.damage, direction: w.dir, attackType: o.attackType, magnitude: o.magnitude, source: { x: o.x, y: o.y } });
    }
    return out;
  }

  draw(v: View) {
    for (const o of this.objects) o.draw(v, this.lib);
    for (const f of this.fireballs) f.draw(v, this.lib);
  }

  drawDebug(v: View) {
    const ctx = v.ctx;
    ctx.lineWidth = 1.5 / v.ppu;
    for (const h of this.hits()) {
      ctx.beginPath();
      h.poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.strokeStyle = "#7dd3ff";
      ctx.stroke();
    }
  }

  isCasting() {
    return this.state !== "Inactive";
  }
}

export function polyHitsBox(poly: Poly, b: Box) {
  return polyOverlapsBox(poly, b);
}

export { Layer, ActorStates, Time };
