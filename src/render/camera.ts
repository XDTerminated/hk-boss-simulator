// Port of the game's camera: CameraTarget.Update (target follows the hero with look-ahead, lock zones) and
// CameraController.LateUpdate (camera chases the target, look up/down, scene bounds), plus the CameraLockArea
// trigger logic. Sources: reference/decompiled/CameraController.cs, CameraLockArea.cs and CameraTarget.cs
// (decompiled from Assembly-CSharp.dll); inspector values from the _GameCameras prefab
// (CameraController: dampTime 0.15; CameraTarget: dampTimeNormal 0.075, dampTimeSlow 0.5, slowTime 0.5,
// xLookAhead 1, dashLookAhead 1.5, superDashLookAhead 6).
// Positions are the camera centre at z = 0 (the camera itself sits at z = -38.1).

/** Vector3.SmoothDamp along one axis (other axes have zero change), maxSpeed = Infinity. */
export function smoothDamp(current: number, target: number, vel: { v: number }, smoothTime: number, dt: number): number {
  smoothTime = Math.max(0.0001, smoothTime);
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const originalTo = target;
  target = current - change;
  const temp = (vel.v + omega * change) * dt;
  vel.v = (vel.v - omega * temp) * exp;
  let output = target + (change + temp) * exp;
  // overshoot prevention (Vector3 version: dot(originalTo - current, output - originalTo) > 0)
  if ((originalTo - current) * (output - originalTo) > 0) {
    output = originalTo;
    vel.v = dt > 0 ? (output - originalTo) / dt : 0;
  }
  return output;
}

export interface LockArea {
  name: string;
  box: { x0: number; y0: number; x1: number; y1: number };
  params: Record<string, number>;
}

export interface CameraConfig {
  /** Tilemap size: CameraController.xLimit = width − 14.6, yLimit = height − 8.3. */
  width: number;
  height: number;
  locks: LockArea[];
}

/** What the camera reads from the hero each frame. */
export interface HeroCamState {
  /** Interpolated transform position (Rigidbody2D interpolation). */
  x: number;
  y: number;
  /** Collider bounds (lock-area triggers). */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  facingRight: boolean;
  dashing: boolean;
  /** current_velocity.x */
  vx: number;
  falling: boolean;
  lookingUp: boolean;
  lookingDown: boolean;
  dead: boolean;
}

const SCENE_X_MIN = 14.6;
const SCENE_Y_MIN = 8.3;

interface Lock {
  area: LockArea;
  cameraXMin: number;
  cameraXMax: number;
  cameraYMin: number;
  cameraYMax: number;
  preventLookUp: boolean;
  preventLookDown: boolean;
  maxPriority: boolean;
  inside: boolean;
  /** The lock area's GameObject is inactive (no trigger messages). */
  disabled: boolean;
}

enum TargetMode { FOLLOW_HERO, LOCK_ZONE, FREE }
enum CamMode { FROZEN, FOLLOWING, LOCKED }

class CameraTarget {
  x = 0;
  y = 0;
  mode = TargetMode.FOLLOW_HERO;
  private velocityX = { v: 0 };
  private velocityY = { v: 0 };
  xOffset = 0;
  dashOffset = 0;
  fallOffset = 0;
  xLockMin = 0;
  xLockMax = 0;
  yLockMin = 0;
  yLockMax = 0;
  enteredLeft = false;
  enteredRight = false;
  enteredTop = false;
  enteredBot = false;
  exitedLeft = false;
  exitedRight = false;
  exitedTop = false;
  exitedBot = false;
  superDashing = false;
  quaking = false;
  readonly slowTime = 0.5;
  readonly dampTimeNormal = 0.075;
  readonly dampTimeSlow = 0.5;
  readonly xLookAhead = 1;
  readonly dashLookAhead = 1.5;
  readonly superDashLookAhead = 6;
  private heroPrev = { x: 0, y: 0 };
  private dampTimeX = 0;
  private dampTimeY = 0;
  private slowTimer = 0;
  private readonly snapDistance = 0.15;
  fallCatcher = 0;
  stickToHeroX = true;
  stickToHeroY = true;
  enteredFromLockZone = false;
  fallStick = false;

  constructor(private cam: CameraController) {}

  sceneInit() {
    this.mode = TargetMode.FOLLOW_HERO;
    this.stickToHeroX = this.stickToHeroY = true;
    this.fallCatcher = 0;
    this.xLockMin = 0;
    this.xLockMax = this.cam.xLimit;
    this.yLockMin = 0;
    this.yLockMax = this.cam.yLimit;
  }

  update(dt: number, h: HeroCamState) {
    if (this.mode === TargetMode.FREE) return;
    let num = this.x, num2 = this.y;
    const x = h.x, y = h.y;
    const cam = this.cam;
    if (this.mode === TargetMode.FOLLOW_HERO) {
      this.setDampTime(dt);
      const dx = x, dy = y;
      const nx = smoothDamp(this.x, dx, this.velocityX, this.dampTimeX, dt);
      const ny = !this.fallStick && this.fallCatcher <= 0 ? smoothDamp(this.y, dy, this.velocityY, this.dampTimeY, dt) : this.y;
      this.x = nx;
      this.y = ny;
      num = this.x;
      num2 = this.y;
      if ((this.heroPrev.x < num && x > num) || (this.heroPrev.x > num && x < num) || (num >= x - this.snapDistance && num <= x + this.snapDistance)) this.stickToHeroX = true;
      if ((this.heroPrev.y < num2 && y > num2) || (this.heroPrev.y > num2 && y < num2) || (num2 >= y - this.snapDistance && num2 <= y + this.snapDistance)) this.stickToHeroY = true;
      if (this.stickToHeroX) { this.x = x; num = x; }
      if (this.stickToHeroY) { this.y = y; num2 = y; }
    }
    if (this.mode === TargetMode.LOCK_ZONE) {
      this.setDampTime(dt);
      const dx = Math.min(this.xLockMax, Math.max(this.xLockMin, x));
      const dy = Math.min(this.yLockMax, Math.max(this.yLockMin, y));
      const nx = smoothDamp(this.x, dx, this.velocityX, this.dampTimeX, dt);
      const ny = !this.fallStick && this.fallCatcher <= 0 ? smoothDamp(this.y, dy, this.velocityY, this.dampTimeY, dt) : num2;
      this.x = nx;
      this.y = ny;
      num = this.x;
      num2 = this.y;
      if ((this.heroPrev.x < num && x > num) || (this.heroPrev.x > num && x < num) || (num >= x - this.snapDistance && num <= x + this.snapDistance)) this.stickToHeroX = true;
      if ((this.heroPrev.y < num2 && y > num2) || (this.heroPrev.y > num2 && y < num2) || (num2 >= y - this.snapDistance && num2 <= y + this.snapDistance)) this.stickToHeroY = true;
      if (this.stickToHeroX) {
        const ok = (x >= this.xLockMin && x <= this.xLockMax) || (x <= this.xLockMax && x >= num) || (x >= this.xLockMin && x <= num);
        if (ok) { this.x = x; num = x; }
      }
      if (this.stickToHeroY) {
        const ok = (y >= this.yLockMin && y <= this.yLockMax) || (y <= this.yLockMax && y >= num2) || (y >= this.yLockMin && y <= num2);
        if (ok) { this.y = y; num2 = y; }
      }
    }
    // look-ahead
    const la = this.xLookAhead;
    if (h.facingRight) {
      if (this.xOffset < la) this.xOffset += dt * 6;
    } else if (this.xOffset > -la) this.xOffset -= dt * 6;
    this.xOffset = Math.min(la, Math.max(-la, this.xOffset));
    if (this.mode === TargetMode.LOCK_ZONE) {
      if (x < this.xLockMin && h.facingRight) this.xOffset = x - num + 1;
      if (x > this.xLockMax && !h.facingRight) this.xOffset = x - num - 1;
      if (num + this.xOffset > this.xLockMax) this.xOffset = this.xLockMax - num;
      if (num + this.xOffset < this.xLockMin) this.xOffset = this.xLockMin - num;
    }
    this.xOffset = Math.min(la, Math.max(-la, this.xOffset));
    const lockClampDash = () => {
      if (this.mode !== TargetMode.LOCK_ZONE) return;
      if (num + this.dashOffset > this.xLockMax) this.dashOffset = 0;
      if (num + this.dashOffset < this.xLockMin) this.dashOffset = 0;
      if (x > this.xLockMax || x < this.xLockMin) this.dashOffset = 0;
    };
    if (h.dashing && (h.vx > 5 || h.vx < -5)) {
      this.dashOffset = h.facingRight ? this.dashLookAhead : -this.dashLookAhead;
      lockClampDash();
    } else if (this.superDashing) {
      this.dashOffset = h.facingRight ? this.superDashLookAhead : -this.superDashLookAhead;
      lockClampDash();
    } else this.dashOffset = 0;
    this.heroPrev = { x, y };

    if (!h.falling) {
      this.fallCatcher = 0;
      this.fallStick = false;
    }
    // fall catcher: drags the camera itself down while the hero falls below it
    if (h.falling && cam.y > y + 0.1 && !this.fallStick && (cam.y - 0.1 >= this.yLockMin || this.mode !== TargetMode.LOCK_ZONE)) {
      cam.y -= this.fallCatcher * dt;
      if (this.mode === TargetMode.LOCK_ZONE && cam.y < this.yLockMin) cam.y = this.yLockMin;
      if (cam.y < SCENE_Y_MIN) cam.y = SCENE_Y_MIN;
      if (this.fallCatcher < 25) this.fallCatcher += 80 * dt;
      if (cam.y < y + 0.1) this.fallStick = true;
      this.y = cam.y;
      num2 = cam.y;
    }
    if (this.fallStick) {
      this.fallCatcher = 0;
      if (y + 0.1 >= this.yLockMin || this.mode !== TargetMode.LOCK_ZONE) {
        cam.y = y + 0.1;
        this.y = cam.y;
        num2 = cam.y;
      }
      if (this.mode === TargetMode.LOCK_ZONE && cam.y < this.yLockMin) cam.y = this.yLockMin;
      if (cam.y < SCENE_Y_MIN) cam.y = SCENE_Y_MIN;
    }
    if (this.quaking) {
      num2 = y;
      if (this.mode === TargetMode.LOCK_ZONE && num2 < this.yLockMin) num2 = this.yLockMin;
      this.y = num2;
    }
  }

  enterLockZone(xMin: number, xMax: number, yMin: number, yMax: number, h: HeroCamState) {
    this.xLockMin = xMin;
    this.xLockMax = xMax;
    this.yLockMin = yMin;
    this.yLockMax = yMax;
    this.mode = TargetMode.LOCK_ZONE;
    if ((!this.enteredLeft || xMin !== SCENE_X_MIN) && (!this.enteredRight || xMax !== this.cam.xLimit)) this.dampTimeX = this.dampTimeSlow;
    if ((!this.enteredBot || yMin !== SCENE_Y_MIN) && (!this.enteredTop || yMax !== this.cam.yLimit)) this.dampTimeY = this.dampTimeSlow;
    this.slowTimer = this.slowTime;
    this.stickToHeroX = this.x >= h.x - this.snapDistance && this.x <= h.x + this.snapDistance;
    this.stickToHeroY = this.y >= h.y - this.snapDistance && this.y <= h.y + this.snapDistance;
  }

  enterLockZoneInstant(xMin: number, xMax: number, yMin: number, yMax: number) {
    this.xLockMin = xMin;
    this.xLockMax = xMax;
    this.yLockMin = yMin;
    this.yLockMax = yMax;
    this.mode = TargetMode.LOCK_ZONE;
    this.x = Math.min(xMax, Math.max(xMin, this.x));
    this.y = Math.min(yMax, Math.max(yMin, this.y));
    this.stickToHeroX = this.stickToHeroY = true;
  }

  exitLockZone(h: HeroCamState) {
    if (this.mode === TargetMode.FREE) return;
    this.mode = h.dead ? TargetMode.FREE : TargetMode.FOLLOW_HERO;
    if ((!this.exitedLeft || this.xLockMin !== SCENE_X_MIN) && (!this.exitedRight || this.xLockMax !== this.cam.xLimit)) this.dampTimeX = this.dampTimeSlow;
    if ((!this.exitedBot || this.yLockMin !== SCENE_Y_MIN) && (!this.exitedTop || this.yLockMax !== this.cam.yLimit)) this.dampTimeY = this.dampTimeSlow;
    this.slowTimer = this.slowTime;
    this.fallStick = false;
    this.xLockMin = 0;
    this.xLockMax = this.cam.xLimit;
    this.yLockMin = 0;
    this.yLockMax = this.cam.yLimit;
    this.stickToHeroX = this.x >= h.x - this.snapDistance && this.x <= h.x + this.snapDistance;
    this.stickToHeroY = this.y >= h.y - this.snapDistance && this.y <= h.y + this.snapDistance;
  }

  private setDampTime(dt: number) {
    if (this.slowTimer > 0) {
      this.slowTimer -= dt;
      return;
    }
    if (this.dampTimeX > this.dampTimeNormal) this.dampTimeX -= 0.007;
    else if (this.dampTimeX < this.dampTimeNormal) this.dampTimeX = this.dampTimeNormal;
    if (this.dampTimeY > this.dampTimeNormal) this.dampTimeY -= 0.007;
    else if (this.dampTimeY < this.dampTimeNormal) this.dampTimeY = this.dampTimeNormal;
  }

  positionToStart(h: HeroCamState) {
    const x = this.x;
    this.velocityX.v = this.velocityY.v = 0;
    let dx = h.x, dy = h.y;
    this.xOffset = h.facingRight ? 1 : -1;
    if (this.mode === TargetMode.LOCK_ZONE) {
      if (h.x < this.xLockMin && h.facingRight) this.xOffset = h.x - x + 1;
      if (h.x > this.xLockMax && !h.facingRight) this.xOffset = h.x - x - 1;
      if (x + this.xOffset > this.xLockMax) this.xOffset = this.xLockMax - x;
      if (x + this.xOffset < this.xLockMin) this.xOffset = this.xLockMin - x;
    }
    this.xOffset = Math.min(this.xLookAhead, Math.max(-this.xLookAhead, this.xOffset));
    if (this.mode === TargetMode.FOLLOW_HERO) {
      const p = this.cam.keepWithinSceneBounds(dx, dy);
      this.x = p.x;
      this.y = p.y;
    } else if (this.mode === TargetMode.LOCK_ZONE) {
      dx = Math.min(this.xLockMax, Math.max(this.xLockMin, dx));
      dy = Math.min(this.yLockMax, Math.max(this.yLockMin, dy));
      this.x = dx;
      this.y = dy;
    }
    this.heroPrev = { x: h.x, y: h.y };
  }
}

class CameraController {
  x = 0;
  y = 0;
  mode = CamMode.FOLLOWING;
  readonly dampTime = 0.15;
  dampTimeX = 0.15;
  dampTimeY = 0.15;
  private velocityX = { v: 0 };
  private velocityY = { v: 0 };
  lookOffset = 0;
  private startLockedTimer = 0.5;
  readonly xLimit: number;
  readonly yLimit: number;
  private lockZoneList: Lock[] = [];
  private currentLockArea: Lock | null = null;
  xLockMin = 0;
  xLockMax = 0;
  yLockMin = 0;
  yLockMax = 0;
  readonly camTarget: CameraTarget;
  readonly locks: Lock[];

  constructor(cfg: CameraConfig) {
    this.xLimit = cfg.width - 14.6;
    this.yLimit = cfg.height - 8.3;
    this.xLockMax = this.xLimit;
    this.yLockMax = this.yLimit;
    this.camTarget = new CameraTarget(this);
    this.camTarget.sceneInit();
    // CameraLockArea.ValidateBounds: -1 means the scene limit
    this.locks = cfg.locks.map((area) => {
      const p = area.params;
      const v = (k: string, def: number) => (p[k] === -1 ? def : p[k] ?? def);
      return {
        area,
        cameraXMin: v("cameraXMin", SCENE_X_MIN), cameraXMax: v("cameraXMax", this.xLimit),
        cameraYMin: v("cameraYMin", SCENE_Y_MIN), cameraYMax: v("cameraYMax", this.yLimit),
        preventLookUp: !!p.preventLookUp, preventLookDown: !!p.preventLookDown, maxPriority: !!p.maxPriority, inside: false,
        disabled: false,
      };
    }).filter((l) => !(l.cameraXMin === 0 && l.cameraXMax === 0 && l.cameraYMin === 0 && l.cameraYMax === 0));
  }

  keepWithinSceneBounds(x: number, y: number) {
    return {
      x: Math.min(this.xLimit, Math.max(SCENE_X_MIN, x)),
      y: Math.min(this.yLimit, Math.max(SCENE_Y_MIN, y)),
    };
  }

  keepWithinLockBounds(x: number, y: number) {
    return {
      x: Math.min(this.xLockMax, Math.max(this.xLockMin, x)),
      y: Math.min(this.yLockMax, Math.max(this.yLockMin, y)),
    };
  }

  /** CameraLockArea trigger enter/stay/exit against the hero collider. */
  triggers(h: HeroCamState) {
    const b = h.bounds;
    for (const l of this.locks) {
      if (l.disabled) continue;
      const r = l.area.box;
      const over = b.x0 < r.x1 && b.x1 > r.x0 && b.y0 < r.y1 && b.y1 > r.y0;
      const t = this.camTarget;
      if (over && !l.inside) {
        t.enteredLeft = h.x > r.x0 - 1 && h.x < r.x0 + 1;
        t.enteredRight = h.x > r.x1 - 1 && h.x < r.x1 + 1;
        t.enteredTop = h.y > r.y1 - 2 && h.y < r.y1 + 2;
        t.enteredBot = h.y > r.y0 - 1 && h.y < r.y0 + 1;
        l.inside = true;
        this.lockToArea(l, h);
      } else if (over) {
        this.lockToArea(l, h); // OnTriggerStay2D
      } else if (!over && l.inside) {
        t.exitedLeft = h.x > r.x0 - 1 && h.x < r.x0 + 1;
        t.exitedRight = h.x > r.x1 - 1 && h.x < r.x1 + 1;
        t.exitedTop = h.y > r.y1 - 2 && h.y < r.y1 + 2;
        t.exitedBot = h.y > r.y0 - 1 && h.y < r.y0 + 1;
        l.inside = false;
        this.releaseLock(l, h);
      }
    }
  }

  private lockToArea(l: Lock, h: HeroCamState) {
    if (this.lockZoneList.includes(l)) return;
    this.lockZoneList.push(l);
    if (this.currentLockArea && this.currentLockArea.maxPriority && !l.maxPriority) return;
    this.currentLockArea = l;
    this.mode = CamMode.LOCKED;
    this.xLockMin = l.cameraXMin < 0 ? 14.6 : l.cameraXMin;
    this.xLockMax = l.cameraXMax < 0 ? this.xLimit : l.cameraXMax;
    this.yLockMin = l.cameraYMin < 0 ? 8.3 : l.cameraYMin;
    this.yLockMax = l.cameraYMax < 0 ? this.yLimit : l.cameraYMax;
    const t = this.camTarget;
    if (this.startLockedTimer > 0) {
      const p = this.keepWithinLockBounds(h.x, h.y);
      t.x = p.x;
      t.y = p.y;
      t.enterLockZoneInstant(this.xLockMin, this.xLockMax, this.yLockMin, this.yLockMax);
      this.x = p.x;
      this.y = p.y;
    } else {
      t.enterLockZone(this.xLockMin, this.xLockMax, this.yLockMin, this.yLockMax, h);
    }
  }

  /** CameraLockArea.OnDisable → ReleaseLock; re-enabled areas lock again on their next trigger contact. */
  setLockEnabled(name: string, enabled: boolean, h: HeroCamState) {
    for (const l of this.locks) {
      if (l.area.name !== name || l.disabled === !enabled) continue;
      l.disabled = !enabled;
      if (!enabled) {
        l.inside = false;
        this.releaseLock(l, h);
      }
    }
  }

  private releaseLock(l: Lock, h: HeroCamState) {
    this.lockZoneList = this.lockZoneList.filter((x) => x !== l);
    if (l !== this.currentLockArea) return;
    const t = this.camTarget;
    if (this.lockZoneList.length > 0) {
      const c = (this.currentLockArea = this.lockZoneList[this.lockZoneList.length - 1]);
      this.xLockMin = c.cameraXMin;
      this.xLockMax = c.cameraXMax;
      this.yLockMin = c.cameraYMin;
      this.yLockMax = c.cameraYMax;
      t.enteredFromLockZone = true;
      t.enterLockZone(this.xLockMin, this.xLockMax, this.yLockMin, this.yLockMax, h);
      return;
    }
    t.enteredFromLockZone = false;
    t.exitLockZone(h);
    this.currentLockArea = null;
    if (!h.dead) this.mode = CamMode.FOLLOWING;
  }

  /** CameraController.DoPositionToHero (forceDirect = false). */
  positionToHero(h: HeroCamState) {
    const t = this.camTarget;
    t.positionToStart(h);
    const targetDeltaX = t.x + t.xOffset + t.dashOffset;
    const np = this.keepWithinSceneBounds(t.x, t.y);
    const leftSide = np.x <= 14.6;
    const atHorizontal = np.x <= 14.6 || np.x >= this.xLimit;
    if (this.currentLockArea) {
      this.x = np.x + t.xOffset;
      this.y = np.y;
      const p = this.keepWithinLockBounds(this.x, this.y);
      this.x = p.x;
      this.y = p.y;
    } else {
      this.x = np.x + (h.facingRight ? 1 : -1);
      this.y = np.y;
    }
    if (atHorizontal) {
      if ((leftSide && !h.facingRight) || (!leftSide && h.facingRight)) {
        this.x = np.x;
        this.y = np.y;
      } else if (targetDeltaX <= 14.6 || targetDeltaX >= this.xLimit) {
        this.x = np.x;
        this.y = np.y;
      } else {
        this.x = h.x + (h.facingRight ? 1 : -1);
        this.y = np.y;
      }
    }
    this.velocityX.v = this.velocityY.v = 0;
  }

  lateUpdate(dt: number, h: HeroCamState) {
    if (this.mode !== CamMode.FROZEN) {
      const t = this.camTarget;
      if (h.lookingUp) this.lookOffset = h.y - t.y + 6;
      else if (h.lookingDown) this.lookOffset = h.y - t.y - 6;
      else this.lookOffset = 0;
      const targetDeltaX = t.x + t.xOffset + t.dashOffset;
      const targetDeltaY = t.y + t.fallOffset + this.lookOffset;
      let destX = targetDeltaX, destY = targetDeltaY;
      const l = this.currentLockArea;
      if (this.mode === CamMode.LOCKED && l) {
        if (this.lookOffset > 0 && l.preventLookUp && destY > l.cameraYMax) destY = this.y > l.cameraYMax ? destY - this.lookOffset : l.cameraYMax;
        if (this.lookOffset < 0 && l.preventLookDown && destY < l.cameraYMin) destY = this.y < l.cameraYMin ? destY - this.lookOffset : l.cameraYMin;
      }
      const p = this.keepWithinSceneBounds(destX, destY);
      destX = p.x;
      destY = p.y;
      const nx = smoothDamp(this.x, destX, this.velocityX, this.dampTimeX, dt);
      const ny = smoothDamp(this.y, destY, this.velocityY, this.dampTimeY, dt);
      this.x = nx;
      this.y = ny;
    }
    if (this.x < 14.6) this.x = 14.6;
    if (this.x > this.xLimit) this.x = this.xLimit;
    if (this.y < 8.3) this.y = 8.3;
    if (this.y > this.yLimit) this.y = this.yLimit;
    if (this.startLockedTimer > 0) this.startLockedTimer -= dt;
  }
}

/** CameraTarget + CameraController pair driven from Fight's Update / LateUpdate. */
export class GameCamera {
  private ctrl: CameraController;

  constructor(cfg: CameraConfig) {
    this.ctrl = new CameraController(cfg);
  }

  get x() {
    return this.ctrl.x;
  }

  get y() {
    return this.ctrl.y;
  }

  /** CameraTarget.SetSuperDash */
  set superDashing(on: boolean) {
    this.ctrl.camTarget.superDashing = on;
  }

  /** Scene start: lock triggers (instant while startLockedTimer > 0) then DoPositionToHero. */
  init(h: HeroCamState) {
    this.lastHero = h;
    const t = this.ctrl.camTarget;
    t.x = h.x;
    t.y = h.y;
    this.ctrl.x = h.x;
    this.ctrl.y = h.y;
    this.ctrl.triggers(h);
    this.ctrl.positionToHero(h);
  }

  private lastHero: HeroCamState | null = null;

  /** A CameraLockArea's GameObject activated/deactivated/destroyed (Battle Control swapping locks). */
  setLockEnabled(name: string, enabled: boolean) {
    if (this.lastHero) this.ctrl.setLockEnabled(name, enabled, this.lastHero);
    else for (const l of this.ctrl.locks) if (l.area.name === name) l.disabled = !enabled;
  }

  /** Physics trigger callbacks + CameraTarget.Update (scaled deltaTime). */
  update(dt: number, h: HeroCamState) {
    this.lastHero = h;
    this.ctrl.triggers(h);
    this.ctrl.camTarget.update(dt, h);
  }

  /** CameraController.LateUpdate (scaled deltaTime). */
  lateUpdate(dt: number, h: HeroCamState) {
    this.ctrl.lateUpdate(dt, h);
  }

  setQuake(q: boolean) {
    this.ctrl.camTarget.quaking = q;
  }

  /** CameraController.FreezeInPlace(freezeTargetAlso): mode FROZEN (+ CameraTarget.FreezeInPlace → FREE). */
  freezeInPlace(freezeTargetAlso = false) {
    this.ctrl.mode = CamMode.FROZEN;
    if (freezeTargetAlso) this.ctrl.camTarget.mode = TargetMode.FREE;
  }

  get frozen() {
    return this.ctrl.mode === CamMode.FROZEN;
  }
}
