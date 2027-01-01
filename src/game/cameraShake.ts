import { Time } from "../engine/time";

/** One ShakePositionV2 state: extent (units), duration (scaled s), priority. */
const SHAKES: Record<string, { extent: number; duration: number; priority: number }> = {
  SmallShake: { extent: 0.08, duration: 0.5, priority: 3 },
  EnemyKillShake: { extent: 0.105, duration: 0.5, priority: 6 },
  SuperDashShake: { extent: 0.25, duration: 1, priority: 8 },
  AverageShake: { extent: 0.15, duration: 1, priority: 7 },
  BigShake: { extent: 0.5, duration: 1, priority: 10 },
};

/** Looping rumbles in the order the FSM's Normal state tests their bools. */
const RUMBLES = [
  ["RumblingMed", 0.15],
  ["RumblingSmall", 0.08],
  ["RumblingFocus", 0.015],
  ["RumblingFocus2", 0.03],
  ["RumblingFall", 0.015],
] as const;

const FPS_LIMIT = 60;

/** GameCameras/CameraParent "CameraShake" FSM. */
export class CameraShake {
  x = 0;
  y = 0;
  private rumbling = new Set<string>();
  private current: { extent: number; duration: number; priority: number } | null = null;
  private timer = 0;
  /** "Big Shake Time": ends a BigShake one second after it was last asked for, even if its own timer restarted. */
  private bigTime = 0;
  private nextRoll = 0;

  /** BigShake, AverageShake, … (rumble events only matter together with their bool, which `setVar` handles). */
  event(name: string) {
    const s = SHAKES[name];
    if (!s) return;
    if (name === "BigShake") this.bigTime = 1;
    // "To X Shake": taken only over a lower priority; otherwise GotoPreviousState re-enters (restarts) the current one
    if (!this.current || this.current.priority < s.priority) this.current = s;
    this.timer = 0;
  }

  setVar(name: string, value: boolean) {
    if (value) this.rumbling.add(name);
    else this.rumbling.delete(name);
  }

  /** CANCEL SHAKE (pausing). Rumbles resume by themselves. */
  cancel() {
    this.current = null;
    this.x = this.y = 0;
  }

  update(dt: number) {
    const s = this.current;
    let extent = 0;
    if (s) {
      this.timer += dt;
      if (s === SHAKES.BigShake) this.bigTime -= dt;
      if (this.timer > s.duration || (s === SHAKES.BigShake && this.bigTime <= 0)) this.current = null;
      else extent = s.extent * (1 - this.timer / s.duration);
    }
    if (!this.current) extent = RUMBLES.find(([n]) => this.rumbling.has(n))?.[1] ?? 0;
    if (extent === 0) {
      this.x = this.y = 0;
      return;
    }
    // FPS Limit: a new offset at most 60 times per unscaled second (half a millisecond of slack for 60 Hz jitter)
    if (Time.unscaledTime < this.nextRoll - 5e-4) return;
    this.nextRoll = Time.unscaledTime + 1 / FPS_LIMIT;
    this.x = (Math.random() * 2 - 1) * extent;
    this.y = (Math.random() * 2 - 1) * extent;
  }
}
