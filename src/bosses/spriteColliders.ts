import { loadJson } from "../engine/assets";
import type { SpriteLibrary } from "../engine/tk2d";
import type { SpriteCollider } from "../fsm/gameObject";

/** colliders.json (tools/export_tk2d_colliders.py) → per library frame. */
export async function loadSpriteColliders(lib: SpriteLibrary, base: string): Promise<SpriteCollider[]> {
  const data = await loadJson<{ sprites: Record<string, { type: string; box?: number[] }> }>(`${base}/colliders.json`);
  return lib.frames.map((f) => {
    const s = data.sprites[f.n];
    if (!s || s.type === "Unset") return undefined;
    if (s.type === "Box" && s.box) return { offset: { x: s.box[0], y: s.box[1] }, size: { x: s.box[2], y: s.box[3] } };
    return null;
  });
}
