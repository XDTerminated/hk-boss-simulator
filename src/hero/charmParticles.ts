// ParticleSystems of the charm effects: exported prefab trees placed on free transforms.
import type { World } from "../engine/physics";
import { fixedFrame, MMC, MMG, type ParticleLib, ParticleWorld, type PNode, type PSInstance } from "../render/particles";
import type { Drawable } from "../render/view";

/** World transform of a prefab root. */
export interface Xform { x: number; y: number; z: number; rot?: number; sx?: number; sy?: number }

/** One spawned prefab's systems. */
export class ParticleGroup {
  readonly systems = new Map<string, PSInstance>();
  destroyed = false;
  /** ParticleSystem.enableEmission of systems that play all the time. */
  setEmission(on: boolean) {
    for (const s of this.systems.values()) {
      s.emitting = on;
      if (!s.isPlaying) s.play();
    }
  }
  emit(on: boolean) {
    for (const s of this.systems.values()) {
      if (on) s.play();
      else s.stopEmitting();
    }
  }
}

export class CharmParticles {
  private readonly pw: ParticleWorld | null;
  private groups: ParticleGroup[] = [];

  constructor(private lib: ParticleLib | null, world: World) {
    this.pw = lib ? new ParticleWorld(lib, world) : null;
  }

  /**
   * Spawn the systems of tree `key` (below `path`) on the transform `at` (read every frame when it is a function).
   * `flat`: ignore depth (HUD). `only` picks child systems by name (or path below the root); `manual` systems wait for emit(true) whatever their playOnAwake says.
   */
  spawn(key: string, at: Xform | (() => Xform), opts: { path?: string; only?: (name: string, path: string) => boolean; manual?: boolean; flat?: boolean } = {}): ParticleGroup {
    const g = new ParticleGroup();
    const root = this.lib?.node(key, opts.path ?? "");
    if (!root || !this.pw) return g;
    const get = typeof at === "function" ? at : () => at;
    const walk = (n: PNode, chain: PNode[], path: string) => {
      if (n.id && (opts.only?.(n.n, path) ?? true)) {
        const q = n.q ?? [0, 0, 0, 1], s = n.s ?? [1, 1, 1];
        const pureZ = Math.abs(q[0]) < 1e-6 && Math.abs(q[1]) < 1e-6;
        const fr = fixedFrame(0, 0, 0, { rot: pureZ ? (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI : 0, lsx: s[0], lsy: s[1], lsz: s[2] });
        const frame = () => {
          const t = get();
          let x = t.x, y = t.y, z = t.z, rot = t.rot ?? 0, sx = t.sx ?? 1, sy = t.sy ?? 1;
          const child = (c: PNode) => {
            const p = c.p ?? [0, 0, 0], r = (rot * Math.PI) / 180, co = Math.cos(r), si = Math.sin(r);
            const lx = p[0] * sx, ly = p[1] * sy;
            x += lx * co - ly * si;
            y += lx * si + ly * co;
            if (!opts.flat) z += p[2];
          };
          for (const c of chain) {
            child(c);
            const cq = c.q ?? [0, 0, 0, 1];
            rot += (2 * Math.atan2(cq[2], cq[3]) * 180) / Math.PI;
            sx *= c.s?.[0] ?? 1;
            sy *= c.s?.[1] ?? 1;
          }
          if (n !== root) child(n);
          fr.x = x;
          fr.y = y;
          fr.z = z;
          fr.prot = rot;
          fr.psx = sx;
          fr.psy = sy;
          // KeepWorldScalePositive.Update
          if (n.x?.KeepWorldScalePositive) fr.lsx = Math.abs(s[0]) * (sx < 0 ? -1 : 1);
          return fr;
        };
        const inst = this.pw!.create(n.id, frame, pureZ ? null : q);
        if (inst) {
          if (opts.manual) inst.noAutoPlay = true;
          g.systems.set(n.n, inst);
        }
      }
      for (const c of n.c ?? []) walk(c, n === root ? chain : [...chain, n], path ? `${path}/${c.n}` : c.n);
    };
    walk(root, [], "");
    this.groups.push(g);
    return g;
  }

  /** GlobalPrefabDefaults.SpawnBlood with a colour override. */
  blood(x: number, y: number, min: number, max: number, speedMin: number, speedMax: number, angleMin: number, angleMax: number, color: [number, number, number]) {
    const key = this.lib?.index.bloodPrefab;
    if (!key) return;
    const d = this.lib!.index.bloodDefaults ?? { speedMultiplier: 1.2, amountMultiplier: 1.3 };
    const g = this.spawn(key, { x, y, z: 0, rot: angleMin }, { manual: true });
    const lo = Math.round(min * d.amountMultiplier), hi = Math.round(max * d.amountMultiplier);
    for (const ps of g.systems.values()) {
      ps.burstsOverride = [{ time: 0, count: new MMC({ m: 3, s: hi, n: lo }), cycles: 1, interval: 0.01, probability: 1 }];
      ps.maxOverride = hi;
      ps.setStartSpeed(speedMin * d.speedMultiplier, speedMax * d.speedMultiplier);
      ps.arcOverride = angleMax - angleMin;
      ps.startColorOverride = MMG.solid(color);
      ps.play();
    }
    g.destroyed = true;
  }

  update(dt: number) {
    if (!this.pw) return;
    this.pw.update(dt);
    // a destroyed prefab stops emitting; its systems go once their particles are gone
    this.groups = this.groups.filter((g) => {
      if (!g.destroyed) return true;
      for (const s of g.systems.values()) if (s.isAlive()) return true;
      for (const s of g.systems.values()) this.pw!.instances.splice(this.pw!.instances.indexOf(s), 1);
      return false;
    });
  }

  drawables(): Drawable[] {
    return this.pw?.drawables() ?? [];
  }
}
