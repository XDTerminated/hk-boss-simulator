import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
// Loads a scene exported by tools/export_scene.py: collision → World, sprites → Drawables.
import { type Box, type Collider, Layer, World } from "../engine/physics";
import type { Drawable, View } from "./view";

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
  /** Colliders by GameObject name (e.g. battle gates). */
  readonly named = new Map<string, Collider>();

  private constructor(readonly data: SceneData, private sheets: HTMLImageElement[], opts: SceneOptions) {
    this.buildColliders(opts);
    this.buildSprites(opts);
  }

  static async load(base: string, opts: SceneOptions = {}): Promise<Scene> {
    const res = await fetch(assetUrl(`${base}/scene.json`));
    if (!res.ok) throw new Error(`missing ${base}/scene.json — run tools/export_scene.py`);
    const data = (await res.json()) as SceneData;
    const sheets = await Promise.all(data.sheets.map((s) => loadImage(`${base}/${s}`)));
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
      const tinted = !HEADLESS && needsTint ? tintedFrame(sheet, fr, color) : null;
      this.drawables.push({
        sortLayer: layerOrder.get(s.sortingLayer) ?? 0,
        order: s.order,
        z: s.z,
        draw: (v: View) => {
          const r = v.visibleRect(s.z);
          if (bx1 < r.x0 || bx0 > r.x1 || by1 < r.y0 || by0 > r.y1) return;
          const ctx = v.ctx;
          v.setDepth(s.z);
          ctx.save();
          ctx.transform(s.m[0], s.m[1], s.m[2], s.m[3], s.m[4], s.m[5]);
          ctx.transform(1 / fr.ppu, 0, 0, -1 / fr.ppu, fr.ox, fr.oy);
          ctx.globalAlpha = color[3];
          ctx.globalCompositeOperation = blend;
          if (s.tiles) ctx.imageSmoothingEnabled = false;
          if (tinted) ctx.drawImage(tinted, 0, 0);
          else ctx.drawImage(sheet, fr.x, fr.y, fr.w, fr.h, 0, 0, fr.w, fr.h);
          ctx.restore();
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
