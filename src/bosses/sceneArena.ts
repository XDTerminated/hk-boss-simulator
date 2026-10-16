// Shared pieces for arenas built from extracted game scenes.
import type { Vec2 } from "../engine/physics";
import type { Fight } from "../game/fight";
import type { Scene } from "../render/scene";
import type { LookCarrier, SceneLook } from "../render/sceneLook";

interface SceneExtras {
  sceneSettings?: {
    saturation: number; redChannel: number[][]; greenChannel: number[][]; blueChannel: number[][]; heroLightColor?: number[];
  };
  meshRenderers?: { name: string; pos: number[]; materials?: number[]; active?: boolean }[];
  materials: { name: string; floats?: Record<string, number> }[];
  sortingLayers: { index: number; name: string }[];
}

/** Camera/post settings of an exported scene (see render/sceneLook.ts). */
export function sceneLook(scene: Scene): SceneLook {
  const d = scene.data as unknown as SceneExtras & typeof scene.data;
  const ss = d.sceneSettings;
  const plane = (d.meshRenderers ?? []).filter((m) => m.name.startsWith("BlurPlane") && m.active !== false)
    .sort((a, b) => a.pos[2] - b.pos[2])[0];
  const vib = plane?.materials?.length ? d.materials[plane.materials[0]]?.floats?._Vibrancy : undefined;
  const over = d.sortingLayers.findIndex((l) => l.name === "Over");
  return {
    camera: { width: d.bounds.w, height: d.bounds.h, locks: scene.cameraLocks() },
    grading: ss ? { red: ss.redChannel, green: ss.greenChannel, blue: ss.blueChannel, saturation: ss.saturation } : undefined,
    heroLightColor: ss?.heroLightColor,
    blurPlane: plane ? { z: plane.pos[2], vibrance: vib ?? 0 } : undefined,
    overLayer: over >= 0 ? over : undefined,
  };
}

/**
 * Arena.cameraTarget for a scene arena. The camera itself (CameraTarget/CameraController/CameraLockArea port)
 * lives in render/camera.ts and is driven by Fight; this function carries the scene's lock areas and look
 * (`sceneLook`) and, when called, returns the hero position clamped like the old simple camera did.
 */
export function sceneCamera(scene: Scene) {
  const look = sceneLook(scene);
  const W = look.camera.width, H = look.camera.height;
  const fn = ((_fight: Fight, hero: Vec2): Vec2 => ({
    x: Math.min(W - 14.6, Math.max(14.6, hero.x)),
    y: Math.min(H - 8.3, Math.max(8.3, hero.y)),
  })) as ((fight: Fight, hero: Vec2) => Vec2) & LookCarrier;
  fn.sceneLook = look;
  return fn;
}
