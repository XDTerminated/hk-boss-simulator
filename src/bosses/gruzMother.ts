// Gruz Mother — Forgotten Crossroads (Crossroads_04), the original arena.
// Every behaviour runs from the game's own PlayMaker FSMs (public/extracted/fsm/gruz/*.json).
import { Layer, type Vec2 } from "../engine/physics";
import { SpriteLibrary } from "../engine/tk2d";
import { AttackTypes } from "../enemy/healthManager";
import type { Arena, Fight } from "../game/fight";
import type { GO } from "../fsm/gameObject";
import { FsmWorld, loadFsm } from "../fsm/fsmWorld";
import type { FsmData } from "../fsm/types";
import { Scene } from "../render/scene";
import type { BossEntry } from "./registry";
import { sceneCamera } from "./sceneArena";
import { Effects } from "../render/effects";

const SCENE = "/extracted/scenes/Crossroads_04";
const FSM = "/extracted/fsm/gruz";

const FSM_FILES = [
  "Giant Fly__Big Fly Control", "Giant Fly__bouncer_control", "Snore__Snore Control", "Battle Range__FSM",
  "Battle Scene__Battle Control", "Battle Gate__BG Control", "Battle Gate 1__BG Control",
  "Corpse Big Fly 1__corpse", "Corpse Big Fly Burster__burster",
  "Fly__Bouncer Control", "Fly 1__Bouncer Control", "Fly 2__Bouncer Control", "Fly 3__Bouncer Control",
  "Fly 4__Bouncer Control", "Fly 5__Bouncer Control", "Fly 6__Bouncer Control",
];

interface Assets {
  scene: Scene;
  gruz: SpriteLibrary;
  fly: SpriteLibrary;
  gates: SpriteLibrary;
  fsm: Record<string, FsmData>;
}

export const gruzMotherEntry: BossEntry = {
  id: "gruz_mother",
  name: "Gruz Mother",
  area: "Forgotten Crossroads",
  description: "Asleep in the old throne room. Strike her to wake her — charges, ceiling slams, and a bellyful of young.",
  portrait: "/extracted/ui/icons/journal/gruz_mother_portrait.png",
  async build(ctx) {
    const [scene, gruz, fly, gates, fsmList] = await Promise.all([
      Scene.load(SCENE, { skipSprite: (p) => p.includes("Battle Gate") }),
      SpriteLibrary.load("/extracted/enemies/giant_fly"),
      SpriteLibrary.load("/extracted/enemies/fly"),
      SpriteLibrary.load("/extracted/props/gates"),
      Promise.all(FSM_FILES.map((f) => loadFsm(`${FSM}/${encodeURIComponent(f)}.json`))),
    ]);
    void ctx.audio?.loadBank("/extracted/audio/gruz", "gruz");
    const fsm = Object.fromEntries(FSM_FILES.map((f, i) => [f, fsmList[i]]));
    return buildArena({ scene, gruz, fly, gates, fsm });
  },
};

function buildArena(a: Assets): Arena {
  const { scene } = a;
  const camera = sceneCamera(scene);
  const b = scene.data.bounds;
  let fw: FsmWorld | null = null;
  let effects: Effects | null = null;
  return {
    name: "Gruz Mother",
    world: scene.world,
    bounds: { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h },
    // The player walks in from the corridor west of the throne room.
    spawn: { x: 80.5, groundY: 16, faceRight: true },
    backgroundColor: "#05070c",
    scenery: () => [...scene.drawables, ...(effects?.drawables() ?? [])],
    cameraTarget: camera,
    start(fight: Fight) {
      effects = new Effects(fight);
      fw = buildWorld(fight, a, effects);
      fight.enemies.push(fw);
      fight.audio?.playMusic("S19 Crossroads Main", 0.8, 1.5);
    },
    update(fight, dt) {
      effects?.update(dt);
      // Battle Control "End" broadcasts BG OPEN once every enemy is dead
      if (fw && !fight.ended && fw.graph.findByName("Battle Scene")?.fsm("Battle Control")?.stateName === "End") fight.end("victory");
    },
  };
}

function buildWorld(fight: Fight, a: Assets, fx: Effects): FsmWorld {
  const world = a.scene.world;
  let w!: FsmWorld;
  const music: Record<string, string> = { EnemyBattle: "S18 Enemy Battle-02 LOOP", Crossroads: "S19 Crossroads Main" };
  w = new FsmWorld(fight, world, {
    playClip: (clip, volume, pitch) => fight.audio?.play(clip, { volume, pitch }),
    playSource: (go) => {
      go.audioHandle?.stop();
      go.audioHandle = go.audioClip ? fight.audio?.play(go.audioClip, { volume: go.audioVolume, loop: go.audioLoop }) ?? null : null;
    },
    stopSource: (go) => {
      go.audioHandle?.stop();
      go.audioHandle = null;
    },
    applyMusicCue: (cue) => music[cue] && fight.audio?.playMusic(music[cue], 0.9, 0.2),
    audioSnapshot: (name, t) => {
      if (name === "Silent") fight.audio?.stopMusic(Math.max(0.1, t));
    },
    spawn: (prefab, pos, rot, z) => spawnPrefab(prefab, pos, rot, z ?? 0),
    spawnParticles: (kind, pos, n, s0, s1, a0, a1, ov) => fx.particles(kind, pos, n, s0, s1, a0, a1, ov ?? 0),
    cameraEvent: (name) => fx.cameraEvent(name),
    cameraVar: (name, value) => fx.cameraVar(name, value),
    areaTitle: (ev) => fx.bossTitle(ev),
    isBossScene: false,
  });
  const g = w.graph;
  w.cameraGO.nativeEvents.push((n) => fx.cameraEvent(n));
  w.cameraGO.nativeVarSetters.push((_f, v, val) => fx.cameraVar(v, val));
  const areaTitle = g.create("Area Title");
  areaTitle.activeSelf = false;
  areaTitle.nativeVarSetters.push((_f, v, val) => v === "Area Event" && fx.bossTitle(String(val)));
  w.globals.get("AreaTitle").value = areaTitle;

  // ---- Battle Scene + gates
  const battle = g.create("Battle Scene");
  battle.tag = "Battle Scene";
  battle.lx = 94.56;
  battle.ly = 25.74;
  w.addFsm(battle, a.fsm["Battle Scene__Battle Control"]);

  for (const m of a.scene.data.markers.battleGates ?? []) {
    const gate = g.create(m.name);
    gate.layer = Layer.TERRAIN;
    gate.lx = m.pos[0];
    gate.ly = m.pos[1];
    gate.setAnimation(a.gates, "BG Opened");
    gate.terrainCollider = a.scene.named.get(m.name) ?? null;
    const slam = g.create("Slam Effect", gate);
    slam.setAnimation(a.gates, "BG Effect");
    slam.meshVisible = false;
    g.create("Dust", gate);
    g.create("Raise Dust", gate);
    w.addFsm(gate, a.fsm[`${m.name}__BG Control`]);
  }

  // ---- Gruz Mother
  const gruz = g.create("Giant Fly");
  gruz.layer = Layer.ENEMIES;
  gruz.sx = gruz.sy = 1.25;
  gruz.lz = 0.01;
  gruz.setAnimation(a.gruz, "Sleep");
  gruz.addBody(world, { offset: { x: 0.1484375, y: -0.8046875 }, size: { x: 3.515625, y: 1.515625 }, isTrigger: false }, 0);
  gruz.setPosition(99.92, 15.91);
  gruz.audioClip = "big_fly_flying";
  gruz.audioLoop = true;
  const snore = g.create("Snore", gruz);
  snore.lx = -2.21;
  snore.ly = -1.39;
  const damager = g.create("Hero Damager", gruz);
  damager.layer = Layer.ENEMIES;
  damager.activeSelf = false;
  damager.box = { offset: { x: 0.09375, y: 0 }, size: { x: 2.03125, y: 1.5 }, isTrigger: true };
  damager.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };
  const range = g.create("Battle Range", gruz);
  range.layer = 13;
  range.poly = [
    { x: -10.305536270141602, y: 1.700659155845642 }, { x: -10.2529296875, y: 5.18452787399292 },
    { x: -11.740246772766113, y: 6.434643745422363 }, { x: -12.289105415344238, y: 8.953048706054688 },
    { x: 2.3523805141448975, y: 8.4249849319458 }, { x: 2.3686280250549316, y: -1.8892005681991577 },
    { x: -11.593976020812988, y: -1.976783037185669 }, { x: -11.285778999328613, y: 1.0972579717636108 },
  ];
  w.addHealth(gruz, 90, {
    enemyType: 5,
    onHit: (_h, dir) => fx.infectedHit({ x: gruz.x, y: gruz.y - 0.5 }, dir),
    onDeath: (dir, type) => killGruz(gruz, dir, type),
  });
  w.addFsm(gruz, a.fsm["Giant Fly__Big Fly Control"]);
  w.addFsm(gruz, a.fsm["Giant Fly__bouncer_control"]);
  w.addFsm(snore, a.fsm["Snore__Snore Control"]);
  w.addFsm(range, a.fsm["Battle Range__FSM"]);

  // ---- Fly Spawn: 7 baby gruzzers parked below the room until the burster moves them
  const flySpawn = g.create("Fly Spawn");
  flySpawn.lx = 91.6;
  flySpawn.ly = -29.4;
  const flyOffsets: [string, number, number][] = [
    ["Fly", -0.35, -1.2], ["Fly 1", 0.21, 4.08], ["Fly 2", 0.3, 0.32], ["Fly 3", -0.96, 0.14],
    ["Fly 4", 0.42, 1.94], ["Fly 5", -0.91, 3.11], ["Fly 6", -1.17, 1.53],
  ];
  for (const [name, ox, oy] of flyOffsets) {
    const f = g.create(name, flySpawn);
    f.layer = Layer.ENEMIES;
    f.lz = 0.01;
    f.setAnimation(a.fly, "Fly");
    f.addBody(world, { offset: { x: 0.0390625, y: -0.03125 }, size: { x: 0.890625, y: 0.84375 }, isTrigger: false }, 0);
    f.setPosition(flySpawn.x + ox, flySpawn.y + oy);
    f.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };
    f.recoil = { speedBase: 15, duration: 0.15, state: 0, dir: 0, speed: 0, time: 0, sweeping: false };
    f.battleScene = battle;
    w.addHealth(f, 8, { enemyType: 0, onDeath: (dir) => killFly(f, dir), onHit: (_h, dir) => fx.infectedHit({ x: f.x, y: f.y }, dir) });
    w.addFsm(f, a.fsm[`${name}__Bouncer Control`]);
  }

  // ---- deaths

  function killGruz(go: GO, dir: number | null, type: AttackTypes) {
    void type;
    // EnemyDeathEffects: the pre-made corpse child is detached in place (no rigidbody), FreezeMoment(1)
    fight.freezeMomentType(1);
    fight.sfx("enemy_death_sword");
    const corpse = g.create("Corpse Big Fly 1");
    corpse.layer = 26;
    corpse.lx = go.x;
    corpse.ly = go.y;
    corpse.lz = 0.0085;
    corpse.sx = 1.25 * Math.sign(go.sx);
    corpse.sy = 1.25;
    corpse.setAnimation(a.gruz, "Fly");
    corpse.flash.play("flashInfected");
    go.audioHandle?.stop();
    go.destroy();
    w.addFsm(corpse, a.fsm["Corpse Big Fly 1__corpse"]);
    void dir;
  }

  function killFly(go: GO, dir: number | null) {
    // EnemyDeathEffects (Infected): sounds, splat, corpse falls
    fight.sfx("enemy_death_sword", 1);
    fx.deathSplat({ x: go.x, y: go.y });
    fight.cameraShake(0.12, 0.15);
    fight.freezeMomentType(1);
    const corpse = g.create("Corpse Fly");
    corpse.layer = 26;
    corpse.lz = 0.0085;
    corpse.sx = go.sx;
    corpse.setAnimation(a.fly, "Death Air");
    corpse.addBody(world, { offset: { x: 0, y: 0 }, size: { x: 0.6, y: 0.5 }, isTrigger: false }, 1);
    corpse.setPosition(go.x, go.y);
    const ang = dir === 0 ? 60 : dir === 2 ? 120 : dir === 3 ? 270 : 90;
    corpse.setVelocity(Math.cos((ang * Math.PI) / 180) * 10, Math.sin((ang * Math.PI) / 180) * 10);
    corpse.onCollisionEnter.add((c) => {
      if (c.normal.y > 0.5) {
        corpse.anim?.play("Death Land");
        corpse.setVelocity(0, 0);
      }
    });
    go.destroy();
  }

  function spawnPrefab(prefab: string, pos: Vec2, rot: number, z: number): GO | null {
    if (prefab === "Corpse Big Fly Burster") {
      const bu = g.create("Corpse Big Fly Burster");
      bu.layer = 26;
      bu.lz = 0.03;
      bu.setAnimation(a.gruz, "Fall");
      bu.addBody(world, { offset: { x: 0.046875, y: -0.6484375 }, size: { x: 2.4375, y: 1.703125 }, isTrigger: false }, 1);
      bu.setPosition(pos.x, pos.y);
      bu.bounceFactor = 0.5;
      const steam = g.create("Corpse Steam", bu);
      steam.particles = fx.steam(steam);
      const burst = g.create("Burst Effects", bu);
      burst.activeSelf = false;
      w.addFsm(bu, a.fsm["Corpse Big Fly Burster__burster"]);
      return bu;
    }
    fx.spawn(prefab, pos, rot, z);
    return null;
  }

  return w;
}
