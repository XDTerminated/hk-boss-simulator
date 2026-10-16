// Asset URL base (empty in the browser; tests set globalThis.__ASSET_BASE__ to the dev server).
export function assetUrl(path: string) {
  const base = (globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ ?? "";
  return base + path;
}

export const HEADLESS = typeof Image === "undefined";

export function loadImage(src: string): Promise<HTMLImageElement> {
  if (HEADLESS) return Promise.resolve(null as unknown as HTMLImageElement);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });
}
