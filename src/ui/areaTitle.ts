// The game's Area Title card (HudCamera/Area Title Holder/Area Title, FSM "Area Title Control") as used by boss
// fights: the boss FSM activates it with Visited = true (and Display Right), so it takes the "small title" path:
//   Pause (next frame) -> Init/Other (Titles sheet <EVENT>_MAIN/_SUB/_SUPER) -> Set Text Small -> Pause Frame (next
//   frame) -> Bounds (MeshRenderer widths) -> Set Margin [R] -> Sub or Super Active? 2 [-> Super only 2]
//   -> Visited Appear (FadeGroupUp 1.5 s, Wait 6) -> Visited Disappear (FadeGroupDown 1.5 s, Wait 1.5) -> Done.
// Everything runs on scaled game time (Wait realTime=false, FadeGroup isRealtime=0), so it freezes with the fight.
//
// Text is TextMeshPro (legacy TMProOld) with the trajan_bold_tmpro SDF font and the "TextMeshPro/Distance Field"
// material (UNDERLAY_ON: a soft black underlay). Each line is laid out exactly like TMProOld.TextMeshPro
// .GenerateTextMesh and rasterised once per screen scale by evaluating the shader's face + underlay terms on the
// exported SDF atlas (tools/export_area_title.py -> public/extracted/ui/title/).
import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
import type { Coroutine } from "../engine/coroutine";
import { Time } from "../engine/time";
import type { Viewport } from "../render/pipeline";

interface TextJson {
  pos: [number, number]; scale: [number, number]; fontSize: number; characterSpacing: number; alignment: number;
  enableKerning: boolean; isOrthographic: boolean; margin: [number, number, number, number];
  container: { width: number; height: number; pivot: [number, number] };
}
interface FadeJson { fadeInTime: number; fadeOutTime: number; fullAlpha: number; downAlpha: number }
interface FontInfo { PointSize: number; Scale: number; Baseline: number; Ascender: number; Descender: number }
interface TitleJson {
  layout: {
    areaTitle: { pos: [number, number] };
    groups: Record<string, { pos: [number, number]; fadeGroup: FadeJson; texts: Record<"main" | "sub" | "super", TextJson> }>;
  };
  control: {
    smallTitleXPos: number; smallTitleXPosR: number; smallTitlePos: [number, number]; smallTitleYNoSub: number;
    visitedAppearWait: number; visitedDisappearWait: number; boundsWidthMax: number;
  };
  font: {
    fontInfo: FontInfo; normalStyle: number; normalSpacingOffset: number;
    /** id -> [x, y, width, height, xOffset, yOffset, xAdvance, scale] (atlas y from the top) */
    glyphs: Record<string, number[]>;
    kerning: [number, number, number][];
  };
  material: { keywords: string[]; floats: Record<string, number>; colors: Record<string, number[]> };
  atlas: { file: string; width: number; height: number };
}

let data: TitleJson | null = null;
let atlas: { a: Uint8Array; w: number; h: number } | null = null;
let loading: Promise<void> | null = null;

/** Load the exported layout, font metrics and SDF atlas (once). */
export function loadAreaTitle(): Promise<void> {
  loading ??= (async () => {
    try {
      const r = await fetch(assetUrl("/extracted/ui/title/title.json"));
      if (!r.ok) return;
      data = await r.json();
      if (HEADLESS) return;
      const img = await loadImage(`/extracted/ui/title/${data!.atlas.file}`);
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      const a = new Uint8Array(c.width * c.height);
      for (let i = 0; i < a.length; i++) a[i] = px[i * 4]; // grey = the Alpha8 texel
      atlas = { a, w: c.width, h: c.height };
    } catch {
      /* missing export: titles are skipped */
    }
  })();
  return loading;
}

// ------------------------------------------------------------------ TextMeshPro (TMProOld) layout

interface Glyph { x: number; y: number; w: number; h: number; xOff: number; yOff: number; adv: number; scale: number }
interface Quad { g: Glyph; x0: number; y0: number; x1: number; y1: number; charScale: number }
interface Line { quads: Quad[]; minX: number; maxX: number }

function glyph(code: number): Glyph | null {
  const f = data!.font, g = f.glyphs[code];
  if (g) return { x: g[0], y: g[1], w: g[2], h: g[3], xOff: g[4], yOff: g[5], adv: g[6], scale: g[7] || 1 };
  const fi = f.fontInfo;
  // TMP_FontAsset.ReadFontDefinition: a missing space gets a synthetic glyph (advance PointSize / 4)
  if (code === 32 || code === 160) return { x: 0, y: 0, w: fi.Ascender / 5, h: fi.Ascender - fi.Descender, xOff: 0, yOff: fi.Ascender, adv: fi.PointSize / 4, scale: 1 };
  return null;
}

/** ShaderUtilities.UpdateShaderRatios + GetPadding (not bold, no extra padding): the quad padding in atlas texels. */
function materialPadding() {
  const fl = data!.material.floats, kw = data!.material.keywords ?? [];
  const gs = fl._GradientScale, clamp = 1, ratiosOff = kw.includes("RATIOS_OFF");
  const w = (fl._WeightNormal * 2) / gs;
  const ratioA = ratiosOff ? 1 : (gs - clamp) / (gs * Math.max(1, w + fl._FaceDilate + fl._OutlineWidth + fl._OutlineSoftness));
  const k = (w + fl._FaceDilate) * (gs - clamp);
  const ratioB = ratiosOff ? 1 : Math.max(0, gs - clamp - k) / (gs * Math.max(1, fl._GlowOffset + fl._GlowOuter));
  const ratioC = ratiosOff ? 1 : Math.max(0, gs - clamp - k) /
    (gs * Math.max(1, Math.max(Math.abs(fl._UnderlayOffsetX), Math.abs(fl._UnderlayOffsetY)) + fl._UnderlayDilate + fl._UnderlaySoftness));
  const dil = fl._FaceDilate * ratioA;
  let p = fl._OutlineWidth * ratioA + fl._OutlineSoftness * ratioA + dil;
  if (kw.includes("GLOW_ON")) p = Math.max(p, dil + fl._GlowOffset * ratioB + fl._GlowOuter * ratioB);
  const pad = [p, p, p, p];
  if (kw.includes("UNDERLAY_ON")) {
    const ox = fl._UnderlayOffsetX * ratioC, oy = fl._UnderlayOffsetY * ratioC;
    const d = dil + fl._UnderlayDilate * ratioC + fl._UnderlaySoftness * ratioC;
    pad[0] = Math.max(pad[0], d - ox);
    pad[1] = Math.max(pad[1], d - oy);
    pad[2] = Math.max(pad[2], d + ox);
    pad[3] = Math.max(pad[3], d + oy);
  }
  return { padding: Math.max(...pad.map((v) => Math.min(v, 1))) * gs + 0.5, ratioA, ratioC };
}

/** One TextMeshPro line in the object's local space (before its transform scale), alignment Center. */
function layoutLine(text: string, t: TextJson): Line {
  const f = data!.font, fi = f.fontInfo;
  const pad = materialPadding().padding;
  const fontScale = (t.fontSize / fi.PointSize) * fi.Scale * (t.isOrthographic ? 1 : 0.1);
  const quads: Quad[] = [];
  let x = 0, lastVisibleAdvance = 0, lastScale = fontScale, maxAsc = 0, maxDesc = Infinity, prev = -1;
  let minX = Infinity, maxX = -Infinity;
  const style = f.normalStyle * 2;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const g = glyph(code);
    if (!g) continue;
    const s = fontScale * g.scale;
    if (t.enableKerning && prev >= 0) {
      const k = f.kerning.find((p) => p[0] === prev && p[1] === code);
      if (k) x += k[2] * s;
    }
    prev = code;
    maxAsc = Math.max(maxAsc, fi.Ascender * s);
    maxDesc = Math.min(maxDesc, fi.Descender * s);
    const visible = code === 9 || !/\s/.test(ch);
    if (visible) {
      const x0 = x + (g.xOff - pad - style) * s;
      const y0 = (fi.Baseline + g.yOff + pad) * s; // top
      const x1 = x0 + (g.w + pad * 2 + style * 2) * s;
      const y1 = y0 - (g.h + pad * 2) * s; // bottom
      quads.push({ g, x0, y0, x1, y1, charScale: s });
      minX = Math.min(minX, x0);
      maxX = Math.max(maxX, x1);
    }
    x += (g.adv + t.characterSpacing + f.normalSpacingOffset) * s;
    if (visible) {
      lastVisibleAdvance = x;
      lastScale = s;
    }
  }
  // line end: maxAdvance drops the trailing character spacing; Center: start at marginLeft + width/2 - maxAdvance/2
  const maxAdvance = lastVisibleAdvance - (t.characterSpacing + f.normalSpacingOffset) * lastScale;
  const W = t.container.width, H = t.container.height;
  const lineWidth = W + 0.0001 - t.margin[0] - t.margin[2];
  const ox = -W * t.container.pivot[0] + t.margin[0] + lineWidth / 2 - maxAdvance / 2;
  // vertical Center: container middle - (maxAscender + margin.y + maxDescender - margin.w) / 2
  const midY = -H * t.container.pivot[1] + H / 2;
  const oy = midY - (maxAsc + t.margin[1] + (quads.length ? maxDesc : 0) - t.margin[3]) / 2;
  for (const q of quads) {
    q.x0 += ox; q.x1 += ox; q.y0 += oy; q.y1 += oy;
  }
  return { quads, minX: minX + ox, maxX: maxX + ox };
}

// ------------------------------------------------------------------ SDF rasteriser (TMP Distance Field shader)

interface Raster { canvas: HTMLCanvasElement; x: number; y: number }

function sampleAtlas(u: number, v: number) {
  const { a, w, h } = atlas!;
  const fx = u - 0.5, fy = v - 0.5;
  let x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  let x1 = x0 + 1, y1 = y0 + 1;
  x0 = Math.min(w - 1, Math.max(0, x0)); x1 = Math.min(w - 1, Math.max(0, x1));
  y0 = Math.min(h - 1, Math.max(0, y0)); y1 = Math.min(h - 1, Math.max(0, y1));
  const top = a[y0 * w + x0] * (1 - tx) + a[y0 * w + x1] * tx;
  const bot = a[y1 * w + x0] * (1 - tx) + a[y1 * w + x1] * tx;
  return (top * (1 - ty) + bot * ty) / 255;
}

/**
 * Draw a laid-out line into its own canvas. `toScreen` maps local line units to canvas pixels (uniform scale `k`
 * px per local unit, y down). Per glyph quad (in order, premultiplied "Blend One OneMinusSrcAlpha"):
 *   scale = sqrt2 * pxPerWorldUnit * xScale * _GradientScale * 1.5 (xScale = charScale * lossyScale)
 *   face  = 1 - saturate((bias - c) * scale), bias = 0.5 - weight + 0.5 / scale  (no outline / softness)
 *   underlay: bScale = scale / (1 + softness*ratioC*scale), bBias = (0.5 - weight)*bScale - 0.5 - dilate*ratioC*0.5*bScale
 *   rgba = face*FaceColor + UnderlayColor*saturate(c*bScale - bBias)*(1 - face.a)
 */
function rasterLine(line: Line, ox: number, oy: number, k: number): Raster | null {
  if (!line.quads.length || !atlas) return null;
  const m = data!.material, fl = m.floats, { padding: pad, ratioA, ratioC } = materialPadding();
  const gs = fl._GradientScale;
  const face = m.colors._FaceColor ?? [1, 1, 1, 1], ul = m.colors._UnderlayColor ?? [0, 0, 0, 1];
  const underlay = (m.keywords ?? []).includes("UNDERLAY_ON");
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const sq = line.quads.map((q) => {
    const X0 = ox + q.x0 * k, X1 = ox + q.x1 * k, Y0 = oy - q.y0 * k, Y1 = oy - q.y1 * k;
    minX = Math.min(minX, X0); maxX = Math.max(maxX, X1); minY = Math.min(minY, Y0); maxY = Math.max(maxY, Y1);
    return { q, X0, X1, Y0, Y1 };
  });
  const bx = Math.floor(minX), by = Math.floor(minY);
  const W = Math.ceil(maxX) - bx + 1, H = Math.ceil(maxY) - by + 1;
  if (W <= 0 || H <= 0 || W * H > 4e6) return null;
  const buf = new Float32Array(W * H * 4); // premultiplied
  const weight = (fl._WeightNormal / 4 + fl._FaceDilate) * ratioA * 0.5;
  for (const { q, X0, X1, Y0, Y1 } of sq) {
    const g = q.g;
    const scale = Math.SQRT2 * k * q.charScale * gs * 1.5; // k * charScale = screen px per atlas texel
    const bias = 0.5 - weight + 0.5 / scale;
    const bScale = scale / (1 + fl._UnderlaySoftness * ratioC * scale);
    const bBias = (0.5 - weight) * bScale - 0.5 - fl._UnderlayDilate * ratioC * 0.5 * bScale;
    // underlay offset in texels: -(offset * ratioC) * GradientScale
    const uox = -fl._UnderlayOffsetX * ratioC * gs, uoy = fl._UnderlayOffsetY * ratioC * gs; // atlas y is down here
    const ax0 = g.x - pad, ax1 = g.x + g.w + pad, ay0 = g.y - pad, ay1 = g.y + g.h + pad;
    const px0 = Math.max(0, Math.ceil(X0 - bx - 0.5)), px1 = Math.min(W - 1, Math.floor(X1 - bx - 0.5));
    const py0 = Math.max(0, Math.ceil(Y0 - by - 0.5)), py1 = Math.min(H - 1, Math.floor(Y1 - by - 0.5));
    for (let py = py0; py <= py1; py++) {
      const cy = by + py + 0.5;
      const av = ay0 + ((cy - Y0) / (Y1 - Y0)) * (ay1 - ay0);
      for (let px = px0; px <= px1; px++) {
        const cx = bx + px + 0.5;
        const au = ax0 + ((cx - X0) / (X1 - X0)) * (ax1 - ax0);
        const c = sampleAtlas(au, av);
        const fa = 1 - Math.min(1, Math.max(0, (bias - c) * scale));
        let r = face[0] * face[3] * fa, gg = face[1] * face[3] * fa, b = face[2] * face[3] * fa, a = face[3] * fa;
        if (underlay) {
          const d = (uox || uoy ? sampleAtlas(au + uox, av + uoy) : c) * bScale;
          const ua = Math.min(1, Math.max(0, d - bBias)) * (1 - a);
          r += ul[0] * ul[3] * ua; gg += ul[1] * ul[3] * ua; b += ul[2] * ul[3] * ua; a += ul[3] * ua;
        }
        if (a <= 0) continue;
        const i = (py * W + px) * 4, inv = 1 - a;
        buf[i] = r + buf[i] * inv;
        buf[i + 1] = gg + buf[i + 1] * inv;
        buf[i + 2] = b + buf[i + 2] * inv;
        buf[i + 3] = a + buf[i + 3] * inv;
      }
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g2 = canvas.getContext("2d")!;
  const img = g2.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const a = buf[i * 4 + 3];
    if (a <= 0) continue;
    img.data[i * 4] = Math.round((buf[i * 4] / a) * 255);
    img.data[i * 4 + 1] = Math.round((buf[i * 4 + 1] / a) * 255);
    img.data[i * 4 + 2] = Math.round((buf[i * 4 + 2] / a) * 255);
    img.data[i * 4 + 3] = Math.round(Math.min(1, a) * 255);
  }
  g2.putImageData(img, 0, 0);
  return { canvas, x: bx, y: by };
}

// ------------------------------------------------------------------ the card (Area Title Control, visited path)

type Part = "main" | "sub" | "super";

export class AreaTitleCard {
  /** Area Title active (FSM running; Done deactivates it). */
  active = true;
  /** FadeGroup renderers enabled + text colour alpha. */
  private shown = false;
  private alpha = 0;
  private lines: { part: Part; line: Line; text: TextJson }[] = [];
  private folder = { x: 0, y: 0 };
  private raster: { key: string; r: (Raster | null)[] } | null = null;

  constructor(
    private strings: () => Record<string, string> | null,
    private event: string,
    private displayRight: boolean,
    /** the fight this card belongs to (drawn only with it) */
    readonly owner: unknown,
  ) {}

  *run(): Coroutine {
    // Pause: DestroyAllChildren, folders off, NextFrameEvent
    yield;
    // Init -> Other: <EVENT>_MAIN/_SUB/_SUPER from the Titles sheet (wait if the sheet is still downloading)
    let t = this.strings();
    while (!t) {
      yield;
      t = this.strings();
    }
    if (!data) {
      this.active = false;
      return;
    }
    const main = t[`${this.event}_MAIN`] ?? "", sub = t[`${this.event}_SUB`] ?? "", sup = t[`${this.event}_SUPER`] ?? "";
    const hasSub = sub !== "", hasSup = sup !== "";
    // Visited Check -> Set Text Small: texts set, Title Small folder at (-13.68, -12.41), renderers off (FadeGroup)
    const c = data.control, grp = data.layout.groups["Title Small"];
    this.folder = { x: c.smallTitlePos[0], y: c.smallTitlePos[1] };
    for (const [part, s] of [["main", main], ["sub", sub], ["super", sup]] as [Part, string][]) {
      const text = grp.texts[part];
      this.lines.push({ part, line: layoutLine(s.replace(/<br>/g, "\n"), text), text });
    }
    // Pause Frame: NextFrameEvent (TMP builds the meshes)
    yield;
    // Bounds Main/Sub/Super: MeshRenderer.bounds.size.x (world units; 0 for an empty string; > widthMax -> 0)
    const width = (p: Part) => {
      const l = this.lines.find((x) => x.part === p)!;
      if (!l.line.quads.length) return 0;
      const w = (l.line.maxX - l.line.minX) * Math.abs(l.text.scale[0]);
      return w > c.boundsWidthMax ? 0 : w;
    };
    const wMain = width("main"), wSub = hasSub ? width("sub") : 0, wSup = hasSup ? width("super") : 0;
    // Set Margin: halves, longest; left: x = longest + Small Title X Pos; right (Set Margin R): x = X Pos R - longest
    const longest = Math.max(wMain * 0.5, wSub * 0.5, wSup * 0.5);
    this.folder.x = this.displayRight ? c.smallTitleXPosR - longest : longest + c.smallTitleXPos;
    // Sub or Super Active? 2: no subscript (NEITHER / SUP) -> Super only 2 (y -13.15)
    if (!hasSub) this.folder.y = c.smallTitleYNoSub;
    // Visited Appear: FadeGroupUp (alpha 0, renderers on; FadeGroup.Update raises it linearly) + Wait 6
    const fade = grp.fadeGroup;
    this.shown = true;
    this.alpha = 0;
    let fadeT = 0, wait = 0;
    for (;;) {
      yield;
      const dt = Time.deltaTime;
      if (fadeT < fade.fadeInTime) {
        fadeT = Math.min(fade.fadeInTime, fadeT + dt);
        this.alpha = fade.downAlpha + (fade.fullAlpha - fade.downAlpha) * (fadeT / fade.fadeInTime);
      }
      wait += dt;
      if (wait >= c.visitedAppearWait) break;
    }
    // Visited Disappear: Wait 1.5 + FadeGroupDown (timer = fadeOutTime, falls linearly; < 0 -> renderers off)
    let down = fade.fadeOutTime, fading = true;
    wait = 0;
    for (;;) {
      yield;
      const dt = Time.deltaTime;
      if (fading) {
        down -= dt;
        if (down < 0) {
          fading = false;
          if (fade.downAlpha > 0) this.alpha = fade.downAlpha;
          else this.shown = false;
        } else this.alpha = fade.downAlpha + (fade.fullAlpha - fade.downAlpha) * (down / fade.fadeOutTime);
      }
      wait += dt;
      if (wait >= c.visitedDisappearWait) break;
    }
    // Done: texts cleared, Area Title deactivated
    this.shown = false;
    this.active = false;
  }

  /** Draw on the HUD camera (screen centre origin, +y up), after the HUD. */
  draw(ctx: CanvasRenderingContext2D, vp: Viewport) {
    if (!this.active || !this.shown || this.alpha <= 0 || !data || !atlas) return;
    const ortho = 8.71066;
    const ppu = vp.h / (2 * ortho * vp.heightMult);
    const cx = vp.x + vp.w / 2, cy = vp.y + vp.h / 2;
    const key = `${ppu}|${cx}|${cy}|${this.folder.x}|${this.folder.y}`;
    if (this.raster?.key !== key) {
      const at = data.layout.areaTitle.pos;
      this.raster = {
        key,
        r: this.lines.map(({ line, text }) => {
          const wx = at[0] + this.folder.x + text.pos[0], wy = at[1] + this.folder.y + text.pos[1];
          return rasterLine(line, cx + wx * ppu, cy - wy * ppu, ppu * Math.abs(text.scale[1]));
        }),
      };
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = Math.min(1, this.alpha);
    ctx.globalCompositeOperation = "source-over";
    for (const r of this.raster.r) if (r) ctx.drawImage(r.canvas, r.x, r.y);
    ctx.restore();
  }

  /** Current state (debug / tests). */
  get state() {
    return { active: this.active, shown: this.shown, alpha: this.alpha, folder: { ...this.folder } };
  }
}

let current: AreaTitleCard | null = null;

export function setAreaTitle(card: AreaTitleCard | null) {
  current = card;
}

export function currentAreaTitle() {
  return current;
}

/** HUD hook: draw the active card if it belongs to `owner` (the running fight). */
export function drawAreaTitle(ctx: CanvasRenderingContext2D, owner: unknown, vp: Viewport) {
  const c = current;
  if (!c) return;
  if (!c.active) {
    current = null;
    return;
  }
  if (c.owner === owner) c.draw(ctx, vp);
}

