// Short-lived visual effects owned by the fight (hit cracks, slash impacts, ghost slashes, thunks).
// tk2d effects come from public/extracted/effects/hit (resources.assets library #21298).
import { loadImage } from "../engine/assets";
import { SpriteAnimator, type SpriteLibrary, type SpriteFx } from "../engine/tk2d";
import type { View } from "./view";

interface Tk2dFx {
  kind: "tk2d";
  anim: SpriteAnimator;
  lib: SpriteLibrary;
  x: number; y: number; vx: number; vy: number;
  sx: number; sy: number; rot: number; faceVelocity: boolean;
  color?: [number, number, number, number];
  z: number;
}

/** Hit Crack: Animator clip "hit_crack_simple" decoded from the game (3 sprites, scale + alpha curves). */
interface CrackFx { kind: "crack"; x: number; y: number; rot: number; t: number }

type Fx = Tk2dFx | CrackFx;

export class FxLayer {
  private list: Fx[] = [];
  private crack: { img: HTMLImageElement[]; meta: { w: number; h: number; ppu: number }[] } | null = null;

  constructor(readonly lib: SpriteLibrary | null) {}

  async loadCrack() {
    try {
      const meta = await (await fetch("/extracted/effects/hit_crack/frames.json")).json();
      const img = await Promise.all([0, 1, 2].map((i) => loadImage(`/extracted/effects/hit_crack/f${i}.png`)));
      this.crack = { img, meta: [meta[0], meta[1], meta[2]] };
    } catch {
      this.crack = null;
    }
  }

  /** Spawn a tk2d effect clip from the hit-effects library. */
  play(clip: string, x: number, y: number, o: Partial<Pick<Tk2dFx, "vx" | "vy" | "sx" | "sy" | "rot" | "faceVelocity" | "color" | "z">> = {}) {
    if (!this.lib || !this.lib.clips.has(clip)) return;
    const anim = new SpriteAnimator(this.lib);
    anim.playFromFrame(clip, 0);
    this.list.push({ kind: "tk2d", anim, lib: this.lib, x, y, vx: 0, vy: 0, sx: 1, sy: 1, rot: 0, faceVelocity: false, z: -0.01, ...o });
  }

  /** Knight/Effects/Damage Effect "Hit Crack" (local y −0.5, random rotation ±15°). */
  hitCrack(x: number, y: number) {
    this.list.push({ kind: "crack", x, y: y - 0.5, rot: ((Math.random() * 30 - 15) * Math.PI) / 180, t: 0 });
  }

  /** "Knight Damage" FSM: 2–3 of each GhostDark slash flung left (140–220°) and right (−40–40°) at 20–35. */
  heroDamage(x: number, y: number) {
    this.hitCrack(x, y);
    const fling = (clip: string, a0: number, a1: number) => {
      const n = 2 + Math.floor(Math.random() * 2);
      for (let i = 0; i < n; i++) {
        const a = ((a0 + Math.random() * (a1 - a0)) * Math.PI) / 180;
        const sp = 20 + Math.random() * 15;
        this.play(clip, x, y, { vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, sx: 2, sy: 2, faceVelocity: true, color: [0, 0, 0, 1], z: -0.02 });
      }
    };
    fling("Slash Ghost 1", 140, 220);
    fling("Slash Ghost 2", 140, 220);
    fling("Slash Ghost 1", -40, 40);
    fling("Slash Ghost 2", -40, 40);
  }

  /** HealthManager nail hit: strikeNailPrefab + slashImpactPrefab at the midpoint, rotated by direction. */
  nailImpact(x: number, y: number, dir: number) {
    const r = (deg: number) => (deg * Math.PI) / 180;
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    let rot = 0, sx = 1.5;
    if (dir === 2) { rot = r(rnd(340, 380)); sx = -1.5; }
    else if (dir === 0) rot = r(rnd(340, 380));
    else if (dir === 1) rot = r(rnd(70, 110));
    else rot = r(rnd(250, 290));
    this.play(Math.random() < 0.5 ? "Slash Impact 1" : "Slash Impact 2", x, y, { sx, sy: 1.5, rot });
  }

  update(dt: number) {
    for (const f of this.list) {
      if (f.kind === "crack") {
        f.t += dt;
        continue;
      }
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.anim.update(dt);
    }
    this.list = this.list.filter((f) => (f.kind === "crack" ? f.t < 0.25 : f.anim.playing));
  }

  draw(v: View) {
    const ctx = v.ctx;
    for (const f of this.list) {
      v.setDepth(f.kind === "crack" ? -0.03 : f.z);
      if (f.kind === "crack") this.drawCrack(ctx, f);
      else {
        const rot = f.faceVelocity ? Math.atan2(f.vy, f.vx) : f.rot;
        const fx: SpriteFx | undefined = f.color ? { color: f.color } : undefined;
        f.lib.draw(ctx, f.anim.spriteFrame, f.x, f.y, f.sx, f.sy, 1, fx, rot);
      }
    }
  }

  private drawCrack(ctx: CanvasRenderingContext2D, f: CrackFx) {
    if (!this.crack) return;
    const t = f.t;
    // decoded curves: scale 2.1075 → 2.4657 (0.05) → 2.737 (0.1+); alpha 1 until 0.1 then → 0 at 0.15; sprite 0/1/2 at 0/0.05/0.1
    const scale = t < 0.05 ? 2.1075 + (2.4657 - 2.1075) * (t / 0.05) : t < 0.1 ? 2.4657 + (2.737 - 2.4657) * ((t - 0.05) / 0.05) : 2.737;
    const alpha = t < 0.1 ? 1 : Math.max(0, 1 - (t - 0.1) / 0.05);
    const i = t < 0.05 ? 0 : t < 0.1 ? 1 : 2;
    const img = this.crack.img[i], m = this.crack.meta[i];
    if (!img || alpha <= 0) return;
    const w = (m.w / m.ppu) * scale, h = (m.h / m.ppu) * scale;
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rot);
    ctx.scale(1, -1);
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.restore();
  }
}
