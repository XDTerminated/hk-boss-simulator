// Visual effects of the Knight's own moves and of being hit: what HeroController spawns or switches on around
// its moves (HeroJump, HeroDash, DoDoubleJump, BackOnGround…), and Knight/Effects/Damage Effect "Knight Damage".
import { KNIGHT_Z } from "../engine/audioSources";
import type { FxInstance, PrefabFx } from "../render/prefabFx";
import type { Effects } from "../render/effects";
import type { FxLayer } from "../render/fx";
import { KNIGHT_TREE } from "./charmAssets";
import type { ParticleGroup, Xform } from "./charmParticles";
import type { HeroController, HeroEvent } from "./heroController";

const easeOutQuad = (t: number) => 1 - (1 - t) * (1 - t);

export class KnightMoveFx {
  private sys = new Map<string, ParticleGroup>();
  private dashBurst: FxInstance | null = null;
  private wings: FxInstance | null = null;
  private djFlash: FxInstance | null = null;
  private damage: FxInstance | null = null;
  private lowHealth = -1;
  private run: { group: ParticleGroup; at: Xform; t: number; attached: boolean }[] = [];
  private recharge: { t: number; fx: FxInstance | null; burst: boolean } | null = null;

  /** `knight`: the Knight's drawn transform; `effects`: the fight's debris spawner once the boss is loaded. */
  constructor(
    private hero: HeroController, private fx: PrefabFx, private knight: () => Xform, private hitFx: FxLayer, private effects: () => Effects | null,
  ) {}

  /** The Knight's transform at this moment. */
  private here(dx = 0, dy = 0, dz = 0) {
    const b = this.hero.body;
    return { x: b.x + dx, y: b.y + dy, z: KNIGHT_Z + dz };
  }

  /** One of the Knight's own ParticleSystems. */
  private system(name: string, path = "Effects"): ParticleGroup {
    const key = `${path}/${name}`;
    let g = this.sys.get(key);
    if (!g) {
      const last = name.split("/").pop()!;
      g = this.fx.particles.spawn(KNIGHT_TREE, this.knight, { path, only: (n, q) => q === name || (q === "" && n === last), manual: true });
      this.sys.set(key, g);
    }
    return g;
  }

  on(e: HeroEvent, data?: unknown) {
    if (e === "jump") this.jump();
    else if (e === "softLand") this.fx.spawn("Soft Land Effect", this.here(), { on: ["Dust"], life: 1 });
    else if (e === "landHard") this.hardLand();
    else if (e === "dash") this.dash();
    else if (e === "wallJump") this.wallJump();
    else if (e === "doubleJump") this.doubleJump();
    else if (e === "leaveGround") this.fallTrail();
    else if (e === "damageEffect") this.damaged(!!(data as { double?: boolean } | undefined)?.double);
  }

  /** JumpEffects.OnEnable / Update. */
  private jump() {
    const b = this.hero.body;
    const i = this.fx.spawn("Jump Effects", this.here(), { on: ["Dust"], life: 1 });
    const puff = i.part("Jump Puff");
    if (puff) {
      puff.rot = b.vx * -3 + 2.6;
      puff.play();
    }
    // the trail follows the Knight at (x, y − 1.5, z + 0.001); its own offset in the prefab is (0, −1.11, 0.1)
    const trail = this.fx.particles.spawn("Jump Effects", () => this.here(0, -1.5 + 1.11, 0.001 - 0.1), { only: (n) => n === "Hero Trail" });
    let wait = 0.1, rising = true;
    i.onUpdate = (dt) => {
      if (!rising) return;
      if (wait >= 0) wait -= dt;
      else if (b.vy <= 0) {
        rising = false;
        if (puff) puff.on = false;
        trail.emit(false);
        trail.destroyed = true;
      }
    };
    if (i.dead) trail.destroyed = true;
  }

  /** HardLandEffect.OnEnable (the shake is the fight's). */
  private hardLand() {
    this.fx.spawn("Hard Land Effect", this.here(), { on: ["Dust"], life: 1.5 });
    const fx = this.effects(), at = this.here(0, -0.9);
    for (const [a0, a1] of [[95, 140], [40, 85]]) {
      fx?.spawnRandom("Particle Rock Small Shrinker", at, 2 + Math.floor(Math.random() * 2), 12, 15, a0, a1);
    }
  }

  private dash() {
    const h = this.hero, s = h.body.scaleX;
    if (h.cState.shadowDashing) {
      // shadowdashBurstPrefab / shadowdashDownBurstPrefab
      const size = 1.919591;
      const burst = h.dashingDown
        ? this.fx.spawn("Shadow Burst Down", this.here(0, 3.5, 0.00101), { rot: 90 })
        : this.fx.spawn("Shadow Burst", this.here(5.21 * (s > 0 ? 1 : -1), -0.58, 0.00101), { scale: [size * (s > 0 ? 1 : -1), size] });
      burst.parts[0]?.play();
      this.recharge?.fx?.destroy();
      this.recharge = { t: 0, fx: null, burst: false };
      const ring = this.fx.spawn("Shadow Ring", this.here(), { life: 0.4 });
      const p = ring.parts[0];
      if (p) {
        p.scale = [0.5, 0.5];
        ring.onUpdate = (_, i) => {
          const k = easeOutQuad(Math.min(1, i.age / 0.4));
          p.scale = [0.5 + 0.9 * k, 0.5 + 0.9 * k];
          p.alpha = 1 - k;
        };
      }
      return;
    }
    // Dash Burst "Effect Control" PLAY
    this.dashBurst?.destroy();
    this.dashBurst = h.dashingDown
      ? this.fx.attach("Dash Burst", this.knight, { rot: 90, pos: [-0.07, 3.74, 0.01] })
      : this.fx.attach("Dash Burst", this.knight, { rot: 0, pos: [4.11, -0.55, 0.001] });
    this.dashBurst.parts[0]?.play();
    if (h.cState.onGround) this.fx.spawn("Dash Effect", this.here(), { scale: [-s, 1], off: ["Bone", "Grass"] }); // backDashPrefab
  }

  private wallJump() {
    this.dashBurst?.destroy(); // CANCEL
    const b = this.hero.body, s = b.scaleX;
    const i = this.fx.spawn("Wall Puff", this.here(0.91 * s, -0.32, 0.001), { scale: [1.42077 * s, 1.42077] });
    i.parts[0]?.play();
  }

  private doubleJump() {
    if (!this.wings || this.wings.dead) {
      this.wings = this.fx.attach("Double J Wings", this.knight);
      this.wings.parts[0]?.play();
    }
    if (!this.djFlash || this.djFlash.dead) {
      const f = (this.djFlash = this.fx.attach("White Flash DJ", this.knight, { life: 0.525 }));
      const p = f.parts[0];
      if (p) {
        p.shown = false;
        f.onUpdate = (_, i) => {
          p.shown = i.age >= 0.125;
          p.alpha = 0.603 * (1 - Math.min(1, (i.age - 0.125) / 0.4));
        };
      }
    }
    this.system("Double J Feather").emit(true);
  }

  /** Fall Trail "Trail Control": plays until he falls or 0.2 s are over, shrinking to 0.2. */
  private trail: { group: ParticleGroup; t: number } | null = null;
  private trailScale = 1;
  private fallTrail() {
    if (this.trail) return; // (PLAY is only heard in Idle)
    let g = this.sys.get("fall");
    if (!g) {
      // the object scales around its own position (0, −1.2)
      g = this.fx.particles.spawn(KNIGHT_TREE, () => {
        const k = this.knight(), s = this.trailScale;
        return { ...k, y: k.y - 1.2 * (1 - s), sx: (k.sx ?? 1) * s, sy: s };
      }, { path: "Effects", only: (_, q) => q === "Fall Trail", manual: true });
      this.sys.set("fall", g);
    }
    this.trailScale = 1;
    g.emit(true);
    this.trail = { group: g, t: 0 };
  }

  /** Damage Effect "Knight Damage": Gen → (blue) or cracks, slashes and leak. */
  private damaged(double: boolean) {
    const h = this.hero, at = this.here();
    if (double) this.fx.spawn("double health hit", at);
    if (h.playerData.damagedBlue) {
      h.flash.play("flashHealBlue");
      this.fx.particles.blood(at.x, at.y, 40, 40, 10, 25, 30, 150, [0.1455, 0.6561, 0.8603]);
      this.fx.spawn("Splat Explode Blue", { ...at, z: at.z + 0.02 }, { scale: [1.6, 1.6] });
      this.fx.spawn("Blue Flash", at, { scale: [2.5, 2.5] });
      return;
    }
    const d = (this.damage ??= this.fx.attach("Damage Effect", this.knight, { life: Infinity, manual: true }));
    const crack = d.part("Hit Crack");
    if (crack && !crack.busy) {
      crack.rot = -15 + Math.random() * 30;
      crack.play();
    }
    this.system("Hit Pt 1", "Effects/Damage Effect").emit(true);
    this.system("Hit Pt 2", "Effects/Damage Effect").emit(true);
    this.hitFx.heroDamage(at.x, at.y);
    if (h.playerData.health <= 1 && this.lowHealth < 0) {
      // Low Health Effect, switched off after 1 s
      this.lowHealth = 0;
      const low = d.part("low health hit effect");
      if (low) low.on = true;
      d.part("low health hit")?.play();
      const g = this.fx.particles.spawn(KNIGHT_TREE, this.knight, { path: "Effects/Damage Effect", only: (_, q) => q.startsWith("low health hit effect/") });
      g.destroyed = true;
    }
    const leak = this.system("Leak", "Effects/Damage Effect");
    leak.emit(false);
    leak.emit(true);
  }

  /** HeroController.Die: the renderer and everything he was emitting stop. */
  died() {
    for (const g of this.sys.values()) g.emit(false);
    this.damage?.destroy();
    this.dashBurst?.destroy();
    this.wings?.destroy();
    this.recharge?.fx?.destroy();
    this.recharge = null;
    this.stopRun();
  }

  private stopRun() {
    for (const r of this.run) {
      if (!r.attached) continue;
      r.attached = false;
      Object.assign(r.at, this.knight());
      r.group.emit(false);
    }
  }

  /** Update, after HeroController. */
  update(dt: number) {
    const h = this.hero, c = h.cState;
    this.emission("Dash Ash", c.dashing && !c.shadowDashing);
    this.emission("Shadow Dash Blobs", c.dashing && c.shadowDashing);
    this.emission("Wallslide Dust", c.wallSliding);
    if (c.onGround && this.wings && !this.wings.dead) this.wings.destroy(); // BackOnGround
    // UpdateRunEffect
    const running = h.footsteps && !c.dead, attached = this.run.some((r) => r.attached);
    if (attached && (!running || Math.abs(h.body.vx) < 0.1)) this.stopRun();
    else if (!attached && running && Math.abs(h.body.vx) > 0.1) {
      const r = { at: {} as Xform, t: 0, attached: true, group: null as unknown as ParticleGroup };
      r.group = this.fx.particles.spawn("Run Effects", () => (r.attached ? this.knight() : r.at), { only: (n) => n === "Dust", manual: true });
      r.group.emit(true);
      this.run.push(r);
    }
    for (const r of this.run) if (!r.attached && (r.t += dt) >= 2) r.group.destroyed = true;
    if (this.run.some((r) => r.group.destroyed)) this.run = this.run.filter((r) => !r.group.destroyed);

    if (this.trail) {
      this.trail.t += dt;
      this.trailScale = 1 - 0.8 * Math.min(1, this.trail.t / 0.2);
      if (this.trail.t >= 0.2 || h.body.vy >= 0) {
        this.trail.group.emit(false);
        this.trail = null;
      }
    }
    if (this.lowHealth >= 0 && (this.lowHealth += dt) >= 1) {
      this.lowHealth = -1;
      const low = this.damage?.part("low health hit effect");
      if (low) low.on = false;
    }
    this.updateRecharge(dt);
  }

  /** Shadow Recharge "Recharge Effect": Wait (1.5 − 0.85 s) → Play anim → Burst at its trigger frame. */
  private updateRecharge(dt: number) {
    const r = this.recharge;
    if (!r) return;
    r.t += dt;
    if (!r.fx) {
      if (r.t < 0.65) return;
      this.hero.env.sfx("hero_shade_dash_charge_pt_1");
      r.fx = this.fx.attach("Shadow Recharge", this.knight);
      r.fx.parts[0]?.play();
      r.t = 0;
      return;
    }
    const trigger = 17 / 20; // clip "Shadow Recharge": 21 frames at 20 fps, trigger frame 17
    if (!r.burst && r.t >= trigger) {
      r.burst = true;
      this.hero.env.sfx("hero_shade_dash_charge_pt_2");
    }
    if (r.t >= 21 / 20) this.recharge = null;
  }

  private emitting = new Map<string, boolean>();
  private emission(name: string, on: boolean) {
    if ((this.emitting.get(name) ?? false) === on) return;
    this.emitting.set(name, on);
    this.system(name).setEmission(on);
  }
}
