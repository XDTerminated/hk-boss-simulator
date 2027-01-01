// "Splat Explode Orange" (Falling Barrel/Splat, Corpse Big Fly Burster/Burst Effects): SpriteRenderer + Animator clip
// "splat_explode_orange" (sharedassets32 #61): 7 sprites at 20 fps, once; m_Color (1, 0.476, 0) is baked into the
// exported frames; alpha 1 until 0.30 s, then linearly to 0 at 0.35 s.
import { assetUrl, loadImage, loadJson } from "../engine/assets";
import type { GO, StaticSprite } from "../fsm/gameObject";

const DIR = "/extracted/effects/splat";

export async function loadSplat(): Promise<StaticSprite[]> {
  const meta = await loadJson<{ file: string; w: number; h: number; ppu: number; pivot: [number, number] }[]>(`${DIR}/frames.json`);
  return Promise.all(meta.map(async (m) => ({
    img: await loadImage(assetUrl(`${DIR}/${m.file}`)).catch(() => null), w: m.w, h: m.h, ppu: m.ppu, pivot: m.pivot,
  })));
}

/** Play the clip on `go` each time it is enabled (the Animator restarts with its GameObject). */
export function splatAnimation(go: GO, frames: StaticSprite[]) {
  let t = 0;
  const show = () => {
    go.sprite = frames[Math.min(frames.length - 1, Math.floor(t * 20 + 1e-6))] ?? null;
    go.color = [1, 1, 1, Math.min(1, Math.max(0, (0.35 - t) / 0.05))];
  };
  go.onEnable = () => {
    t = 0;
    show();
  };
  go.onUpdate = (dt) => {
    t += dt;
    show();
  };
}
