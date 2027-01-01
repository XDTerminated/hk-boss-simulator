// Caches the room's static sprites while the camera is still. The sorted draw list is cut into runs of static
// scenery separated by moving drawables (Knight, enemies, effects, vignette…); each long run is rendered once
// into its own transparent canvas and then blitted every frame, with the moving drawables drawn live in between.
// Purely a speed-up: the composited image is the same, and any camera movement (follow, lookahead, shake) or
// resize simply draws everything directly until the camera settles again.
// Per frame this allocates nothing (runs and the view key are kept in fields), so it adds no GC pressure.
import type { Drawable, View } from "./view";

/** Runs shorter than this are cheaper to draw than to blit a full-screen layer. */
const MIN_RUN = 12;
/** At most this many cached layers (each is a full-resolution canvas). */
const MAX_LAYERS = 3;
/** Camera still for this many frames before layers are (re)built. */
const STILL_FRAMES = 2;

/** A run of static drawables, identified by its first and last drawable and its length (scenery never changes). */
interface Run { from: number; to: number; first: Drawable | null; last: Drawable | null; n: number }

interface Layer {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** view key (VIEW_FIELDS numbers) the layer was rendered with; NaN = empty */
  view: Float64Array;
  first: Drawable | null;
  last: Drawable | null;
  n: number;
  used: boolean;
}

const VIEW_FIELDS = 8;

export class StaticLayers {
  private layers: Layer[] = [];
  private viewKey = new Float64Array(VIEW_FIELDS).fill(NaN);
  private stillFrames = 0;
  private runs: Run[] = Array.from({ length: MAX_LAYERS }, () => ({ from: 0, to: 0, first: null, last: null, n: 0 }));
  private runLayer: (Layer | null)[] = new Array(MAX_LAYERS).fill(null);
  /** Debug counters: frames drawn directly / layers blitted from cache / layers re-rendered. */
  readonly stats = { direct: 0, cached: 0, rebuilt: 0 };

  /** Forget the camera history: the next frame draws directly (tools). */
  forceDirect() {
    this.viewKey[0] = NaN;
  }

  /**
   * Draw `list` (sorted) into view.ctx, reusing cached layers. `isStatic[i]` marks list[i] as never-changing
   * scenery.
   */
  draw(view: View, list: readonly Drawable[], isStatic: ArrayLike<number | boolean>, count = list.length) {
    const k = this.viewKey;
    const vx = view.x + view.shakeX, vy = view.y + view.shakeY;
    const same = k[0] === vx && k[1] === vy && k[2] === view.width && k[3] === view.height && k[4] === view.fovMult && k[5] === view.ox && k[6] === view.oy && k[7] === view.dist;
    this.stillFrames = same ? this.stillFrames + 1 : 0;
    if (!same) {
      k[0] = vx; k[1] = vy; k[2] = view.width; k[3] = view.height; k[4] = view.fovMult; k[5] = view.ox; k[6] = view.oy; k[7] = view.dist;
    }
    // only worth caching once the camera has settled for a couple of frames
    if (this.stillFrames < STILL_FRAMES) {
      this.stats.direct++;
      for (let i = 0; i < count; i++) list[i].draw(view);
      return;
    }

    // the MAX_LAYERS longest static runs (≥ MIN_RUN), kept sorted by length (longest first)
    const runs = this.runs;
    let nRuns = 0;
    for (let i = 0; i < count;) {
      if (!isStatic[i]) { i++; continue; }
      let j = i;
      while (j < count && isStatic[j]) j++;
      const len = j - i;
      if (len >= MIN_RUN && (nRuns < MAX_LAYERS || len > runs[nRuns - 1].to - runs[nRuns - 1].from)) {
        // insert by length (ties keep the earlier run first, like a stable sort)
        let p = Math.min(nRuns, MAX_LAYERS - 1);
        const r = runs[p];
        while (p > 0 && runs[p - 1].to - runs[p - 1].from < len) { runs[p] = runs[p - 1]; p--; }
        runs[p] = r;
        r.from = i; r.to = j; r.first = list[i]; r.last = list[j - 1]; r.n = len;
        if (nRuns < MAX_LAYERS) nRuns++;
      }
      i = j;
    }
    // back into list order
    for (let a = 1; a < nRuns; a++) {
      const r = runs[a];
      let p = a;
      while (p > 0 && runs[p - 1].from > r.from) { runs[p] = runs[p - 1]; p--; }
      runs[p] = r;
    }

    for (const l of this.layers) l.used = false;
    const matches = (l: Layer, r: Run) => l.first === r.first && l.last === r.last && l.n === r.n && this.sameView(l.view);
    for (let n = 0; n < nRuns; n++) {
      const r = runs[n];
      let l: Layer | null = null;
      for (const x of this.layers) if (!x.used && matches(x, r)) { l = x; break; }
      if (!l) {
        // reuse a layer no current run wants, else make one
        for (const x of this.layers) {
          if (x.used) continue;
          let wanted = false;
          for (let m = 0; m < nRuns; m++) if (matches(x, runs[m])) { wanted = true; break; }
          if (!wanted) { l = x; break; }
        }
        if (!l) {
          const cv = document.createElement("canvas");
          l = { cv, ctx: cv.getContext("2d")!, view: new Float64Array(VIEW_FIELDS).fill(NaN), first: null, last: null, n: 0, used: false };
          this.layers.push(l);
        }
        this.render(view, l, list, r.from, r.to);
        l.view.set(k);
        l.first = r.first;
        l.last = r.last;
        l.n = r.n;
        this.stats.rebuilt++;
      } else this.stats.cached++;
      l.used = true;
      this.runLayer[n] = l;
    }

    let i = 0;
    for (let n = 0; n < nRuns; n++) {
      const r = runs[n];
      for (; i < r.from; i++) list[i].draw(view);
      this.blit(view, this.runLayer[n]!.cv);
      i = r.to;
    }
    for (; i < count; i++) list[i].draw(view);
    this.runLayer.fill(null);
  }

  private sameView(v: Float64Array) {
    const k = this.viewKey;
    for (let i = 0; i < VIEW_FIELDS; i++) if (v[i] !== k[i]) return false;
    return true;
  }

  private render(view: View, l: Layer, list: readonly Drawable[], from: number, to: number) {
    const w = view.ctx.canvas.width, h = view.ctx.canvas.height;
    if (l.cv.width !== w || l.cv.height !== h) {
      l.cv.width = w;
      l.cv.height = h;
    } else {
      l.ctx.setTransform(1, 0, 0, 1, 0, 0);
      l.ctx.clearRect(0, 0, w, h);
    }
    const main = view.ctx;
    view.ctx = l.ctx;
    for (let i = from; i < to; i++) list[i].draw(view);
    view.ctx = main;
  }

  private blit(view: View, cv: HTMLCanvasElement) {
    const ctx = view.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(cv, 0, 0);
    view.screen();
  }
}
