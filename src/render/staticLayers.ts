// Caches the room's static sprites while the camera is still. The sorted draw list is cut into runs of static
// scenery separated by moving drawables (Knight, enemies, effects, vignette…); each long run is rendered once
// into its own transparent canvas and then blitted every frame, with the moving drawables drawn live in between.
// Purely a speed-up: the composited image is the same, and any camera movement (follow, lookahead, shake) or
// resize simply draws everything directly until the camera settles again.
import type { Drawable, View } from "./view";

/** Runs shorter than this are cheaper to draw than to blit a full-screen layer. */
const MIN_RUN = 12;
/** At most this many cached layers (each is a full-resolution canvas). */
const MAX_LAYERS = 3;

interface Layer { cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; key: string; used: boolean }

export class StaticLayers {
  private layers: Layer[] = [];
  private lastViewKey = "";
  private stillFrames = 0;
  /** Debug counters: frames drawn directly / layers blitted from cache / layers re-rendered. */
  readonly stats = { direct: 0, cached: 0, rebuilt: 0 };

  /** Draw `list` (sorted; `isStatic` marks never-changing scenery) into view.ctx, reusing cached layers. */
  draw(view: View, list: Drawable[], isStatic: (d: Drawable) => boolean) {
    const viewKey = [view.x + view.shakeX, view.y + view.shakeY, view.width, view.height, view.fovMult, view.ox, view.oy].join();
    this.stillFrames = viewKey === this.lastViewKey ? this.stillFrames + 1 : 0;
    this.lastViewKey = viewKey;
    // only worth caching once the camera has settled for a couple of frames
    if (this.stillFrames < 2) {
      this.stats.direct++;
      for (const d of list) d.draw(view);
      return;
    }

    // static runs, longest first, capped at MAX_LAYERS
    const runs: { from: number; to: number }[] = [];
    for (let i = 0; i < list.length;) {
      if (!isStatic(list[i])) { i++; continue; }
      let j = i;
      while (j < list.length && isStatic(list[j])) j++;
      if (j - i >= MIN_RUN) runs.push({ from: i, to: j });
      i = j;
    }
    runs.sort((a, b) => (b.to - b.from) - (a.to - a.from));
    runs.length = Math.min(runs.length, MAX_LAYERS);
    runs.sort((a, b) => a.from - b.from);

    for (const l of this.layers) l.used = false;
    const layerFor = runs.map((r) => {
      // a run is identified by its first and last drawable (static scenery objects never change)
      const key = `${viewKey}|${list.length}|${r.from}|${r.to}`;
      let l = this.layers.find((x) => !x.used && x.key === key);
      if (!l) {
        l = this.layers.find((x) => !x.used && !runs.some((rr) => `${viewKey}|${list.length}|${rr.from}|${rr.to}` === x.key));
        if (!l) {
          const cv = document.createElement("canvas");
          l = { cv, ctx: cv.getContext("2d")!, key: "", used: false };
          this.layers.push(l);
        }
        this.render(view, l, list, r.from, r.to);
        l.key = key;
        this.stats.rebuilt++;
      } else this.stats.cached++;
      l.used = true;
      return l;
    });

    let i = 0;
    runs.forEach((r, n) => {
      for (; i < r.from; i++) list[i].draw(view);
      this.blit(view, layerFor[n].cv);
      i = r.to;
    });
    for (; i < list.length; i++) list[i].draw(view);
  }

  private render(view: View, l: Layer, list: Drawable[], from: number, to: number) {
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
