import { assetUrl, HEADLESS } from "../engine/assets";
// Visual effects spawned by FSMs (CreateObject / SpawnRandomObjects / blood / geo) and camera events.
// Particles are the game's own ParticleSystems (render/particles.ts, data from tools/export_particles.py); rocks,
// orange spatter and geo are the game's Rigidbody2D prefabs (GameObjects with sprites). Gameplay never depends on them.
import { FIXED_DT, Layer, layerMask, type Vec2 } from "../engine/physics";
import { SpriteLibrary } from "../engine/tk2d";
import type { Fight } from "../game/fight";
import type { GO, SceneGraph, StaticSprite } from "../fsm/gameObject";
import { type DebrisInfo, fixedFrame, MMC, PARTICLE_BASE, ParticleLib, ParticleWorld, PSInstance, type PNode } from "./particles";
import type { Drawable, View } from "./view";
import { AreaTitleCard, currentAreaTitle, loadAreaTitle, setAreaTitle } from "../ui/areaTitle";

/** Sprite-animation effects that are not ParticleSystems (hit flash, Death Explode Boss's flash/splat sprites). */
interface Flash { x: number; y: number; t: number; max: number; kind: string; rot: number; scale: number }

/** Rigidbody2D debris prefabs the FSMs spawn (SpawnRandomObjects, FlingObjects*, CreateObject). */
export const DEBRIS_PREFABS = [
  "Particle Rock Small", "Particle Rock Large", "Particle Rock Small Transient", "Particle Rock Tiny Transient",
  "Particle Rock Tiny Transient Plain", "Spatter Orange", "Geo Small", "Geo Med", "Geo Large",
];

/** InfectedEnemyEffects.RecieveHitEffect by cardinal direction: SpawnBlood sets and the Hit Puff rotation. */
const INFECTED_HIT: Record<number, { blood: [number, number, number, number, number, number][]; puff: number[] }> = {
  0: { blood: [[3, 4, 10, 15, 120, 150], [8, 15, 10, 25, 30, 60]], puff: [0, 90, 270] },
  2: { blood: [[3, 4, 10, 15, 30, 60], [8, 10, 15, 25, 120, 150]], puff: [180, 90, 270] },
  1: { blood: [[8, 10, 20, 30, 80, 100]], puff: [270, 90, 270] },
  3: { blood: [[4, 5, 15, 25, 140, 180], [4, 5, 15, 25, 360, 400]], puff: [-72.5, -180, -180] },
};

/** Unity Euler (degrees, Z then X then Y) → quaternion [x, y, z, w]. */
function eulerQuat(e: number[]): number[] {
  const [hx, hy, hz] = e.map((d) => (d * Math.PI) / 360);
  const cx = Math.cos(hx), sx = Math.sin(hx), cy = Math.cos(hy), sy = Math.sin(hy), cz = Math.cos(hz), sz = Math.sin(hz);
  // q = qy · qx · qz
  return [
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz,
  ];
}

const randRange = (a: number, b: number) => a + Math.random() * (b - a);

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
  private flashes: Flash[] = [];
  private rumble = { small: false, med: false };
  titleShown = "";
  /** The fight's ParticleSystems (null when the particles were never exported). */
  readonly pw: ParticleWorld | null;
  private graph: SceneGraph | null = null;
  private geoLib: SpriteLibrary | null = null;
  private readonly sprites = new Map<string, StaticSprite>();

  constructor(private fight: Fight, readonly lib: ParticleLib | null = null) {
    void loadTitles();
    this.pw = lib ? new ParticleWorld(lib, fight.world) : null;
    const geo = lib?.index.debris["Geo Small"]?.library?.dir;
    if (lib && geo && !HEADLESS) void SpriteLibrary.load(`${PARTICLE_BASE}/sprites/${geo}`).then((l) => (this.geoLib = l)).catch(() => {});
  }

  /** Load the particle data a fight needs: its scene trees and prefabs, the debris prefabs and the blood prefab. */
  static async loadParticles(keys: string[]): Promise<ParticleLib | null> {
    const lib = await ParticleLib.load();
    const blood = lib?.index.bloodPrefab;
    return ParticleLib.require([...keys, ...(blood ? [blood] : [])], DEBRIS_PREFABS);
  }

  /** The FSM world's object graph: prefab instances and debris are GameObjects in it. */
  bind(graph: SceneGraph) {
    this.graph = graph;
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

  // ---- ParticleSystems

  /** Attach the exported ParticleSystem at `path` in tree `key` (scene "level48" or a prefab name) to an object. */
  attach(go: GO, key: string, path: string, place = false): GO {
    const node = this.lib?.node(key, path) ?? null;
    if (place && node?.p) {
      // the object's exported local position (relative to its parent)
      go.lx = node.p[0];
      go.ly = node.p[1];
      go.lz = node.p[2];
      go.activeSelf = node.a !== false;
    }
    this.attachNode(go, node);
    return go;
  }

  /**
   * The room's own ParticleSystems that run by themselves (active in the scene and playOnAwake: steam, swarms,
   * glows…) at their scene transforms; `skip(path)` leaves out the objects the fight builds itself.
   */
  sceneSystems(key: string, skip: (path: string) => boolean) {
    const root = this.lib?.tree(key);
    if (!root || !this.pw) return;
    const walk = (n: PNode, path: string, x: number, y: number, z: number, rot: number, sx: number, sy: number) => {
      if (n.a === false || skip(path)) return;
      const p = n.p ?? [0, 0, 0], q = n.q ?? [0, 0, 0, 1], s = n.s ?? [1, 1, 1];
      const r = (rot * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
      const lx = p[0] * sx, ly = p[1] * sy;
      const wx = x + lx * c - ly * sn, wy = y + lx * sn + ly * c, wz = z + p[2];
      const pureZ = Math.abs(q[0]) < 1e-6 && Math.abs(q[1]) < 1e-6;
      const zr = pureZ ? (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI : 0;
      if (n.id && this.lib!.system(n.id)?.playOnAwake) {
        this.pw!.create(n.id, fixedFrame(wx, wy, wz, { prot: rot, psx: sx, psy: sy, rot: zr, lsx: s[0], lsy: s[1], lsz: s[2] }), pureZ ? null : q);
      }
      for (const ch of n.c ?? []) walk(ch, `${path}/${ch.n}`, wx, wy, wz, rot + zr, sx * s[0], sy * s[1]);
    };
    for (const ch of root.c ?? []) walk(ch, ch.n, 0, 0, 0, 0, 1, 1);
  }

  attachNode(go: GO, node: PNode | null): PSInstance | null {
    return this.pw?.attach(go, node) ?? null;
  }

  /**
   * Object.Instantiate / ObjectPool.Spawn of a prefab that holds ParticleSystems: the prefab's object tree (the
   * branches with systems), playOnAwake systems start, ParticleSystemAutoRecycle/AutoDestroy remove it when every
   * particle has died. `euler` replaces the prefab root's rotation (Spawn(position, Quaternion.Euler(euler))).
   */
  instantiate(prefab: string, pos: Vec2, z = 0, opts: { euler?: number[]; parent?: GO | null } = {}): GO | null {
    const node = this.lib?.tree(prefab);
    if (!node || !this.graph || !this.pw) return null;
    const root = this.build(node, opts.parent ?? null, opts.euler ?? null);
    root.lz = z;
    if (root.parent) root.setPosition(pos.x, pos.y);
    else {
      root.lx = pos.x;
      root.ly = pos.y;
    }
    // an instantiated effect goes away once all of its systems are dead (pooled/auto-destroyed prefabs)
    const systems: PSInstance[] = [];
    const collect = (g: GO) => {
      if (g.particles instanceof PSInstance) systems.push(g.particles);
      for (const c of g.children) collect(c);
    };
    collect(root);
    const rootSys = root.particles instanceof PSInstance ? root.particles : null;
    let seen = false;
    const check = () => {
      if (root.destroyed) return;
      const alive = systems.some((s) => s.isAlive());
      if (alive) seen = true;
      else if (seen) root.destroy();
    };
    for (const s of systems) {
      const prev = s.onDead;
      s.onDead = () => {
        prev?.();
        check();
      };
    }
    void rootSys;
    return root;
  }

  private build(n: PNode, parent: GO | null, euler: number[] | null): GO {
    const g = this.graph!;
    const go = g.create(n.n, parent);
    if (parent) {
      go.lx = n.p?.[0] ?? 0;
      go.ly = n.p?.[1] ?? 0;
      go.lz = n.p?.[2] ?? 0;
    }
    go.activeSelf = n.a !== false;
    const q = euler ? eulerQuat(euler) : n.q ?? [0, 0, 0, 1];
    const node: PNode = euler ? { ...n, q } : n;
    if (!n.id) {
      // a plain transform: z rotation and scale (a tilt only matters for systems)
      go.rot = (2 * Math.atan2(q[2], q[3]) * 180) / Math.PI;
      if (n.s) {
        go.sx = n.s[0];
        go.sy = n.s[1];
      }
    }
    for (const c of n.c ?? []) this.build(c, go, null);
    if (n.id) this.pw!.attach(go, node);
    return go;
  }

  /**
   * GlobalPrefabDefaults.SpawnBlood: a bloodSplatterParticle (particle_orange blood) from the pool, stopped, one burst
   * of round(min × 1.3)..round(max × 1.3), maxParticles round(max × 1.3), start speed min..max × 1.2, shape arc
   * angleMax − angleMin, rotation z angleMin, then Play().
   */
  spawnBlood(pos: Vec2, min: number, max: number, speedMin: number, speedMax: number, angleMin = 0, angleMax = 360, z = 0) {
    const key = this.lib?.index.bloodPrefab;
    if (!key) return;
    const d = this.lib!.index.bloodDefaults ?? { speedMultiplier: 1.2, amountMultiplier: 1.3 };
    const go = this.instantiate(key, pos, z);
    const ps = go?.particles;
    if (!go || !(ps instanceof PSInstance)) return;
    ps.stopEmitting();
    const lo = Math.round(min * d.amountMultiplier), hi = Math.round(max * d.amountMultiplier);
    ps.burstsOverride = [{ time: 0, count: new MMC({ m: 3, s: hi, n: lo }), cycles: 1, interval: 0.01, probability: 1 }];
    ps.maxOverride = hi;
    ps.setStartSpeed(speedMin * d.speedMultiplier, speedMax * d.speedMultiplier);
    ps.arcOverride = angleMax - angleMin;
    go.rot = angleMin; // transform.SetRotation2D(angleMin)
    ps.play();
  }

  /**
   * InfectedEnemyEffects.RecieveHitEffect (orange blood by cardinal direction, the hit puff and the orange hit flash):
   * `pos` is transform.position + effectOrigin, `center` the transform position (the puff's spawn point).
   */
  infectedHit(pos: Vec2, dir: number, center: Vec2 = pos, z = 0) {
    const set = INFECTED_HIT[dir] ?? INFECTED_HIT[0];
    for (const [n0, n1, s0, s1, a0, a1] of set.blood) this.spawnBlood(pos, n0, n1, s0, s1, a0, a1, z);
    this.instantiate("Hit Puff Med", center, z, { euler: set.puff });
    this.flashes.push({ x: pos.x, y: pos.y, t: 0, max: 0.12, kind: "splat", rot: 0, scale: 0.6 });
  }

  /**
   * FsmHost.spawnParticles: SpawnBlood ("Blood:min:max") or one flung prefab object (SpawnRandomObjects,
   * FlingObjectsFromGlobalPool): a debris rock / spatter / geo Rigidbody2D, or a ParticleSystem prefab.
   */
  spawnRandom(kind: string, pos: Vec2, count: number, s0: number, s1: number, a0: number, a1: number) {
    if (kind.startsWith("Blood")) {
      const [, mn, mx] = kind.split(":");
      const lo = mn !== undefined ? Number(mn) : count, hi = mx !== undefined ? Number(mx) : count;
      this.spawnBlood(pos, lo, hi, s0, s1, a0, a1);
      return;
    }
    for (let i = 0; i < Math.max(1, count); i++) {
      const go = this.debris(kind, pos) ?? this.instantiate(kind, pos);
      if (!go?.body) continue;
      const sp = randRange(s0, s1), a = (randRange(a0, a1) * Math.PI) / 180;
      go.setVelocity(sp * Math.cos(a), sp * Math.sin(a));
    }
  }

  // ---- Rigidbody2D debris prefabs (rocks, spatter, geo)

  /** A StaticSprite for an exported debris sprite (black: the tk2dSprite colour set to black, a silhouette). */
  private sprite(key: string | undefined, black = false): StaticSprite | null {
    if (!key || !this.lib) return null;
    const id = black ? `${key}#black` : key;
    let s = this.sprites.get(id);
    if (!s) {
      const m = this.lib.sprites[key];
      if (!m) return null;
      let img = this.lib.spriteImgs.get(key) ?? null;
      if (img && black && typeof document !== "undefined") {
        const cv = document.createElement("canvas");
        cv.width = img.naturalWidth;
        cv.height = img.naturalHeight;
        const x = cv.getContext("2d")!;
        x.drawImage(img, 0, 0);
        x.globalCompositeOperation = "source-in";
        x.fillStyle = "#000";
        x.fillRect(0, 0, cv.width, cv.height);
        img = cv as unknown as HTMLImageElement;
      }
      s = { img, w: m.w, h: m.h, ppu: m.ppu ?? 64, pivot: m.pivot ?? [0.5, 0.5] };
      this.sprites.set(id, s);
    }
    return s;
  }

  /**
   * One debris prefab object at `pos` (velocity set by the caller): Rigidbody2D + collider, ObjectBounce, tk2dSprite and
   * DebrisParticle (random rock sprite, scale, z, a third of them black, a spin from the first Update),
   * FinishingRigidBody (asleep for waitDuration → shrink → recycled; recycled after 10 frames off screen),
   * PushableRubble (the Knight kicks it), SpatterOrange, GeoControl. Prefabs without a renderer return null.
   */
  debris(name: string, pos: Vec2): GO | null {
    const d = this.lib?.index.debris[name];
    const g = this.graph;
    if (!d || !g || !d.rigidbody) return null;
    if (d.spatterOrange) return this.spatter(d, pos);
    if (d.geoControl) return this.geo(d, pos);
    if (!d.spriteKeys?.length || !d.box) return null; // "Tiny Transient" rocks have no renderer
    const go = g.create(name);
    go.layer = d.layer;
    const dp = d.debrisParticle;
    let key = d.spriteKeys[0];
    let black = false;
    go.lz = 0;
    if (dp) {
      key = d.spriteKeys[Math.floor(Math.random() * d.spriteKeys.length)] ?? key;
      go.lz = dp.startZ + Math.random() * 0.009;
      go.sx = go.sy = randRange(dp.scaleMin, dp.scaleMax);
      if (Math.random() < dp.blackChance) {
        black = true;
        go.lz -= 0.05;
      }
    }
    go.sprite = this.sprite(key, black);
    this.addBody(go, d, pos);
    let spun = !dp;
    const fin = d.finishingRigidBody;
    let state: "ready" | "shrinking" | "done" = "ready", timer = 0, offscreen = 0, still = 0, shrink0 = 1;
    let pushed = false;
    go.onUpdate = (dt) => {
      const b = go.body!;
      if (!spun) {
        // DebrisParticle.Update: AddTorque(-velocity.x) once (ForceMode2D.Force over the next step)
        spun = true;
        const inertia = b.rigid?.I || go.inertia;
        if (inertia) go.angularVelocity += (((-b.vx / inertia) * FIXED_DT) * 180) / Math.PI;
      }
      if (d.scripts.includes("PushableRubble")) this.pushRubble(go, pushed, (v) => (pushed = v));
      if (!fin || dt <= 0) return;
      // FinishingRigidBody
      const asleep = b.rigid ? !b.rigid.awake : (still = Math.hypot(b.vx, b.vy) < 0.01 ? still + dt : 0) >= 0.5;
      if (state === "ready" && asleep) {
        timer += dt;
        if (timer > fin.waitDuration) {
          timer = 0;
          state = "shrinking";
          shrink0 = go.sx;
        }
      }
      if (state === "shrinking") {
        timer += dt;
        if (timer > fin.shrinkDuration) return this.conclude(go, fin.conclusion);
        const k = 1 - Math.min(1, timer / fin.shrinkDuration);
        go.sx = go.sy = k * shrink0;
      }
      if (!fin.persistOffScreen && !this.visible(go)) {
        if (++offscreen >= 10) this.conclude(go, fin.conclusion);
      } else offscreen = 0;
    };
    return go;
  }

  private addBody(go: GO, d: DebrisInfo, pos: Vec2) {
    const rb = d.rigidbody!;
    const box = d.box ?? { offset: d.circle!.offset, size: [2 * d.circle!.radius, 2 * d.circle!.radius], friction: d.circle!.friction };
    go.addBody(this.fight.world, { offset: { x: box.offset[0], y: box.offset[1] }, size: { x: box.size[0], y: box.size[1] }, isTrigger: false }, rb.gravityScale, layerMask(Layer.TERRAIN));
    go.setPosition(pos.x, pos.y);
    go.body!.friction = box.friction;
    if (d.objectBounce) go.bounceFactor = d.objectBounce.bounceFactor;
    const freezeRotation = (rb.constraints & 4) !== 0;
    if (!freezeRotation && d.box) go.enableRotation({ angularDamping: rb.angularDamping });
    else go.inertia = (box.size[0] ** 2 + box.size[1] ** 2) / 12;
  }

  /** FinishingRigidBody.Conclude: 0 disable, 1 recycle, 2 destroy (pooled objects are destroyed here). */
  private conclude(go: GO, how: number) {
    if (how === 0) go.setActive(false);
    else go.recycle();
  }

  /** Renderer.isVisible: the sprite's box intersects the camera view at its depth. */
  private visible(go: GO) {
    const r = this.fight.view.visibleRect(go.z);
    const s = go.sprite, k = s ? Math.max(s.w, s.h) / s.ppu : 0.5;
    const e = k * Math.max(Math.abs(go.sx), Math.abs(go.sy));
    return go.x + e >= r.x0 && go.x - e <= r.x1 && go.y + e >= r.y0 && go.y - e <= r.y1;
  }

  /** PushableRubble.OnTriggerEnter2D (the Knight walking into it): a random push and spin. */
  private pushRubble(go: GO, inside: boolean, set: (v: boolean) => void) {
    const hb = this.fight.hero.body.bounds, b = go.worldBox();
    if (!b) return;
    const now = hb.x0 < b.x1 && hb.x1 > b.x0 && hb.y0 < b.y1 && hb.y1 > b.y0;
    if (now && !inside && go.body) {
      // AddForce(±100, 0..40) and AddTorque(±50) with ForceMode2D.Force: one physics step's worth
      go.body.vx += Math.floor(randRange(-100, 100)) * FIXED_DT;
      go.body.vy += Math.floor(randRange(0, 40)) * FIXED_DT;
      const inertia = go.body.rigid?.I || go.inertia;
      if (inertia) go.angularVelocity += ((Math.floor(randRange(-50, 50)) / inertia) * FIXED_DT * 180) / Math.PI;
      go.body.rigid?.wake();
    }
    set(now);
  }

  /** Spatter Orange (SpatterOrange): faces its velocity and stretches with speed; on impact a 6-frame splash. */
  private spatter(d: DebrisInfo, pos: Vec2): GO {
    const so = d.spatterOrange!;
    const go = this.graph!.create("Spatter Orange");
    go.layer = d.layer;
    const sprites = so.sprites.map((k) => this.sprite(k));
    go.sprite = sprites[0];
    this.addBody(go, d, pos);
    const mod = randRange(so.scaleModifierMin, so.scaleModifierMax);
    let state = 0, idle = 0, animT = 0, frame = 1;
    const impact = () => {
      const s = randRange(so.splashScaleMin, so.splashScaleMax);
      go.sx = go.sy = s;
      go.colliderEnabled = false;
      go.body!.kinematic = true;
      go.setVelocity(0, 0);
      go.sprite = sprites[1];
      state = 1;
    };
    go.onCollisionEnter.add((c) => {
      if (state !== 0) return;
      const n = c.normal;
      go.rot = n.y === -1 ? 180 : n.y === 1 ? 0 : n.x === 1 ? 270 : n.x === -1 ? 90 : go.rot + 90;
      impact();
    });
    go.onUpdate = (dt) => {
      if (state === 0) {
        const b = go.body!;
        go.rot = (Math.atan2(b.vy, b.vx) * 180) / Math.PI; // FaceAngle
        const v = Math.hypot(b.vx, b.vy);
        let sy = 1 - v * 1.4 * 0.01, sx = 1 + v * 1.4 * 0.01; // ProjectileSquash
        if (sx < 0.6) sx = 0.6;
        if (sy > 1.75) sy = 1.75;
        go.sx = sx * mod;
        go.sy = sy * mod;
        go.syncBodyShape();
        if ((idle += dt) > 3) impact();
      } else if ((animT += dt) >= 1 / so.fps) {
        animT = 0;
        if (++frame > 6) go.recycle();
        else go.sprite = sprites[frame];
      }
    };
    return go;
  }

  /** Geo (GeoControl): air clip until it lands, then idle; collected when the Knight touches it (after 0.25 s). */
  private geo(d: DebrisInfo, pos: Vec2): GO {
    const gc = d.geoControl!;
    const size = gc.sizes[gc.type] ?? { idleAnim: "Small Idle", airAnim: "Small Air" };
    const go = this.graph!.create(`Geo ${["Small", "Med", "Large"][gc.type] ?? ""}`.trim());
    go.layer = d.layer;
    go.lz = randRange(0.001, 0.002);
    if (this.geoLib) go.setAnimation(this.geoLib, size.airAnim);
    this.addBody(go, d, pos);
    let t = 0, landed = false;
    go.onUpdate = (dt) => {
      t += dt;
      if (!landed && go.grounded) {
        landed = true;
        if (go.anim && this.geoLib?.clips.has(size.idleAnim)) go.anim.play(size.idleAnim);
      }
      if (t > 0.25) {
        const hb = this.fight.hero.body.bounds, b = go.worldBox();
        if (b && hb.x0 < b.x1 && hb.x1 > b.x0 && hb.y0 < b.y1 && hb.y1 > b.y0) go.destroy();
      }
    };
    return go;
  }

  /** CreateObject / SpawnObjectFromGlobalPool of a purely visual prefab. */
  spawn(prefab: string, pos: Vec2, rot: number, z: number, euler?: number[]): GO | null {
    // prefabs whose animation exists in the shared hit-effects library: use the real art
    if (prefab === "Slam Effect") {
      this.fight.fx.play("Slam", pos.x, pos.y, { rot: (rot * Math.PI) / 180, sx: 1.5, sy: 1.5 });
      return null;
    }
    if (prefab === "Death Wave Infected R") {
      this.fight.fx.wave(pos.x, pos.y, 1);
      return null;
    }
    const debris = this.debris(prefab, pos);
    if (debris) return debris;
    // Death Explode Boss: its sprite children (orange flash, splat, impact lines) besides the particle system
    if (prefab === "Death Explode Boss") this.flashes.push({ x: pos.x, y: pos.y, t: 0, max: 0.7, kind: "explode", rot, scale: 2 });
    return this.instantiate(prefab, pos, z, { euler: euler ?? [0, 0, rot] });
  }

  // ---- boss title (AreaTitleController with a boss event)

  bossTitle(event: string, displayRight = false) {
    this.titleShown = event;
    // the HudCamera's Area Title card (src/ui/areaTitle.ts), stepped by the fight's coroutines on scaled time
    // (so it freezes with the pause menu) and drawn by the HUD
    void loadTitles();
    void loadAreaTitle();
    const prev = currentAreaTitle();
    if (prev?.owner === this.fight) this.fight.co.stopAll(prev);
    const card = new AreaTitleCard(() => titles, event, displayRight, this.fight);
    setAreaTitle(card);
    this.fight.co.start(card.run(), card);
  }

  // ---- loop

  /** Update (scaled delta time; after the FSMs, like Unity's particle update before LateUpdate). */
  update(dt: number) {
    if (this.rumble.med) this.fight.cameraShake(0.12, 0.1);
    else if (this.rumble.small) this.fight.cameraShake(0.05, 0.1);
    this.pw?.update(dt);
    for (const f of this.flashes) f.t += dt;
    keepIf(this.flashes, (f) => f.t < f.max);
  }

  private readonly flashDrawable: Drawable = { sortLayer: 0, order: 1, z: -0.01, draw: (v: View) => this.draw(v) };
  private readonly drawList: Drawable[] = [];

  /** The same array every frame (callers only iterate it): flashes + every ParticleSystem with live particles. */
  drawables(): Drawable[] {
    const out = this.drawList;
    out.length = 0;
    if (this.flashes.length) out.push(this.flashDrawable);
    if (this.pw) for (const d of this.pw.drawables()) out.push(d);
    return out;
  }

  /** Live particles (tools/tests). */
  get particleCount() {
    return this.pw?.particleCount ?? 0;
  }

  private draw(v: View) {
    const ctx = v.ctx;
    v.setDepth(0);
    for (const f of this.flashes) {
      const k = f.t / f.max;
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate((f.rot * Math.PI) / 180);
      if (f.kind === "explode" || f.kind === "splat") {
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
    ctx.globalAlpha = 1;
  }
}

/** In-place Array.filter (same order, no new array each frame). */
function keepIf<T>(a: T[], keep: (x: T) => boolean) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (keep(a[i])) a[n++] = a[i];
  a.length = n;
}

/** Remove any boss title still on screen (leaving a fight). */
export function clearBossTitles() {
  setAreaTitle(null);
}
