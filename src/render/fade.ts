// _GameCameras/HudCamera/Blanker ("Blanker Control" FSM): a full-screen black sprite on the HUD camera.
// FADE IN: colour (0,0,0,0) → (0,0,0,1) with EaseColor (linear, scaled time) over "Fade Time".
// CameraController.FadeOut(HERO_DEATH) → tk2dCamera "CameraFade" FSM "RESPAWN FADE" → RespawnFadingOut:
// Fade Time = 0.75, FADE IN.

export class ScreenFader {
  alpha = 0;
  private from = 0;
  private to = 0;
  private t = 0;
  private dur = 0;

  /** Blanker Control "Fade In" (to black). */
  fadeIn(time: number) {
    this.from = 0;
    this.to = 1;
    this.t = 0;
    this.dur = time;
    this.alpha = 0;
    if (time <= 0) this.alpha = 1;
  }

  /** Blanker Control "Fade Out" (back to the picture) after `delay`. */
  fadeOut(time: number, delay = 0) {
    this.from = 1;
    this.to = 0;
    this.t = -delay;
    this.dur = time;
    this.alpha = 1;
  }

  /** Scaled deltaTime (EaseColor realTime = false). */
  update(dt: number) {
    if (this.dur <= 0 || this.t >= this.dur) return;
    this.t = Math.min(this.dur, this.t + dt);
    this.alpha = this.from + (this.to - this.from) * (Math.max(0, this.t) / this.dur);
  }

  /** Drawn over everything, HUD included (the Blanker lives on the HUD camera). */
  draw(ctx: CanvasRenderingContext2D) {
    if (this.alpha <= 0) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(0,0,0,${Math.min(1, this.alpha)})`;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
  }
}
