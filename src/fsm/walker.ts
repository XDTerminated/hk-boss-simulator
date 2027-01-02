// Native enemy components driven by FSM actions: Walker, LineOfSightDetector and AlertRange
// (reference/decompiled/Walker.cs, LineOfSightDetector.cs, AlertRange.cs, Sweep).
import { Layer, type Vec2 } from "../engine/physics";
import { Time } from "../engine/time";
import type { GO } from "./gameObject";

const EPS = 1.401298e-45;

/** AlertRange: a trigger child; any trigger contact sets IsHeroInRange (its layer only meets the hero). */
export class AlertRange {
  isHeroInRange = false;

  constructor(readonly go: GO) {
    go.triggerEvents = true;
    go.onTriggerEnter.add(() => {
      this.isHeroInRange = true;
    });
    // a single collider: OnTriggerExit2D clears it
    go.onTriggerExit.add(() => {
      this.isHeroInRange = false;
    });
    go.components.set("AlertRange", this);
  }

  /** AlertRange.Find: the first child with an AlertRange (named childName when given). */
  static find(root: GO | null, childName: string): AlertRange | null {
    if (!root) return null;
    for (const c of root.children) {
      const a = c.components.get("AlertRange") as AlertRange | undefined;
      if (a && (!childName || c.name === childName)) return a;
    }
    return null;
  }
}

/** LineOfSightDetector.Update: in one of its alert ranges and no terrain between it and the Knight. */
export class LineOfSightDetector {
  canSeeHero = false;

  constructor(readonly go: GO, readonly alertRanges: AlertRange[], private hero: () => Vec2) {
    go.components.set("LineOfSightDetector", this);
  }

  update() {
    if (this.alertRanges.length && !this.alertRanges.some((a) => a.isHeroInRange)) {
      this.canSeeHero = false;
      return;
    }
    const from = { x: this.go.x, y: this.go.y }, to = this.hero();
    const d = { x: to.x - from.x, y: to.y - from.y };
    const len = Math.hypot(d.x, d.y);
    this.canSeeHero = !(len > 0 && this.go.graph.world.raycast(from, d, len, 1 << Layer.TERRAIN));
  }
}

export interface WalkerConfig {
  ambush: boolean;
  idleClip: string;
  turnClip: string;
  walkClip: string;
  edgeXAdjuster: number;
  preventScaleChange: boolean;
  preventTurn: boolean;
  pauseTimeMin: number;
  pauseTimeMax: number;
  pauseWaitMin: number;
  pauseWaitMax: number;
  pauses: boolean;
  rightScale: number;
  startInactive: boolean;
  turnAfterIdlePercentage: number;
  turnPause: number;
  waitForHeroX: boolean;
  waitHeroX: number;
  walkSpeedL: number;
  walkSpeedR: number;
  ignoreHoles: boolean;
  preventTurningToFaceHero: boolean;
}

enum States { NotReady, WaitingForConditions, Stopped, Walking, Turning }
export enum StopReasons { Bored, Controlled }

/** Random.Range(float, float) and Random.Range(int, int) (max exclusive). */
const rf = (a: number, b: number) => a + Math.random() * (b - a);
const ri = (a: number, b: number) => a + Math.floor(Math.random() * (b - a));

/** Walker: patrol / pause / turn at walls and ledges, turn to face a visible Knight in range. */
export class Walker {
  private state = States.NotReady;
  private didFulfilCameraDistanceCondition = false;
  private didFulfilHeroXCondition = false;
  private currentFacing = 0;
  private turningFacing = 0;
  private walkTimeRemaining = 0;
  private pauseTimeRemaining = 0;
  private turnCooldownRemaining = 0;
  private stopReason = StopReasons.Bored;
  private started = false;

  constructor(
    readonly go: GO,
    readonly cfg: WalkerConfig,
    private deps: {
      lineOfSight: LineOfSightDetector | null;
      alertRange: AlertRange | null;
      hero: () => Vec2;
      camera: () => Vec2;
      playAudio(): void;
      stopAudio(): void;
    },
  ) {
    go.components.set("Walker", this);
  }

  private get body() {
    return this.go.body!;
  }

  private start() {
    this.started = true;
    if (this.currentFacing === 0) this.currentFacing = this.go.sx * this.cfg.rightScale >= 0 ? 1 : -1;
    if (this.state === States.NotReady) {
      this.turnCooldownRemaining = -EPS;
      this.beginWaitingForConditions();
    }
  }

  update() {
    if (!this.started) this.start();
    this.turnCooldownRemaining -= Time.deltaTime;
    switch (this.state) {
      case States.WaitingForConditions: this.updateWaitingForConditions(); break;
      case States.Stopped: this.updateStopping(); break;
      case States.Walking: this.updateWalking(); break;
      case States.Turning: this.updateTurning(); break;
    }
  }

  startMoving() {
    if (!this.started) this.start();
    if (this.state === States.Stopped || this.state === States.WaitingForConditions) {
      this.cfg.startInactive = false;
      const facing = this.currentFacing !== 0 ? this.currentFacing : ri(0, 2) !== 0 ? 1 : -1;
      this.beginWalkingOrTurning(facing);
    }
    this.update();
  }

  cancelTurn() {
    if (this.state === States.Turning) this.beginWalking(this.currentFacing);
  }

  go_(facing: number) {
    this.turnCooldownRemaining = -EPS;
    if (this.state === States.Stopped || this.state === States.Walking) this.beginWalkingOrTurning(facing);
    else if (this.state === States.Turning && this.currentFacing === facing) this.cancelTurn();
    this.update();
  }

  /** RecieveGoMessage: a message from the terrain (not while something else holds it still). */
  receiveGo(facing: number) {
    if (this.state !== States.Stopped || this.stopReason !== StopReasons.Controlled) this.go_(facing);
  }

  stop(reason: StopReasons) {
    if (!this.started) this.start();
    this.beginStopped(reason);
  }

  changeFacing(facing: number) {
    if (this.state === States.Turning) {
      this.turningFacing = facing;
      this.currentFacing = -facing;
    } else this.currentFacing = facing;
  }

  clearTurnCooldown() {
    this.turnCooldownRemaining = -EPS;
  }

  private beginWaitingForConditions() {
    this.state = States.WaitingForConditions;
    this.didFulfilCameraDistanceCondition = false;
    this.didFulfilHeroXCondition = false;
    this.updateWaitingForConditions();
  }

  private updateWaitingForConditions() {
    const cam = this.deps.camera();
    // the main camera sits 38.1 units in front of the gameplay plane
    if (!this.didFulfilCameraDistanceCondition && (cam.x - this.go.x) ** 2 + (cam.y - this.go.y) ** 2 + 38.1 ** 2 < 3600) {
      this.didFulfilCameraDistanceCondition = true;
    }
    if (this.didFulfilCameraDistanceCondition && !this.didFulfilHeroXCondition && Math.abs(this.deps.hero().x - this.cfg.waitHeroX) < 1) {
      this.didFulfilHeroXCondition = true;
    }
    if (this.didFulfilCameraDistanceCondition && (!this.cfg.waitForHeroX || this.didFulfilHeroXCondition) && !this.cfg.startInactive && !this.cfg.ambush) {
      this.beginStopped(StopReasons.Bored);
      this.startMoving();
    }
  }

  private beginStopped(reason: StopReasons) {
    this.state = States.Stopped;
    this.stopReason = reason;
    this.deps.stopAudio();
    if (reason === StopReasons.Bored) {
      if (this.go.lib?.clips.has(this.cfg.idleClip)) this.go.anim?.play(this.cfg.idleClip);
      this.body.vx = 0;
      if (this.cfg.pauses) this.pauseTimeRemaining = rf(this.cfg.pauseTimeMin, this.cfg.pauseTimeMax);
      else this.endStopping();
    }
  }

  private updateStopping() {
    if (this.stopReason === StopReasons.Bored) {
      this.pauseTimeRemaining -= Time.deltaTime;
      if (this.pauseTimeRemaining <= 0) this.endStopping();
    }
  }

  private endStopping() {
    if (this.currentFacing === 0) this.beginWalkingOrTurning(ri(0, 2) === 0 ? 1 : -1);
    else if (ri(0, 100) < this.cfg.turnAfterIdlePercentage) this.beginTurning(-this.currentFacing);
    else this.beginWalking(this.currentFacing);
  }

  private beginWalkingOrTurning(facing: number) {
    if (this.currentFacing === facing) this.beginWalking(facing);
    else this.beginTurning(facing);
  }

  private beginWalking(facing: number) {
    this.state = States.Walking;
    this.go.anim?.play(this.cfg.walkClip);
    if (!this.cfg.preventScaleChange) this.go.setScaleX(facing * this.cfg.rightScale);
    this.walkTimeRemaining = rf(this.cfg.pauseWaitMin, this.cfg.pauseWaitMax);
    this.deps.playAudio();
    this.body.vx = facing > 0 ? this.cfg.walkSpeedR : this.cfg.walkSpeedL;
  }

  private updateWalking() {
    if (this.turnCooldownRemaining <= 0) {
      const ext = this.extents();
      if (this.sweep(1 - this.currentFacing, { x: this.go.x, y: this.go.y }, ext.x + 0.5)) {
        this.beginTurning(-this.currentFacing);
        return;
      }
      const h = this.deps.hero();
      const los = this.deps.lineOfSight, ar = this.deps.alertRange;
      if (!this.cfg.preventTurningToFaceHero && (h.x > this.go.x) !== this.currentFacing > 0 && los?.canSeeHero && ar?.isHeroInRange) {
        this.beginTurning(-this.currentFacing);
        return;
      }
      if (!this.cfg.ignoreHoles && !this.sweep(3, { x: this.go.x + (ext.x + 0.5 + this.cfg.edgeXAdjuster) * this.currentFacing, y: this.go.y }, 0.25)) {
        this.beginTurning(-this.currentFacing);
        return;
      }
    }
    if (this.cfg.pauses) {
      this.walkTimeRemaining -= Time.deltaTime;
      if (this.walkTimeRemaining <= 0) {
        this.beginStopped(StopReasons.Bored);
        return;
      }
    }
    this.body.vx = this.currentFacing > 0 ? this.cfg.walkSpeedR : this.cfg.walkSpeedL;
  }

  private beginTurning(facing: number) {
    this.state = States.Turning;
    this.turningFacing = facing;
    if (this.cfg.preventTurn) {
      this.endTurning();
      return;
    }
    this.turnCooldownRemaining = this.cfg.turnPause;
    this.body.vx = 0;
    this.go.anim?.play(this.cfg.turnClip);
    this.go.sendEvent(facing > 0 ? "TURN RIGHT" : "TURN LEFT");
  }

  private updateTurning() {
    this.body.vx = 0;
    if (!this.go.anim?.playing) this.endTurning();
  }

  private endTurning() {
    this.currentFacing = this.turningFacing;
    this.beginWalking(this.currentFacing);
  }

  private extents() {
    const b = this.body.bounds;
    return { x: (b.x1 - b.x0) / 2, y: (b.y1 - b.y0) / 2 };
  }

  /** Sweep(bodyCollider, dir, 3 rays, skin 0.1).Check(offset, distance, Terrain). */
  private sweep(dir: number, origin: Vec2, distance: number) {
    if (distance <= 0) return false;
    const d = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }][dir];
    const b = this.body.bounds;
    const ext = { x: (b.x1 - b.x0) / 2, y: (b.y1 - b.y0) / 2 };
    // ColliderOffset = offset × localScale
    const off = { x: (b.x0 + b.x1) / 2 - this.body.x, y: (b.y0 + b.y1) / 2 - this.body.y };
    const lead = { x: off.x + ext.x * d.x, y: off.y + ext.y * d.y };
    const side = { x: ext.x * Math.abs(d.y), y: ext.y * Math.abs(d.x) };
    const SKIN = 0.1;
    let clipped = distance;
    for (let i = 0; i < 3; i++) {
      const k = 2 * (i / 2) - 1;
      const o = { x: origin.x + lead.x + side.x * k - d.x * SKIN, y: origin.y + lead.y + side.y * k - d.y * SKIN };
      const hit = this.go.graph.world.raycast(o, d, clipped + SKIN, 1 << Layer.TERRAIN);
      if (hit && hit.distance - SKIN < clipped) clipped = hit.distance - SKIN;
    }
    return distance - clipped > 1.1920929e-7;
  }
}
