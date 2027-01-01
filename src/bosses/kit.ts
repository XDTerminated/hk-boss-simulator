// Builds a fight from the game objects tools/export_boss.py writes: bodies, hitboxes, sprites, health, sounds,
// ParticleSystems and PlayMaker FSMs, plus the small C# components those objects carry (reference/decompiled/*.cs).
import { assetUrl, loadImage, loadJson } from "../engine/assets";
import { ATMOS_CUES, MUSIC_CHANNELS, MUSIC_CUES, type MusicChannel } from "../engine/mixer";
import { type Box, FIXED_DT, Layer, layersCollide, type Vec2 } from "../engine/physics";
import type { AudioSourceSpec, Curve } from "../engine/spatial";
import { SpriteLibrary } from "../engine/tk2d";
import { AttackTypes, cardinalDirection, type HitInstance } from "../enemy/healthManager";
import type { GO, SpriteCollider, StaticSprite } from "../fsm/gameObject";
import { FsmWorld } from "../fsm/fsmWorld";
import { audioHost } from "../fsm/host";
import type { FsmData } from "../fsm/types";
import { AlertRange, LineOfSightDetector, Walker, type WalkerConfig } from "../fsm/walker";
import type { Arena, Fight } from "../game/fight";
import { Effects } from "../render/effects";
import type { ParticleLib } from "../render/particles";
import { Scene } from "../render/scene";
import { bridgeHero } from "./heroBridge";
import type { BossBuildContext } from "./registry";
import { sceneCamera } from "./sceneArena";
import { loadSpriteColliders } from "./spriteColliders";
import { Time } from "../engine/time";
import { tink, tinkEffect } from "./tink";

// ------------------------------------------------------------------------------------------------ exported data

type Fields = Record<string, any>;
interface ColliderData {
  t: "box" | "circle" | "polygon" | "edge"; o: number[]; trig: boolean; on: boolean; size?: number[]; r?: number; paths?: number[][][]; f?: number; b?: number;
}
export interface ObjNode {
  n: string; id: string; tag?: string; layer: number; on?: boolean; p: number[]; rz?: number; ry?: number; s: number[];
  mesh?: boolean;
  tk?: { lib?: string; clip?: string | null; auto?: boolean; color: number[]; scale: number[] };
  sr?: { sprite: string | null; color: number[]; on: boolean; flip: boolean[]; layer: number };
  rb?: { type: number; g: number; drag: number; adrag: number; con: number; m: number; sim: boolean };
  col?: ColliderData[];
  audio?: {
    clip: string | null; loop: boolean; awake: boolean; vol: number; pitch: number; blend: Curve; spread: Curve; curve: Curve; mode: number; min: number;
    max: number; doppler: number; pan: number; group: string | null;
  };
  ps?: boolean;
  mb?: Record<string, Fields[]>;
  fsm?: string[];
  c?: ObjNode[];
  /** Scene roots: path and level in the room's export. */
  path?: string; level?: string;
}
interface BossData {
  roots: ObjNode[];
  prefabs: Record<string, ObjNode>;
  libs: Record<string, string>;
  tables: Record<string, Fields>;
  sprites: Record<string, { file: string; w: number; h: number; ppu: number; pivot: [number, number] }>;
  room: {
    musicCue?: string; musicSnapshot?: string; musicTransitionTime?: number; atmosCue?: string; atmosSnapshot?: string; transitionTime?: number;
    atmosChannels?: Record<string, string>;
  };
  goRefs: string[];
}

export interface BossConfig {
  /** Folder under public/extracted/bosses (tools/export_boss.py BOSSES). */
  id: string;
  name: string;
  /** Room exports under public/extracted/scenes: the room, then the additive scenes loaded over it. */
  scenes: string[];
  spawn: { x: number; groundY: number; faceRight: boolean };
  /** PlayerData every attempt starts from. */
  playerData?: [string, boolean | number][];
  /** Objects of the rooms the fight doesn't show: sprites, colliders and ParticleSystems by scene path. */
  skip?: RegExp;
  /** Spikes inside the arena: collider names in the room, and where the Knight comes back. */
  hazards?: { names: RegExp; respawn: { x: number; y: number; faceRight: boolean } };
  /** The fight is won (the boss's death sequence is over). */
  won(w: FsmWorld): boolean;
  /** Anything the exported objects don't say. */
  setup?(w: FsmWorld, kit: Kit): void;
}

interface Assets {
  scene: Scene;
  data: BossData;
  fsm: Record<string, FsmData>;
  libs: Record<string, { lib: SpriteLibrary; colliders: SpriteCollider[] | undefined }>;
  sprites: Record<string, StaticSprite>;
  particles: ParticleLib | null;
  levels: string[];
}

const ROOT = "/extracted/bosses";
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
/** "file:pathID|name" → name. */
const refName = (r: unknown) => (typeof r === "string" ? r.slice(r.indexOf("|") + 1) : "");

// ------------------------------------------------------------------------------------------------ loading

async function loadAssets(cfg: BossConfig): Promise<Assets> {
  const base = `${ROOT}/${cfg.id}`;
  const [data, fsm] = await Promise.all([loadJson<BossData>(`${base}/objects.json`), loadJson<Record<string, FsmData>>(`${base}/fsm.json`)]);
  // the fight builds these objects itself: the rooms' static copies are left out
  const paths = data.roots.map((r) => r.path ?? r.n);
  const own = (p: string) => paths.some((r) => p === r || p.startsWith(r + "/")) || !!cfg.skip?.test(p);
  const levels = [...new Set(data.roots.map((r) => r.level ?? ""))].filter(Boolean);
  const [scenes, libs, sprites, particles] = await Promise.all([
    Promise.all(cfg.scenes.map((s) => Scene.load(`/extracted/scenes/${s}`, { skipSprite: own, skipCollider: (_n, p) => own(p) }))),
    Promise.all(Object.entries(data.libs).map(async ([k, dir]) => {
      const lib = await SpriteLibrary.load(dir);
      const c = await loadSpriteColliders(lib, dir);
      return [k, { lib, colliders: c.some((x) => x !== undefined) ? c : undefined }] as const;
    })),
    Promise.all(Object.entries(data.sprites).map(async ([k, m]) => {
      let img: HTMLImageElement | null = null;
      try {
        img = await loadImage(assetUrl(`${base}/sprites/${m.file}`));
      } catch { /* art missing (headless): logic still runs */ }
      return [k, { img, w: m.w, h: m.h, ppu: m.ppu, pivot: m.pivot }] as const;
    })),
    Effects.loadParticles([...levels, ...data.goRefs]),
  ]);
  for (const s of scenes) s.skipLock = own;
  const scene = scenes[0];
  for (const s of scenes.slice(1)) scene.absorb(s);
  for (const [name, t] of Object.entries(data.tables)) {
    if (!t.channelInfos || MUSIC_CUES[name]) continue;
    const cue: Partial<Record<MusicChannel, string>> = {};
    (t.channelInfos as { clip: string | null }[]).forEach((c, i) => c.clip && (cue[MUSIC_CHANNELS[i]] = refName(c.clip)));
    MUSIC_CUES[name] = cue;
  }
  const r = data.room;
  if (r.atmosCue && r.atmosSnapshot && !ATMOS_CUES[r.atmosCue]) ATMOS_CUES[r.atmosCue] = { snapshot: r.atmosSnapshot, channels: r.atmosChannels ?? {} };
  return { scene, data, fsm, libs: Object.fromEntries(libs), sprites: Object.fromEntries(sprites), particles, levels };
}

/** An arena whose fight is built from the exported objects. */
export async function buildBoss(cfg: BossConfig, ctx: BossBuildContext): Promise<Arena> {
  const a = await loadAssets(cfg);
  void ctx.audio?.loadBank(`/extracted/audio/${cfg.id}`, cfg.id);
  const { scene, data } = a;
  const b = scene.data.bounds;
  const camera = sceneCamera(scene);
  // the camera locks the fight's objects carry: one per box, named by the object they belong to
  const locks = camera.sceneLook!.camera.locks;
  const addLocks = (n: ObjNode, x: number, y: number, sx: number, sy: number) => {
    const wx = x + n.p[0] * sx, wy = y + n.p[1] * sy, wsx = sx * n.s[0], wsy = sy * n.s[1];
    const params = n.mb?.CameraLockArea?.[0];
    if (params) for (const c of n.col ?? []) {
      if (c.t !== "box") continue;
      const cx = wx + c.o[0] * wsx, cy = wy + c.o[1] * wsy, hw = Math.abs(c.size![0] * wsx) / 2, hh = Math.abs(c.size![1] * wsy) / 2;
      locks.push({ name: n.id, box: { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh }, params });
    }
    for (const c of n.c ?? []) addLocks(c, wx, wy, wsx, wsy);
  };
  for (const r of data.roots) addLocks(r, 0, 0, 1, 1);

  let fw: FsmWorld | null = null;
  let effects: Effects | null = null;
  const nextTink = new Map<object, number>();
  return {
    name: cfg.name,
    world: scene.world,
    bounds: { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h },
    spawn: cfg.spawn,
    backgroundColor: "#05070c",
    staticScenery: () => scene.drawables,
    scenery: () => effects?.drawables() ?? [],
    cameraTarget: camera,
    hazards: cfg.hazards && scene.data.colliders.concat((scene.data as unknown as { triggers: typeof scene.data.colliders }).triggers ?? []).filter((c) => cfg.hazards!.names.test(c.name) && c.rect).map((c) => ({
      name: c.name, layer: c.layer, isTrigger: true, damage: { amount: 1, hazardType: 2, shadowDashHazard: false },
      box: { x0: c.rect![0], y0: c.rect![1], x1: c.rect![0] + c.rect![2], y1: c.rect![1] + c.rect![3] },
    })),
    hazardRespawn: cfg.hazards?.respawn,
    hazardTink(c, at, direction) {
      if (!fw || Time.time < (nextTink.get(c) ?? 0)) return;
      nextTink.set(c, Time.time + 0.25);
      fw.fight.shake.event("EnemyKillShake");
      for (let i = 0; i < 2; i++) tink(c.box, at, direction, fw.fight); // (each spike object carries TinkEffect twice)
    },
    start(fight: Fight) {
      effects = new Effects(fight, a.particles);
      const kit = new Kit(fight, a, effects, cfg);
      fw = kit.w;
      fight.enemies.push(fw);
      const r = data.room;
      if (r.musicCue) fight.audio?.applyMusicCue(r.musicCue);
      if (r.musicSnapshot) fight.audio?.musicSnapshot(r.musicSnapshot, r.musicTransitionTime ?? 0);
      if (r.atmosCue) fight.audio?.applyAtmosCue(r.atmosCue, r.transitionTime ?? 0);
    },
    update(fight, dt) {
      effects?.update(dt);
      // (a Knight who is already dead doesn't win; his death sequence ends the fight)
      if (fw && !fight.ended && !fight.hero.cState.dead && cfg.won(fw)) fight.end("victory");
    },
  };
}

// ------------------------------------------------------------------------------------------------ building

const ported = new Set([
  // handled elsewhere, without effect here, or only data for other components
  "SpriteFlash", "NonBouncer", "NonThunker", "NonSlider", "PersonalObjectPool", "ExtraDamageable", "PlayMakerCollisionEnter2D", "PlayMakerCollisionStay2D",
  "PlayMakerTriggerStay", "ParticleSystemAutoRecycle", "ParticleSystemAutoDestroy", "SetParticleScale", "KeepWorldScalePositive", "HeroLight",
  "VibrationPlayer", "AutoRecycleSelf", "TriggerEnterEvent", "CollisionEnterEvent",
]);
/** GetComponent finds the first one (each Mantis Lord carries some of these twice). */
const FIRST_ONLY = new Set(["HealthManager", "Recoil", "EnemyDreamnailReaction"]);
const reported = new Set<string>();

export class Kit {
  readonly w: FsmWorld;
  readonly pd: Map<string, boolean | number>;
  /** Scene objects by "level:pathID" (FSM variables that point at them). */
  private ids = new Map<string, GO>();

  constructor(readonly fight: Fight, readonly a: Assets, readonly fx: Effects, readonly cfg: BossConfig) {
    const audio = fight.audio;
    const pd = (this.pd = new Map(cfg.playerData ?? []));
    const w = (this.w = new FsmWorld(fight, a.scene.world, {
      ...audioHost(audio),
      applyMusicCue: (cue) => audio?.applyMusicCue(cue),
      audioSnapshot: (name, t) => audio?.musicSnapshot(name, t),
      spawn: (prefab, pos, rot, z, euler) => this.spawn(prefab, pos, rot, z ?? 0, euler),
      spawnParticles: (kind, pos, n, s0, s1, a0, a1) => this.fling(kind, pos, n, s0, s1, a0, a1),
      cameraEvent: (name) => fx.cameraEvent(name),
      cameraVar: (name, value) => fx.cameraVar(name, value),
      areaTitle: (ev) => fx.bossTitle(ev),
      isBossScene: false,
      input: (name) => fight.hero.input.actions[name],
      playerData: {
        getBool: (n) => {
          const charm = /^equippedCharm_(\d+)$/.exec(n);
          return charm ? fight.hero.playerData.equipped(Number(charm[1])) : !!pd.get(n);
        },
        getInt: (n) => Number(pd.get(n) ?? 0),
        setBool: (n, v) => pd.set(n, v),
        setInt: (n, v) => pd.set(n, v),
      },
    }));
    const g = w.graph;
    fx.bind(g);
    const own = a.data.roots.map((r) => r.path ?? r.n);
    a.levels.forEach((lv) => fx.sceneSystems(lv, (p) => own.some((r) => p === r || p.startsWith(r + "/")) || !!cfg.skip?.test(p)));
    w.cameraGO.nativeEvents.push((n) => fx.cameraEvent(n));
    w.cameraGO.nativeVarSetters.push((_f, v, val) => fx.cameraVar(v, val));
    const title = g.create("Area Title");
    title.activeSelf = false;
    let right = false;
    title.nativeVarSetters.push((_f, v, val) => {
      if (v === "Display Right") right = !!val;
      if (v === "Area Event") fx.bossTitle(String(val), right);
    });
    w.globals.get("AreaTitle").value = title;
    w.globals.get("Hero").value = w.heroGO;
    const gm = g.create("GameManager");
    gm.messages.set("FreezeMoment", (t) => fight.freezeMomentType(Number(t ?? 0)));
    w.globals.get("GameManager").value = gm;
    bridgeHero(fight, w);

    const roots = a.data.roots.map((r) => this.tree(r, null, r.level ?? "", r.path ?? r.n, this.ids));
    cfg.setup?.(w, this);
    for (const r of roots) r.start();
  }

  /** The scene object called `name` (its state survives SetParent and renames nothing). */
  find(name: string) {
    return this.w.graph.findByName(name);
  }

  // ---- prefabs

  /** Object.Instantiate / ObjectPool.Spawn. */
  spawn(name: string, pos: Vec2, rot: number, z: number, euler?: number[]): GO | null {
    const n = this.a.data.prefabs[name];
    switch (name) {
      case "Arrow Prompt": return this.prompt(pos, z);
      case "Slam Effect R": return this.strikesClip(name, "Slam", 18, pos, rot, z);
      case "Death Wave Infected R":
        this.fight.fx.wave(pos.x, pos.y);
        return null;
      case "Block Hit":
        this.fight.fx.block(pos.x, pos.y, rot, z);
        return null;
      case "Strike Nail R":
        this.fight.fx.strike(pos.x, pos.y, z);
        return null;
    }
    // a prefab that is nothing but ParticleSystems runs in the particle engine
    if (!n || (n.ps && !n.fsm && !n.rb)) {
      const go = this.fx.spawn(name, pos, rot, z, euler);
      if (!go && this.fx.pw && !reported.has(name)) {
        reported.add(name);
        console.warn(`[kit] prefab not shown: ${name}`);
      }
      return go;
    }
    const t = this.tree(n, null, n.id, "", new Map());
    t.go.rot = rot;
    t.go.lz = z;
    t.go.activeSelf = true;
    t.go.setPosition(pos.x, pos.y);
    t.start();
    return t.go;
  }

  /** Arrow Prompt (resources #6142, "Prompt Control"): fleurs that open on UP, with the label fading in over 0.4 s. */
  private prompt(pos: Vec2, z: number): GO | null {
    const l = this.a.libs.resources_23333;
    if (!l) return null;
    const p = this.w.graph.create("Arrow Prompt");
    [p.lx, p.ly, p.lz] = [pos.x, pos.y, z];
    p.setAnimation(l.lib, "Blank");
    const label = (p.label = { text: "", y: 0.249, em: 0.667, alpha: 0 });
    let up = false;
    p.nativeVarSetters.push((_f, v, val) => v === "Prompt Name" && (label.text = String(val).toUpperCase()));
    p.nativeEvents.push((ev) => {
      if (ev !== (up ? "DOWN" : "UP")) return;
      up = !up;
      p.anim!.play(up ? "Up" : "Down");
    });
    p.onUpdate = (dt) => (label.alpha = Math.max(0, Math.min(1, label.alpha + (up ? dt : -dt) / 0.4)));
    return p;
  }

  /** A prefab that plays one clip of the "Strikes" library and goes (RecycleAfter2dtkAnimation). */
  private strikesClip(name: string, clip: string, layer: number, pos: Vec2, rot: number, z: number) {
    if (!this.fight.fx.lib) return null;
    const s = this.w.graph.create(name);
    s.layer = layer;
    [s.lx, s.ly, s.lz, s.rot] = [pos.x, pos.y, z, rot];
    s.setAnimation(this.fight.fx.lib, clip);
    s.onUpdate = () => s.anim?.playing || s.destroy();
    return s;
  }

  /** One object of SpawnRandomObjects / FlingUtils.SpawnAndFling. */
  fling(name: string, pos: Vec2, n: number, s0: number, s1: number, a0: number, a1: number) {
    if (!this.a.data.prefabs[name]?.rb) return this.fx.spawnRandom(name, pos, n, s0, s1, a0, a1);
    for (let i = 0; i < Math.max(1, n); i++) {
      const go = this.spawn(name, pos, 0, 0), s = rnd(s0, s1), a = (rnd(a0, a1) * Math.PI) / 180;
      go?.setVelocity(Math.cos(a) * s, Math.sin(a) * s);
    }
  }

  // ---- objects

  /**
   * An exported object with its children. `key`/`path` locate its ParticleSystems. start() runs Awake/OnEnable and
   * attaches the FSMs once the whole tree exists.
   */
  private tree(root: ObjNode, parent: GO | null, key: string, path: string, ids: Map<string, GO>): { go: GO; start(): void } {
    const made: { go: GO; n: ObjNode }[] = [];
    const walk = (n: ObjNode, p: GO | null, pa: string) => {
      const go = this.object(n, p, key, pa, ids);
      made.push({ go, n });
      for (const c of n.c ?? []) walk(c, go, pa ? `${pa}/${c.n}` : c.n);
      return go;
    };
    const go = walk(root, parent, path);
    return {
      go,
      start: () => {
        for (const m of made) for (const [name, list] of Object.entries(m.n.mb ?? {})) for (const f of FIRST_ONLY.has(name) ? list.slice(0, 1) : list) this.component(m.go, m.n, name, f);
        for (const m of made) for (const id of m.n.fsm ?? []) if (this.a.fsm[id]) this.w.addFsm(m.go, bindRefs(this.a.fsm[id], ids));
        for (const m of made) if (m.go.activeInHierarchy) m.go.onEnable?.();
      },
    };
  }

  private object(n: ObjNode, parent: GO | null, key: string, path: string, ids: Map<string, GO>): GO {
    const { w, a } = this;
    const go = w.graph.create(n.n, parent);
    ids.set(n.id, go);
    go.tag = n.tag ?? "Untagged";
    go.layer = n.layer;
    go.activeSelf = n.on !== false;
    [go.lx, go.ly, go.lz] = n.p;
    [go.sx, go.sy] = n.s;
    go.rot = n.rz ?? 0;
    go.ry = n.ry ?? 0;
    if (n.mesh === false) go.meshVisible = false;

    const solid: ColliderData[] = [];
    for (const c of n.col ?? []) {
      const off = { x: c.o[0], y: c.o[1] };
      if (c.t === "box") {
        if (!c.trig) solid.push(c);
        // the solid box is the object's main collider when it has several
        if (!go.box || (go.box.isTrigger && !c.trig)) {
          go.box = { offset: off, size: { x: c.size![0], y: c.size![1] }, isTrigger: c.trig };
          go.colliderEnabled = c.on;
        }
      } else if (c.t === "circle") {
        go.poly = Array.from({ length: 24 }, (_, i) => ({ x: off.x + c.r! * Math.cos((i * Math.PI) / 12), y: off.y + c.r! * Math.sin((i * Math.PI) / 12) }));
        go.colliderEnabled = c.on;
      } else if (c.t === "polygon" && c.paths?.length) {
        const poly = c.paths[0].map(([x, y]) => ({ x: x + off.x, y: y + off.y }));
        if (c.trig || !n.rb) go.poly = poly;
        else go.rigidPolys = c.paths.map((p) => p.map(([x, y]) => ({ x: x + off.x, y: y + off.y })));
        go.colliderEnabled = c.on;
      }
    }

    if (n.tk?.lib && a.libs[n.tk.lib]) {
      const { lib, colliders } = a.libs[n.tk.lib];
      go.setAnimation(lib, undefined, colliders);
      if (n.tk.clip) go.anim!.play(n.tk.clip);
      if (!n.tk.auto) go.anim!.stop();
      go.color = n.tk.color as [number, number, number, number];
      [go.spriteScaleX, go.spriteScaleY] = n.tk.scale;
    } else if (n.sr?.sprite) {
      go.sprite = a.sprites[n.sr.sprite] ?? null;
      go.color = n.sr.color as [number, number, number, number];
      // (HeroLight: a light sprite with the game's light shader, drawn plain it would be a solid disc)
      go.meshVisible = n.sr.on && n.n !== "HeroLight";
      if (n.sr.layer) go.sortLayer = n.sr.layer;
    }

    if (n.rb && n.rb.type !== 2) this.body(go, n);
    else if (solid.length && !inBody(go)) {
      // scenery: solid to everything its layer touches, wherever the object moves
      solid.forEach((c, i) => {
        const o = i ? w.graph.create(`${n.n} ${i}`, go) : go;
        o.layer = n.layer;
        if (i) o.box = { offset: { x: c.o[0], y: c.o[1] }, size: { x: c.size![0], y: c.size![1] }, isTrigger: false };
        o.solidCollider = a.scene.world.add({ name: n.n, box: o.worldBox() as Box, layer: n.layer, enabled: false, friction: c.f ?? 0, movable: true });
      });
    }
    if (n.ps) this.fx.attach(go, key, path);
    if (n.audio) this.audio(go, n.audio);
    return go;
  }

  private body(go: GO, n: ObjNode) {
    const rb = n.rb!, box = go.box, x = go.x, y = go.y;
    let mask = 0;
    for (let l = 0; l < 32; l++) if (layersCollide(n.layer, l)) mask |= 1 << l;
    go.addBody(this.a.scene.world, box ?? { offset: { x: 0, y: 0 }, size: { x: 0, y: 0 }, isTrigger: true }, rb.g, mask);
    go.box = box;
    go.setPosition(x, y);
    go.body!.kinematic = rb.type === 1;
    const c = n.col?.find((k) => !k.trig);
    go.body!.friction = c?.f ?? 0; // (no material: the game's default, FrictionlessSurface)
    if (!(rb.con & 4) && c) go.enableRotation({ polys: go.rigidPolys ?? undefined, angularDamping: rb.adrag });
  }

  private audio(go: GO, s: NonNullable<ObjNode["audio"]>) {
    go.audioSpec = {
      name: go.name, volume: s.vol, pitch: s.pitch, spatialBlend: s.blend, rolloffMode: s.mode, minDistance: s.min, maxDistance: s.max, rolloff: s.curve,
      spread: s.spread, dopplerLevel: s.doppler, panStereo: s.pan, group: s.group,
    } as AudioSourceSpec;
    go.audioClip = s.clip;
    go.audioLoop = s.loop;
    go.audioVolume = s.vol;
    go.audioPitch = s.pitch;
    if (!s.awake || !s.clip) return;
    // PlayOnAwake, as soon as the clip has decoded; stops with the object
    let on = false;
    hook(go, "onEnable", () => (on = true));
    hook(go, "onDisable", () => this.w.graph.host.stopSource(go));
    hook(go, "onUpdate", () => {
      if (!on || !this.fight.audio?.has(s.clip!)) return;
      on = false;
      this.w.graph.host.playSource(go);
    });
  }

  // ---- components

  private component(go: GO, n: ObjNode, name: string, f: Fields) {
    const { fight, fx, w } = this;
    if (f.enabled === false && name !== "DamageHero") return;
    switch (name) {
      case "DamageHero":
        go.damageHero = { amount: f.enabled === false ? 0 : f.damageDealt, hazardType: f.hazardType, shadowDashHazard: !!f.shadowDashHazard };
        break;
      case "Recoil":
        go.recoil = { speedBase: f.recoilSpeedBase, duration: f.recoilDuration, state: 0, dir: 0, speed: 0, time: 0, sweeping: false, preventUp: !!f.preventRecoilUp };
        break;
      case "EnemyDreamnailReaction":
        go.dream = { title: f.convoTitle, amount: f.convoAmount };
        break;
      case "HealthManager":
        this.health(go, n, f);
        break;
      case "TinkEffect":
        tinkEffect(go, fight, fx);
        break;
      case "AlertRange":
        new AlertRange(go);
        break;
      case "Walker": {
        const hero = () => ({ x: fight.hero.body.x, y: fight.hero.body.y });
        const ref = (r: unknown) => (typeof r === "string" ? this.ids.get(r.split("|")[0]) : undefined);
        const range = ref(f.alertRange)?.components.get("AlertRange") as AlertRange | undefined;
        const los = f.lineOfSightDetector ? new LineOfSightDetector(go, range ? [range] : [], hero) : null;
        const walker = new Walker(go, { ...(f as WalkerConfig) }, {
          lineOfSight: los, alertRange: range ?? null, hero, camera: () => ({ x: fight.camera.x, y: fight.camera.y }),
          playAudio: () => go.audioClip && w.graph.host.playSource(go),
          stopAudio: () => w.graph.host.stopSource(go),
        });
        hook(go, "onUpdate", () => {
          los?.update();
          walker.update();
        });
        break;
      }
      case "EnemyBullet":
        this.bullet(go, f);
        break;
      case "GlobControl":
        this.glob(go, f);
        break;
      case "SetZ": {
        let t = 0;
        hook(go, "onEnable", () => (t = f.delayBeforeRandomizing));
        hook(go, "onUpdate", (dt) => {
          if (t <= 0 || (t -= dt) > 0) return;
          const z = f.randomizeFromStartingValue ? go.z : f.z;
          go.lz = (f.dontRandomize ? z : rnd(z, z + 0.0009999)) - (go.parent?.z ?? 0);
        });
        break;
      }
      case "ConstrainPosition":
        hook(go, "onUpdate", () => {
          const x = f.constrainX ? Math.min(f.xMax, Math.max(f.xMin, go.x)) : go.x, y = f.constrainY ? Math.min(f.yMax, Math.max(f.yMin, go.y)) : go.y;
          if (x !== go.x || y !== go.y) go.setPosition(x, y);
        });
        break;
      case "KeepWorldPosition":
        hook(go, "onUpdate", () => go.setPosition(f.keepX ? f.xPosition : go.x, f.keepY ? f.yPosition : go.y));
        break;
      case "SetAngleToVelocity":
        hook(go, "onUpdate", () => {
          if (go.body) go.rot = (Math.atan2(go.body.vy, go.body.vx) * 180) / Math.PI + f.angleOffset;
        });
        break;
      case "RecycleAfter2dtkAnimation":
      case "DeactivateAfter2dtkAnimation":
        hook(go, "onEnable", () => {
          if (f.randomiseRotation) go.rot = Math.floor(rnd(0, 360));
          const c = go.anim?.currentClip;
          if (c) go.anim!.playFromFrame(c.name, 0);
        });
        hook(go, "onUpdate", () => {
          if (go.anim?.playing) return;
          if (name === "RecycleAfter2dtkAnimation") go.recycle();
          else go.setActive(false);
        });
        break;
      case "RandomRotation":
        hook(go, "onEnable", () => (go.rot = rnd(0, 360)));
        break;
      case "RandomScale":
        hook(go, "onEnable", () => (go.sx = go.sy = rnd(f.minScale, f.maxScale)));
        break;
      case "RandomRotationRange":
        hook(go, "onEnable", () => (go.rot = rnd(f.min, f.max)));
        break;
      case "DeactivateIfPlayerdataTrue":
        hook(go, "onEnable", () => this.pd.get(f.boolName) && go.setActive(false));
        break;
      case "DisableAfterTime": {
        let t = 0;
        hook(go, "onEnable", () => (t = f.waitTime));
        hook(go, "onUpdate", (dt) => {
          if ((t -= dt) > 0) return;
          if (f.sendEvent) go.sendEvent(f.sendEvent);
          else go.setActive(false);
        });
        break;
      }
      case "WaveEffectControl": {
        let timer = 0, accel = 0;
        hook(go, "onEnable", () => {
          timer = 0;
          accel = f.accelStart;
          if (!f.doNotPositionZ) go.lz = 0.1;
          if (!f.otherColour) go.color = f.blackWave ? [0, 0, 0, 1] : [1, 1, 1, 1];
        });
        hook(go, "onUpdate", (dt) => {
          accel = Math.max(0.5, accel * 0.95 ** (dt / FIXED_DT)); // (FixedUpdate)
          timer += dt * accel;
          go.sx = go.sy = (1 + timer * 4) * f.scaleMultiplier;
          go.color = [go.color[0], go.color[1], go.color[2], Math.max(0, 1 - timer)];
          if (timer > 1) go.destroy();
        });
        break;
      }
      case "CameraLockArea":
        // (the lock itself is in the camera's list, named by the object's id)
        hook(go, "onEnable", () => fight.camera.setLockEnabled(n.id, true));
        hook(go, "onDisable", () => fight.camera.setLockEnabled(n.id, false));
        if (!go.activeInHierarchy) fight.camera.setLockEnabled(n.id, false);
        break;
      case "MusicRegion":
        go.onTriggerEnter.add((o) => {
          if (o.layer !== Layer.PLAYER) return;
          if (f.enterMusicSnapshot) fight.audio?.musicSnapshot(refName(f.enterMusicSnapshot), f.enterTransitionTime);
          if (f.enterMusicCue) fight.audio?.applyMusicCue(refName(f.enterMusicCue));
        });
        go.onTriggerExit.add((o) => {
          if (o.layer !== Layer.PLAYER) return;
          if (f.exitMusicSnapshot) fight.audio?.musicSnapshot(refName(f.exitMusicSnapshot), f.exitTransitionTime);
          if (f.exitMusicCue) fight.audio?.applyMusicCue(refName(f.exitMusicCue));
        });
        break;
      case "ObjectBounce":
        go.bounceFactor = f.bounceFactor;
        break;
      case "SpinSelfSimple": {
        // AddTorque(-velocity.x × spinFactor) 0.01 s after it appears
        let t = 0;
        hook(go, "onEnable", () => (t = 0.01));
        hook(go, "onUpdate", (dt) => {
          if (t <= 0 || (t -= dt) > 0 || !go.body?.rigid) return;
          go.angularVelocity += ((-go.body.vx * f.spinFactor * FIXED_DT) / go.body.rigid.I) * (180 / Math.PI);
        });
        break;
      }
      default:
        if (!ported.has(name) && !HANDLED_BY_HEALTH.has(name) && !reported.has(name)) {
          reported.add(name);
          console.warn(`[kit] component not ported: ${name} (${go.name})`);
        }
    }
  }

  /** EnemyBullet: stretched along its flight; on terrain or the Knight it stops, plays Impact and is recycled. */
  private bullet(go: GO, f: Fields) {
    let active = false, scale = 1, off = false, t = 0;
    const hit = (n: Vec2, turn: boolean) => {
      active = false;
      go.sx = go.sy = scale;
      go.body!.kinematic = true;
      go.setVelocity(0, 0);
      go.anim!.play("Impact");
      go.rot = !turn || (n.y >= 0.75 && Math.abs(n.x) < 0.5) ? 0 : n.y <= 0.75 && Math.abs(n.x) < 0.5 ? 180 : n.x >= 0.75 ? 270 : 90;
      const s = f.impactSound;
      this.fight.sfx(refName(s.Clip), s.Volume, rnd(s.PitchMin, s.PitchMax), { x: go.x, y: go.y, z: go.z });
      const c = go.anim!.currentClip!;
      t = (c.frames.length - 1) / c.fps;
      off = true;
    };
    hook(go, "onEnable", () => {
      active = true;
      off = false;
      scale = rnd(f.scaleMin, f.scaleMax);
      go.colliderEnabled = true;
      go.body!.kinematic = false;
      go.setVelocity(0, 0);
      go.anim!.play("Idle");
    });
    hook(go, "onUpdate", (dt) => {
      if (active) {
        const { vx, vy } = go.body!, v = Math.hypot(vx, vy) * f.stretchFactor * 0.01;
        go.rot = (Math.atan2(vy, vx) * 180) / Math.PI;
        go.sy = Math.min(1 - v, f.stretchMaxY) * scale;
        go.sx = Math.max(1 + v, f.stretchMinX) * scale;
      } else if (off) {
        go.colliderEnabled = false; // (yield return null)
        if ((t -= dt) <= 0) go.recycle();
      }
    });
    go.onCollisionEnter.add((c) => active && hit(c.normal, true));
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => active && o === this.w.heroBoxGO && hit({ x: 0, y: 0 }, false));
  }

  /** GlobControl: lands on the ground, wobbles when touched and bursts under the nail. */
  private glob(go: GO, f: Fields) {
    let landed = false, broken = false, hide = false;
    const splat = go.find("Splat");
    const burst = () => {
      broken = true;
      const s = f.breakSound, c = f.bloodColorOverride;
      this.fight.sfx(refName(s.Clip), s.Volume, rnd(s.PitchMin, s.PitchMax), { x: go.x, y: go.y, z: go.z });
      void c; // (the override is the default blood's orange)
      this.fx.spawnBlood({ x: go.x, y: go.y }, 4, 5, 5, 20, 80, 100, go.z);
      splat?.setActive(true);
      go.anim!.play(f.breakAnim);
      hide = true;
    };
    hook(go, "onEnable", () => {
      go.sx = go.sy = rnd(f.minScale, f.maxScale);
      splat?.setActive(false);
      landed = broken = false;
    });
    const touch = (c: { normal: Vec2 }) => {
      if (landed || c.normal.y < 0.5) return;
      landed = true;
      // ground under both ends of the glob, or it bursts
      const b = go.worldBox()!, world = this.a.scene.world, len = b.y1 - b.y0 + 0.25;
      const under = (x: number) => world.raycast({ x, y: b.y1 }, { x: 0, y: -1 }, len, 1 << Layer.TERRAIN);
      if (under(b.x0 + 0.1) && under(b.x1 - 0.1)) go.anim!.play(f.landAnim);
      else burst();
    };
    go.onCollisionEnter.add(touch);
    go.onCollisionStay.add(touch);
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => {
      if (!landed || broken) return;
      if (o.tag === "Nail Attack") burst();
      else if (o === this.w.heroBoxGO) go.anim!.play(f.wobbleAnim);
    });
    const detector = go.find("Enemy Detector");
    if (detector) {
      detector.triggerEvents = true;
      detector.onTriggerEnter.add((o) => landed && !broken && o.layer === Layer.ENEMIES && go.anim!.play(f.wobbleAnim));
    }
    hook(go, "onUpdate", () => {
      if (hide && !go.anim!.playing) go.meshVisible = false;
    });
  }

  // ---- health, hits and death

  private health(go: GO, n: ObjNode, f: Fields) {
    const { fight, fx, w } = this;
    const mb = n.mb!;
    // GetComponent returns the first receiver on the object
    const effects = Object.keys(mb).find((k) => k === "EnemyHitEffectsUninfected" || k === "InfectedEnemyEffects");
    const e = effects ? mb[effects][0] : null;
    const eo = e?.effectOrigin ?? [0, 0, 0];
    const at = () => ({ x: go.x, y: go.y, z: go.z });
    let corpse: { go: GO; start(): void } | null = null;
    const dk = Object.keys(mb).find((k) => k === "EnemyDeathEffects" || k === "EnemyDeathEffectsUninfected");
    const d = dk ? mb[dk][0] : null;
    const hm = w.addHealth(go, f.hp, {
      enemyType: f.enemyType,
      strikeEffect: !!f.strikeNailPrefab,
      effectOrigin: { x: f.effectOrigin[0], y: f.effectOrigin[1] },
      hitEffects: effects === "EnemyHitEffectsUninfected" ? (_h: HitInstance, dir: number) => {
        // EnemyHitEffectsUninfected.RecieveHitEffect
        if (e!.sendDamageFlashEvent) go.sendEventRecursive("DAMAGE FLASH");
        const c = e!.enemyDamage;
        fight.sfx(refName(c.Clip), c.Volume, rnd(c.PitchMin, c.PitchMax), at());
        go.flash.play("flashFocusHeal");
        const p = { x: go.x + eo[0], y: go.y + eo[1] };
        this.spawn(refName(e!.uninfectedHitPt), p, [-45, 45, -225, 225][dir] ?? 0, go.z + eo[2]);
        const mid = [0, 90, 180, 270][dir] ?? 0;
        this.ghosts(p, 20, 35, mid - 40, mid + 40, rndInt(2, 3), 10, rndInt(2, 3));
      } : undefined,
      onHit: effects === "InfectedEnemyEffects" ? (_h, dir) => {
        go.sendEventRecursive("DAMAGE FLASH");
        fx.infectedHit({ x: go.x + eo[0], y: go.y + eo[1] }, dir, { x: go.x, y: go.y }, go.z, refName(e!.hitPuffPrefab));
      } : undefined,
      onDeath: (dir, type) => {
        const to = f.sendKilledToName ? this.find(f.sendKilledToName) : typeof f.sendKilledToObject === "string" ? this.ids.get(f.sendKilledToObject.split("|")[0]) : null;
        to?.sendEvent("KILLED");
        if (!d) return go.destroy();
        this.die(go, d, dk!, corpse, dir, type);
      },
    });
    hm.invincible = !!f.invincible;
    hm.invincibleFromDirection = f.invincibleFromDirection;
    hm.preventInvincibleEffect = !!f.preventInvincibleEffect;
    hm.hasSpecialDeath = !!f.hasSpecialDeath;
    hm.damageOverride = !!f.damageOverride;
    const battle = typeof f.battleScene === "string" ? this.ids.get(f.battleScene.split("|")[0]) : null;
    if (battle) go.battleScene = battle;
    // EnemyDeathEffects.PreInstantiate: the corpse waits as an inactive child
    const cn = d?.corpsePrefab ? this.a.data.prefabs[refName(d.corpsePrefab)] : undefined;
    if (cn && !d!.isCorpseRecyclable) {
      corpse = this.tree(cn, go, cn.id, "", new Map());
      corpse.go.activeSelf = false;
      corpse.go.rot = 0;
      corpse.go.lx = d!.corpseSpawnPoint[0] / go.worldScaleX;
      corpse.go.ly = d!.corpseSpawnPoint[1] / go.worldScaleY;
      corpse.go.lz = d!.corpseSpawnPoint[2];
      corpse.start();
    }
  }

  /** FlingUtils.SpawnAndFling of Slash Effect Ghost1 and Ghost2. */
  private ghosts(p: Vec2, s0: number, s1: number, a0: number, a1: number, n1: number, s0b: number, n2: number) {
    for (let i = 0; i < n1; i++) this.fling("Slash Effect Ghost1", p, 1, s0, s1, a0, a1);
    for (let i = 0; i < n2; i++) this.fling("Slash Effect Ghost2", p, 1, s0b, s1, a0, a1);
  }

  /** EnemyDeathEffects.RecieveDeathEvent: the corpse, the burst of its death type and the freeze. */
  private die(go: GO, d: Fields, kind: string, corpse: { go: GO } | null, dir: number | null, type: AttackTypes) {
    const { fight, fx } = this;
    if (corpse) {
      const c = corpse.go, flip = Math.sign(go.sx) || 1;
      const x = go.x + d.corpseSpawnPoint[0], y = go.y + d.corpseSpawnPoint[1], sx = c.sx * go.worldScaleX, sy = c.sy * go.worldScaleY;
      go.children = go.children.filter((k) => k !== c);
      c.parent = null;
      c.sx = sx;
      c.sy = sy;
      c.lz = rnd(0.008, 0.009);
      c.rot = d.rotateCorpse ? go.worldRot : 0;
      c.setPosition(x, y);
      // killed on its side: an upright corpse is centred on the enemy's collider
      if (!d.rotateCorpse && Math.abs(((go.worldRot % 360) + 360) % 360) >= 45) {
        const a = go.worldBox(), b = c.worldBox();
        if (a && b) c.setPosition(x + (a.x0 + a.x1 - b.x0 - b.x1) / 2, y + (a.y0 + a.y1 - b.y0 - b.y1) / 2);
      }
      c.syncBodyShape();
      c.setActive(true);
      if (c.body && !c.body.kinematic) {
        let speed = dir === null ? 0 : d.corpseFlingSpeed, ang = 90;
        const card = dir === null ? 0 : cardinalDirection(dir), face = d.corpseFacesRight ? -1 : 1;
        if (card === 0) {
          ang = d.lowCorpseArc ? 10 : 60;
          c.setScaleX(c.sx * face * flip);
        } else if (card === 2) {
          ang = d.lowCorpseArc ? 170 : 120;
          c.setScaleX(c.sx * -face * flip);
        } else if (card === 3) ang = 270;
        else if (card === 1) {
          ang = rnd(75, 105);
          speed *= 1.3;
        }
        c.setVelocity(Math.cos((ang * Math.PI) / 180) * speed, Math.sin((ang * Math.PI) / 180) * speed);
      }
    }
    // ---- EmitEffects
    const p = { x: go.x + d.effectOrigin[0], y: go.y + d.effectOrigin[1] }, at = { x: go.x, y: go.y, z: go.z };
    // AudioEvent.SpawnAndPlayOneShot plays nothing at volume 0 (these bosses' corpses make the death sound)
    const sound = (e: Fields) => e?.Clip && e.Volume > 0 && fight.sfx(refName(e.Clip), e.Volume, rnd(e.PitchMin, e.PitchMax), at);
    if (kind === "EnemyDeathEffectsUninfected") {
      corpse?.go.flash.play("flashFocusHeal");
      this.spawn(refName(d.uninfectedDeathPt), p, 0, go.z);
      this.ghosts(p, 2, 35, 0, 360, 8, 2, rndInt(2, 3));
      sound(d.enemyDeathSwordAudio);
      sound(d.enemyDamageAudio);
      fx.cameraEvent("EnemyKillShake");
      this.spawn(refName(d.whiteWave), p, 0, go.z);
    } else if (d.enemyDeathType === 5) {
      // LargeInfected
      for (const clip of [d.enemyDeathSwordClip, d.enemyDamageClip]) if (clip) fight.sfx(refName(clip), 1, 0.75, at);
      corpse?.go.flash.play("flashInfected");
      if (d.deathPuffLargePrefab) fx.spawn(refName(d.deathPuffLargePrefab), p, 0, go.z);
      fx.cameraEvent("AverageShake");
      if (d.deathWaveInfectedPrefab) fight.fx.wave(p.x, p.y);
      fx.spawnBlood(p, 75, 80, 20, 25, 0, 360, go.z);
    } else {
      sound(d.enemyDeathSwordAudio);
      sound(d.enemyDamageAudio);
      corpse?.go.flash.play("flashInfected");
      fight.fx.wave(p.x, p.y);
      fx.spawnBlood(p, 8, 10, 15, 20, 0, 360, go.z);
      fx.spawn("Death Puff Med", p, 0, go.z);
      fx.cameraEvent("EnemyKillShake");
    }
    if (d.doKillFreeze && type !== AttackTypes.Generic) fight.freezeMomentType(1);
    if (d.audioSnapshotOnDeath) fight.audio?.musicSnapshot(refName(d.audioSnapshotOnDeath), 2);
    go.destroy();
  }
}

const HANDLED_BY_HEALTH = new Set(["EnemyHitEffectsUninfected", "InfectedEnemyEffects", "EnemyDeathEffects", "EnemyDeathEffectsUninfected"]);
const rndInt = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));

/** Adds a handler after the ones an object already has. */
function hook(go: GO, name: "onEnable" | "onDisable" | "onUpdate", fn: (dt: number) => unknown) {
  const prev = go[name] as ((dt: number) => void) | null;
  (go as unknown as Record<string, (dt: number) => void>)[name] = (dt: number) => {
    prev?.(dt);
    if (!go.destroyed) fn(dt);
  };
}

/** The object or an ancestor has a Rigidbody2D: its colliders belong to that body. */
function inBody(go: GO) {
  for (let g: GO | null = go.parent; g; g = g.parent) if (g.body) return true;
  return false;
}

/** A copy of an FSM whose references to objects of this tree are those objects (each prefab instance has its own). */
function bindRefs(data: FsmData, ids: Map<string, GO>): FsmData {
  const rec = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(rec);
    const r = v as { file?: string; pathID?: number; type?: string };
    if (r.file !== undefined && r.pathID !== undefined) return (r.type === "GameObject" && ids.get(`${r.file}:${r.pathID}`)) || v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rec(x)]));
  };
  return rec(data) as FsmData;
}
