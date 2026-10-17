// In-fight HUD drawn from the game's HUD layout (public/extracted/ui/hud/hud.json) and sprites:
// soul orb frame, soul liquid (masked by soul_orb_mask), masks, lifeblood and soul vessels.
// HUD-camera units: orthographic size 8.7107, anchored top-left, +y up.
import { assetUrl, loadImage } from "../engine/assets";
import type { Fight } from "../game/fight";
import { drawAreaTitle, loadAreaTitle } from "./areaTitle";

interface StaticMeta { file: string; ox: number; oy: number; ppu: number; w: number; h: number }

interface HudJson {
  camera: { orthographicSize: number; halfWidthUnits16x9: number };
  sprites: { statics: Record<string, StaticMeta> };
  health: { positions: [number, number][]; maskScale: [number, number] };
  soul: { liquidWorldX: number; liquidWorldYAt0: number; liquidYPerMP: number; maskRect: { cx: number; cy: number; w: number; h: number }; cantHealTint: number[] };
  elements: Record<string, { pos: [number, number]; scale: [number, number] }> & {
    vessels?: { pos: [number, number]; scale: [number, number] }[];
  };
}

export class Hud {
  private data: HudJson | null = null;
  private img: Record<string, HTMLImageElement> = {};
  private soulShown = 0;
  private lastHealth = -1;
  private flash: number[] = [];
  private scratch: HTMLCanvasElement | null = null;
  /** Liquid tk2dSprite colour: "Liquid Control" eases 1 ↔ cantHealTint (0.431) over 0.2 s (linear). */
  private liquidTint = 1;

  async load() {
    void loadAreaTitle();
    try {
      const res = await fetch(assetUrl("/extracted/ui/hud/hud.json"));
      if (!res.ok) return;
      this.data = await res.json();
      const names = ["hud_frame", "health_full", "health_empty", "health_blue", "soul_liquid", "soul_orb_mask", "vessel_empty", "vessel_full", "soul_orb_glow0000"];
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
    this.soulShown = f.hero.playerData.MPCharge;
    this.lastHealth = f.hero.playerData.health;
    this.flash = [];
    this.liquidTint = f.hero.playerData.MPCharge < 33 ? this.cantHealTint() : 1;
  }

  private cantHealTint() {
    return this.data?.soul.cantHealTint?.[0] ?? 0.431;
  }

  draw(ctx: CanvasRenderingContext2D, f: Fight, dt: number) {
    const d = this.data;
    if (!d) return;
    const pd = f.hero.playerData;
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

    const drawStatic = (name: string, x: number, y: number, scale = 1, alpha = 1) => {
      const im = this.img[name];
      const m = d.sprites.statics[name];
      if (!im || !m) return;
      ctx.globalAlpha = alpha;
      ctx.drawImage(im, sx(x + m.ox * scale), sy(y + m.oy * scale), (m.w / m.ppu) * scale * ppu, (m.h / m.ppu) * scale * ppu);
      ctx.globalAlpha = 1;
    };

    const frame = d.elements.hudFrame;
    drawStatic("hud_frame", frame?.pos[0] ?? -11.58, frame?.pos[1] ?? 6.62);

    // soul liquid rises 0.0171 units per MP, masked by the orb shape
    this.soulShown += (pd.MPCharge - this.soulShown) * Math.min(1, dt * 12);
    {
      const target = pd.MPCharge < 33 ? this.cantHealTint() : 1;
      const step = ((1 - this.cantHealTint()) / 0.2) * dt;
      this.liquidTint = target < this.liquidTint ? Math.max(target, this.liquidTint - step) : Math.min(target, this.liquidTint + step);
    }
    const liq = this.img.soul_liquid, mask = this.img.soul_orb_mask, lm = d.sprites.statics.soul_liquid;
    const mr = d.soul.maskRect;
    if (liq && mask && lm && this.soulShown > 0.5) {
      const W = Math.ceil(mr.w * ppu), Hh = Math.ceil(mr.h * ppu);
      if (!this.scratch) this.scratch = document.createElement("canvas");
      const c = this.scratch;
      if (c.width !== W || c.height !== Hh) { c.width = W; c.height = Hh; }
      const s = c.getContext("2d")!;
      s.globalCompositeOperation = "source-over";
      s.clearRect(0, 0, W, Hh);
      const ly = d.soul.liquidWorldYAt0 + this.soulShown * d.soul.liquidYPerMP;
      const ox = mr.cx - mr.w / 2, oy = mr.cy + mr.h / 2;
      const lscale = 1.4;
      s.drawImage(liq, (d.soul.liquidWorldX + lm.ox * lscale - ox) * ppu, (oy - (ly + lm.oy * lscale)) * ppu, (lm.w / lm.ppu) * lscale * ppu, (lm.h / lm.ppu) * lscale * ppu);
      if (this.liquidTint < 0.999) {
        // tk2dSprite colour multiply (can't heal: 0.431), keeping the liquid's own alpha
        const v = Math.round(this.liquidTint * 255);
        s.globalCompositeOperation = "multiply";
        s.fillStyle = `rgb(${v},${v},${v})`;
        s.fillRect(0, 0, W, Hh);
        s.globalCompositeOperation = "destination-in";
        s.drawImage(liq, (d.soul.liquidWorldX + lm.ox * lscale - ox) * ppu, (oy - (ly + lm.oy * lscale)) * ppu, (lm.w / lm.ppu) * lscale * ppu, (lm.h / lm.ppu) * lscale * ppu);
      }
      s.globalCompositeOperation = "destination-in";
      s.drawImage(mask, 0, 0, W, Hh);
      ctx.drawImage(c, sx(ox), sy(oy));
    }
    // "Orb Full" glow when soul is full
    if (pd.MPCharge >= pd.maxMP) {
      const g = d.elements.soulOrbFull;
      if (g) drawStatic("soul_orb_glow0000", g.pos[0], g.pos[1], g.scale[0], 0.6);
    }
    // soul vessels (reserve): Soul Orb/Vessels/Vessel 1..4 transforms from hud.json, scale 0.75
    const vessels = Math.round(pd.MPReserveMax / 33);
    const vpos = d.elements.vessels ?? [];
    for (let i = 0; i < vessels && i < vpos.length; i++) {
      const amt = Math.max(0, Math.min(1, (pd.MPReserve - i * 33) / 33));
      const [vx, vy] = vpos[i].pos, vs = vpos[i].scale[0];
      drawStatic("vessel_empty", vx, vy, vs);
      if (amt > 0) drawStatic("vessel_full", vx, vy, vs, amt);
    }

    // masks
    if (pd.health < this.lastHealth) for (let i = pd.health; i < this.lastHealth; i++) this.flash[i] = 0.35;
    this.lastHealth = pd.health;
    const ms = d.health.maskScale[0];
    const total = pd.maxHealth + pd.healthBlue;
    const pos = d.health.positions;
    for (let i = 0; i < total; i++) {
      // the HUD prefab places 11 masks; more (lifeblood, Joni's) continue the row at the same spacing
      const last = pos.length - 1;
      const step = last > 0 ? pos[last][0] - pos[last - 1][0] : 0.94;
      const [x, y] = i <= last ? pos[i] : [pos[last][0] + (i - last) * step, pos[last][1]];
      if (i >= pd.maxHealth) drawStatic("health_blue", x, y, ms);
      else if (i < pd.health) drawStatic("health_full", x, y, ms);
      else drawStatic("health_empty", x, y, ms, 0.9);
      if (this.flash[i] > 0) {
        this.flash[i] -= dt;
        ctx.globalCompositeOperation = "lighter";
        drawStatic("health_full", x, y, ms, Math.max(0, this.flash[i] * 2.5));
        ctx.globalCompositeOperation = "source-over";
      }
    }
    // HudCamera/Area Title Holder/Area Title (boss title card)
    drawAreaTitle(ctx, f, vp);
  }
}
