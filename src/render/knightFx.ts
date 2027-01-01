// Knight/HeroLight and Knight/Vignette: two sprites parented to the Knight.
//   HeroLight: light_effect_v02, local (0, -0.6, 0.0312), scale 3, material UI/BlendModes/LinearLight,
//     SpriteRenderer.color = SceneManager.heroLightColor (SceneManager.Start / SceneColorManager overwrite the
//     prefab's 0.985 grey), sorting layer Default/0.
//     "HeroLight Control" FSM: DAMAGE → iTweenScaleTo 1.5 in 0.25 s (linear), Wait 2 s, → 3 in 2 s (linear);
//     DEATH → 1.5 in 2 s.
//   Vignette: vignette_large_v01, local (0, -0.58, -1), sorting layer "Over", Sprites-Default, white.
//     "Darkness Control" FSM (darkness 0): Idle Scale 5.5; DAMAGE → ScaleTo 4 in 0.25 s (linear), Wait 1 s,
//     → 5.5 in 2 s (linear); DEATH → 4 in 2 s.
//   Both receive DAMAGE from Knight/Effects/Damage Effect "Knight Damage" (state Gen).
// LinearLight = dst + α·(2·src − 1). light_effect_v02 has every channel ≥ 0.5 wherever α > 0, so the term is
// never negative and the blend is exactly an additive draw of a pre-baked (2·src − 1) image.
import { HEADLESS, loadImage } from "../engine/assets";
import type { Drawable, View } from "./view";

interface SpriteMeta { file: string; w: number; h: number; ppu: number; pivot: number[]; rect?: number[]; texRect?: number[] }

/** One FSM-driven scale tween (ScaleTo / iTweenScaleTo, linear, scaled time) followed by optional steps. */
class ScaleSeq {
  scale: number;
  private steps: { kind: "tween" | "wait"; to: number; dur: number }[] = [];
  private from = 0;
  private t = 0;

  constructor(initial: number) {
    this.scale = initial;
  }

  run(steps: { kind: "tween" | "wait"; to: number; dur: number }[]) {
    this.steps = steps;
    this.begin();
  }

  private begin() {
    this.from = this.scale;
    this.t = 0;
  }

  update(dt: number) {
    while (this.steps.length) {
      const s = this.steps[0];
      this.t += dt;
      dt = 0;
      if (s.kind === "tween") this.scale = this.from + (s.to - this.from) * Math.min(1, this.t / s.dur);
      if (this.t > s.dur) {
        if (s.kind === "tween") this.scale = s.to;
        this.steps.shift();
        this.begin();
        continue; // the next state is entered this frame (its first update adds no time)
      }
      break;
    }
  }
}

export class KnightFx {
  private light: { img: CanvasImageSource; meta: SpriteMeta } | null = null;
  private vignette: { img: HTMLImageElement; meta: SpriteMeta } | null = null;
  private lightScale = new ScaleSeq(3);
  private vigScale = new ScaleSeq(5.5);
  /** SceneManager.heroLightColor (Crossroads: (1, 1, 1, 0.65882)). */
  lightColor = [1, 1, 1, 0.65882];
  overLayer = 13;

  async load() {
    if (HEADLESS) return;
    try {
      const hud = await (await fetch("/extracted/ui/hud/hud.json")).json();
      const lm = hud.sprites.statics.light_effect_v02 as SpriteMeta;
      const img = await loadImage(`/extracted/ui/hud/${lm.file}`);
      this.light = { img: bakeLinearLight(img), meta: lm };
    } catch {
      this.light = null;
    }
    try {
      const hud = await (await fetch("/extracted/ui/hud/hud.json")).json();
      const wm = hud.sprites.statics.white_light as SpriteMeta;
      this.white = { img: await loadImage(`/extracted/ui/hud/${wm.file}`), meta: wm };
    } catch {
      this.white = null;
    }
    try {
      const menu = await (await fetch("/extracted/ui/menu/anims.json")).json();
      const vm = menu.singles.vignette_large as SpriteMeta;
      this.vignette = { img: await loadImage(`/extracted/ui/menu/${vm.file}`), meta: vm };
    } catch {
      this.vignette = null;
    }
  }

  /**
   * Knight/Effects/White Flash NA: white_light ×10 on "Over"; its FSM eases _Color's alpha 0.603 → 0 over 1 s
   * (linear), then switches it off. The SpriteRenderer's own alpha is 0.5176.
   */
  private white: { img: HTMLImageElement; meta: SpriteMeta } | null = null;
  private whiteT = 1;

  nailArtFlash() {
    if (this.whiteT >= 1) this.whiteT = 0; // SetActive(true) while still active does nothing
  }

  damage() {
    this.lightScale.run([{ kind: "tween", to: 1.5, dur: 0.25 }, { kind: "wait", to: 0, dur: 2 }, { kind: "tween", to: 3, dur: 2 }]);
    this.vigScale.run([{ kind: "tween", to: 4, dur: 0.25 }, { kind: "wait", to: 0, dur: 1 }, { kind: "tween", to: 5.5, dur: 2 }]);
  }

  death() {
    this.lightScale.run([{ kind: "tween", to: 1.5, dur: 2 }]);
    this.vigScale.run([{ kind: "tween", to: 4, dur: 2 }]);
  }

  update(dt: number) {
    this.lightScale.update(dt);
    this.vigScale.update(dt);
    if (this.whiteT < 1) this.whiteT += dt;
  }

  /** hx/hy: Knight transform (interpolated); flip: Knight localScale.x sign. */
  drawables(hx: number, hy: number, flip: number): Drawable[] {
    const out: Drawable[] = [];
    const L = this.light, V = this.vignette, W = this.white;
    if (W && this.whiteT < 1) {
      const z = 0.004 + 0.01, a = 0.5176 * 0.603 * (1 - this.whiteT);
      out.push({
        sortLayer: this.overLayer, order: 0, z,
        draw: (v: View) => {
          v.setDepth(z);
          v.ctx.save();
          v.ctx.globalAlpha = a;
          drawSprite(v.ctx, W.img, W.meta, hx, hy, 10 * flip, 10);
          v.ctx.restore();
        },
      });
    }
    if (L) {
      const z = 0.004 + 0.0312;
      out.push({
        sortLayer: 0, order: 0, z,
        draw: (v: View) => {
          const c = this.lightColor;
          v.setDepth(z);
          v.ctx.save();
          v.ctx.globalCompositeOperation = "lighter";
          v.ctx.globalAlpha = c[3];
          drawSprite(v.ctx, L.img, L.meta, hx, hy - 0.6, this.lightScale.scale * flip, this.lightScale.scale);
          v.ctx.restore();
        },
      });
    }
    if (V) {
      const z = 0.004 - 1;
      out.push({
        sortLayer: this.overLayer, order: 0, z,
        draw: (v: View) => {
          v.setDepth(z);
          v.ctx.save();
          drawSprite(v.ctx, V.img, V.meta, hx, hy - 0.58, this.vigScale.scale * flip, this.vigScale.scale);
          v.ctx.restore();
        },
      });
    }
    return out;
  }
}

/** Draw a Unity Sprite centred on its pivot at (x, y) world units, scaled by (sx, sy); +y up transform. */
function drawSprite(ctx: CanvasRenderingContext2D, img: CanvasImageSource, m: SpriteMeta, x: number, y: number, sx: number, sy: number) {
  const rw = m.rect?.[0] ?? m.w, rh = m.rect?.[1] ?? m.h;
  const [ox, oy, tw, th] = m.texRect ?? [0, 0, m.w, m.h];
  // texture rect inside the sprite rect, pixels from the rect's bottom-left, relative to the pivot
  const x0 = (ox - rw * m.pivot[0]) / m.ppu, y0 = (oy - rh * m.pivot[1]) / m.ppu;
  const w = tw / m.ppu, h = th / m.ppu;
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  // image rows go down: flip so the PNG's top row lands at y0 + h
  ctx.transform(1, 0, 0, -1, 0, 2 * y0 + h);
  ctx.drawImage(img, x0, y0, w, h);
}

/** rgb → 2·rgb − 1 (clamped at 0, never needed for this sprite), alpha kept. */
function bakeLinearLight(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const x = c.getContext("2d")!;
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    p[i] = Math.max(0, 2 * p[i] - 255);
    p[i + 1] = Math.max(0, 2 * p[i + 1] - 255);
    p[i + 2] = Math.max(0, 2 * p[i + 2] - 255);
  }
  x.putImageData(d, 0, 0);
  return c;
}
