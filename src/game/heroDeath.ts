// Knight/Hero Death: the object HeroController.Die activates (renderer.enabled = false on the Knight,
// heroDeathPrefab.SetActive(true)), its "Hero Death Anim" FSM (normal, non-dream path) and everything it spawns:
// Corpse Nail Hero, Corpse Head (+ skull chips), the Shade child, Death Crack / Hit Crack, and the particle children.
//
// Sources (resources.assets): Hero Death #7512 (child of Knight, local (0.21, 0, 0)), FSM dump
// reference/fsm/knight/death/Hero Death__Hero Death Anim.json, prefabs Corpse Head #6436 ("Corpse Head Control"),
// Corpse Nail Hero #6648 ("FSM", ObjectBounce, SpinSelf), skull_chip1/2 #4188/#4740, Shade library #22801.
// Art: tools/export_hero_death.py (effects/death) and export_tk2d.py 22801 (knight_shade).
import { assetUrl, HEADLESS, loadImage } from "../engine/assets";
import { type Coroutine, type CoroutineRunner, waitSeconds } from "../engine/coroutine";
import { Body, FIXED_DT, type Vec2, type World } from "../engine/physics";
import { SpriteAnimator, SpriteLibrary } from "../engine/tk2d";
import type { PlayerData } from "../hero/playerData";
import type { FxLayer } from "../render/fx";
import type { Drawable, View } from "../render/view";

export interface HeroDeathEnv {
  /** Knight library (Hero Death and Corpse Head use the Knight collection/library #20598/#20600). */
  lib: SpriteLibrary;
  world: World;
  playerData: PlayerData;
  co: CoroutineRunner;
  fx: FxLayer;
  sfx(name: string, volume?: number): void;
  cameraShake(mag: number, time: number): void;
  /** GameManager.FreezeMoment(int) */
  freezeMomentType(type: number): void;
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

/** Moment of inertia (mass 1) of the prefabs' PolygonCollider2D about the centroid. */
const HEAD_INERTIA = 0.1315;
const NAIL_INERTIA = 0.0417;
/** PhysicsMaterial2D "Geo Small" (#1073) friction on every corpse collider. */
const FRICTION = 0.2;

type CorpseKind = "head" | "nail" | "chip1" | "chip2";

class Corpse {
  readonly body: Body;
  /** transform z rotation, degrees (CCW). */
  rot = 0;
  /** angular velocity, degrees/s. */
  av = 0;
  pendingTorque = 0;
  grounded = false;
  stuck = false;
  bouncing = true;
  steps = 0;
  spun = false;
  collided = false;
  anim: SpriteAnimator | null = null;

  constructor(
    readonly kind: CorpseKind,
    x: number, y: number,
    size: number,
    gravityScale: number,
    readonly angularDamping: number,
    readonly bounceFactor: number,
    readonly inertia: number,
  ) {
    this.body = new Body({ x: 0, y: 0 }, { x: size, y: size });
    this.body.x = this.body.prevX = x;
    this.body.y = this.body.prevY = y;
    this.body.gravityScale = gravityScale;
  }
}

// ---------------------------------------------------------------- particles (procedural ParticleSystem stand-ins)

interface Part {
  x: number; y: number; vx: number; vy: number; ax: number; ay: number;
  life: number; max: number; size: number; rot: number; spin: number;
  tex: "particle_01" | "particles_ash"; tile: number;
  /** size-over-lifetime curve id */
  curve: "wave" | "shade" | "none";
  /** Limit Velocity Over Lifetime (limit 0, dampen) */
  dampen: number;
  layer: "over" | "default";
}

function sizeCurve(c: Part["curve"], t: number) {
  if (c === "wave") return t < 0.7914 ? 1 + (0.908 - 1) * (t / 0.7914) : 0.908 + (0.338 - 0.908) * Math.min(1, (t - 0.7914) / (0.997 - 0.7914));
  if (c === "shade") return t < 0.7415 ? 0.351 + (0.683 - 0.351) * (t / 0.7415) : 0.683 * (1 - (t - 0.7415) / (1 - 0.7415));
  return 1;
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
  private parts: Part[] = [];
  private ash = false;
  private ashAcc = 0;
  private waveAcc = 0;
  private waveT = 0;
  private shadeAcc = 0;
  private shadeT = 0;
  private rumbling = false;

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
    env.co.start(this.fsm(), this);
  }

  /** "Hero Death Anim" FSM, non-dream path (Map Zone != DREAM_WORLD / WHITE_PALACE / GODS_GLORY). */
  private *fsm(): Coroutine {
    const env = this.env;
    // Map Zone → Break Glass HP/Geo/Attack → Break Msg → Remove Geo → Limit Soul → Set Shade → … → Time Passes:
    // fragile charm breaking, geo, shade placement and the soul limiter are save-file bookkeeping (not modelled).
    // [Initiate]
    env.cameraShake(0.15, 0.15); // EnemyKillShake → CameraShake FSM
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
    env.playerData.MPCharge = 0;
    env.playerData.MPReserve = 0;
    // [Blow] FlingObjectsFromGlobalPool Corpse Nail Hero ×1, speed 18–22, angle 50–130; MedRumble; RumblingMed = true
    this.flingNail();
    this.rumbling = true;
    // [Perma Burst?] permadeathMode 0 → [Ash Particle]: Ash L/R play, wait for the Death clip to complete
    this.ash = true;
    while (!this.deathDone) yield;
    // [Facing Check] stop ash, RumblingMed = false, StopRumble; SendEventByScale (world x scale)
    this.ash = false;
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
    const c = new Corpse("nail", this.x, this.y, 0.3, 0.8, 2, 0.3, NAIL_INERTIA);
    c.body.vx = sp * Math.cos(a);
    c.body.vy = sp * Math.sin(a);
    c.rot = Math.floor(Math.random() * 360); // SpinSelf.Start
    this.corpses.push(c);
  }

  /** CreateObject Corpse Head at (±0.2, −0.02), Rotate, SetVelocityAsAngle (speed 15), AddTorque2d. */
  private spawnHead(dx: number, rot: number, angle: number, torque: number) {
    // Rigidbody2D gravity 1.5, angular drag 0.5; ObjectBounce 0.5; tk2dSprite clip "Death Head Normal"
    const c = new Corpse("head", this.x + dx, this.y - 0.02, 0.8, 1.5, 0.5, 0.5, HEAD_INERTIA);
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
    }
    const vx0 = b.vx, vy0 = b.vy;
    const speed = Math.hypot(vx0, vy0);
    const { enter, stay } = b.step(this.env.world, FIXED_DT);
    c.rot += c.av * FIXED_DT;
    c.av *= 1 / (1 + FIXED_DT * c.angularDamping);
    let bounced = false;
    for (const e of enter) {
      // ObjectBounce.OnCollisionEnter2D: reflect the travel direction, speed · bounceFactor · U(0.8, 1.2)
      if (c.bouncing && speed > 1) {
        const dx = vx0 / speed, dy = vy0 / speed, n = e.normal;
        const dot = dx * n.x + dy * n.y;
        const k = speed * c.bounceFactor * rand(0.8, 1.2);
        b.vx = (dx - 2 * dot * n.x) * k;
        b.vy = (dy - 2 * dot * n.y) * k;
        bounced = true;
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
    c.grounded = [...enter, ...stay].some((e) => e.normal.y > 0.5);
    if (c.grounded && !bounced) {
      // sliding friction (Box2D Coulomb friction, μ = 0.2) and rolling / settling (approximation of polygon contact)
      const dv = FRICTION * 60 * b.gravityScale * FIXED_DT;
      b.vx = Math.abs(b.vx) <= dv ? 0 : b.vx - Math.sign(b.vx) * dv;
      if (c.kind === "head") c.av = (-b.vx / 0.45) / DEG;
      else {
        const target = Math.round(c.rot / 180) * 180;
        c.av *= 0.7;
        c.rot += (target - c.rot) * 0.2;
      }
    }
  }

  private spawnChip(kind: "chip1" | "chip2", x: number, y: number) {
    // skull_chip: Rigidbody2D gravity 1, angular drag 0.05, ObjectBounce 0.5
    const c = new Corpse(kind, x, y, 0.15, 1, 0.05, 0.5, 0.004);
    const sp = rand(10, 20), a = rand(20, 160) * DEG;
    c.body.vx = sp * Math.cos(a);
    c.body.vy = sp * Math.sin(a);
    c.rot = Math.random() * 360;
    c.av = rand(-720, 720);
    this.corpses.push(c);
  }

  // ---- Update (scaled dt): particle emitters, rumble, Death Crack animator

  update(dt: number) {
    if (this.rumbling) this.env.cameraShake(0.12, 0.1); // CameraShake "RumblingMed"
    this.crackT += dt;
    // Particle Wave (local (0, −0.43)): playOnAwake, 0.13 s at 3000/s, circle r 1.2 outward, speed 7–40,
    // life 0.7–1.25, force +y 2–10, limit velocity 0 (dampen 0.1), size 1 shrinking. Emission thinned 3× (subtle).
    if (this.waveT < 0.13) {
      this.waveT += dt;
      this.waveAcc += dt * 1000;
      for (; this.waveAcc >= 1; this.waveAcc--) {
        const a = Math.random() * Math.PI * 2, r = 1.2 * Math.sqrt(Math.random()), sp = rand(7, 40);
        this.parts.push({
          x: this.x + Math.cos(a) * r, y: this.y - 0.43 + Math.sin(a) * r, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          ax: 0, ay: rand(2, 10), life: 0, max: rand(0.7, 1.25), size: 1, rot: 0, spin: 0,
          tex: "particle_01", tile: 0, curve: "wave", dampen: 0.1, layer: "over",
        });
      }
    }
    // Shade Particles (local (−0.16, −0.84)): playOnAwake, 1.5 s at 40/s, circle r 0.46, speed 0, life 1–2,
    // size 0.25–1 × curve, force +y 0–0.5.
    if (this.shadeT < 1.5) {
      this.shadeT += dt;
      this.shadeAcc += dt * 40;
      for (; this.shadeAcc >= 1; this.shadeAcc--) {
        const a = Math.random() * Math.PI * 2, r = 0.46 * Math.sqrt(Math.random());
        this.parts.push({
          x: this.x - 0.16 * this.sx + Math.cos(a) * r, y: this.y - 0.84 + Math.sin(a) * r, vx: 0, vy: 0,
          ax: 0, ay: rand(0, 0.5), life: 0, max: rand(1, 2), size: rand(0.25, 1), rot: 0, spin: 0,
          tex: "particle_01", tile: 0, curve: "shade", dampen: 0, layer: "default",
        });
      }
    }
    // Ash L / Ash R: 30/s each while playing, circle arc 80° (rotated −37.8° / 135°, mirrored with the Knight),
    // speed 20–30, life 5, gravity modifier 2, size 0.75–1 (× 0.76 transform scale), Particles_ash 1×3 sheet.
    if (this.ash) {
      this.ashAcc += dt * 30;
      for (; this.ashAcc >= 1; this.ashAcc--) {
        for (const [lx, ly, base] of [[-0.04, -0.52, -37.8], [-0.31, -0.57, 135]] as const) {
          const b0 = this.sx > 0 ? base : -base - 80;
          const a = (b0 + Math.random() * 80) * DEG, sp = rand(20, 30);
          this.parts.push({
            x: this.x + lx * this.sx + Math.cos(a) * 0.76, y: this.y + ly + Math.sin(a) * 0.76,
            vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, ax: 0, ay: -9.81 * 2, life: 0, max: 5,
            size: rand(0.75, 1) * 0.76, rot: Math.random() * Math.PI * 2, spin: rand(-1.745, 1.745),
            tex: "particles_ash", tile: Math.floor(Math.random() * 3), curve: "none", dampen: 0, layer: "default",
          });
        }
      }
    }
    for (const p of this.parts) {
      p.life += dt;
      p.vx += p.ax * dt;
      p.vy += p.ay * dt;
      if (p.dampen) {
        const k = Math.pow(1 - p.dampen, dt * 60);
        p.vx *= k;
        p.vy *= k;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
    this.parts = this.parts.filter((p) => p.life < p.max);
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
        this.drawParts(ctx, "default");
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
        this.drawParts(v.ctx, "over");
        const t = this.crackT;
        if (t < 1 / 3) {
          const i = t < 0.083333 ? 0 : t < 0.166667 ? 1 : t < 0.25 ? 2 : 3;
          const s = hermite(CRACK_SCALE, t);
          drawSprite(v.ctx, S[`death_crack${i}`], this.x, this.y - 0.5, s * this.sx, s, 0, crackAlpha(t));
        }
      },
    });
    return out;
  }

  private drawParts(ctx: CanvasRenderingContext2D, layer: Part["layer"]) {
    const S = assets.sprites;
    for (const p of this.parts) {
      if (p.layer !== layer) continue;
      const s = p.size * sizeCurve(p.curve, p.life / p.max);
      if (s <= 0) continue;
      const tex = S[p.tex];
      if (!tex) continue;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.rot) ctx.rotate(p.rot);
      ctx.scale(1, -1);
      if (p.tex === "particles_ash") {
        const th = tex.m.h / 3;
        ctx.drawImage(tex.img, 0, p.tile * th, tex.m.w, th, -s / 2, -s / 2, s, s);
      } else {
        ctx.drawImage(tex.img, -s / 2, -s / 2, s, s);
      }
      ctx.restore();
    }
  }

  /** For tests/tools: where the head ended up, etc. */
  debugState() {
    return {
      visible: this.visible, deathDone: this.deathDone, shade: this.shadeActive ? (this.shade?.currentClip?.name ?? "Appear (art not loaded)") : null,
      corpses: this.corpses.map((c) => ({ kind: c.kind, x: c.body.x, y: c.body.y, rot: c.rot, stuck: c.stuck })),
    } as { visible: boolean; deathDone: boolean; shade: string | null; corpses: (Vec2 & { kind: string; rot: number; stuck: boolean })[] };
  }
}
