// Port of HeroController.cs (Hollow Knight 1.5.12620), movement + nail subset.
// Method and field names follow the original so the decompiled source in
// reference/decompiled/HeroController.cs can be read side by side.
// Audio, particles, vibration, scene transitions, spells, damage and focus are not ported yet.

import { type Coroutine, type CoroutineHandle, type CoroutineRunner, waitSeconds } from "../engine/coroutine";
import type { AudioPos } from "../engine/audio";
import type { Input } from "../engine/input";
import { Body, type Collider, type ContactEvent, FIXED_DT, Layer, layerMask, type Vec2, type World } from "../engine/physics";
import type { SpriteLibrary } from "../engine/tk2d";
import { SpriteFlash } from "../engine/spriteFlash";
import { Time } from "../engine/time";
import type { PrefabFx } from "../render/prefabFx";
import type { View } from "../render/view";
import { HC, HERO_BOX, INVUL_PULSE, KNIGHT_BODY, SLASHES } from "./constants";
import type { CharmEffects } from "./charms";
import type { Xform } from "./charmParticles";
import { KNIGHT_Z } from "../engine/audioSources";
import { HeroAnimationController } from "./heroAnimation";
import type { DreamNail } from "./dreamNail";
import { NailArts } from "./nailArts";
import type { SuperDash } from "./superDash";
import { NailSlash } from "./nailSlash";
import { PlayerData } from "./playerData";
import type { SpellControl } from "./spells";
import { ActorStates, CHARMS } from "./states";

export { ActorStates, CHARMS };

export enum CollisionSide { top, left, right, bottom }
enum AttackDirection { normal, upward, downward }

const TERRAIN = layerMask(Layer.TERRAIN); // 256
const EPSILON = 1.401298e-45; // Mathf.Epsilon

export class HeroControllerStates {
  facingRight = false;
  onGround = false;
  jumping = false;
  wallJumping = false;
  doubleJumping = false;
  dashing = false;
  backDashing = false;
  shadowDashing = false;
  falling = false;
  wallSliding = false;
  touchingWall = false;
  touchingNonSlider = false;
  attacking = false;
  altAttack = false;
  upAttacking = false;
  downAttacking = false;
  bouncing = false;
  shroomBouncing = false;
  recoilingRight = false;
  recoilingLeft = false;
  recoiling = false;
  lookingUp = false;
  lookingDown = false;
  lookingUpAnim = false;
  lookingDownAnim = false;
  willHardLand = false;
  wasOnGround = false;
  preventDash = false;
  dashCooldown = false;
  casting = false;
  castRecoiling = false;
  focusing = false;
  spellQuake = false;
  nailCharging = false;
  freezeCharge = false;
  superDashing = false;
  superDashOnWall = false;
  recoilFrozen = false;
  invulnerable = false;
  dead = false;
  hazardDeath = false;
  inWalkZone = false;
}

enum DamageMode { FULL_DAMAGE, HAZARD_ONLY, NO_DAMAGE }

/** What the hero needs from the game around it. */
export interface HeroEnv {
  world: World;
  input: Input;
  co: CoroutineRunner;
  /** GameManager.FreezeMoment(rampDown, wait, rampUp, targetSpeed) */
  freezeMoment(down: number, wait: number, up: number, target: number): Coroutine;
  sfx(name: string, volume?: number): void;
  /** One-shot on a spawned audio player that follows `at` (read live). */
  sfxAt(name: string, at: AudioPos): { stop(): void } | null;
  /** Looping AudioSource on the Knight (footsteps, wall slide, falling). */
  loop(name: string, playing: boolean): void;
  emit(event: HeroEvent, data?: unknown): void;
}

/** HeroAudioController / Knight AudioSources → exported clip names. */
export const HERO_SOUNDS = {
  JUMP: "hero_jump",
  WALLJUMP: "hero_wall_jump",
  DASH: "hero_dash",
  SHADOW_DASH: "hero_shade_dash_1",
  SHARP_SHADOW: "hero_shade_dash_2",
  DOUBLE_JUMP: "hero_wings",
  MANTIS_CLAW: "hero_mantis_claw",
  SOFT_LANDING: "hero_land_soft",
  HARD_LANDING: "hero_land_hard mono test",
  TAKE_HIT: "hero_damage_less_harsh",
  FOOTSTEPS_RUN: "hero_run_footsteps_stone",
  FOOTSTEPS_WALK: "hero_walk_footsteps_stone",
  WALLSLIDE: "hero_wall_slide",
  FALLING: "hero_falling",
  SLASH: "sword_3",
  ALT_SLASH: "sword_4",
  DOWN_SLASH: "sword_2",
  NAIL_ART_CHARGE: "hero_nail_art_charge_initiate",
  NAIL_ART_READY: "hero_nail_art_charge_loop",
} as const;

export type HeroEvent = "damaged" | "healed" | "death" | "soul" | "landHard" | "shake" | "thunk" | "artCharged" | "quakeCam"
  | "jump" | "wallJump" | "doubleJump" | "softLand" | "dash" | "leaveGround" | "damageEffect" | "hazardDeath";

interface Thunk { dir: AttackDirection; timer: number; hit: boolean }

export class HeroController {
  readonly cState = new HeroControllerStates();
  readonly playerData = new PlayerData();
  readonly body: Body;
  readonly animCtrl: HeroAnimationController;
  readonly slashes: Record<keyof typeof SLASHES, NailSlash>;
  readonly flash = new SpriteFlash();
  /** Effect prefabs (null without exported art); nothing in them affects the fight. */
  fx: PrefabFx | null = null;
  /** His transform as it is drawn (the fight interpolates it between physics steps). */
  drawn: () => Xform = () => ({ x: this.body.x, y: this.body.y, z: KNIGHT_Z, sx: this.body.scaleX, sy: 1 });
  /** HeroAudioController is playing the run footsteps (run effect). */
  footsteps = false;
  private fallTrailGenerated = false;

  hero_state = ActorStates.idle;
  prev_hero_state = ActorStates.idle;

  move_input = 0;
  vertical_input = 0;
  acceptingInput = true;
  controlReqlinquished = false;

  private jump_steps = 0;
  private jumped_steps = 0;
  private doubleJump_steps = 0;
  private dash_timer = 0;
  private attack_time = 0;
  private attack_cooldown = 0;
  private nailChargeTimer = 0;
  private altAttackTime = -Infinity;
  private lookDelayTimer = 0;
  private bounceTimer = 0;
  private hardLandingTimer = 0;
  private dashLandingTimer = 0;
  private recoilSteps = 0;
  private landingBufferSteps = 0;
  private dashQueueSteps = 0;
  private dashQueuing = false;
  private shadowDashTimer = 0;
  dashCooldownTimer = 0;
  private wallLockSteps = 0;
  private attackDuration: number = HC.ATTACK_DURATION;
  private prevGravityScale: number = HC.DEFAULT_GRAVITY;
  private hardLanded = false;
  private jumpQueueSteps = 0;
  private jumpQueuing = false;
  private doubleJumpQueueSteps = 0;
  private doubleJumpQueuing = false;
  private jumpReleaseQueueSteps = 0;
  private jumpReleaseQueuing = false;
  private readonly jumpReleaseQueueingEnabled = false; // never assigned in the game
  private attackQueueSteps = 0;
  private attackQueuing = false;
  touchingWallL = false;
  touchingWallR = false;
  wallSlidingL = false;
  wallSlidingR = false;
  private airDashed = false;
  dashingDown = false;
  private wallSlashing = false;
  private doubleJumped = false;
  private wallJumpedR = false;
  private wallJumpedL = false;
  wallLocked = false;
  private currentWalljumpSpeed = 0;
  private walljumpSpeedDecel = 0;
  private wallUnstickSteps = 0;
  private recoilLarge = false;
  private ledgeBufferSteps = 0;
  private headBumpSteps = 0;
  fallTimer = 0;
  private current_velocity: Vec2 = { x: 0, y: 0 };
  private slashComponent: NailSlash | null = null;
  private thunks: Thunk[] = [];
  private newThunks: Thunk[] = [];
  /** Time.timeSinceLevelLoad */
  private time = 0;
  /** Time.deltaTime of the current Update(). */
  private frameDt = 0;

  // damage
  private damageMode = DamageMode.FULL_DAMAGE;
  private recoilTimer = 0;
  private recoilVector: Vec2 = { x: 0, y: 0 };
  private invulnerableFreezeDuration = 0;
  private invulnerableDuration = 0;
  private hazardInvulnRoutine: CoroutineHandle | null = null;
  parryInvulnTimer = 0;
  /** InvulnerablePulse state */
  private pulsing = false;
  private pulseReverse = false;
  private pulseLerp = 0;
  /** HeroBox: hit buffered from a hazardType 0 source, applied in LateUpdate */
  private bufferedHit: { source: Collider; side: CollisionSide; amount: number; hazard: number } | null = null;
  takeNoDamage = false;
  private readonly world: World;
  readonly input: Input;
  /** Spell Control FSM port (set by the fight once the spell effects are loaded). */
  spells: SpellControl | null = null;
  /** Charm Effects and the objects they spawn (set by the fight). */
  charms: CharmEffects | null = null;
  /** Superdash and Dream Nail FSM ports (set by the fight). */
  superDash: SuperDash | null = null;
  /** What the HUD's GeoCounter is told: geo added since it last looked, and the death's TO ZERO. */
  readonly geoEvents = { serial: 0, pending: 0, toZero: false };

  AddGeo(amount: number) {
    this.playerData.geo += amount;
    this.geoEvents.pending += amount;
    this.geoEvents.serial++;
  }

  /** HeroController.CancelHeroJump */
  CancelHeroJump() {
    if (!this.cState.jumping) return;
    this.CancelJump();
    this.CancelDoubleJump();
    if (this.body.vy > 0) this.body.vy = 0;
  }

  dreamNail: DreamNail | null = null;
  /** What RegainControl goes straight into. */
  startWithWallslide = false;
  startWithDash = false;
  startWithAttack = false;
  /** Nail Arts FSM port. */
  readonly nailArts: NailArts;

  constructor(readonly env: HeroEnv, lib: SpriteLibrary) {
    this.world = env.world;
    this.input = env.input;
    this.body = new Body(KNIGHT_BODY.colliderOffset, KNIGHT_BODY.colliderSize, KNIGHT_BODY.edgeRadius);
    this.body.gravityScale = KNIGHT_BODY.gravityScale;
    this.animCtrl = new HeroAnimationController(this, lib);
    this.slashes = {
      Slash: new NailSlash(SLASHES.Slash, lib, this),
      AltSlash: new NailSlash(SLASHES.AltSlash, lib, this),
      DownSlash: new NailSlash(SLASHES.DownSlash, lib, this),
      UpSlash: new NailSlash(SLASHES.UpSlash, lib, this),
      WallSlash: new NailSlash(SLASHES.WallSlash, lib, this),
    };
    this.nailArts = new NailArts(this, lib);
  }

  get levelTime() {
    return this.time;
  }

  get vel() {
    return { x: this.body.vx, y: this.body.vy };
  }

  /** Place the hero standing on the ground (SetStartingMotionState). */
  spawn(x: number, groundY: number, faceRight = true) {
    const b = this.body;
    b.x = x;
    b.y = groundY - (b.offset.y - b.size.y / 2 - b.edgeRadius) + 0.01;
    b.prevX = b.x;
    b.prevY = b.y;
    b.vx = b.vy = 0;
    this.resetMotion();
    if (faceRight) this.FaceRight();
    else this.FaceLeft();
    this.animCtrl.syncFacing();
    if (this.CheckTouchingGround()) {
      this.cState.onGround = true;
      this.SetState(ActorStates.grounded);
    } else {
      this.cState.onGround = false;
      this.SetState(ActorStates.airborne);
    }
  }

  // ---------------------------------------------------------------- Update

  update(dt: number) {
    this.time += dt;
    this.frameDt = dt;
    const cState = this.cState;
    const actions = this.input.actions;
    this.current_velocity = this.vel;
    this.FallCheck(dt);
    this.FailSafeChecks(dt);
    this.furyUpdate();
    this.vesselDrainUpdate(dt);

    if (this.hero_state === ActorStates.dash_landing) {
      this.dashLandingTimer = Math.fround(this.dashLandingTimer + dt);
      if (this.dashLandingTimer > HC.DOWN_DASH_TIME) this.BackOnGround();
    }
    if (this.hero_state === ActorStates.hard_landing) {
      this.hardLandingTimer = Math.fround(this.hardLandingTimer + dt);
      if (this.hardLandingTimer > HC.HARD_LANDING_TIME) {
        this.SetState(ActorStates.grounded);
        this.BackOnGround();
      }
    } else if (this.hero_state === ActorStates.no_input) {
      if (cState.recoiling) {
        const dur = this.playerData.equipped(CHARMS.stalwartShell) ? HC.RECOIL_DURATION_STAL : HC.RECOIL_DURATION;
        if (this.recoilTimer < dur) {
          this.recoilTimer = Math.fround(this.recoilTimer + dt);
        } else {
          this.CancelDamageRecoil();
          if ((this.prev_hero_state === ActorStates.idle || this.prev_hero_state === ActorStates.running) && !this.CheckTouchingGround()) {
            cState.onGround = false;
            this.SetState(ActorStates.airborne);
          } else {
            this.SetState(ActorStates.previous);
          }
          this.charms?.onRecoilEnd(); // fsm_thornCounter "THORN COUNTER"
        }
      }
    } else {
      this.LookForInput();
      if (cState.recoiling) {
        cState.recoiling = false;
        this.AffectedByGravity(true);
      }
      if (cState.attacking && !cState.dashing) {
        this.attack_time = Math.fround(this.attack_time + dt);
        if (this.attack_time >= this.attackDuration) {
          this.ResetAttacks();
          this.animCtrl.StopAttack();
        }
      }
      if (cState.bouncing) {
        if (this.bounceTimer < HC.BOUNCE_TIME) {
          this.bounceTimer = Math.fround(this.bounceTimer + dt);
        } else {
          this.CancelBounce();
          this.body.vy = 0;
        }
      }
      if (cState.shroomBouncing && this.current_velocity.y <= 0) cState.shroomBouncing = false;
      if (this.hero_state === ActorStates.idle) {
        if (!this.controlReqlinquished) {
          // the right stick (rs_up / rs_down) looks at once
          const rsUp = !!this.input.rsUp, rsDown = !!this.input.rsDown, still = !cState.jumping && !cState.dashing;
          if (actions.up.isPressed || rsUp) {
            cState.lookingDown = false;
            cState.lookingDownAnim = false;
            if (this.lookDelayTimer >= HC.LOOK_DELAY || (rsUp && still)) cState.lookingUp = true;
            else this.lookDelayTimer = Math.fround(this.lookDelayTimer + dt);
            cState.lookingUpAnim = this.lookDelayTimer >= HC.LOOK_ANIM_DELAY || rsUp;
          } else if (actions.down.isPressed || rsDown) {
            cState.lookingUp = false;
            cState.lookingUpAnim = false;
            if (this.lookDelayTimer >= HC.LOOK_DELAY || (rsDown && still)) cState.lookingDown = true;
            else this.lookDelayTimer = Math.fround(this.lookDelayTimer + dt);
            cState.lookingDownAnim = this.lookDelayTimer >= HC.LOOK_ANIM_DELAY || rsDown;
          } else {
            this.ResetLook();
          }
        }
      }
    }
    this.LookForQueueInput();

    if (cState.wallSliding) {
      this.airDashed = false;
      this.doubleJumped = false;
      if (cState.onGround) {
        this.FlipSprite();
        this.CancelWallsliding();
      }
      if (!cState.touchingWall) {
        this.FlipSprite();
        this.CancelWallsliding();
      }
      if (!this.CanWallSlide()) this.CancelWallsliding();
    }
    if (this.wallSlashing && !cState.wallSliding) this.CancelAttack();
    if (this.attack_cooldown > 0) this.attack_cooldown = Math.fround(this.attack_cooldown - dt);
    if (this.dashCooldownTimer > 0) this.dashCooldownTimer = Math.fround(this.dashCooldownTimer - dt);
    if (this.shadowDashTimer > 0) {
      this.shadowDashTimer = Math.fround(this.shadowDashTimer - dt);
      if (this.shadowDashTimer <= 0) this.flash.play("flashShadowRecharge");
    }
    this.updateNailCharge(dt);
    if (this.parryInvulnTimer > 0) this.parryInvulnTimer = Math.fround(this.parryInvulnTimer - dt);
    this.updatePulse(dt);
    this.flash.update(dt);
    // HeroAudioController loops
    const running = this.hero_state === ActorStates.running && !cState.dashing && !cState.backDashing && !this.controlReqlinquished;
    this.footsteps = running;
    this.env.loop(HERO_SOUNDS.FOOTSTEPS_RUN, running);
    // the wall-slide loop starts once wallslideClipTimer passes WALLSLIDE_CLIP_DELAY (0.1 s)
    if (cState.wallSliding && !this.playingWallslideClip) {
      if (this.wallslideClipTimer <= HC.WALLSLIDE_CLIP_DELAY) this.wallslideClipTimer = Math.fround(this.wallslideClipTimer + dt);
      else {
        this.wallslideClipTimer = 0;
        this.playingWallslideClip = true;
      }
    }
    if (!cState.wallSliding) {
      this.playingWallslideClip = false;
      this.wallslideClipTimer = 0;
    }
    this.env.loop(HERO_SOUNDS.WALLSLIDE, this.playingWallslideClip);
    this.env.loop(HERO_SOUNDS.FALLING, cState.willHardLand && !cState.onGround);
    if (cState.wallSliding && !this.playedMantisClawClip) {
      this.env.sfx(HERO_SOUNDS.MANTIS_CLAW);
      this.playedMantisClawClip = true;
    } else if (!cState.wallSliding) this.playedMantisClawClip = false;
  }

  private playedMantisClawClip = false;

  // ------------------------------------------------------- nail art charging

  get nailChargeTime() {
    return this.playerData.equipped(CHARMS.nailmastersGlory) ? HC.NAIL_CHARGE_TIME_CHARM : HC.NAIL_CHARGE_TIME_DEFAULT;
  }

  /** Set when the game is unpaused: letting go of attack while paused drops the charge. */
  unpaused = false;

  private updateNailCharge(dt: number) {
    const cState = this.cState, arts = this.nailArts, time = this.nailChargeTime;
    const pressed = this.input.actions.attack.isPressed;
    if (this.unpaused && !pressed) this.cancelNailCharge();
    this.unpaused = false;
    if (pressed && this.CanNailCharge()) {
      cState.nailCharging = true;
      this.nailChargeTimer = Math.fround(this.nailChargeTimer + dt);
    } else if (cState.nailCharging || this.nailChargeTimer !== 0) {
      arts.setChargeEffect(false);
      cState.nailCharging = false;
    }
    if (cState.nailCharging && this.nailChargeTimer > 0.5 && !arts.chargeEffect && this.nailChargeTimer < time) arts.setChargeEffect(true);
    if (arts.chargeEffect && (!cState.nailCharging || this.nailChargeTimer > time)) arts.setChargeEffect(false);
    if (!arts.chargedEffect && this.nailChargeTimer >= time) {
      arts.setChargedEffect(true);
      this.env.emit("artCharged"); // artChargedFlash.SetActive(true)
      this.env.emit("shake", "EnemyKillShake");
      this.env.sfx("hero_nail_art_charge_complete");
      cState.nailCharging = true;
    }
    if (arts.chargedEffect && (this.nailChargeTimer < time || !cState.nailCharging)) arts.setChargedEffect(false);
    this.env.loop(HERO_SOUNDS.NAIL_ART_CHARGE, arts.chargeEffect);
    this.env.loop(HERO_SOUNDS.NAIL_ART_READY, arts.chargedEffect);
  }

  private cancelNailCharge() {
    this.cState.nailCharging = false;
    this.nailChargeTimer = 0;
  }

  private CanNailCharge() {
    const c = this.cState;
    return !c.attacking && !this.controlReqlinquished && !c.recoiling && !c.recoilingLeft && !c.recoilingRight && this.playerData.hasNailArt;
  }

  /** Called by the Nail Arts FSM when attack is released; uses the charge up either way. */
  CanNailArt() {
    const c = this.cState;
    const ok = this.hero_state !== ActorStates.no_input && !c.attacking && !c.hazardDeath && this.nailChargeTimer >= this.nailChargeTime;
    this.nailChargeTimer = 0;
    return ok;
  }

  /** Effects attached to the hero (spells, focus), drawn with the Knight. */
  drawEffects(_view: View, _ox: number, _oy: number) {}

  /** Extra debug shapes (spell hitboxes). */
  drawDebug(_view: View, _ox: number, _oy: number) {}

  /** HeroBox.LateUpdate: buffered (hazardType 0) hits land here. */
  lateUpdate() {
    if (this.bufferedHit) {
      const h = this.bufferedHit;
      this.bufferedHit = null;
      this.TakeDamage(h.source, h.side, h.amount, h.hazard);
    }
  }

  /** Coroutines that `yield return null` resume after every Update(). */
  runCoroutines(dt: number) {
    this.thunks = this.thunks.filter((t) => this.stepThunk(t, dt)).concat(this.newThunks);
    this.newThunks = [];
  }

  // ----------------------------------------------------------- FixedUpdate

  fixedUpdate() {
    const cState = this.cState;
    const b = this.body;
    const actions = this.input.actions;
    if (cState.recoilingLeft || cState.recoilingRight) {
      if (this.recoilSteps <= HC.RECOIL_HOR_STEPS) this.recoilSteps++;
      else this.CancelRecoilHorizontal();
    }
    if (cState.dead) {
      b.vx = b.vy = 0;
    }
    if (this.hero_state === ActorStates.hard_landing || this.hero_state === ActorStates.dash_landing) {
      this.resetMotion();
    } else if (this.hero_state === ActorStates.no_input) {
      if (cState.recoiling) {
        this.AffectedByGravity(false);
        b.vx = this.recoilVector.x;
        b.vy = this.recoilVector.y;
      }
    } else {
      if (this.hero_state === ActorStates.running) {
        if (this.move_input > 0) {
          if (this.CheckForBump(CollisionSide.right)) b.vy = HC.BUMP_VELOCITY;
        } else if (this.move_input < 0 && this.CheckForBump(CollisionSide.left)) {
          b.vy = HC.BUMP_VELOCITY;
        }
      }
      if (!cState.backDashing && !cState.dashing) {
        this.Move(this.move_input);
        if ((!cState.attacking || !(this.attack_time < HC.ATTACK_RECOVERY_TIME)) && !cState.wallSliding && !this.wallLocked) {
          if (this.move_input > 0 && !cState.facingRight) {
            this.FlipSprite();
            this.CancelAttack();
          } else if (this.move_input < 0 && cState.facingRight) {
            this.FlipSprite();
            this.CancelAttack();
          }
        }
        if (cState.recoilingLeft) {
          const num = this.recoilLarge ? HC.RECOIL_HOR_VELOCITY_LONG : HC.RECOIL_HOR_VELOCITY;
          b.vx = b.vx > -num ? -num : b.vx - num;
        }
        if (cState.recoilingRight) {
          const num = this.recoilLarge ? HC.RECOIL_HOR_VELOCITY_LONG : HC.RECOIL_HOR_VELOCITY;
          b.vx = b.vx < num ? num : b.vx + num;
        }
      }
      if ((cState.lookingUp || cState.lookingDown) && Math.abs(this.move_input) > 0.6) this.ResetLook();
      if (cState.jumping) this.Jump();
      if (cState.doubleJumping) this.DoubleJump();
      if (cState.dashing) this.Dash();
      if (cState.bouncing) b.vy = HC.BOUNCE_VELOCITY;
      if (this.wallLocked) {
        if (this.wallJumpedR) b.vx = this.currentWalljumpSpeed;
        else if (this.wallJumpedL) b.vx = -this.currentWalljumpSpeed;
        this.wallLockSteps++;
        if (this.wallLockSteps > HC.WJLOCK_STEPS_LONG) this.wallLocked = false;
        this.currentWalljumpSpeed -= this.walljumpSpeedDecel;
      }
      if (cState.wallSliding) {
        if (this.wallSlidingL && actions.right.isPressed) this.wallUnstickSteps++;
        else if (this.wallSlidingR && actions.left.isPressed) this.wallUnstickSteps++;
        else this.wallUnstickSteps = 0;
        if (this.wallUnstickSteps >= HC.WALL_STICKY_STEPS) this.CancelWallsliding();
        if (this.wallSlidingL) {
          if (!this.CheckStillTouchingWall(CollisionSide.left)) {
            this.FlipSprite();
            this.CancelWallsliding();
          }
        } else if (this.wallSlidingR && !this.CheckStillTouchingWall(CollisionSide.right)) {
          this.FlipSprite();
          this.CancelWallsliding();
        }
      }
    }
    if (b.vy < -HC.MAX_FALL_VELOCITY && !this.controlReqlinquished && !cState.shadowDashing && !cState.spellQuake) b.vy = -HC.MAX_FALL_VELOCITY;
    if (this.jumpQueuing) this.jumpQueueSteps++;
    if (this.doubleJumpQueuing) this.doubleJumpQueueSteps++;
    if (this.dashQueuing) this.dashQueueSteps++;
    if (this.attackQueuing) this.attackQueueSteps++;
    if (cState.wallSliding) {
      if (b.vy > HC.WALLSLIDE_SPEED) {
        b.vy -= HC.WALLSLIDE_DECEL;
        if (b.vy < HC.WALLSLIDE_SPEED) b.vy = HC.WALLSLIDE_SPEED;
      }
      if (b.vy < HC.WALLSLIDE_SPEED) {
        b.vy += HC.WALLSLIDE_DECEL;
        if (b.vy < HC.WALLSLIDE_SPEED) b.vy = HC.WALLSLIDE_SPEED;
      }
    }
    if (this.nailArts.cyclone) {
      const r = actions.right.isPressed, l = actions.left.isPressed;
      b.vx = r && !l ? HC.CYCLONE_HORIZONTAL_SPEED : l && !r ? -HC.CYCLONE_HORIZONTAL_SPEED : 0;
    }
    if (this.landingBufferSteps > 0) this.landingBufferSteps--;
    if (this.ledgeBufferSteps > 0) this.ledgeBufferSteps--;
    if (this.headBumpSteps > 0) this.headBumpSteps--;
    if (this.jumpReleaseQueueSteps > 0) this.jumpReleaseQueueSteps--;
    cState.wasOnGround = cState.onGround;
  }

  /** Physics step + collision callbacks for this fixed tick. */
  physicsStep() {
    const { enter, stay, exit } = this.body.step(this.world, FIXED_DT);
    for (const c of enter) this.OnCollisionEnter2D(c);
    for (const c of stay) this.OnCollisionStay2D(c);
    for (const c of exit) this.OnCollisionExit2D(c);
  }

  // ----------------------------------------------------------- movement

  private Move(move_direction: number) {
    const cState = this.cState;
    if (cState.onGround) this.SetState(ActorStates.grounded);
    if (this.acceptingInput && !cState.wallSliding) {
      const pd = this.playerData;
      let speed: number = HC.RUN_SPEED;
      if (cState.inWalkZone) speed = HC.WALK_SPEED;
      else if (pd.equipped(CHARMS.sprintmaster) && cState.onGround && pd.equipped(CHARMS.dashmaster)) speed = HC.RUN_SPEED_CH_COMBO;
      else if (pd.equipped(CHARMS.sprintmaster) && cState.onGround) speed = HC.RUN_SPEED_CH;
      this.body.vx = move_direction * speed;
    }
  }

  private Jump() {
    if (this.jump_steps <= HC.JUMP_STEPS) {
      this.body.vy = HC.JUMP_SPEED;
      this.jump_steps++;
      this.jumped_steps++;
      this.ledgeBufferSteps = 0;
    } else {
      this.CancelJump();
    }
  }

  private DoubleJump() {
    if (this.doubleJump_steps <= HC.DOUBLE_JUMP_STEPS) {
      if (this.doubleJump_steps > 3) this.body.vy = Math.fround(HC.JUMP_SPEED * 1.1);
      this.doubleJump_steps++;
    } else {
      this.CancelDoubleJump();
    }
    if (this.cState.onGround) this.CancelDoubleJump();
  }

  private Dash() {
    const cState = this.cState;
    const b = this.body;
    this.AffectedByGravity(false);
    this.ResetHardLandingTimer();
    if (this.dash_timer > HC.DASH_TIME) {
      this.FinishedDashing();
      return;
    }
    const num = this.playerData.equipped(CHARMS.sharpShadow) && cState.shadowDashing ? HC.DASH_SPEED_SHARP : HC.DASH_SPEED;
    if (this.dashingDown) {
      b.vx = 0;
      b.vy = -num;
    } else if (cState.facingRight) {
      b.vx = num;
      b.vy = this.CheckForBump(CollisionSide.right) ? (cState.onGround ? HC.BUMP_VELOCITY : HC.BUMP_VELOCITY_DASH) : 0;
    } else {
      b.vx = -num;
      b.vy = this.CheckForBump(CollisionSide.left) ? (cState.onGround ? HC.BUMP_VELOCITY : HC.BUMP_VELOCITY_DASH) : 0;
    }
    this.dash_timer = Math.fround(this.dash_timer + FIXED_DT);
  }

  // ------------------------------------------------------------- input

  private FilterInput() {
    this.move_input = this.move_input > 0.3 ? 1 : this.move_input < -0.3 ? -1 : 0;
    this.vertical_input = this.vertical_input > 0.5 ? 1 : this.vertical_input < -0.5 ? -1 : 0;
  }

  private LookForInput() {
    if (!this.acceptingInput) return;
    const cState = this.cState;
    const a = this.input.actions;
    this.move_input = this.input.moveX;
    this.vertical_input = this.input.moveY;
    this.FilterInput();
    if (this.playerData.hasWalljump && this.CanWallSlide() && !cState.attacking) {
      if (this.touchingWallL && a.left.isPressed && !cState.wallSliding) {
        this.airDashed = false;
        this.doubleJumped = false;
        cState.wallSliding = true;
        cState.willHardLand = false;
        this.wallSlidingL = true;
        this.wallSlidingR = false;
        this.FaceLeft();
      }
      if (this.touchingWallR && a.right.isPressed && !cState.wallSliding) {
        this.airDashed = false;
        this.doubleJumped = false;
        cState.wallSliding = true;
        cState.willHardLand = false;
        this.wallSlidingL = false;
        this.wallSlidingR = true;
        this.FaceRight();
      }
    }
    if (cState.wallSliding && a.down.wasPressed) {
      this.CancelWallsliding();
      this.FlipSprite();
    }
    if (this.wallLocked && this.wallJumpedL && a.right.isPressed && this.wallLockSteps >= HC.WJLOCK_STEPS_SHORT) this.wallLocked = false;
    if (this.wallLocked && this.wallJumpedR && a.left.isPressed && this.wallLockSteps >= HC.WJLOCK_STEPS_SHORT) this.wallLocked = false;
    if (a.jump.wasReleased && this.jumpReleaseQueueingEnabled) {
      this.jumpReleaseQueueSteps = HC.JUMP_RELEASE_QUEUE_STEPS;
      this.jumpReleaseQueuing = true;
    }
    if (!a.jump.isPressed) this.JumpReleased();
    if (!a.dash.isPressed) {
      if (cState.preventDash && !cState.dashCooldown) cState.preventDash = false;
      this.dashQueuing = false;
    }
    if (!a.attack.isPressed) this.attackQueuing = false;
  }

  private LookForQueueInput() {
    if (!this.acceptingInput) return;
    const a = this.input.actions;
    if (a.jump.wasPressed) {
      if (this.CanWallJump()) this.DoWallJump();
      else if (this.CanJump()) this.HeroJump();
      else if (this.CanDoubleJump()) this.DoDoubleJump();
      else {
        this.jumpQueueSteps = 0;
        this.jumpQueuing = true;
        this.doubleJumpQueueSteps = 0;
        this.doubleJumpQueuing = true;
      }
    }
    if (a.dash.wasPressed) {
      if (this.CanDash()) this.HeroDash();
      else {
        this.dashQueueSteps = 0;
        this.dashQueuing = true;
      }
    }
    if (a.attack.wasPressed) {
      if (this.CanAttack()) this.DoAttack();
      else {
        this.attackQueueSteps = 0;
        this.attackQueuing = true;
      }
    }
    if (a.jump.isPressed) {
      if (this.jumpQueueSteps <= HC.JUMP_QUEUE_STEPS && this.CanJump() && this.jumpQueuing) {
        this.HeroJump();
      } else if (this.doubleJumpQueueSteps <= HC.DOUBLE_JUMP_QUEUE_STEPS && this.CanDoubleJump() && this.doubleJumpQueuing) {
        if (this.cState.onGround) this.HeroJump();
        else this.DoDoubleJump();
      }
    }
    if (a.dash.isPressed && this.dashQueueSteps <= HC.DASH_QUEUE_STEPS && this.CanDash() && this.dashQueuing) this.HeroDash();
    if (a.attack.isPressed && this.attackQueueSteps <= HC.ATTACK_QUEUE_STEPS && this.CanAttack() && this.attackQueuing) this.DoAttack();
  }

  private HeroJump() {
    this.env.emit("jump");
    this.env.sfx(HERO_SOUNDS.JUMP);
    this.ResetLook();
    this.cState.recoiling = false;
    this.cState.jumping = true;
    this.jumpQueueSteps = 0;
    this.jumped_steps = 0;
    this.doubleJumpQueuing = false;
  }

  private DoWallJump() {
    this.env.emit("wallJump");
    const cState = this.cState;
    if (this.touchingWallL) {
      this.FaceRight();
      this.wallJumpedR = true;
      this.wallJumpedL = false;
    } else if (this.touchingWallR) {
      this.FaceLeft();
      this.wallJumpedR = false;
      this.wallJumpedL = true;
    }
    this.env.sfx(HERO_SOUNDS.WALLJUMP);
    this.CancelWallsliding();
    cState.touchingWall = false;
    this.touchingWallL = false;
    this.touchingWallR = false;
    this.airDashed = false;
    this.doubleJumped = false;
    this.currentWalljumpSpeed = HC.WJ_KICKOFF_SPEED;
    this.walljumpSpeedDecel = Math.fround((HC.WJ_KICKOFF_SPEED - HC.RUN_SPEED) / HC.WJLOCK_STEPS_LONG);
    cState.jumping = true;
    this.wallLockSteps = 0;
    this.wallLocked = true;
    this.jumpQueueSteps = 0;
    this.jumped_steps = 0;
  }

  private DoDoubleJump() {
    this.env.emit("doubleJump");
    this.env.sfx(HERO_SOUNDS.DOUBLE_JUMP);
    this.ResetLook();
    this.cState.jumping = false;
    this.cState.doubleJumping = true;
    this.doubleJump_steps = 0;
    this.doubleJumped = true;
  }

  private DoHardLanding() {
    this.AffectedByGravity(true);
    this.move_input = 0;
    this.vertical_input = 0;
    this.SetState(ActorStates.hard_landing);
    this.CancelAttack();
    this.hardLanded = true;
    this.env.sfx(HERO_SOUNDS.HARD_LANDING);
    this.env.emit("landHard");
  }

  private DoAttack() {
    this.ResetLook();
    this.cState.recoiling = false;
    this.attack_cooldown = this.playerData.equipped(CHARMS.quickSlash) ? HC.ATTACK_COOLDOWN_TIME_CH : HC.ATTACK_COOLDOWN_TIME;
    let dir = AttackDirection.normal;
    if (this.vertical_input > EPSILON) dir = AttackDirection.upward;
    else if (this.vertical_input < -EPSILON && this.hero_state !== ActorStates.idle && this.hero_state !== ActorStates.running) dir = AttackDirection.downward;
    this.Attack(dir);
    this.StartThunk(dir);
  }

  private Attack(attackDir: AttackDirection) {
    const cState = this.cState;
    const pd = this.playerData;
    if (this.time - this.altAttackTime > HC.ALT_ATTACK_RESET) cState.altAttack = false;
    cState.attacking = true;
    this.attackDuration = pd.equipped(CHARMS.quickSlash) ? HC.ATTACK_DURATION_CH : HC.ATTACK_DURATION;
    let slash: NailSlash;
    if (cState.wallSliding) {
      this.wallSlashing = true;
      slash = this.slashes.WallSlash;
    } else {
      this.wallSlashing = false;
      if (attackDir === AttackDirection.normal) {
        if (!cState.altAttack) {
          slash = this.slashes.Slash;
          cState.altAttack = true;
        } else {
          slash = this.slashes.AltSlash;
          cState.altAttack = false;
        }
      } else if (attackDir === AttackDirection.upward) {
        slash = this.slashes.UpSlash;
        cState.upAttacking = true;
      } else {
        slash = this.slashes.DownSlash;
        cState.downAttacking = true;
      }
    }
    let direction: number;
    if (cState.wallSliding) direction = cState.facingRight ? 180 : 0;
    else if (attackDir === AttackDirection.normal) direction = cState.facingRight ? 0 : 180;
    else direction = attackDir === AttackDirection.upward ? 90 : 270;
    this.altAttackTime = this.time;
    slash.longnail = pd.equipped(CHARMS.longnail);
    slash.mantis = pd.equipped(CHARMS.markOfPride);
    this.slashComponent = slash;
    slash.startSlash(direction);
    this.charms?.onAttack(attackDir === AttackDirection.upward ? "up" : attackDir === AttackDirection.downward ? "down" : "normal", cState.wallSliding);
  }

  private HeroDash() {
    const cState = this.cState;
    const a = this.input.actions;
    const pd = this.playerData;
    if (!cState.onGround) this.airDashed = true;
    this.ResetAttacksDash();
    this.CancelBounce();
    this.env.sfx(HERO_SOUNDS.DASH);
    this.ResetLook();
    cState.recoiling = false;
    if (cState.wallSliding) this.FlipSprite();
    else if (a.right.isPressed) this.FaceRight();
    else if (a.left.isPressed) this.FaceLeft();
    cState.dashing = true;
    this.dashQueueSteps = 0;
    this.dashingDown = a.down.isPressed && !cState.onGround && pd.equipped(CHARMS.dashmaster) && !a.left.isPressed && !a.right.isPressed;
    this.dashCooldownTimer = pd.equipped(CHARMS.dashmaster) ? HC.DASH_COOLDOWN_CH : HC.DASH_COOLDOWN;
    if (pd.hasShadowDash && this.shadowDashTimer <= 0) {
      this.shadowDashTimer = HC.SHADOW_DASH_COOLDOWN;
      cState.shadowDashing = true;
      this.sharpShadowActive = pd.equipped(CHARMS.sharpShadow); // sharpShadowPrefab.SetActive
      this.env.sfx(pd.equipped(CHARMS.sharpShadow) ? HERO_SOUNDS.SHARP_SHADOW : HERO_SOUNDS.SHADOW_DASH);
    }
    this.env.emit("dash");
  }

  get shadowDashReady() {
    return this.playerData.hasShadowDash && this.shadowDashTimer <= 0;
  }

  // ------------------------------------------------------- FSM-facing API

  RelinquishControl() {
    if (!this.controlReqlinquished && !this.cState.dead) {
      this.move_input = 0;
      this.vertical_input = 0;
      this.resetMotion();
      this.acceptingInput = false;
      this.controlReqlinquished = true;
      this.ResetLook();
      this.ResetAttacks();
      this.touchingWallL = false;
      this.touchingWallR = false;
    }
  }

  /** As RelinquishControl, but the Knight keeps his velocity. */
  RelinquishControlNotVelocity() {
    if (this.controlReqlinquished) return;
    this.prev_hero_state = ActorStates.idle;
    this.move_input = 0;
    this.vertical_input = 0;
    this.resetMotionNotVelocity();
    this.SetState(ActorStates.no_input);
    this.acceptingInput = false;
    this.controlReqlinquished = true;
    this.ResetLook();
    this.ResetAttacks();
    this.touchingWallL = false;
    this.touchingWallR = false;
  }

  RegainControl() {
    this.doubleJumpQueuing = false;
    this.acceptingInput = true;
    this.hero_state = ActorStates.idle;
    if (!this.controlReqlinquished || this.cState.dead) return;
    this.AffectedByGravity(true);
    // SetStartingMotionState
    this.move_input = this.input.moveX;
    this.cState.touchingWall = false;
    if (this.CheckTouchingGround()) {
      this.cState.onGround = true;
      this.SetState(ActorStates.grounded);
      this.ResetAirMoves();
    } else {
      this.cState.onGround = false;
      this.SetState(ActorStates.airborne);
    }
    this.animCtrl.UpdateState(this.hero_state);
    this.controlReqlinquished = false;
    if (this.startWithWallslide) {
      this.startWithWallslide = false;
      this.cState.wallSliding = true;
      this.cState.willHardLand = false;
      this.cState.touchingWall = true;
      this.airDashed = false;
      if (this.body.scaleX < 0) this.wallSlidingR = this.touchingWallR = true;
      else this.wallSlidingL = this.touchingWallL = true;
    } else if (this.startWithDash) {
      this.HeroDash();
      this.doubleJumpQueuing = false;
      this.startWithDash = false;
    } else if (this.startWithAttack) {
      this.DoAttack();
      this.doubleJumpQueuing = false;
      this.startWithAttack = false;
    } else {
      this.cState.touchingWall = false;
      this.touchingWallL = false;
      this.touchingWallR = false;
    }
  }

  CanSuperDash() {
    const c = this.cState;
    return this.hero_state !== ActorStates.no_input && !c.dashing && !c.hazardDeath && !c.backDashing &&
      (!c.attacking || !(this.attack_time < HC.ATTACK_RECOVERY_TIME)) && !this.controlReqlinquished && !c.recoilFrozen && !c.recoiling &&
      this.playerData.hasSuperDash && (c.onGround || c.wallSliding);
  }

  CanDreamNail() {
    const c = this.cState;
    return this.hero_state !== ActorStates.no_input && !c.dashing && !c.backDashing &&
      (!c.attacking || !(this.attack_time < HC.ATTACK_RECOVERY_TIME)) && !this.controlReqlinquished && !c.hazardDeath &&
      this.body.vy > -0.1 && !c.recoilFrozen && !c.recoiling && this.playerData.hasDreamNail && c.onGround;
  }

  CanCast() {
    const c = this.cState;
    return !c.dashing && this.hero_state !== ActorStates.no_input && !c.backDashing &&
      (!c.attacking || !(this.attack_time < HC.ATTACK_RECOVERY_TIME)) && !c.recoiling && !c.recoilFrozen && !c.hazardDeath && this.acceptingInput;
  }

  CanFocus() {
    const c = this.cState;
    return this.hero_state !== ActorStates.no_input && !c.dashing && !c.backDashing &&
      (!c.attacking || !(this.attack_time < HC.ATTACK_RECOVERY_TIME)) && !c.recoiling && c.onGround && !c.recoilFrozen && !c.hazardDeath && this.acceptingInput;
  }

  /** What HeroController tells the HUD's Soul Orb and Vessels (read by ui/hudSoul.ts). */
  readonly soulEvents: string[] = [];
  soulEvent(e: string) {
    if (this.soulEvents.length > 256) this.soulEvents.splice(0, 128); // no HUD (tests)
    this.soulEvents.push(e);
  }

  /** SetMPCharge: the focus gives back what it drained. */
  SetMPCharge(amount: number) {
    this.playerData.MPCharge = amount;
    this.soulEvent("MP SET");
  }

  TakeMP(amount: number) {
    if (this.playerData.MPCharge > 0) {
      this.playerData.TakeMP(amount);
      this.soulEvent(amount > 1 ? "MP LOSE" : "MP DRAIN");
      // Soul Orb Control: MP DRAIN (focus drain) / MP LOSE -> Check Eyes 2 both send MP DRAIN to the Vessels
      this.vesselDrain = { state: "Drain Pause", t: 0 };
    }
    this.env.emit("soul");
  }

  /** HUD "Vessels/Vessel Drain" FSM: 1 s after soul is spent, reserve soul flows into the orb 1 MP per frame. */
  private vesselDrain: { state: "Idle" | "Drain Pause" | "Drain"; t: number } = { state: "Idle", t: 0 };

  get vesselDraining() {
    return this.vesselDrain.state === "Drain";
  }

  private vesselDrainUpdate(dt: number) {
    const v = this.vesselDrain;
    if (v.state === "Drain Pause") {
      v.t = Math.fround(v.t + dt);
      if (v.t < 1) return;
      v.state = "Drain";
    }
    if (v.state !== "Drain") return;
    const pd = this.playerData;
    if (pd.MPReserve <= 0 || pd.MPCharge >= pd.maxMP) {
      v.state = "Idle";
      return;
    }
    pd.AddMPCharge(1); // AddMPChargeSpa(1)
    this.soulEvent("MP GAIN SPA");
    pd.TakeReserveMP(1);
    this.soulEvent("MP RESERVE DOWN");
    this.env.emit("soul");
  }

  AffectedByGravityPublic(on: boolean) {
    this.AffectedByGravity(on);
  }

  SetDamageModeFSM(t: number) {
    this.damageMode = t === 1 ? DamageMode.HAZARD_ONLY : t === 2 ? DamageMode.NO_DAMAGE : DamageMode.FULL_DAMAGE;
  }

  ResetQuakeDamage() {
    if (this.damageMode === DamageMode.HAZARD_ONLY) this.damageMode = DamageMode.FULL_DAMAGE;
  }

  QuakeInvuln() {
    this.parryInvulnTimer = HC.INVUL_TIME_QUAKE;
  }

  CancelParryInvuln() {
    this.parryInvulnTimer = 0;
  }

  // ------------------------------------------------------------ damage

  heroBoxInactive = false;

  /** HeroBox trigger (child of the Knight, layer 20). */
  /** Hero Box size; Spell Control's SetBoxCollider2DSize(height 1.1875, offsetY -0.703125) changes it after a hit or focus. */
  /** Counts Baldur Shell blocks; FsmWorld runs the shield's Pusher for each one. */
  blockerPushSerial = 0;

  private heroBox = { offset: { ...HERO_BOX.offset }, size: { ...HERO_BOX.size } };

  ResetHeroBoxSize() {
    this.heroBox.size.y = 1.1875;
    this.heroBox.offset.y = -0.703125;
  }

  /** Shape of Unn: the slug's Hero Box. */
  SetSlugHeroBox() {
    this.heroBox.size.y = 0.6125;
    this.heroBox.offset.y = -0.9906;
  }

  heroBoxBounds() {
    const b = this.body;
    const cx = b.x + this.heroBox.offset.x * b.scaleX, cy = b.y + this.heroBox.offset.y;
    return { x0: cx - this.heroBox.size.x / 2, y0: cy - this.heroBox.size.y / 2, x1: cx + this.heroBox.size.x / 2, y1: cy + this.heroBox.size.y / 2 };
  }

  /** HeroBox.CheckForDamage — called from OnTriggerEnter2D/Stay2D with an overlapping damager. */
  CheckForDamage(other: Collider, otherX: number) {
    if (this.heroBoxInactive || !other.damage) return;
    const d = other.damage;
    const side = otherX > this.body.x ? CollisionSide.right : CollisionSide.left;
    if (d.viaFsm) {
      // "damages_hero" PlayMakerFSM path: immediate
      this.TakeDamage(other, side, d.amount, d.hazardType);
      return;
    }
    if (this.cState.shadowDashing && d.shadowDashHazard) return;
    if (d.hazardType === 0) this.bufferedHit = { source: other, side, amount: d.amount, hazard: d.hazardType };
    else this.TakeDamage(other, side, d.amount, d.hazardType);
  }

  private CanTakeDamage() {
    const c = this.cState;
    return this.damageMode !== DamageMode.NO_DAMAGE && !c.invulnerable && !c.recoiling && !c.dead && !c.hazardDeath;
  }

  TakeDamage(_go: Collider | null, damageSide: CollisionSide, damageAmount: number, hazardType: number) {
    const cState = this.cState;
    const pd = this.playerData;
    let spawnDamageEffect = true;
    if (damageAmount <= 0) return;
    if (!this.CanTakeDamage()) {
      // spikes hurt an invulnerable Knight too
      if (!cState.invulnerable || cState.hazardDeath || cState.dead || hazardType !== 2) return;
      const health = pd.health, blue = pd.healthBlue;
      if (!this.takeNoDamage) pd.TakeHealth(pd.overcharmed ? damageAmount * 2 : damageAmount);
      this.charms?.onDamaged(damageAmount, pd.health < health, pd.healthBlue < blue);
      this.heroDamagedFsms();
      this.env.emit("damaged", { amount: damageAmount, double: damageAmount > 1 });
      if (pd.health === 0) this.env.co.start(this.Die(), this);
      else {
        this.env.sfx(HERO_SOUNDS.TAKE_HIT);
        this.DieFromHazard();
      }
      return;
    }
    if ((this.damageMode === DamageMode.HAZARD_ONLY && hazardType === 1) || (cState.shadowDashing && hazardType === 1) ||
      (this.parryInvulnTimer > 0 && hazardType === 1)) {
      return;
    }
    const carefree = hazardType === 1 && !!this.charms?.tryCarefree();
    if (carefree) {
      damageAmount = 0;
      spawnDamageEffect = false;
    }
    if (pd.equipped(5) && pd.blockerHits > 0 && hazardType === 1 && cState.focusing && !carefree) {
      // Baldur Shell blocks the hit while focusing ("HeroCtrl-TookBlockerHit" → ProxyFSM Blocker Hit → Damaged)
      pd.blockerHits--;
      this.env.emit("damaged", { blocked: true });
      this.env.sfx("hero_blocker_charm_block");
      this.blockerPushSerial++; // Blocker Shield "Control" activates its Pusher
      spawnDamageEffect = false;
      damageAmount = 0;
      this.charms?.onBlockerHit();
    }
    // ProxyFSM "Damaged": HERO DAMAGED → Spell Control (Reset Cam Zoom → Cancel All) and Charm Effects (Fury)
    this.heroDamagedFsms();
    this.CancelAttack();
    if (cState.wallSliding) cState.wallSliding = false;
    if (cState.touchingWall) cState.touchingWall = false;
    if (cState.recoilingLeft || cState.recoilingRight) this.CancelRecoilHorizontal();
    if (cState.bouncing || cState.shroomBouncing) {
      this.CancelBounce();
      this.body.vy = 0;
    }
    if (!carefree) this.env.sfx(HERO_SOUNDS.TAKE_HIT);
    const health = pd.health, blue = pd.healthBlue;
    if (!this.takeNoDamage) pd.TakeHealth(pd.overcharmed ? damageAmount * 2 : damageAmount);
    this.charms?.onDamaged(damageAmount, pd.health < health, pd.healthBlue < blue);
    if (pd.equipped(3) && damageAmount > 0) this.AddMPCharge(pd.equipped(35) ? HC.GRUB_SOUL_MP_COMBO : HC.GRUB_SOUL_MP);
    this.cancelNailCharge();
    if (damageAmount > 0) this.env.emit("damaged", { amount: damageAmount, double: damageAmount > 1 });
    if (pd.health === 0) {
      this.env.co.start(this.Die(), this);
      return;
    }
    if (hazardType === 2) this.DieFromHazard();
    else this.env.co.start(this.StartRecoil(damageSide, spawnDamageEffect, damageAmount > 1), this);
  }

  /** HERO DAMAGED, as the Knight's own FSMs take it. */
  private heroDamagedFsms() {
    this.spells?.onHeroDamaged();
    this.nailArts.cancelAll();
    this.startWithWallslide = this.startWithDash = this.startWithAttack = false;
    this.superDash?.cancel();
    this.dreamNail?.cancel();
    this.furyCheckFrames = 1; // Fury: HERO DAMAGED → (HP) Pause: NextFrameEvent → Check HP / Recheck
  }

  /** DieFromHazard (spikes): he vanishes; the fight shows Knight Spike Death, fades out and calls HazardRespawn. */
  private DieFromHazard() {
    if (this.cState.hazardDeath) return;
    this.disablePause = true;
    this.SetState(ActorStates.no_input);
    this.cState.hazardDeath = true;
    this.resetMotion();
    this.hardLandingTimer = 0;
    this.AffectedByGravity(false);
    this.body.vx = this.body.vy = 0;
    this.env.emit("hazardDeath");
  }

  /** HeroController.HazardRespawn at the room's HazardRespawnMarker. */
  *HazardRespawn(at: { x: number; y: number; faceRight: boolean }): Coroutine {
    const cState = this.cState, b = this.body;
    this.SetState(ActorStates.no_input);
    this.ResetLook();
    this.resetMotion();
    this.hardLandingTimer = 0;
    this.ResetAttacks();
    cState.hazardDeath = cState.recoiling = false;
    cState.onGround = true;
    this.airDashed = this.doubleJumped = false;
    // FindGroundPoint
    const ground = this.env.world.raycast({ x: at.x, y: at.y }, { x: 0, y: -1 }, 200, 1 << Layer.TERRAIN);
    b.x = b.prevX = at.x;
    b.y = b.prevY = (ground ? ground.point.y : at.y) - (b.offset.y - b.size.y / 2 - b.edgeRadius) + 0.01;
    b.vx = b.vy = 0;
    yield;
    if (at.faceRight) this.FaceRight();
    else this.FaceLeft();
    this.animCtrl.syncFacing();
    this.StartInvulnerable(HC.INVUL_TIME * 2);
    this.animCtrl.playOverride("Hazard Respawn");
    const clip = this.animCtrl.animator.currentClip!;
    yield* waitSeconds(clip.frames.length / clip.fps);
    // FinishedEnteringScene → SetStartingMotionState
    this.disablePause = false;
    this.animCtrl.releaseOverride();
    this.AffectedByGravity(true);
    this.move_input = this.input.moveX;
    cState.touchingWall = false;
    if (this.CheckTouchingGround()) {
      cState.onGround = true;
      this.SetState(ActorStates.grounded);
      this.ResetAirMoves();
    } else {
      cState.onGround = false;
      this.SetState(ActorStates.airborne);
    }
    this.animCtrl.UpdateState(this.hero_state);
  }

  /** PlayerData.disablePause: no pause menu while he is being hit or dead. */
  disablePause = false;

  private *StartRecoil(impactSide: CollisionSide, spawnDamageEffect: boolean, double: boolean): Coroutine {
    const cState = this.cState;
    if (cState.recoiling) return;
    this.resetMotion();
    this.AffectedByGravity(false);
    if (impactSide === CollisionSide.left) {
      this.recoilVector = { x: HC.RECOIL_VELOCITY, y: Math.fround(HC.RECOIL_VELOCITY * 0.5) };
      if (cState.facingRight) this.FlipSprite();
    } else if (impactSide === CollisionSide.right) {
      this.recoilVector = { x: -HC.RECOIL_VELOCITY, y: Math.fround(HC.RECOIL_VELOCITY * 0.5) };
      if (!cState.facingRight) this.FlipSprite();
    } else {
      this.recoilVector = { x: 0, y: 0 };
    }
    this.disablePause = true;
    this.SetState(ActorStates.no_input);
    cState.recoilFrozen = true;
    if (spawnDamageEffect) this.env.emit("damageEffect", { double }); // damageEffectFSM "DAMAGE", takeHitDoublePrefab
    this.StartInvulnerable(this.playerData.equipped(CHARMS.stalwartShell) ? HC.INVUL_TIME_STAL : HC.INVUL_TIME);
    yield* this.env.freezeMoment(HC.DAMAGE_FREEZE_DOWN, HC.DAMAGE_FREEZE_WAIT, HC.DAMAGE_FREEZE_UP, 0.0001);
    cState.recoilFrozen = false;
    cState.recoiling = true;
    this.disablePause = false;
  }

  StartInvulnerable(duration: number) {
    if (!this.hazardInvulnRoutine || this.hazardInvulnRoutine.done) {
      this.cState.invulnerable = true;
      this.invulnerableFreezeDuration = HC.DAMAGE_FREEZE_DOWN;
      this.invulnerableDuration = duration;
      this.hazardInvulnRoutine = this.env.co.start(this.Invulnerable(), this);
    } else if (this.invulnerableFreezeDuration + this.invulnerableDuration < duration + HC.DAMAGE_FREEZE_DOWN) {
      if (this.invulnerableFreezeDuration > 0) this.invulnerableFreezeDuration = HC.DAMAGE_FREEZE_DOWN;
      else duration += HC.DAMAGE_FREEZE_DOWN;
      this.invulnerableDuration = duration;
    }
  }

  private *Invulnerable(): Coroutine {
    this.cState.invulnerable = true;
    while (this.invulnerableFreezeDuration > 0) {
      yield;
      this.invulnerableFreezeDuration -= Time.deltaTime;
    }
    this.startPulse();
    while (this.invulnerableDuration > 0) {
      yield;
      this.invulnerableDuration -= Time.deltaTime;
    }
    this.stopPulse();
    this.cState.invulnerable = false;
    this.cState.recoiling = false;
    this.hazardInvulnRoutine = null;
  }

  private *Die(): Coroutine {
    const cState = this.cState;
    if (cState.dead) return;
    // (normal map zones; the DREAM_WORLD / GODS_GLORY branch is not used by the arenas)
    this.body.vx = this.body.vy = 0;
    this.CancelRecoilHorizontal();
    this.AffectedByGravity(false);
    this.heroBoxInactive = true; // HeroBox.inactive; rb2d.isKinematic (velocity stays 0, gravity off)
    this.SetState(ActorStates.no_input);
    cState.dead = true;
    this.disablePause = true;
    this.resetMotion();
    // resetMotion → CancelDash re-enables gravity; the game's body is kinematic from here on
    this.AffectedByGravity(false);
    this.body.vx = this.body.vy = 0;
    this.body.kinematic = true;
    this.hardLandingTimer = 0;
    // renderer.enabled = false (Fight stops drawing the Knight while cState.dead) and
    // heroDeathPrefab.SetActive(true): the fight spawns Knight/Hero Death and, one frame later, runs gm.PlayerDead
    this.env.emit("death");
    yield;
  }

  private CancelDamageRecoil() {
    this.cState.recoiling = false;
    this.recoilTimer = 0;
    this.resetMotion();
    this.AffectedByGravity(true);
    this.damageMode = DamageMode.FULL_DAMAGE;
  }

  private startPulse() {
    this.pulsing = true;
    this.pulseLerp = 0;
  }

  private stopPulse() {
    this.pulsing = false;
    this.pulseLerp = 0;
  }

  /** InvulnerablePulse.Update */
  private updatePulse(dt: number) {
    if (!this.pulsing) return;
    if (!this.pulseReverse) {
      this.pulseLerp = Math.fround(this.pulseLerp + dt);
      if (this.pulseLerp > INVUL_PULSE.duration) {
        this.pulseLerp = INVUL_PULSE.duration;
        this.pulseReverse = true;
      }
    } else {
      this.pulseLerp = Math.fround(this.pulseLerp - dt);
      if (this.pulseLerp < 0) {
        this.pulseLerp = 0;
        this.pulseReverse = false;
      }
    }
  }

  /** tk2dSprite.color for drawing (white lerped toward the pulse colour). */
  get spriteColor(): [number, number, number, number] {
    const t = this.pulsing ? this.pulseLerp / INVUL_PULSE.duration : 0;
    const [r, g, b] = INVUL_PULSE.color;
    return [1 + (r - 1) * t, 1 + (g - 1) * t, 1 + (b - 1) * t, 1];
  }

  // ------------------------------------------------------------- soul

  /** HeroController.SoulGain — called by HealthManager when the nail hits an enemy. */
  SoulGain() {
    const pd = this.playerData;
    let num: number;
    if (pd.MPCharge < pd.maxMP) {
      num = 11;
      if (pd.equipped(20)) num += 3;
      if (pd.equipped(21)) num += 8;
    } else {
      num = 6;
      if (pd.equipped(20)) num += 2;
      if (pd.equipped(21)) num += 6;
    }
    this.addMP(num);
    this.env.emit("soul");
  }

  private addMP(amount: number) {
    const reserve = this.playerData.MPReserve;
    this.playerData.AddMPCharge(amount);
    this.soulEvent("MP GAIN");
    if (this.playerData.MPReserve !== reserve) this.soulEvent("MP RESERVE UP");
  }

  AddMPCharge(amount: number) {
    this.addMP(amount);
    this.env.emit("soul");
  }

  AddHealth(amount: number) {
    this.playerData.AddHealth(amount);
    this.healSerial++;
    this.charms?.onHealed();
    this.env.emit("healed");
    // Charm Effects/Fury: HERO HEALED FULL → Deactivate; HERO HEALED → Recheck (health == 1 keeps it)
    const pd = this.playerData;
    // (HERO HEALED FULL only comes from MaxHealth(), i.e. benches — never in a fight; with Joni's max HP is 1)
    if (this.furyActive && pd.health !== 1) this.SetFury(false);
  }

  // ------------------------------------------------------- Fury of the Fallen (Charm Effects "Fury" FSM)

  /** Counts HERO HEALED, for the HUD. */
  healSerial = 0;
  furyActive = false;
  private furyCheckFrames = 0;

  private furyUpdate() {
    if (this.furyCheckFrames <= 0) return;
    if (--this.furyCheckFrames > 0) return;
    const pd = this.playerData;
    if (this.furyActive) {
      // Recheck
      if (pd.health !== 1) this.SetFury(false);
      return;
    }
    // Check HP
    if (!pd.equipped(CHARMS.furyOfTheFallen)) return;
    if (pd.healthBlue > 0 && pd.equipped(CHARMS.jonisBlessing)) return;
    if (pd.health === 1) this.SetFury(true);
  }

  /** Activate / Deactivate: NailSlash.SetFury + damages_enemy Multiplier 1.75 on all five slashes. */
  SetFury(on: boolean) {
    if (on === this.furyActive) return;
    this.furyActive = on;
    for (const s of Object.values(this.slashes)) s.fury = on;
    if (on) this.env.sfx("hero_fury_charm_burst");
    this.env.loop("hero_fury_charm_loop", on);
  }

  // ------------------------------------------------------- nail recoil

  /** HeroController.NailParry: 0.25 s of safety from enemies after the nail meets a blade. */
  NailParry() {
    this.parryInvulnTimer = HC.INVUL_TIME_PARRY;
  }

  NailParryRecover() {
    this.attackDuration = 0;
    this.attack_cooldown = 0;
    this.CancelAttack();
  }

  bounce() {
    const cState = this.cState;
    if (!cState.bouncing && !cState.shroomBouncing && !this.controlReqlinquished) {
      this.doubleJumped = false;
      this.airDashed = false;
      cState.bouncing = true;
    }
  }

  bounceHigh() {
    if (!this.cState.bouncing && !this.controlReqlinquished) {
      this.doubleJumped = false;
      this.airDashed = false;
      this.cState.bouncing = true;
      this.bounceTimer = -0.03;
      this.body.vy = HC.BOUNCE_VELOCITY;
    }
  }

  shroomBounce() {
    this.doubleJumped = false;
    this.airDashed = false;
    this.cState.bouncing = false;
    this.cState.shroomBouncing = true;
    this.body.vy = HC.SHROOM_BOUNCE_VELOCITY;
  }

  private recoilHorizontal(right: boolean, large: boolean) {
    const cState = this.cState;
    if (cState.recoilingLeft || cState.recoilingRight || this.controlReqlinquished) return;
    if (!large && this.playerData.equipped(CHARMS.steadyBody)) return;
    this.CancelDash();
    if (large) this.ResetAttacks();
    this.recoilSteps = 0;
    cState.recoilingRight = right;
    cState.recoilingLeft = !right;
    this.recoilLarge = large;
    const v = large ? HC.RECOIL_HOR_VELOCITY_LONG : HC.RECOIL_HOR_VELOCITY;
    this.body.vx = right ? v : -v;
  }

  recoilLeft() { this.recoilHorizontal(false, false); }
  recoilRight() { this.recoilHorizontal(true, false); }
  recoilLeftLong() { this.recoilHorizontal(false, true); }
  recoilRightLong() { this.recoilHorizontal(true, true); }

  recoilDown() {
    this.CancelJump();
    if (this.body.vy > HC.RECOIL_DOWN_VELOCITY && !this.controlReqlinquished) this.body.vy = HC.RECOIL_DOWN_VELOCITY;
  }

  // ----------------------------------------------------------- facing

  FaceRight() {
    this.cState.facingRight = true;
    this.body.scaleX = -1;
  }

  FaceLeft() {
    this.cState.facingRight = false;
    this.body.scaleX = 1;
  }

  FlipSprite() {
    this.cState.facingRight = !this.cState.facingRight;
    this.body.scaleX *= -1;
  }

  // ---------------------------------------------------------- state

  SetState(newState: ActorStates) {
    // CanExitNoInput
    if (this.hero_state === ActorStates.no_input && this.cState.dead) return;
    if (newState === ActorStates.grounded) {
      newState = Math.abs(this.move_input) > EPSILON ? ActorStates.running : ActorStates.idle;
    } else if (newState === ActorStates.previous) {
      newState = this.prev_hero_state;
    }
    if (newState !== this.hero_state) {
      this.prev_hero_state = this.hero_state;
      this.hero_state = newState;
      this.animCtrl.UpdateState(newState);
    }
  }

  private AffectedByGravity(gravityApplies: boolean) {
    const b = this.body;
    if (b.gravityScale > EPSILON && !gravityApplies) {
      this.prevGravityScale = b.gravityScale;
      b.gravityScale = 0;
    } else if (b.gravityScale <= EPSILON && gravityApplies) {
      b.gravityScale = this.prevGravityScale;
      this.prevGravityScale = 0;
    }
  }

  ResetAirMoves() {
    this.doubleJumped = false;
    this.airDashed = false;
  }

  ResetHardLandingTimer() {
    this.cState.willHardLand = false;
    this.hardLandingTimer = 0;
    this.fallTimer = 0;
    this.hardLanded = false;
  }

  private playingWallslideClip = false;
  private wallslideClipTimer = 0;
  private hardLandFailSafeTimer = 0;
  private floatingBufferTimer = 0;

  private FailSafeChecks(dt: number) {
    const cState = this.cState;
    if (this.hero_state === ActorStates.hard_landing) {
      this.hardLandFailSafeTimer = Math.fround(this.hardLandFailSafeTimer + dt);
      if (this.hardLandFailSafeTimer > HC.HARD_LANDING_TIME + Math.fround(0.3)) {
        this.SetState(ActorStates.grounded);
        this.BackOnGround();
        this.hardLandFailSafeTimer = 0;
      }
    } else {
      this.hardLandFailSafeTimer = 0;
    }
    if (this.body.vy !== 0 || cState.onGround || cState.falling || cState.jumping || cState.dashing ||
      this.hero_state === ActorStates.hard_landing || this.hero_state === ActorStates.no_input) return;
    if (this.CheckTouchingGround()) {
      this.floatingBufferTimer = Math.fround(this.floatingBufferTimer + dt);
      if (this.floatingBufferTimer > HC.FLOATING_CHECK_TIME) {
        if (cState.recoiling) this.CancelDamageRecoil();
        this.BackOnGround();
        this.floatingBufferTimer = 0;
      }
    } else {
      this.floatingBufferTimer = 0;
    }
  }

  private FallCheck(dt: number) {
    const cState = this.cState;
    if (this.body.vy <= -1e-6) {
      if (this.CheckTouchingGround()) return;
      cState.falling = true;
      cState.onGround = false;
      cState.wallJumping = false;
      if (this.hero_state !== ActorStates.no_input) this.SetState(ActorStates.airborne);
      if (cState.wallSliding) this.fallTimer = 0;
      else this.fallTimer = Math.fround(this.fallTimer + dt);
      if (this.fallTimer > HC.BIG_FALL_TIME && !cState.willHardLand) cState.willHardLand = true;
    } else {
      cState.falling = false;
      this.fallTimer = 0;
      cState.willHardLand = false;
    }
  }

  private BackOnGround() {
    const cState = this.cState;
    if (this.landingBufferSteps <= 0) {
      this.landingBufferSteps = HC.LANDING_BUFFER_STEPS;
      if (!cState.onGround && !this.hardLanded && !cState.superDashing) {
        this.env.sfx(HERO_SOUNDS.SOFT_LANDING);
        this.env.emit("softLand");
      }
    }
    cState.falling = false;
    this.fallTimer = 0;
    this.dashLandingTimer = 0;
    cState.willHardLand = false;
    this.hardLandingTimer = 0;
    this.hardLanded = false;
    this.jump_steps = 0;
    if (cState.doubleJumping) this.HeroJump();
    this.SetState(ActorStates.grounded);
    cState.onGround = true;
    this.airDashed = false;
    this.doubleJumped = false;
  }

  private JumpReleased() {
    const b = this.body;
    if (b.vy > 0 && this.jumped_steps >= HC.JUMP_STEPS_MIN && !this.cState.shroomBouncing) {
      if (this.jumpReleaseQueueingEnabled) {
        if (this.jumpReleaseQueuing && this.jumpReleaseQueueSteps <= 0) {
          b.vy = 0;
          this.CancelJump();
        }
      } else {
        b.vy = 0;
        this.CancelJump();
      }
    }
    this.jumpQueuing = false;
    this.doubleJumpQueuing = false;
  }

  private FinishedDashing() {
    const cState = this.cState;
    this.CancelDash();
    this.AffectedByGravity(true);
    this.animCtrl.FinishedDash();
    this.nailArts.onDashEnd();
    if (cState.touchingWall && !cState.onGround && this.playerData.hasWalljump && (this.touchingWallL || this.touchingWallR)) {
      cState.wallSliding = true;
      cState.willHardLand = false;
      if (this.touchingWallL) this.wallSlidingL = true;
      if (this.touchingWallR) this.wallSlidingR = true;
      if (this.dashingDown) this.FlipSprite();
    }
  }

  private CancelJump() {
    this.cState.jumping = false;
    this.jumpReleaseQueuing = false;
    this.jump_steps = 0;
  }

  private CancelDoubleJump() {
    this.cState.doubleJumping = false;
    this.doubleJump_steps = 0;
  }

  /** Knight/Attacks/Sharp Shadow (1x1 trigger at local y −0.705) is active during a Sharp Shadow dash. */
  sharpShadowActive = false;

  sharpShadowBox() {
    const cy = this.body.y - 0.705;
    return { x0: this.body.x - 0.5, y0: cy - 0.5, x1: this.body.x + 0.5, y1: cy + 0.5 };
  }

  private CancelDash() {
    this.sharpShadowActive = false;
    this.cState.shadowDashing = false;
    this.cState.dashing = false;
    this.dash_timer = 0;
    this.AffectedByGravity(true);
  }

  private CancelWallsliding() {
    this.cState.wallSliding = false;
    this.wallSlidingL = false;
    this.wallSlidingR = false;
    this.touchingWallL = false;
    this.touchingWallR = false;
  }

  private CancelDownAttack() {
    if (this.cState.downAttacking) {
      this.slashComponent?.cancelAttack();
      this.ResetAttacks();
    }
  }

  private CancelAttack() {
    if (this.cState.attacking) {
      this.slashComponent?.cancelAttack();
      this.ResetAttacks();
    }
  }

  private CancelBounce() {
    this.cState.bouncing = false;
    this.cState.shroomBouncing = false;
    this.bounceTimer = 0;
  }

  private CancelRecoilHorizontal() {
    this.cState.recoilingLeft = false;
    this.cState.recoilingRight = false;
    this.recoilSteps = 0;
  }

  private ResetAttacks() {
    this.cancelNailCharge();
    this.ResetAttacksDash();
  }

  /** A dash keeps the nail charge. */
  private ResetAttacksDash() {
    const cState = this.cState;
    cState.attacking = false;
    cState.upAttacking = false;
    cState.downAttacking = false;
    this.attack_time = 0;
  }

  private resetMotion() {
    this.resetMotionNotVelocity();
    this.body.vx = 0;
    this.body.vy = 0;
    this.nailChargeTimer = 0;
  }

  private resetMotionNotVelocity() {
    this.CancelJump();
    this.CancelDoubleJump();
    this.CancelDash();
    this.CancelBounce();
    this.CancelRecoilHorizontal();
    this.CancelWallsliding();
    this.wallLocked = false;
  }

  private ResetLook() {
    const cState = this.cState;
    cState.lookingUp = false;
    cState.lookingDown = false;
    cState.lookingUpAnim = false;
    cState.lookingDownAnim = false;
    this.lookDelayTimer = 0;
  }

  // ----------------------------------------------------------- Can*

  private CanJump() {
    const cState = this.cState;
    const s = this.hero_state;
    if (s !== ActorStates.no_input && s !== ActorStates.hard_landing && s !== ActorStates.dash_landing && !cState.wallSliding &&
      !cState.dashing && !cState.backDashing && !cState.jumping && !cState.bouncing && !cState.shroomBouncing) {
      if (cState.onGround) return true;
      if (this.ledgeBufferSteps > 0 && !cState.dead && !cState.hazardDeath && !this.controlReqlinquished && this.headBumpSteps <= 0 && !this.CheckNearRoof()) {
        this.ledgeBufferSteps = 0;
        return true;
      }
    }
    return false;
  }

  private CanDoubleJump() {
    const cState = this.cState;
    const s = this.hero_state;
    return this.playerData.hasDoubleJump && !this.controlReqlinquished && !this.doubleJumped && s !== ActorStates.no_input &&
      s !== ActorStates.hard_landing && s !== ActorStates.dash_landing && !cState.dashing && !cState.wallSliding &&
      !cState.backDashing && !cState.bouncing && !cState.shroomBouncing && !cState.onGround;
  }

  private CanDash() {
    const cState = this.cState;
    const s = this.hero_state;
    return s !== ActorStates.no_input && s !== ActorStates.hard_landing && s !== ActorStates.dash_landing &&
      this.dashCooldownTimer <= 0 && !cState.dashing && !cState.backDashing &&
      (!cState.attacking || !(this.attack_time < HC.ATTACK_RECOVERY_TIME)) && !cState.preventDash &&
      (cState.onGround || !this.airDashed || cState.wallSliding) && !cState.hazardDeath && this.playerData.canDash;
  }

  private CanAttack() {
    const cState = this.cState;
    const s = this.hero_state;
    return this.attack_cooldown <= 0 && !cState.attacking && !cState.dashing && !cState.dead && !cState.hazardDeath &&
      !this.controlReqlinquished && s !== ActorStates.no_input && s !== ActorStates.hard_landing && s !== ActorStates.dash_landing;
  }

  private CanWallSlide() {
    const cState = this.cState;
    return !cState.touchingNonSlider && !cState.dashing && this.playerData.hasWalljump && !cState.onGround &&
      !cState.recoiling && !this.controlReqlinquished && (cState.falling || cState.wallSliding) && !cState.doubleJumping &&
      this.acceptingInput;
  }

  private CanWallJump() {
    const cState = this.cState;
    if (!this.playerData.hasWalljump || cState.touchingNonSlider) return false;
    if (cState.wallSliding) return true;
    return cState.touchingWall && !cState.onGround;
  }

  private ShouldHardLand(c: ContactEvent) {
    return !c.collider.tags?.has("NoHardLanding") && this.cState.willHardLand && this.hero_state !== ActorStates.hard_landing;
  }

  // ----------------------------------------------------- physics queries

  CheckTouchingGround() {
    const b = this.body.bounds;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const distance = (b.y1 - b.y0) / 2 + 0.16;
    const down = { x: 0, y: -1 };
    return !!(this.world.raycast({ x: b.x0, y: cy }, down, distance, TERRAIN) ||
      this.world.raycast({ x: cx, y: cy }, down, distance, TERRAIN) ||
      this.world.raycast({ x: b.x1, y: cy }, down, distance, TERRAIN));
  }

  private CheckStillTouchingWall(side: CollisionSide, checkTop = false) {
    const b = this.body.bounds;
    const cy = (b.y0 + b.y1) / 2;
    const x = side === CollisionSide.left ? b.x0 : b.x1;
    const dir = { x: side === CollisionSide.left ? -1 : 1, y: 0 };
    const ok = (o: Vec2) => {
      const hit = this.world.raycast(o, dir, 0.1, TERRAIN);
      return !!hit && !hit.collider.isTrigger && !hit.collider.tags?.has("SteepSlope") && !hit.collider.tags?.has("NonSlider");
    };
    return ok({ x, y: cy }) || ok({ x, y: b.y0 }) || (checkTop && ok({ x, y: b.y1 }));
  }

  private CheckForBump(side: CollisionSide) {
    const b = this.body.bounds;
    const num = 0.025, num2 = 0.2;
    const right = side === CollisionSide.right;
    const xs = right ? b.x1 - num2 : b.x0 + num2;
    const dir = { x: right ? 1 : -1, y: 0 };
    const len = 0.32 + num2;
    const low = this.world.raycast({ x: xs, y: b.y0 - num }, dir, len, TERRAIN);
    const high = this.world.raycast({ x: xs, y: b.y0 + 0.2 }, dir, len, TERRAIN);
    if (low && !high) {
      const p3 = { x: low.point.x + (right ? 0.1 : -0.1), y: low.point.y + 1 };
      const h3 = this.world.raycast(p3, { x: 0, y: -1 }, 1.5, TERRAIN);
      const p4 = { x: low.point.x + (right ? -0.1 : 0.1), y: low.point.y + 1 };
      const h4 = this.world.raycast(p4, { x: 0, y: -1 }, 1.5, TERRAIN);
      if (h3) {
        if (!h4) return true;
        if (h3.point.y - h4.point.y > 0) return true;
      }
    }
    return false;
  }

  private CheckNearRoof() {
    const b = this.body.bounds;
    const cx = (b.x0 + b.x1) / 2, w = b.x1 - b.x0;
    const r = (o: Vec2, d: Vec2, dist: number) => !!this.world.raycast(o, d, dist, TERRAIN);
    return r({ x: b.x0, y: b.y1 }, { x: -0.5, y: 1 }, 2) || r({ x: b.x1, y: b.y1 }, { x: 0.5, y: 1 }, 2) ||
      r({ x: cx + w / 4, y: b.y1 }, { x: 0, y: 1 }, 1) || r({ x: cx - w / 4, y: b.y1 }, { x: 0, y: 1 }, 1);
  }

  /**
   * CheckForTerrainThunk coroutine: nail hitting terrain recoils the hero.
   * StartCoroutine runs the first iteration synchronously (with this frame's deltaTime);
   * after `yield return null` it resumes once per frame, starting next frame.
   */
  private StartThunk(dir: AttackDirection) {
    const t: Thunk = { dir, timer: HC.NAIL_TERRAIN_CHECK_TIME, hit: false };
    if (this.stepThunk(t, this.frameDt)) this.newThunks.push(t);
  }

  /** Returns true while the coroutine should keep running. */
  private stepThunk(t: Thunk, dt: number) {
    if (t.timer <= 0 || t.hit) return false;
    const b = this.body.bounds;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    let dist = t.dir !== AttackDirection.normal ? 1.5 : 2;
    let mult = 1;
    if (this.playerData.equipped(CHARMS.longnail)) mult += 0.2;
    if (this.playerData.equipped(CHARMS.markOfPride)) mult += 0.3;
    dist *= mult;
    const size = { x: 0.45, y: 0.45 };
    const mask = layerMask(Layer.TERRAIN, 25); // 33554688
    let hit = null;
    const cState = this.cState;
    if (t.dir === AttackDirection.normal) {
      const right = (cState.facingRight && !cState.wallSliding) || (!cState.facingRight && cState.wallSliding);
      hit = this.world.boxcast({ x: cx, y: cy + 0.25 }, size, { x: right ? 1 : -1, y: 0 }, dist, mask);
    } else if (t.dir === AttackDirection.upward) {
      hit = this.world.boxcast({ x: cx, y: b.y1 }, size, { x: 0, y: 1 }, dist, mask);
    } else {
      hit = this.world.boxcast({ x: cx, y: b.y0 }, size, { x: 0, y: -1 }, dist, mask);
    }
    if (hit && !hit.collider.isTrigger && !hit.collider.tags?.has("NonThunker")) {
      t.hit = true;
      this.lastThunk = { point: hit.point, time: this.time };
      this.env.emit("thunk", hit.point);
      if (t.dir === AttackDirection.normal) {
        if (cState.facingRight) this.recoilLeft();
        else this.recoilRight();
      } else if (t.dir === AttackDirection.upward) {
        this.recoilDown();
      }
      return false;
    }
    t.timer -= dt;
    return t.timer > 0;
  }

  lastThunk: { point: Vec2; time: number } | null = null;

  // -------------------------------------------------------- collisions

  private FindCollisionDirection(n: Vec2): CollisionSide {
    if (n.y >= 0.5) return CollisionSide.bottom;
    if (n.y <= -0.5) return CollisionSide.top;
    if (n.x < 0) return CollisionSide.right;
    return CollisionSide.left;
  }

  /** superDash.SendEvent("HIT WALL") */
  private checkSuperDashWall() {
    if (this.cState.superDashing && (this.CheckStillTouchingWall(CollisionSide.left) || this.CheckStillTouchingWall(CollisionSide.right))) this.superDash?.hitWall();
  }

  private OnCollisionEnter2D(c: ContactEvent) {
    const cState = this.cState;
    this.checkSuperDashWall();
    // False Knight's broken wall: Roof Collider "Roof Control" FSM (CancelSuperDash, CancelHeroJump)
    if (c.collider.tags?.has("CancelsJump")) {
      if (cState.superDashing) this.superDash?.cancel();
      this.CancelHeroJump();
    }
    if (this.hero_state === ActorStates.no_input || c.collider.layer !== Layer.TERRAIN) return;
    this.fallTrailGenerated = false;
    const side = this.FindCollisionDirection(c.normal);
    if (side === CollisionSide.top) {
      this.headBumpSteps = HC.HEAD_BUMP_STEPS;
      if (cState.jumping) {
        this.CancelJump();
        this.CancelDoubleJump();
      }
      if (cState.bouncing || cState.shroomBouncing) {
        this.CancelBounce();
        this.body.vy = 0;
      }
    }
    if (side === CollisionSide.bottom) {
      if (cState.attacking) this.CancelDownAttack();
      if (this.ShouldHardLand(c)) this.DoHardLanding();
      else if (!c.collider.tags?.has("SteepSlope") && this.hero_state !== ActorStates.hard_landing) this.BackOnGround();
      if (cState.dashing && this.dashingDown) {
        this.AffectedByGravity(true);
        this.SetState(ActorStates.dash_landing);
        this.hardLanded = true;
      }
    }
  }

  private OnCollisionStay2D(c: ContactEvent) {
    const cState = this.cState;
    this.checkSuperDashWall();
    if (this.hero_state === ActorStates.no_input || c.collider.layer !== Layer.TERRAIN) return;
    if (!c.collider.tags?.has("NonSlider")) {
      cState.touchingNonSlider = false;
      if (this.CheckStillTouchingWall(CollisionSide.left)) {
        cState.touchingWall = true;
        this.touchingWallL = true;
        this.touchingWallR = false;
      } else if (this.CheckStillTouchingWall(CollisionSide.right)) {
        cState.touchingWall = true;
        this.touchingWallL = false;
        this.touchingWallR = true;
      } else {
        cState.touchingWall = false;
        this.touchingWallL = false;
        this.touchingWallR = false;
      }
      if (this.CheckTouchingGround()) {
        if (this.ShouldHardLand(c)) this.DoHardLanding();
        else if (this.hero_state !== ActorStates.hard_landing && this.hero_state !== ActorStates.dash_landing && cState.falling) this.BackOnGround();
      } else if (cState.jumping || cState.falling) {
        cState.onGround = false;
        this.SetState(ActorStates.airborne);
      }
    } else {
      cState.touchingNonSlider = true;
    }
  }

  private OnCollisionExit2D(c: ContactEvent) {
    const cState = this.cState;
    if (cState.recoilingLeft || cState.recoilingRight) {
      cState.touchingWall = false;
      this.touchingWallL = false;
      this.touchingWallR = false;
      cState.touchingNonSlider = false;
    }
    if (this.touchingWallL && !this.CheckStillTouchingWall(CollisionSide.left)) {
      cState.touchingWall = false;
      this.touchingWallL = false;
    }
    if (this.touchingWallR && !this.CheckStillTouchingWall(CollisionSide.right)) {
      cState.touchingWall = false;
      this.touchingWallR = false;
    }
    if (this.hero_state === ActorStates.no_input || cState.recoiling || c.collider.layer !== Layer.TERRAIN || this.CheckTouchingGround()) return;
    if (!cState.jumping && !this.fallTrailGenerated && cState.onGround) {
      this.env.emit("leaveGround"); // fsm_fallTrail "PLAY"
      this.fallTrailGenerated = true;
    }
    cState.onGround = false;
    this.SetState(ActorStates.airborne);
    if (cState.wasOnGround) this.ledgeBufferSteps = HC.LEDGE_BUFFER_STEPS;
  }

  /** Debug readout. */
  debugInfo() {
    return {
      jump_steps: this.jump_steps,
      jumped_steps: this.jumped_steps,
      dash_timer: this.dash_timer,
      dashCooldown: Math.max(0, this.dashCooldownTimer),
      shadowDashCooldown: Math.max(0, this.shadowDashTimer),
      attack_cooldown: Math.max(0, this.attack_cooldown),
      airDashed: this.airDashed,
      doubleJumped: this.doubleJumped,
      ledgeBuffer: this.ledgeBufferSteps,
      wallLocked: this.wallLocked,
      fallTimer: this.fallTimer,
      hardLanded: this.hardLanded,
    };
  }
}
