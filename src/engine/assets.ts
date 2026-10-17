import { prewarmForCanvas } from "../render/prewarm";

// Asset URL base (empty in the browser; tests set globalThis.__ASSET_BASE__ to the dev server).
export function assetUrl(path: string) {
  const base = (globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ ?? "";
  return base + path;
}

export const HEADLESS = typeof Image === "undefined";

const images = new Map<string, Promise<HTMLImageElement>>();

/** Load (once) and decode an image; later calls for the same URL reuse it (fight restarts). */
export function loadImage(src: string): Promise<HTMLImageElement> {
  if (HEADLESS) return Promise.resolve(null as unknown as HTMLImageElement);
  let p = images.get(src);
  if (!p) {
    p = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`failed to load ${src}`));
      img.src = src;
    }).then(async (img) => {
      // decode off the main thread now rather than on first draw (avoids a hitch when it first appears)
      try { await img.decode(); } catch { /* already decoded */ }
      // and for Canvas2D, whose first draw of an image would otherwise decode it mid-fight (render/prewarm.ts)
      await prewarmForCanvas(img);
      return img;
    });
    p.catch(() => images.delete(src));
    images.set(src, p);
  }
  return p;
}

const json = new Map<string, Promise<unknown>>();

/** Fetch and parse JSON once; every caller gets its own deep copy (so runtime mutation can't leak). */
export async function loadJson<T>(url: string): Promise<T> {
  let p = json.get(url);
  if (!p) {
    p = fetch(assetUrl(url)).then((res) => {
      if (!res.ok) throw new Error(`missing ${url}`);
      return res.json();
    });
    p.catch(() => json.delete(url));
    json.set(url, p);
  }
  return structuredClone(await p) as T;
}
