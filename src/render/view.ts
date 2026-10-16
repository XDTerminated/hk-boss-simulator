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

  constructor(public ctx: CanvasRenderingContext2D) {}

  get ppu() {
    return this.height / VIEW_HEIGHT;
  }

  get viewWidth() {
    return this.width / this.ppu;
  }

  resize() {
    this.width = this.ctx.canvas.width;
    this.height = this.ctx.canvas.height;
  }

  /** Set the canvas transform so world units at depth z draw correctly (+y up). */
  setDepth(z: number) {
    const s = this.ppu * (CAM_DIST / (CAM_DIST + z));
    const cx = this.x + this.shakeX, cy = this.y + this.shakeY;
    this.ctx.setTransform(s, 0, 0, -s, this.width / 2 - cx * s, this.height / 2 + cy * s);
  }

  screen() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Visible world rect at depth z (for culling). */
  visibleRect(z: number) {
    const k = (CAM_DIST + z) / CAM_DIST;
    const hw = (this.viewWidth / 2) * k, hh = (VIEW_HEIGHT / 2) * k;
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

export function sortDrawables(list: Drawable[]) {
  // Unity (perspective camera): sorting layer, then order in layer, then distance (far first).
  list.sort((a, b) => a.sortLayer - b.sortLayer || a.order - b.order || b.z - a.z);
}
