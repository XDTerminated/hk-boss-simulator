// Unity's static Time, driven by the game loop.
import { FIXED_DT } from "./physics";

export const Time = {
  /** Scaled frame delta (inside FixedUpdate this is fixedDeltaTime, like Unity). */
  deltaTime: 0,
  unscaledDeltaTime: 0,
  /** Scaled seconds since the level started. */
  time: 0,
  unscaledTime: 0,
  fixedDeltaTime: FIXED_DT,
  frameCount: 0,
  /** TimeController.GenericTimeScale (hit-stop etc.). Multiplied with the debug speed. */
  timeScale: 1,
  inFixedStep: false,
};
