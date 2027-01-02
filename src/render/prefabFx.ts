// The game's effect prefabs, played from their exported object trees (public/extracted/effects/fx, tools/export_fx.py):
// sprites with their Animator clips, tk2d animations, SimpleSpriteFade & co., and the prefab's ParticleSystems.
// Nothing here affects the fight.
import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
import type { World } from "../engine/physics";
import { SpriteAnimator, SpriteLibrary } from "../engine/tk2d";
import { type Curve, evalCurve } from "../hero/charmAssets";
import { CharmParticles, type ParticleGroup, type Xform } from "../hero/charmParticles";
import type { ParticleLib } from "./particles";
import type { Drawable, View } from "./view";

interface FxSprite { file: string; w: number; h: number; ppu: number; pivot: [number, number] }
interface FxClip { len: number; loop: boolean; f: (string | null)[]; curves: Record<string, Record<string, Curve[]>> }
export interface FxNode {
  n: string; a: boolean; p: number[]; s: number[]; r: number; c?: FxNode[];
  spr?: { f: string | null; color: number[]; layer: number; order: number; blend?: GlobalCompositeOperation };
  anim?: FxClip;
  tk?: { lib?: string; clip?: string; auto?: boolean; sc: number[]; color: number[] };
  fade?: number; once?: boolean; rot?: [number, number]; ps?: boolean;
  /** WaveEffectControl [accelStart, scaleMultiplier] */
  wave?: [number, number];
}

export interface FxData {
  prefabs: Record<string, FxNode>;
  sprites: Record<string, FxSprite>;
  images: Map<string, HTMLImageElement>;
  libs: Map<string, SpriteLibrary>;
}

const BASE = "/extracted/effects/fx";
/** Sorting layer "Over" (the only other layer these prefabs use besides Default). */
const OVER = -349214895;
/** Effects that live under the Knight are not prefab roots: where their systems are in his exported particle tree. */
const KNIGHT_TREE = "resources.assets:3916";
const TREE_PATH: Record<string, string> = {
  "Damage Effect": "Effects/Damage Effect", "Focus Effects": "Focus Effects", Spells: "Spells",
};
/** Prefab roots whose ParticleSystems have to be loaded with them. */
export const FX_PARTICLES = [
  KNIGHT_TREE, "Jump Effects", "Soft Land Effect", "Hard Land Effect", "BackdashTriple Effect", "Run Effects", "Fireball Top", "Fireball2 Top",
  "Fireball", "Fireball2 Spiral", "double health hit",
];
const TREE_NAME: Record<string, string> = { "Dash Effect": "BackdashTriple Effect" };

let loading: Promise<FxData | null> | null = null;

export function loadFxData(): Promise<FxData | null> {
  return (loading ??= (async () => {
    try {
      const r = await fetch(assetUrl(`${BASE}/fx.json`));
      if (!r.ok) return null;
      const j = (await r.json()) as { prefabs: FxData["prefabs"]; sprites: FxData["sprites"]; libs: Record<string, string> };
      const images = new Map<string, HTMLImageElement>(), libs = new Map<string, SpriteLibrary>();
      await Promise.all([
        ...(HEADLESS ? [] : Object.entries(j.sprites).map(async ([k, s]) => images.set(k, await loadImage(`${BASE}/${s.file}`)))),
        ...Object.entries(j.libs).map(async ([id, dir]) => libs.set(id, await SpriteLibrary.load(`/extracted/${dir}`))),
      ]);
      return { prefabs: j.prefabs, sprites: j.sprites, images, libs };
    } catch {
      loading = null;
      return null;
    }
  })());
}

/** One object of a spawned prefab. */
export class FxPart {
  on: boolean;
  /** Renderer.enabled */
  shown = true;
  alpha = 1;
  /** Extra scale on top of the object's own (ScaleTo & co.: set `scale` to replace it). */
  scale: [number, number] | null = null;
  pos: number[];
  rot: number;
  anim: SpriteAnimator | null = null;
  t = 0;
  curves: Record<string, Curve[]> | null = null;
  clip: FxClip | null = null;
  /** The Animator whose clip drives this object. */
  clock: FxPart | null = null;
  /** WaveEffectControl: timer, accel and the time since its last FixedUpdate. */
  private wave: { t: number; accel: number; acc: number } | null = null;
  constructor(readonly node: FxNode, readonly parent: FxPart | null, libs: Map<string, SpriteLibrary>) {
    this.on = node.a;
    this.pos = node.p;
    if (node.wave) this.wave = { t: 0, accel: node.wave[0], acc: 0 };
    this.rot = node.rot ? node.rot[0] + Math.random() * (node.rot[1] - node.rot[0]) : node.r;
    const lib = node.tk?.lib ? libs.get(node.tk.lib) : undefined;
    if (lib && node.tk!.clip && lib.clips.has(node.tk!.clip)) {
      this.anim = new SpriteAnimator(lib);
      if (node.tk!.auto) this.anim.playFromFrame(node.tk!.clip, 0);
      else this.shown = false;
    }
  }
  /** Play a tk2d clip (default: the animator's own) from its first frame. */
  play(clip = this.node.tk?.clip) {
    this.on = this.shown = true;
    this.t = 0;
    if (clip && this.anim?.lib.clips.has(clip)) this.anim.playFromFrame(clip, 0);
  }
  update(dt: number) {
    this.t += dt;
    if (this.anim && this.shown && this.anim.playing) this.anim.update(dt);
    if (this.anim && this.node.once && this.shown && !this.anim.playing) this.on = false;
    if (this.node.fade && this.t >= this.node.fade) this.on = false;
    const w = this.wave;
    if (!w) return;
    w.t += dt * w.accel;
    for (w.acc += dt; w.acc >= 0.02; w.acc -= 0.02) w.accel = Math.max(0.5, w.accel * 0.95);
    const s = (1 + w.t * 4) * this.node.wave![1];
    this.scale = [s, s];
    this.alpha = Math.max(0, 1 - w.t);
    if (w.t > 1) this.on = false;
  }
  get active(): boolean {
    return this.on && (this.parent?.active ?? true);
  }
  /** Still showing something that will change by itself. */
  get busy() {
    if (!this.active) return false;
    if (this.node.fade || this.wave) return true;
    if (this.clip) return this.clip.loop || (this.clock?.t ?? this.t) < this.clip.len;
    return !!this.anim && this.shown && this.anim.playing;
  }
}

export class FxInstance {
  readonly parts: FxPart[] = [];
  age = 0;
  dead = false;
  /** Called every frame before it ages (FSM-driven scale and alpha). */
  onUpdate: ((dt: number, i: FxInstance) => void) | null = null;
  systems: ParticleGroup | null = null;
  constructor(readonly name: string, readonly at: () => Xform, readonly life: number) {}
  part(name: string): FxPart | undefined {
    return this.parts.find((p) => p.node.n === name);
  }
  destroy() {
    this.dead = true;
    if (this.systems) {
      this.systems.emit(false);
      this.systems.destroyed = true;
    }
  }
}

export interface FxOptions {
  /** Seconds until it is recycled (default: when its sprites have finished). */
  life?: number;
  /** Children that stay off (and whose systems don't play), or the only ones that are on. */
  off?: string[];
  only?: string[];
  /** Inactive children the spawner switches on. */
  on?: string[];
  /** Systems wait for systems.emit(true). */
  manual?: boolean;
  /** Only its sprites (the systems are spawned elsewhere). */
  noParticles?: boolean;
  /** Replace the root's own scale. */
  scale?: [number, number];
  rot?: number;
  /** Replace the root's local position (attach). */
  pos?: [number, number, number];
}

export class PrefabFx {
  private list: FxInstance[] = [];
  readonly particles: CharmParticles;
  /** Names spawned so far (tests). */
  readonly log: string[] = [];

  constructor(readonly data: FxData | null, private lib: ParticleLib | null, world: World, public overLayer = 13) {
    this.particles = new CharmParticles(lib, world);
  }

  has(name: string) {
    return !!this.data?.prefabs[name];
  }

  /** ObjectPool.Spawn / Instantiate at a world position (the root keeps its own scale and rotation). */
  spawn(name: string, at: { x: number; y: number; z: number }, o: FxOptions = {}): FxInstance {
    const nd = this.data?.prefabs[name];
    const s = o.scale ?? [nd?.s[0] ?? 1, nd?.s[1] ?? 1];
    const x: Xform = { x: at.x, y: at.y, z: at.z, rot: o.rot ?? nd?.r ?? 0, sx: s[0], sy: s[1] };
    return this.create(name, () => x, o);
  }

  /** An object under a moving parent (the Knight's own effects): keeps its local position, scale and rotation. */
  attach(name: string, parent: () => Xform, o: FxOptions = {}): FxInstance {
    const nd = this.data?.prefabs[name];
    const p = o.pos ?? nd?.p ?? [0, 0, 0], s = o.scale ?? [nd?.s[0] ?? 1, nd?.s[1] ?? 1];
    const rot = o.rot ?? nd?.r ?? 0;
    return this.create(name, () => {
      const t = parent();
      const sx = t.sx ?? 1, sy = t.sy ?? 1;
      // a mirrored parent mirrors the rotation too
      return { x: t.x + p[0] * sx, y: t.y + p[1] * sy, z: t.z + p[2], rot: sx * sy < 0 ? -rot : rot, sx: sx * s[0], sy: sy * s[1] };
    }, o);
  }

  /** A prefab on a transform the caller moves (root scale and rotation are the caller's). */
  create(name: string, at: () => Xform, o: FxOptions = {}): FxInstance {
    this.log.push(name);
    if (this.log.length > 500) this.log.splice(0, 250);
    const inst = new FxInstance(name, at, o.life ?? 0);
    const nd = this.data?.prefabs[name];
    if (!nd || !this.data) {
      inst.dead = true;
      return inst;
    }
    const libs = this.data.libs;
    // the state of a child of the root
    const childOn = (n: FxNode) => !o.off?.includes(n.n) && (o.only ? o.only.includes(n.n) : n.a || !!o.on?.includes(n.n));
    const walk = (n: FxNode, parent: FxPart | null, path: string, owner: FxPart | null) => {
      const p = new FxPart(n, parent, libs);
      if (!parent) p.on = true;
      else if (parent.parent === null) p.on = childOn(n);
      inst.parts.push(p);
      if (n.anim) {
        p.clip = n.anim;
        owner = p;
        path = "";
      }
      if (owner?.clip) {
        p.clock = owner;
        p.curves = owner.clip.curves[path] ?? null;
      }
      for (const c of n.c ?? []) walk(c, p, path ? `${path}/${c.n}` : c.n, owner);
    };
    walk(nd, null, "", null);
    const key = TREE_PATH[name] !== undefined ? KNIGHT_TREE : TREE_NAME[name] ?? name;
    const onPaths = new Set<string>([""]);
    const mark = (n: FxNode, path: string) => {
      for (const c of n.c ?? []) {
        if (n === nd ? !childOn(c) : !c.a) continue;
        const q = path ? `${path}/${c.n}` : c.n;
        onPaths.add(q);
        mark(c, q);
      }
    };
    mark(nd, "");
    if (!o.noParticles && this.lib?.node(key, TREE_PATH[name] ?? "") && this.hasSystems(nd)) {
      inst.systems = this.particles.spawn(key, at, { path: TREE_PATH[name] ?? "", only: (_, q) => onPaths.has(q), manual: !!o.manual });
    }
    this.list.push(inst);
    return inst;
  }

  private hasSystems(n: FxNode): boolean {
    return !!n.ps || (n.c ?? []).some((c) => this.hasSystems(c));
  }

  /** After the FSMs, scaled time. */
  update(dt: number) {
    for (const i of this.list) {
      if (i.dead) continue;
      i.age += dt;
      i.onUpdate?.(dt, i);
      let busy = false;
      for (const p of i.parts) {
        if (!p.active) continue;
        p.update(dt);
        if (p.busy) busy = true;
      }
      if (i.life ? i.age >= i.life : !busy) {
        i.dead = true;
        if (i.systems) i.systems.destroyed = true; // its particles live on
      }
    }
    if (this.list.some((i) => i.dead)) this.list = this.list.filter((i) => !i.dead);
    this.particles.update(dt);
  }

  clear() {
    for (const i of this.list) i.destroy();
    this.list = [];
  }

  get count() {
    return this.list.length;
  }

  drawables(): Drawable[] {
    const out: Drawable[] = [];
    for (const i of this.list) {
      let at: Xform | null = null;
      for (const p of i.parts) {
        const spr = p.node.spr;
        if (!p.active || !p.shown || (!spr && !p.anim)) continue;
        at ??= i.at();
        const root = at;
        // depth: the chain of local z (scaled by the parents' z scale)
        let z = 0;
        for (let q: FxPart | null = p; q?.parent; q = q.parent) z = z * q.node.s[2] + this.local(q).z;
        z = p.node.wave ? 0.1 : root.z + z; // WaveEffectControl puts itself at z 0.1
        out.push({
          sortLayer: spr?.layer === OVER ? this.overLayer : 0, order: spr?.order ?? 0, z,
          draw: (v) => this.draw(v, p, root, z),
        });
      }
    }
    for (const d of this.particles.drawables()) out.push(d);
    return out;
  }

  private local(p: FxPart) {
    const c = p.curves, t = p.clock?.t ?? 0;
    const at = (k: Curve[] | undefined, i: number, def: number) => (k ? evalCurve(k[i], t) : def);
    const s = p.scale ?? [p.node.s[0], p.node.s[1]];
    return {
      x: at(c?.pos, 0, p.pos[0]), y: at(c?.pos, 1, p.pos[1]), z: at(c?.pos, 2, p.pos[2]),
      sx: at(c?.scale, 0, s[0]), sy: at(c?.scale, 1, s[1]), rot: at(c?.euler, 2, p.rot),
    };
  }

  private draw(v: View, p: FxPart, root: Xform, z: number) {
    const d = this.data!, ctx = v.ctx;
    const t = p.clock?.t ?? p.t, c = p.curves;
    v.setDepth(z);
    ctx.save();
    ctx.translate(root.x, root.y);
    const chain: FxPart[] = [];
    for (let q: FxPart | null = p; q?.parent; q = q.parent) chain.unshift(q);
    // the root's transform is the caller's (an Animator on the root replaces its scale)
    const top = p;
    let r: FxPart = top;
    while (r.parent) r = r.parent;
    const rs = r.curves?.scale, flip = Math.sign(root.sx ?? 1) || 1;
    if (root.rot || r.node.rot) ctx.rotate(((r.node.rot ? r.rot : root.rot ?? 0) * Math.PI) / 180);
    if (rs) ctx.scale(flip * evalCurve(rs[0], r.clock?.t ?? 0), evalCurve(rs[1], r.clock?.t ?? 0));
    else if (r.scale) ctx.scale(flip * r.scale[0], r.scale[1]);
    else ctx.scale(root.sx ?? 1, root.sy ?? 1);
    for (const q of chain) {
      const l = this.local(q);
      ctx.translate(l.x, l.y);
      if (l.rot) ctx.rotate((l.rot * Math.PI) / 180);
      ctx.scale(l.sx, l.sy);
    }
    let alpha = p.alpha;
    if (p.node.fade) alpha *= Math.max(0, 1 - p.t / p.node.fade);
    if (p.anim) {
      const tk = p.node.tk!;
      const col = tk.color;
      const white = col[0] > 0.999 && col[1] > 0.999 && col[2] > 0.999;
      p.anim.lib.draw(ctx, p.anim.spriteFrame, 0, 0, tk.sc[0], tk.sc[1], white ? alpha * col[3] : alpha, white ? undefined : { color: col as [number, number, number, number] });
    } else if (p.node.spr) {
      const spr = p.node.spr;
      let key = spr.f;
      if (c?.sprite) key = p.clip!.f[Math.round(evalCurve(c.sprite[0], t))] ?? null;
      const col = [0, 1, 2, 3].map((i) => (c?.[`m_Color.${"rgba"[i]}`] ? evalCurve(c[`m_Color.${"rgba"[i]}`][0], t) : spr.color[i]));
      const img = key ? d.images.get(key) : undefined, m = key ? d.sprites[key] : undefined;
      alpha *= Math.max(0, Math.min(1, col[3]));
      if (img && m && alpha > 0) {
        ctx.globalAlpha = alpha;
        if (spr.blend) ctx.globalCompositeOperation = spr.blend;
        const w = m.w / m.ppu, h = m.h / m.ppu;
        ctx.scale(1, -1);
        ctx.drawImage(tinted(key!, img, col), -w * m.pivot[0], -h * (1 - m.pivot[1]), w, h);
      }
    }
    ctx.restore();
  }
}

const tints = new Map<string, HTMLCanvasElement>();
/** SpriteRenderer.color multiplies the texture (the few colours these prefabs use are baked once). */
export function tinted(key: string, img: HTMLImageElement, c: number[]): CanvasImageSource {
  if (c[0] > 0.999 && c[1] > 0.999 && c[2] > 0.999) return img;
  const id = `${key}|${c.slice(0, 3).map((v) => v.toFixed(3)).join()}`;
  let cv = tints.get(id);
  if (!cv) {
    if (tints.size > 200) tints.clear(); // (a colour that fades makes one per step)
    cv = document.createElement("canvas");
    cv.width = img.naturalWidth;
    cv.height = img.naturalHeight;
    const x = cv.getContext("2d")!;
    x.drawImage(img, 0, 0);
    x.globalCompositeOperation = "multiply";
    x.fillStyle = `rgb(${c.slice(0, 3).map((v) => Math.round(v * 255)).join()})`;
    x.fillRect(0, 0, cv.width, cv.height);
    x.globalCompositeOperation = "destination-in";
    x.drawImage(img, 0, 0);
    tints.set(id, cv);
  }
  return cv;
}
