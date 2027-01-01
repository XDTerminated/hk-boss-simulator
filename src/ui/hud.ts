// In-fight HUD drawn from the game's HUD layout (public/extracted/ui/hud/hud.json) and sprites:
// soul orb frame, soul liquid (masked by soul_orb_mask), masks, lifeblood and soul vessels.
// HUD-camera units: orthographic size 8.7107, anchored top-left, +y up.
import { assetUrl, loadImage } from "../engine/assets";
import type { Fight } from "../game/fight";
import { SpriteLibrary } from "../engine/tk2d";
import { ParticleLib } from "../render/particles";
import { HEALTH_PARTICLES, HudHealth, type HudSprite } from "./hudHealth";
import { Time } from "../engine/time";
import { HudSoul, SOUL_TREE } from "./hudSoul";
import { GeoCounter } from "./geoCounter";
import { DreamMsg, loadDreamText } from "./dreamMsg";
import { drawAreaTitle, loadAreaTitle } from "./areaTitle";

interface StaticMeta { file: string; ox: number; oy: number; ppu: number; w: number; h: number }

interface HudJson {
  camera: { orthographicSize: number; halfWidthUnits16x9: number };
  sprites: { statics: Record<string, StaticMeta> };
  health: { positions: [number, number][]; maskScale: [number, number] };
  soul: { liquidWorldX: number; liquidWorldYAt0: number; liquidYPerMP: number; maskRect: { cx: number; cy: number; w: number; h: number }; };
  elements: Record<string, { pos: [number, number]; scale: [number, number] }> & {
    vessels?: { pos: [number, number]; scale: [number, number] }[];
  };
}

export class Hud {
  private data: HudJson | null = null;
  private img: Record<string, HTMLImageElement> = {};
  private soul: HudSoul | null = null;
  private liquidLib: SpriteLibrary | null = null;
  private animLib: SpriteLibrary | null = null;
  private particles: ParticleLib | null = null;
  private health: HudHealth | null = null;
  private dreamMsg: DreamMsg | null = null;
  private geo: GeoCounter | null = null;

  async load() {
    void loadAreaTitle();
    void loadDreamText();
    try {
      const res = await fetch(assetUrl("/extracted/ui/hud/hud.json"));
      if (!res.ok) return;
      this.data = await res.json();
      this.animLib = await SpriteLibrary.load("/extracted/ui/hud/hud_anim");
      this.liquidLib = await SpriteLibrary.load("/extracted/ui/hud/soul_fill");
      this.particles = await ParticleLib.require([...HEALTH_PARTICLES, SOUL_TREE]);
      const names = ["vignette_low_health", "light_effect_v02", "soul_orb_mask", "soul_orb_eyes", "soul_orb_glow0000", "soul_orb_glow0015", "white_light", "Dream_Nail_Dialogue_Backboard", "pop_up_backboard"];
      await Promise.all(names.map(async (n) => {
        const meta = this.data!.sprites.statics[n];
        const file = meta?.file ?? `${n}.png`;
        try {
          this.img[n] = await loadImage(`/extracted/ui/hud/${file}`);
        } catch {
          /* missing sprite: skipped */
        }
      }));
    } catch {
      this.data = null;
    }
  }

  reset(f: Fight) {
    const sprite = (n: string): HudSprite | undefined => {
      const m = this.data?.sprites.statics[n];
      return m && this.img[n] ? { img: this.img[n], w: m.w, h: m.h, ppu: m.ppu } : undefined;
    };
    this.health = this.animLib && new HudHealth(this.animLib, this.particles, { vignette: sprite("vignette_low_health"), light: sprite("light_effect_v02") }, f);
    const gs = this.data?.elements.geoSprite, gt = this.data?.elements.geoText;
    this.geo = this.animLib && gs && gt ? new GeoCounter(this.animLib, { sprite: gs.pos, text: gt.pos }, f) : null;
    this.dreamMsg = new DreamMsg(f, sprite("Dream_Nail_Dialogue_Backboard"), sprite("pop_up_backboard"));
    this.soul = this.animLib && this.data && new HudSoul(this.animLib, this.particles, {
      liquidLib: this.liquidLib, mask: sprite("soul_orb_mask") ?? (this.img.soul_orb_mask && { img: this.img.soul_orb_mask, w: 1, h: 1, ppu: 1 }),
      eyes: sprite("soul_orb_eyes"), glow: sprite("soul_orb_glow0000"), pulse: sprite("soul_orb_glow0015"), white: sprite("white_light"),
      vessels: this.data.elements.vessels ?? [], maskRect: this.data.soul.maskRect,
    }, f);
  }

  draw(ctx: CanvasRenderingContext2D, f: Fight, dt: number) {
    const d = this.data;
    if (!d) return;
    // HUD camera rect = the scene camera viewport (ForceCameraAspect); orthographicSize × heightMult with
    // Anchor TL moved up by the extra size, so the layout stays pinned to the viewport's top-left
    const vp = f.viewport ?? { x: 0, y: 0, w: ctx.canvas.width, h: ctx.canvas.height, heightMult: 1 };
    const ortho = d.camera.orthographicSize;
    const ppu = vp.h / (2 * ortho * vp.heightMult);
    const half = d.camera.halfWidthUnits16x9;
    // anchored top-left: HUD x is measured from the 16:9 left edge
    const sx = (x: number) => vp.x + (x + half) * ppu;
    const sy = (y: number) => vp.y + (ortho - y) * ppu;
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // soul orb: frame, liquid, eyes, glow and vessels
    const gdt = f.debug.paused ? 0 : dt * f.debug.timeScale * Time.timeScale;
    this.soul?.update(gdt);
    this.soul?.draw(ctx, sx(0), sy(0), ppu);

    // masks, lifeblood, Baldur Shell icon and the one-mask effects
    this.health?.draw(ctx, dt, sx(0), sy(0), ppu, this.soul?.particleDrawables);
    this.geo?.draw(ctx, f, gdt, sx(0), sy(0), ppu);
    this.dreamMsg?.draw(ctx, f, dt, vp, ppu);
    // HudCamera/Area Title Holder/Area Title (boss title card)
    drawAreaTitle(ctx, f, vp);
  }
}
