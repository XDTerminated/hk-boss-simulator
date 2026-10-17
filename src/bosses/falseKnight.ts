// False Knight — Forgotten Crossroads (Crossroads_10 + the additive Crossroads_10_boss), the original arena.
// Every behaviour runs from the game's own PlayMaker FSMs (public/extracted/fsm/false_knight/*.json); the native
// components the FSMs lean on (HealthManager, EnemyHitEffectsArmoured, InfectedEnemyEffects, TinkEffect,
// RecycleAfter2dtkAnimation, DeactivateAfter2dtkAnimation, RandomScale, MusicRegion, CameraLockArea, tk2d sprite
// colliders…) are reproduced here from their decompiled sources. Object values come from
// reference/extracted/false_knight/*.json (see reference/false_knight_notes.md).
import { assetUrl, loadImage, loadJson } from "../engine/assets";
import { type Collider, Layer, layerMask, type Vec2 } from "../engine/physics";
import { SpriteLibrary } from "../engine/tk2d";
import { Time } from "../engine/time";
import { AttackTypes, cardinalDirection, type HitInstance } from "../enemy/healthManager";
import type { Arena, Fight } from "../game/fight";
import type { GO, SpriteCollider, StaticSprite } from "../fsm/gameObject";
import { FsmWorld, loadFsm } from "../fsm/fsmWorld";
import { AlertRange, LineOfSightDetector, Walker } from "../fsm/walker";
import type { FsmData } from "../fsm/types";
import { Effects } from "../render/effects";
import type { ParticleLib } from "../render/particles";
import { Scene } from "../render/scene";
import type { BossEntry } from "./registry";
import { sceneCamera } from "./sceneArena";
import { audioHost } from "../fsm/host";
import { AUDIO_PLAYER_ACTOR, BLOCK_HIT, BREAKABLE_WALL, FALSE_KNIGHT, MACE_HEAD_BUG, STUN_EFFECT, ZOMBIE } from "../engine/audioSources";

const BASE = "/extracted/scenes/Crossroads_10";
const BOSS = "/extracted/scenes/Crossroads_10_boss";
const FSM = "/extracted/fsm/false_knight";
const LIB = "/extracted/enemies/false_knight";
const PROPS = `${LIB}/props`;

const FSM_FILES = [
  "False Knight New__FalseyControl", "False Knight New__Check Health", "Head__Health Check", "Hitter__Damage Flash",
  "Armour Hit__Effect Control", "Battle Scene__Battle Control", "FK Floor__Floor Control", "FK Barrel Summon__summon",
  "Falling Barrel__Fall Barrel Control", "Falling Barrel__damages_enemy", "Shockwave Wave__shockwave",
  "Shockwave Spurt__Damage timing", "Shockwave Spurt L__Damage timing", "Shockwave Spurt L__y rotate",
  "Stun Effect__Stun Effect", "FK Saver__Control", "Escape Checker__Control", "Fk Break Wall__Control",
  "Breakable__Break", "Breakable__Activation FX", "Piece 1__FSM", "Piece 2__FSM",
  "Battle Gate__BG Control", "Battle Gate 1__BG Control", "Battle Gate 2__BG Control", "Battle Gate 2 (1)__BG Control",
  "Battle Gate 3__BG Control", "Zombie Barger__Zombie Swipe", "Zombie Hornhead__Zombie Swipe", "Zombie Runner__Zombie Swipe",
  "Staff Head__Mace Control", "Mace Head Bug__Mace Control", "Mace Head Bug__enemy_dreamnail_reaction",
];

/**
 * The three husks the Battle Scene places in the arena (Battle Scene/Pre Battle Enemies): Walker patrols, the
 * "Zombie Swipe" lunge, HealthManager 15, Recoil, InfectedEnemyEffects, EnemyDeathEffects (Infected) with their
 * corpse prefabs. Values from reference/extracted/false_knight/level48_battle_scene.json and the corpse prefabs.
 */
const HUSKS = [
  {
    name: "Zombie Barger", lib: "zombie_barger", x: 16.49372, y: 27.77603, box: [0.01562, -0.60938, 1.21875, 1.75], recoil: 10,
    range: [12.05372, 25.90073, 8.88, 2.23011], dust: [0.59, -1.34],
    walker: { pauseTimeMin: 1, pauseTimeMax: 1.5, pauseWaitMin: 1.5, pauseWaitMax: 4, walkSpeedL: -1.5, walkSpeedR: 1.5 },
    corpse: "Corpse Zombie Basic Three", corpseBox: [-0.05595, -0.68141, 0.86513, 0.97274],
  },
  {
    name: "Zombie Hornhead", lib: "zombie_hornhead", x: 27.11, y: 27.56717, box: [0.04688, -0.59375, 1.0625, 1.78125], recoil: 15,
    range: [21.54, 25.66717, 11.14, 2.84], dust: [0.49, -1.44],
    walker: { pauseTimeMin: 2.5, pauseTimeMax: 1.5, pauseWaitMin: 4.5, pauseWaitMax: 2, walkSpeedL: -2.5, walkSpeedR: 2.5 },
    corpse: "Corpse Zombie Basic Five", corpseBox: [-0.02344, -0.75, 1.48438, 1.09375],
  },
  {
    name: "Zombie Runner", lib: "zombie_runner", x: 40.69, y: 27.6368, box: [-0.17188, -0.625, 1.21875, 1.625], recoil: 10,
    range: [35.12, 25.4318, 11.14, 2.39925], dust: [0.38, -1.31],
    walker: { pauseTimeMin: 2.5, pauseTimeMax: 1.5, pauseWaitMin: 4, pauseWaitMax: 1.5, walkSpeedL: -1.5, walkSpeedR: 1.5 },
    corpse: "Corpse Zombie Basic One", corpseBox: [0.03125, -0.72656, 1.21875, 1.26562],
  },
] as const;

/** The five gates driven by BG Control (Battle Gate Prayer, up in the prayer room, stays scenery). */
const GATES = ["Battle Gate", "Battle Gate 1", "Battle Gate 2", "Battle Gate 2 (1)", "Battle Gate 3"];

/** Sprites the fight drives itself (GameObjects below), skipped from the static scenery. */
function dynamicSprite(path: string) {
  return /^(Fk Break Wall\/)?Battle Gate( \d| 2 \(1\))?$/.test(path)
    || path.startsWith("Battle Scene/FK Armour/")
    || path.startsWith("Battle Scene/Pre Battle Enemies/")
    || /^Battle Scene\/FK Floor\/Normal [12]$/.test(path)
    || path === "Fk Break Wall/Initial";
}

interface SpriteMeta { file: string; w: number; h: number; ppu: number; pivot: [number, number] }

interface Assets {
  scene: Scene;
  fk: SpriteLibrary;
  fkColliders: SpriteCollider[];
  spurt: SpriteLibrary;
  gates: SpriteLibrary;
  props: Record<string, StaticSprite>;
  fsm: Record<string, FsmData>;
  husks: Record<string, { lib: SpriteLibrary; colliders: SpriteCollider[] }>;
  /** The rooms' and the fight's ParticleSystems (tools/export_particles.py). */
  particles: ParticleLib | null;
}

/** Particle prefabs this fight spawns or builds (besides the rooms' own systems and the debris / blood prefabs). */
const PARTICLE_PREFABS = [
  "Falling Barrel", "Shockwave Wave", "Dust Land Large R", "Dust Hit Plume R", "Dust Land Large", "Corpse Steam Breath",
  "Death Puff Boss", "Death Explode Boss", "Death Puff Med", "Death Puff Large", "Dust Hit Med R", "Hit Puff Med",
  "Corpse Zombie Basic One", "Corpse Zombie Basic Three", "Corpse Zombie Basic Five",
];

/**
 * PlayerData every attempt starts from, as a retry on a save that has already met False Knight:
 * falseKnightFirstPlop is set (the long 2.5 s pause only ever happens on the very first stun of a save, so retries
 * always get 1.2 s) and the west wall is intact. Nothing carries over between attempts.
 */
const ATTEMPT_PLAYER_DATA: [string, boolean | number][] = [["falseKnightFirstPlop", true]];

async function loadProps(): Promise<Record<string, StaticSprite>> {
  const meta = await loadJson<Record<string, SpriteMeta>>(`${PROPS}/sprites.json`);
  const out: Record<string, StaticSprite> = {};
  await Promise.all(Object.entries(meta).map(async ([k, m]) => {
    let img: HTMLImageElement | null = null;
    try {
      img = await loadImage(assetUrl(`${PROPS}/${m.file}`));
    } catch { /* art missing: logic still runs */ }
    out[k] = { img, w: m.w, h: m.h, ppu: m.ppu, pivot: m.pivot };
  }));
  return out;
}

/** colliders.json (tools/export_tk2d_colliders.py) → per library frame. */
async function loadSpriteColliders(lib: SpriteLibrary, base = LIB): Promise<SpriteCollider[]> {
  const data = await loadJson<{ sprites: Record<string, { type: string; box?: number[] }> }>(`${base}/colliders.json`);
  return lib.frames.map((f) => {
    const s = data.sprites[f.n];
    if (!s || s.type === "Unset") return undefined;
    if (s.type === "Box" && s.box) return { offset: { x: s.box[0], y: s.box[1] }, size: { x: s.box[2], y: s.box[3] } };
    return null;
  });
}

export const falseKnightEntry: BossEntry = {
  id: "false_knight",
  name: "False Knight",
  area: "Forgotten Crossroads",
  description: "A maggot in a stolen shell crashes down from the ceiling. Break the armour, strike the head, and mind the barrels.",
  portrait: "/extracted/ui/icons/journal/false_knight_portrait.png",
  async build(ctx) {
    const [base, boss, fk, spurt, gates, props, fsmList, particles] = await Promise.all([
      Scene.load(BASE, { skipSprite: dynamicSprite }),
      Scene.load(BOSS, { skipSprite: dynamicSprite }),
      SpriteLibrary.load(LIB),
      SpriteLibrary.load(`${LIB}/shockwave`),
      SpriteLibrary.load("/extracted/props/gates"),
      loadProps(),
      Promise.all(FSM_FILES.map((f) => loadFsm(`${FSM}/${encodeURIComponent(f)}.json`))),
      Effects.loadParticles(["level46", "level48", ...PARTICLE_PREFABS]),
    ]);
    const fkColliders = await loadSpriteColliders(fk);
    const huskLibs = await Promise.all(HUSKS.map(async (h) => {
      const base = `/extracted/enemies/${h.lib}`;
      const lib = await SpriteLibrary.load(base);
      return [h.name, { lib, colliders: await loadSpriteColliders(lib, base) }] as const;
    }));
    void ctx.audio?.loadBank("/extracted/audio/false_knight", "false_knight");
    base.absorb(boss);
    const fsm = Object.fromEntries(FSM_FILES.map((f, i) => [f, fsmList[i]]));
    return buildArena({ scene: base, fk, fkColliders, spurt, gates, props, fsm, husks: Object.fromEntries(huskLibs), particles });
  },
};

function buildArena(a: Assets): Arena {
  const { scene } = a;
  const camera = sceneCamera(scene);
  const b = scene.data.bounds;
  let fw: FsmWorld | null = null;
  let effects: Effects | null = null;
  return {
    name: "False Knight",
    world: scene.world,
    bounds: { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h },
    // The arena is entered from the east: the corridor above the right-hand shaft (Crossroads_21 side), walking
    // west through Battle Gate towards the Battle Scene trigger at x 13.5–14.5.
    spawn: { x: 62, groundY: 26, faceRight: false },
    backgroundColor: "#05070c",
    staticScenery: () => scene.drawables,
    scenery: () => effects?.drawables() ?? [],
    cameraTarget: camera,
    start(fight: Fight) {
      effects = new Effects(fight, a.particles);
      fw = buildWorld(fight, a, effects);
      fight.enemies.push(fw);
    },
    update(fight, dt) {
      effects?.update(dt);
      // Battle Control "End" broadcasts BG OPEN once FK's death sequence has counted Battle Enemies down
      // (a Knight who is already dead doesn't win; his death sequence ends the fight)
      if (fw && !fight.ended && !fight.hero.cState.dead && fw.graph.findByName("Battle Scene")?.fsm("Battle Control")?.stateName === "End") fight.end("victory");
    },
  };
}

// ------------------------------------------------------------------------------------------------ world

function buildWorld(fight: Fight, a: Assets, fx: Effects): FsmWorld {
  const world = a.scene.world;
  const audio = fight.audio;
  const music = (clip: string, fade: number) => audio?.playMusic(clip, 0.9, Math.max(0.05, fade));
  const pd = new Map<string, boolean | number>(ATTEMPT_PLAYER_DATA);
  const w = new FsmWorld(fight, world, {
    ...audioHost(audio),
    // MusicCue Boss1: one channel, "Boss Battle 1"
    applyMusicCue: (cue) => cue === "Boss1" && music("Boss Battle 1", 0.05),
    audioSnapshot: (name, t) => {
      if (name === "Silent") audio?.stopMusic(Math.max(0.1, t));
    },
    spawn: (prefab, pos, rot, z, euler) => spawnPrefab(prefab, pos, rot, z ?? 0, euler),
    spawnParticles: (kind, pos, n, s0, s1, a0, a1) => fx.spawnRandom(kind, pos, n, s0, s1, a0, a1),
    cameraEvent: (name) => fx.cameraEvent(name),
    cameraVar: (name, value) => fx.cameraVar(name, value),
    areaTitle: (ev) => fx.bossTitle(ev, true),
    isBossScene: false,
    playerData: {
      getBool: (n) => {
        // hasSpell: the Knight owns any spell (the west wall is then repaired with metal)
        if (n === "hasSpell") {
          const p = fight.hero.playerData;
          return p.fireballLevel > 0 || p.quakeLevel > 0 || p.screamLevel > 0;
        }
        return !!pd.get(n);
      },
      setBool: (n, v) => pd.set(n, v),
      setInt: (n, v) => pd.set(n, v),
    },
  });
  const g = w.graph;
  fx.bind(g);
  // the room's own running ParticleSystems (background swarm, chest glow); the fight builds the gates and wall, and the
  // Ghost False Knight NPC only appears once False Knight is beaten
  fx.sceneSystems("level46", (p) => /^(Battle Gate|Fk Break Wall|Ghost False Knight NPC)/.test(p));
  w.cameraGO.nativeEvents.push((n) => fx.cameraEvent(n));
  w.cameraGO.nativeVarSetters.push((_f, v, val) => fx.cameraVar(v, val));

  // AreaTitle: FalseyControl [Music] sets Visited, Display Right, then Area Event "FALSE_KNIGHT"
  const areaTitle = g.create("Area Title");
  areaTitle.activeSelf = false;
  let displayRight = false;
  areaTitle.nativeVarSetters.push((_f, v, val) => {
    if (v === "Display Right") displayRight = !!val;
    if (v === "Area Event") fx.bossTitle(String(val), displayRight);
  });
  w.globals.get("AreaTitle").value = areaTitle;

  // GameManager: PlayerData (PlayerDataBoolTest needs this object) and SendMessage FreezeMoment(int)
  const gm = g.create("GameManager");
  gm.messages.set("FreezeMoment", (t) => {
    const type = Number(t);
    if (type === 4 || type === 5) fight.co.start(fight.FreezeMoment(0.01, 0.25, 0.1, 0));
    else fight.freezeMomentType(type);
  });
  w.globals.get("GameManager").value = gm;

  // Knight messages used by scene FSMs
  w.heroGO.messages.set("RecoilRight", () => fight.hero.recoilRight());
  w.heroGO.messages.set("RecoilLeft", () => fight.hero.recoilLeft());

  const sprite = (name: string) => a.props[name] ?? null;

  /** A child placed at its scene local position (parent-relative, in the parent's scaled space). */
  const child = (name: string, parent: GO | null, lx = 0, ly = 0, lz = 0) => {
    const c = g.create(name, parent);
    c.lx = lx;
    c.ly = ly;
    c.lz = lz;
    return c;
  };
  /** A child placed at a world position (computes the local offset). */
  const childAt = (name: string, parent: GO, x: number, y: number, z = 0) =>
    child(name, parent, (x - parent.x) / parent.worldScaleX, (y - parent.y) / parent.worldScaleY, z - parent.z);
  const boxAt = (go: GO, rect: number[], isTrigger: boolean) => {
    // world rect [x, y, w, h] → local BoxCollider2D (scale 1 objects)
    go.box = { offset: { x: rect[0] + rect[2] / 2 - go.x, y: rect[1] + rect[3] / 2 - go.y }, size: { x: rect[2], y: rect[3] }, isTrigger };
  };
  /** The object's real ParticleSystem: the exported system at `path` in the scene / prefab tree `key`. */
  const particles = (go: GO, key: string, path: string) => fx.attach(go, key, path);
  /** DeactivateAfter2dtkAnimation / RecycleAfter2dtkAnimation (PlayFromFrame(0) on enable). */
  const afterAnim = (go: GO, recycle: boolean) => {
    let timer = 0;
    const enable = () => {
      timer = 0;
      const c = go.anim?.currentClip;
      if (c) go.anim!.playFromFrame(c.name, 0);
    };
    go.onEnable = enable;
    go.onUpdate = (dt) => {
      if (timer > 0.1) timer -= dt;
      else if (!go.anim?.playing) {
        if (recycle) go.recycle();
        else go.setActive(false);
      }
    };
  };

  // ------------------------------------------------------------------ Battle Scene (level48)
  const battle = g.create("Battle Scene");
  battle.layer = 13;
  battle.lx = 14;
  battle.ly = 31.89;
  boxAt(battle, [13.5, 25.00764, 1.0, 19.59213], true);
  battle.triggerEvents = true;

  // Music Region B (whole room): "Tension Only" snapshot (2 s) on enter — of the Crossroads cue only the
  // S19 Optional Drone (Tension channel) stays audible. Battle Control [Start] destroys it.
  const musicRegion = child("Music Region B", battle);
  musicRegion.layer = 13;
  musicRegion.lx = 50.934 - battle.x;
  musicRegion.ly = 10.892 - battle.y;
  boxAt(musicRegion, [1.22839, 8.14735, 72.59017, 59.37849], true);
  musicRegion.onTriggerEnter.add((o) => o.layer === Layer.PLAYER && music("S19 Optional Drone", 2));

  // CameraLockArea B (fight) and B2 (before): Battle Control swaps them; OnDisable releases the lock
  for (const n of ["CameraLockArea B", "CameraLockArea B2"]) {
    const lock = child(n, battle, 17.56, 0.59);
    lock.layer = 13;
    lock.onEnable = () => fight.camera.setLockEnabled(n, true);
    lock.onDisable = () => fight.camera.setLockEnabled(n, false);
  }
  const armour = child("FK Armour", battle, 11.95, -29.79);
  void armour;

  // ---- FK Floor: Normal → Cracked → Broken sprites, Floor (stays) and Break Floor (removed) colliders
  const floor = childAt("FK Floor", battle, 35.48, 25.53);
  floor.layer = Layer.TERRAIN;
  particles(childAt("Destroy Dust", floor, 34.53, 24.1, -3), "level48", "Battle Scene/FK Floor/Destroy Dust");
  const floorSprite = (name: string, art: string, x: number, y: number, z: number, active: boolean) => {
    const s = childAt(name, floor, x, y, z);
    s.layer = Layer.TERRAIN;
    s.sprite = sprite(art);
    s.activeSelf = active;
    return s;
  };
  floorSprite("Normal 1", "break_floor_0009_a1", 34.592, 23.364, -0.015, true);
  floorSprite("Normal 2", "break_floor_0008_a2", 33.96, 24.33, -1.1, true);
  floorSprite("Cracked 1", "break_floor_0007_b1", 34.592, 23.364, -0.005, false);
  floorSprite("Cracked 2", "break_floor_0006_b2", 33.96, 24.33, -1.123, false);
  floorSprite("Broken", "break_floor_0005_c1", 34.57, 23.52, -0.002, false);
  const floorSolid = childAt("Floor", floor, 35.48, 25.53);
  floorSolid.worldColliders = a.scene.byPath.get("Battle Scene/FK Floor/Floor") ?? [];
  const breakFloor = childAt("Break Floor", floor, 35.48, 25.53);
  breakFloor.worldColliders = a.scene.byPath.get("Battle Scene/FK Floor/Break Floor") ?? [];
  // Floor Bits: free Rigidbody2Ds (gravity 1, angular drag 0.05) with PolygonCollider2D quads ("Geo Small" 0.2),
  // resting in the hollow between the Break Floor slabs, sprite hidden until the break flings them
  for (const [name, art, x, y, z, path] of [
    ["Floor Bit 1", "break_floor_0003_c3", 33.93, 22.82, 0.3, [[-1.49427, 2.34271], [-2.00772, 0.70117], [1.57475, 0.22017], [1.00931, 2.24938]]],
    ["Floor Bit 2", "break_floor_0002_c4", 29.3, 22.83, 0.31, [[0.43595, 2.26626], [-0.21129, 0.0705], [1.72763, 0.10551], [2.53819, 2.2685]]],
    ["Floor Bit 3", "break_floor_0004_c2", 38.58, 22.9, 0.32, [[-1.5516, 2.34271], [-1.41528, 0.12784], [1.91875, -0.21938], [1.00931, 2.24938]]],
  ] as const) {
    const bit = childAt(name, floor, x, y, z);
    bit.layer = 18;
    bit.sprite = sprite(art);
    bit.meshVisible = false;
    bit.addBody(world, polyBox(path), 1, layerMask(Layer.TERRAIN));
    bit.setPosition(x, y);
    bit.body!.friction = 0.2;
    bit.enableRotation({ polys: [path.map(([px, py]) => ({ x: px, y: py }))] });
  }
  childAt("Rubble", floor, 35.48, 25.53);

  // (world z: the Battle Scene root sits at z 1.73 in the scene, at 0 here)
  for (const [n, x, y, z] of [["Ceiling Dust", 28.77, 39.69, -3], ["Crack Dust", 28.77, 25.36, -3], ["Rubble Fall", 28.67, 43.09, 0.1], ["Rage Dust", 28.77, 26.08, 0.01]] as const) {
    particles(childAt(n, battle, x, y, z), "level48", `Battle Scene/${n}`);
  }

  const summoner = childAt("FK Barrel Summon", battle, 29.07, 40.98);

  // ---- Pre-battle husks (killed by Battle Control [Kill Zombies] when FK lands)
  const preBattle = child("Pre Battle Enemies", battle);
  for (const h of HUSKS) husk(h);

  // ------------------------------------------------------------------ False Knight New
  const fk = child("False Knight New", battle);
  fk.layer = Layer.ENEMIES;
  fk.sx = -1.3;
  fk.sy = 1.3;
  fk.lz = 0.006;
  fk.setAnimation(a.fk, "Jump", a.fkColliders);
  fk.meshVisible = false; // MeshRenderer disabled until [Start Fall]
  // Rigidbody2D: dynamic, gravity 0 (the FSM sets it), collides with terrain and the FK Saver walls (layer 15)
  fk.addBody(world, { offset: { x: 0.05469, y: -2.35938 }, size: { x: 3.35938, y: 3.875 }, isTrigger: false }, 0, layerMask(Layer.TERRAIN, 15));
  fk.setPosition(26.06648, 46.64);
  fk.body!.friction = 0.2; // "Geo Small"
  fk.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };
  fk.audioLoop = false;
  fk.audioSpec = FALSE_KNIGHT;

  const fkChild = (name: string, lx: number, ly: number, lz = 0) => child(name, fk, lx, ly, lz);
  particles(fkChild("Roll Dust", 0.23, -4.32, -0.11), "level48", "Battle Scene/False Knight New/Roll Dust");

  // Hitter: the mace (Attack layer 22), its own tk2d sprite + per-sprite trigger box, DamageHero 1
  const hitter = fkChild("Hitter", 0, 0);
  hitter.layer = 22;
  hitter.activeSelf = false;
  hitter.setAnimation(a.fk, "Attack", a.fkColliders);
  // the inactive Hitter's animator hasn't started: it shows its serialized sprite (attack0007), so S Attack's
  // Play("Attack") is a real sprite change that re-enables the box (tk2dBaseSprite.UpdateCollider)
  hitter.anim!.stop();
  hitter.anim!.spriteFrame = a.fk.frames.findIndex((f) => f.n === "attack0007");
  hitter.box = { offset: { x: 3.22656, y: -3.02344 }, size: { x: 5.92188, y: 2.54688 }, isTrigger: true };
  hitter.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };

  particles(fkChild("Jump Trail", 0, -4.21, 0.21), "level48", "Battle Scene/False Knight New/Jump Trail");

  // FK Terrain Block: detached while FK lies stunned, so the armour is a platform (layer 8, NonThunker)
  const terrainBlock = fkChild("FK Terrain Block", 0, 0);
  terrainBlock.layer = Layer.TERRAIN;
  terrainBlock.activeSelf = false;
  terrainBlock.box = { offset: { x: 0.37306, y: -2.83 }, size: { x: 2.57447, y: 2.05155 }, isTrigger: false };
  terrainBlock.solidCollider = world.add({ name: "FK Terrain Block", box: { x0: 0, y0: 0, x1: 0, y1: 0 }, layer: Layer.TERRAIN, friction: 0.2, tags: new Set(["NonThunker"]), enabled: false, movable: true });

  // Head: HP 40, its hits are forwarded to the body (sendHitTo), InfectedEnemyEffects
  const head = fkChild("Head", 2.29478, -3.27093, -0.001);
  head.layer = Layer.ENEMIES;
  head.setAnimation(a.fk, "Head Idle", a.fkColliders);
  head.box = { offset: { x: 0, y: -0.22 }, size: { x: 1.6, y: 1.71 }, isTrigger: false };

  const slamEffect = fkChild("Slam Effect", 5.04315, -2.92529, -0.1);
  const jumpSlamEffect = fkChild("Jump Slam Effect", 4.29288, -2.94352, -0.1);
  for (const e of [slamEffect, jumpSlamEffect]) {
    e.layer = 18;
    if (fight.fx.lib) e.setAnimation(fight.fx.lib, "Slam");
    afterAnim(e, false);
  }

  // Death Head (Rigidbody2D, gravity 1) and Staff (Rigidbody2D, ObjectBounce 0.15): flung at [Blow]
  const deathHead = fkChild("Death Head", 3.11223, -2.862, -0.0005);
  deathHead.sx = deathHead.sy = 0.75;
  deathHead.layer = 18;
  deathHead.activeSelf = false;
  deathHead.setAnimation(a.fk, "Death Head 1", a.fkColliders);
  // both free (constraints 0), mass 1, angular drag 0.05, no material on the head (frictionless)
  childBody(deathHead, { offset: { x: -0.10938, y: -0.78125 }, size: { x: 2.8125, y: 2.15625 }, isTrigger: false }, 1, 0);
  deathHead.enableRotation();

  const staff = fkChild("Staff", -1.45, 0.04, 0.001);
  staff.sx = staff.sy = 0.76923;
  staff.layer = 18;
  staff.activeSelf = false;
  staff.sprite = sprite("staff_piece");
  // Staff Head: CircleCollider2D r 0.97 (no material) on a child without its own rigidbody, so it is part of the
  // Staff's body; most of the mass sits in the mace (area 2.96 vs the shaft's 1.23)
  const staffHead = child("Staff Head", staff, 0.14, -4.1, -0.001);
  staffHead.layer = 18;
  staffHead.sprite = sprite("staff_leave0025");
  staffHead.circle = { offset: { x: 0, y: 0 }, r: 0.97 };
  childBody(staff, { offset: { x: 0, y: -0.14084 }, size: { x: 0.18, y: 6.81208 }, isTrigger: false }, 1, 15.18339, [[staffHead, -144.58613]]);
  staff.body!.friction = 0.2; // "Geo Small"
  staff.bounceFactor = 0.15;
  staff.enableRotation();
  // Mace Control: 20 s after [Blow] the head shakes, then becomes the Mace Head Bug (the staff loses its circle)
  w.addFsm(staffHead, a.fsm["Staff Head__Mace Control"]);

  fkChild("Pool", 0, 0);
  fkChild("Geo Pool", 0, 0);
  particles(fkChild("Slam Rocks", 5, -4.12, -0.003), "level48", "Battle Scene/False Knight New/Slam Rocks");
  particles(fkChild("Rage Rocks", 5, -4.12, -0.003), "level48", "Battle Scene/False Knight New/Rage Rocks");

  // Tinger (TinkEffect): while FK lies open for the last time, nail strikes on the armour clank
  const tinger = fkChild("Tinger", 0, 0);
  tinger.layer = Layer.ENEMIES;
  tinger.activeSelf = false;
  tinger.box = { offset: { x: 0.3842, y: -2.86289 }, size: { x: 2.9086, y: 2.46243 }, isTrigger: true };
  tinkEffect(tinger);

  const armourHit = fkChild("Armour Hit", 0, -2.22, -0.001);
  armourHit.rot = 134.38383;
  particles(armourHit, "level48", "Battle Scene/False Knight New/Armour Hit");
  particles(fkChild("Armour Smash", 0, -2.22, -0.001), "level48", "Battle Scene/False Knight New/Armour Smash");
  particles(fkChild("Dust Land Large", -0.42, -4.04, -0.5), "level48", "Battle Scene/False Knight New/Dust Land Large");
  particles(fkChild("Dust Hit Plume", 0, -4.12), "level48", "Battle Scene/False Knight New/Dust Hit Plume");

  // HealthManager hp 65, enemyType 6, hasSpecialDeath, preventInvincibleEffect; EnemyHitEffectsArmoured
  let armouredFiredFrame = -1;
  const fkHealth = w.addHealth(fk, 65, {
    enemyType: 6,
    effectOrigin: { x: 0, y: -2 },
    strikeEffect: true,
    hitEffects: (h) => {
      // EnemyHitEffectsArmoured.RecieveHitEffect (once per frame)
      if (armouredFiredFrame === Time.frameCount) return;
      armouredFiredFrame = Time.frameCount;
      // AudioEvent.SpawnAndPlayOneShot(Audio Player Actor, transform.position)
      audio?.play("false_knight_damage_armour", { pitch: 0.85 + Math.random() * 0.3, source: AUDIO_PLAYER_ACTOR, at: { x: fk.x, y: fk.y, z: fk.z } });
      flashWithChildren(fk, "flashArmoured");
      fx.instantiate("Dust Hit Med R", { x: fk.x, y: fk.y - 2 }, fk.z); // dustHit.Spawn(position + effectOrigin (0, -2))
      const dir = cardinalDirection(actualDirection(h, fk));
      armourHit.sendEvent(["ARMOUR HIT R", "ARMOUR HIT U", "ARMOUR HIT L", "ARMOUR HIT D"][dir]);
    },
  });
  fkHealth.hasSpecialDeath = true;
  fkHealth.preventInvincibleEffect = true;

  const headHealth = w.addHealth(head, 40, {
    enemyType: 5,
    strikeEffect: true,
    sendHitTo: fk,
    onHit: (_h, dir) => {
      // InfectedEnemyEffects: DAMAGE FLASH to the head's FSMs, hit flash + orange blood by direction
      head.sendEvent("DAMAGE FLASH");
      fx.infectedHit({ x: head.x, y: head.y }, dir, { x: head.x, y: head.y }, head.z);
    },
  });
  headHealth.hasSpecialDeath = true;

  w.addFsm(fk, a.fsm["False Knight New__FalseyControl"]);
  w.addFsm(fk, a.fsm["False Knight New__Check Health"]);
  w.addFsm(head, a.fsm["Head__Health Check"]);
  w.addFsm(hitter, a.fsm["Hitter__Damage Flash"]);
  w.addFsm(armourHit, a.fsm["Armour Hit__Effect Control"]);
  w.addFsm(battle, a.fsm["Battle Scene__Battle Control"]);
  w.addFsm(floor, a.fsm["FK Floor__Floor Control"]);
  w.addFsm(summoner, a.fsm["FK Barrel Summon__summon"]);

  // ------------------------------------------------------------------ Crossroads_10 (level46) objects
  // Fk Break Wall (west): Initial → (FK RAGE COMPLETE) Breakable → 4 nail hits → Broken (Battle Gate 1 removed),
  // or Repaired (metal) once the Knight owns a spell. Escape Checker past it sets FK's "Hero Escaped".
  const breakWall = g.create("Fk Break Wall");
  breakWall.layer = Layer.TERRAIN;
  breakWall.lx = 9.449;
  breakWall.ly = 32.42;
  breakWall.lz = -0.27;
  const wallPart = (name: string, art: string, x: number, y: number, z: number, active: boolean, parent: GO = breakWall) => {
    const o = childAt(name, parent, x, y, z);
    o.layer = Layer.TERRAIN;
    o.sprite = sprite(art);
    o.activeSelf = active;
    return o;
  };
  const rectCollider = (name: string, r: number[], enabled: boolean): Collider =>
    world.add({ name, box: { x0: r[0], y0: r[1], x1: r[0] + r[2], y1: r[1] + r[3] }, layer: Layer.TERRAIN, enabled, tags: new Set(["NonBouncer"]) });
  const initial = wallPart("Initial", "FK_break__0000_wall_default", 9.449, 32.42, -0.27, true);
  initial.worldColliders = a.scene.byPath.get("Fk Break Wall/Initial") ?? [];
  // Initial and Repaired carry the legacy enemy health template set Invincible (no Alt Sound clip, no AudioSource):
  // its blocked-hit path is reproduced natively below
  invincibleScenery(initial, [8.00519, 29.9931, 2.99293, 4.0197]);
  const breakable = wallPart("Breakable", "FK_break__0001_wall_half_break", 9.409, 32.42, -0.269, false);
  breakable.audioSpec = BREAKABLE_WALL;
  breakable.box = { offset: { x: 7.96519 + 2.99293 / 2 - 9.409, y: 29.9931 + 4.0197 / 2 - 32.42 }, size: { x: 2.99293, y: 4.0197 }, isTrigger: false };
  breakable.terrainCollider = rectCollider("Breakable", [7.96519, 29.9931, 2.99293, 4.0197], false);
  breakable.triggerEvents = true;
  particles(childAt("Dust Hit Med", breakable, 8.989, 31.58, -0.369), "level46", "Fk Break Wall/Breakable/Dust Hit Med");
  const pieces = childAt("Pieces", breakable, 9.409, 32.42, -0.269);
  for (const [name, art, x, y, path] of [
    ["Piece 1", "FK_break__0002_break_debris_02", 11.449, 32.56, [[-0.00884, 0.73475], [0.2172, 0.48585], [0.20759, -0.81786], [-0.03962, -1.03288], [-0.2518, -0.83554], [-0.24373, 0.51237]]],
    ["Piece 2", "FK_break__0003_break_debris_01", 11.389, 31.3, [[-0.07083, 0.6521], [0.11388, 0.52718], [0.24892, -0.56989], [0.11536, -0.72292], [-0.05549, -0.60823], [-0.18173, 0.49171]]],
  ] as const) {
    const piece = childAt(name, pieces, x, y, -0.259);
    piece.layer = 18;
    piece.sprite = sprite(art);
    // free Rigidbody2D (gravity 0.8, angular drag 0.05) with its PolygonCollider2D ("Geo Small"), ObjectBounce 0.3;
    // its FSM spins it with AddTorque2d(-vx · 10)
    piece.addBody(world, polyBox(path), 0.8, layerMask(Layer.TERRAIN));
    piece.setPosition(x, y);
    piece.body!.friction = 0.2;
    piece.bounceFactor = 0.3;
    piece.enableRotation({ polys: [path.map(([px, py]) => ({ x: px, y: py }))] });
    w.addFsm(piece, a.fsm[`${name}__FSM`]);
  }
  wallPart("Broken Bg", "FK_break__0005_wall_back", 9.409, 32.42, 0.231, true, breakable);
  w.addFsm(breakable, a.fsm["Breakable__Break"]);
  w.addFsm(breakable, a.fsm["Breakable__Activation FX"]);

  const broken = wallPart("Broken", "FK_break__0004_wall_break", 9.449, 32.42, -0.27, false);
  wallPart("Broken Bg", "FK_break__0005_wall_back", 9.449, 32.42, 0.23, true, broken);
  particles(childAt("Dust Break 2", broken, 9.499, 32.21, 0.13), "level46", "Fk Break Wall/Broken/Dust Break 2");
  particles(childAt("Dust Break 1", broken, 9.539, 30.31, 0.16), "level46", "Fk Break Wall/Broken/Dust Break 1");
  // Battle Gate Break Effect (playOnAwake when Broken appears)
  fx.attach(child("Battle Gate Break Effect", broken), "level46", "Fk Break Wall/Broken/Battle Gate Break Effect", true);
  // Roof Collider: NonSlider polygon over the hole (two boxes along its outline). Its Roof Control FSM (cancel the
  // Knight's jump/superdash on contact) needs the Knight's own collision callbacks: not attached.
  const roof = childAt("Roof Collider", broken, 9.449, 32.42, -0.27);
  roof.layer = Layer.TERRAIN;
  roof.worldColliders = [rectCollider("Roof Collider", [9.449 - 1.44013, 32.42 + 0.71662, 0.95612, 2.58196], false), rectCollider("Roof Collider", [9.449 - 0.48401, 32.42 + 1.20443, 2.02841, 2.09415], false)];
  for (const c of roof.worldColliders) c.tags = new Set(["NonSlider"]);
  const repaired = wallPart("Repaired", "FK_break__0006_wall_metal", 9.449, 32.42, -0.27, false);
  repaired.worldColliders = [rectCollider("Repaired", [8.00519, 29.9931, 2.99293, 3.00592], false)];
  invincibleScenery(repaired, [8.00519, 29.9931, 2.99293, 3.00592]);

  for (const m of a.scene.data.markers.battleGates ?? []) {
    if (!GATES.includes(m.name)) continue;
    const gate = m.name === "Battle Gate 1" ? child(m.name, breakWall, m.pos[0] - breakWall.x, m.pos[1] - breakWall.y) : g.create(m.name);
    gate.layer = Layer.TERRAIN;
    if (!gate.parent) {
      gate.lx = m.pos[0];
      gate.ly = m.pos[1];
    }
    gate.setAnimation(a.gates, "BG Opened");
    gate.terrainCollider = a.scene.named.get(m.name) ?? null;
    const [rx, ry, rw, rh] = m.box.rect;
    gate.box = { offset: { x: rx + rw / 2 - m.pos[0], y: ry + rh / 2 - m.pos[1] }, size: { x: rw, y: rh }, isTrigger: false };
    tinkEffect(gate);
    // Close Effect: local (0, -0.47) scale 1.5, MeshRenderer off, "BG Effect" plays automatically
    const close = child("Close Effect", gate, 0, -0.47);
    close.sx = close.sy = 1.5;
    close.setAnimation(a.gates, "BG Effect");
    close.meshVisible = false;
    // gate ParticleSystems (BG Control plays them when the gate shuts / opens)
    const gatePath = m.name === "Battle Gate 1" ? `Fk Break Wall/${m.name}` : m.name;
    fx.attach(child("Dust", gate), "level46", `${gatePath}/Dust`, true);
    fx.attach(child("Raise Dust", gate), "level46", `${gatePath}/Raise Dust`, true);
    w.addFsm(gate, a.fsm[`${m.name}__BG Control`]);
  }
  w.addFsm(breakWall, a.fsm["Fk Break Wall__Control"]);

  // FK Saver: two Enemy Detector (layer 15) walls only FK collides with, enabled by the FK SAVER broadcast
  const saver = g.create("FK Saver");
  saver.layer = 15;
  saver.lx = 14.23305;
  saver.ly = 32.28569;
  const saverWalls = child("Colliders", saver);
  saverWalls.layer = 15;
  saverWalls.activeSelf = false;
  for (const r of [[45.83372, 25.75408, 2.37865, 19.32676], [8.8051, 25.75408, 2.37865, 19.32676]]) {
    saverWalls.worldColliders.push(world.add({ name: "FK Saver/Colliders", box: { x0: r[0], y0: r[1], x1: r[0] + r[2], y1: r[1] + r[3] }, layer: 15, enabled: false }));
  }
  w.addFsm(saver, a.fsm["FK Saver__Control"]);

  // Escape Checker (Hero Detector trigger past the breakable west wall): sets FalseyControl "Hero Escaped"
  const escape = child("Escape Checker", breakWall);
  escape.layer = 13;
  escape.lx = 10.199 - breakWall.x;
  escape.ly = 30.82 - breakWall.y;
  boxAt(escape, [2.24865, 23.05499, 7.31367, 1.01953], true);
  escape.triggerEvents = true;
  w.addFsm(escape, a.fsm["Escape Checker__Control"]);

  // ------------------------------------------------------------------ helpers

  /** A pre-battle husk: Walker + LineOfSightDetector + AlertRange, "Zombie Swipe", HealthManager 15. */
  function husk(h: (typeof HUSKS)[number]) {
    const art = a.husks[h.name];
    const z = childAt(h.name, preBattle, h.x, h.y);
    z.layer = Layer.ENEMIES;
    z.lz = 0.006;
    z.setAnimation(art.lib, "Idle", art.colliders);
    z.addBody(world, { offset: { x: h.box[0], y: h.box[1] }, size: { x: h.box[2], y: h.box[3] }, isTrigger: false }, 1, layerMask(Layer.TERRAIN));
    z.setPosition(h.x, h.y);
    z.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };
    z.recoil = { speedBase: h.recoil, duration: 0.15, state: 0, dir: 0, speed: 0, time: 0, sweeping: false };
    // AudioSource: zombie_five_footstep (loop), played/stopped by the Walker
    z.audioClip = "zombie_five_footstep";
    z.audioLoop = true;
    z.audioSpec = ZOMBIE;
    z.audioPitch = ZOMBIE.pitch;
    const range = child("Attack Range", z, 0, -0.48);
    range.layer = 13;
    const [rx, ry, rw, rh] = h.range;
    range.box = { offset: { x: rx + rw / 2 - h.x, y: ry + rh / 2 - (h.y - 0.48) }, size: { x: rw, y: rh }, isTrigger: true };
    const alert = new AlertRange(range);
    particles(child("Charge Dust", z, h.dust[0], h.dust[1], 0.01), "level48", `Battle Scene/Pre Battle Enemies/${h.name}/Charge Dust`);
    const heroPos = () => ({ x: fight.hero.body.x, y: fight.hero.body.y });
    const los = new LineOfSightDetector(z, [alert], heroPos);
    const walker = new Walker(z, {
      ambush: false, idleClip: "Idle", turnClip: "Turn", walkClip: "Walk", edgeXAdjuster: 0, preventScaleChange: false,
      preventTurn: false, pauses: true, rightScale: -1, startInactive: false, turnAfterIdlePercentage: 0, turnPause: 1,
      waitForHeroX: false, waitHeroX: 0, ignoreHoles: false, preventTurningToFaceHero: false, ...h.walker,
    }, {
      lineOfSight: los, alertRange: alert, hero: heroPos, camera: () => ({ x: fight.camera.x, y: fight.camera.y }),
      playAudio: () => w.graph.host.playSource(z),
      stopAudio: () => w.graph.host.stopSource(z),
    });
    // SetZ: z 0.006 randomised by up to 0.001 after 0.5 s
    let zTimer = 0.5;
    z.onUpdate = (dt) => {
      if (zTimer > 0 && (zTimer -= dt) <= 0) z.lz = 0.006 + Math.random() * 0.0009999;
      los.update();
      walker.update();
    };
    w.addHealth(z, 15, {
      effectOrigin: { x: 0, y: -0.2 },
      strikeEffect: true,
      onHit: (_h, dir) => fx.infectedHit({ x: z.x, y: z.y - 0.2 }, dir, { x: z.x, y: z.y }, z.z),
      onDeath: (dir, type) => huskDeath(z, h, dir, type),
    });
    w.addFsm(z, a.fsm[`${h.name}__Zombie Swipe`]);
  }

  /** EnemyDeathEffects (Infected): corpse flung by the attack direction, death wave, blood, puff, shake. */
  function huskDeath(z: GO, h: (typeof HUSKS)[number], dir: number | null, type: AttackTypes) {
    const art = a.husks[h.name];
    const corpse = g.create(h.corpse);
    corpse.layer = 26;
    corpse.lz = 0.009 + Math.random() * 0.001; // SetZRandom 0.009–0.01
    corpse.sx = Math.sign(z.sx) || 1;
    corpse.setAnimation(art.lib, "Death Air");
    corpse.addBody(world, { offset: { x: h.corpseBox[0], y: h.corpseBox[1] }, size: { x: h.corpseBox[2], y: h.corpseBox[3] }, isTrigger: false }, 0.8, layerMask(Layer.TERRAIN));
    corpse.setPosition(z.x, z.y);
    corpse.body!.friction = 0.2;
    corpse.bounceFactor = 0.2;
    // the corpse prefab's Corpse Steam (playOnAwake; stopped after the land effects delay)
    const steam = fx.attach(child("Corpse Steam", corpse), h.corpse, "Corpse Steam", true);
    // EmitCorpse: corpseFlingSpeed 15, corpseFacesRight false
    let ang = 90, speed = 15;
    switch (dir === null ? -1 : cardinalDirection(dir)) {
      case 0: ang = 60; corpse.sx = corpse.sx * Math.sign(z.sx); break;
      case 2: ang = 120; corpse.sx = corpse.sx * -1 * Math.sign(z.sx); break;
      case 3: ang = 270; break;
      case 1: ang = 75 + Math.random() * 30; speed *= 1.3; break;
    }
    if (dir === null) speed = 0;
    corpse.setVelocity(Math.cos((ang * Math.PI) / 180) * speed, Math.sin((ang * Math.PI) / 180) * speed);
    // Corpse: in the air until a contact with ground below (Sweep down 0.08), then "Death Land"; steam stops
    // after the land effects delay (1 s)
    let state: "air" | "landed" | "done" = "air", landT = 1;
    const onContact = (c: { normal: Vec2 }) => {
      if (state !== "air" || c.normal.y <= 0.5) return;
      corpse.anim?.play("Death Land");
      state = "landed";
    };
    corpse.onCollisionEnter.add(onContact);
    corpse.onCollisionStay.add(onContact);
    corpse.onUpdate = (dt) => {
      if (state === "landed" && (landT -= dt) <= 0) {
        state = "done";
        steam.particles?.stop?.();
      } else if (state === "air" && corpse.y < -10) corpse.destroy();
    };
    // EmitInfectedEffects; FreezeMoment(1) unless a Generic attack (doKillFreeze off)
    const at = { x: z.x, y: z.y, z: z.z }; // SpawnAndPlayOneShot(Audio Player Actor, transform.position)
    audio?.play("enemy_death_sword", { pitch: 0.75 + Math.random() * 0.5, source: AUDIO_PLAYER_ACTOR, at });
    audio?.play("enemy_damage", { pitch: 0.75 + Math.random() * 0.5, source: AUDIO_PLAYER_ACTOR, at });
    corpse.flash.play("flashInfected");
    fight.fx.wave(z.x, z.y - 0.2);
    fx.spawnBlood({ x: z.x, y: z.y - 0.2 }, 8, 10, 15, 20, 0, 360, z.z);
    fx.spawn("Death Puff Med", { x: z.x, y: z.y - 0.2 }, 0, z.z);
    fx.cameraEvent("EnemyKillShake");
    if (type !== AttackTypes.Generic) fight.freezeMomentType(1);
    z.audioHandle?.stop();
    z.destroy();
  }

  /**
   * A child Rigidbody2D: simulated in world space from the moment its object is enabled, starting from its scene
   * pose. Under the mirrored FK (negative x scale) Unity draws a local rotation r as −r (mirror·R(r) = R(−r)·mirror);
   * the port's renderer and the body's shapes rotate after the signed scale, so the start angles take that sign.
   * `children` are non-body children whose local rotation is mirrored the same way (Staff Head).
   */
  function childBody(go: GO, box: { offset: Vec2; size: Vec2; isTrigger: boolean }, gravity: number, rot: number, children: [GO, number][] = []) {
    const parent = go.parent!;
    const lx = go.lx, ly = go.ly;
    go.addBody(world, box, gravity, layerMask(Layer.TERRAIN));
    go.onEnable = () => {
      const x = parent.x + lx * parent.worldScaleX, y = parent.y + ly * parent.worldScaleY;
      const mirror = Math.sign(parent.worldScaleX * parent.worldScaleY) || 1;
      go.body!.x = go.body!.prevX = x;
      go.body!.y = go.body!.prevY = y;
      go.body!.vx = go.body!.vy = 0;
      go.rot = rot * mirror;
      go.angularVelocity = 0;
      for (const [c, r] of children) c.rot = r * mirror;
      go.syncBodyShape();
      go.syncRigidPose();
    };
  }

  /** A PolygonCollider2D path's bounding box (the object's BoxCollider-shaped stand-in for queries). */
  function polyBox(path: readonly (readonly [number, number])[]) {
    const xs = path.map((p) => p[0]), ys = path.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    return { offset: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, size: { x: x1 - x0, y: y1 - y0 }, isTrigger: false };
  }

  /** SpriteFlash.flashXxx on an object and (SendToChildren) the active children that have a SpriteFlash. */
  function flashWithChildren(go: GO, preset: string) {
    go.flash.play(preset);
    for (const c of [head, hitter]) if (c.parent === go && c.activeInHierarchy) c.flash.play(preset);
  }

  /** HitInstance.GetActualDirection */
  function actualDirection(h: HitInstance, target: GO) {
    if (h.circleDirection) return (Math.atan2(target.y - h.source.y, target.x - h.source.x) * 180) / Math.PI;
    return h.direction;
  }

  /**
   * The legacy enemy-health FSM template on invincible scenery (Fk Break Wall/Initial, Repaired): a nail hit (the
   * slash's TAKE DAMAGE) recoils the Knight sideways, FreezeMoment(1), EnemyKillShake, "Block Hit" on the struck face
   * at the slash's height, then 0.15 s of invulnerability. Its Alt Sound is unset and the wall has no AudioSource.
   */
  function invincibleScenery(go: GO, rect: number[]) {
    go.box = { offset: { x: rect[0] + rect[2] / 2 - go.x, y: rect[1] + rect[3] / 2 - go.y }, size: { x: rect[2], y: rect[3] }, isTrigger: false };
    go.triggerEvents = true;
    let until = 0;
    go.onTriggerEnter.add((o) => {
      if (o.tag !== "Nail Attack" || Time.time < until) return;
      until = Time.time + 0.15;
      const deg = (o.fsm("damages_enemy")?.vars.get("direction")?.value as number) ?? 0;
      const dirIdx = deg < 45 ? 0 : deg < 135 ? 1 : deg < 225 ? 2 : 3;
      if (dirIdx === 0) fight.hero.recoilLeft();
      else if (dirIdx === 2) fight.hero.recoilRight();
      fight.freezeMomentType(1);
      fx.cameraEvent("EnemyKillShake");
      const b = go.worldBox()!;
      const p = dirIdx === 0 ? { x: b.x0, y: o.y } : dirIdx === 2 ? { x: b.x1, y: o.y } : dirIdx === 1 ? { x: o.x, y: Math.max(b.y0, o.y) } : { x: o.x, y: Math.min(b.y1, o.y) };
      fight.fx.play("Block", p.x, p.y, { rot: ([0, 90, 180, 270][dirIdx] * Math.PI) / 180 });
    });
  }

  /** TinkEffect.OnTriggerEnter2D (tag "Nail Attack", 0.25 s repeat delay). */
  function tinkEffect(go: GO) {
    let next = 0;
    go.triggerEvents = true;
    go.onTriggerEnter.add((o) => {
      if (o.tag !== "Nail Attack" || Time.time < next) return;
      next = Time.time + 0.25;
      const deg = (o.fsm("damages_enemy")?.vars.get("direction")?.value as number) ?? 0;
      fx.cameraEvent("EnemyKillShake");
      const b = go.worldBox()!;
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, hw = (b.x1 - b.x0) / 2, hh = (b.y1 - b.y0) / 2;
      let p: Vec2, rot = 0;
      switch (cardinalDirection(deg)) {
        case 0: fight.hero.recoilLeft(); p = { x: cx - hw, y: o.y }; break;
        case 1: fight.hero.recoilDown(); p = { x: o.x, y: Math.max(cy - hh, o.y) }; rot = 90; break;
        case 2: fight.hero.recoilRight(); p = { x: cx + hw, y: o.y }; rot = 180; break;
        default: p = { x: o.x, y: Math.min(cy + hh, o.y) }; rot = 270;
      }
      // Block Hit v2: "Block" ×1.5 with its clank (pitch 0.85–1.15)
      fight.fx.play("Block", p.x, p.y, { rot: (rot * Math.PI) / 180, sx: 1.5, sy: 1.5 });
      audio?.play("sword_hit_reject", { pitch: 0.85 + Math.random() * 0.3, source: BLOCK_HIT, at: { x: p.x, y: p.y, z: 0 } });
    });
  }

  // ------------------------------------------------------------------ prefabs

  function spawnPrefab(prefab: string, pos: Vec2, rot: number, z: number, euler?: number[]): GO | null {
    switch (prefab) {
      case "Falling Barrel": return barrel(pos, z);
      case "Shockwave Wave": return shockwave(pos, z);
      case "Shockwave Spurt":
      case "Shockwave Spurt L": return spurt(prefab, pos, rot, z);
      case "Stun Effect": return stunEffect(pos, z);
      case "Slam Effect R": return slamEffectR(pos, rot, z);
      case "Mace Head Bug": return maceHeadBug(pos, z);
      case "Block Hit":
        // Block Hit (resources): the "Block" clank flash at the spawn point, rotated
        fight.fx.play("Block", pos.x, pos.y, { rot: (rot * Math.PI) / 180 });
        return null;
      case "Death Wave Infected R":
        fight.fx.wave(pos.x, pos.y);
        return null;
      case "Strike Nail R":
        fight.fx.play("Sword", pos.x, pos.y, { rot: Math.random() * Math.PI * 2 });
        return null;
    }
    // particle prefabs (Dust Land Large R, Dust Hit Plume R, Corpse Steam Breath, Death Puff Boss → $Death Smoke…) and
    // the Rigidbody2D rubble rocks (FK Floor/Rubble, flung by the floor break)
    return fx.spawn(prefab, pos, rot, z, euler);
  }

  /** Falling Barrel (sharedassets48 #61): layer 17, trigger 1.18×1.11, gravity 0.325, RandomScale 0.8–1. */
  function barrel(pos: Vec2, z: number) {
    const b = g.create("Falling Barrel");
    b.layer = Layer.HERO_ATTACK;
    b.lz = z;
    b.sx = b.sy = 0.8 + Math.random() * 0.2;
    b.sprite = sprite("barrel_fall0000");
    // a trigger: the rigidbody passes through everything (collisions are trigger messages)
    b.addBody(world, { offset: { x: 0, y: 0 }, size: { x: 1.18, y: 1.11 }, isTrigger: true }, 0.325, 0);
    b.setPosition(pos.x, pos.y);
    b.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };
    b.nailTarget = true;
    b.triggerEvents = true;
    for (const n of ["Dust Trail", "Bits", "Dust Puff Med"]) fx.attach(child(n, b), "Falling Barrel", n, true);
    const splat = child("Splat", b);
    splat.activeSelf = false;
    splat.sprite = sprite("splat_explode_effect0001");
    // the Splat Animator plays once; its first frame is shown briefly
    splat.onEnable = () => {
      let t = 0;
      splat.onUpdate = (dt) => {
        t += dt;
        splat.color = [1, 1, 1, Math.max(0, 1 - t / 0.3)];
        if (t > 0.3) splat.setActive(false);
      };
    };
    w.addFsm(b, a.fsm["Falling Barrel__Fall Barrel Control"]);
    w.addFsm(b, a.fsm["Falling Barrel__damages_enemy"]);
    return b;
  }

  /** Shockwave Wave (#63): layer 17 trigger (-0.237, 1.045) 0.657×1.443, gravity 0, FSM "shockwave". */
  function shockwave(pos: Vec2, z: number) {
    const s = g.create("Shockwave Wave");
    s.layer = Layer.HERO_ATTACK;
    s.lz = z;
    s.addBody(world, { offset: { x: -0.23742, y: 1.04474 }, size: { x: 0.65706, y: 1.44304 }, isTrigger: true }, 0, 0);
    s.setPosition(pos.x, pos.y);
    s.triggerEvents = true;
    // Roll Dust and Burst Rocks Stomp: playOnAwake (the stomp rocks bounce off the prefab's collision Plane)
    for (const n of ["Roll Dust", "Burst Rocks Stomp"]) fx.attach(child(n, s), "Shockwave Wave", n, true);
    w.addFsm(s, a.fsm["Shockwave Wave__shockwave"]);
    return s;
  }

  /** Shockwave Spurt / Spurt L: tk2d "Shockwave Spurt" (20 fps), DamageHero 0 → 1 for 0.05–0.10 s. */
  function spurt(name: string, pos: Vec2, rot: number, z: number) {
    const s = g.create(name);
    s.layer = Layer.HERO_ATTACK;
    s.lx = pos.x;
    s.ly = pos.y;
    s.lz = z;
    s.rot = rot;
    s.setAnimation(a.spurt, "Shockwave Spurt");
    s.box = { offset: { x: -0.04731, y: 0.87 }, size: { x: 0.40439, y: 1.74361 }, isTrigger: true };
    s.damageHero = { amount: 0, hazardType: 1, shadowDashHazard: false };
    afterAnim(s, true);
    if (name === "Shockwave Spurt L") w.addFsm(s, a.fsm["Shockwave Spurt L__y rotate"]);
    w.addFsm(s, a.fsm[`${name}__Damage timing`]);
    return s;
  }

  /** Stun Effect (resources #4091): Animator sprite ×3.2 with a random z rotation; recycled after 0.1 s. */
  function stunEffect(pos: Vec2, z: number) {
    const s = g.create("Stun Effect");
    s.lx = pos.x;
    s.ly = pos.y;
    s.lz = z;
    s.sx = s.sy = 3.20086;
    // Animator clip "stun_impact_effect000": 7 sprites at 20 fps (the FSM recycles it after 0.1 s)
    const frames = [0, 1, 2, 3, 4, 5, 6].map((i) => sprite(`stun_impact_effect000${i}`));
    let t = 0;
    s.sprite = frames[0];
    s.onUpdate = (dt) => {
      t += dt;
      s.sprite = frames[Math.min(6, Math.floor(t * 20))];
    };
    // AudioSource "boss_stun", PlayOnAwake
    audio?.play("boss_stun", { source: STUN_EFFECT, at: { x: s.x, y: s.y, z: s.z } });
    w.addFsm(s, a.fsm["Stun Effect__Stun Effect"]);
    return s;
  }

  /** Slam Effect R (resources #5386): Strikes "Slam", RecycleAfter2dtkAnimation. */
  function slamEffectR(pos: Vec2, rot: number, z: number) {
    if (!fight.fx.lib) return null;
    const s = g.create("Slam Effect R");
    s.layer = 18;
    s.lx = pos.x;
    s.ly = pos.y;
    s.lz = z;
    s.rot = rot;
    s.setAnimation(fight.fx.lib, "Slam");
    afterAnim(s, true);
    s.onEnable?.();
    return s;
  }

  /**
   * Mace Head Bug (sharedassets48 #59): what crawls out of the Staff Head 20 s after FK's death. Layer 11, tk2d
   * "False Knight" library (default clip Mace Emerge), Rigidbody2D gravity 0 with frozen rotation, trigger box
   * (0.094, 0.086) 2.44×2.27, no HealthManager: its Mace Control FSM reacts to nail hits itself (ReceivedDamage →
   * knocked along the slash at 40 and rolls), otherwise it leaves at 5 u/s. AudioSource "crawler" (loop, pitch 1.15)
   * plays while it crawls. enemy_dreamnail_reaction ("FK_MACE") waits for a dream nail.
   */
  function maceHeadBug(pos: Vec2, z: number) {
    const m = g.create("Mace Head Bug");
    m.layer = Layer.ENEMIES;
    m.lz = z;
    m.setAnimation(a.fk, "Mace Emerge");
    m.addBody(world, { offset: { x: 0.09375, y: 0.08594 }, size: { x: 2.4375, y: 2.26562 }, isTrigger: true }, 0, 0);
    m.setPosition(pos.x, pos.y);
    m.triggerEvents = true;
    m.audioClip = "crawler";
    m.audioLoop = true;
    m.audioPitch = 1.15;
    m.audioSpec = MACE_HEAD_BUG;
    w.addFsm(m, a.fsm["Mace Head Bug__Mace Control"]);
    w.addFsm(m, a.fsm["Mace Head Bug__enemy_dreamnail_reaction"]);
    return m;
  }

  return w;
}
