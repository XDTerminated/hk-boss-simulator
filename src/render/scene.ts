import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
// Loads a scene exported by tools/export_scene.py: collision → World, sprites → Drawables.
import { type Box, type Collider, Layer, type Vec2, World } from "../engine/physics";
import { convexParts } from "../engine/rigid";
import { CAM_DIST, type Drawable, type View } from "./view";

interface SceneFrame { s: number; x: number; y: number; w: number; h: number; ox: number; oy: number; ppu: number; n: string }
interface SceneSprite {
  f: number; x: number; y: number; z: number; m: number[]; color: number[];
  sortingLayer: number; order: number; material?: number; path: string; animated?: boolean; boss?: boolean; tiles?: boolean;
}
interface SceneMaterial { name: string; shader: string; colors?: Record<string, number[]> }
interface SceneCollider {
  type: string; name: string; path: string; layer: number; components: string[];
  points?: number[][]; paths?: number[][][]; aabb?: number[]; rect?: number[]; battleGate?: boolean;
  /** DamageHero on the same object. */
  damage?: { amount: number; hazardType: number; shadowDashHazard: boolean };
  /** PhysicsMaterial2D friction (0 when the collider has no material) */
  friction?: number;
}

export interface SceneData {
  scene: string;
  bounds: { x: number; y: number; w: number; h: number };
  sortingLayers: { index: number; name: string; id: number }[];
  /** What the Knight bumps into, and every other collider. */
  colliders: SceneCollider[];
  triggers?: SceneCollider[];
  markers: Record<string, unknown> & {
    cameraLocks?: { name: string; path?: string; active?: boolean; box: { rect: number[] }; params: Record<string, number> }[];
    transitions?: { name: string; active: boolean; pos: number[]; box: { rect: number[] } | null; params: Record<string, number>; respawnMarker?: { pos: number[] } | null }[];
    hazardRespawns?: { box: { rect: number[] } | null; once: boolean; at: number[]; faceRight: boolean }[];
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
  private get pages() {
    let p = pageCaches.get(this.data);
    if (!p) pageCaches.set(this.data, (p = sheetPages(this.data, this.sheets)));
    return p;
  }
  private get tintCache() {
    let c = tintCaches.get(this.data);
    if (!c) tintCaches.set(this.data, (c = new Map()));
    return c;
  }
  /** Colliders by GameObject name (e.g. battle gates). */
  readonly named = new Map<string, Collider>();
  /** Every collider by its GameObject's scene path (objects with several boxes, e.g. "Battle Scene/FK Floor/Floor"). */
  readonly byPath = new Map<string, Collider[]>();
  /** Scenes merged in with absorb() (additive scenes share world coordinates). */
  readonly merged: Scene[] = [];

  private constructor(readonly data: SceneData, private sheets: HTMLImageElement[], opts: SceneOptions) {
    this.buildColliders(opts);
    this.closeExits();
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
    const scene = new Scene(data, sheets, opts);
    await scene.prewarm();
    return scene;
  }

  /**
   * Canvas2D records draws and rasterizes them when the canvas is first used: a band or tint bake first drawn
   * mid-fight would be rasterized then (decoding and uploading the sheet it was copied from if that is no longer
   * cached). Snapshotting each canvas now does that work while loading.
   */
  private async prewarm() {
    if (HEADLESS || typeof createImageBitmap === "undefined") return;
    const todo = new Set<HTMLCanvasElement>();
    for (const pg of this.pages) if (pg && !warmed.has(pg.cv)) todo.add(pg.cv);
    for (const cv of this.tintCache.values()) if (!warmed.has(cv)) todo.add(cv);
    await Promise.all([...todo].map(async (cv) => {
      warmed.add(cv);
      try {
        (await createImageBitmap(cv)).close();
      } catch { /* not fatal: it rasterizes on first draw instead */ }
    }));
  }

  /** The ways out (TransitionPoint) lead nowhere here: a wall beside or above, and a fall sends the Knight back (Fight). */
  private closeExits() {
    for (const t of this.data.markers.transitions ?? []) {
      if (!t.active || !t.box || t.params.isADoor) continue;
      const [x, y, w, h] = t.box.rect, side = t.name.replace(/\d+$/, ""), box = { x0: x, y0: y, x1: x + w, y1: y + h };
      if (side === "bot") this.world.pits.push(box);
      else this.world.add({ name: `exit ${t.name}`, box, layer: Layer.HERO_DETECTOR, friction: 0 });
    }
  }

  private buildColliders(opts: SceneOptions) {
    for (const c of this.data.colliders) {
      if (opts.skipCollider?.(c.name, c.path)) continue;
      const tags = new Set(c.components.filter((n) => ["NonSlider", "Roof", "SteepSlope", "NonBouncer", "NoHardLanding", "NonThunker"].includes(n)));
      if (tags.has("Roof")) tags.add("NonSlider"); // class Roof : NonSlider
      const add = (box: Box) => {
        const col: Collider = { name: c.name, box, layer: c.layer, tags: tags.size ? tags : undefined, friction: c.friction ?? 0 };
        this.world.add(col);
        let list = this.byPath.get(c.path);
        if (!list) this.byPath.set(c.path, (list = []));
        list.push(col);
        return col;
      };
      if (c.type === "EdgeCollider2D" && c.points) {
        // tile-map outlines are axis-aligned: each segment becomes a zero-thickness box
        for (let i = 0; i + 1 < c.points.length; i++) {
          const [ax, ay] = c.points[i], [bx, by] = c.points[i + 1];
          add({ x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) });
        }
      } else if (c.type === "PolygonCollider2D" && c.paths) {
        // PolygonCollider2D outline (roof arches, wedges): axis-aligned edges become one box, slanted edges a chain
        // of short boxes (≤ 0.25 units), so the surface is followed within a fraction of a unit
        for (const path of c.paths) {
          for (let i = 0; i < path.length; i++) {
            const [ax, ay] = path[i], [bx, by] = path[(i + 1) % path.length];
            const axis = Math.abs(ax - bx) < 1e-4 || Math.abs(ay - by) < 1e-4;
            const n = axis ? 1 : Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.25));
            for (let k = 0; k < n; k++) {
              const x0 = ax + ((bx - ax) * k) / n, y0 = ay + ((by - ay) * k) / n;
              const x1 = ax + ((bx - ax) * (k + 1)) / n, y1 = ay + ((by - ay) * (k + 1)) / n;
              add({ x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) });
            }
          }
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
  }

  /**
   * The "unmasker" FSM on a veil the Knight starts inside of (GG_Hollow_Knight's white_scene_glow): once he is in
   * position iTweenFadeTo takes it and its children to alpha 0, linearly, over the FSM's Fade Time.
   */
  unmask: Record<string, number> = {};
  clock = 0;

  private buildSprites(opts: SceneOptions) {
    const layerOrder = new Map(this.data.sortingLayers.map((l, i) => [l.index ?? i, i]));
    for (const s of this.data.sprites) {
      if (s.boss || opts.skipSprite?.(s.path)) continue;
      const fr = this.data.frames[s.f];
      if (!fr) continue;
      const mat = s.material != null ? this.data.materials[s.material] : undefined;
      const shader = mat?.shader ?? "";
      const blend: GlobalCompositeOperation =
        shader.includes("LinearDodge") || shader.includes("Additive") ? "lighter" : shader.includes("Screen") ? "screen" : shader.includes("BlendModes/Overlay") ? "overlay" : "source-over";
      if (shader === "Sprites/Default Mix Channels") continue; // "Vignette Cutout Ultrawide": only covers what lies beyond a 16:9 picture
      const mc = mat?.colors?._Color ?? [1, 1, 1, 1];
      const color = [s.color[0] * mc[0], s.color[1] * mc[1], s.color[2] * mc[2], s.color[3] * mc[3]];
      // world-space AABB of the sprite quad for culling
      const corners = [[fr.ox, fr.oy], [fr.ox + fr.w / fr.ppu, fr.oy], [fr.ox, fr.oy - fr.h / fr.ppu], [fr.ox + fr.w / fr.ppu, fr.oy - fr.h / fr.ppu]]
        .map(([lx, ly]) => [s.m[0] * lx + s.m[2] * ly + s.m[4], s.m[1] * lx + s.m[3] * ly + s.m[5]]);
      const bx0 = Math.min(...corners.map((c) => c[0])), bx1 = Math.max(...corners.map((c) => c[0]));
      const by0 = Math.min(...corners.map((c) => c[1])), by1 = Math.max(...corners.map((c) => c[1]));
      const sheet = this.sheets[fr.s];
      // where the frame is drawn from: the sheet, or the band of it that holds the frame (see sheetPages)
      const page = HEADLESS ? null : this.pages[s.f];
      const src: CanvasImageSource = page?.cv ?? sheet, sx = fr.x, sy = fr.y - (page?.y ?? 0);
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
      const fullAlpha = color[3], veil = s.path.split("/")[0];
      const z = s.z;
      const tiles = !!s.tiles;
      this.drawables.push({
        sortLayer: layerOrder.get(s.sortingLayer) ?? 0,
        order: s.order,
        z,
        draw: (v: View) => {
          // cull against the visible rect at this depth (View.visibleRect, inlined)
          const k = (v.dist + z) / CAM_DIST;
          if (k <= 0.3 / CAM_DIST) return; // behind the near clip plane
          const hw = (v.viewWidth / 2) * k, hh = (v.viewHeight / 2) * k, vx = v.x + v.shakeX, vy = v.y + v.shakeY;
          if (bx1 < vx - hw || bx0 > vx + hw || by1 < vy - hh || by0 > vy + hh) return;
          const fade = this.unmask[veil];
          const alpha = fade ? fullAlpha * Math.max(0, 1 - this.clock / fade) : fullAlpha;
          if (alpha <= 0) return;
          const ctx = v.ctx;
          // View.setDepth(z) · P in one setTransform
          const sc = v.ppu / k;
          const tx = v.ox + v.width / 2 - vx * sc, ty = v.oy + v.height / 2 + vy * sc;
          ctx.setTransform(sc * pa, -sc * pb, sc * pc, -sc * pd, sc * pe + tx, -sc * pf + ty);
          if (alpha !== 1) ctx.globalAlpha = alpha;
          if (blend !== "source-over") ctx.globalCompositeOperation = blend;
          if (tiles) ctx.imageSmoothingEnabled = false;
          if (tinted) ctx.drawImage(tinted, 0, 0);
          else ctx.drawImage(src, sx, sy, fr.w, fr.h, 0, 0, fr.w, fr.h);
          if (alpha !== 1) ctx.globalAlpha = 1;
          if (blend !== "source-over") ctx.globalCompositeOperation = "source-over";
          if (tiles) ctx.imageSmoothingEnabled = true;
        },
      });
    }
  }

  /** Camera locks that belong to objects the fight builds itself (by scene path) are left out. */
  skipLock: ((path: string) => boolean) | null = null;

  cameraLocks(): { name: string; box: Box; params: Record<string, number> }[] {
    const own = (this.data.markers.cameraLocks ?? []).filter((c) => c.box && c.active !== false && !this.skipLock?.(c.path ?? c.name)).map((c) => {
      const [x, y, w, hh] = c.box.rect;
      return { name: c.name, box: { x0: x, y0: y, x1: x + w, y1: y + hh }, params: c.params };
    });
    return [...own, ...this.merged.flatMap((m) => m.cameraLocks())];
  }

  /** Spikes, thorns and acid (DamageHero hazard types 2 and up) outside `skip`; a concave outline comes as several convex colliders of one name. */
  hazards(skip: (path: string) => boolean): Collider[] {
    const own = (this.data.triggers ?? []).flatMap((c, i) => {
      if (!c.damage || c.damage.hazardType < 2 || skip(c.path)) return [];
      const base = {
        name: `${c.name}#${this.data.scene}${i}`, layer: c.layer, isTrigger: true, damage: c.damage,
        tags: new Set(c.components.filter((n) => n === "NonBouncer")), tinks: c.components.filter((n) => n === "TinkEffect").length,
      };
      if (c.rect) return [{ ...base, box: { x0: c.rect[0], y0: c.rect[1], x1: c.rect[0] + c.rect[2], y1: c.rect[1] + c.rect[3] } }];
      return (c.paths ?? (c.points ? [c.points] : [])).flatMap((path) => convexParts(path.map(([x, y]) => ({ x, y })))).map((poly) => ({ ...base, poly, box: bounds(poly) }));
    });
    return [...own, ...this.merged.flatMap((m) => m.hazards(skip))];
  }

  /** Godhome's way in: where the Knight appears, and the marker hazards send him back to. */
  door(): (Vec2 & { respawn: Vec2 }) | null {
    const t = this.data.markers.transitions?.find((d) => d.name === "door_dreamEnter");
    if (!t) return null;
    const [x, y] = t.pos, [rx, ry] = t.respawnMarker?.pos ?? t.pos;
    return { x, y, respawn: { x: rx, y: ry } };
  }

  /** HazardRespawnTriggers: where a hazard puts the Knight once he has been through one. */
  hazardRespawns(): RespawnTrigger[] {
    const own = (this.data.markers.hazardRespawns ?? []).flatMap((m) => {
      if (!m.box) return [];
      const [x, y, w, h] = m.box.rect;
      return [{ box: { x0: x, y0: y, x1: x + w, y1: y + h }, once: m.once, to: { x: m.at[0], y: m.at[1], faceRight: m.faceRight } }];
    });
    return [...own, ...this.merged.flatMap((m) => m.hazardRespawns())];
  }

  /**
   * Merge an additively loaded scene (Crossroads_10_boss over Crossroads_10): same world coordinates, so its
   * colliders join this world, its sprites join the static scenery and its camera locks join cameraLocks().
   */
  absorb(other: Scene) {
    for (const c of other.world.colliders) this.world.add(c);
    this.world.pits.push(...other.world.pits);
    for (const [k, v] of other.named) if (!this.named.has(k)) this.named.set(k, v);
    for (const [k, v] of other.byPath) this.byPath.set(k, [...(this.byPath.get(k) ?? []), ...v]);
    this.drawables.push(...other.drawables);
    this.merged.push(other);
  }
}

const bounds = (p: { x: number; y: number }[]): Box => ({
  x0: Math.min(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), x1: Math.max(...p.map((q) => q.x)), y1: Math.max(...p.map((q) => q.y)),
});

export interface RespawnTrigger { box: Box; once: boolean; to: { x: number; y: number; faceRight: boolean } }

export interface SceneOptions {
  skipSprite?(path: string): boolean;
  skipCollider?(name: string, path: string): boolean;
}


const sceneCache = new Map<string, Promise<{ data: SceneData; sheets: HTMLImageElement[] }>>();
/** Tint bakes per scene data, shared by every Scene built from it. */
const tintCaches = new WeakMap<SceneData, Map<string, HTMLCanvasElement>>();

/** Canvases already rasterized by Scene.prewarm. */
const warmed = new WeakSet<HTMLCanvasElement>();

/** Frame index → the band canvas it is drawn from, per scene data (shared by every Scene built from it). */
const pageCaches = new WeakMap<SceneData, (Page | undefined)[]>();
interface Page { cv: HTMLCanvasElement; y: number }

/**
 * Chrome's Canvas2D pays a flush per drawImage whose source is larger than 32 MiB (≈ 60 µs of GPU time per call
 * instead of ≈ 13 µs, measured on Crossroads_10's 4085×2329 sheet), which made drawing the room's sprites
 * directly cost ~4× what it should. Sheets above the limit are cut into horizontal bands (canvas copies of the
 * sheet rows, texel for texel) with every frame, plus a margin of PAGE_MARGIN rows, wholly inside one band:
 * bilinear sampling never reaches more than one texel past a frame's rect, so what is sampled is unchanged.
 */
const MAX_PAGE_TEXELS = 4096 * 1024;
const PAGE_MARGIN = 2;

function sheetPages(data: SceneData, sheets: HTMLImageElement[]): (Page | undefined)[] {
  const out: (Page | undefined)[] = new Array(data.frames.length);
  if (HEADLESS || typeof document === "undefined") return out;
  sheets.forEach((img, si) => {
    const W = img.naturalWidth, H = img.naturalHeight;
    if (W * H * 4 <= 32 * 1024 * 1024) return;
    const bandH = Math.max(1, Math.floor(MAX_PAGE_TEXELS / W));
    const frames = data.frames.map((f, i) => ({ f, i })).filter((e) => e.f.s === si).sort((a, b) => a.f.y - b.f.y);
    interface Band { y: number; h: number; frames: number[] }
    let band: Band | null = null;
    const bands: Band[] = [];
    for (const { f, i } of frames) {
      const y0 = Math.max(0, f.y - PAGE_MARGIN), y1 = Math.min(H, f.y + f.h + PAGE_MARGIN);
      if (!band || y0 < band.y || y1 > band.y + band.h) {
        band = { y: y0, h: Math.min(H - y0, Math.max(bandH, y1 - y0)), frames: [] };
        bands.push(band);
      }
      band.frames.push(i);
    }
    for (const b of bands) {
      const cv = document.createElement("canvas");
      cv.width = W;
      cv.height = b.h;
      const fill = () => {
        const x = cv.getContext("2d")!;
        x.imageSmoothingEnabled = false;
        x.drawImage(img, 0, b.y, W, b.h, 0, 0, W, b.h);
      };
      fill();
      cv.addEventListener("contextrestored", fill);
      const page = { cv, y: b.y };
      for (const i of b.frames) out[i] = page;
    }
  });
  return out;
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
