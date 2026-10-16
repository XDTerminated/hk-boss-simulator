import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
// Loads a scene exported by tools/export_scene.py: collision → World, sprites → Drawables.
import { type Box, type Collider, Layer, World } from "../engine/physics";
import { CAM_DIST, type Drawable, type View } from "./view";

interface SceneFrame { s: number; x: number; y: number; w: number; h: number; ox: number; oy: number; ppu: number; n: string }
interface SceneSprite {
  f: number; x: number; y: number; z: number; m: number[]; color: number[];
  sortingLayer: number; order: number; material?: string; path: string; animated?: boolean; boss?: boolean; tiles?: boolean;
}
interface SceneMaterial { name: string; shader: string; colors?: Record<string, number[]> }
interface SceneCollider {
  type: string; name: string; path: string; layer: number; components: string[];
  points?: number[][]; paths?: number[][][]; aabb?: number[]; rect?: number[]; battleGate?: boolean;
  /** PhysicsMaterial2D friction (0 when the collider has no material) */
  friction?: number;
}

export interface SceneData {
  scene: string;
  bounds: { x: number; y: number; w: number; h: number };
  sortingLayers: { index: number; name: string; id: number }[];
  colliders: SceneCollider[];
  markers: Record<string, unknown> & {
    cameraLocks?: { name: string; box: { rect: number[] }; params: Record<string, number> }[];
    battleGates?: { name: string; pos: number[]; box: { rect: number[] } }[];
  };
  materials: SceneMaterial[];
  sheets: string[];
  frames: SceneFrame[];
  sprites: SceneSprite[];
}

export class Scene {
  readonly world = new World();
  readonly drawables: Drawable[] = [];
  private get tintCache() {
    let c = tintCaches.get(this.data);
    if (!c) tintCaches.set(this.data, (c = new Map()));
    return c;
  }
  /** Colliders by GameObject name (e.g. battle gates). */
  readonly named = new Map<string, Collider>();

  private constructor(readonly data: SceneData, private sheets: HTMLImageElement[], opts: SceneOptions) {
    this.buildColliders(opts);
    this.buildSprites(opts);
  }

  static async load(base: string, opts: SceneOptions = {}): Promise<Scene> {
    // scene data and sheets are loaded once; each fight builds a fresh Scene (its colliders change during a fight)
    let p = sceneCache.get(base);
    if (!p) {
      p = (async () => {
        const res = await fetch(assetUrl(`${base}/scene.json`));
        if (!res.ok) throw new Error(`missing ${base}/scene.json — run tools/export_scene.py`);
        const data = (await res.json()) as SceneData;
        const sheets = await Promise.all(data.sheets.map((s) => loadImage(`${base}/${s}`)));
        return { data, sheets };
      })();
      p.catch(() => sceneCache.delete(base));
      sceneCache.set(base, p);
    }
    const { data, sheets } = await p;
    return new Scene(data, sheets, opts);
  }

  private buildColliders(opts: SceneOptions) {
    for (const c of this.data.colliders) {
      if (opts.skipCollider?.(c.name, c.path)) continue;
      const tags = new Set(c.components.filter((n) => ["NonSlider", "SteepSlope", "NonBouncer", "NoHardLanding", "NonThunker"].includes(n)));
      const add = (box: Box) => {
        const col: Collider = { name: c.name, box, layer: c.layer === Layer.TERRAIN ? Layer.TERRAIN : c.layer, tags: tags.size ? tags : undefined, friction: c.friction ?? 0 };
        this.world.add(col);
        return col;
      };
      if (c.type === "EdgeCollider2D" && c.points) {
        // tile-map outlines are axis-aligned: each segment becomes a zero-thickness box
        for (let i = 0; i + 1 < c.points.length; i++) {
          const [ax, ay] = c.points[i], [bx, by] = c.points[i + 1];
          add({ x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) });
        }
      } else if (c.rect) {
        const [x, y, w, hh] = c.rect;
        const col = add({ x0: x, y0: y, x1: x + w, y1: y + hh });
        this.named.set(c.name, col);
      } else if (c.aabb) {
        const [x0, y0, x1, y1] = c.aabb;
        this.named.set(c.name, add({ x0, y0, x1, y1 }));
      }
    }
    // Every collider the hero touches in the arena is treated as terrain (layer 8 semantics).
    for (const col of this.world.colliders) col.layer = Layer.TERRAIN;
  }

  private buildSprites(opts: SceneOptions) {
    const layerOrder = new Map(this.data.sortingLayers.map((l, i) => [l.index ?? i, i]));
    const mats = new Map(this.data.materials.map((m) => [m.name, m]));
    for (const s of this.data.sprites) {
      if (s.boss || opts.skipSprite?.(s.path)) continue;
      const fr = this.data.frames[s.f];
      if (!fr) continue;
      const mat = s.material ? mats.get(s.material) : undefined;
      const shader = mat?.shader ?? "";
      const blend: GlobalCompositeOperation =
        shader.includes("LinearDodge") || shader.includes("Additive") ? "lighter" : shader.includes("Screen") ? "screen" : "source-over";
      const mc = mat?.colors?._Color ?? [1, 1, 1, 1];
      const color = [s.color[0] * mc[0], s.color[1] * mc[1], s.color[2] * mc[2], s.color[3] * mc[3]];
      // world-space AABB of the sprite quad for culling
      const corners = [[fr.ox, fr.oy], [fr.ox + fr.w / fr.ppu, fr.oy], [fr.ox, fr.oy - fr.h / fr.ppu], [fr.ox + fr.w / fr.ppu, fr.oy - fr.h / fr.ppu]]
        .map(([lx, ly]) => [s.m[0] * lx + s.m[2] * ly + s.m[4], s.m[1] * lx + s.m[3] * ly + s.m[5]]);
      const bx0 = Math.min(...corners.map((c) => c[0])), bx1 = Math.max(...corners.map((c) => c[0]));
      const by0 = Math.min(...corners.map((c) => c[1])), by1 = Math.max(...corners.map((c) => c[1]));
      const sheet = this.sheets[fr.s];
      const needsTint = color[0] < 0.999 || color[1] < 0.999 || color[2] < 0.999;
      let tinted: HTMLCanvasElement | null = null;
      if (!HEADLESS && needsTint) {
        // identical sprites share one bake
        const key = `${s.f}|${color[0]}|${color[1]}|${color[2]}`;
        tinted = this.tintCache.get(key) ?? null;
        if (!tinted) this.tintCache.set(key, (tinted = tintedFrame(sheet, fr, color)));
      }
      // sprite matrix × frame placement, composed once: world = M · F · pixel
      const [ma, mb, mc2, md, me, mf] = s.m;
      const fa = 1 / fr.ppu, fd = -1 / fr.ppu;
      const pa = ma * fa, pb = mb * fa, pc = mc2 * fd, pd = md * fd;
      const pe = ma * fr.ox + mc2 * fr.oy + me, pf = mb * fr.ox + md * fr.oy + mf;
      const alpha = color[3];
      const z = s.z;
      const k = (CAM_DIST + z) / CAM_DIST;
      const tiles = !!s.tiles;
      this.drawables.push({
        sortLayer: layerOrder.get(s.sortingLayer) ?? 0,
        order: s.order,
        z,
        draw: (v: View) => {
          // cull against the visible rect at this depth (View.visibleRect, inlined)
          const hw = (v.viewWidth / 2) * k, hh = (v.viewHeight / 2) * k;
          if (bx1 < v.x - hw || bx0 > v.x + hw || by1 < v.y - hh || by0 > v.y + hh) return;
          const ctx = v.ctx;
          // View.setDepth(z) · P in one setTransform
          const sc = v.ppu / k;
          const tx = v.ox + v.width / 2 - (v.x + v.shakeX) * sc, ty = v.oy + v.height / 2 + (v.y + v.shakeY) * sc;
          ctx.setTransform(sc * pa, -sc * pb, sc * pc, -sc * pd, sc * pe + tx, -sc * pf + ty);
          if (alpha !== 1) ctx.globalAlpha = alpha;
          if (blend !== "source-over") ctx.globalCompositeOperation = blend;
          if (tiles) ctx.imageSmoothingEnabled = false;
          if (tinted) ctx.drawImage(tinted, 0, 0);
          else ctx.drawImage(sheet, fr.x, fr.y, fr.w, fr.h, 0, 0, fr.w, fr.h);
          if (alpha !== 1) ctx.globalAlpha = 1;
          if (blend !== "source-over") ctx.globalCompositeOperation = "source-over";
          if (tiles) ctx.imageSmoothingEnabled = true;
        },
      });
    }
  }

  cameraLocks() {
    return (this.data.markers.cameraLocks ?? []).map((c) => {
      const [x, y, w, hh] = c.box.rect;
      return { name: c.name, box: { x0: x, y0: y, x1: x + w, y1: y + hh }, params: c.params };
    });
  }
}

export interface SceneOptions {
  skipSprite?(path: string): boolean;
  skipCollider?(name: string, path: string): boolean;
}


const sceneCache = new Map<string, Promise<{ data: SceneData; sheets: HTMLImageElement[] }>>();
/** Tint bakes per scene data, shared by every Scene built from it. */
const tintCaches = new WeakMap<SceneData, Map<string, HTMLCanvasElement>>();

/** Bake a multiply tint once (static scenery). */
function tintedFrame(sheet: HTMLImageElement, f: SceneFrame, c: number[]) {
  const cv = document.createElement("canvas");
  cv.width = f.w;
  cv.height = f.h;
  const x = cv.getContext("2d")!;
  x.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  x.globalCompositeOperation = "multiply";
  x.fillStyle = `rgb(${c[0] * 255},${c[1] * 255},${c[2] * 255})`;
  x.fillRect(0, 0, f.w, f.h);
  x.globalCompositeOperation = "destination-in";
  x.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  return cv;
}
