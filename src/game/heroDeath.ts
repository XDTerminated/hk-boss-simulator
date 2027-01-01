// Knight/Hero Death: the object HeroController.Die activates (renderer.enabled = false on the Knight,
// heroDeathPrefab.SetActive(true)), its "Hero Death Anim" FSM (normal, non-dream path) and everything it spawns:
// Corpse Nail Hero, Corpse Head (+ skull chips), the Shade child, Death Crack / Hit Crack, and the particle children.
//
// Sources (resources.assets): Hero Death #7512 (child of Knight, local (0.21, 0, 0)), FSM dump
// "Hero Death Anim" FSM (resources.assets), prefabs Corpse Head #6436 ("Corpse Head Control"),
// Corpse Nail Hero #6648 ("FSM", ObjectBounce, SpinSelf), skull_chip1/2 #4188/#4740, Shade library #22801.
// Art: tools/export_hero_death.py (effects/death) and export_tk2d.py 22801 (knight_shade).
import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
import { type Coroutine, type CoroutineRunner, waitSeconds } from "../engine/coroutine";
import { Body, FIXED_DT, type Vec2, type World } from "../engine/physics";
import { SpriteAnimator, SpriteLibrary } from "../engine/tk2d";
import type { PlayerData } from "../hero/playerData";
import type { FxLayer } from "../render/fx";
import { fixedFrame, ParticleLib, ParticleWorld, type PNode, type PSFrame, type PSInstance } from "../render/particles";
import type { Drawable, View } from "../render/view";

export interface HeroDeathEnv {
  /** Knight library (Hero Death and Corpse Head use the Knight collection/library #20598/#20600). */
  lib: SpriteLibrary;
  world: World;
  playerData: PlayerData;
  co: CoroutineRunner;
  fx: FxLayer;
  sfx(name: string, volume?: number): void;
  shake: { event(name: string): void; setVar(name: string, on: boolean): void };
  /** GameManager.FreezeMoment(int) */
  freezeMomentType(type: number): void;
  /** Geo Counter: TO ZERO. */
  geoToZero(): void;
  /** [Drain Soul] tells the HUD. */
  soulLost(): void;
  /** "End": DEATH → Knight/HeroLight + Vignette FSMs. */
  lightDeath(): void;
  /** Sorting layer "Over" (Death Crack, Hit Crack, Particle Wave renderers). */
  overLayer: number;
}

// ---------------------------------------------------------------- assets

interface SpriteMeta { file: string; w: number; h: number; ppu?: number; pivot?: [number, number] }
interface Img { img: HTMLImageElement; m: SpriteMeta }

interface DeathAssets {
  shade: SpriteLibrary | null;
  sprites: Record<string, Img>;
}

let assets: DeathAssets = { shade: null, sprites: {} };
/** Knight/Hero Death (resources.assets #7512): its ParticleSystems (Particle Wave, Shade Particles, Ash L/R). */
const HERO_DEATH_TREE = "resources.assets:7512";
let particleLib: ParticleLib | null = null;
let loading: Promise<void> | null = null;

/** Load the Shade library and the death sprites once (no-op headless; logic never needs them). */
export function preloadHeroDeath(): Promise<void> {
  if (HEADLESS) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    const next: DeathAssets = { shade: null, sprites: {} };
    try {
      next.shade = await SpriteLibrary.load("/extracted/knight_shade");
    } catch {
      next.shade = null;
    }
    try {
      const meta: Record<string, SpriteMeta> = await (await fetch(assetUrl("/extracted/effects/death/sprites.json"))).json();
      await Promise.all(Object.entries(meta).map(async ([k, m]) => {
        try {
          next.sprites[k] = { img: await loadImage(`/extracted/effects/death/${m.file}`), m };
        } catch { /* missing art: skip */ }
      }));
    } catch { /* not exported */ }
    assets = next;
    particleLib = await ParticleLib.require([HERO_DEATH_TREE]);
  })();
  return loading;
}

/** Which death art is loaded (tools/tests). */
export function heroDeathArt() {
  return { shade: !!assets.shade, sprites: Object.keys(assets.sprites) };
}

/** Unity Sprite centred on its pivot; +y-up world context. */
function drawSprite(ctx: CanvasRenderingContext2D, s: Img | undefined, x: number, y: number, sx: number, sy: number, rot = 0, alpha = 1) {
  if (!s || alpha <= 0) return;
  const ppu = s.m.ppu ?? 64;
  const [px, py] = s.m.pivot ?? [0.5, 0.5];
  const w = s.m.w / ppu, h = s.m.h / ppu;
  ctx.save();
  ctx.translate(x, y);
  if (rot) ctx.rotate(rot);
  ctx.scale(sx, -sy);
  ctx.globalAlpha = alpha;
  ctx.drawImage(s.img, -px * w, -(1 - py) * h, w, h);
  ctx.restore();
}

const DEG = Math.PI / 180;
const rand = (a: number, b: number) => a + Math.random() * (b - a);

// ---------------------------------------------------------------- Death Crack

/**
 * Hero Death/Death Crack: Animator clip "death_crack_new" (controller #1395, clip #1133), decoded from the
 * streamed clip: localScale (Hermite segments), SpriteRenderer colour alpha 1 → 0 over 1/3 s, sprite swaps
 * #2708/#3567/#2658/#2557 at 0, 1/12, 1/6, 1/4 s. Not looping.
 */
const CRACK_SCALE: [number, number, number, number, number][] = [
  [0, -2336.488281, 364.970337, 0, 2.618074],
  [0.083333, 1749.82373, -170.262985, 12.151552, 3.800456],
  [0.166667, -15978.80957, 1875.976929, 20.229046, 4.643333],
  [0.25, 0, 0, 0, 10.109707],
];
function hermite(segs: [number, number, number, number, number][], t: number) {
  let s = segs[0];
  for (const x of segs) if (x[0] <= t + 1e-7) s = x;
  const d = t - s[0];
  return ((s[1] * d + s[2]) * d + s[3]) * d + s[4];
}
function crackAlpha(t: number) {
  if (t >= 1 / 3) return 0;
  return (54 * t - 27) * t * t + 1;
}

// ---------------------------------------------------------------- corpses (Rigidbody2D stand-ins)

/** PhysicsMaterial2D "Geo Small" (#1073) friction on every corpse collider. */
const FRICTION = 0.2;

/** The prefabs' PolygonCollider2D paths (resources.assets; the head's is concave and is split into convex parts). */
const SHAPES: Record<CorpseKind, [number, number][]> = {
  head: [[0.44531, 0.39844], [0, -0.03125], [-0.42188, 0.52344], [-0.51562, 0.17969], [-0.25, -0.49219], [0.28906, -0.57031], [0.50781, 0.17969]],
  nail: [[0.21875, 0.17188], [-0.40625, -0.20312], [0.32031, 0.00781], [0.44531, 0.17188]],
  chip1: [[0.02189, 0.12263], [-0.07949, 0.06521], [-0.03521, -0.11074], [0.09127, -0.06521]],
  chip2: [[-0.05283, 0.14807], [-0.08631, -0.10008], [0.0635, 0.0501]],
};

type CorpseKind = "head" | "nail" | "chip1" | "chip2";

/** A free Rigidbody2D (mass 1) with the prefab's polygon: tumbles, slides and settles in the Box2D-style solver. */
class Corpse {
  readonly body: Body;
  /** Rigidbody2D.AddTorque (ForceMode2D.Force) applied on the next step. */
  pendingTorque = 0;
  stuck = false;
  bouncing = true;
  steps = 0;
  spun = false;
  collided = false;
  anim: SpriteAnimator | null = null;

  constructor(
    readonly kind: CorpseKind,
    x: number, y: number,
    gravityScale: number,
    angularDamping: number,
    readonly bounceFactor: number,
  ) {
    this.body = new Body({ x: 0, y: 0 }, { x: 0.1, y: 0.1 });
    this.body.x = this.body.prevX = x;
    this.body.y = this.body.prevY = y;
    this.body.gravityScale = gravityScale;
    this.body.setRigidShapes([{ kind: "poly", v: SHAPES[kind].map(([px, py]) => ({ x: px, y: py })), friction: FRICTION }]);
    this.body.rigid!.angularDamping = angularDamping;
  }

  /** transform z rotation, degrees (CCW). */
  get rot() {
    return this.body.rigid!.angle / DEG;
  }
  set rot(v: number) {
    this.body.rigid!.angle = v * DEG;
  }
  /** angular velocity, degrees/s. */
  get av() {
    return this.body.rigid!.w / DEG;
  }
  set av(v: number) {
    this.body.rigid!.w = v * DEG;
  }
  get inertia() {
    return this.body.rigid!.I;
  }
}

// ---------------------------------------------------------------- Hero Death

export class HeroDeath {
  /** Hero Death transform (world) and lossyScale.x (the Knight's localScale.x). */
  readonly x: number;
  readonly y: number;
  readonly sx: number;
  readonly anim: SpriteAnimator;
  /** MeshRenderer.enabled ("Start" sets it, "End" clears it). */
  visible = true;
  private deathDone = false;
  private shade: SpriteAnimator | null = null;
  /** Shade child active; scaled seconds since activation (the animator is created once the library has loaded). */
  private shadeActive = false;
  private shadeTime = 0;
  private crackT = 0;
  private corpses: Corpse[] = [];
  private rumbling = false;
  /** The Hero Death object's ParticleSystems (playOnAwake ones start with it; Ash L/R are played by the FSM). */
  private readonly pw: ParticleWorld | null;
  private readonly systems = new Map<string, PSInstance>();

  /** Knight transform at death + Knight localScale.x. */
  constructor(private env: HeroDeathEnv, knightX: number, knightY: number, knightScaleX: number) {
    this.sx = knightScaleX;
    this.x = knightX + 0.21 * knightScaleX;
    this.y = knightY;
    // tk2dSpriteAnimator: library #20600, defaultClipId 16 ("Death"), playAutomatically
    this.anim = new SpriteAnimator(env.lib, "Death");
    this.anim.onComplete = (c) => {
      if (c.name === "Death") this.deathDone = true;
    };
    // child Hit Crack (local (-0.21, -0.5), RandomRotationRange ±15, Animator "hit_crack_simple") plays on enable
    env.fx.hitCrack(this.x - 0.21 * this.sx, this.y);
    // particle children (Hero Death: lossy scale = the Knight's x scale; z ≈ the Knight's 0.004)
    this.pw = particleLib ? new ParticleWorld(particleLib, env.world) : null;
    const root = particleLib?.tree(HERO_DEATH_TREE);
    const add = (n: PNode, px: number, py: number, pz: number, active: boolean) => {
      const x = px + (n.p?.[0] ?? 0) * this.sx, y = py + (n.p?.[1] ?? 0), z = pz + (n.p?.[2] ?? 0);
      const act = active && n.a !== false;
      if (n.id && this.pw) {
        const q = n.q ?? [0, 0, 0, 1];
        const pureZ = Math.abs(q[0]) < 1e-6 && Math.abs(q[1]) < 1e-6;
        const f: PSFrame = fixedFrame(x, y, z, {
          psx: this.sx, rot: pureZ ? (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI : 0,
          lsx: n.s?.[0] ?? 1, lsy: n.s?.[1] ?? 1, lsz: n.s?.[2] ?? 1, active: act,
        });
        const inst = this.pw.create(n.id, f, pureZ ? null : q);
        if (inst) this.systems.set(n.n, inst);
      }
      for (const c of n.c ?? []) add(c, x, y, z, act);
    };
    if (root) for (const c of root.c ?? []) add(c, this.x, this.y, 0.004, true);
    env.co.start(this.fsm(), this);
  }

  /** "Hero Death Anim" FSM, non-dream path (Map Zone != DREAM_WORLD / WHITE_PALACE / GODS_GLORY). */
  private *fsm(): Coroutine {
    const env = this.env;
    // Map Zone → Break Glass HP/Geo/Attack → Break Msg → Remove Geo → Limit Soul → Set Shade → … → Time Passes:
    // fragile charm breaking, shade placement and the soul limiter are save-file bookkeeping (not modelled).
    // [Initiate]
    env.shake.event("EnemyKillShake");
    env.freezeMomentType(0); // GameManager.FreezeMoment(0) = FreezeMoment(0.01, 0.35, 0.1, 0)
    env.sfx("hero_death_extra_details");
    // [Start] Tk2dPlayAnimation "Death", SetMeshRenderer on, Tk2dPlayFrame 0, Shade off
    this.anim.playFromFrame("Death", 0);
    this.visible = true;
    env.sfx("hero_death_v2");
    env.sfx("hero_damage");
    // TransitionToAudioSnapshot Silent (1 s) immediately followed by Normal (0.5 s): net effect Normal.
    yield* waitSeconds(0.5);
    // [Notify Geo Counter] (TO ZERO) → [Drain Soul]
    env.geoToZero();
    env.playerData.MPCharge = 0;
    env.playerData.MPReserve = 0;
    env.soulLost();
    // [Blow] FlingObjectsFromGlobalPool Corpse Nail Hero ×1, speed 18–22, angle 50–130; MedRumble; RumblingMed = true
    this.flingNail();
    this.rumbling = true;
    // [Perma Burst?] permadeathMode 0 → [Ash Particle]: Ash L/R play, wait for the Death clip to complete
    this.systems.get("Ash L")?.play();
    this.systems.get("Ash R")?.play();
    while (!this.deathDone) yield;
    // [Facing Check] stop ash, RumblingMed = false, StopRumble; SendEventByScale (world x scale)
    this.systems.get("Ash L")?.stop();
    this.systems.get("Ash R")?.stop();
    this.rumbling = false;
    if (this.sx > 0) this.spawnHead(0.2, -15, 100, 20); // [Head Right]
    else this.spawnHead(-0.2, 20, 80, -20); // [Head Left]
    // [Limit Soul?] → [End]: SetMeshRenderer off, DEATH → HeroLight / Vignette
    env.lightDeath();
    this.visible = false;
    // [Shade?] ActivateGameObject Shade, Tk2dPlayFrame 0 → its animator starts its default clip 19 "Appear"
    this.shadeActive = true;
    this.shadeTime = 0;
  }

  private flingNail() {
    const sp = rand(18, 22), a = rand(50, 130) * DEG;
    // Rigidbody2D gravity 0.8 ("Initialise" re-sets it), angular drag 2, ObjectBounce 0.3
    const c = new Corpse("nail", this.x, this.y, 0.8, 2, 0.3);
    c.body.vx = sp * Math.cos(a);
    c.body.vy = sp * Math.sin(a);
    c.rot = Math.floor(Math.random() * 360); // SpinSelf.Start
    this.corpses.push(c);
  }

  /** CreateObject Corpse Head at (±0.2, −0.02), Rotate, SetVelocityAsAngle (speed 15), AddTorque2d. */
  private spawnHead(dx: number, rot: number, angle: number, torque: number) {
    // Rigidbody2D gravity 1.5, angular drag 0.5; ObjectBounce 0.5; tk2dSprite clip "Death Head Normal"
    const c = new Corpse("head", this.x + dx, this.y - 0.02, 1.5, 0.5, 0.5);
    c.rot = rot;
    c.body.vx = 15 * Math.cos(angle * DEG);
    c.body.vy = 15 * Math.sin(angle * DEG);
    c.pendingTorque = torque;
    if (this.env.lib.clips.has("Death Head Normal")) {
      c.anim = new SpriteAnimator(this.env.lib);
      c.anim.play("Death Head Normal");
    }
    this.corpses.push(c);
  }

  // ---- FixedUpdate: corpse rigidbodies

  fixedUpdate() {
    for (const c of this.corpses) this.stepCorpse(c);
  }

  private stepCorpse(c: Corpse) {
    const b = c.body;
    if (c.stuck) {
      b.prevX = b.x;
      b.prevY = b.y;
      return;
    }
    // SpinSelf.FixedUpdate: on the 2nd step AddTorque(vx · spinFactor −7.5)
    if (c.kind === "nail" && !c.spun) {
      if (c.steps >= 1) {
        c.pendingTorque += b.vx * -7.5;
        c.spun = true;
      }
    }
    c.steps++;
    if (c.pendingTorque) {
      c.av += ((c.pendingTorque / c.inertia) * FIXED_DT) / DEG; // ForceMode2D.Force over one step
      c.pendingTorque = 0;
      c.body.rigid!.wake();
    }
    const vx0 = b.vx, vy0 = b.vy;
    const speed = Math.hypot(vx0, vy0);
    // the solver handles rotation, angular drag, contact torque and friction (the corpse rolls, tips and settles)
    const { enter } = b.step(this.env.world, FIXED_DT);
    for (const e of enter) {
      // ObjectBounce.OnCollisionEnter2D: reflect the travel direction, speed · bounceFactor · U(0.8, 1.2)
      if (c.bouncing && speed > 1) {
        const dx = vx0 / speed, dy = vy0 / speed, n = e.normal;
        const dot = dx * n.x + dy * n.y;
        const k = speed * c.bounceFactor * rand(0.8, 1.2);
        b.vx = (dx - 2 * dot * n.x) * k;
        b.vy = (dy - 2 * dot * n.y) * k;
      }
      if (c.kind === "head" && !c.collided) {
        // "Corpse Head Control" Detect → Chip: "Death Head Cracked", skull_chip1 ×1 + skull_chip2 ×2 (speed 10–20, angle 20–160)
        c.collided = true;
        c.anim?.play("Death Head Cracked");
        this.spawnChip("chip1", b.x, b.y);
        this.spawnChip("chip2", b.x, b.y);
        this.spawnChip("chip2", b.x, b.y);
      }
      if (c.kind === "nail" && e.normal.y === 1) {
        // Corpse Nail Hero FSM: Check (contact normal y == 1) → Ground Check (z angle in [50, 80]) → Stick
        const ang = ((c.rot % 360) + 360) % 360;
        if (ang >= 50 && ang <= 80) {
          c.stuck = true;
          c.bouncing = false;
          b.vx = b.vy = 0;
          c.av = 0;
          c.rot = Math.min(rand(70, 80), Math.max(rand(40, 50), ang));
          const p = { x: b.x, y: b.bounds.y0 };
          this.env.fx.play("Thunk", p.x, p.y, { rot: Math.random() * Math.PI * 2 }); // Thunk Effect R at the contact point
          return;
        }
      }
    }
  }

  private spawnChip(kind: "chip1" | "chip2", x: number, y: number) {
    // skull_chip: Rigidbody2D gravity 1, angular drag 0.05, ObjectBounce 0.5
    const c = new Corpse(kind, x, y, 1, 0.05, 0.5);
    const sp = rand(10, 20), a = rand(20, 160) * DEG;
    c.body.vx = sp * Math.cos(a);
    c.body.vy = sp * Math.sin(a);
    c.rot = Math.random() * 360;
    c.av = rand(-720, 720);
    this.corpses.push(c);
  }

  // ---- Update (scaled dt): particle emitters, rumble, Death Crack animator

  update(dt: number) {
    this.env.shake.setVar("RumblingMed", this.rumbling);
    this.crackT += dt;
    // ParticleSystems (Particle Wave and Shade Particles play on awake; Ash L/R from the FSM)
    this.pw?.update(dt);
  }

  /** LateUpdate: tk2d animators (scaled dt). */
  lateUpdate(dt: number) {
    this.anim.update(dt);
    if (this.shadeActive) {
      this.shadeTime += dt;
      if (this.shade) this.shade.update(dt);
      else this.ensureShade();
    }
    for (const c of this.corpses) c.anim?.update(dt);
  }

  /** Create the Shade's animator once its library is loaded, caught up to the time since activation. */
  private ensureShade() {
    if (this.shade || !this.shadeActive || !assets.shade?.clips.has("Appear")) return;
    this.shade = new SpriteAnimator(assets.shade);
    this.shade.playFromFrame("Appear", 0);
    this.shade.update(this.shadeTime);
  }

  // ---- render

  drawables(alpha: number): Drawable[] {
    const out: Drawable[] = [];
    const lib = this.env.lib;
    this.ensureShade();
    const S = assets.sprites;
    // Hero Death + Shade + corpses + default-layer particles (sorting layer Default, z ≈ Knight's 0.004)
    out.push({
      sortLayer: 0, order: 0, z: 0.004,
      draw: (v: View) => {
        v.setDepth(0.004);
        const ctx = v.ctx;
        if (this.visible) lib.draw(ctx, this.anim.spriteFrame, this.x, this.y, this.sx, 1);
        if (this.shade && assets.shade) assets.shade.draw(ctx, this.shade.spriteFrame, this.x - 0.1436 * this.sx, this.y + 0.201, this.sx, 1);
        for (const c of this.corpses) {
          const b = c.body;
          const x = b.prevX + (b.x - b.prevX) * alpha, y = b.prevY + (b.y - b.prevY) * alpha;
          if (c.kind === "head") {
            if (c.anim) lib.draw(ctx, c.anim.spriteFrame, x, y, 1, 1, 1, undefined, c.rot * DEG);
          } else {
            const key = c.kind === "nail" ? "corpse_nail" : c.kind === "chip1" ? "skull_chip1" : "skull_chip2";
            drawSprite(ctx, S[key], x, y, 1, 1, c.rot * DEG);
          }
        }
      },
    });
    // Death Crack (local (0, −0.5)) and Particle Wave render on sorting layer "Over"
    out.push({
      sortLayer: this.env.overLayer, order: 0, z: 0.004,
      draw: (v: View) => {
        v.setDepth(0.004);
        const t = this.crackT;
        if (t < 1 / 3) {
          const i = t < 0.083333 ? 0 : t < 0.166667 ? 1 : t < 0.25 ? 2 : 3;
          const s = hermite(CRACK_SCALE, t);
          drawSprite(v.ctx, S[`death_crack${i}`], this.x, this.y - 0.5, s * this.sx, s, 0, crackAlpha(t));
        }
      },
    });
    if (this.pw) for (const d of this.pw.drawables()) out.push(d);
    return out;
  }

  /** For tests/tools: where the head ended up, etc. */
  debugState() {
    return {
      visible: this.visible, deathDone: this.deathDone, shade: this.shadeActive ? (this.shade?.currentClip?.name ?? "Appear (art not loaded)") : null,
      corpses: this.corpses.map((c) => ({ kind: c.kind, x: c.body.x, y: c.body.y, rot: c.rot, stuck: c.stuck })),
    } as { visible: boolean; deathDone: boolean; shade: string | null; corpses: (Vec2 & { kind: string; rot: number; stuck: boolean })[] };
  }
}
