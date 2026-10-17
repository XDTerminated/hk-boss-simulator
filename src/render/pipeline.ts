// Per-frame render pipeline for a fight: world → offscreen canvas (with the BlurPlane background), then the
// scene camera's image effects (bloom + colour curves, render/post.ts) → the visible canvas inside the
// ForceCameraAspect viewport. The HUD is drawn afterwards by the app, so it is not graded (separate HUD camera).
import { CameraPost, type Grading, gradeImageData, LIGHT_BLUR_SIGMA, LightBlur, bakeLuts } from "./post";
import { SATURATION_OFFSET, type SceneLook } from "./sceneLook";
import { type Drawable, View } from "./view";

export interface Viewport { x: number; y: number; w: number; h: number; heightMult: number }

/** ForceCameraAspect.AutoScaleViewportShared (scaleAdjust 0): aspect clamped to [1.6, 2.3916667]. */
export function cameraViewport(W: number, H: number): Viewport {
  const f = Math.fround; // Unity floats: 1600/900 must equal 1.7777778f exactly
  const aspect = f(W / Math.max(1, H));
  const clamped = Math.min(f(2.3916667), Math.max(f(1.6), aspect));
  const r = aspect / clamped;
  let w = W, h = H;
  if (r < 1) h = Math.round(H * r);
  else w = Math.round(W / r);
  const heightMult = clamped < f(1.7777778) ? f(1.7777778) / clamped : 1;
  return { x: Math.floor((W - w) / 2), y: Math.floor((H - h) / 2), w, h, heightMult };
}

/** LightBlurredBackground.renderTextureHeight */
const BLUR_RT_HEIGHT = 360;

export class FramePipeline {
  private world = document.createElement("canvas");
  private worldCtx = this.world.getContext("2d")!;
  private bg = document.createElement("canvas");
  private bgCtx = this.bg.getContext("2d")!;
  private bgCache = document.createElement("canvas");
  private bgCacheCtx = this.bgCache.getContext("2d")!;
  private bgView = new View(this.bgCtx);
  private bgKey = "";
  private post: CameraPost;
  private blur: LightBlur | null = null;
  private grading: Grading | null = null;

  constructor(private look: SceneLook | undefined) {
    this.post = new CameraPost();
    const g = look?.grading;
    if (g) this.grading = { luts: bakeLuts(g.red, g.green, g.blue), saturation: g.saturation + SATURATION_OFFSET };
    this.post.setGrading(this.grading);
    if (look?.blurPlane) this.blur = new LightBlur();
  }

  /** Release the post-processing WebGL contexts (leaving a fight). */
  dispose() {
    this.post.dispose();
    this.blur?.dispose();
  }

  /** Size the offscreen world canvas to the camera viewport and point the view at it. */
  begin(out: CanvasRenderingContext2D, view: View): Viewport {
    const vp = cameraViewport(out.canvas.width, out.canvas.height);
    if (this.world.width !== vp.w || this.world.height !== vp.h) {
      this.world.width = vp.w;
      this.world.height = vp.h;
    }
    view.ctx = this.worldCtx;
    view.ox = view.oy = 0;
    view.fovMult = vp.heightMult;
    view.resize(vp.w, vp.h);
    return vp;
  }

  /** Background camera: drawables behind the BlurPlane at 360 px height, blurred, × (1 + vibrance). */
  background(view: View, far: Drawable[], clearColor: string) {
    const plane = this.look?.blurPlane;
    if (!plane) return;
    const h = BLUR_RT_HEIGHT, w = Math.max(1, Math.round(h * (view.width / Math.max(1, view.height))));
    const key = `${(view.x + view.shakeX).toFixed(4)},${(view.y + view.shakeY).toFixed(4)},${w.toFixed(4)},${view.fovMult.toFixed(4)},${far.length.toFixed(4)}`;
    if (key !== this.bgKey) {
      this.bgKey = key;
      if (this.bg.width !== w || this.bg.height !== h) {
        this.bg.width = this.bgCache.width = w;
        this.bg.height = this.bgCache.height = h;
      }
      const bv = this.bgView;
      bv.resize(w, h);
      bv.x = view.x;
      bv.y = view.y;
      bv.shakeX = view.shakeX;
      bv.shakeY = view.shakeY;
      bv.fovMult = view.fovMult;
      bv.screen();
      this.bgCtx.fillStyle = clearColor;
      this.bgCtx.fillRect(0, 0, w, h);
      for (const d of far) d.draw(bv);
      bv.screen();
      const c = this.bgCacheCtx;
      c.setTransform(1, 0, 0, 1, 0, 0);
      const blurred = this.blur?.process(this.bg, plane.vibrance);
      if (blurred) {
        c.drawImage(blurred, 0, 0);
      } else {
        // Canvas2D fallback: CSS Gaussian with the same σ as 2× (H,V) Light Blur passes
        c.fillStyle = clearColor;
        c.fillRect(0, 0, w, h);
        c.filter = `blur(${LIGHT_BLUR_SIGMA.toFixed(3)}px) brightness(${1 + plane.vibrance})`;
        c.drawImage(this.bg, 0, 0);
        c.filter = "none";
      }
    }
    const ctx = this.worldCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low";
    ctx.drawImage(this.bgCache, 0, 0, view.width, view.height);
    ctx.restore();
  }

  /** Image effects, then blit into the viewport of the visible canvas. */
  end(out: CanvasRenderingContext2D, vp: Viewport) {
    const result = this.post.process(this.world);
    out.save();
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalAlpha = 1;
    out.globalCompositeOperation = "source-over";
    if (vp.w !== out.canvas.width || vp.h !== out.canvas.height) {
      out.fillStyle = "#000";
      out.fillRect(0, 0, out.canvas.width, out.canvas.height);
    }
    out.drawImage(result ?? this.world, vp.x, vp.y);
    out.restore();
    if (!result && this.grading) gradeImageData(out, this.grading, vp.x, vp.y, vp.w, vp.h);
  }
}
