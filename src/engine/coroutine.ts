// Unity-style coroutines on top of JS generators.
//   yield            -> `yield return null` (resume next frame, after Update)
//   yield* other()   -> `yield return StartCoroutine(other())`
//   yield* waitSeconds(t) / waitUnscaled(t) -> WaitForSeconds / WaitForSecondsRealtime
// StartCoroutine runs the body synchronously up to the first yield, exactly like Unity.
import { Time } from "./time";

export type Coroutine = Generator<void, void, void>;

export interface CoroutineHandle {
  readonly gen: Coroutine;
  done: boolean;
  owner?: unknown;
}

export class CoroutineRunner {
  private running: CoroutineHandle[] = [];
  private started: CoroutineHandle[] = [];

  start(gen: Coroutine, owner?: unknown): CoroutineHandle {
    const h: CoroutineHandle = { gen, done: false, owner };
    if (gen.next().done) h.done = true;
    else this.started.push(h);
    return h;
  }

  stop(h: CoroutineHandle | null | undefined) {
    if (!h || h.done) return;
    h.done = true;
    h.gen.return();
  }

  stopAll(owner?: unknown) {
    for (const h of [...this.running, ...this.started]) if (owner === undefined || h.owner === owner) this.stop(h);
  }

  /** Resume every coroutine started before this frame. Call once per frame after Update. */
  tick() {
    const list = this.running;
    this.running = [];
    for (const h of list) {
      if (h.done) continue;
      if (h.gen.next().done) h.done = true;
      else this.running.push(h);
    }
    this.running.push(...this.started.filter((h) => !h.done));
    this.started = [];
  }
}

export function* waitSeconds(t: number): Coroutine {
  for (let e = 0; e < t; e += Time.deltaTime) yield;
}

export function* waitUnscaled(t: number): Coroutine {
  for (let e = 0; e < t; e += Time.unscaledDeltaTime) yield;
}
