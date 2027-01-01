// Scene-camera image effects, ported from the game's camera stack (WebGL2, Canvas2D fallbacks):
//  * LightBlurredBackground + LightBlur ("Hollow Knight/Light Blur"): everything behind the closest BlurPlane
//    is rendered by a background camera into a RenderTexture 360 px high (width = round(360·aspect)),
//    blurred with 2 pass groups of (horizontal, vertical) 9-tap linear-sampled Gaussians (offsets 0, ±1.3846,
//    ±3.2308 texels; weights 0.2270, 0.3162, 0.0703) and shown on the plane × (1 + _Vibrancy).
//  * BloomOptimized (threshold 0.35, intensity 0.43, blurSize 2, blurIterations 2, Resolution.Low → ¼ size,
//    widthMod 0.5): 4-tap downsample max(avg − threshold, 0)·intensity, then per iteration i a vertical and a
//    horizontal 7-tap blur (weights 0.0205 0.0855 0.232 0.324 …, spacing blurSize·0.5 + i texels), added to
//    the source.
//  * ColorCorrectionCurves (simple shader): per-channel 256-entry LUTs baked from the scene's AnimationCurves
//    exactly like ColorCorrectionCurves.UpdateParameters (float loop, Clamp01, ARGB32, point sampled),
//    then lerp(Luminance, rgb, saturation) with gamma-space Luminance weights (0.22, 0.707, 0.071).
// Bloom runs before the colour correction (camera component order); everything renders through 8-bit targets.
import type { CurveKeys } from "./sceneLook";

// ------------------------------------------------------------------ colour curves → LUT

/** UnityEngine.AnimationCurve.Evaluate for non-weighted Hermite keys [time, value, inTangent, outTangent]. */
export function evalCurve(keys: CurveKeys, t: number): number {
  if (!keys.length) return t;
  if (t <= keys[0][0]) return keys[0][1];
  const last = keys[keys.length - 1];
  if (t >= last[0]) return last[1];
  for (let i = 0; i + 1 < keys.length; i++) {
    const [t0, v0, , o0] = keys[i], [t1, v1, i1] = keys[i + 1];
    if (t < t0 || t > t1) continue;
    const dt = t1 - t0;
    if (!Number.isFinite(o0) || !Number.isFinite(i1)) return v0; // stepped tangents
    const s = (t - t0) / dt, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * dt * o0 + (-2 * s3 + 3 * s2) * v1 + (s3 - s2) * dt * i1;
  }
  return last[1];
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** ColorCorrectionCurves.UpdateParameters: rows 0..2 = r, g, b; 8-bit like the ARGB32 texture. */
export function bakeLuts(r: CurveKeys, g: CurveKeys, b: CurveKeys): Uint8Array {
  const out = new Uint8Array(256 * 3);
  const curves = [r, g, b];
  // texels the float loop never reaches keep a sensible value (Unity: Texture2D default contents)
  for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) out[c * 256 + i] = Math.round(clamp01(evalCurve(curves[c], i / 255)) * 255);
  const step = Math.fround(1 / 255);
  for (let t = 0; t <= 1; t = Math.fround(t + step)) {
    const i = Math.floor(Math.fround(t * 255));
    for (let c = 0; c < 3; c++) out[c * 256 + i] = Math.round(clamp01(evalCurve(curves[c], t)) * 255);
  }
  return out;
}

// ------------------------------------------------------------------ WebGL2 helpers

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS_HEAD = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
`;

const FS_DOWNSAMPLE = FS_HEAD + `
uniform sampler2D src; uniform vec2 texel; uniform vec2 par;
void main() {
  vec4 c = texture(src, uv + texel) + texture(src, uv + texel * vec2(-0.5, -0.5))
         + texture(src, uv + texel * vec2(0.5, -0.5)) + texture(src, uv + texel * vec2(-0.5, 0.5));
  o = max(c / 4.0 - par.x, 0.0) * par.y;
}`;

const FS_BLOOM_BLUR = FS_HEAD + `
uniform sampler2D src; uniform vec2 stepv;
const float W[7] = float[7](0.0205, 0.0855, 0.232, 0.324, 0.232, 0.0855, 0.0205);
void main() {
  vec2 c = uv - stepv * 3.0; vec4 s = vec4(0.0);
  for (int l = 0; l < 7; l++) { s += texture(src, c) * W[l]; c += stepv; }
  o = s;
}`;

const FS_FINAL = FS_HEAD + `
uniform sampler2D src; uniform sampler2D bloom; uniform sampler2D lut;
uniform float sat; uniform int useBloom; uniform int useGrade;
void main() {
  vec3 c = texture(src, uv).rgb;
  if (useBloom == 1) c += texture(bloom, uv).rgb;
  c = floor(clamp(c, 0.0, 1.0) * 255.0 + 0.5) / 255.0;
  if (useGrade == 1) {
    ivec3 i = min(ivec3(c * 256.0), ivec3(255));
    c = vec3(texelFetch(lut, ivec2(i.r, 0), 0).r, texelFetch(lut, ivec2(i.g, 1), 0).r, texelFetch(lut, ivec2(i.b, 2), 0).r);
    float lum = dot(c, vec3(0.22, 0.707, 0.071));
    c = mix(vec3(lum), c, sat);
  }
  o = vec4(c, 1.0);
}`;

// (the shader's own offsets are not symmetric: +1.3846, +3.2308, −0.6154, −2.7692)
const FS_LIGHT_BLUR = FS_HEAD + `
uniform sampler2D src; uniform vec2 dir; uniform float mult;
void main() {
  vec4 s = texture(src, uv) * 0.2270270270
         + (texture(src, uv + dir * 1.3846153846) + texture(src, uv - dir * 0.6153846154)) * 0.3162162162
         + (texture(src, uv + dir * 3.2307692308) + texture(src, uv - dir * 2.7692307692)) * 0.0702702703;
  if (mult > 0.0) s.rgb = floor(clamp(s.rgb, 0.0, 1.0) * 255.0 + 0.5) / 255.0 * mult;
  o = vec4(s.rgb, 1.0);
}`;

interface Target { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number }

class GL {
  readonly gl: WebGL2RenderingContext;
  private progs = new Map<string, { p: WebGLProgram; u: Map<string, WebGLUniformLocation | null> }>();
  private vao: WebGLVertexArrayObject;

  static create(canvas: HTMLCanvasElement): GL | null {
    try {
      const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
      return gl ? new GL(gl) : null;
    } catch {
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
  }

  program(name: string, fs: string) {
    const gl = this.gl;
    let pr = this.progs.get(name);
    if (pr) return pr;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "p");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    pr = { p, u: new Map() };
    this.progs.set(name, pr);
    return pr;
  }

  use(name: string, fs: string, uniforms: Record<string, number | number[]>, textures: WebGLTexture[]) {
    const gl = this.gl;
    const pr = this.program(name, fs);
    gl.useProgram(pr.p);
    const loc = (n: string) => {
      if (!pr.u.has(n)) pr.u.set(n, gl.getUniformLocation(pr.p, n));
      return pr.u.get(n)!;
    };
    const samplers = ["src", "bloom", "lut"];
    textures.forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.uniform1i(loc(samplers[i]), i);
    });
    for (const [k, v] of Object.entries(uniforms)) {
      const l = loc(k);
      if (!l) continue;
      if (Array.isArray(v)) gl.uniform2f(l, v[0], v[1]);
      else if (k.startsWith("use")) gl.uniform1i(l, v);
      else gl.uniform1f(l, v);
    }
  }

  texture(filter: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  target(w: number, h: number, old?: Target): Target {
    const gl = this.gl;
    if (old && old.w === w && old.h === h) return old;
    if (old) {
      gl.deleteTexture(old.tex);
      gl.deleteFramebuffer(old.fb);
    }
    const tex = this.texture(gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }

  /** Upload a canvas (flipped so uv (0,0) is its bottom-left). */
  upload(tex: WebGLTexture, src: TexImageSource) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  draw(to: Target | null, w: number, h: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.fb : null);
    gl.viewport(0, 0, w, h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

// ------------------------------------------------------------------ camera post stack (bloom + curves)

export interface Grading { luts: Uint8Array; saturation: number }

/** webglcontextlost / webglcontextrestored: allow restoration and rebuild GPU state when it happens. */
function watchContext(canvas: HTMLCanvasElement, lost: () => void, restored: () => void) {
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost();
  });
  canvas.addEventListener("webglcontextrestored", restored);
}

function releaseContext(gl: GL | null) {
  try {
    gl?.gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    /* already gone */
  }
}

export class CameraPost {
  readonly canvas: HTMLCanvasElement;
  private gl: GL | null;
  private src: WebGLTexture | null = null;
  private lut: WebGLTexture | null = null;
  private a?: Target;
  private b?: Target;
  private grading: Grading | null = null;
  bloom = true;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.gl = this.init();
    // GPU reset / driver update: drop to the Canvas2D path until the browser restores the context
    watchContext(this.canvas, () => (this.gl = null), () => {
      this.src = this.lut = null;
      this.a = this.b = undefined;
      this.gl = this.init();
      this.setGrading(this.grading);
    });
  }

  private init(): GL | null {
    const gl = GL.create(this.canvas);
    if (!gl) return null;
    try {
      gl.program("down", FS_DOWNSAMPLE);
      gl.program("bblur", FS_BLOOM_BLUR);
      gl.program("final", FS_FINAL);
      return gl;
    } catch (e) {
      console.warn("post-processing disabled:", e);
      return null;
    }
  }

  get available() {
    return !!this.gl;
  }

  /** Release the WebGL context now rather than whenever it is garbage-collected. */
  dispose() {
    releaseContext(this.gl);
    this.gl = null;
  }

  setGrading(g: Grading | null) {
    this.grading = g;
    const gl = this.gl;
    if (!gl || !g) return;
    const G = gl.gl;
    this.lut ??= gl.texture(G.NEAREST);
    G.bindTexture(G.TEXTURE_2D, this.lut);
    G.pixelStorei(G.UNPACK_ALIGNMENT, 1);
    G.texImage2D(G.TEXTURE_2D, 0, G.R8, 256, 3, 0, G.RED, G.UNSIGNED_BYTE, g.luts);
    G.pixelStorei(G.UNPACK_ALIGNMENT, 4);
  }

  /** Run bloom + colour correction on `src` (w×h); returns the canvas holding the result, or null. */
  process(src: HTMLCanvasElement): HTMLCanvasElement | null {
    const gl = this.gl;
    if (!gl || gl.gl.isContextLost()) return null;
    const G = gl.gl;
    const w = src.width, h = src.height;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.src ??= gl.texture(G.LINEAR);
    gl.upload(this.src, src);
    const bw = Math.max(1, Math.floor(w / 4)), bh = Math.max(1, Math.floor(h / 4));
    if (this.bloom) {
      this.a = gl.target(bw, bh, this.a);
      this.b = gl.target(bw, bh, this.b);
      gl.use("down", FS_DOWNSAMPLE, { texel: [1 / w, 1 / h], par: [0.35, 0.43] }, [this.src]);
      gl.draw(this.a, bw, bh);
      for (let i = 0; i < 2; i++) {
        const s = 2 * 0.5 + i;
        gl.use("bblur", FS_BLOOM_BLUR, { stepv: [0, s / bh] }, [this.a.tex]);
        gl.draw(this.b, bw, bh);
        gl.use("bblur", FS_BLOOM_BLUR, { stepv: [s / bw, 0] }, [this.b.tex]);
        gl.draw(this.a, bw, bh);
      }
    }
    const g = this.grading;
    const texs = [this.src, this.bloom && this.a ? this.a.tex : this.src];
    if (g && this.lut) texs.push(this.lut);
    gl.use("final", FS_FINAL, { sat: g?.saturation ?? 1, useBloom: this.bloom ? 1 : 0, useGrade: g && this.lut ? 1 : 0 }, texs);
    gl.draw(null, w, h);
    return this.canvas;
  }
}

/** Canvas2D fallback for the colour correction (no WebGL2): per-pixel LUT + saturation. */
export function gradeImageData(ctx: CanvasRenderingContext2D, g: Grading, x: number, y: number, w: number, h: number) {
  const img = ctx.getImageData(x, y, w, h);
  const p = img.data, L = g.luts, s = g.saturation;
  for (let i = 0; i < p.length; i += 4) {
    const r = L[Math.min(255, Math.floor(p[i] * 256 / 255))] / 255;
    const gg = L[256 + Math.min(255, Math.floor(p[i + 1] * 256 / 255))] / 255;
    const b = L[512 + Math.min(255, Math.floor(p[i + 2] * 256 / 255))] / 255;
    const lum = 0.22 * r + 0.707 * gg + 0.071 * b;
    p[i] = (lum + (r - lum) * s) * 255 + 0.5;
    p[i + 1] = (lum + (gg - lum) * s) * 255 + 0.5;
    p[i + 2] = (lum + (b - lum) * s) * 255 + 0.5;
  }
  ctx.putImageData(img, x, y);
}

// ------------------------------------------------------------------ blurred background (BlurPlane)

export class LightBlur {
  readonly canvas: HTMLCanvasElement;
  private gl: GL | null;
  private src: WebGLTexture | null = null;
  private a?: Target;
  private b?: Target;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.gl = this.init();
    watchContext(this.canvas, () => (this.gl = null), () => {
      this.src = null;
      this.a = this.b = undefined;
      this.gl = this.init();
    });
  }

  private init(): GL | null {
    const gl = GL.create(this.canvas);
    if (!gl) return null;
    try {
      gl.program("blur", FS_LIGHT_BLUR);
      return gl;
    } catch (e) {
      console.warn("light blur disabled:", e);
      return null;
    }
  }

  dispose() {
    releaseContext(this.gl);
    this.gl = null;
  }

  /** Blur the background render (H,V,H,V) and apply the plane's × (1 + vibrance). */
  process(src: HTMLCanvasElement, vibrance: number): HTMLCanvasElement | null {
    const gl = this.gl;
    if (!gl || gl.gl.isContextLost()) return null;
    const w = src.width, h = src.height;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.src ??= gl.texture(gl.gl.LINEAR);
    gl.upload(this.src, src);
    this.a = gl.target(w, h, this.a);
    this.b = gl.target(w, h, this.b);
    const passes: [WebGLTexture, Target | null, number[]][] = [
      [this.src, this.a, [1 / w, 0]], [this.a.tex, this.b, [0, 1 / h]],
      [this.b.tex, this.a, [1 / w, 0]], [this.a.tex, null, [0, 1 / h]],
    ];
    for (const [from, to, dir] of passes) {
      gl.use("blur", FS_LIGHT_BLUR, { dir, mult: to ? 0 : 1 + vibrance }, [from]);
      gl.draw(to, w, h);
    }
    return this.canvas;
  }
}

/** Gaussian σ (in background texels) equivalent to the 4 Light Blur passes: 2 × variance of one 9-tap pass. */
export const LIGHT_BLUR_SIGMA = Math.sqrt(2 * 2 * (0.1945946 * 1 + 0.1216216 * 4 + 0.054054 * 9 + 0.0162162 * 16));
