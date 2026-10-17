// Chrome's Canvas2D decodes an <img> the first time it is drawn into a canvas, synchronously on the main thread
// while flushing the draw (≈ 100–200 ms for a 2048² sprite sheet), then uploads it. A boss's later animations
// live on other sheets, so the first time one plays the fight hitched by that much. Drawing every image once
// into a GPU canvas right after it loads moves the decode and upload to loading. Output is unaffected.

let warmCtx: CanvasRenderingContext2D | null | undefined;

export async function prewarmForCanvas(img: HTMLImageElement): Promise<void> {
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") return;
  if (warmCtx === undefined) {
    const cv = document.createElement("canvas");
    // big enough to be GPU-accelerated (tiny canvases are rasterized in software, with their own decode cache)
    cv.width = cv.height = 256;
    warmCtx = cv.getContext("2d");
  }
  if (!warmCtx || !img.naturalWidth) return;
  try {
    // one texel at scale 1: the decode cache decodes (and uploads) the whole image at full size
    warmCtx.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
    // snapshotting the canvas flushes the draw, which is when the decode happens
    (await createImageBitmap(warmCtx.canvas)).close();
  } catch {
    /* not fatal: the image is decoded on first draw instead */
  }
}
