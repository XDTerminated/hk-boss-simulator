// The Health part of the HUD: masks (health_display / blue_health_display FSMs), Hiveblood's recovery, Baldur Shell's
// icon and the one-mask effects (Low Health FX), from Hud Canvas/Health. Positions are HUD-camera units, +y up.
import { Time } from "../engine/time";
import { World } from "../engine/physics";
import { SpriteFlash } from "../engine/spriteFlash";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { Fight } from "../game/fight";
import { CharmParticles, type ParticleGroup } from "../hero/charmParticles";
import type { ParticleLib } from "../render/particles";
import { type Drawable, View } from "../render/view";

/** Hud Canvas/Health */
const ORIGIN = { x: -0.52, y: -0.91 };
const maskX = (i: number) => ORIGIN.x - 10.32 + 0.94 * i;
const MASK_Y = ORIGIN.y + 7.7;
const MASK_SCALE = 0.7135;
const BLUE_Y = ORIGIN.y + 7.68;
const BLUE_SCALE = 0.75;
/** _GameCameras/HudCamera/…/Blocker HUD Icon */
const BLOCKER = { x: -12.43, y: 4.68 };

export const HEALTH_TREE = "resources.assets:5652";
export const HEALTH_PARTICLES = [HEALTH_TREE, "HP Up Particles", "HP Up Particles Hive", "HP Up Particles HiveB"];

interface Mask { state: "Load" | "Appear" | "Idle" | "Empty" | "Break" | "Refill"; anim: SpriteAnimator; wait: number }
interface BlueMask { breaking: boolean; appearing: boolean; anim: SpriteAnimator; i: number }

export interface HudSprite { img: HTMLImageElement; w: number; h: number; ppu: number; pivot?: number[] }

/** An orthographic view of the HUD for the world-space particle renderer. */
class HudView extends View {
  scale = 1;
  get ppu() { return this.scale; }
}

/** iTween easeInOutSine / easeInSine / spring, from a to b. */
const inOutSine = (a: number, b: number, t: number) => a - ((b - a) / 2) * (Math.cos(Math.PI * t) - 1);
const inSine = (a: number, b: number, t: number) => b - (b - a) * Math.cos((t * Math.PI) / 2);
function spring(a: number, b: number, t: number) {
  t = Math.min(1, Math.max(0, t));
  const v = (Math.sin(t * Math.PI * (0.2 + 2.5 * t * t * t)) * (1 - t) ** 2.2 + t) * (1 + 1.2 * (1 - t));
  return a + (b - a) * v;
}

export class HudHealth {
  private masks: Mask[] = [];
  private blues: BlueMask[] = [];
  private idle!: SpriteAnimator;
  private joni: SpriteAnimator | null = null;
  private blob: SpriteAnimator | null = null;
  private blobPhase = 0;
  private health = 0;
  private blue = 0;
  private started = false;
  private fury = false;
  private readonly furyFlash = new SpriteFlash();
  private furyPt: ParticleGroup | null = null;
  private blocker: SpriteAnimator | null = null;
  private blockerHits = 4;
  private blockerWait = 0;
  // Low Health FX
  private low = false;
  /** Every mask has appeared. */
  private loaded = false;
  private hurtPause = false;
  private lowPt: ParticleGroup | null = null;
  private light = 0;
  private vignette: { state: "Down" | "Up" | "Pulsing"; from: number; scale: number; t: number; alpha: number } = { state: "Down", from: 5.9, scale: 5.9, t: 1, alpha: 0 };
  private shake = { t: 0, x: 0, y: 0 };
  private heals = 0;
  private particles: CharmParticles;
  private readonly view: HudView;

  constructor(private lib: SpriteLibrary, particles: ParticleLib | null, private art: { vignette?: HudSprite; light?: HudSprite }, private f: Fight) {
    this.view = new HudView(null as unknown as CanvasRenderingContext2D);
    this.particles = new CharmParticles(particles, new World());
    const pd = f.hero.playerData;
    this.idle = this.clip(this.hive ? "Hive Health Idle" : "Health Idle");
    for (let i = 0; i < pd.maxHealth; i++) this.masks.push({ state: "Load", anim: this.clip("Health Break"), wait: 2.5 + 0.2 * (i + 1) });
    if (pd.equipped(27)) this.joni = this.clip(this.hive ? "Hive Health Idle B" : "Blue Idle");
    this.health = pd.health;
    this.heals = f.hero.healSerial;
    this.blockerHits = pd.blockerHits;
    this.blockerWait = 0.5; // Pause 0.25 s + Icon Pause 0.25 s
  }

  private get hive() { return this.f.hero.playerData.equipped(29); }
  private clip(name: string, random = false) {
    const a = new SpriteAnimator(this.lib);
    a.playFromFrame(name, random ? Math.floor(Math.random() * 27) : 0);
    return a;
  }

  private particlesAt(key: string, x: number, y: number) {
    this.particles.spawn(key, { x, y, z: 0, sx: MASK_SCALE, sy: MASK_SCALE }, { flat: true }).destroyed = true;
  }

  private syncBlue(n: number) {
    const joniHive = this.hive && this.f.hero.playerData.equipped(27);
    const first = this.f.hero.playerData.maxHealth;
    const live = this.blues.filter((b) => !b.breaking);
    for (const b of live.slice(n)) {
      b.breaking = true;
      b.anim.playFromFrame(joniHive ? "Hive Health Break B" : "Blue Break", 0);
    }
    for (let i = live.length; i < n; i++) {
      const healed = this.started;
      const a = this.clip(joniHive ? (healed ? "Hive Health Refill B" : "Hive Health Appear B") : "Blue Appear");
      this.blues.push({ breaking: false, appearing: !joniHive || !healed, anim: a, i: first + i });
      if (healed) this.particlesAt("HP Up Particles HiveB", maskX(first + i), BLUE_Y);
    }
    this.blue = n;
    this.started = true;
  }

  private setLow(on: boolean) {
    if (on === this.low) return;
    this.low = on;
    this.f.hero.charms?.lowHealth(on);
    const v = this.vignette;
    if (on) {
      Object.assign(v, { state: "Up", from: v.scale, t: 0 });
      this.lowPt ??= this.particles.spawn(HEALTH_TREE, { ...ORIGIN, z: 0 }, { flat: true, manual: true, only: (n) => n === "Low Health Particles" });
      this.shake.t = 0;
    } else if (v.state !== "Down") Object.assign(v, { state: "Down", from: v.scale, t: 0 });
    for (const s of this.lowPt?.systems.values() ?? []) s.rate = 40;
    this.lowPt?.emit(on);
  }

  private update(dt: number) {
    const h = this.f.hero, pd = h.playerData;
    // masks: HERO DAMAGED → Pause (NextFrameEvent) → Check; healing shows at once
    const hurt = pd.health < this.health || (this.loaded && pd.healthBlue < this.blue);
    const wait = hurt && !this.hurtPause;
    this.hurtPause = wait;
    const health = wait && pd.health < this.health ? this.health : pd.health;
    const blue = wait && pd.healthBlue < this.blue ? this.blue : pd.healthBlue;
    if (health < this.health) {
      for (let i = Math.max(0, health); i < this.health && i < this.masks.length; i++) {
        if (this.masks[i].state === "Load") continue;
        this.masks[i].state = "Break";
        this.masks[i].anim.playFromFrame(this.hive ? "Hive Health Break" : "Health Break", 0);
      }
    } else if (health > this.health) {
      for (let i = this.health; i < health && i < this.masks.length; i++) {
        if (this.masks[i].state === "Load") continue;
        this.masks[i].state = "Refill";
        this.masks[i].anim.playFromFrame(this.hive ? "Hive Health Refill" : "Health Refill", 0);
        this.particlesAt(this.hive ? "HP Up Particles Hive" : "HP Up Particles", maskX(i), MASK_Y);
      }
    }
    this.health = health;
    // the lifeblood masks appear once the last mask has
    if (!this.loaded && this.masks.every((m) => m.state !== "Load" && m.state !== "Appear")) {
      this.loaded = true;
      this.syncBlue(blue);
    } else if (this.loaded && blue !== this.blue) this.syncBlue(blue);
    this.idle.update(dt);
    this.joni?.update(dt);
    for (const m of this.masks) {
      if (m.state === "Load") {
        // Load Anim Pause, then Health Appear
        if ((m.wait -= dt) > 0) continue;
        m.state = "Appear";
        m.anim.playFromFrame(this.hive ? "Hive Health Appear" : "Health Appear", 0);
      }
      if (m.state !== "Break" && m.state !== "Refill" && m.state !== "Appear") continue;
      m.anim.update(dt);
      if (!m.anim.playing) m.state = m.state === "Break" || (m.state === "Appear" && this.masks.indexOf(m) >= this.health) ? "Empty" : "Idle";
    }
    for (const b of this.blues) {
      b.anim.update(dt);
      if (!b.appearing || b.breaking || b.anim.playing) continue;
      b.appearing = false;
      b.anim.playFromFrame(this.hive && pd.equipped(27) ? "Hive Health Idle B" : "Blue Idle", Math.floor(Math.random() * 27));
    }
    this.blues = this.blues.filter((b) => !b.breaking || b.anim.playing);
    // Hive Health Regen
    const c = h.charms, hv = c && (c.hive.phase ? c.hive : c.hiveBlue);
    if ((hv?.phase ?? 0) !== this.blobPhase) {
      this.blobPhase = hv?.phase ?? 0;
      this.blob = this.blobPhase ? this.clip(`Hive Health Recover${this.blobPhase}${hv === c?.hiveBlue ? " B" : ""}`) : null;
    }
    this.blob?.update(dt);
    // Fury Effects on mask 1
    if (h.furyActive !== this.fury) {
      this.fury = h.furyActive;
      if (this.fury) this.furyFlash.play("FlashingFury");
      else this.furyFlash.cancel();
      this.furyPt ??= this.particles.spawn(HEALTH_TREE, { ...ORIGIN, z: 0 }, { flat: true, manual: true, only: (n) => n === "Fury Particle", path: "" });
      this.furyPt.emit(this.fury);
    }
    this.furyFlash.update(dt);
    // Low Health FX
    if (h.healSerial !== this.heals) {
      this.heals = h.healSerial;
      this.setLow(false);
    }
    if (hurt && !wait) this.setLow(pd.health === 1 && pd.healthBlue <= 0);
    this.updateLow(dt);
    this.updateBlocker(dt);
    this.particles.update(dt);
  }

  private updateLow(dt: number) {
    const v = this.vignette;
    v.t += dt;
    if (v.state === "Up") {
      v.scale = spring(v.from, 4, v.t);
      if (v.t >= 1) Object.assign(v, { state: "Pulsing", t: 0, scale: 4 });
    } else if (v.state === "Pulsing") {
      const p = v.t % 2;
      v.scale = inOutSine(4, 5.5, p < 1 ? p : 2 - p);
      if (v.t >= 7) Object.assign(v, { state: "Down", from: v.scale, t: 0 });
    } else v.scale = inSine(v.from, 6, Math.min(1, v.t));
    const step = (a: number, up: boolean, time: number) => Math.min(1, Math.max(0, a + (up ? dt : -dt) / time));
    v.alpha = step(v.alpha, v.state !== "Down", 0.5);
    this.light = step(this.light, this.low, 0.25);
    // iTweenShakePosition (0.075, 0.075) over 1 s, looping
    const s = this.shake;
    s.t = (s.t + dt) % 1;
    const k = this.low && dt > 0 ? 0.075 * (1 - s.t) : this.low ? null : 0;
    if (k !== null) {
      s.x = k * (Math.random() * 2 - 1);
      s.y = k * (Math.random() * 2 - 1);
    }
  }

  private updateBlocker(dt: number) {
    const lib = this.f.hero.charms?.art.libs.blocker, pd = this.f.hero.playerData;
    if (!lib || !pd.equipped(5)) return;
    if (this.blockerWait > 0) {
      if ((this.blockerWait -= dt) <= 0) {
        this.blocker = new SpriteAnimator(lib);
        this.blocker.playFromFrame("UI Appear", 0);
      }
      return;
    }
    if (pd.blockerHits < this.blockerHits) this.blocker?.playFromFrame(`UI Break ${Math.min(4, 4 - pd.blockerHits)}`, 0);
    this.blockerHits = pd.blockerHits;
    this.blocker?.update(dt);
  }

  /** `sx0`, `sy0`: screen position of HUD (0, 0); `ppu`: pixels per HUD unit. */
  draw(ctx: CanvasRenderingContext2D, dt: number, sx0: number, sy0: number, ppu: number, more: Drawable[] = []) {
    dt = this.f.debug.paused ? 0 : dt * this.f.debug.timeScale * Time.timeScale;
    this.update(dt);
    const lib = this.lib, hive = this.hive;
    ctx.setTransform(ppu, 0, 0, -ppu, sx0, sy0);
    const sprite = (s: HudSprite | undefined, x: number, y: number, scale: number, alpha: number, blend: GlobalCompositeOperation = "source-over") => {
      if (!s || alpha <= 0) return;
      const w = (s.w / s.ppu) * scale, h = (s.h / s.ppu) * scale;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.globalCompositeOperation = blend;
      ctx.translate(x, y);
      ctx.scale(1, -1);
      ctx.drawImage(s.img, -w / 2, -h / 2, w, h);
      ctx.restore();
    };
    sprite(this.art.vignette, ORIGIN.x, ORIGIN.y, this.vignette.scale, this.vignette.alpha);
    if (this.light > 0) sprite(this.art.light, ORIGIN.x - 10.28, ORIGIN.y + 7.84, 0.7208, this.light, "lighten");
    const empty = lib.clip(hive ? "Hive Health Empty" : "Health Empty");
    const joniOn = this.joni && this.health > 0 && this.masks[0].state !== "Load";
    this.masks.forEach((m, i) => {
      const x = maskX(i) + (i ? 0 : this.shake.x), y = MASK_Y + (i ? 0 : this.shake.y);
      if (m.state === "Load" || (i === 0 && joniOn)) return;
      if (m.state === "Idle") lib.draw(ctx, this.idle.spriteFrame, x, y, MASK_SCALE, MASK_SCALE, 1, i ? undefined : { flash: this.furyFlash.fx });
      else lib.draw(ctx, m.state === "Empty" ? empty.frames[0] : m.anim.spriteFrame, x, y, MASK_SCALE, MASK_SCALE);
    });
    if (joniOn) lib.draw(ctx, this.joni!.spriteFrame, maskX(0) + this.shake.x, MASK_Y + this.shake.y, BLUE_SCALE, BLUE_SCALE);
    for (const b of this.blues) lib.draw(ctx, b.anim.spriteFrame, maskX(b.i), BLUE_Y, BLUE_SCALE, BLUE_SCALE);
    const c = this.f.hero.charms;
    if (this.blob && c) {
      if (c.hive.phase) lib.draw(ctx, this.blob.spriteFrame, maskX(c.hive.mask), MASK_Y, MASK_SCALE, MASK_SCALE);
      else lib.draw(ctx, this.blob.spriteFrame, maskX(c.hiveBlue.mask), BLUE_Y, BLUE_SCALE, BLUE_SCALE);
    }
    if (this.blocker) this.blocker.lib.draw(ctx, this.blocker.spriteFrame, BLOCKER.x, BLOCKER.y, 1, 1);
    // particles: the same mapping through the world particle renderer
    const v = this.view;
    v.ctx = ctx;
    v.scale = ppu;
    v.resize();
    v.x = (v.width / 2 - sx0) / ppu;
    v.y = (sy0 - v.height / 2) / ppu;
    for (const d of [...more, ...this.particles.drawables()]) d.draw(v);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
}
