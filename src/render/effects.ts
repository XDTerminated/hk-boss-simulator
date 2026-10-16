import { assetUrl, HEADLESS } from "../engine/assets";
// Visual effects spawned by FSMs (CreateObject / SpawnRandomObjects / blood / geo) and camera events.
// Particles and impact effects are drawn procedurally for now; gameplay never depends on them.
import type { Vec2 } from "../engine/physics";
import { Time } from "../engine/time";
import type { Fight } from "../game/fight";
import type { GO, ParticleEmitter } from "../fsm/gameObject";
import type { Drawable, View } from "./view";

interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number;
  size: number; color: string; gravity: number; kind: string; rot: number; spin: number;
}

interface Flash { x: number; y: number; t: number; max: number; kind: string; rot: number; scale: number }

let titles: Record<string, string> | null = null;
async function loadTitles() {
  if (titles) return titles;
  try {
    const r = await fetch(assetUrl("/extracted/ui/text/EN_Titles.json"));
    titles = r.ok ? await r.json() : {};
  } catch {
    titles = {};
  }
  return titles!;
}

export class Effects {
  private parts: Particle[] = [];
  private flashes: Flash[] = [];
  private rumble = { small: false, med: false };
  titleShown = "";
  private emitters: { go: GO; e: ParticleEmitter & { acc: number } }[] = [];

  constructor(private fight: Fight) {
    void loadTitles();
  }

  // ---- camera (GameCameras/CameraShake FSM events)

  cameraEvent(name: string) {
    const presets: Record<string, [number, number]> = {
      SmallShake: [0.1, 0.2], AverageShake: [0.25, 0.35], BigShake: [0.5, 0.6], EnemyKillShake: [0.15, 0.15],
      SmallRumble: [0.06, 0.6],
    };
    const p = presets[name];
    if (p) this.fight.cameraShake(p[0], p[1]);
    if (name === "StopRumble") this.rumble = { small: false, med: false };
  }

  cameraVar(name: string, value: unknown) {
    if (name === "RumblingMed") this.rumble.med = !!value;
    if (name === "RumblingSmall") this.rumble.small = !!value;
  }

  // ---- particles

  particles(kind: string, pos: Vec2, n: number, s0: number, s1: number, a0: number, a1: number, originVar = 0) {
    const k = kind.toLowerCase();
    for (let i = 0; i < n; i++) {
      const ang = ((a0 + Math.random() * (a1 - a0)) * Math.PI) / 180;
      const sp = s0 + Math.random() * (s1 - s0);
      const p: Particle = {
        x: pos.x + (Math.random() * 2 - 1) * originVar,
        y: pos.y + (Math.random() * 2 - 1) * originVar,
        vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
        life: 0, max: 0.6 + Math.random() * 0.6, size: 0.12, color: "#f39a2c", gravity: -40, kind: "blob",
        rot: Math.random() * 6.28, spin: (Math.random() * 2 - 1) * 10,
      };
      if (k.includes("rock")) Object.assign(p, { size: 0.08 + Math.random() * 0.1, color: "#2a2f3b", gravity: -50, kind: "rock", max: 1.2 });
      else if (k.includes("geo")) Object.assign(p, { size: 0.16, color: "#e8c25a", gravity: -45, kind: "geo", max: 2.5 + Math.random() });
      else if (k.includes("blood")) Object.assign(p, { size: 0.07 + Math.random() * 0.12, color: "#ff8a1c", gravity: -35, kind: "blob" });
      this.parts.push(p);
    }
  }

  /** InfectedEnemyEffects.RecieveHitEffect: orange blood in the hit direction + a hit flash. */
  infectedHit(pos: Vec2, dir: number) {
    const sets: Record<number, [number, number, number, number, number, number][]> = {
      0: [[3, 4, 10, 15, 120, 150], [8, 15, 10, 25, 30, 60]],
      2: [[3, 4, 10, 15, 30, 60], [8, 10, 15, 25, 120, 150]],
      1: [[8, 10, 20, 30, 80, 100]],
      3: [[4, 5, 15, 25, 260, 280]],
    };
    for (const [n0, n1, s0, s1, a0, a1] of sets[dir] ?? sets[0]) {
      this.particles("blood", pos, Math.round(n0 + Math.random() * (n1 - n0)), s0, s1, a0, a1);
    }
    this.flashes.push({ x: pos.x, y: pos.y, t: 0, max: 0.12, kind: "splat", rot: 0, scale: 0.6 });
  }

  deathSplat(pos: Vec2) {
    // EnemyDeathEffects (Infected): death wave ×1.25 + blood
    this.fight.fx.play("Death Wave Infected", pos.x, pos.y, { sx: 1.25, sy: 1.25 });
    this.particles("blood", pos, 10, 10, 20, 0, 360);
  }

  /** CreateObject of a purely visual prefab. */
  spawn(prefab: string, pos: Vec2, rot: number, _z: number) {
    // prefabs whose animation exists in the shared hit-effects library: use the real art
    if (prefab === "Slam Effect") return this.fight.fx.play("Slam", pos.x, pos.y, { rot: (rot * Math.PI) / 180, sx: 1.5, sy: 1.5 });
    if (prefab === "Death Wave Infected R") return this.fight.fx.play("Death Wave Infected", pos.x, pos.y, { sx: 3, sy: 3 });
    const map: Record<string, [string, number, number]> = {
      "Slam Effect": ["slam", 0.25, 1],
      "Dust Impact Med": ["dust", 0.5, 1],
      "Death Wave Infected R": ["wave", 0.6, 3],
      "Death Explode Boss": ["explode", 0.7, 2],
      "Death Puff Boss": ["puff", 3.5, 1.5],
    };
    const m = map[prefab];
    if (m) this.flashes.push({ x: pos.x, y: pos.y, t: 0, max: m[1], kind: m[0], rot, scale: m[2] });
    if (prefab === "Death Explode Boss") this.particles("blood", pos, 40, 10, 30, 0, 360);
  }

  /** Steam emitter attached to a GameObject (Corpse Steam). */
  steam(go: GO): ParticleEmitter {
    const e = { emitting: true, rate: 30, speed: 3, acc: 0, burst: () => {} };
    this.emitters.push({ go, e });
    return e;
  }

  // ---- boss title (AreaTitleController with a boss event)

  bossTitle(event: string) {
    this.titleShown = event;
    if (HEADLESS) return;
    void loadTitles().then((t) => {
      const sup = t[`${event}_SUPER`] ?? "", main = t[`${event}_MAIN`] ?? event, sub = t[`${event}_SUB`] ?? "";
      const el = document.createElement("div");
      el.className = "boss-title";
      const mk = (cls: string, text: string) => {
        const d = document.createElement("div");
        d.className = cls;
        d.textContent = text;
        return d;
      };
      if (sup) el.append(mk("super", sup));
      el.append(mk("main", main));
      if (sub) el.append(mk("sub", sub));
      document.body.append(el);
      setTimeout(() => el.classList.add("out"), 3200);
      setTimeout(() => el.remove(), 4400);
    });
  }

  // ---- loop

  update(dt: number) {
    if (this.rumble.med) this.fight.cameraShake(0.12, 0.1);
    else if (this.rumble.small) this.fight.cameraShake(0.05, 0.1);
    for (const { go, e } of this.emitters) {
      if (go.destroyed || !e.emitting || e.rate <= 0) continue;
      e.acc += e.rate * dt;
      while (e.acc >= 1) {
        e.acc -= 1;
        this.parts.push({
          x: go.x + (Math.random() - 0.5) * 1.2, y: go.y + (Math.random() - 0.5) * 0.6,
          vx: (Math.random() - 0.5) * 1.5, vy: 1 + Math.random() * e.speed * 0.3,
          life: 0, max: 1.4, size: 0.35 + Math.random() * 0.3, color: "rgba(200,200,215,0.25)", gravity: 0, kind: "smoke", rot: 0, spin: 0,
        });
      }
    }
    this.emitters = this.emitters.filter((x) => !x.go.destroyed);
    for (const p of this.parts) {
      p.life += dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      // crude floor bounce for geo (arena floor y≈14)
      if (p.kind === "geo" && p.y < 14.1 && p.vy < 0) {
        p.y = 14.1;
        p.vy = -p.vy * 0.4;
        p.vx *= 0.7;
      }
    }
    this.parts = this.parts.filter((p) => p.life < p.max);
    for (const f of this.flashes) f.t += dt;
    this.flashes = this.flashes.filter((f) => f.t < f.max);
    void Time;
  }

  drawables(): Drawable[] {
    return [{
      sortLayer: 0, order: 1, z: -0.01,
      draw: (v: View) => this.draw(v),
    }];
  }

  private draw(v: View) {
    const ctx = v.ctx;
    v.setDepth(0);
    for (const f of this.flashes) {
      const k = f.t / f.max;
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate((f.rot * Math.PI) / 180);
      if (f.kind === "slam") {
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.ellipse(0, 0, 1.6 * (0.6 + k), 0.35 * (1 - k * 0.5), 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (f.kind === "dust" || f.kind === "puff") {
        ctx.globalAlpha = 0.35 * (1 - k);
        ctx.fillStyle = "#b9bdc8";
        for (let i = 0; i < 5; i++) {
          ctx.beginPath();
          ctx.arc((i - 2) * 0.45 * (1 + k), 0.2 * k, 0.4 + k * 0.6, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (f.kind === "wave") {
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = "#ffb04a";
        ctx.lineWidth = 0.25 * (1 - k);
        ctx.beginPath();
        ctx.arc(0, 0, 0.5 + k * 3 * f.scale, 0, Math.PI * 2);
        ctx.stroke();
      } else if (f.kind === "explode" || f.kind === "splat") {
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = "#ff9a2e";
        ctx.beginPath();
        ctx.arc(0, 0, (0.4 + k * 2) * f.scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff4e0";
        ctx.beginPath();
        ctx.arc(0, 0, (0.2 + k) * f.scale * (1 - k), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    for (const p of this.parts) {
      const k = p.life / p.max;
      ctx.globalAlpha = p.kind === "geo" ? Math.min(1, (1 - k) * 3) : 1 - k * k;
      ctx.fillStyle = p.color;
      if (p.kind === "rock") {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.7);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (p.kind === "smoke" ? 1 + k : 1), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}
