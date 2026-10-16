// Shared pieces for arenas built from extracted game scenes.
import type { Vec2 } from "../engine/physics";
import type { Fight } from "../game/fight";
import type { Scene } from "../render/scene";

/** CameraController + CameraLockArea: lock areas give min/max limits for the camera centre. */
export function sceneCamera(scene: Scene) {
  const locks = scene.cameraLocks();
  const W = scene.data.bounds.w, H = scene.data.bounds.h;
  let current: (typeof locks)[number] | null = null;
  return (fight: Fight, hero: Vec2): Vec2 => {
    const inside = locks.filter((l) => hero.x >= l.box.x0 && hero.x <= l.box.x1 && hero.y >= l.box.y0 && hero.y <= l.box.y1);
    if (!current || !inside.includes(current)) current = inside[inside.length - 1] ?? null;
    let xMin = 14.6, xMax = W - 14.6, yMin = 8.3, yMax = H - 8.3;
    if (current) {
      const p = current.params;
      xMin = p.cameraXMin === -1 ? 14.6 : p.cameraXMin;
      xMax = p.cameraXMax === -1 ? W - 14.6 : p.cameraXMax;
      yMin = p.cameraYMin === -1 ? 8.3 : p.cameraYMin;
      yMax = p.cameraYMax === -1 ? H - 8.3 : p.cameraYMax;
    }
    const c = fight.hero.cState;
    const look = c.lookingUp ? 6 : c.lookingDown ? -6 : 0;
    return { x: Math.min(xMax, Math.max(xMin, hero.x)), y: Math.min(yMax, Math.max(yMin, hero.y + look)) };
  };
}
