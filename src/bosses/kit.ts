// Builds a fight from the game objects tools/export_boss.py writes: bodies, hitboxes, sprites, health, sounds,
// ParticleSystems and PlayMaker FSMs, plus the small C# components those objects carry (reference/decompiled/*.cs).
import { assetUrl, loadImage, loadJson } from "../engine/assets";
import { ATMOS_CUES, MUSIC_CHANNELS, MUSIC_CUES, type MusicChannel } from "../engine/mixer";
import { type Box, collisionMask, FIXED_DT, Layer, layerMask, layersCollide, type Vec2 } from "../engine/physics";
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
import { bossComponent, IGNORED } from "./components";
import { bridgeHero } from "./heroBridge";
import type { BossBuildContext } from "./registry";
import { sceneCamera } from "./sceneArena";
import { loadSpriteColliders } from "./spriteColliders";
import { Time } from "../engine/time";
import { tink, tinkEffect } from "./tink";

// ------------------------------------------------------------------------------------------------ exported data

export type Fields = Record<string, any>;
interface ColliderData {
  t: "box" | "circle" | "polygon" | "edge"; o: number[]; trig: boolean; on: boolean; size?: number[]; r?: number; paths?: number[][][]; f?: number; b?: number;
}
export interface ObjNode {
  n: string; id: string; tag?: string; layer: number; on?: boolean; p: number[]; rz?: number; ry?: number; s: number[];
  mesh?: boolean;
  tk?: { lib?: string; clip?: string | null; auto?: boolean; color: number[]; scale: number[] };
  sr?: { sprite: string | null; color: number[]; on: boolean; flip: boolean[]; layer: number; order: number; blend?: GlobalCompositeOperation };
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
  /** The parts of the Knight that swim (his "Surface Water" FSM), in rooms with water or acid. */
  knight: ObjNode | null;
  /** Godhome's BossSceneController: the enemies whose deaths end the scene, and the seconds it waits then. */
  bossScene: { bosses: string[]; wait: number } | null;
}

export interface BossConfig {
  /** Folder under public/extracted/bosses (tools/export_boss.py BOSSES). */
  id: string;
  name: string;
  /** Room exports under public/extracted/scenes: the room, then the additive scenes loaded over it. */
  scenes: string[];
  /** (Godhome: where its door puts him.) */
  spawn?: { x: number; groundY: number; faceRight: boolean };
  /** The room's map zone, when something asks for it (DREAM_WORLD…). */
  mapZone?: string;
  /** PlayerData every attempt starts from. */
  playerData?: [string, boolean | number][];
  /** PlayerData that stays for the next attempts, as a save would (the shorter intros of a refight). */
  remember?: string[];
  /** ProxyFSM variables of the Knight that stay for the next attempts ("Faced Radiance"…: the shorter intros). */
  faced?: string[];
  /** Conversations and prompts before the fight: when the FSM rests in one of these states, it goes on at the last one. */
  start?: [object: string, fsm: string, from: string[], to: string][];
  /** Objects of the rooms the fight doesn't show: sprites, colliders and ParticleSystems by scene path. */
  skip?: RegExp;
  /** Veils the scene's "unmasker" FSMs fade out as the Knight enters: root name to Fade Time. */
  unmask?: Record<string, number>;
  /** Where spikes and acid put the Knight before he has met a HazardRespawnTrigger (default: where he starts). */
  respawn?: { x: number; y: number; faceRight: boolean };
  /** The fight is won: the boss's death sequence is over (Godhome: its BossSceneController ends the scene). */
  won?(w: FsmWorld): boolean;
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
  /** The camera locks of the rooms and of the fight's objects. */
  locks: { name: string; params: Record<string, unknown> }[];
}

const ROOT = "/extracted/bosses";
/** The Knight's prefab, in the particle export. */
const KNIGHT = "resources.assets:3916";
/** Values of BossConfig.remember, by "boss:name". */
const remembered = new Map<string, boolean | number>();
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
  for (const s of scenes) {
    s.skipLock = own;
    s.unmask = cfg.unmask ?? {};
  }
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
  return { scene, data, fsm, libs: Object.fromEntries(libs), sprites: Object.fromEntries(sprites), particles, levels, locks: [] };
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
  a.locks = locks as unknown as Assets["locks"];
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

  // Godhome's door drops him to the ground below it, and spikes put him back there
  const door = data.bossScene ? scene.door() : null, level = data.bossScene ? (ctx.level ?? 0) : null;
  const ground = door && scene.world.raycast(door, { x: 0, y: -1 }, 10, layerMask(Layer.TERRAIN));
  const spawn = cfg.spawn ?? (door && ground ? { x: door.x, groundY: ground.point.y, faceRight: true } : null);
  if (!spawn) throw new Error(`${cfg.id}: nowhere to start`);
  let fw: FsmWorld | null = null, won = cfg.won;
  let effects: Effects | null = null;
  const nextTink = new Map<string, number>();
  return {
    name: cfg.name,
    world: scene.world,
    bounds: { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h },
    spawn,
    backgroundColor: "#05070c",
    staticScenery: () => scene.drawables,
    scenery: () => effects?.drawables() ?? [],
    cameraTarget: camera,
    hazards: scene.hazards((path) => data.roots.some((r) => path === r.path || path.startsWith(`${r.path}/`))),
    hazardRespawn: cfg.respawn ?? (door ? { ...door.respawn, faceRight: true } : undefined),
    respawnTriggers: scene.hazardRespawns(),
    hazardTink(c, at, direction) {
      if (!fw || !c.tinks || Time.time < (nextTink.get(c.name) ?? 0)) return;
      nextTink.set(c.name, Time.time + 0.25);
      fw.fight.shake.event("EnemyKillShake");
      for (let i = 0; i < c.tinks; i++) tink(c.poly ? null : c.box, at, direction, fw.fight);
    },
    start(fight: Fight) {
      effects = new Effects(fight, a.particles);
      fight.hero.bossLevel = level;
      const kit = new Kit(fight, a, effects, cfg, level);
      fw = kit.w;
      won ??= bossSceneEnd(data.bossScene!, kit);
      fight.enemies.push(fw);
      const r = data.room;
      if (r.musicCue) fight.audio?.applyMusicCue(r.musicCue);
      if (r.musicSnapshot) fight.audio?.musicSnapshot(r.musicSnapshot, r.musicTransitionTime ?? 0);
      if (r.atmosCue) fight.audio?.applyAtmosCue(r.atmosCue, r.transitionTime ?? 0);
    },
    update(fight, dt) {
      for (const s of [scene, ...scene.merged]) s.clock += dt;
      effects?.update(dt);
      // (a Knight who is already dead doesn't win; his death sequence ends the fight)
      if (fw && !fight.ended && !fight.hero.cState.dead && won?.(fw)) fight.end("victory");
    },
  };
}

/** BossSceneController: some seconds after the last of its bosses died, or after EndGGBossScene, the scene is over. */
function bossSceneEnd({ bosses, wait }: { bosses: string[]; wait: number }, kit: Kit): (w: FsmWorld) => boolean {
  let at: number | null = null, left = bosses.length;
  for (const id of bosses) {
    const health = kit.ids.get(id)?.health;
    if (!health) throw new Error(`${kit.cfg.id}: a boss is missing`);
    health.onDeathEvent.push(() => left--);
  }
  return (w) => {
    if (at === null && (w.graph.ended || (bosses.length && left <= 0))) at = Time.time;
    return at !== null && Time.time - at >= wait;
  };
}

// ------------------------------------------------------------------------------------------------ building

const ported = new Set([
  // handled elsewhere, without effect here, or only data for other components
  "EnemyHitEffectsGhost", "EnemyHitEffectsBlackKnight", "EnemyHitEffectsShade", "EnemyHitEffectsArmoured", "EnemyDeathEffectsNoEffect", "EnemyDeathEffectsBlackKnight",
  "EnemyDeathEffectsBubble",
  "SpriteFlash", "NonThunker", "NonSlider", "PersonalObjectPool", "ExtraDamageable", "PlayMakerCollisionEnter2D", "PlayMakerCollisionStay2D",
  "PlayMakerTriggerStay", "ParticleSystemAutoRecycle", "ParticleSystemAutoDestroy", "SetParticleScale", "KeepWorldScalePositive", "HeroLight",
  "VibrationPlayer", "AutoRecycleSelf", "TriggerEnterEvent", "CollisionEnterEvent", "ObjectPoolSetting", "ParticleSystemCollisionLagFix", "ConveyorMovement", "Roof",
]);
/** GetComponent finds the first one (each Mantis Lord carries some of these twice). */
const FIRST_ONLY = new Set(["HealthManager", "Recoil", "EnemyDreamnailReaction"]);
const reported = new Set<string>();

export class Kit {
  readonly w: FsmWorld;
  readonly pd: Map<string, boolean | number>;
  /** Scene objects by "level:pathID" (FSM variables that point at them). */
  readonly ids = new Map<string, GO>();
  /** Real outlines of solid polygons that block as boxes. */
  readonly solidOutline = new Map<GO, Vec2[]>();

  constructor(readonly fight: Fight, readonly a: Assets, readonly fx: Effects, readonly cfg: BossConfig, readonly level: number | null) {
    const mapZone = cfg.mapZone ?? (level === null ? undefined : "GODS_GLORY");
    fx.noGeo = level !== null; // GeoControl: none in Godhome
    const audio = fight.audio;
    const pd = (this.pd = new Map(cfg.playerData ?? []));
    for (const n of cfg.remember ?? []) pd.set(n, remembered.get(`${cfg.id}:${n}`) ?? false);
    const w = (this.w = new FsmWorld(fight, a.scene.world, {
      ...audioHost(audio),
      applyMusicCue: (cue) => audio?.applyMusicCue(cue),
      audioSnapshot: (name, t) => audio?.musicSnapshot(name, t),
      spawn: (prefab, pos, rot, z, euler) => this.spawn(prefab, pos, rot, z ?? 0, euler),
      spawnParticles: (kind, pos, n, s0, s1, a0, a1, _o, event) => this.fling(kind, pos, n, s0, s1, a0, a1, event),
      cameraEvent: (name) => fx.cameraEvent(name),
      cameraVar: (name, value) => fx.cameraVar(name, value),
      areaTitle: (ev) => fx.bossTitle(ev),
      bossLevel: level,
      mapZone,
      input: (name) => fight.hero.input.actions[name],
      playerData: {
        getBool: (n) => {
          const charm = /^equippedCharm_(\d+)$/.exec(n);
          if (n === "hasAcidArmour") return fight.loadout.abilities.ismasTear;
          return charm ? fight.hero.playerData.equipped(Number(charm[1])) : !!pd.get(n);
        },
        // (hp_scaler: health follows the nail upgrades)
        getInt: (n) => (n === "nailSmithUpgrades" ? fight.hero.playerData.nailSmithUpgrades : Number(pd.get(n) ?? 0)),
        setBool: (n, v) => {
          pd.set(n, v);
          if (cfg.remember?.includes(n)) remembered.set(`${cfg.id}:${n}`, v);
        },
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
    gm.messages.set("GetCurrentMapZone", () => mapZone ?? "");
    for (const n of ["AwardAchievement", "CheckCharmAchievements", "SaveLevelState", "AddToScenesVisited", "StoryRecord_defeated", "QueueAchievement", "AwardQueuedAchievements", "AwardQueuedAchievement",
      "CountCharms", "CheckAllAchievements", "SetPlayerDataBool", "ChangeToScene", "TimePasses", "EquipCharm", "AddToFlameList", "StoryRecord_acquired"]) gm.messages.set(n, () => {});
    gm.messages.set("FreezeMoment", (t) => fight.freezeMomentType(Number(t ?? 0)));
    w.globals.get("GameManager").value = gm;
    bridgeHero(fight, w);

    if (a.data.knight) this.swimmer(a.data.knight);
    const roots = a.data.roots.map((r) => this.tree(r, null, r.level ?? "", r.path ?? r.n, this.ids));
    this.talk();
    this.proxyFsm();
    cfg.setup?.(w, this);
    for (const r of roots) r.start();
  }

  /** Conversations are skipped: the text box reports its end a frame later, a question is answered with yes. */
  private talk() {
    const g = this.w.graph;
    for (const [n, ev] of [["DialogueText", "CONVO_FINISH"], ["DialogueTextYN", "YES"]] as const) {
      const box = g.create(n);
      let open = false;
      box.messages.set("StartConversation", () => void (open = true));
      box.onUpdate = () => {
        if (!open) return;
        open = false;
        for (const f of g.allFsms()) if (f.go.activeInHierarchy) f.event(ev);
      };
      this.w.globals.get(n).value = box;
    }
    this.w.globals.get("DialogueManager").value = g.create("DialogueManager");
  }

  /** The Knight's own "Surface Water" FSM, with the objects on him it uses; water and acid send it SURFACE ENTER. */
  private swimmer(n: ObjNode) {
    const { w, fight } = this, hero = w.heroGO, path = (c: ObjNode) => this.tree(c, hero, KNIGHT, c.n, this.ids);
    const parts = (n.c ?? []).map(path);
    for (const p of parts) p.start();
    for (const id of n.fsm ?? []) w.addFsm(hero, bindRefs(this.a.fsm[id], this.ids));
    fight.hero.onFsmEvent = (ev) => hero.sendEvent(ev);
  }

  /** The Knight's "ProxyFSM": a few bools the fights leave on him, and the steps of BossConfig.start. */
  private proxyFsm() {
    const { w, cfg } = this, hero = w.heroGO, key = (v: string) => `${cfg.id}:${v}`;
    for (const v of cfg.faced ?? []) hero.nativeVars.set(`ProxyFSM/${v}`, remembered.get(key(v)) ?? false);
    hero.nativeVarSetters.push((fsm, v, val) => {
      if (fsm !== "ProxyFSM") return;
      hero.nativeVars.set(`ProxyFSM/${v}`, val);
      if (cfg.faced?.includes(v)) remembered.set(key(v), !!val);
    });
    if (!cfg.start) return;
    const steps = [...cfg.start], guide = w.graph.create("Start");
    guide.onUpdate = () => {
      for (const s of [...steps]) {
        const f = this.find(s[0])?.fsm(s[1]);
        if (!f || !s[2].includes(f.stateName)) continue;
        f.setState(s[3]);
        steps.splice(steps.indexOf(s), 1);
      }
    };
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
      case "Slam Effect":
        return this.fx.spawn(name, pos, rot, z, euler);
      case "Slam Effect R": return this.strikesClip(name, "Slam", 18, pos, rot, z);
      case "Death Wave Infected R":
        this.fight.fx.wave(pos.x, pos.y);
        return null;
      case "Block Hit":
      case "Block Hit Silent":
        this.fight.fx.block(pos.x, pos.y, rot, z);
        return null;
      case "Strike Nail R":
        this.fight.fx.strike(pos.x, pos.y, z);
        return null;
    }
    // a prefab that is nothing but ParticleSystems runs in the particle engine
    if (!n || (n.ps && !n.fsm && !n.rb)) {
      if (!n && this.fight.prefabFx.has(name)) {
        this.fight.prefabFx.spawn(name, { x: pos.x, y: pos.y, z }, { rot });
        return null;
      }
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
  fling(name: string, pos: Vec2, n: number, s0: number, s1: number, a0: number, a1: number, event?: string) {
    if (!this.a.data.prefabs[name]?.rb) return this.fx.spawnRandom(name, pos, n, s0, s1, a0, a1);
    for (let i = 0; i < Math.max(1, n); i++) {
      const go = this.spawn(name, pos, 0, 0), s = rnd(s0, s1), a = (rnd(a0, a1) * Math.PI) / 180;
      go?.setVelocity(Math.cos(a) * s, Math.sin(a) * s);
      if (event) go?.sendEvent(event);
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
        for (const m of made) if (m.go.activeInHierarchy) m.go.wakeBody();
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
    if (n.layer === Layer.INTERACTIVE_OBJECT && n.col) go.nailTarget = true;
    // several colliders: the first (solid) one is the object's, each other one sits on a child of its own.
    // (a body with solid colliders keeps them together: its shapes are built below)
    const all = n.col ?? [], split = all.length > 1 && !(n.rb && all.some((c) => !c.trig));
    const main = split ? (all.find((c) => !c.trig) ?? all[0]) : null;
    if (split) for (const c of all) if (c !== main) this.moreCollider(go, n, c);
    if (all.length) go.kinds = new Set((main ? [main] : all).map((c) => c.t));
    for (const c of main ? [main] : all) {
      const off = { x: c.o[0], y: c.o[1] };
      if (c.t === "box") {
        if (!c.trig) solid.push(c);
        // the solid box is the object's main collider when it has several
        if (!go.box || (go.box.isTrigger && !c.trig)) {
          go.box = { offset: off, size: { x: c.size![0], y: c.size![1] }, isTrigger: c.trig };
          go.colliderEnabled = c.on;
        }
      } else if (c.t === "circle") {
        if (n.rb && !c.trig) {
          go.circle = { offset: off, r: c.r!, friction: c.f };
          go.polySolid = true;
        }
        go.poly = Array.from({ length: 24 }, (_, i) => ({ x: off.x + c.r! * Math.cos((i * Math.PI) / 12), y: off.y + c.r! * Math.sin((i * Math.PI) / 12) }));
        go.colliderEnabled = c.on;
      } else if (c.t === "polygon" && c.paths?.length) {
        const poly = c.paths[0].map(([x, y]) => ({ x: x + off.x, y: y + off.y }));
        if (!c.trig && !n.rb && inBody(go)) go.solidPolys = c.paths.map((p) => p.map(([x, y]) => ({ x: x + off.x, y: y + off.y })));
        go.polySolid = !c.trig;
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
      go.spriteOrder = n.sr.order;
      go.spriteBlend = n.sr.blend ?? null;
    }

    // a solid polygon in the scenery (Roof Collider Battle) blocks with its bounds: World's solids are boxes
    if (!n.rb && go.polySolid && go.poly && !inBody(go)) {
      this.boxed(go);
      go.solidCollider = a.scene.world.add({ name: n.n, box: go.worldBox() as Box, layer: n.layer, enabled: false, friction: 0, movable: true });
    }
    if (solid.length + (n.col?.some((c) => c.t === "circle" && !c.trig) ? 1 : 0) && !n.rb && inBody(go) && layersCollide(n.layer, Layer.TERRAIN)) {
      const c = n.col!.find((k) => !k.trig && k.t !== "polygon")!, r = c.r ?? 0;
      go.partBox = { offset: { x: c.o[0], y: c.o[1] }, size: c.size ? { x: c.size[0], y: c.size[1] } : { x: 2 * r, y: 2 * r } };
      for (let p = go.parent; p; p = p.parent) if (p.body) { p.solidParts.push(go); break; }
    }
    // the flies' "Bouncer" (layer 24) is solid only against other bouncers
    if (n.layer === 24 && !n.rb && solid.length && inBody(go)) {
      let p = go.parent;
      while (p && !p.body) p = p.parent;
      if (p && !p.detector) w.addDetector(p, { x: n.p[0] + solid[0].o[0], y: n.p[1] + solid[0].o[1] }, { x: solid[0].size![0], y: solid[0].size![1] }, 24);
    }
    if (n.rb && n.rb.type !== 2) this.body(go, n);
    else if (solid.length && !inBody(go)) {
      // scenery: solid to everything its layer touches, wherever the object moves
      go.solidCollider = a.scene.world.add({ name: n.n, box: go.worldBox() as Box, layer: n.layer, enabled: false, friction: solid[0].f ?? 0, movable: true });
    }
    if (n.ps) this.fx.attach(go, key, path);
    if (n.audio) this.audio(go, n.audio);
    return go;
  }

  private moreCollider(go: GO, n: ObjNode, c: ColliderData) {
    const k = this.w.graph.create(`${n.n} (collider ${go.moreColliders.length + 1})`, go), at = (x: number, y: number) => ({ x: x + c.o[0], y: y + c.o[1] });
    k.layer = n.layer;
    k.colliderOf = go;
    k.meshVisible = false;
    k.colliderEnabled = c.on;
    k.kinds = new Set([c.t]);
    go.moreColliders.push(k);
    if (c.t === "box") k.box = { offset: at(0, 0), size: { x: c.size![0], y: c.size![1] }, isTrigger: c.trig };
    else if (c.t === "circle") k.poly = Array.from({ length: 24 }, (_, i) => at(c.r! * Math.cos((i * Math.PI) / 12), c.r! * Math.sin((i * Math.PI) / 12)));
    else if (c.paths?.length) k.poly = c.paths[0].map(([x, y]) => at(x, y));
    k.polySolid = !!k.poly && !c.trig;
    if (c.trig || inBody(go)) return;
    if (k.poly) this.boxed(k);
    k.solidCollider = this.a.scene.world.add({ name: n.n, box: k.worldBox() as Box, layer: n.layer, enabled: false, friction: c.f ?? 0, movable: true });
  }

  /** A solid polygon in the scenery blocks with its bounds: World's solids are boxes. */
  private boxed(go: GO) {
    const xs = go.poly!.map((p) => p.x), ys = go.poly!.map((p) => p.y), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    go.box = { offset: { x: x0 + w / 2, y: y0 + h / 2 }, size: { x: w, y: h }, isTrigger: false };
    this.solidOutline.set(go, go.poly!);
    go.poly = null;
  }

  private body(go: GO, n: ObjNode) {
    const rb = n.rb!, box = go.box, x = go.x, y = go.y;
    go.addBody(this.a.scene.world, box ?? { offset: { x: 0, y: 0 }, size: { x: 0, y: 0 }, isTrigger: true }, rb.g, collisionMask(n.layer));
    go.box = box;
    go.asleep = true;
    go.setPosition(x, y);
    go.body!.kinematic = rb.type === 1;
    go.body!.drag = rb.drag;
    const c = n.col?.find((k) => !k.trig);
    go.body!.friction = c?.f ?? 0; // (no material: the game's default, FrictionlessSurface)
    const compound = (k: ObjNode) => !k.rb && !!k.col?.some((q) => !q.trig && (q.t === "polygon" || (q.t === "box" && n.layer === Layer.CORPSE)));
    if (!(rb.con & 4) && c) go.enableRotation({ polys: go.rigidPolys ?? (c.t === "circle" ? [] : undefined), angularDamping: rb.adrag });
    else if (n.c?.some(compound)) {
      // frozen rotation, but children's colliders are part of the body: all of them meet the ground
      const own = box && !box.isTrigger;
      go.enableRotation({ polys: own ? undefined : [], frozen: true });
    }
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
        tinkEffect(go, fight, fx, !f.useNailPosition && !!n.col?.some((c) => c.t === "box"));
        break;
      case "NonBouncer":
        go.nonBouncer = f.active !== false && f.active !== 0;
        go.messages.set("SetActive", (v) => (go.nonBouncer = !!v));
        break;
      case "SetZRandom":
        hook(go, "onEnable", () => (go.lz = rnd(f.zMin, f.zMax) - (go.parent?.z ?? 0)));
        break;
      case "SimpleSpriteFade":
      case "SimpleFadeOut": {
        // the sprite's colour goes to another one (SimpleFadeOut: to clear), then the object goes
        const from = [...go.color], c = f.fadeInColor as { r: number; g: number; b: number; a: number } | undefined;
        const to = name === "SimpleFadeOut" ? [from[0], from[1], from[2], 0] : [c!.r, c!.g, c!.b, c!.a];
        let t = -1;
        hook(go, "onEnable", () => {
          t = name === "SimpleFadeOut" ? (f.waitForCall ? -1 : 0) : f.fadeInOnStart ? 0 : -1;
          go.color = [...from] as GO["color"];
        });
        hook(go, "onUpdate", (dt) => {
          if (t < 0) return;
          t += dt;
          const k = Math.min(1, t / f.fadeDuration);
          go.color = from.map((v, i) => v + (to[i] - v) * k) as GO["color"];
          if (k < 1) return;
          t = -1;
          if (f.recycleOnFadeIn) go.recycle();
          else if (name === "SimpleFadeOut" || f.deactivateOnFadeIn) go.setActive(false);
        });
        break;
      }
      case "SpellGetOrb":
        this.spellOrb(go);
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
        for (const end of ["Min", "Max"]) go.messages.set(`SetX${end}`, (x: number) => {
          for (const l of this.a.locks) if (l.name === n.id) l.params[`cameraX${end}`] = x;
        });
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
        go.messages.set("StopBounce", () => (go.bounceFactor = 0));
        go.messages.set("StartBounce", () => (go.bounceFactor = f.bounceFactor));
        if (f.playSound) go.onBounce = () => {
          const clip = refName(f.clips[Math.floor(rnd(0, f.clips.length - 1))]);
          go.audioPitch = rnd(f.pitchMin, f.pitchMax);
          if (clip) w.graph.host.playOneShot(go, clip, go.audioVolume);
        };
        break;
      case "SpinSelfSimple": {
        // AddTorque(-velocity.x × spinFactor) 0.01 s after it appears
        let t = 0;
        go.messages.set("DoSpin", () => (t = 1e-6));
        hook(go, "onEnable", () => (t = 0.01));
        hook(go, "onUpdate", (dt) => {
          if (t <= 0 || (t -= dt) > 0 || !go.body?.rigid?.I) return;
          go.angularVelocity += ((-go.body.vx * f.spinFactor * FIXED_DT) / go.body.rigid.I) * (180 / Math.PI);
        });
        break;
      }
      default:
        if (bossComponent(this, go, n, name, f)) break;
        if (!ported.has(name) && !IGNORED.has(name) && !HANDLED_BY_HEALTH.has(name) && !reported.has(name)) {
          reported.add(name);
          console.warn(`[kit] component not ported: ${name} (${go.name})`);
        }
    }
  }

  /** LineOfSightDetector on its own (the Walker makes the one it needs). */
  lineOfSight(go: GO, ranges: (GO | null)[]) {
    const all = () => ranges.map((r) => r?.components.get("AlertRange")).filter(Boolean) as AlertRange[];
    let los: LineOfSightDetector | null = null;
    hook(go, "onUpdate", () => {
      los ??= new LineOfSightDetector(go, all(), () => ({ x: this.fight.hero.body.x, y: this.fight.hero.body.y }));
      los.update();
    });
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
    // DestroyEnemyBullet: the Dreamshield's Shield Hit FSM
    go.components.set("EnemyBullet", { OrbitShieldHit: (from: Vec2) => {
      if (!active) return;
      const d = Math.hypot(go.x - from.x, go.y - from.y) || 1;
      hit({ x: (go.x - from.x) / d, y: (go.y - from.y) / d }, true);
    } });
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

  /** SpellGetOrb: drifts away from the pickup, waits, then zooms into the point it came from. */
  private spellOrb(go: GO) {
    let state = 0, timer = 0, lerp = 0, accel = 0.5, idle = 0, home = { x: 0, y: 0 }, from = { x: 0, y: 0 }, fresh = true;
    const size = rnd(0.3, 0.7);
    hook(go, "onEnable", () => {
      home = { x: go.x, y: go.y };
      const v = rnd(3, 20), a = rnd(0, 2 * Math.PI);
      go.setVelocity(v * Math.cos(a) * 1.25, v * Math.sin(a));
    });
    hook(go, "onUpdate", (dt) => {
      if (fresh) { // Start
        fresh = false;
        go.setPosition(go.x + rnd(-0.1, 0.1), go.y + rnd(-0.2, 0.2));
        go.lz = rnd(-6, 6) - (go.parent?.z ?? 0);
        idle = rnd(2.5, 4.5);
        go.sx = go.sy = size;
      }
      if (state === 0) {
        if ((timer += dt) < idle) return;
        go.setVelocity(0, 0);
        from = { x: go.x, y: go.y };
        state = 1;
        go.find("Pt Idle")?.particles?.stop?.();
      } else if (state === 1) {
        const k = Math.min(1, lerp);
        go.setPosition(from.x + (home.x - from.x) * k, from.y + (home.y - from.y) * k);
        lerp += dt * accel;
        accel += dt * 12;
        if (lerp < 1) return;
        state = 2;
        go.meshVisible = false;
        go.find("Orb Get")?.setActive(true);
      }
    });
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
    const effects = Object.keys(mb).find((k) => k.startsWith("EnemyHitEffects") || k === "InfectedEnemyEffects");
    const e = effects ? mb[effects][0] : null;
    const eo = e?.effectOrigin ?? [0, 0, 0];
    const at = () => ({ x: go.x, y: go.y, z: go.z });
    let corpse: { go: GO; start(): void } | null = null;
    const dk = Object.keys(mb).find((k) => k.startsWith("EnemyDeathEffects"));
    const d = dk ? mb[dk][0] : null;
    // HPScale.GetScaledHP: the health it has at this level of Godhome, where it has one of its own
    const scaled = this.level === null ? 0 : f.hpScale[`level${this.level + 1}`];
    const hm = w.addHealth(go, scaled > 0 ? scaled : f.hp, {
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
      } : effects && effects !== "InfectedEnemyEffects" ? (_h: HitInstance, dir: number) => this.hitEffects(go, effects, e!, dir) : undefined,
      sendHitTo: typeof f.sendHitTo === "string" ? this.ids.get(f.sendHitTo.split("|")[0]) : undefined,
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

  /** RecieveHitEffect of EnemyHitEffectsGhost, …BlackKnight, …Shade and …Armoured. */
  private hitEffects(go: GO, kind: string, e: Fields, dir: number) {
    const p = { x: go.x + e.effectOrigin[0], y: go.y + e.effectOrigin[1] }, z = go.z + e.effectOrigin[2], mid = [0, 90, 180, 270][dir] ?? 0;
    const sound = (c: Fields) => c?.Clip && this.fight.sfx(refName(c.Clip), c.Volume, rnd(c.PitchMin, c.PitchMax), { x: go.x, y: go.y, z: go.z });
    if (kind !== "EnemyHitEffectsArmoured") go.sendEventRecursive("DAMAGE FLASH");
    sound(e.enemyDamage);
    if (kind === "EnemyHitEffectsGhost") {
      go.flash.play("flashFocusHeal");
      this.spawn(refName(e.ghostHitPt), p, [-22.5, 70, 160, -110][dir] ?? 0, z);
      this.ghosts(p, 20, 35, mid - 40, mid + 40, rndInt(2, 3), 20, rndInt(2, 3));
    } else if (kind === "EnemyHitEffectsBlackKnight") {
      go.flash.play("flashInfected");
      this.spawn(refName(e.hitFlashOrange), p, 0, z);
      this.spawn(refName(e.hitPuffLarge), p, 0, z, [[0, 90, 270], [270, 90, 270], [180, 90, 270], [-72.5, -180, -180]][dir]);
    } else if (kind === "EnemyHitEffectsArmoured") {
      go.flash.play("flashArmoured");
      if (e.dustHit) this.spawn(refName(e.dustHit), p, 0, -0.01, [[180, 90, 270], [270, 90, 270], [0, 90, 270], [-72.5, -180, -180]][dir]);
      this.find(refName(e.armourHit))?.sendEvent(`ARMOUR HIT ${"RULD"[dir]}`);
    } else {
      sound(e.hollowShadeStartled);
      sound(e.heroDamage);
      go.color = [0, 0, 0, 1];
      go.messages.get("ColorReturnNeutral")?.();
      this.spawn(refName(e.hitFlashBlack), p, 0, z);
      this.spawn(refName(e.hitShade), p, 0, z, [[0, 90, 0], [-90, 90, 0], [0, -90, 0], [-90, 90, 0]][dir]);
      for (const k of ["slashEffectGhostDark1", "slashEffectGhostDark2"]) for (let i = rndInt(2, 3); i > 0; i--) this.fling(refName(e[k]), p, 1, 20, 35, mid - 40, mid + 40);
      for (let i = 0; i < 3; i++) {
        const s = this.spawn(refName(e.slashEffectShade), p, [rnd(-30, 30), rnd(60, 120), rnd(-30, 30), rnd(-120, -60)][dir] ?? 0, z);
        if (s) s.sx = rnd(1, 1.75) * (dir === 2 ? -1 : 1);
      }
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
    } else if (kind === "EnemyDeathEffectsNoEffect") {
      corpse?.go.flash.play("flashFocusHeal");
      go.destroy();
      return; // (no freeze either)
    } else if (kind === "EnemyDeathEffectsBubble") {
      corpse?.go.flash.play("flashFocusHeal");
      fx.cameraEvent("EnemyKillShake");
      fight.freezeMomentType(1);
      this.spawn(refName(d.bubblePopPrefab), p, 0, go.z);
    } else if (kind === "EnemyDeathEffectsBlackKnight") {
      corpse?.go.flash.play("flashFocusHeal");
      this.spawn(refName(d.deathPuffLargePrefab), p, 0, go.z);
      sound(d.enemyDeathSwordAudio);
      sound(d.enemyDamageAudio);
      fx.cameraEvent("AverageShake");
      fight.fx.wave(p.x, p.y);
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
export function hook(go: GO, name: "onEnable" | "onDisable" | "onUpdate" | "onFixedUpdate", fn: (dt: number) => unknown) {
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
