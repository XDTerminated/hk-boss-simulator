// Per-scene camera/post-processing settings read from an exported scene (tools/export_scene.py):
// SceneManager colour curves + saturation + heroLightColor, the BlurPlane depth/vibrance, camera lock areas.
import type { CameraConfig } from "./camera";

/** Keyframes as exported: [time, value, inTangent, outTangent]. */
export type CurveKeys = number[][];

export interface SceneLook {
  camera: CameraConfig;
  /** ColorCorrectionCurves inputs (SceneManager.Start copies these onto the scene camera). */
  grading?: { red: CurveKeys; green: CurveKeys; blue: CurveKeys; saturation: number };
  /** SceneManager.heroLightColor (rgba). */
  heroLightColor?: number[];
  /** Closest BlurPlane: world z and its material's _Vibrancy (LightBlurredBackground → _BlurPlaneVibrance). */
  blurPlane?: { z: number; vibrance: number };
  /** Index of the "Over" sorting layer (Knight/Vignette). */
  overLayer?: number;
}

/** Function returned by sceneCamera(): Arena.cameraTarget with the scene's look attached. */
export type LookCarrier = { sceneLook?: SceneLook };

/** SceneManager.AdjustSaturationForPlatform: originalSaturation + 0.17 (decompiled SceneManager.cs). */
export const SATURATION_OFFSET = 0.17;
