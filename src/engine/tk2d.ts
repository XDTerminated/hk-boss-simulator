import { assetUrl, loadImage } from "./assets";
// Port of tk2dSpriteAnimator playback rules (TeamCherry.TK2D.dll) plus a loader for the
// sheets written by tools/export_tk2d.py.

export type WrapMode = "Loop" | "LoopSection" | "Once" | "PingPong" | "RandomFrame" | "RandomLoop" | "Single";

export interface Frame { s: number; x: number; y: number; w: number; h: number; ox: number; oy: number; n: string }
export interface Clip { name: string; fps: number; loopStart: number; wrapMode: WrapMode; frames: number[] }

export class SpriteLibrary {
  constructor(
    readonly ppu: number,
    readonly sheets: HTMLImageElement[],
    readonly frames: Frame[],
    readonly clips: Map<string, Clip>,
  ) {}

  private static cache = new Map<string, Promise<SpriteLibrary>>();

  /** Load a library once; restarts reuse it (libraries are never mutated). */
  static load(baseUrl: string): Promise<SpriteLibrary> {
    let p = SpriteLibrary.cache.get(baseUrl);
    if (!p) {
      p = SpriteLibrary.fetchLibrary(baseUrl);
      p.catch(() => SpriteLibrary.cache.delete(baseUrl));
      SpriteLibrary.cache.set(baseUrl, p);
    }
    return p;
  }

  private static async fetchLibrary(baseUrl: string): Promise<SpriteLibrary> {
    const res = await fetch(assetUrl(`${baseUrl}/anim.json`));
    if (!res.ok) throw new Error(`missing ${baseUrl}/anim.json — run the asset export (see README)`);
    const data = await res.json();
    const sheets = await Promise.all((data.sheets as string[]).map((s) => loadImage(`${baseUrl}/${s}`)));
    const clips = new Map<string, Clip>();
    for (const [name, c] of Object.entries<Omit<Clip, "name">>(data.clips)) clips.set(name, { name, ...c });
    return new SpriteLibrary(data.ppu, sheets, data.frames, clips);
  }

  clip(name: string): Clip {
    const c = this.clips.get(name);
    if (!c) throw new Error(`Unable to find clip '${name}' in library`);
    return c;
  }

  /**
   * Draw a frame. The context must be in world units (+y up). (x, y) is the GameObject pivot;
   * scaleX/scaleY are the object's world scale (negative x mirrors, as with transform.localScale).
   */
  draw(ctx: CanvasRenderingContext2D, frameIdx: number, x: number, y: number, scaleX = 1, scaleY = 1, alpha = 1, fx?: SpriteFx, rotation = 0) {
    const f = this.frames[frameIdx];
    const u = 1 / this.ppu;
    ctx.save();
    ctx.translate(x, y);
    if (rotation) ctx.rotate(rotation);
    ctx.scale(scaleX, -scaleY); // flip to image space (+y down)
    ctx.globalAlpha = alpha * (fx?.color?.[3] ?? 1);
    if (fx?.additive) ctx.globalCompositeOperation = "lighter";
    if (fx && needsFx(fx)) {
      const src = renderFx(this.sheets[f.s], f, fx);
      ctx.drawImage(src, 0, 0, f.w, f.h, f.ox, -f.oy, f.w * u, f.h * u);
    } else {
      ctx.drawImage(this.sheets[f.s], f.x, f.y, f.w, f.h, f.ox, -f.oy, f.w * u, f.h * u);
    }
    ctx.restore();
  }
}

/** tk2dSprite.color (multiply) and SpriteFlash (lerp toward a colour). */
export interface SpriteFx {
  color?: readonly [number, number, number, number?];
  flash?: { r: number; g: number; b: number; amount: number };
  /** Additive blending (e.g. glow effects). */
  additive?: boolean;
}

function needsFx(fx: SpriteFx) {
  const c = fx.color;
  return (c && (c[0] < 1 || c[1] < 1 || c[2] < 1)) || (fx.flash && fx.flash.amount > 0);
}

let scratch: HTMLCanvasElement | null = null;

function renderFx(sheet: HTMLImageElement, f: Frame, fx: SpriteFx): HTMLCanvasElement {
  if (!scratch) scratch = document.createElement("canvas");
  if (scratch.width < f.w) scratch.width = f.w;
  if (scratch.height < f.h) scratch.height = f.h;
  const s = scratch.getContext("2d")!;
  s.globalCompositeOperation = "source-over";
  s.globalAlpha = 1;
  s.clearRect(0, 0, f.w, f.h);
  s.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  const c = fx.color;
  if (c && (c[0] < 1 || c[1] < 1 || c[2] < 1)) {
    s.globalCompositeOperation = "multiply";
    s.fillStyle = `rgb(${c[0] * 255},${c[1] * 255},${c[2] * 255})`;
    s.fillRect(0, 0, f.w, f.h);
    s.globalCompositeOperation = "destination-in";
    s.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  }
  if (fx.flash && fx.flash.amount > 0) {
    const fl = fx.flash;
    s.globalCompositeOperation = "source-atop";
    s.globalAlpha = Math.min(1, fl.amount);
    s.fillStyle = `rgb(${fl.r * 255},${fl.g * 255},${fl.b * 255})`;
    s.fillRect(0, 0, f.w, f.h);
  }
  return scratch;
}

export class SpriteAnimator {
  currentClip: Clip | null = null;
  playing = false;
  clipTime = 0;
  clipFps = 0;
  previousFrame = -1;
  /** Index into library.frames of the sprite currently shown. */
  spriteFrame = 0;
  onComplete: ((clip: Clip) => void) | null = null;

  constructor(readonly lib: SpriteLibrary, defaultClip?: string) {
    if (defaultClip) this.play(defaultClip);
  }

  isPlaying(name: string) {
    return this.playing && this.currentClip?.name === name;
  }

  play(name: string) {
    this.playClip(this.lib.clip(name), 0);
  }

  playFromFrame(name: string, frame: number) {
    const clip = this.lib.clip(name);
    this.playClip(clip, (frame + 0.001) / clip.fps);
  }

  stop() {
    this.playing = false;
  }

  private playClip(clip: Clip, clipStartTime: number) {
    if (clip.frames.length === 0) {
      this.onComplete?.(clip);
      this.playing = false;
      return;
    }
    if (clipStartTime === 0 && this.playing && this.currentClip === clip) {
      this.clipFps = clip.fps;
      return;
    }
    this.playing = true;
    this.currentClip = clip;
    this.clipFps = clip.fps;
    if (clip.wrapMode === "Single") {
      this.warp(clip, 0);
      this.playing = false;
    } else if (clip.wrapMode === "RandomFrame" || clip.wrapMode === "RandomLoop") {
      this.warp(clip, Math.floor(Math.random() * clip.frames.length));
      if (clip.wrapMode === "RandomFrame") {
        this.previousFrame = -1;
        this.playing = false;
      }
    } else {
      const t = clipStartTime * this.clipFps;
      if (clip.wrapMode === "Once" && t >= this.clipFps * clip.frames.length) {
        this.warp(clip, clip.frames.length - 1);
        this.playing = false;
      } else {
        this.warp(clip, t);
      }
    }
  }

  private warp(clip: Clip, time: number) {
    this.clipTime = time;
    const n = Math.trunc(time) % clip.frames.length;
    this.spriteFrame = clip.frames[n];
    this.previousFrame = n;
  }

  private setFrame(n: number) {
    if (this.previousFrame !== n && this.currentClip) {
      this.spriteFrame = this.currentClip.frames[n];
      this.previousFrame = n;
    }
  }

  /** Called from LateUpdate with Time.deltaTime. */
  update(dt: number) {
    const clip = this.currentClip;
    if (!this.playing || !clip) return;
    this.clipTime = Math.fround(this.clipTime + Math.fround(dt * this.clipFps));
    const len = clip.frames.length;
    switch (clip.wrapMode) {
      case "Loop":
      case "RandomLoop":
        this.setFrame(Math.trunc(this.clipTime) % len);
        break;
      case "LoopSection": {
        const f = Math.trunc(this.clipTime);
        if (f >= clip.loopStart) this.setFrame(clip.loopStart + ((f - clip.loopStart) % (len - clip.loopStart)));
        else this.setFrame(f);
        break;
      }
      case "PingPong": {
        let f = len > 1 ? Math.trunc(this.clipTime) % (2 * len - 2) : 0;
        if (f >= len) f = 2 * len - 2 - f;
        this.setFrame(f);
        break;
      }
      case "Once": {
        const f = Math.trunc(this.clipTime);
        if (f >= len) {
          this.setFrame(len - 1);
          this.playing = false;
          this.onComplete?.(clip);
        } else {
          this.setFrame(f);
        }
        break;
      }
    }
  }
}
