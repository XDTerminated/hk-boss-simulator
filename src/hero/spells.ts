// Port of the Knight's "Spell Control" FSM (reference/fsm/knight/Knight__Spell Control.json) plus the
// spell objects it drives (Fireball Top/Fireball, Q Slam, Q Fall Damage, Scr Heads, …).
// Timings, speeds, costs and damage values are the ones in the dumped FSMs / prefabs.
import { type Box, Layer, polyOverlapsBox, type Vec2 } from "../engine/physics";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { Time } from "../engine/time";
import { AttackTypes } from "../enemy/healthManager";
import type { FxInstance } from "../render/prefabFx";
import type { Drawable, View } from "../render/view";
import { KNIGHT_TREE } from "./charmAssets";
import type { ParticleGroup, Xform } from "./charmParticles";
import type { HeroController } from "./heroController";
import { KNIGHT_Z } from "../engine/audioSources";
import { ActorStates, CHARMS } from "./states";

type Poly = Vec2[];

/** A damaging child object (Hit L / Hit R / Hit U …) in its parent's local space. */
interface HitShape { pos: Vec2; scaleX: number; scaleY: number; poly: Poly; direction: number; damage?: number }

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
/** Hit L / Hit R, with each side's own "Set Damage" value (Descending Dark's right side is weaker: 30 vs 35). */
const qSlamHits = (y: number, left: number, right: number): HitShape[] => [
  { pos: { x: 0, y }, scaleX: 1, scaleY: 1, direction: 180, poly: Q_SLAM_POLY, damage: left },
  { pos: { x: 0, y }, scaleX: -1, scaleY: 1, direction: 0, poly: Q_SLAM_POLY, damage: right },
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
  /** GameObject tag seen by trigger handlers ("Nail Attack", "Hero Spell"); with `key`, a stable id of the collider. */
  tag?: string;
  key?: string;
  ignoreInvulnerable?: boolean;
  /** Events the hit target sends back to the damager (DEALT DAMAGE, HIT LANDED). */
  sendEvent?(name: string): void;
}

let nextObject = 1;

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
  /** Drawing only: world z, tk2dSprite._scale and the material alpha. */
  z = 0.004;
  sprite: [number, number] = [1, 1];
  alpha = 1;
  /** Unparented at spawn ("Unparent" in the effect's FSM): fixed in world space after the first update. */
  unparent = false;
  private placed = false;
  readonly id = nextObject++;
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
    /**
     * "Hit Box Control": activate on 1st trigger frame, deactivate on 2nd; or always-on. "untilSecondTrigger": live from
     * the start (Scr Heads: its "FSM" comes after "Hit Box Control" and its Init re-activates all children at once).
     */
    readonly hitMode: "triggers" | "untilSecondTrigger" | "always",
    readonly magnitude = 1,
  ) {
    this.anim = new SpriteAnimator(lib);
    this.anim.playFromFrame(clip, 0);
    if (hitMode !== "triggers") this.hitActive = true;
    const clipData = lib.clip(clip) as { events?: Record<string, string> };
    this.triggerFrames = Object.keys(clipData.events ?? {}).map(Number).sort((a, b) => a - b);
  }

  private triggerFrames: number[];
  private lastFrame = -1;

  update(dt: number, hero: HeroController) {
    this.anim.update(dt);
    if (this.hitMode !== "always") {
      const f = this.anim.previousFrame;
      if (f !== this.lastFrame) {
        for (const tf of this.triggerFrames) {
          if (this.lastFrame < tf && f >= tf) {
            this.triggers++;
            this.hitActive = this.hitMode === "triggers" ? this.triggers === 1 : this.triggers < 2;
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

  worldPolys(): { poly: Poly; dir: number; damage: number }[] {
    return this.hits.map((h) => ({
      // damages_enemy "direction" is used as-is (HitInstance.GetActualDirection, circleDirection false)
      dir: h.direction,
      damage: h.damage ?? this.damage,
      poly: h.poly.map((p) => ({
        x: this.x + this.scaleX * (h.pos.x + h.scaleX * p.x),
        y: this.y + this.scaleY * (h.pos.y + h.scaleY * p.y),
      })),
    }));
  }

  /** ox/oy: the Knight's drawn position minus his body's (his children move with it). */
  draw(v: View, lib: SpriteLibrary, ox: number, oy: number) {
    const k = this.follow && !this.unparent ? 1 : 0;
    v.setDepth(this.z);
    lib.draw(v.ctx, this.anim.spriteFrame, this.x + ox * k, this.y + oy * k, this.scaleX * this.sprite[0], this.scaleY * this.sprite[1], this.alpha);
  }
}

function child(o: SpellObject, scaleX: number, scaleY: number, opts: { unmirrored?: boolean; unparent?: boolean; z?: number; sprite?: [number, number]; alpha?: number } = {}) {
  o.localScaleX = scaleX;
  o.scaleX = scaleX;
  o.scaleY = scaleY;
  o.unmirrored = !!opts.unmirrored;
  o.unparent = !!opts.unparent;
  o.z = KNIGHT_Z + (opts.z ?? 0);
  o.sprite = opts.sprite ?? [1, 1];
  o.alpha = opts.alpha ?? 1;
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
    this.z = KNIGHT_Z - 0.002;
    if (!lv2) this.sprite = [1.2, 1.2];
  }

  private paused = false;
  onWallImpact?: () => void;
  /** The prefab's light, particles and wall impact (the ball itself is drawn here). */
  fx: FxInstance | null = null;
  /** Shade Soul's Shrink: scaled by (0.75, 0.25) over 0.075 s. */
  private shrink = -1;
  private ballScale: [number, number] = [1, 1];

  private part(names: string[], on: boolean) {
    for (const n of names) {
      const s = this.fx?.systems?.systems.get(n);
      if (on) s?.play();
      else s?.stopEmitting();
    }
  }
  private lightOff() {
    const l = this.fx?.part("white_light");
    if (l) l.on = false;
  }

  step(dt: number, wallAhead: (x: number, y: number, dx: number, reach: number) => boolean) {
    // Vengeful Spirit's [Pause] (NextFrameEvent) comes before its 0.45 s wait
    if (this.lv2 || this.paused) this.age = Math.fround(this.age + dt);
    this.paused = true;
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
      // the ball's renderer goes off and its Wall Impact child plays
      this.visible = false;
      this.fx?.part("Wall Impact")?.play();
      this.part(["Particle System"], false);
      this.lightOff();
      this.onWallImpact?.();
      return;
    }
    this.x += dx;
    // Fireball: Pause (1 frame) + Wait 0.45 -> Dissipate ("Ball End"); Fireball2 Spiral: Wait 0.475 -> Shrink
    if (this.age >= (this.lv2 ? 0.475 : 0.45)) {
      this.dissipating = true;
      this.hitActive = false;
      this.lightOff();
      if (this.lv2) {
        this.shrink = 0;
        this.ballScale = [this.scaleX, this.scaleY];
        this.part(["Particle System", "Particle System B", "Dribble R", "Dribble L"], false);
      } else {
        this.anim.playFromFrame("Ball End", 0);
        this.part(["Dribble R", "Dribble L"], true);
      }
    }
  }

  update(dt: number, hero: HeroController) {
    this.anim.update(dt);
    void hero;
    if (this.shrink >= 0) {
      this.shrink += dt;
      const k = Math.min(1, this.shrink / 0.075);
      this.scaleX = this.ballScale[0] * (1 - 0.25 * k);
      this.scaleY = this.ballScale[1] * (1 - 0.75 * k);
      if (k >= 1) this.done = true;
    } else if (!this.visible) {
      if (!this.fx?.part("Wall Impact")?.busy) this.done = true;
    } else if (this.dissipating && !this.anim.playing) this.done = true;
    if (this.done) this.fx?.destroy();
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
  objects: SpellObject[] = [];
  readonly fireballs: Fireball[] = [];
  /** Focus states (camera rumble). */
  focusLines = false;

  constructor(private hero: HeroController, private lib: SpriteLibrary) {}

  private get pd() {
    return this.hero.playerData;
  }

  // ------------------------------------------------------------ effects (drawing only)

  /** The Knight's drawn transform. */
  private readonly knight = (): Xform => this.hero.drawn();
  private lines: FxInstance | null = null;
  private healAnim: FxInstance | null = null;
  private dust: ParticleGroup | null = null;
  private readonly orbs = new Map<string, { g: ParticleGroup; t: number }>();

  /** ActivateGameObject of a child of Knight/Spells. */
  private spellChild(name: string) {
    this.hero.fx?.attach("Spells", this.knight, { only: [name], noParticles: true });
  }

  /** "Q Orbs", "Scr Orbs"… "Play" FSM: emission on for 0.2 s. */
  private playOrbs(name: string) {
    const fx = this.hero.fx;
    if (!fx) return;
    let o = this.orbs.get(name);
    if (!o) this.orbs.set(name, (o = { g: fx.particles.spawn(KNIGHT_TREE, this.knight, { path: "Spells", only: (n) => n === name, manual: true }), t: 0 }));
    o.t = 0.2;
    o.g.setEmission(true);
  }

  private updateOrbs(dt: number) {
    for (const o of this.orbs.values()) if (o.t > 0 && (o.t -= dt) <= 0) o.g.setEmission(false);
  }

  /** Lines Anim and the dust: on while focusing, "Focus Effect End" when it stops, off with the state machine. */
  private focusFx(what: "on" | "end" | "off") {
    const fx = this.hero.fx;
    if (!fx) return;
    if (what === "on") {
      if (!this.lines || this.lines.dead) this.lines = fx.attach("Focus Effects", this.knight, { only: ["Lines Anim"], noParticles: true, life: Infinity });
      const p = this.lines.part("Lines Anim");
      if (p?.anim && !(p.shown && p.anim.currentClip?.name === "Focus Effect")) p.play("Focus Effect");
    } else if (what === "end") {
      const p = this.lines?.part("Lines Anim");
      if (p?.shown) p.play("Focus Effect End");
    } else {
      this.lines?.destroy();
      this.lines = null;
    }
    if (what === "on") this.dust ??= fx.particles.spawn(KNIGHT_TREE, this.knight, { path: "Focus Effects" });
    for (const s of this.dust?.systems.values() ?? []) s.rate = what === "on" ? 60 : 0;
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
    this.zoomTween = null; // (the tweens stop on exit)
    if (s === "Focus Start") this.zoomBy = 3;
    else if (s === "Focus") this.zoomTween = { from: this.zoom, to: this.zoom + this.zoomBy, t: 0, time: this.timePerDrain * 100, ease: false };
    else if (s === "Focus Heal") this.zoomBy = 0;
    else if (s === "Focus Cancel" || s === "Focus Get Finish") this.zoomTween = { from: this.zoom, to: 0, t: 0, time: 0.2, ease: true };
    else if (s === "Quake Down") this.hero.env.emit("quakeCam", true);
    else if (s === "Quake Land") this.hero.env.emit("quakeCam", false);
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

  /** tk2dCamera's distance moved towards the scene by the focus (iTween on z). */
  zoom = 0;
  private zoomTween: { from: number; to: number; t: number; time: number; ease: boolean } | null = null;
  /** "Focus Camera Zoom Current": 3 until a heal completes, then 0. */
  private zoomBy = 3;

  private updateZoom(dt: number) {
    const z = this.zoomTween;
    if (!z) return;
    z.t += dt;
    const k = Math.min(1, z.t / z.time);
    this.zoom = z.from + (z.to - z.from) * (z.ease ? Math.sin((k * Math.PI) / 2) : k);
    if (k >= 1) this.zoomTween = null;
  }

  private cancelAll() {
    const h = this.hero;
    // Reset Cam Zoom
    this.zoom = 0;
    this.zoomTween = null;
    h.env.emit("quakeCam", false);
    h.charms?.onSpellsCancelled();
    h.cState.spellQuake = false;
    h.cState.focusing = false;
    h.cState.freezeCharge = false;
    this.focusLines = false;
    this.focusFx("off");
    this.healAnim?.destroy();
    this.stopDrain();
    this.slugging = false;
    h.env.loop("hero_slug_crawl", false);
    h.charms?.onFocusEnd();
    h.charms?.onHeroFocusEnd();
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
    this.updateZoom(dt);
    this.updateOrbs(dt);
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
        if (this.slug && a.cast.isPressed && !a.cast.wasReleased && this.hero.cState.onGround) this.updateSlug();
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
        if (this.t >= 0.23 || (this.slug && !anim.playing)) this.regainControl();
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
          this.spellChild("Q Flash Start"); // Q1 Effect / Q2 Effect
          this.hero.superDash?.sharpFlash();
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
        if (this.slug && this.state === "Focus") break;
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
        h.charms?.onFocusStart();
        break;
      case "Focus":
        if (this.slug) {
          // Start MP Drain → Focus S (Start MP is only read once, in Slug Speed)
          if (!this.refocusing) {
            this.startMP = this.pd.MPCharge;
            h.SetSlugHeroBox();
          }
          this.focusLines = true;
          this.focusFx("on");
          this.startDrain();
          this.slugMove(0);
          break;
        }
        this.startMP = this.pd.MPCharge;
        this.focusLines = true;
        this.focusFx("on");
        this.startDrain();
        break;
      case "Focus Heal": {
        if (!this.slug) this.graceTimer = 0;
        else {
          h.body.vx = 0;
          h.env.loop("hero_slug_crawl", false);
        }
        this.refocusing = true;
        h.flash.play("flashFocusHeal");
        this.sfx("focus_health_heal");
        this.stopDrain();
        h.animCtrl.animator.playFromFrame(this.slug ? `Slug Burst${this.slugSuffix}` : "Focus Get", 0);
        h.env.emit("shake", "EnemyKillShake");
        h.fx?.spawn("White Flash R", { x: h.body.x, y: h.body.y, z: KNIGHT_Z - 0.21 });
        if (!this.healAnim || this.healAnim.dead) this.healAnim = h.fx?.attach("Focus Effects", this.knight, { only: ["Heal Anim"], noParticles: true }) ?? null;
        h.AddHealth(this.pd.equipped(CHARMS.deepFocus) ? 2 : 1);
        break;
      }
      case "Focus Get Finish":
        this.focusOff();
        h.animCtrl.animator.play(this.slug ? "Slug Up" : "Focus Get Once");
        break;
      case "Focus Cancel":
        this.focusOff();
        // (released during Focus Start: still the plain Focus End)
        h.animCtrl.animator.play(this.slug && this.slugging ? "Slug Up" : "Focus End");
        this.slugging = false;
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
          // Q Trail / Q Trail 2 while he falls; Q Charge goes off
          const lv2 = this.spellLevel >= 2;
          this.objects = this.objects.filter((o) => o.anim.currentClip?.name !== "Quake Charge");
          const trail = lv2
            ? child(new SpellObject(this.lib, "Quake 2 Trail", [], 0, AttackTypes.Spell, { x: 0.09326, y: 1.65238 }, "triggers"), 1.45715, 1.45715, { z: -0.001 })
            : child(new SpellObject(this.lib, "Quake Dash", [], 0, AttackTypes.Spell, { x: 0.71, y: -8.2 }, "triggers"), 1.8, 2.58, { z: -0.0013, alpha: 0.716 });
          trail.cancelOnHit = true;
          this.objects.push(trail);
        }
        break;
      case "Quake Land": {
        // Q Fall Damage off, Q Slam on
        this.objects.length = 0;
        h.body.vx = h.body.vy = 0;
        this.spellChild("Q Flash Slam");
        this.playOrbs("Q Orbs");
        const lv2 = this.spellLevel >= 2;
        this.sfx(lv2 ? "hero_void_quake_impact" : "hero_quake_spell_impact");
        h.env.emit("shake", "BigShake");
        const shaman = this.pd.equipped(CHARMS.shamanStone);
        const dmgL = lv2 ? (shaman ? 50 : 35) : shaman ? 30 : 20;
        const dmgR = lv2 && !shaman ? 30 : dmgL;
        // Q Slam / Q Slam 2 "Hit Box Control": both play "Quake Blast"; hits live between its trigger frames
        const slam = child(new SpellObject(this.lib, "Quake Blast", qSlamHits(lv2 ? -0.59 : -0.17, dmgL, dmgR),
          dmgL, AttackTypes.Spell, lv2 ? { x: 0.085, y: 2.156 } : { x: 0.03, y: 0.822 }, "triggers", 2),
          lv2 ? 1.7522729 : 1.386, lv2 ? 1.7522729 : 1.386, { unmirrored: true, z: -0.0014, sprite: lv2 ? [1.64, 1.84] : [1.49, 1.48] });
        slam.cancelOnHit = !lv2; // (Q Slam 2 has no Deactivate on Hit)
        this.objects.push(slam);
        if (!lv2) {
          this.objects.push(child(new SpellObject(this.lib, "Quake 1 Pillar", [], 0, AttackTypes.Spell, { x: 0.041, y: 7.54 }, "triggers"), 4.199, 4.199, { z: -0.0013 }));
        }
        h.animCtrl.animator.play(lv2 ? "Quake Land 2" : "Quake Land");
        break;
      }
      case "Q2 Pillar": {
        const pillar = child(new SpellObject(this.lib, "Quake 2 Pillar", [], 0, AttackTypes.Spell, { x: -0.14, y: 2.61 }, "triggers"), 2.04, 3.865, { z: -0.0013 });
        this.playOrbs("Q Orbs 2");
        // Q Mega "Hit Box Control" sets the scale to its Init Scale (1.7523), not the prefab's 1.935
        const mega = child(new SpellObject(this.lib, "Quake 2 Mega", Q_MEGA_HITS, 15, AttackTypes.Spell, { x: 0.156, y: 6.22 }, "triggers", 2),
          1.7522729, 1.7522729, { unmirrored: true, z: -0.0013, sprite: [1.3, 1.64] });
        this.objects.push(pillar, mega);
        break;
      }
      case "Scream Burst": {
        const lv2 = this.spellLevel >= 2;
        h.env.emit("shake", "BigShake");
        this.takeMP();
        const shaman = this.pd.equipped(CHARMS.shamanStone);
        // Scr Heads: "Hit Box Control" (hits until Scream1's 2nd trigger frame, unmirrored scale 1.3).
        // Scr Heads 2 has no Hit Box Control: hits are live for the whole Scream2 clip and it mirrors with the Knight.
        // Both are moved to their FSM's "Init Pos".
        const heads = child(new SpellObject(this.lib, lv2 ? "Scream2" : "Scream1", lv2 ? SCR_HEADS2_HITS : SCR_HEADS_HITS,
          lv2 ? (shaman ? 30 : 20) : shaman ? 20 : 13, AttackTypes.Spell, lv2 ? { x: 0, y: 4.74 } : { x: 0, y: 2.59 }, lv2 ? "always" : "untilSecondTrigger", 1.5),
          lv2 ? 2.5203242 : 1.3, lv2 ? 2.5203242 : 1.3, { unmirrored: !lv2, z: 0.001, sprite: lv2 ? [1.54, 1.45] : [1.29, 1.51] });
        heads.cancelOnHit = true;
        // (Scr Base is only switched on by the Abyss Shriek pickup's Scream Burst 3)
        this.objects.push(heads);
        this.playOrbs("Scr Orbs");
        if (lv2) this.playOrbs("Scr Orbs 2");
        this.roarLines(h.body.x, h.body.y + (lv2 ? 3 : 2));
        h.animCtrl.animator.play(lv2 ? "Scream 2" : "Scream");
        break;
      }
      case "Scream End":
        h.animCtrl.animator.play(this.spellLevel >= 2 ? "Scream End 2" : "Scream End");
        break;
    }
  }

  /** Roar Wave Emitter Scream (No Waves): only its lines, ×6 over 0.15 s twice, then destroyed. */
  private roarLines(x: number, y: number) {
    const i = this.hero.fx?.spawn("Roar Wave Emitter Scream", { x, y, z: KNIGHT_Z }, { only: ["lines"], life: 0.3 });
    const p = i?.part("lines");
    if (!i || !p) return;
    i.onUpdate = (_, f) => {
      const a = f.age / 0.15, k = a < 1 ? 1 + 5 * a : 6 * (1 + 5 * Math.min(1, a - 1));
      p.scale = [k, k];
    };
  }

  // ---- Shape of Unn: Focus S / Focus Left / Focus Right

  private get slug() {
    return this.pd.equipped(28);
  }
  private slugDir: -1 | 0 | 1 = 0;
  private slugging = false;

  /** Anim Check: the slug wears Baldur Shell and Spore Shroom. */
  private get slugSuffix() {
    const s = (this.pd.equipped(CHARMS.baldurShell) ? "B" : "") + (this.pd.equipped(17) ? "S" : "");
    return s && ` ${s}`;
  }

  private slugMove(dir: -1 | 0 | 1) {
    const h = this.hero, quick = this.pd.equipped(CHARMS.quickFocus);
    this.slugDir = dir;
    this.slugging = true;
    h.env.loop("hero_slug_crawl", dir !== 0);
    h.body.vx = dir * (quick ? 12 : 6);
    if (!dir) {
      h.animCtrl.animator.play(`Slug Idle${this.slugSuffix}`);
      return;
    }
    // Turn Anim: the turn clip only when he faces the other way
    const turn = h.body.scaleX > 0 === dir > 0;
    h.animCtrl.animator.play(`Slug ${turn ? "Turn" : "Walk"}${this.slugSuffix}${quick ? " Quick" : ""}`);
    if (dir < 0) h.FaceLeft();
    else h.FaceRight();
  }

  private updateSlug() {
    const a = this.hero.input.actions;
    if (this.slugDir === 0) {
      if (a.right.isPressed) this.slugMove(1);
      else if (a.left.isPressed) this.slugMove(-1);
    } else if (!(this.slugDir > 0 ? a.right : a.left).isPressed) this.slugMove(0);
  }

  private focusOff() {
    const h = this.hero;
    h.charms?.onFocusEnd();
    if (this.slug) {
      h.body.vx = 0;
      h.env.loop("hero_slug_crawl", false);
      h.ResetHeroBoxSize();
    }
    h.cState.focusing = false;
    this.focusLines = false;
    this.focusFx("end");
    this.stopDrain();
    h.env.loop("focus_health_charging", false);
  }

  private graceCheck() {
    // Grace Check / First Grace Check: refund the MP spent this charge if released early
    const grace = this.refocusing ? 0.45 : 0.2;
    if (!(this.graceTimer > grace)) this.hero.SetMPCharge(this.startMP);
    this.go("Focus Cancel");
  }

  private regainControl() {
    const h = this.hero;
    h.cState.freezeCharge = false;
    this.focusLines = false;
    this.focusFx("off");
    h.charms?.onHeroFocusEnd();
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
        this.hero.charms?.onFocusCompleted();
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
    fb.onWallImpact = () => h.env.emit("shake", "AverageShake");
    const flukes = h.charms?.castFlukes(this.spellLevel, dir);
    const lv2 = this.spellLevel >= 2;
    if (!flukes) {
      this.fireballs.push(fb);
      const fx = h.fx?.create(lv2 ? "Fireball2 Spiral" : "Fireball", () => ({ x: fb.x, y: fb.y, z: fb.z, sx: fb.scaleX, sy: fb.scaleY }), { life: Infinity });
      if (fx?.parts[0]) fx.parts[0].shown = false; // the ball is drawn by the spell object
      fb.fx = fx ?? null;
    }
    // Fireball Top / Fireball2 Top at the Knight: blast, white flash, particles
    h.fx?.spawn(lv2 ? "Fireball2 Top" : "Fireball Top", { x: h.body.x, y: h.body.y, z: KNIGHT_Z }, { scale: [dir, 1], life: 2 });
    if (!flukes) this.sfx("hero_fireball");
    h.env.emit("shake", "AverageShake");
    this.go("Fireball Recoil");
  }

  private startQuake() {
    const h = this.hero;
    this.spellLevel = this.pd.quakeLevel;
    this.quakeAnticSpeed = h.cState.onGround ? 11 : 0;
    this.sfx("hero_quake_spell_prepare");
    h.env.emit("shake", "EnemyKillShake");
    h.CancelParryInvuln();
    h.RelinquishControl();
    h.AffectedByGravityPublic(false);
    h.animCtrl.playOverride("Quake Antic");
    const charge = child(new SpellObject(this.lib, "Quake Charge", [], 0, AttackTypes.Spell, { x: -0.612, y: 0.373 }, "triggers"), 3, 3, { z: -0.0013, alpha: 0.728 });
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
      o.worldPolys().forEach((w, i) => out.push({
        poly: w.poly, damage: w.damage, direction: w.dir, attackType: o.attackType, magnitude: o.magnitude, source: { x: o.x, y: o.y },
        tag: "Hero Spell", key: `spell ${o.id}/${i}`,
      }));
    }
    return out;
  }

  drawables(ox: number, oy: number): Drawable[] {
    return [...this.objects, ...this.fireballs].filter((o) => o.visible)
      .map((o) => ({ sortLayer: 0, order: 0, z: o.z, draw: (v) => o.draw(v, this.lib, ox, oy) }));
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
