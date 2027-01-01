// Art of the charm effects (public/extracted/charms, exported by tools/setup_assets.py): only what the equipped
// charms need is loaded, before the fight is built.
import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
import { SpriteLibrary } from "../engine/tk2d";
import { ParticleLib } from "../render/particles";
import { FX_PARTICLES, type FxData, loadFxData } from "../render/prefabFx";

export interface CharmSprite { img: HTMLImageElement | null; w: number; h: number; ppu: number; pivot: [number, number] }
/** A Unity AnimationClip curve: keys [time, c3, c2, c1, c0], cubic in (t − time). */
export type Curve = number[][];
export interface ClipCurves { length: number; curves: Record<string, Record<string, Curve[]>> }

export type CharmLib = "blocker" | "beam" | "fluke" | "splat" | "shield" | "weaverling" | "hatchling" | "getter";

export interface CharmArt {
  libs: Partial<Record<CharmLib, SpriteLibrary>>;
  sprites: Record<string, CharmSprite>;
  carefree: ClipCurves | null;
  particles: ParticleLib | null;
  dreamImpact: SpriteLibrary | null;
  /** The effect prefabs every fight uses (render/prefabFx.ts). */
  fx: FxData | null;
}

export const NO_CHARM_ART: CharmArt = { libs: {}, sprites: {}, carefree: null, particles: null, dreamImpact: null, fx: null };

const LIBS: [CharmLib, number[]][] = [
  ["blocker", [5]], ["beam", [35]], ["fluke", [11]], ["splat", [11]], ["shield", [38]], ["weaverling", [39]], ["hatchling", [22]], ["getter", [1]],
];
const PARTICLES: [string, number[]][] = [
  ["Knight Spore Cloud", [17]], ["Knight Dung Cloud", [17]], ["Knight Dung Trail", [10]], ["Dung Explosion", [22]],
  ["Spell Fluke Dung Lv1", [11]], ["Spell Fluke Dung Lv2", [11]], ["Knight Hatchling", [22]], ["Weaverling", [39]], ["Orbit Shield", [38]],
];
/** Tree of the Knight's own systems (Charm Effects/Dung/Particle 1, Effects/SD Crystal Burst…). */
export const KNIGHT_TREE = "resources.assets:3916";

const BASE = "/extracted/charms";

export async function loadCharmArt(charms: readonly number[], opts: { dreamNail?: boolean; crystalHeart?: boolean } = {}): Promise<CharmArt> {
  const has = (ids: number[]) => ids.some((i) => charms.includes(i));
  const art: CharmArt = { libs: {}, sprites: {}, carefree: null, particles: null, dreamImpact: null, fx: null };
  const jobs: Promise<unknown>[] = [loadFxData().then((d) => (art.fx = d))];
  for (const [name, ids] of LIBS) if (has(ids)) jobs.push(SpriteLibrary.load(`${BASE}/${name}`).then((l) => (art.libs[name] = l)));
  if (opts.dreamNail) jobs.push(SpriteLibrary.load("/extracted/effects/dream_impact").then((l) => (art.dreamImpact = l)));
  if (has([5, 22, 40]) || opts.crystalHeart) {
    jobs.push((async () => {
      const meta = (await (await fetch(assetUrl(`${BASE}/sprites/sprites.json`))).json()) as Record<string, CharmSprite & { file: string }>;
      await Promise.all(Object.entries(meta).map(async ([n, m]) => {
        art.sprites[n] = { ...m, img: HEADLESS ? null : await loadImage(`${BASE}/sprites/${m.file}`) };
      }));
      art.carefree = await (await fetch(assetUrl(`${BASE}/carefree.json`))).json();
    })());
  }
  const keys = PARTICLES.filter(([, ids]) => has(ids)).map(([k]) => k);
  keys.push(KNIGHT_TREE, ...FX_PARTICLES);
  jobs.push((async () => {
    const lib = await ParticleLib.load();
    const blood = lib?.index.bloodPrefab;
    art.particles = await ParticleLib.require([...keys, ...(blood ? [blood] : [])]);
  })());
  await Promise.all(jobs);
  return art;
}

/** Value of a decoded AnimationClip curve at time t. */
export function evalCurve(c: Curve, t: number) {
  let k = c[0];
  for (const key of c) {
    if (key[0] > t) break;
    k = key;
  }
  const u = Math.max(0, t - k[0]);
  return ((k[1] * u + k[2]) * u + k[3]) * u + k[4];
}
