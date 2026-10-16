// Port of HeroAnimationController.cs (movement/nail subset).
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { HeroController } from "./heroController";
import { ActorStates, CHARMS } from "./states";

export class HeroAnimationController {
  readonly animator: SpriteAnimator;
  playLanding = false;
  private playRunToIdle = false;
  private playDashToIdle = false;
  private wasAttacking = false;
  private wasFacingRight = false;
  actorState = ActorStates.idle;
  prevActorState = ActorStates.idle;
  /**
   * Clip forced by an FSM-driven action (StopAnimationControl + Tk2dPlayAnimation in the game).
   * While set, the normal state → clip mapping is suspended.
   */
  override: string | null = null;

  /** HeroController.StopAnimationControl + play a clip (from Spell Control etc.). */
  playOverride(clip: string, fromFrame0 = true) {
    this.override = clip;
    if (fromFrame0) this.animator.playFromFrame(clip, 0);
    else this.animator.play(clip);
  }

  /** StartAnimationControl */
  releaseOverride() {
    if (this.override === null) return;
    this.override = null;
    this.actorState = this.hero.hero_state;
    this.PlayIdle();
  }

  constructor(private hero: HeroController, lib: SpriteLibrary) {
    this.animator = new SpriteAnimator(lib, "Idle");
    this.animator.onComplete = (clip) => this.AnimationCompleteDelegate(clip.name);
  }

  UpdateState(newState: ActorStates) {
    // controlEnabled == false while an FSM drives the animator
    if (this.override !== null || newState === this.actorState) return;
    const cState = this.hero.cState;
    if (this.actorState === ActorStates.airborne && newState === ActorStates.idle && !this.playLanding) this.playLanding = true;
    if (this.actorState === ActorStates.running && newState === ActorStates.idle && !this.playRunToIdle && !cState.inWalkZone && !cState.attacking) {
      this.playRunToIdle = true;
    }
    this.prevActorState = this.actorState;
    this.actorState = newState;
  }

  /** Spawning facing a direction shouldn't play "Turn" on the first frame. */
  syncFacing() {
    this.wasFacingRight = this.hero.cState.facingRight;
  }

  FinishedDash() {
    this.playDashToIdle = true;
  }

  StopAttack() {
    if (this.animator.isPlaying("UpSlash") || this.animator.isPlaying("DownSlash")) this.animator.stop();
  }

  update() {
    const a = this.animator;
    const h = this.hero;
    const cState = h.cState;
    const pd = h.playerData;
    if (this.override) {
      // controlEnabled == false: UpdateAnimation doesn't run; the FSM drives the animator
      this.wasFacingRight = cState.facingRight;
      return;
    }
    if (this.playLanding) {
      a.play("Land");
      this.playLanding = false;
    }
    if (this.playRunToIdle) {
      a.play("Run To Idle");
      this.playRunToIdle = false;
    }
    if (this.playDashToIdle) {
      a.play("Dash To Idle");
      this.playDashToIdle = false;
    }
    if (this.actorState === ActorStates.no_input) {
      // no "dead" case: Die() disables the Knight's renderer and Knight/Hero Death plays the "Death" clip
      if (cState.recoilFrozen) a.play("Stun");
      else if (cState.recoiling) a.play("Recoil");
    } else if (cState.dashing) {
      if (h.dashingDown) {
        if (cState.shadowDashing) a.play(pd.equipped(CHARMS.sharpShadow) ? "Shadow Dash Down Sharp" : "Shadow Dash Down");
        else a.play("Dash Down");
      } else if (cState.shadowDashing) {
        a.play(pd.equipped(CHARMS.sharpShadow) ? "Shadow Dash Sharp" : "Shadow Dash");
      } else {
        a.play("Dash");
      }
    } else if (cState.attacking) {
      if (cState.upAttacking) a.play("UpSlash");
      else if (cState.downAttacking) a.play("DownSlash");
      else if (cState.wallSliding) a.play("Wall Slash");
      else if (!cState.altAttack) a.play("Slash");
      else a.play("SlashAlt");
    } else if (cState.wallSliding) {
      a.play("Wall Slide");
    } else if (this.actorState === ActorStates.idle) {
      if (cState.lookingUpAnim && !a.isPlaying("LookUp")) a.play("LookUp");
      else if (cState.lookingDownAnim && !a.isPlaying("Lookup")) a.play("LookDown");
      else if (!cState.lookingUpAnim && !cState.lookingDownAnim && this.CanPlayIdle()) this.PlayIdle();
    } else if (this.actorState === ActorStates.running) {
      if (!a.isPlaying("Turn")) {
        if (cState.inWalkZone) {
          if (!a.isPlaying("Walk")) a.play("Walk");
        } else {
          this.PlayRun();
        }
      }
    } else if (this.actorState === ActorStates.airborne) {
      if (h.wallLocked) a.play("Walljump");
      else if (cState.doubleJumping) a.play("Double Jump");
      else if (cState.jumping) {
        if (!a.isPlaying("Airborne")) a.playFromFrame("Airborne", 0);
      } else if (cState.falling) {
        if (!a.isPlaying("Airborne")) a.playFromFrame("Airborne", 5);
      } else if (!a.isPlaying("Airborne")) {
        a.playFromFrame("Airborne", 3);
      }
    } else if (this.actorState === ActorStates.dash_landing) {
      a.play("Dash Down Land");
    } else if (this.actorState === ActorStates.hard_landing) {
      a.play("HardLand");
    }
    if (cState.facingRight) {
      if (!this.wasFacingRight && cState.onGround) a.play("Turn");
      this.wasFacingRight = true;
    } else {
      if (this.wasFacingRight && cState.onGround) a.play("Turn");
      this.wasFacingRight = false;
    }
    this.wasAttacking = cState.attacking;
    this.playLanding = false;
    this.playRunToIdle = false;
    this.playDashToIdle = false;
  }

  private CanPlayIdle() {
    const a = this.animator;
    return !["Land", "Run To Idle", "Dash To Idle", "Backdash Land", "Backdash Land 2", "LookUpEnd", "LookDownEnd"].some((n) =>
      a.isPlaying(n),
    );
  }

  private AnimationCompleteDelegate(name: string) {
    if (name === "Land" || name === "Run To Idle" || name === "Backdash To Idle" || name === "Dash To Idle") this.PlayIdle();
  }

  PlayIdle() {
    const a = this.animator;
    const pd = this.hero.playerData;
    if (pd.health === 1 && pd.healthBlue < 1) a.play(pd.equipped(CHARMS.furyOfTheFallen) ? "Idle" : "Idle Hurt");
    else if (a.isPlaying("LookUp")) a.play("LookUpEnd");
    else if (a.isPlaying("LookDown")) a.play("LookDownEnd");
    else a.play("Idle");
  }

  private PlayRun() {
    const a = this.animator;
    if (this.hero.playerData.equipped(CHARMS.sprintmaster)) a.play("Sprint");
    else if (this.wasAttacking) a.playFromFrame("Run", 3);
    else a.play("Run");
  }
}
