// Camera + projection matching the game: perspective camera, FOV 24° (vertical), 38.1 units in front of z = 0.
// A point at depth z is scaled by D / (D + z) around the camera centre.

export const CAM_DIST = 38.1;
export const VIEW_HEIGHT = 2 * CAM_DIST * Math.tan((24 / 2) * (Math.PI / 180)); // world units visible at z = 0

export class View {
  /** Camera position (centre of view at z = 0). */
  x = 0;
  y = 0;
  /** Screen shake offset in world units. */
  shakeX = 0;
  shakeY = 0;
  width = 1;
  height = 1;
  /** Top-left of the camera viewport in the canvas (ForceCameraAspect letterboxing). */
  ox = 0;
  oy = 0;
  /** ForceCameraAspect heightMult: vertical FOV = 24° × fovMult for aspects between 1.6 and 16:9. */
  fovMult = 1;

  constructor(public ctx: CanvasRenderingContext2D) {}

  /** World units visible vertically at z = 0. */
  get viewHeight() {
    return this.fovMult === 1 ? VIEW_HEIGHT : 2 * CAM_DIST * Math.tan(((24 * this.fovMult) / 2) * (Math.PI / 180));
  }

  get ppu() {
    return this.height / this.viewHeight;
  }

  get viewWidth() {
    return this.width / this.ppu;
  }

  /** Viewport size in pixels (defaults to the whole canvas). */
  resize(w = this.ctx.canvas.width, h = this.ctx.canvas.height) {
    this.width = w;
    this.height = h;
  }

  /** Set the canvas transform so world units at depth z draw correctly (+y up). */
  setDepth(z: number) {
    const s = this.ppu * (CAM_DIST / (CAM_DIST + z));
    const cx = this.x + this.shakeX, cy = this.y + this.shakeY;
    this.ctx.setTransform(s, 0, 0, -s, this.ox + this.width / 2 - cx * s, this.oy + this.height / 2 + cy * s);
  }

  screen() {
    this.ctx.setTransform(1, 0, 0, 1, this.ox, this.oy);
  }

  /** Visible world rect at depth z (for culling). */
  visibleRect(z: number) {
    const k = (CAM_DIST + z) / CAM_DIST;
    const hw = (this.viewWidth / 2) * k, hh = (this.viewHeight / 2) * k;
    return { x0: this.x - hw, x1: this.x + hw, y0: this.y - hh, y1: this.y + hh };
  }
}

/** Something drawn in the world. Sorted like Unity's transparent queue. */
export interface Drawable {
  sortLayer: number; // sorting layer order value
  order: number; // sortingOrder
  z: number;
  draw(view: View): void;
}

/** Unity (perspective camera): sorting layer, then order in layer, then distance (far first). */
export const compareDrawables = (a: Drawable, b: Drawable) => a.sortLayer - b.sortLayer || a.order - b.order || b.z - a.z;

export function sortDrawables(list: Drawable[]) {
  list.sort(compareDrawables);
}

/**
 * Merge two lists already sorted by compareDrawables, on ties `a` (static scenery) first like a stable sort, into a
 * reused array (no allocation once it has grown): writes the merge into `out`, sets `fromA[i]` to 1 when out[i]
 * came from `a`, and returns the merged length (`out` may be longer; entries past it are stale).
 */
export function mergeDrawablesInto(out: Drawable[], fromA: Uint8Array, a: readonly Drawable[], b: readonly Drawable[]): number {
  let i = 0, j = 0, k = 0;
  while (i < a.length && j < b.length) {
    if (compareDrawables(a[i], b[j]) <= 0) { fromA[k] = 1; out[k++] = a[i++]; }
    else { fromA[k] = 0; out[k++] = b[j++]; }
  }
  while (i < a.length) { fromA[k] = 1; out[k++] = a[i++]; }
  while (j < b.length) { fromA[k] = 0; out[k++] = b[j++]; }
  return k;
}
