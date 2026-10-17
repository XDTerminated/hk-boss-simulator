// Gruz Mother — Forgotten Crossroads (Crossroads_04), the original arena.
// Every behaviour runs from the game's own PlayMaker FSMs (public/extracted/fsm/gruz/*.json).
import { Layer, type Vec2 } from "../engine/physics";
import { SpriteLibrary } from "../engine/tk2d";
import { AttackTypes, cardinalDirection } from "../enemy/healthManager";
import type { Arena, Fight } from "../game/fight";
import type { GO } from "../fsm/gameObject";
import { FsmWorld, loadFsm } from "../fsm/fsmWorld";
import type { FsmData } from "../fsm/types";
import { Scene } from "../render/scene";
import type { BossEntry } from "./registry";
import { sceneCamera } from "./sceneArena";
import { Effects } from "../render/effects";
import type { ParticleLib } from "../render/particles";
import { audioHost } from "../fsm/host";
import { FLY, GIANT_FLY, GIANT_FLY_SNORE } from "../engine/audioSources";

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
  /** The room's and the fight's ParticleSystems (tools/export_particles.py). */
  particles: ParticleLib | null;
}

/** Particle prefabs this fight spawns (besides the room's own systems and the debris / blood prefabs). */
const PARTICLE_PREFABS = [
  "Corpse Big Fly Burster", "Corpse Fly", "Death Puff Large", "Death Puff Boss", "Death Explode Boss", "Death Puff Med",
  "Dust Impact Med", "Dust Land Med", "Hit Puff Med",
];

export const gruzMotherEntry: BossEntry = {
  id: "gruz_mother",
  name: "Gruz Mother",
  area: "Forgotten Crossroads",
  description: "Asleep in the old throne room. Strike her to wake her — charges, ceiling slams, and a bellyful of young.",
  portrait: "/extracted/ui/icons/journal/gruz_mother_portrait.png",
  async build(ctx) {
    const [scene, gruz, fly, gates, fsmList, particles] = await Promise.all([
      Scene.load(SCENE, { skipSprite: (p) => p.includes("Battle Gate") }),
      SpriteLibrary.load("/extracted/enemies/giant_fly"),
      SpriteLibrary.load("/extracted/enemies/fly"),
      SpriteLibrary.load("/extracted/props/gates"),
      Promise.all(FSM_FILES.map((f) => loadFsm(`${FSM}/${encodeURIComponent(f)}.json`))),
      Effects.loadParticles(["level40", ...PARTICLE_PREFABS]),
    ]);
    void ctx.audio?.loadBank("/extracted/audio/gruz", "gruz");
    const fsm = Object.fromEntries(FSM_FILES.map((f, i) => [f, fsmList[i]]));
    return buildArena({ scene, gruz, fly, gates, fsm, particles });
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
    staticScenery: () => scene.drawables,
    scenery: () => effects?.drawables() ?? [],
    cameraTarget: camera,
    start(fight: Fight) {
      effects = new Effects(fight, a.particles);
      fw = buildWorld(fight, a, effects);
      fight.enemies.push(fw);
      fight.audio?.playMusic("S19 Crossroads Main", 0.8, 1.5);
    },
    update(fight, dt) {
      effects?.update(dt);
      // Battle Control "End" broadcasts BG OPEN once every enemy is dead
      // (a Knight who is already dead doesn't win; his death sequence ends the fight)
      if (fw && !fight.ended && !fight.hero.cState.dead && fw.graph.findByName("Battle Scene")?.fsm("Battle Control")?.stateName === "End") fight.end("victory");
    },
  };
}

function buildWorld(fight: Fight, a: Assets, fx: Effects): FsmWorld {
  const world = a.scene.world;
  let w!: FsmWorld;
  const music: Record<string, string> = { EnemyBattle: "S18 Enemy Battle-02 LOOP", Crossroads: "S19 Crossroads Main" };
  w = new FsmWorld(fight, world, {
    ...audioHost(fight.audio),
    applyMusicCue: (cue) => music[cue] && fight.audio?.playMusic(music[cue], 0.9, 0.2),
    audioSnapshot: (name, t) => {
      if (name === "Silent") fight.audio?.stopMusic(Math.max(0.1, t));
    },
    spawn: (prefab, pos, rot, z, euler) => spawnPrefab(prefab, pos, rot, z ?? 0, euler),
    spawnParticles: (kind, pos, n, s0, s1, a0, a1) => fx.spawnRandom(kind, pos, n, s0, s1, a0, a1),
    cameraEvent: (name) => fx.cameraEvent(name),
    cameraVar: (name, value) => fx.cameraVar(name, value),
    areaTitle: (ev) => fx.bossTitle(ev),
    isBossScene: false,
  });
  const g = w.graph;
  fx.bind(g);
  // the room's own running ParticleSystems (charm shop steam and smoke, bench motes, foreground swarms)
  fx.sceneSystems("level40", (p) => p.startsWith("_Enemies") || p.startsWith("_Props/Battle Gate"));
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
    // Close Effect (layer 25): local (0, -0.47) scale 1.5, MeshRenderer disabled, "BG Effect" plays automatically;
    // the gate FSM's "Slam Effect" variable points at it
    const slam = g.create("Close Effect", gate);
    slam.ly = -0.47;
    slam.sx = slam.sy = 1.5;
    slam.setAnimation(a.gates, "BG Effect");
    slam.meshVisible = false;
    // gate ParticleSystems (BG Control plays them when the gate shuts / opens)
    fx.attach(g.create("Dust", gate), "level40", `_Props/${m.name}/Dust`, true);
    fx.attach(g.create("Raise Dust", gate), "level40", `_Props/${m.name}/Raise Dust`, true);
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
  // the scene's AudioSource (loop) starts with no clip: "Buzz"/"Super End" assign big_fly_flying, "Charge" the charge loop
  gruz.audioClip = null;
  gruz.audioLoop = true;
  gruz.audioSpec = GIANT_FLY;
  const snore = g.create("Snore", gruz);
  // AudioSource big_fly_snore_loop, loop, PlayOnAwake; Big Fly Control destroys Snore when she wakes
  snore.audioSpec = GIANT_FLY_SNORE;
  snore.audioClip = "big_fly_snore_loop";
  snore.audioLoop = true;
  snore.lx = -2.21;
  snore.ly = -1.39;
  // its ParticleSystem (the snore bubbles; Snore Control sets the emission rate)
  fx.attach(snore, "level40", "_Enemies/Giant Fly/Snore");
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
  const gruzHealth = w.addHealth(gruz, 90, {
    enemyType: 5,
    onHit: (_h, dir) => fx.infectedHit({ x: gruz.x, y: gruz.y - 0.5 }, dir, { x: gruz.x, y: gruz.y }, gruz.z),
    onDeath: (dir, type) => killGruz(gruz, dir, type),
  });
  // prefab HealthManager: starts invincible (until Battle Range / Wake), no clang/recoil on blocked hits
  gruzHealth.invincible = true;
  gruzHealth.preventInvincibleEffect = true;
  w.addFsm(gruz, a.fsm["Giant Fly__Big Fly Control"]);
  w.addFsm(gruz, a.fsm["Giant Fly__bouncer_control"]);
  w.addFsm(snore, a.fsm["Snore__Snore Control"]);
  // PlayOnAwake (started as soon as the clip has decoded; GO.destroy stops it)
  let snoring = false;
  snore.onUpdate = () => {
    if (snoring || !fight.audio?.has("big_fly_snore_loop")) return;
    snoring = true;
    w.graph.host.playSource(snore);
  };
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
    // AudioSource fly_flying (sharedassets33 #22), loop, PlayOnAwake, volume 0.8 (FLY): the parked flies are far
    // below the room, so positional rolloff keeps them silent until the burster brings them up
    f.audioSpec = FLY;
    f.audioVolume = FLY.volume;
    f.audioClip = "fly_flying";
    f.audioLoop = true;
    let buzzing = false;
    f.onUpdate = () => {
      if (buzzing || !fight.audio?.has("fly_flying")) return;
      buzzing = true;
      w.graph.host.playSource(f);
    };
    f.layer = Layer.ENEMIES;
    f.lz = 0.01;
    f.setAnimation(a.fly, "Fly");
    f.addBody(world, { offset: { x: 0.0390625, y: -0.03125 }, size: { x: 0.890625, y: 0.84375 }, isTrigger: false }, 0);
    f.setPosition(flySpawn.x + ox, flySpawn.y + oy);
    // EnemyDetector child: layer 24 "Bouncer" box, solid against other flies' detectors
    w.addDetector(f, { x: 0.07, y: -0.03 }, { x: 1.03, y: 1.01 }, 24);
    f.damageHero = { amount: 1, hazardType: 1, shadowDashHazard: false };
    f.recoil = { speedBase: 15, duration: 0.15, state: 0, dir: 0, speed: 0, time: 0, sweeping: false };
    f.battleScene = battle;
    w.addHealth(f, 8, { enemyType: 0, onDeath: (dir) => killFly(f, dir), onHit: (_h, dir) => fx.infectedHit({ x: f.x, y: f.y }, dir, { x: f.x, y: f.y }, f.z) });
    w.addFsm(f, a.fsm[`${name}__Bouncer Control`]);
  }

  // ---- deaths

  function killGruz(go: GO, dir: number | null, type: AttackTypes) {
    void type;
    // EnemyDeathEffects, enemyDeathType LargeInfected: the pre-made corpse child is detached in place (no
    // rigidbody), corpse flashInfected, Death Puff Large, AverageShake, Death Wave Infected, 75-80 blood at
    // 20-25, FreezeMoment(1). Its enemyDeathSwordClip / enemyDamageClip are empty, so the death itself is silent.
    fx.cameraEvent("AverageShake");
    fight.fx.wave(go.x, go.y); // the x2 spawn scale is overwritten by WaveEffectControl.Update before it renders
    fx.spawn("Death Puff Large", { x: go.x, y: go.y }, 0, go.z);
    fx.spawnBlood({ x: go.x, y: go.y }, 75, 80, 20, 25, 0, 360, go.z);
    fight.freezeMomentType(1);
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
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    // EnemyDeathEffects.EmitCorpse: corpse prefab (sharedassets40 #91) at the fly's position, z 0.008-0.009,
    // scale sign copied from the fly, flung by the cardinal attack direction at corpseFlingSpeed 20
    const corpse = g.create("Corpse Fly");
    corpse.layer = 26;
    corpse.lz = rnd(0.008, 0.009);
    corpse.sx = Math.sign(go.sx) || 1;
    corpse.setAnimation(a.fly, "Death Air"); // Corpse.Start
    corpse.addBody(world, { offset: { x: 0.0078125, y: 0.0078125 }, size: { x: 0.765625, y: 0.984375 }, isTrigger: false }, 0.7);
    corpse.setPosition(go.x, go.y);
    corpse.bounceFactor = 0.7; // ObjectBounce
    // Corpse Steam (playOnAwake ParticleSystem; the corpse's other systems only play for other death types)
    fx.attach(g.create("Corpse Steam", corpse), "Corpse Fly", "Corpse Steam", true);
    const card = dir === null ? -1 : cardinalDirection(dir);
    let ang = 90, speed = 20;
    if (card === 0) {
      ang = 60;
      corpse.sx = corpse.sx * Math.sign(go.sx); // corpseFacesRight = false
    } else if (card === 2) {
      ang = 120;
      corpse.sx = corpse.sx * -1 * Math.sign(go.sx);
    } else if (card === 3) ang = 270;
    else if (card === 1) {
      ang = rnd(75, 105);
      speed *= 1.3;
    }
    if (dir === null) speed = 0;
    corpse.setVelocity(Math.cos((ang * Math.PI) / 180) * speed, Math.sin((ang * Math.PI) / 180) * speed);
    // Rigidbody2D with free rotation (Corpse Fly #91: constraints 0, angular drag 0.05, no material): the box
    // tumbles against the terrain. SpinSelfSimple (spinFactor 15) 0.01 s after spawn: AddTorque(-vx * 15), Force mode
    corpse.enableRotation();
    let spinDelay = 0.01;
    // Corpse (breaker, smashBounces 3): every frame with a ground contact counts a bounce; the 3rd smashes it
    let state: "air" | "dying" = "air", bounces = 0, bouncedThisFrame = false;
    const onContact = (c: { normal: Vec2 }) => {
      if (state !== "air" || c.normal.y <= 0.5 || bouncedThisFrame) return;
      bounces++;
      bouncedThisFrame = true;
      if (bounces >= 3) {
        // Smash: blood 6-8 at 10-20 between 75 and 105 degrees, "Death Land", stop
        fx.spawnBlood({ x: corpse.x, y: corpse.y }, 6, 8, 10, 20, 75, 105, corpse.z);
        corpse.anim?.play("Death Land");
        corpse.setVelocity(0, 0);
        state = "dying";
      }
    };
    corpse.onCollisionEnter.add(onContact);
    corpse.onCollisionStay.add(onContact);
    corpse.onUpdate = (dt) => {
      bouncedThisFrame = false;
      if (spinDelay > 0 && (spinDelay -= dt) <= 0 && corpse.body?.rigid) {
        corpse.angularVelocity += ((-corpse.body.vx * 15 * 0.02) / corpse.body.rigid.I) * (180 / Math.PI);
      }
      if (state === "dying" && !corpse.anim?.playing) corpse.destroy();
      else if (state === "air" && corpse.y < -10) corpse.destroy();
    };

    // EmitInfectedEffects: death sword + damage sounds (pitch 0.75-1.25), corpse flash, Death Wave Infected,
    // 8-10 blood at 15-20, Death Puff Med, EnemyKillShake; then FreezeMoment(1)
    const at = { x: go.x, y: go.y, z: go.z }; // AudioEvent.SpawnAndPlayOneShot(Audio Player Actor, transform.position)
    fight.sfx("enemy_death_sword", 1, rnd(0.75, 1.25), at);
    fight.sfx("enemy_damage", 1, rnd(0.75, 1.25), at);
    corpse.flash.play("flashInfected");
    fight.fx.wave(go.x, go.y); // spawn scale 1.25 is overwritten by WaveEffectControl.Update
    fx.spawnBlood({ x: go.x, y: go.y }, 8, 10, 15, 20, 0, 360, go.z);
    fx.spawn("Death Puff Med", { x: go.x, y: go.y }, 0, go.z);
    fx.cameraEvent("EnemyKillShake");
    fight.freezeMomentType(1);
    go.destroy();
  }

  function spawnPrefab(prefab: string, pos: Vec2, rot: number, z: number, euler?: number[]): GO | null {
    if (prefab === "Corpse Big Fly Burster") {
      const bu = g.create("Corpse Big Fly Burster");
      bu.layer = 26;
      bu.lz = z;
      bu.sx = bu.sy = 1.25; // prefab localScale; the corpse's "Blow" SetScale only overrides x
      bu.setAnimation(a.gruz, "Fall"); // defaultClipId 10
      bu.addBody(world, { offset: { x: 0.046875, y: -0.6484375 }, size: { x: 2.4375, y: 1.703125 }, isTrigger: false }, 1);
      bu.setPosition(pos.x, pos.y);
      bu.body!.friction = 0.2; // collider material "Geo Small"
      bu.bounceFactor = 0.5;
      // Corpse Steam (looping, playOnAwake; burster "Stop Emit" turns its emission off) and Burst Effects (inactive
      // until "Spawn": Pt Gas + Pt Plume play on awake)
      fx.attach(g.create("Corpse Steam", bu), "Corpse Big Fly Burster", "Corpse Steam", true);
      const burst = g.create("Burst Effects", bu);
      burst.activeSelf = false;
      fx.attach(g.create("Pt Gas", burst), "Corpse Big Fly Burster", "Burst Effects/Pt Gas", true);
      fx.attach(g.create("Pt Plume", burst), "Corpse Big Fly Burster", "Burst Effects/Pt Plume", true);
      w.addFsm(bu, a.fsm["Corpse Big Fly Burster__burster"]);
      return bu;
    }
    return fx.spawn(prefab, pos, rot, z, euler);
  }

  return w;
}
