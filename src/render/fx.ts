// Short-lived visual effects owned by the fight (hit cracks, slash impacts, ghost slashes, thunks).
// tk2d effects come from public/extracted/effects/hit (resources.assets library #21298).
import { loadImage } from "../engine/assets";
import { SpriteAnimator, type SpriteLibrary, type SpriteFx } from "../engine/tk2d";
import type { Drawable } from "./view";

interface Tk2dFx {
  kind: "tk2d";
  anim: SpriteAnimator;
  lib: SpriteLibrary;
  x: number; y: number; vx: number; vy: number;
  sx: number; sy: number; rot: number; faceVelocity: boolean;
  color?: [number, number, number, number];
  z: number;
  /** sortingOrder (tk2d renderLayer) */
  order: number;
}

/** Hit Crack: Animator clip "hit_crack_simple" decoded from the game (3 sprites, scale + alpha curves). */
interface CrackFx { kind: "crack"; x: number; y: number; rot: number; t: number }

/** WaveEffectControl (e.g. "Death Wave Infected R"): scale (1 + 4·timer), alpha 1 − timer. */
interface WaveFx { kind: "wave"; x: number; y: number; timer: number; accel: number; fixedAcc: number; scale: number }

type Fx = Tk2dFx | CrackFx | WaveFx;

export class FxLayer {
  private list: Fx[] = [];
  private crack: { img: HTMLImageElement[]; meta: { w: number; h: number; ppu: number }[] } | null = null;
  private waveImg: { img: HTMLImageElement; w: number; h: number; ppu: number } | null = null;

  /** Sorting layer "Over". */
  overLayer = 13;

  constructor(readonly lib: SpriteLibrary | null) {}

  async loadCrack() {
    try {
      const meta = await (await fetch("/extracted/effects/hit_crack/frames.json")).json();
      const img = await Promise.all([0, 1, 2].map((i) => loadImage(`/extracted/effects/hit_crack/f${i}.png`)));
      this.crack = { img, meta: [meta[0], meta[1], meta[2]] };
    } catch {
      this.crack = null;
    }
    try {
      const m = await (await fetch("/extracted/effects/death_wave.json")).json();
      this.waveImg = { img: await loadImage("/extracted/effects/death_wave.png"), w: m.w, h: m.h, ppu: m.ppu };
    } catch {
      this.waveImg = null;
    }
  }

  /** Spawn a WaveEffectControl object (accelStart 3); `scale` = the spawned prefab's localScale. */
  wave(x: number, y: number, scale = 1) {
    this.list.push({ kind: "wave", x, y, timer: 0, accel: 3, fixedAcc: 0, scale });
  }

  /** Spawn a tk2d effect clip from the hit-effects library. */
  play(clip: string, x: number, y: number, o: Partial<Pick<Tk2dFx, "vx" | "vy" | "sx" | "sy" | "rot" | "faceVelocity" | "color" | "z" | "order">> = {}) {
    if (!this.lib || !this.lib.clips.has(clip)) return;
    const anim = new SpriteAnimator(this.lib);
    anim.playFromFrame(clip, 0);
    this.list.push({ kind: "tk2d", anim, lib: this.lib, x, y, vx: 0, vy: 0, sx: 1, sy: 1, rot: 0, faceVelocity: false, z: -0.01, order: 0, ...o });
  }

  /** Knight/Effects/Damage Effect "Hit Crack" (local y −0.5, random rotation ±15°). */
  hitCrack(x: number, y: number) {
    this.list.push({ kind: "crack", x, y: y - 0.5, rot: ((Math.random() * 30 - 15) * Math.PI) / 180, t: 0 });
  }

  /** "Knight Damage" FSM (the crack and the particles are in hero/moveFx.ts): 2–3 of each GhostDark slash flung left (140–220°) and right (−40–40°) at 20–35. */
  heroDamage(x: number, y: number) {
    const fling = (clip: string, a0: number, a1: number) => {
      const n = 2 + Math.floor(Math.random() * 2);
      for (let i = 0; i < n; i++) {
        const a = ((a0 + Math.random() * (a1 - a0)) * Math.PI) / 180;
        const sp = 20 + Math.random() * 15;
        this.play(clip, x, y, { vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, sx: 2, sy: 2, faceVelocity: true, color: [0, 0, 0, 1], z: 0.0039 });
      }
    };
    fling("Slash Ghost 1", 140, 220);
    fling("Slash Ghost 2", 140, 220);
    fling("Slash Ghost 1", -40, 40);
    fling("Slash Ghost 2", -40, 40);
  }

  /** "Strike Nail R": clip "Sword" at a random rotation and 2.5–3× (RandomRotation, RandomScale). */
  strike(x: number, y: number, z: number) {
    const s = 2.5 + Math.random() * 0.5;
    this.play("Sword", x, y, { z, sx: s, sy: s, rot: Math.random() * Math.PI * 2 });
  }

  /** "Block Hit" / "Block Hit v2": clip "Block" ×1.5, sorting order 1. */
  block(x: number, y: number, deg: number, z = 0) {
    this.play("Block", x, y, { z, sx: 1.5, sy: 1.5, rot: (deg * Math.PI) / 180, order: 1 });
  }

  /** HealthManager nail hit: slashImpactPrefab at the midpoint, rotated by direction. */
  nailImpact(x: number, y: number, dir: number, z = 0) {
    const r = (deg: number) => (deg * Math.PI) / 180;
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    let rot = 0, sx = 1.5;
    if (dir === 2) { rot = r(rnd(340, 380)); sx = -1.5; }
    else if (dir === 0) rot = r(rnd(340, 380));
    else if (dir === 1) rot = r(rnd(70, 110));
    else rot = r(rnd(250, 290));
    this.play("Slash Impact 1", x, y, { z, sx, sy: 1.5, rot });
  }

  update(dt: number) {
    for (const f of this.list) {
      if (f.kind === "crack") {
        f.t += dt;
        continue;
      }
      if (f.kind === "wave") {
        f.timer += dt * f.accel;
        // FixedUpdate: accel *= 0.95 (min 0.5), at 50 Hz
        f.fixedAcc += dt;
        while (f.fixedAcc >= 0.02) {
          f.fixedAcc -= 0.02;
          f.accel = Math.max(0.5, f.accel * 0.95);
        }
        continue;
      }
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.anim.update(dt);
    }
    this.list = this.list.filter((f) => (f.kind === "crack" ? f.t < 0.25 : f.kind === "wave" ? f.timer <= 1 : f.anim.playing));
  }

  drawables(): Drawable[] {
    return this.list.map((f) => {
      const z = f.kind === "crack" ? 0.004 : f.kind === "wave" ? 0.1 : f.z;
      return {
        sortLayer: f.kind === "crack" ? this.overLayer : 0, order: f.kind === "crack" ? 2 : f.kind === "tk2d" ? f.order : 0, z,
        draw: (v) => {
          v.setDepth(z);
          if (f.kind === "crack") this.drawCrack(v.ctx, f);
          else if (f.kind === "wave") this.drawWave(v.ctx, f);
          else {
            const rot = f.faceVelocity ? Math.atan2(f.vy, f.vx) : f.rot;
            const fx: SpriteFx | undefined = f.color ? { color: f.color } : undefined;
            f.lib.draw(v.ctx, f.anim.spriteFrame, f.x, f.y, f.sx, f.sy, 1, fx, rot);
          }
        },
      };
    });
  }

  private drawWave(ctx: CanvasRenderingContext2D, f: WaveFx) {
    const w = this.waveImg;
    if (!w) return;
    const s = (1 + f.timer * 4) * f.scale;
    const ww = (w.w / w.ppu) * s, hh = (w.h / w.ppu) * s;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - f.timer);
    ctx.translate(f.x, f.y);
    ctx.scale(1, -1);
    ctx.drawImage(w.img, -ww / 2, -hh / 2, ww, hh);
    ctx.restore();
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
