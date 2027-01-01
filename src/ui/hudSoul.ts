// The Soul Orb part of the HUD (Hud Canvas/Soul Orb): "Soul Orb Control", "Liquid Control", "Eyes Control", the four
// vessels ("vessel_orb", "vessel_size", "Vessel Drain") and the frame's "Load Animation". The state machine only
// reads HeroController's soul events; nothing here affects the fight. HUD-camera units, +y up.
import { World } from "../engine/physics";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { Fight } from "../game/fight";
import { CharmParticles, type ParticleGroup } from "../hero/charmParticles";
import type { ParticleLib } from "../render/particles";

export const SOUL_TREE = "resources.assets:5361";
const ORIGIN = { x: -11.7, y: 5.7 };
const BOTTOM = -0.59, PER_MP = 0.0171;
const CANT_HEAL = 0.4314;
const FOCUS_MP = 33;

const outSine = (t: number) => Math.sin((Math.min(1, t) * Math.PI) / 2);

/** A value easing to a target. */
class Tween {
  private from: number;
  private to: number;
  private t = 1;
  private time = 1;
  private sine = false;
  constructor(public value: number) {
    this.from = this.to = value;
  }
  start(to: number, time: number, sine: boolean) {
    Object.assign(this, { from: this.value, to, time, sine, t: 0 });
  }
  set(v: number) {
    this.value = this.to = v;
    this.t = 1;
  }
  get done() {
    return this.t >= 1;
  }
  update(dt: number) {
    if (this.t >= 1) return;
    this.t = Math.min(1, this.t + dt / this.time);
    this.value = this.from + (this.to - this.from) * (this.sine ? outSine(this.t) : this.t);
  }
}

/** Vessel n (0–3): holds 33 reserve soul from `empty` to `full`. */
export class Vessel {
  state = "Load";
  wait: number;
  readonly anim: SpriteAnimator;
  readonly size: Tween;
  private small: boolean;
  /** "Flash" child: alpha 0.7059 → 0 in 0.15 s. */
  readonly flash = new Tween(0);
  readonly empty: number;
  readonly full: number;

  constructor(n: number, private lib: SpriteLibrary, private max: number, reserve: number) {
    this.empty = n * 33;
    this.full = this.empty + 33;
    this.wait = 2 + 0.2 * n;
    this.anim = new SpriteAnimator(lib);
    this.small = this.isSmall(reserve);
    this.size = new Tween(this.small ? 0.75 : 1);
  }

  get visible() {
    return this.state !== "Load";
  }

  private isSmall(r: number) {
    // Max Inclusive?: the last vessel the Knight owns stays large when it is full
    return r < this.empty || r >= this.full + (this.max === this.full ? 1 : 0);
  }

  private go(state: string, clip: string) {
    this.state = state;
    if (this.lib.clips.has(clip) && this.anim.currentClip?.name !== clip) this.anim.playFromFrame(clip, 0); // doNotResetCurrentClip
  }

  private check(r: number, up: boolean) {
    const small = this.isSmall(r);
    if (small !== this.small) {
      this.small = small;
      this.size.start(small ? 0.75 : 1, 0.75, true);
    }
    const dir = up ? "Up" : "Down", k = r - this.empty;
    if (r >= this.full) this.go(`${dir} To Full`, up ? "V_UpToFull" : "V_Full");
    else if (k >= 24) this.go(`${dir} To 3Quarter`, `V_${dir}To3Quarter`);
    else if (k >= 16) this.go(`${dir} To Half`, `V_${dir}ToHalf`);
    else if (k >= 8) this.go(`${dir} To Quarter`, `V_${dir}ToQuarter`);
    else if (up) this.go("Empty", "V_Empty");
    else this.go("Down To Empty", "V_DownToEmpty");
  }

  event(e: "up" | "down" | "zero", r: number) {
    if (this.state === "Load" || this.state === "New") return;
    if (e === "zero") {
      this.anim.playFromFrame("V_Empty", 0);
      this.check(r, false);
    } else if (e === "down") this.check(r, false);
    else if (this.state !== "Down To Full") {
      if (this.state !== "Empty" && r >= this.empty && r <= this.full) {
        this.flash.set(0.7059);
        this.flash.start(0, 0.15, true);
      }
      this.check(r, true);
    }
  }

  update(dt: number) {
    if (this.state === "Load") {
      if ((this.wait -= dt) <= 0) {
        this.state = "New";
        this.anim.playFromFrame("V_New", 0);
      }
      return;
    }
    this.anim.update(dt);
    if (this.state === "New" && !this.anim.playing) this.go("Empty", "V_Empty");
    this.size.update(dt);
    this.flash.update(dt);
  }
}

interface Pic { img: CanvasImageSource | null; w: number; h: number; ppu: number }
export interface SoulArt {
  liquidLib: SpriteLibrary | null;
  mask?: Pic; eyes?: Pic; glow?: Pic; pulse?: Pic; white?: Pic;
  vessels: { pos: [number, number]; scale: [number, number] }[];
  maskRect: { cx: number; cy: number; w: number; h: number };
}

export class HudSoul {
  // Soul Orb Control
  state: "Idle" | "MP Lose" = "Idle";
  /** Liquid local y; −10 while (almost) empty. */
  readonly liquidY = new Tween(-10);
  readonly tint = new Tween(CANT_HEAL);
  readonly eyesAlpha = new Tween(0);
  readonly eyesY = new Tween(0.4);
  readonly flash = new Tween(0);
  full = false;
  private pulseT = 0;
  private canFocusAnim = false;
  private eyesOver = false;
  private canHeal: boolean | null = null;
  readonly vessels: Vessel[] = [];
  private readonly frame: SpriteAnimator;
  private frameWait = 1.75;
  private readonly liquid: SpriteAnimator | null = null;
  private readonly burst: SpriteAnimator;
  private readonly particles: CharmParticles;
  private readonly pt = new Map<string, ParticleGroup>();
  private draining = 0;
  private scratch: HTMLCanvasElement | null = null;

  constructor(private lib: SpriteLibrary, particles: ParticleLib | null, private art: SoulArt, private f: Fight) {
    const pd = f.hero.playerData;
    this.particles = new CharmParticles(particles, new World());
    this.frame = new SpriteAnimator(lib);
    this.burst = new SpriteAnimator(lib);
    if (art.liquidLib) this.liquid = new SpriteAnimator(art.liquidLib, "Idle");
    for (let i = 0; i < Math.round(pd.MPReserveMax / 33); i++) this.vessels.push(new Vessel(i, lib, pd.MPReserveMax, pd.MPReserve));
    f.hero.soulEvents.length = 0;
    this.canFocusAnim = pd.MPCharge >= FOCUS_MP; // Already Can Heal?
    this.placeLiquid();
    this.checkCanHeal();
  }

  private get mp() {
    return this.f.hero.playerData.MPCharge;
  }

  private placeLiquid() {
    this.liquidY.set(this.mp <= 1 ? -10 : BOTTOM + this.mp * PER_MP);
  }

  // ---------------------------------------------------------------- events

  private event(e: string) {
    const pd = this.f.hero.playerData;
    if (e === "MP RESERVE UP" || e === "MP RESERVE DOWN" || e === "MP RESERVE ZERO") {
      for (const v of this.vessels) v.event(e === "MP RESERVE UP" ? "up" : e === "MP RESERVE DOWN" ? "down" : "zero", pd.MPReserve);
      return;
    }
    if (e === "MP LOSE") return this.lose(); // (also during MP Lose)
    if (this.state !== "Idle") return; // MP Lose hears nothing else
    if (e === "MP DRAIN") {
      this.full = false;
      this.placeLiquid();
      this.checkCanHeal();
    } else this.gain(e);
  }

  /** MP GAIN → Orb Flash? → MP Gain; MP GAIN SPA → MP Gain; MP SET: silent. */
  private gain(e: string) {
    const { MPCharge, maxMP } = this.f.hero.playerData, set = e === "MP SET";
    if (e === "MP GAIN" && MPCharge < maxMP) {
      this.flash.set(0.7059);
      this.flash.start(0, 0.15, true);
    }
    this.liquidY.set(BOTTOM + MPCharge * PER_MP);
    if (MPCharge >= maxMP && !this.full) {
      this.full = true;
      this.pulseT = 0;
      if (!set) this.burst.playFromFrame("Soul Burst", 0);
    }
    this.checkCanHeal(set);
  }

  private lose() {
    this.eyes(this.mp >= 50); // Check Eyes 2
    this.state = "MP Lose";
    this.liquid?.playFromFrame("Shrink", 0);
    this.full = false;
    this.liquidY.start(BOTTOM + this.mp * PER_MP, 0.5, true);
  }

  private checkCanHeal(silent = false) {
    const can = this.mp >= FOCUS_MP;
    if (can !== this.canHeal) {
      // Liquid Control
      if (this.canHeal === null) this.tint.set(can ? 1 : CANT_HEAL);
      else this.tint.start(can ? 1 : CANT_HEAL, 0.2, false);
      this.canHeal = can;
    }
    if (!can) this.canFocusAnim = false;
    else if (!this.canFocusAnim && !silent) {
      this.canFocusAnim = true;
      const h = this.f.hero;
      this.system("Can Heal Particles").emit(true);
      h.env.sfx("focus_ready");
      h.fx?.attach("Soul Burst", h.drawn, { scale: [2, 2], rot: Math.random() * 360, life: 0.5 });
      h.flash.play("flashFocusGet");
    }
    this.eyes(this.mp >= 50);
  }

  private eyes(over: boolean) {
    if (over === this.eyesOver) return;
    this.eyesOver = over;
    this.eyesAlpha.start(over ? 1 : 0, over ? 0.8 : 0.2, !over);
    this.eyesY.start(over ? 1 : 0.4, over ? 0.5 : 0.2, true);
  }

  private system(name: string): ParticleGroup {
    let g = this.pt.get(name);
    if (!g) this.pt.set(name, (g = this.particles.spawn(SOUL_TREE, { ...ORIGIN, z: 0 }, { flat: true, manual: true, only: (n) => n === name })));
    return g;
  }

  // ---------------------------------------------------------------- loop

  update(dt: number) {
    const q = this.f.hero.soulEvents;
    for (const e of q) this.event(e);
    q.length = 0;
    if (this.frameWait > 0) {
      if ((this.frameWait -= dt) <= 0) this.frame.playFromFrame("HUD Frame", 0);
    } else {
      this.frame.update(dt);
      if (!this.frame.playing && this.frame.currentClip?.name === "HUD Frame") this.frame.play("HUD Frame Idle");
    }
    for (const t of [this.liquidY, this.tint, this.eyesAlpha, this.eyesY, this.flash]) t.update(dt);
    if (this.state === "MP Lose" && this.liquidY.done) {
      this.state = "Idle"; // Check MP
      if (this.mp <= 1) this.liquidY.set(-10);
      this.checkCanHeal();
    }
    this.liquid?.update(dt);
    if (this.burst.playing) this.burst.update(dt);
    if (this.full) this.pulseT += dt;
    for (const v of this.vessels) v.update(dt);
    // Vessel Drain: Particle Fill and the particles of the vessel that is being emptied
    const r = this.f.hero.playerData.MPReserve;
    const from = this.f.hero.vesselDraining && r > 0 ? (r < 34 ? 1 : r < 67 ? 2 : r < 100 ? 3 : 4) : 0;
    if (from !== this.draining) {
      if (this.draining) this.system(`Particle ${this.draining}`).setEmission(false);
      if (from) this.system(`Particle ${from}`).setEmission(true);
      if (!from !== !this.draining) this.system("Particle Fill").setEmission(from > 0);
      this.draining = from;
    }
    this.particles.update(dt);
  }

  get particleDrawables() {
    return this.particles.drawables();
  }

  /** `sx0`, `sy0`: screen position of HUD (0, 0); `ppu`: pixels per HUD unit. */
  draw(ctx: CanvasRenderingContext2D, sx0: number, sy0: number, ppu: number) {
    const world = () => ctx.setTransform(ppu, 0, 0, -ppu, sx0, sy0);
    world();
    const pic = (p: Pic | undefined, x: number, y: number, sx: number, sy: number, alpha: number) => {
      if (!p?.img || alpha <= 0) return;
      const w = (p.w / p.ppu) * sx, h = (p.h / p.ppu) * sy;
      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.translate(x, y);
      ctx.scale(1, -1);
      ctx.drawImage(p.img, -w / 2, -h / 2, w, h);
      ctx.restore();
    };
    this.vessels.forEach((v, i) => {
      const at = this.art.vessels[i]?.pos;
      if (!at || !v.visible) return;
      this.lib.draw(ctx, v.anim.spriteFrame, at[0], at[1], v.size.value, v.size.value);
    });
    if (this.frameWait <= 0) this.lib.draw(ctx, this.frame.spriteFrame, -11.58, 6.62);
    this.drawLiquid(ctx, sx0, sy0, ppu);
    world();
    pic(this.art.eyes, -12.4256, 5.9941, 1, this.eyesY.value, this.eyesAlpha.value);
    if (this.full) {
      pic(this.art.glow, -12.4218, 6.3508, 1.5824, 1.5824, 1);
      const p = this.pulseT % 1;
      pic(this.art.pulse, -12.4218, 6.3508, 1.5824, 1.5824, p < 0.5 ? p * 2 : 2 - p * 2);
    }
    if (this.burst.playing) this.lib.draw(ctx, this.burst.spriteFrame, -12.415, 6.1318, 2, 2);
    this.vessels.forEach((v, i) => {
      const at = this.art.vessels[i]?.pos;
      if (at) pic(this.art.white, at[0], at[1], 0.2694 * v.size.value, 0.2694 * v.size.value, v.flash.value);
    });
    pic(this.art.white, ORIGIN.x - 0.7, ORIGIN.y + 0.79, 0.83, 0.83, this.flash.value);
  }

  /** The liquid's tk2d animation, tinted and cut by the orb's alpha mask. */
  private drawLiquid(ctx: CanvasRenderingContext2D, sx0: number, sy0: number, ppu: number) {
    const mask = this.art.mask, r = this.art.maskRect;
    if (!this.liquid || !mask?.img || this.liquidY.value < -5) return;
    const W = Math.ceil(r.w * ppu), H = Math.ceil(r.h * ppu);
    const c = (this.scratch ??= document.createElement("canvas"));
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const s = c.getContext("2d")!, left = r.cx - r.w / 2, top = r.cy + r.h / 2;
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    s.globalCompositeOperation = "source-over";
    s.clearRect(0, 0, W, H);
    s.setTransform(ppu, 0, 0, -ppu, -left * ppu, top * ppu);
    const g = this.tint.value, y = 5.02 + this.liquidY.value; // SoulOrb_fill's world y
    this.liquid.lib.draw(s, this.liquid.spriteFrame, -12.3689, y, 1.4, 1.4);
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    if (g < 0.999) {
      s.globalCompositeOperation = "source-atop"; // colour × tint, its own alpha kept
      s.fillStyle = `rgba(0,0,0,${1 - g})`;
      s.fillRect(0, 0, W, H);
    }
    s.globalCompositeOperation = "destination-in";
    s.drawImage(mask.img, 0, 0, W, H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(c, sx0 + left * ppu, sy0 - top * ppu);
  }
}
