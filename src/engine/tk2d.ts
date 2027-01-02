import { assetUrl, loadImage } from "./assets";
// Port of tk2dSpriteAnimator playback rules (TeamCherry.TK2D.dll) plus a loader for the
// sheets written by tools/export_tk2d.py.

export type WrapMode = "Loop" | "LoopSection" | "Once" | "PingPong" | "RandomFrame" | "RandomLoop" | "Single";

export interface Frame { s: number; x: number; y: number; w: number; h: number; ox: number; oy: number; n: string; /** Blend mode of the sprite's material (Screen, LinearDodge). */ b?: GlobalCompositeOperation }
export interface Clip { name: string; fps: number; loopStart: number; wrapMode: WrapMode; frames: number[]; /** Frames with a trigger event, and its text. */ events?: Record<number, string> }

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

  /** tk2dSpriteAnimationClip.Duration */
  clipLength(name: string) {
    const c = this.clips.get(name);
    return c ? c.frames.length / c.fps : 0;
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
    if (f.b) ctx.globalCompositeOperation = f.b;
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

/**
 * Tinted / flashed copies of frames. A pure colour tint is baked once per (sheet, frame, colour) and cached; a
 * flash (animated amount) uses a canvas from a small rotating pool. Never one shared scratch canvas: Chrome defers
 * canvas-to-canvas draws, so redrawing a source before the frame is flushed can change sprites already "drawn".
 */
const tintCache = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>();
const flashPool: HTMLCanvasElement[] = [];
let flashNext = 0;
const FLASH_POOL = 64;

function bakeTint(dst: HTMLCanvasElement, sheet: HTMLImageElement, f: Frame, c: readonly (number | undefined)[]) {
  const r = c[0] ?? 1, g = c[1] ?? 1, b = c[2] ?? 1;
  const s = dst.getContext("2d")!;
  s.globalCompositeOperation = "source-over";
  s.globalAlpha = 1;
  s.clearRect(0, 0, dst.width, dst.height);
  s.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  if (r < 1 || g < 1 || b < 1) {
    s.globalCompositeOperation = "multiply";
    s.fillStyle = `rgb(${r * 255},${g * 255},${b * 255})`;
    s.fillRect(0, 0, f.w, f.h);
    s.globalCompositeOperation = "destination-in";
    s.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  }
}

function renderFx(sheet: HTMLImageElement, f: Frame, fx: SpriteFx): HTMLCanvasElement {
  const c = fx.color ?? [1, 1, 1, 1];
  if (!(fx.flash && fx.flash.amount > 0)) {
    let bySheet = tintCache.get(sheet);
    if (!bySheet) tintCache.set(sheet, (bySheet = new Map()));
    const key = `${f.x},${f.y},${f.w},${f.h}|${c[0]},${c[1]},${c[2]}`;
    let cv = bySheet.get(key);
    if (!cv) {
      cv = document.createElement("canvas");
      cv.width = f.w;
      cv.height = f.h;
      bakeTint(cv, sheet, f, c);
      bySheet.set(key, cv);
    }
    return cv;
  }
  let cv = flashPool[flashNext];
  if (!cv) flashPool[flashNext] = cv = document.createElement("canvas");
  flashNext = (flashNext + 1) % FLASH_POOL;
  if (cv.width < f.w || cv.height < f.h) {
    cv.width = Math.max(cv.width, f.w);
    cv.height = Math.max(cv.height, f.h);
  }
  bakeTint(cv, sheet, f, c);
  const s = cv.getContext("2d")!;
  const fl = fx.flash;
  s.globalCompositeOperation = "source-atop";
  s.globalAlpha = Math.min(1, fl.amount);
  s.fillStyle = `rgb(${fl.r * 255},${fl.g * 255},${fl.b * 255})`;
  s.fillRect(0, 0, f.w, f.h);
  return cv;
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
  /** AnimationEventTriggered: a frame with a trigger event was reached. */
  onTrigger: ((clip: Clip, frame: number) => void) | null = null;
  /** tk2dBaseSprite.spriteId setter side effects (UpdateCollider), called whenever the shown sprite changes. */
  onSpriteChanged: ((frame: number) => void) | null = null;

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
    this.showSprite(clip.frames[n]);
    if (clip.events?.[n] !== undefined) this.onTrigger?.(clip, n);
    this.previousFrame = n;
  }

  private setFrame(n: number) {
    const clip = this.currentClip, prev = this.previousFrame;
    if (prev === n || !clip) return;
    this.showSprite(clip.frames[n]);
    this.previousFrame = n;
    if (!clip.events || !this.onTrigger) return;
    // ProcessEvents: every frame passed since the last update, around the loop point if need be
    for (let i = prev + 1; i < (n < prev ? clip.frames.length : n + 1); i++) if (clip.events[i] !== undefined) this.onTrigger(clip, i);
    if (n < prev && clip.wrapMode !== "PingPong") for (let i = clip.wrapMode === "LoopSection" ? clip.loopStart : 0; i <= n; i++) if (clip.events[i] !== undefined) this.onTrigger?.(clip, i);
  }

  private showSprite(frame: number) {
    const changed = frame !== this.spriteFrame;
    this.spriteFrame = frame;
    if (changed) this.onSpriteChanged?.(frame);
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
