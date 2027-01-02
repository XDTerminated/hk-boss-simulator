// Charm companions and projectiles: Glowing Womb (KnightHatchling.cs), Weaversong (Weaverling FSMs), Dreamshield
// (Orbit Shield FSMs) and Flukenest (SpellFluke.cs, Spell Fluke Dung FSMs). Values are the prefabs' own.
import { Body, type Collider, collisionMask, type ContactEvent, FIXED_DT, Layer, polyOverlapsPoly, type Vec2 } from "../engine/physics";
import { SpriteFlash } from "../engine/spriteFlash";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { AttackTypes } from "../enemy/healthManager";
import type { Drawable } from "../render/view";
import {
  bounds, circleHits, circlePoly, colliderPoly, DEG, directDamage, isInvincible, range, type SoundHandle, type TargetNode, terrainBetween, touchesTerrain,
} from "./charmHost";
import type { ParticleGroup } from "./charmParticles";
import type { CharmEffects } from "./charms";
import type { SpellHitEvent } from "./spells";

const pick = <T>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)];

/** Something the charms spawned: removed once `done`. */
export abstract class CharmObject {
  done = false;
  readonly body: Body;
  readonly flash = new SpriteFlash();
  protected handle: SoundHandle | null = null;

  constructor(protected readonly fx: CharmEffects, x: number, y: number, offset: Vec2, size: Vec2, gravity: number) {
    this.body = new Body(offset, size);
    this.body.gravityScale = gravity;
    this.body.x = this.body.prevX = x;
    this.body.y = this.body.prevY = y;
  }
  update(_dt: number) {}
  fixedUpdate() {}
  lateUpdate(_dt: number) {}
  hits(): SpellHitEvent[] { return []; }
  drawables(_alpha: number): Drawable[] { return []; }
  stop() {
    this.handle?.stop();
    this.handle = null;
  }

  protected get hero() { return this.fx.hero; }
  /** Live position for a 3D sound that follows the object. */
  protected get at() {
    const b = this.body;
    return { get x() { return b.x; }, get y() { return b.y; }, z: 0 };
  }
  protected sprite(anim: SpriteAnimator, z: number, alpha: number, sx: number, sy: number, rot = 0, color?: [number, number, number]): Drawable {
    const b = this.body, lib = anim.lib;
    return {
      sortLayer: 0, order: 0, z,
      draw: (v) => {
        v.setDepth(z);
        lib.draw(v.ctx, anim.spriteFrame, b.prevX + (b.x - b.prevX) * alpha, b.prevY + (b.y - b.prevY) * alpha, sx, sy, 1, { color, flash: this.flash.fx }, rot * DEG);
      },
    };
  }
}

/** ObjectBounce.cs */
class Bounce {
  private velocity: Vec2 = { x: 0, y: 0 };
  private last: Vec2 = { x: 0, y: 0 };
  private speed = 0;
  private step = 0;
  constructor(private body: Body, private factor: number) {}

  fixedUpdate() {
    if (this.step < 3) {
      this.step++;
      return;
    }
    const b = this.body;
    this.velocity = { x: b.x - this.last.x, y: b.y - this.last.y };
    this.last = { x: b.x, y: b.y };
    this.speed = Math.hypot(b.vx, b.vy);
    this.step = 0;
  }

  /** OnCollisionEnter2D; true when it bounced. */
  enter(c: ContactEvent) {
    if (!(this.speed > 1)) return false;
    const { x, y } = this.velocity, l = Math.hypot(x, y) || 1, n = c.normal;
    const d = (x * n.x + y * n.y) / l;
    const rx = x / l - 2 * d * n.x, ry = y / l - 2 * d * n.y, rl = Math.hypot(rx, ry);
    const s = rl > 1e-5 ? (this.speed * this.factor * range(0.8, 1.2)) / rl : 0;
    this.body.vx = rx * s;
    this.body.vy = ry * s;
    return true;
  }
}

/** FaceDirection / KnightHatchling.DoFace for a sprite that faces left: turn (with its clip) at most once per pause. */
class Facing {
  sx = 1;
  private pause = 0;
  reset() { this.pause = 0; }
  face(vx: number, anim: SpriteAnimator, clip: string, pauseTime: number, dt: number) {
    if (this.pause > 0) {
      this.pause -= dt;
      return;
    }
    const want = vx > 0 ? -1 : 1;
    if (this.sx === want) return;
    this.sx = want;
    this.pause = pauseTime;
    anim.playFromFrame(clip, 0);
  }
}

// ------------------------------------------------------------------------------------------ Glowing Womb

type HState = "None" | "Follow" | "Tele" | "Attack";
const HATCHLING_RANGE = 10.99;

export class Hatchling extends CharmObject {
  private cur: HState = "None";
  private last: HState = "None";
  private target: TargetNode | null = null;
  private damage: number;
  private damageDealt = 0;
  private readonly dung: boolean;
  private readonly anim: SpriteAnimator;
  private visible = false;
  private readonly face = new Facing();
  private readonly bounce: Bounce;
  private readonly z = range(0.0041, 0.0049);
  private readonly pitch = range(0.85, 1.15);
  private readonly loop = `hatchling_fly_loop_${1 + Math.floor(Math.random() * 4)}`;
  /** Running coroutine: seconds left of its phase. */
  private co: "Spawn" | "Hatch" | "TeleEnd" | "Explode" | "Recycle" | "End" | null = "Spawn";
  private coT = 0;
  private time = 0;
  private targetRadius = 0;
  private offset: Vec2 = { x: 0, y: 0 };
  private awayTimer = 0;
  private attackEnd = 0;
  private start: Vec2 = { x: 0, y: 0 };
  private ax = 0;
  private ay = 0;
  private wait = 0;
  private fxForce = 0;
  private fyForce = 0;
  private smoke: ParticleGroup | null = null;
  /** Counts toward Hatchling Spawn's limit (tag "Knight Hatchling"). */
  readonly counted = true;

  constructor(fx: CharmEffects, lib: SpriteLibrary) {
    super(fx, fx.hero.body.x, fx.hero.body.y, { x: -0.12, y: -0.11 }, { x: 0.78, y: 0.78 }, 0);
    const pd = fx.hero.playerData;
    this.dung = pd.equipped(10);
    this.damage = this.dung ? 4 : 9;
    if (pd.equipped(6) && pd.health === 1 && (!pd.equipped(27) || pd.healthBlue <= 0)) {
      this.flash.play("FlashingFury");
      this.damage += 5;
    }
    this.anim = new SpriteAnimator(lib);
    this.bounce = new Bounce(this.body, 0.4);
    if (this.dung) this.smoke = fx.particles.spawn("Knight Hatchling", () => ({ x: this.body.x, y: this.body.y, z: this.z, sx: this.face.sx }));
  }

  private clip(n: string) { return this.dung ? `D ${n}` : n; }
  private playLoop() {
    this.stop();
    this.handle = this.fx.host.sound(this.loop, { at: this.at, loop: true, volume: 0.681, pitch: this.pitch });
  }

  update(dt: number) {
    this.time += dt;
    this.flash.update(dt);
    const b = this.body;
    if (this.co === "Spawn") { // Spawn(): yield return null
      this.co = "Hatch";
      this.playLoop();
      this.visible = true;
      this.anim.play(this.clip("Hatch"));
      this.coT = 6 / 12;
      const a = range(40, 140) * DEG;
      b.vx = 45 * Math.cos(a);
      b.vy = 45 * Math.sin(a);
      const h = this.hero.body;
      this.fx.particles.blood(h.x + 0.2, h.y - 0.7, 2, 4, 7, 15, 20, 160, this.dung ? [0.749, 0.522, 0.353] : [0, 0, 0]);
      if (this.dung) this.fx.host.sound("dung_hatchling_emerge", { at: { x: b.x, y: b.y } });
      else this.fx.host.sound("hatcher_give_birth", { at: { x: b.x, y: b.y }, pitch: range(1.2, 1.4) });
    } else if (this.co === "Recycle" && (this.coT -= dt) <= 0) {
      this.done = true;
      if (this.smoke) this.smoke.destroyed = true;
      this.stop();
    }
  }

  /** KnightHatchling.FsmCharmsEnd (the Knight died): "Tele Start" while it slows down, then gone. */
  charmsEnd() {
    this.cur = "None";
    this.co = "End";
    this.coT = this.anim.lib.clipLength("Tele Start");
    this.anim.play("Tele Start");
  }

  private heroDistance() {
    const h = this.hero.body;
    return Math.hypot(this.body.x - h.x, this.body.y - h.y);
  }

  fixedUpdate() {
    const b = this.body, h = this.hero.body;
    this.fxForce = this.fyForce = 0;
    if (this.co === "Hatch" || this.co === "TeleEnd") {
      const k = this.co === "Hatch" ? 0.8 : 0.7;
      b.vx *= k;
      b.vy *= k;
      if ((this.coT -= FIXED_DT) <= 0) {
        this.co = null;
        this.cur = "Follow";
      }
    } else if (this.co === "End") {
      b.vx *= 0.8;
      b.vy *= 0.8;
      if ((this.coT -= FIXED_DT) <= 0) {
        this.visible = false;
        this.stop();
        this.co = "Recycle";
        this.coT = 0;
      }
    } else if (this.co === "Explode") this.explode();
    let state = this.cur;
    const entered = this.cur !== this.last;
    switch (this.cur) {
      case "Follow": {
        if (entered) {
          this.damageDealt = 0;
          this.anim.play(this.clip("Fly"));
          this.playLoop();
          this.targetRadius = range(0.1, 0.75);
          this.offset = { x: range(-3.5, 3.5), y: range(0.25, 2) };
          this.awayTimer = 0;
          this.face.reset();
          this.start = { x: b.x, y: b.y };
        }
        const d = this.heroDistance();
        this.face.face(b.vx, this.anim, this.clip("TurnToFly"), 0.5, FIXED_DT);
        this.chase(h, 2, Math.min(18, Math.max(4, d + 4)), 40, this.targetRadius, 0.9, this.offset);
        this.buzz();
        if (d * 1.15 > 10) {
          this.awayTimer += FIXED_DT;
          if (this.awayTimer >= 4) state = "Tele";
        } else this.awayTimer = 0;
        break;
      }
      case "Tele":
        if (entered) {
          this.stop();
          this.anim.play(this.clip("Tele Start"));
          this.body.collideMask = 0;
        }
        this.chase(h, 2, 25, 150, 0, 0, { x: 0, y: -0.5 });
        if (this.heroDistance() < 1) {
          state = "None";
          this.body.collideMask = collisionMask(Layer.HERO_ATTACK);
          this.playLoop();
          this.anim.play(this.clip("Tele End"));
          this.co = "TeleEnd";
          this.coT = 4 / 15;
        }
        break;
      case "Attack":
        if (entered) {
          this.stop();
          this.fx.host.sound("hatchling_charge", { at: this.at, volume: 0.681, pitch: this.pitch });
          this.anim.play(this.clip("Attack"));
          this.damageDealt = this.damage;
          this.attackEnd = this.time + 2;
          this.face.reset();
        }
        if (this.time > this.attackEnd || !this.target || this.target.destroyed) {
          this.target = null;
          state = "Follow";
        } else {
          this.face.face(b.vx, this.anim, this.clip("TurnToAttack"), 0.1, FIXED_DT);
          // DoChaseSimple
          const t = this.target;
          this.push(t.x - b.x, t.y - b.y, 100);
          this.clampSpeed(25);
        }
        break;
    }
    this.last = this.cur;
    this.cur = state;
    this.bounce.fixedUpdate();
    b.vx += this.fxForce * FIXED_DT;
    b.vy += this.fyForce * FIXED_DT;
    for (const c of b.step(this.fx.host.world, FIXED_DT).enter) this.bounce.enter(c);
    if (this.cur === "Follow" && this.last === "Follow") this.seek();
  }

  /** Enemy Range (circle 10.99) OnTriggerStay: an enemy with no terrain in between. */
  private seek() {
    const b = this.body;
    for (const t of this.fx.host.targets()) {
      if (!circleHits(t.collider, b.x, b.y, HATCHLING_RANGE)) continue;
      if (!this.target && !terrainBetween(this.fx.host.world, b, t.node)) this.target = t.node;
      if (this.target) {
        this.cur = "Attack";
        return;
      }
    }
  }

  private push(dx: number, dy: number, force: number) {
    const k = force / Math.max(1, Math.hypot(dx, dy)); // ClampMagnitude(v, 1) × force
    this.fxForce += dx * k;
    this.fyForce += dy * k;
  }
  private clampSpeed(max: number) {
    const b = this.body, s = Math.hypot(b.vx, b.vy);
    if (s > max) {
      b.vx *= max / s;
      b.vy *= max / s;
    }
  }

  private chase(t: Vec2, distance: number, speedMax: number, accel: number, radius: number, decel: number, off: Vec2) {
    const b = this.body, dx = t.x + off.x - b.x, dy = t.y + off.y - b.y, d = Math.hypot(dx, dy);
    if (!(d > distance - radius) || !(d < distance + radius)) {
      this.push(dx, dy, d < distance ? -accel : accel);
      this.clampSpeed(speedMax);
    } else {
      b.vx *= decel;
      b.vy *= decel;
    }
  }

  /** DoBuzz(0.75, 1, 18, 80, 110, (50, 50)) */
  private buzz() {
    const b = this.body, axis = (pos: number, start: number, v: number, a: number): [number, number] => {
      if (pos < start - 50 && v < 0) { this.wait = range(0.75, 1); return [v / 1.125, 110 / 2000]; }
      if (pos > start + 50 && v > 0) { this.wait = range(0.75, 1); return [v / 1.125, -110 / 2000]; }
      return [v, a];
    };
    [b.vy, this.ay] = axis(b.y, this.start.y, b.vy, this.ay);
    [b.vx, this.ax] = axis(b.x, this.start.x, b.vx, this.ax);
    if (this.wait <= 1e-6) {
      const roll = (pos: number, start: number) => (pos < start - 50 ? range(80, 110) : pos > start + 50 ? range(-110, 80) : range(-110, 110)) / 2000;
      this.ay = roll(b.y, this.start.y);
      this.ax = roll(b.x, this.start.x);
      this.wait = range(0.75, 1);
    }
    this.wait -= FIXED_DT;
    b.vx = Math.max(-18, Math.min(18, b.vx + this.ax));
    b.vy = Math.max(-18, Math.min(18, b.vy + this.ay));
  }

  hits(): SpellHitEvent[] {
    if (this.damageDealt <= 0) return [];
    const b = this.body;
    const hit: SpellHitEvent = {
      poly: circlePoly(b.x - 0.12 * this.face.sx, b.y - 0.11, 0.39), damage: this.damageDealt, direction: 0, attackType: AttackTypes.Generic,
      magnitude: 0, source: { x: b.x, y: b.y }, ignoreInvulnerable: true,
      sendEvent: (n) => {
        if (n !== "HIT LANDED" || this.co === "Explode" || this.co === "Recycle") return;
        this.cur = "None"; // FsmHitLanded
        this.damageDealt = hit.damage = 0;
        this.co = "Explode";
      },
    };
    return [hit];
  }

  private explode() {
    const b = this.body, at = { x: b.x, y: b.y }, h = this.hero.body;
    this.stop();
    this.fx.host.sound("hatchling_explode", { at, pitch: range(0.85, 1.15) });
    b.vx = b.vy = 0;
    b.kinematic = true;
    this.flash.cancel();
    this.co = "Recycle";
    this.coT = 2;
    if (this.dung) {
      this.smoke?.emit(false);
      this.fx.host.sound("dung_hatchling_explode", { at, pitch: range(0.9, 1.1) });
      this.fx.dungExplosion(b.x, b.y);
      this.visible = false;
      this.fx.particles.blood(h.x, h.y, 8, 8, 10, 20, 0, 360, [0.749, 0.522, 0.353]);
    } else {
      this.anim.play("Burst");
      this.coT = 6 / 20;
    }
  }

  lateUpdate(dt: number) { this.anim.update(dt); }
  drawables(alpha: number) {
    return this.visible ? [this.sprite(this.anim, this.z, alpha, this.face.sx, 1)] : [];
  }
}

// ------------------------------------------------------------------------------------------ Weaversong

type WState =
  | "Spawn" | "Spawn Air" | "Land" | "Run" | "Jump?" | "Jump Launch" | "Jump Air" | "Wall Frame" | "Climb R" | "Climb L"
  | "Jump L" | "Jump R" | "Warp Out Anim";

export class Weaverling extends CharmObject {
  private state: WState = "Spawn";
  private t = 0;
  private wait = 0;
  private frames = 0;
  private grounded = false;
  private runSpeed = 0;
  private readonly z = range(0.0031, 0.0039);
  private readonly face = new Facing();
  private readonly anim: SpriteAnimator;
  private readonly attackAnim: SpriteAnimator;
  private attacking = false;
  private attackWait = range(0.5, 1);
  private warpWait = range(1, 1.3);
  private readonly leave: ParticleGroup;

  constructor(fx: CharmEffects, lib: SpriteLibrary, private loop: string) {
    super(fx, fx.hero.body.x, fx.hero.body.y - 0.5, { x: 0, y: 0 }, { x: 1.12, y: 0.75 }, 0.5);
    this.anim = new SpriteAnimator(lib, "Launch");
    this.attackAnim = new SpriteAnimator(lib);
    this.leave = fx.particles.spawn("Weaverling", () => ({ x: this.body.x, y: this.body.y, z: this.z }), { manual: true });
    this.fling(14, 18, 70, 110);
  }

  private fling(s0: number, s1: number, a0: number, a1: number) {
    const s = range(s0, s1), a = range(a0, a1) * DEG;
    this.body.vx = s * Math.cos(a);
    this.body.vy = s * Math.sin(a);
  }
  private ray(dx: number, dy: number, d: number, oy = 0) {
    return !!this.fx.host.world.raycast({ x: this.body.x, y: this.body.y + oy }, { x: dx, y: dy }, d, 1 << Layer.TERRAIN);
  }
  /** The loop source plays only in Run and the Climb states (AudioPlayInState). */
  private audible(on: boolean) {
    if (!on) this.stop();
    else if (!this.handle) this.handle = this.fx.host.sound(this.loop, { at: this.at, loop: true });
  }

  private go(s: WState) {
    this.state = s;
    this.t = this.frames = 0;
    this.grounded = false;
    this.audible(s === "Run" || s === "Climb R" || s === "Climb L");
    const b = this.body, dist = this.hero.body.x - b.x;
    switch (s) {
      case "Land":
        this.anim.playFromFrame("Land", 0);
        b.vx = b.vy = 0;
        break;
      case "Run":
        this.wait = range(0.3, 0.8);
        break;
      case "Jump Launch":
        this.jumpSound(0.9, 1.1);
        if (dist < -6) this.go("Jump L");
        else if (dist > 6) this.go("Jump R");
        else this.fling(12, 17, 65, 115);
        break;
      case "Jump L": this.fling(12, 17, 135, 150); break;
      case "Jump R": this.fling(12, 17, 45, 60); break;
      case "Climb R":
      case "Climb L":
        this.face.sx = s === "Climb R" ? -1 : 1;
        this.anim.play("Climb");
        if (s === "Climb R" ? dist <= 4 : dist >= -4) this.go("Wall Frame");
        break;
      case "Warp Out Anim":
        this.anim.playFromFrame("Leave", 0);
        b.vx = b.vy = 0;
        break;
    }
  }

  private runDir() {
    this.anim.play("Run");
    const d = this.hero.body.x - this.body.x;
    const left = d < -5 ? true : d > 5 ? false : Math.random() < 0.5;
    this.runSpeed = range(6, 10) * (left ? -1 : 1) * (this.hero.playerData.equipped(37) ? 1.5 : 1);
    this.go("Run");
  }
  private jumpSound(p0: number, p1: number) {
    this.fx.host.sound(`spider_buddy_jump_${1 + Math.floor(Math.random() * 3)}`, { at: this.at, pitch: range(p0, p1) });
  }

  /** Enemy Launch?: a random enemy within 9, in line of sight, half of the time. */
  private enemyLaunch() {
    const b = this.body, near = this.fx.host.targets().filter((t) => circleHits(t.collider, b.x, b.y, 9));
    const t = near.length ? pick(near).node : null;
    if (t && !terrainBetween(this.fx.host.world, b, t) && Math.random() < 0.5) {
      this.jumpSound(1.2, 1.35);
      const a = Math.atan2(t.y + 1 - b.y, t.x - b.x);
      b.vx = 22 * Math.cos(a);
      b.vy = 22 * Math.sin(a);
      this.go("Jump Air");
    } else this.jumpOrRun();
  }
  private jumpOrRun() {
    if (Math.random() < 0.5) this.runDir();
    else this.go("Jump?");
  }

  update(dt: number) {
    const b = this.body, h = this.hero.body;
    this.flash.update(dt);
    this.t += dt;
    this.frames++;
    // "Warp To Hero"
    if ((this.warpWait -= dt) <= 0) {
      this.warpWait = range(1, 1.3);
      if (Math.hypot(h.x - b.x, h.y - b.y) > 15 && this.state !== "Warp Out Anim") {
        this.leave.emit(true);
        this.go("Warp Out Anim");
      }
    }
    switch (this.state) {
      case "Spawn": this.go("Spawn Air"); break;
      case "Spawn Air": if (this.grounded) this.go("Land"); break;
      case "Land": if (!this.anim.playing) this.runDir(); break;
      case "Run":
        b.vx = this.runSpeed;
        this.face.face(b.vx, this.anim, "TurnToRun", 0, dt);
        if (this.t >= this.wait) this.enemyLaunch();
        else if (this.frames % 3 === 1) {
          if (this.ray(1, 0, 0.6)) this.go("Climb R");
          else if (this.ray(-1, 0, 0.6)) this.go("Climb L");
        }
        break;
      case "Jump?": if (this.ray(0, -1, 0.75)) this.go("Jump Launch"); break;
      case "Jump Launch": case "Jump L": case "Jump R": this.go("Jump Air"); break;
      case "Jump Air":
        this.face.face(b.vx, this.anim, "TurnToRun", 0, dt);
        if (this.grounded) this.runDir();
        break;
      case "Wall Frame": this.jumpOrRun(); break;
      case "Climb R": case "Climb L": {
        const r = this.state === "Climb R" ? 1 : -1;
        b.vx = 0;
        b.vy = 8;
        // over the top: on toward the wall's side; ceiling: back off it
        if (!this.ray(r, 0, 0.6, -0.375)) this.fromWall(r > 0 ? "Jump R" : "Jump L");
        else if (this.frames % 2 === 1 && this.ray(0, 1, 0.6)) this.fromWall(r > 0 ? "Jump L" : "Jump R");
        break;
      }
      case "Warp Out Anim":
        if (!this.anim.playing) {
          this.leave.emit(false);
          b.x = b.prevX = h.x;
          b.y = b.prevY = h.y;
          b.vx = 0;
          b.vy = 4;
          this.anim.play("Launch");
          this.go("Spawn Air");
        }
        break;
    }
    if (this.attacking) return;
    if (this.attackWait > 0) this.attackWait -= dt;
  }

  private fromWall(s: "Jump L" | "Jump R") {
    this.anim.play("ClimbToRun");
    this.go(s);
  }

  fixedUpdate() {
    const b = this.body;
    if (this.state === "Run") b.vx = this.runSpeed;
    else if (this.state === "Climb R" || this.state === "Climb L") { b.vx = 0; b.vy = 8; }
    const { enter, stay } = b.step(this.fx.host.world, FIXED_DT);
    if ([...enter, ...stay].some((c) => c.normal.y > 0.5)) this.grounded = true;
    if (!this.attacking && this.attackWait <= 0) this.detect();
  }

  /** Enemy Damager "Attack": OnTriggerStay with an enemy. */
  private detect() {
    const b = this.body, cy = b.y + 0.0656;
    const box = { name: "Enemy Damager", layer: 15, box: { x0: b.x - 0.56, x1: b.x + 0.56, y0: cy - 0.44065, y1: cy + 0.44065 } };
    const poly = colliderPoly(box);
    const t = this.fx.host.targets().find((e) => polyOverlapsPoly(colliderPoly(e.collider), poly));
    if (!t) return;
    if (!isInvincible(t.node)) {
      if (this.hero.playerData.equipped(3)) this.hero.AddMPCharge(3);
      this.fx.host.sound("enemy_damage_over_time", { at: { x: b.x, y: b.y } });
      directDamage(t.node, 3);
    }
    this.attacking = true;
    this.attackAnim.playFromFrame("Attack", 0);
    this.fx.host.sound(`spider_buddy_sword_${1 + Math.floor(Math.random() * 4)}`, { at: this.at });
  }

  lateUpdate(dt: number) {
    this.anim.update(dt);
    if (!this.attacking) return;
    this.attackAnim.update(dt);
    if (!this.attackAnim.playing) {
      this.attacking = false;
      this.attackWait = range(0.5, 1);
    }
  }
  drawables(alpha: number) {
    return [this.sprite(this.attacking ? this.attackAnim : this.anim, this.z, alpha, this.face.sx, 1)];
  }
}

// ------------------------------------------------------------------------------------------ Dreamshield

interface EnemyBullet { OrbitShieldHit(from: Vec2): void }

export class OrbitShield extends CharmObject {
  private angle = 0; // (spawned without a rotation: the prefab's 90° is overwritten)
  focusing = false;
  private state: "Idle" | "Pulsing" | "Break" | "Reform" = "Idle";
  private t = 0;
  private wide = false;
  private readonly inside = new Set<unknown>();
  private readonly anim: SpriteAnimator;
  private blockT = 0;
  private readonly scale: number;
  private orbitSound: SoundHandle | null = null;

  constructor(fx: CharmEffects, lib: SpriteLibrary) {
    super(fx, fx.hero.body.x, fx.hero.body.y - 0.5, { x: 0, y: 0 }, { x: 1, y: 1 }, 0);
    this.scale = fx.hero.playerData.equipped(30) ? 1.15 : 1;
    this.anim = new SpriteAnimator(lib, "Form");
    this.handle = fx.host.sound("dreamshield_loop", { at: this.shieldAt, loop: true });
    fx.particles.spawn("Orbit Shield", () => ({ x: this.body.x, y: this.body.y, z: 0, rot: this.angle }));
  }

  private get shieldAt() {
    const s = this;
    return { get x() { return s.pos().x; }, get y() { return s.pos().y; }, z: 0 };
  }
  private pos(x = 2.78, y = -0.06): Vec2 {
    const a = this.angle * DEG, c = Math.cos(a), s = Math.sin(a);
    return { x: this.body.x + x * c - y * s, y: this.body.y + x * s + y * c };
  }

  setFocus(on: boolean) {
    if (on === this.focusing) return;
    this.focusing = on;
    this.orbitSound?.stop();
    this.orbitSound = on ? this.fx.host.sound("dreamshield_loop", { at: this.at, loop: true, volume: 0.6, pitch: 1.3 }) : null;
  }

  /** HeroController.Attack → SLASH */
  slash() {
    if (this.state !== "Idle") return;
    this.state = "Pulsing";
    this.wide = true;
    this.anim.playFromFrame("Pulse", 0);
    this.fx.host.sound("dreamshield_attack", { at: this.pos(), pitch: range(0.8, 1.2) });
  }

  update(dt: number) {
    this.angle = (this.angle + (this.focusing ? 300 : 110) * dt) % 360;
    this.t += dt;
    if (this.blockT > 0) this.blockT -= dt;
    if (this.state === "Break" && this.t >= 2) {
      this.state = "Reform";
      this.anim.playFromFrame("Reform", 0);
      if (this.handle?.gain) this.handle.gain.value = 1;
      if (this.handle?.rate) this.handle.rate.value = 1;
      this.fx.host.sound("soul_pickup_1", { at: this.pos() });
    }
  }

  lateUpdate(dt: number) {
    const b = this.body, h = this.hero.body;
    b.x = b.prevX = h.x;
    b.y = b.prevY = h.y - 0.5;
    this.anim.update(dt);
    if (this.anim.playing) return;
    if (this.state === "Reform" || this.state === "Pulsing") {
      this.state = "Idle";
      this.wide = false;
      this.anim.play("Idle");
    }
  }

  poly(): Vec2[] {
    // BoxCollider2D (0.8 or, pulsing, 1.9 × 2.7) on the shield, whose local x scale is −1
    const w = this.wide ? 1.9 : 0.8, ox = this.wide ? -0.63 : -0.07, k = this.scale;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => this.pos(2.78 - k * (ox + (i * w) / 2), -0.06 + k * 1.35 * j));
  }

  /** After physics: OnTriggerEnter2D. */
  fixedUpdate() {
    if (this.state === "Break" || this.state === "Reform") {
      this.inside.clear();
      return;
    }
    const poly = this.poly(), b = bounds(poly);
    const overlaps = (c: Collider) => c.box.x0 < b.x1 && c.box.x1 > b.x0 && c.box.y0 < b.y1 && c.box.y1 > b.y0 && polyOverlapsPoly(colliderPoly(c), poly);
    const now = new Set<unknown>();
    let hit: TargetNode | null = null;
    for (const { collider, node } of this.fx.host.targets()) {
      if (!overlaps(collider)) continue;
      now.add(node);
      if (!this.inside.has(node)) hit ??= node;
    }
    for (const c of this.fx.host.projectiles()) {
      if (!overlaps(c)) continue;
      const k = c.owner ?? c;
      now.add(k);
      if (this.inside.has(k)) continue;
      // Shield Hit: layer 17 has no block effect; while pulsing Pulse Block plays an AudioSource without a one-shot
      if (this.state === "Idle" && c.layer !== Layer.HERO_ATTACK && this.blockT <= 0) {
        this.anim.playFromFrame("Block", 0);
        this.fx.host.sound("sword_hit_reject", { at: this.pos() });
        this.blockT = 0.25;
      }
      const owner = c.owner as (TargetNode & { sendEvent(n: string): void; components?: Map<string, unknown> }) | undefined;
      if (typeof owner?.sendEvent === "function") {
        owner.sendEvent("ORBIT SHIELD"); // False Knight's barrels break on it
        owner.parent?.sendEvent("ORBIT SHIELD");
        if (this.state === "Idle") (owner.components?.get("EnemyBullet") as EnemyBullet | undefined)?.OrbitShieldHit(this.pos()); // (Pulse Block doesn't)
      }
    }
    this.inside.clear();
    for (const k of now) this.inside.add(k);
    if (!hit) return;
    this.wide = false;
    if (isInvincible(hit) || isInvincible(hit.parent)) this.fx.host.sound("sword_hit_reject", { at: this.pos() });
    else {
      this.fx.host.sound("dream_damage", { at: this.pos() });
      directDamage(hit, this.hero.playerData.nailDamage);
    }
    this.state = "Break";
    this.t = 0;
    this.anim.play("Enemy Hit");
    if (this.handle?.gain) this.handle.gain.value = 0.75;
    if (this.handle?.rate) this.handle.rate.value = 0.75;
  }

  stop() {
    super.stop();
    this.setFocus(false);
  }

  drawables(): Drawable[] {
    const z = -0.0121, lib = this.anim.lib;
    return [{
      sortLayer: 0, order: 0, z,
      draw: (v) => {
        v.setDepth(z);
        const p = this.pos();
        lib.draw(v.ctx, this.anim.spriteFrame, p.x, p.y, -this.scale, this.scale, 1, undefined, this.angle * DEG);
      },
    }];
  }
}

// ------------------------------------------------------------------------------------------ Flukenest

/** Splat child ("Death" clip) left where a fluke burst. */
class Splat {
  readonly anim: SpriteAnimator;
  constructor(lib: SpriteLibrary, readonly scale: number, readonly color?: [number, number, number]) {
    this.anim = new SpriteAnimator(lib);
    this.anim.playFromFrame("Death", 0);
  }
}

/** Spell Fluke (Vengeful Spirit) / Spell Fluke Black (Shade Soul). */
export class Fluke extends CharmObject {
  private readonly anim: SpriteAnimator;
  private readonly size: number;
  private readonly damage: number;
  private life = range(2, 3);
  private bounced = false;
  private burst = -1;
  private splat: Splat | null = null;
  private readonly bounce: Bounce;
  private readonly inside = new Set<unknown>();

  constructor(fx: CharmEffects, lib: SpriteLibrary, x: number, y: number, speed: number, angle: number, private black: boolean) {
    super(fx, x, y, { x: 0, y: 0 }, { x: 1, y: 1 }, 0.7);
    const shaman = fx.hero.playerData.equipped(19);
    this.size = shaman ? range(0.9, 1.2) : range(0.7, 0.9);
    this.damage = shaman ? 5 : 4;
    this.body.setRigidShapes([{ kind: "poly", v: this.local(), friction: 0.2 }]);
    this.body.vx = speed * Math.cos(angle * DEG);
    this.body.vy = speed * Math.sin(angle * DEG);
    this.body.rigid!.angle = angle * DEG;
    this.anim = new SpriteAnimator(lib, black ? "Air Black" : "Air");
    this.flash.play("flashArmoured");
    this.bounce = new Bounce(this.body, 1);
  }

  private local(): Vec2[] {
    const k = this.size;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({ x: k * (-0.0205 + 0.51425 * i), y: k * (-0.0469 + 0.2056 * j) }));
  }
  private poly(): Vec2[] {
    const b = this.body, c = Math.cos(b.rigid!.angle), s = Math.sin(b.rigid!.angle);
    return this.local().map((p) => ({ x: b.x + p.x * c - p.y * s, y: b.y + p.x * s + p.y * c }));
  }

  update(dt: number) {
    this.flash.update(dt);
    if (this.burst >= 0) {
      if ((this.burst -= dt) <= 0) this.done = true;
      return;
    }
    const b = this.body;
    if (!this.bounced) b.rigid!.angle = Math.atan2(b.vy, b.vx);
    if ((this.life -= dt) <= 0) this.pop();
  }

  fixedUpdate() {
    if (this.burst >= 0) return;
    const b = this.body;
    this.bounce.fixedUpdate();
    for (const c of b.step(this.fx.host.world, FIXED_DT).enter) {
      if (!this.bounce.enter(c)) continue;
      if (1 + Math.floor(Math.random() * 99) <= 80) this.fx.host.sound(`hero_fluke_bounce_${1 + Math.floor(Math.random() * 11)}`, { at: this.at });
      this.bounced = true;
      b.vx = range(-5, 5);
      b.vy = Math.min(range(20, 25), Math.max(range(7.3, 15), b.vy));
      this.anim.play(this.black ? "Flop Black" : "Flop");
      b.rigid!.angle = 0;
    }
    // Damager: OnTriggerEnter2D with an enemy
    const poly = this.poly();
    for (const t of this.fx.host.targets()) {
      const on = polyOverlapsPoly(colliderPoly(t.collider), poly);
      if (!on) this.inside.delete(t.node);
      else if (!this.inside.has(t.node)) {
        this.inside.add(t.node);
        this.doDamage(t.node);
        if (this.burst >= 0) return;
      }
    }
  }

  /** DoDamage: up to two parents, until one with a live HealthManager. An invincible enemy is ignored. */
  private doDamage(node: TargetNode) {
    let n: TargetNode | null = node;
    for (let i = 0; i < 3 && n; i++, n = n.parent) {
      const hm = n.health;
      if (hm && isInvincible(n)) {
        if (i === 0) return;
        break;
      }
      let dealt = false;
      if (hm && !hm.isDead) {
        dealt = true;
        hm.SubtractHealth(this.damage);
        if (hm.hp <= 0) hm.Die(0, AttackTypes.Generic, false);
      }
      n.flash.play("flashShadowRecharge");
      n.sendEvent("TOOK DAMAGE");
      if (dealt) break;
    }
    this.pop();
  }

  private pop() {
    if (this.burst >= 0) return;
    this.burst = 1;
    this.body.vx = this.body.vy = 0;
    const lib = this.fx.art.libs.splat;
    if (lib) this.splat = new Splat(lib, 1.4613 * this.size, [0, 0, 0]);
    this.fx.host.sound(pick(["dung_hatchling_sleep_plop_1", "dung_hatchling_sleep_plop_2", "dung_hatchling_emerge"]), { at: { x: this.body.x, y: this.body.y } });
  }

  lateUpdate(dt: number) {
    this.anim.update(dt);
    this.splat?.anim.update(dt);
  }
  drawables(alpha: number) {
    const rot = this.body.rigid!.angle / DEG;
    if (this.burst < 0) return [this.sprite(this.anim, 0, alpha, this.size, this.size, rot)];
    const s = this.splat;
    return s?.anim.playing ? [this.sprite(s.anim, 0, 1, s.scale, s.scale, rot, s.color)] : [];
  }
}

const DUNG_FLUKE: Vec2[] = [
  { x: -1.1279, y: 0.3064 }, { x: -0.0328, y: 1.0228 }, { x: 1.2357, y: 0.7542 }, { x: 1.6639, y: 0.3371 }, { x: 1.8183, y: -0.2773 },
  { x: 1.5821, y: -0.8203 }, { x: 1.0913, y: -1.1102 }, { x: -0.3752, y: -1.1102 }, { x: -1.3626, y: -0.443 },
];

/** Spell Fluke Dung Lv1 / Lv2 (Flukenest + Defender's Crest). */
export class DungFluke extends CharmObject {
  private readonly anim: SpriteAnimator;
  private state: "Air" | "Spaz" | "Blow" = "Air";
  private t = 0;
  private steps = 0;
  private readonly k: number;
  private splat: Splat | null = null;
  private readonly bounce: Bounce;
  private readonly pt: ParticleGroup;

  constructor(fx: CharmEffects, lib: SpriteLibrary, x: number, y: number, private dir: 1 | -1, private prefab: string) {
    super(fx, x, y, { x: 0, y: 0 }, { x: 1, y: 1 }, 0.5);
    this.k = fx.hero.playerData.equipped(19) ? 1.1 : 1;
    const b = this.body, a = (dir > 0 ? range(30, 40) : range(140, 150)) * DEG;
    const pts = DUNG_FLUKE.map((p) => ({ x: p.x * this.k * dir, y: p.y * this.k }));
    b.setRigidShapes([{ kind: "poly", v: dir > 0 ? pts : pts.reverse(), friction: 0 }]);
    b.vx = 15 * Math.cos(a);
    b.vy = 15 * Math.sin(a);
    b.rigid!.angle = 26 * dir * DEG;
    b.rigid!.w = -100 * dir * DEG;
    this.anim = new SpriteAnimator(lib, "Dung Air");
    this.bounce = new Bounce(b, 0.8);
    this.handle = fx.host.sound("Flukeman_aggressive_loop", { at: this.at, loop: true });
    this.pt = fx.particles.spawn(prefab, () => ({ x: b.x, y: b.y, z: 0, rot: b.rigid!.angle / DEG, sx: this.k * dir, sy: this.k }), {
      only: (n) => n === "Pt Antic", manual: true,
    });
  }

  private point(x: number, y: number): Vec2 {
    const b = this.body, c = Math.cos(b.rigid!.angle), s = Math.sin(b.rigid!.angle), px = x * this.k * this.dir, py = y * this.k;
    return { x: b.x + px * c - py * s, y: b.y + px * s + py * c };
  }

  update(dt: number) {
    this.t += dt;
    if (this.state === "Air" && this.t >= 1) {
      this.state = "Spaz";
      this.t = 0;
      this.anim.play("Dung Antic");
      this.pt.emit(true);
    } else if (this.state === "Spaz" && this.t >= 1) this.blow();
    else if (this.state === "Blow" && this.t >= 3) this.done = true;
  }

  fixedUpdate() {
    if (this.state === "Blow") return;
    const { world } = this.fx.host;
    this.bounce.fixedUpdate();
    for (const c of this.body.step(world, FIXED_DT).enter) {
      if (this.bounce.enter(c)) this.fx.host.sound("bounce_shroom", { at: this.at, pitch: range(0.75, 1.25) });
    }
    // Terrain Killer: thrown straight into a wall
    if (++this.steps <= 2 && touchesTerrain(world, [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => this.point(1.1357 + 1.1265 * i, -0.1926 + 0.85715 * j)))) {
      this.blow();
      return;
    }
    const d = this.point(0.23, -0.15);
    if (this.fx.host.targets().some((t) => circleHits(t.collider, d.x, d.y, 1.07 * this.k))) {
      this.contact = true; // the Damager lands in the same physics step
    }
  }

  private contact = false;

  hits(): SpellHitEvent[] {
    if (!this.contact || this.state === "Blow") return [];
    const d = this.point(0.3, -0.15), b = this.body;
    const hit: SpellHitEvent = {
      poly: circlePoly(d.x, d.y, 0.5 * 2.7447 * this.k), damage: 3, direction: 0, attackType: AttackTypes.Generic, magnitude: 0, source: { x: b.x, y: b.y },
    };
    this.blow();
    return [hit];
  }

  private blow() {
    const b = this.body;
    this.state = "Blow";
    this.t = 0;
    b.vx = b.vy = 0;
    this.stop();
    this.pt.emit(false);
    this.pt.destroyed = true;
    this.fx.host.sound("explosion_4_wet_original", { at: { x: b.x, y: b.y } });
    this.fx.host.shake("AverageShake");
    const lib = this.fx.art.libs.splat;
    if (lib) this.splat = new Splat(lib, 1.4613 * this.k);
    this.fx.cloud({
      x: b.x, y: b.y, r: 6.06 * this.k, interval: this.k > 1 ? 0.075 : 0.1, type: "Spore", on: 0.2, off: 2.4, life: 3,
      lines: [0.6691, 0.4845, 0], fixedLines: { count: 7, step: 60, sx: 1.5, sy: 1 }, particles: { key: this.prefab, path: "Knight Dung Cloud", scale: this.k },
    });
  }

  lateUpdate(dt: number) {
    this.anim.update(dt);
    this.splat?.anim.update(dt);
  }
  drawables(alpha: number) {
    const rot = this.body.rigid!.angle / DEG;
    if (this.state !== "Blow") return [this.sprite(this.anim, 0, alpha, this.k * this.dir, this.k, rot)];
    const s = this.splat;
    return s?.anim.playing ? [this.sprite(s.anim, -0.001, 1, s.scale * this.dir, s.scale, rot)] : [];
  }
}
