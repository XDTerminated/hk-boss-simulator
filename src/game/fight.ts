// One fight: hero + arena + enemies, running Unity's frame order.
//   [FixedUpdate -> physics -> collision/trigger callbacks] x N (50 Hz accumulator, scaled time)
//   input -> Update -> coroutines -> LateUpdate (animators) -> render
import type { AudioPos, AudioSystem } from "../engine/audio";
import { AUDIO_PLAYER_ACTOR, AUDIO_PLAYER_UI, heroDeathSoundSource, heroSoundSource, KNIGHT_Z, LISTENER_Z } from "../engine/audioSources";
import type { AudioSourceSpec } from "../engine/spatial";
import { type Coroutine, CoroutineRunner, waitSeconds } from "../engine/coroutine";
import type { Input } from "../engine/input";
import { type Box, type Collider, FIXED_DT, GRAVITY, Layer, MAX_DT, type Vec2, type World, colliderOverlapsBox, colliderOverlapsPoly } from "../engine/physics";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { Time } from "../engine/time";
import { roundToInt } from "../enemy/healthManager";
import { AttackTypes, type HealthManager, type HitInstance } from "../enemy/healthManager";
import { HC, KNIGHT_BODY } from "../hero/constants";
import { HERO_SOUNDS, HeroController, type HeroEvent } from "../hero/heroController";
import { type CharmArt, NO_CHARM_ART } from "../hero/charmAssets";
import type { SoundHandle, SoundOptions, Target, TargetNode } from "../hero/charmHost";
import { CharmEffects } from "../hero/charms";
import { DreamNail } from "../hero/dreamNail";
import { SuperDash } from "../hero/superDash";
import { KnightMoveFx } from "../hero/moveFx";
import type { NailSlash } from "../hero/nailSlash";
import { SpellControl, type SpellHitEvent } from "../hero/spells";
import { HEADLESS } from "../engine/assets";
import { GameCamera, type HeroCamState } from "../render/camera";
import { ScreenFader } from "../render/fade";
import { FxLayer } from "../render/fx";
import type { Effects } from "../render/effects";
import { KnightFx } from "../render/knightFx";
import { PrefabFx } from "../render/prefabFx";
import { FramePipeline, type Viewport } from "../render/pipeline";
import type { LookCarrier, SceneLook } from "../render/sceneLook";
import { StaticLayers } from "../render/staticLayers";
import { CAM_DIST, type Drawable, mergeDrawablesInto, sortDrawables, View } from "../render/view";
import { CameraShake } from "./cameraShake";
import { HeroDeath, preloadHeroDeath } from "./heroDeath";
import type { Loadout } from "./loadout";

export interface Enemy {
  name: string;
  /** Custom nail-hit routing (FSM scenes: damages_enemy parent/grandparent rules). */
  nailHit?(s: NailSlash, c: Collider, hit: Omit<HitInstance, "source"> & { source: Vec2 }): void;
  /** Spell / generic damage routing without a per-swing limit. */
  damageTarget?(c: Collider, hit: Omit<HitInstance, "source"> & { source: Vec2 }): void;
  clearSlash?(s: NailSlash): void;
  /** The GameObject of one of its hurt colliders, for damage that doesn't go through Hit(). */
  node?(c: Collider): TargetNode | null;
  /** Called after every body (including the Knight) has stepped this FixedUpdate. */
  afterPhysics?(): void;
  isBoss?: boolean;
  /** Colliders the nail/spells can hit (layer 11). */
  hurtColliders(): Collider[];
  /** An event from the Knight's FSMs to every FSM of the scene. */
  broadcast?(event: string): void;
  /** Colliders that damage the hero. */
  damageColliders(): Collider[];
  /** Colliders on layers 12, 17 and 22 the Dreamshield meets, harmful to the Knight or not (default: damageColliders). */
  shieldColliders?(): Collider[];
  health: HealthManager | null;
  position(): Vec2;
  /** Removed from the fight when false. */
  active: boolean;
  fixedUpdate?(): void;
  update?(dt: number): void;
  lateUpdate?(dt: number): void;
  drawables(): Drawable[];
}

export interface Arena {
  name: string;
  world: World;
  /** Camera clamp region. */
  bounds: Box;
  spawn: { x: number; groundY: number; faceRight: boolean };
  /** Scenery drawn this frame (effects etc.); sorted together with the enemies every frame. */
  scenery(view: View): Drawable[];
  /** Scenery that never changes (the room's sprites): returns the same array every call, sorted once. */
  staticScenery?(): Drawable[];
  /** Called once when the fight starts: spawn enemies, start battle logic. */
  start(fight: Fight): void;
  update?(fight: Fight, dt: number): void;
  /** Optional camera override (CameraLockArea). */
  cameraTarget?(fight: Fight, hero: Vec2): Vec2;
  backgroundColor?: string;
  /** Spikes of the room (DamageHero with a hazard type), and the HazardRespawnMarker they send the Knight back to. */
  hazards?: Collider[];
  /** The nail met a hazard (TinkEffect): where it was and which way it swung. */
  hazardTink?(c: Collider, at: Vec2, direction: number): void;
  hazardRespawn?: { x: number; y: number; faceRight: boolean };
  /** HazardRespawnTrigger: walking into `box` makes `to` the place to come back to. */
  respawnTriggers?: { box: Box; once: boolean; to: { x: number; y: number; faceRight: boolean } }[];
}

export interface DebugOptions {
  hitboxes: boolean;
  timeScale: number;
  paused: boolean;
}

export type FightOutcome = { result: "victory" | "death" | "quit"; time: number; hitsTaken: number };

export class Fight {
  readonly co = new CoroutineRunner();
  readonly hero: HeroController;
  readonly view: View;
  readonly world: World;
  enemies: Enemy[] = [];
  readonly debug: DebugOptions = { hitboxes: false, timeScale: 1, paused: false };
  onEnd: ((o: FightOutcome) => void) | null = null;
  onHeroEvent: ((e: HeroEvent, data?: unknown) => void) | null = null;
  /** Elapsed fight time (scaled). */
  elapsed = 0;
  hitsTaken = 0;
  ended = false;
  /** Fraction of a fixed step since the last physics update (Rigidbody2D interpolation). */
  renderAlpha = 1;
  private staticSrc: Drawable[] | null = null;
  /** The room's static scenery, sorted once (diagnostics), and split at the BlurPlane: near (scene camera), far (background camera). */
  private staticSorted: Drawable[] = [];
  private staticNear: Drawable[] = [];
  private staticFar: Drawable[] = [];
  private staticSplitZ = NaN;
  private staticLayers: StaticLayers | null = null;
  /** Per-frame draw lists, reused so rendering allocates (almost) nothing per frame. */
  private readonly frameDyn: Drawable[] = [];
  private readonly frameDynNear: Drawable[] = [];
  private readonly frameDynFar: Drawable[] = [];
  private readonly frameNear: Drawable[] = [];
  private readonly frameFar: Drawable[] = [];
  private frameNearStatic = new Uint8Array(0);
  private frameFarStatic = new Uint8Array(0);
  /** The Knight's drawable (sorting layer Default, order 0, z 0.004); reads renderHx/renderHy. */
  private renderHx = 0;
  private renderHy = 0;
  private readonly knightDrawable: Drawable = { sortLayer: 0, order: 0, z: 0.004, draw: (v) => this.drawKnight(v) };
  /** Hit cracks, ghost slashes, slash impacts… */
  readonly fx: FxLayer;
  /** CameraTarget + CameraController port (advanced in Update/LateUpdate with scaled time). */
  readonly camera: GameCamera;
  /** Effect prefabs (jump dust, dash bursts, hit flashes, spell impacts…). */
  readonly prefabFx: PrefabFx;
  readonly moveFx: KnightMoveFx;
  /** The boss's effect spawner (debris, blood), once the arena has made it. */
  effects: Effects | null = null;
  /** Knight/HeroLight + Knight/Vignette. */
  readonly knightFx = new KnightFx();
  /** Knight/Hero Death, active once the Knight dies (HeroController.Die → heroDeathPrefab.SetActive(true)). */
  heroDeath: HeroDeath | null = null;
  /** HudCamera/Blanker (CameraFade "RESPAWN FADE"). */
  readonly blanker = new ScreenFader();
  /** Camera viewport inside the visible canvas (ForceCameraAspect), set each render. */
  viewport: Viewport | null = null;
  private look: SceneLook | undefined;
  private pipeline: FramePipeline | null = null;
  private outCtx: CanvasRenderingContext2D;

  private acc = 0;
  private timeSlowedCount = 0;
  /** CameraParent "CameraShake" FSM. */
  readonly shake = new CameraShake();
  private hazardContacts = new Set<string>();
  /** HazardRespawnTriggers the Knight is in (or has used up). */
  private readonly inRespawn = new Set<object>();
  private slashHits = new Map<NailSlash, Set<Collider>>();
  private trace: { x: number; y: number; kind: string }[] = [];
  private fps = 60;
  private fpsAcc = { t: 0, n: 0 };

  constructor(
    ctx: CanvasRenderingContext2D,
    readonly arena: Arena,
    readonly input: Input,
    readonly lib: SpriteLibrary,
    readonly audio: AudioSystem | null,
    readonly loadout: Loadout,
    spellLib: SpriteLibrary | null = null,
    hitFx: FxLayer | null = null,
    readonly charmArt: CharmArt = NO_CHARM_ART,
  ) {
    this.fx = hitFx ?? new FxLayer(null);
    this.outCtx = ctx;
    this.view = new View(ctx);
    this.world = arena.world;
    Time.timeScale = 1;
    Time.time = 0;
    this.hero = new HeroController(
      {
        world: this.world,
        input,
        co: this.co,
        freezeMoment: (d, w, u, t) => this.FreezeMoment(d, w, u, t),
        sfx: (name, volume) => this.heroSfx(name, volume),
        sfxAt: (name, at) => this.audio?.play(name, { source: AUDIO_PLAYER_ACTOR, at }) ?? null,
        loop: (name, playing) => this.loop(name, playing),
        emit: (e, data) => this.heroEvent(e, data),
      },
      lib,
    );
    this.hero.playerData.applyLoadout(loadout);
    this.hero.drawn = () => this.knightXf();
    this.prefabFx = this.hero.fx = new PrefabFx(charmArt.fx, charmArt.particles, this.world);
    this.moveFx = new KnightMoveFx(this.hero, this.prefabFx, this.hero.drawn, this.fx, () => this.effects);
    if (spellLib) this.hero.spells = new SpellControl(this.hero, spellLib);
    this.hero.nailArts.spellLib = spellLib;
    this.hero.charms = new CharmEffects(this.hero, {
      world: this.world,
      fx: this.fx,
      targets: () => this.targets(),
      projectiles: () => this.enemies.flatMap((e) => e.shieldColliders?.() ?? e.damageColliders()).filter((c) => c.enabled !== false && (c.layer === Layer.PROJECTILES || c.layer === Layer.ENEMY_ATTACK || c.layer === Layer.HERO_ATTACK)),
      sound: (name, o = {}) => this.charmSound(name, o),
      shake: (event) => this.shake.event(event),
    }, charmArt);
    this.hero.superDash = new SuperDash(this.hero, lib, this.hero.charms, spellLib);
    this.hero.dreamNail = new DreamNail(this.hero, this.hero.charms, spellLib);
    const s = arena.spawn;
    this.hero.spawn(s.x, s.groundY, s.faceRight);
    this.look = (arena.cameraTarget as LookCarrier | undefined)?.sceneLook;
    this.camera = new GameCamera(this.look?.camera ?? { width: arena.bounds.x1, height: arena.bounds.y1, locks: [] });
    this.camera.init(this.heroCam());
    this.view.x = this.camera.x;
    this.view.y = this.camera.y;
    this.updateListener(0);
    if (this.look?.heroLightColor) this.knightFx.lightColor = this.look.heroLightColor;
    if (this.look?.overLayer !== undefined) this.knightFx.overLayer = this.prefabFx.overLayer = this.fx.overLayer = this.look.overLayer;
    void this.knightFx.load();
    void preloadHeroDeath();
    arena.start(this);
  }

  /**
   * A gameplay sound. With `at` it plays on `source` (default "Audio Player Actor", what HealthManager & co. spawn
   * at transform.position) and is spatialised from there; without, it plays 2D.
   */
  sfx(name: string, volume = 1, pitch = 1, at?: AudioPos, source: AudioSourceSpec = AUDIO_PLAYER_ACTOR) {
    this.audio?.play(name, { volume, pitch, at, source: at ? source : undefined });
  }

  /** Loops of charm objects also have to go quiet when the fight pauses or ends. */
  private charmSound(name: string, o: SoundOptions): SoundHandle | null {
    if (o.loop && this.ended) return null;
    const source = o.spec ?? (o.at ? AUDIO_PLAYER_ACTOR : AUDIO_PLAYER_UI);
    return this.audio?.play(name, { volume: o.volume, pitch: o.pitch, loop: o.loop, at: o.at, source }) ?? null;
  }

  /** Enemies-layer colliders with their GameObjects. */
  private targets(): Target[] {
    const out: Target[] = [];
    for (const e of this.enemies) {
      if (!e.node) continue;
      for (const collider of e.hurtColliders()) {
        if (collider.enabled === false || collider.layer !== Layer.ENEMIES) continue;
        const node = e.node(collider);
        if (node && !node.destroyed) out.push({ collider, node });
      }
    }
    return out;
  }

  /** How much closer the boss's FSMs have moved the camera. */
  cameraZoom = 0;

  /** Spell, nail art and charm hit boxes of this physics step. */
  stepHits: SpellHitEvent[] = [];

  /** The Knight's transform (z 0.004), read live by sources that follow him. */
  private readonly knightPos: AudioPos = ((f: Fight) => ({
    get x() { return f.hero.body.x; },
    get y() { return f.hero.body.y; },
    z: KNIGHT_Z,
  }))(this);

  /** A Knight sound, on the AudioSource HeroController / HeroAudioController / his FSMs play it on. */
  private heroSfx(name: string, volume?: number) {
    const s = heroSoundSource(name);
    const at = s.follow ? this.knightPos : { x: this.hero.body.x, y: this.hero.body.y, z: KNIGHT_Z };
    // HeroAudioController: Knight/Sounds/Jump and Walljump are volume 0.5, pitch 0.9–1.1. The soft landing is played
    // by the SoftLandEffect prefab instead (PlayOneShot, volume 1, pitch 1)
    let pitch = 1;
    let vol = volume ?? 1;
    if (name === HERO_SOUNDS.JUMP) this.jumpPitch = 0.9 + Math.random() * 0.2;
    if (name === HERO_SOUNDS.WALLJUMP) this.wallJumpPitch = 0.9 + Math.random() * 0.2;
    if (name === HERO_SOUNDS.JUMP) { pitch = this.jumpPitch; vol *= 0.5; }
    if (name === HERO_SOUNDS.WALLJUMP) { pitch = this.wallJumpPitch; vol *= 0.5; }
    this.audio?.play(name, { volume: vol, pitch, source: s.spec, at });
  }

  private jumpPitch = 1;
  private wallJumpPitch = 1;
  /** HeroAudioController.FadeInVolume(falling, 0.7): volume 0 → 1 over 0.7 s of game time. */
  private fallingFade: { gain: AudioParam | undefined; t: number } | null = null;

  /** AudioListener = tk2dCamera (camera centre + CameraParent shake, z -38.1). */
  private updateListener(dt: number) {
    this.audio?.setListener(this.camera.x + this.view.shakeX, this.camera.y + this.view.shakeY, LISTENER_Z, dt);
  }

  private loops = new Map<string, { stop(): void }>();

  /** Start/stop a looping AudioSource. */
  loop(name: string, playing: boolean) {
    if (name === HERO_SOUNDS.FALLING) this.shake.setVar("RumblingFall", playing); // StartFallRumble
    const cur = this.loops.get(name);
    if (playing && !cur && !this.debug.paused) {
      const s = heroSoundSource(name);
      // Knight/Sounds/Wallslide isn't a looping source: one play per slide (HeroController plays it once)
      // (nor is the nail art charge-up)
      const looped = name !== HERO_SOUNDS.WALLSLIDE && name !== HERO_SOUNDS.NAIL_ART_CHARGE && name !== "hero_super_dash_charge";
      const falling = name === HERO_SOUNDS.FALLING;
      const h = this.audio?.play(name, { loop: looped, volume: falling ? 0 : 1, source: s.spec, at: this.knightPos });
      if (h) {
        this.loops.set(name, h);
        if (falling) this.fallingFade = { gain: h.gain, t: 0 };
      }
    } else if (!playing && cur) {
      cur.stop();
      this.loops.delete(name);
      if (name === HERO_SOUNDS.FALLING) this.fallingFade = null;
    }
  }

  /** Update-phase audio work driven by game time. */
  private updateHeroAudio(dt: number) {
    const f = this.fallingFade;
    if (!f || !f.gain || f.t >= 0.7) return;
    f.t += dt;
    f.gain.value = Math.min(1, f.t / 0.7);
  }

  /** Stop every looping sound (pause, end of fight). */
  stopLoops() {
    for (const l of this.loops.values()) l.stop();
    this.loops.clear();
    this.hero.charms?.stop();
  }

  private heroEvent(e: HeroEvent, data?: unknown) {
    if (e === "damaged") {
      const d = data as { amount?: number } | undefined;
      if (d?.amount) this.hitsTaken++;
    }
    if (e === "landHard") this.shake.event("AverageShake"); // HardLandEffect.OnEnable
    if (e === "quakeCam") this.camera.setQuake(data as boolean); // CameraTarget.SetQuake
    if (e === "quakeCam") for (const n of this.enemies) n.broadcast?.(data ? "QUAKE FALL START" : "QUAKE FALL END"); // Spell Control, BroadcastAll
    if (e === "shake") this.shake.event(data as string);
    if (e === "artCharged") this.knightFx.nailArtFlash();
    if (e === "death") this.heroDied();
    if (e === "hazardDeath") this.co.start(this.PlayerDeadFromHazard());
    if (e === "damageEffect") {
      // Knight/Effects/Damage Effect "Knight Damage" FSM (a lethal hit goes straight to Die, without StartRecoil)
      this.shake.event("AverageShake");
      this.audio?.heroDamaged(); // DAMAGE LOWPASS
      this.knightFx.damage(); // DAMAGE → Vignette "Darkness Control" + HeroLight "HeroLight Control"
    }
    if (e === "thunk") {
      const p = data as Vec2;
      this.fx.play("Thunk", p.x, p.y, { sx: 1, sy: 1, rot: Math.random() * Math.PI * 2 });
    }
    this.moveFx.on(e, data);
    this.onHeroEvent?.(e, data);
  }

  /** HeroController.Die: renderer.enabled = false, heroDeathPrefab.SetActive(true), then (next frame) gm.PlayerDead. */
  private heroDied() {
    const h = this.hero;
    this.audio?.heroDied();
    this.moveFx.died();
    h.charms?.onHeroDeath();
    this.heroDeath = new HeroDeath(
      {
        lib: this.lib, world: this.world, playerData: h.playerData, co: this.co, fx: this.fx,
        // Hero Death Anim spawns its audio players at the Hero Death object (where the Knight died)
        sfx: (n, v) => this.sfx(n, v, 1, { x: h.body.x, y: h.body.y, z: KNIGHT_Z }, heroDeathSoundSource(n)),
        shake: this.shake,
        freezeMomentType: (t) => this.freezeMomentType(t),
        lightDeath: () => this.knightFx.death(),
        geoToZero: () => {
          h.playerData.geo = 0;
          h.geoEvents.toZero = true;
        },
        soulLost: () => {
          h.soulEvent("MP LOSE");
          h.soulEvent("MP RESERVE ZERO");
        },
        overLayer: this.knightFx.overLayer,
      },
      h.body.x, h.body.y, h.body.scaleX,
    );
    this.co.start(this.PlayerDead(HC.DEATH_WAIT));
  }

  /** GameManager.PlayerDead (started one frame after Die activates Hero Death). */
  private *PlayerDead(waitTime: number): Coroutine {
    yield; // Die: yield return null; StartCoroutine(gm.PlayerDead(DEATH_WAIT))
    this.camera.freezeInPlace(true);
    yield* waitSeconds(waitTime); // WaitForSeconds: scaled time
    this.camera.freezeInPlace(); // cameraCtrl.FadeOut(CameraFadeType.HERO_DEATH): SetMode(FROZEN), "RESPAWN FADE"
    this.blanker.fadeIn(0.75);
    yield* waitSeconds(0.8);
    // ReadyForRespawn in the game; here the fight ends and the results screen shows over the black screen.
    this.end("death");
  }

  /** Knight Spike Death: the body the spikes throw up (resources #6517). */
  private spikeDeath: { anim: SpriteAnimator; x: number; y: number; vx: number; vy: number; g: number; sx: number } | null = null;

  /** HeroController.DieFromHazard(SPIKES) with GameManager.PlayerDeadFromHazard and HazardRespawn. */
  private *PlayerDeadFromHazard(): Coroutine {
    const h = this.hero, at = this.respawnPoint;
    const spikes = h.hazardKind === 2;
    const anim = new SpriteAnimator(this.lib, h.hazardKind === 3 ? "Acid Death" : "Spike Death Antic");
    const body = (this.spikeDeath = { anim, x: h.body.x, y: h.body.y, vx: 0, vy: 0, g: 0, sx: h.body.scaleX });
    this.sfx("hero_damage", 1, 1, { x: body.x, y: body.y, z: KNIGHT_Z });
    this.freezeMomentType(1);
    this.shake.event("AverageShake");
    this.co.start((function* (): Coroutine {
      if (!spikes) return;
      yield* waitSeconds(0.3);
      anim.play("Spike Death");
      const a = ((80 + Math.random() * 20) * Math.PI) / 180;
      body.vx = Math.cos(a) * 20;
      body.vy = Math.sin(a) * 20;
      body.g = 0.7;
      if (body.vx) body.sx = body.vx > 0 ? -1 : 1; // FaceDirection
    })());
    yield;
    this.camera.freezeInPlace(true);
    this.blanker.fadeIn(0.75); // FadeOut(HERO_HAZARD_DEATH)
    yield* waitSeconds(0.8);
    this.spikeDeath = null; // HAZARD RELOAD
    this.co.start(h.HazardRespawn(at));
    this.camera.init(this.heroCam());
    yield;
    this.blanker.fadeOut(0.5, 0.1); // RESPAWN → FadeIn
  }

  /** Leaving the fight: release GPU resources now instead of waiting for garbage collection. */
  dispose() {
    this.stopLoops();
    this.pipeline?.dispose();
    this.pipeline = null;
  }

  end(result: FightOutcome["result"]) {
    if (this.ended) return;
    this.ended = true;
    this.stopLoops();
    this.onEnd?.({ result, time: this.elapsed, hitsTaken: this.hitsTaken });
  }

  /** GameManager.TimeSlowed: a freeze moment (hit-stop) is running. */
  get timeSlowed() {
    return this.timeSlowedCount > 0;
  }

  // ---- GameManager.FreezeMoment / SetTimeScale

  *FreezeMoment(rampDown: number, wait: number, rampUp: number, target: number): Coroutine {
    this.timeSlowedCount++;
    yield* this.SetTimeScaleOver(target, rampDown);
    for (let t = 0; t < wait; t += Time.unscaledDeltaTime) yield;
    yield* this.SetTimeScaleOver(1, rampUp);
    this.timeSlowedCount--;
  }

  /** GameManager.FreezeMoment(int type) */
  freezeMomentType(type: number) {
    const presets: Record<number, [number, number, number, number]> = {
      0: [0.01, 0.35, 0.1, 0],
      1: [0.04, 0.03, 0.04, 0],
      2: [0.25, 2, 0.25, 0.15],
      3: [0.01, 0.25, 0.1, 0],
      4: [0.01, 0.25, 0.1, 0],
      5: [0.01, 0.25, 0.1, 0],
    };
    const p = presets[type];
    if (p) this.co.start(this.FreezeMoment(...p));
  }

  private *SetTimeScaleOver(newScale: number, duration: number): Coroutine {
    const last = Time.timeScale;
    for (let t = 0; t < duration; t += Time.unscaledDeltaTime) {
      this.SetTimeScale(last + (newScale - last) * Math.min(1, Math.max(0, t / duration)));
      yield;
    }
    this.SetTimeScale(newScale);
  }

  private SetTimeScale(s: number) {
    if (this.timeSlowedCount > 1) s = Math.min(s, Time.timeScale);
    Time.timeScale = s > 0.01 ? s : 0;
  }

  // ---- frame loop

  frame(realDt: number) {
    this.fpsAcc.t += realDt;
    this.fpsAcc.n++;
    if (this.fpsAcc.t >= 1) {
      this.fps = this.fpsAcc.n / this.fpsAcc.t;
      this.fpsAcc = { t: 0, n: 0 };
    }
    if (this.debug.paused) {
      this.render();
      return;
    }
    this.simulate(Math.min(realDt, MAX_DT) * this.debug.timeScale);
    this.render();
  }

  /** HudCamera/Blanker, drawn by the app after the HUD. */
  drawBlanker(ctx: CanvasRenderingContext2D) {
    this.blanker.draw(ctx);
  }

  /** Render the current state immediately (tools). */
  renderNow() {
    this.render();
  }

  /** Run frames synchronously (tests). */
  advance(frames: number, dt = 1 / 60) {
    for (let i = 0; i < frames; i++) this.simulate(dt);
  }

  private simulate(unscaled: number) {
    Time.unscaledDeltaTime = unscaled;
    Time.unscaledTime += unscaled;
    const dt = Math.fround(Math.min(unscaled, MAX_DT) * Time.timeScale); // Unity's deltaTime is a float
    this.acc += dt;
    Time.inFixedStep = true;
    Time.deltaTime = FIXED_DT;
    while (this.acc >= FIXED_DT) {
      this.fixedStep();
      this.acc -= FIXED_DT;
    }
    Time.inFixedStep = false;
    Time.deltaTime = dt;
    Time.time += dt;
    Time.frameCount++;
    if (!this.ended && !this.hero.cState.dead) this.elapsed += dt;

    // LimitSendEvents.Update: the slash's sent-list clears whenever its poly's enabled state changes
    for (const s of Object.values(this.hero.slashes)) {
      if (s.polyEnabled === s.limitPrev) continue;
      s.limitPrev = s.polyEnabled;
      this.slashHits.delete(s);
      for (const e of this.enemies) e.clearSlash?.(s);
    }

    this.input.update();
    const hero = this.hero;
    hero.update(dt);
    this.updateHeroAudio(dt);
    hero.spells?.update(dt);
    hero.nailArts.update(dt);
    hero.superDash?.update(dt);
    hero.dreamNail?.update(dt);
    hero.charms?.update(dt);
    this.moveFx.update(dt);
    this.heroDeath?.update(dt);
    for (const e of this.enemies) e.update?.(dt);
    this.arena.update?.(this, dt);
    this.cameraUpdate(dt);
    hero.animCtrl.update();
    hero.runCoroutines(dt);
    this.co.tick();
    this.fx.update(dt);
    this.prefabFx.update(dt);
    this.blanker.update(dt);
    const sd = this.spikeDeath;
    if (sd) {
      sd.vy += GRAVITY * sd.g * dt;
      sd.x += sd.vx * dt;
      sd.y += sd.vy * dt;
      sd.anim.update(dt);
    }
    // LateUpdate
    hero.lateUpdate();
    hero.animCtrl.animator.update(dt);
    hero.nailArts.lateUpdate(dt);
    hero.superDash?.lateUpdate(dt);
    hero.dreamNail?.lateUpdate(dt);
    hero.charms?.lateUpdate(dt);
    for (const s of Object.values(hero.slashes)) s.anim.update(dt);
    this.heroDeath?.lateUpdate(dt);
    for (const e of this.enemies) e.lateUpdate?.(dt);
    this.enemies = this.enemies.filter((e) => e.active);
    this.cameraLateUpdate(dt);

    this.shake.setVar("RumblingFocus", !!hero.spells?.focusLines || !!hero.superDash?.rumble1);
    this.shake.setVar("RumblingFocus2", !!hero.superDash?.rumble2); // Spell Control: on in Focus, off when it ends
    this.shake.update(dt);
    this.view.shakeX = this.shake.x;
    this.view.shakeY = this.shake.y;
    this.updateListener(dt);
  }

  /** Where a hazard, or a fall out of the room, puts the Knight. */
  private get respawnPoint() {
    const s = this.arena.spawn;
    return this.arena.hazardRespawn ?? { x: s.x, y: s.groundY + 2, faceRight: s.faceRight };
  }

  /** The game would load the room below. */
  private keepInRoom() {
    const b = this.hero.body, { x0, y0, x1, y1 } = b.bounds;
    if (b.y > this.arena.bounds.y0 - 6 && !this.world.pits.some((p) => x0 < p.x1 && x1 > p.x0 && y0 < p.y1 && y1 > p.y0)) return;
    const at = this.respawnPoint;
    b.x = b.prevX = at.x;
    b.y = b.prevY = at.y;
    b.vx = b.vy = 0;
  }

  private fixedStep() {
    const hero = this.hero;
    hero.fixedUpdate();
    hero.spells?.fixedUpdate();
    hero.nailArts.fixedUpdate();
    hero.superDash?.fixedUpdate();
    for (const s of Object.values(hero.slashes)) s.fixedUpdate();
    for (const e of this.enemies) e.fixedUpdate?.();
    this.heroDeath?.fixedUpdate();
    hero.physicsStep();
    this.keepInRoom();
    if (hero.spells) {
      hero.spells.afterPhysics();
      hero.spells.stepProjectiles(FIXED_DT, (x, y, dx, reach) => {
        // the Terrain Checker trigger fires on its first overlap, including when the ball spawns inside a wall
        // (a raycast that starts inside a collider ignores it)
        const ahead = x + (Math.sign(dx) || 1) * reach;
        for (const c of this.world.colliders) {
          if (c.layer !== Layer.TERRAIN || c.enabled === false || c.isTrigger) continue;
          const b = c.box;
          if (ahead >= b.x0 && ahead <= b.x1 && y >= b.y0 && y <= b.y1) return true;
        }
        return !!this.world.raycast({ x, y }, { x: Math.sign(dx) || 1, y: 0 }, Math.abs(dx) + reach, 1 << Layer.TERRAIN);
      });
    }
    hero.charms?.fixedUpdate();
    hero.dreamNail?.afterPhysics();
    this.stepHits = [...(hero.spells?.hits() ?? []), ...hero.nailArts.hits(), ...(hero.superDash?.hits() ?? []), ...(hero.charms?.hits() ?? [])];
    // all bodies have moved: trigger callbacks (Unity runs them after the whole physics step)
    for (const e of this.enemies) e.afterPhysics?.();
    // spell, nail art and charm hit boxes ("damages_enemy"): TakeDamage every step while overlapping
    for (const h of this.stepHits) {
      const source = h.sendEvent ? { ...h.source, sendEvent: h.sendEvent } : h.source;
      for (const e of this.enemies) {
        for (const c of e.hurtColliders()) {
          if (h.damage <= 0 || c.enabled === false || !colliderOverlapsPoly(c, h.poly)) continue;
          const hit = {
            source, attackType: h.attackType, circleDirection: false, damageDealt: h.damage,
            direction: h.direction, ignoreInvulnerable: !!h.ignoreInvulnerable, magnitudeMultiplier: h.magnitude, multiplier: 1,
          };
          if (e.damageTarget) e.damageTarget(c, hit);
          else e.health?.Hit(hit);
        }
      }
    }

    // NailSlash + damages_enemy against enemies
    for (const s of Object.values(hero.slashes)) {
      if (!s.polyEnabled) continue;
      const poly = s.worldPoly();
      for (const e of this.enemies) {
        for (const c of e.hurtColliders()) {
          if (c.enabled === false || !colliderOverlapsPoly(c, poly)) continue;
          s.onTrigger(c);
          let set = this.slashHits.get(s);
          if (!set) this.slashHits.set(s, (set = new Set()));
          if (!set.has(c)) {
            set.add(c);
            this.nailHit(s, e, c);
          }
        }
      }
    }

    // the nail on spikes: a down slash bounces off them (layer Attack), and their TinkEffects answer each new contact
    const touching = new Set<string>();
    for (const c of this.arena.hazards ?? []) {
      const meet = (key: string, at: Vec2, direction: number) => {
        const k = `${key} ${c.name}`;
        touching.add(k);
        if (!this.hazardContacts.has(k)) this.arena.hazardTink?.(c, at, direction);
      };
      for (const s of Object.values(hero.slashes)) {
        if (!s.polyEnabled || !colliderOverlapsPoly(c, s.worldPoly())) continue;
        s.onTrigger(c);
        meet(s.def.name, s.worldPos(), s.slashAngle);
      }
      for (const h of this.stepHits) if (h.tag === "Nail Attack" && h.key && h.damage > 0 && colliderOverlapsPoly(c, h.poly)) meet(h.key, h.source, h.direction);
    }
    this.hazardContacts = touching;

    // Sharp Shadow: "Set Sharp Shadow Damage" = nailDamage (×1.5 rounded with Dashmaster), attackType SharpShadow
    if (hero.sharpShadowActive) {
      const pd = hero.playerData;
      const dmg = pd.equipped(31) ? roundToInt(pd.nailDamage * 1.5) : pd.nailDamage;
      const sb = hero.sharpShadowBox();
      for (const e of this.enemies) {
        for (const c of e.hurtColliders()) {
          if (c.enabled === false || !colliderOverlapsBox(c, sb)) continue;
          const hit = {
            source: { x: hero.body.x, y: hero.body.y }, attackType: AttackTypes.SharpShadow, circleDirection: false, damageDealt: dmg,
            direction: 0, ignoreInvulnerable: false, magnitudeMultiplier: 0, multiplier: 1,
          };
          if (e.damageTarget) e.damageTarget(c, hit);
          else e.health?.Hit(hit);
        }
      }
    }

    const body = hero.body.bounds;
    for (const t of this.arena.respawnTriggers ?? []) {
      const { x0, y0, x1, y1 } = t.box, inside = body.x0 < x1 && body.x1 > x0 && body.y0 < y1 && body.y1 > y0;
      if (inside && !this.inRespawn.has(t)) {
        this.arena.hazardRespawn = t.to;
        this.inRespawn.add(t);
      } else if (!inside && !t.once) this.inRespawn.delete(t);
    }

    // HeroBox vs damagers
    const hb = hero.heroBoxBounds();
    for (const c of this.arena.hazards ?? []) if (colliderOverlapsBox(c, hb)) hero.CheckForDamage(c, (c.box.x0 + c.box.x1) / 2);
    for (const e of this.enemies) {
      for (const c of e.damageColliders()) {
        if (c.enabled === false || !c.damage || c.damage.amount <= 0) continue;
        if (!colliderOverlapsBox(c, hb)) continue;
        // HeroBox compares against the damager's transform.position.x, not its collider centre
        const owner = c.owner as { x?: unknown } | undefined;
        hero.CheckForDamage(c, typeof owner?.x === "number" ? owner.x : (c.box.x0 + c.box.x1) / 2);
      }
    }

    if (this.debug.hitboxes) {
      const st = hero.cState;
      this.trace.push({
        x: hero.body.x,
        y: hero.body.y + KNIGHT_BODY.colliderOffset.y - KNIGHT_BODY.colliderSize.y / 2,
        kind: st.dashing ? "dash" : st.wallSliding ? "wall" : st.onGround ? "ground" : "air",
      });
      if (this.trace.length > 150) this.trace.shift();
    }
  }

  /** The slash's "damages_enemy" FSM → TakeDamage → HealthManager.Hit. */
  private nailHit(s: NailSlash, e: Enemy, c: Collider) {
    const pd = this.hero.playerData;
    // Attacks/"Set Slash Damage": nailDamage, ×1.5 rounded with Unbreakable Strength
    let damage = pd.nailDamage;
    if (pd.equipped(25)) damage = roundToInt(damage * 1.5);
    let mult = 1;
    if (this.hero.furyActive) mult = 1.75; // Fury of the Fallen: damages_enemy Multiplier
    const p = s.worldPos();
    const hit = {
      source: { x: p.x, y: p.y },
      attackType: AttackTypes.Nail,
      circleDirection: false,
      damageDealt: damage,
      direction: s.slashAngle,
      ignoreInvulnerable: false,
      // Heavy Blow ("Enemy Recoil Up" FSM) sets magnitudeMult on Slash, AltSlash, UpSlash and DownSlash, not WallSlash
      magnitudeMultiplier: pd.equipped(15) && s.def.name !== "WallSlash" ? 1.75 : 1,
      multiplier: mult,
    };
    if (e.nailHit) e.nailHit(s, c, hit);
    else e.health?.Hit(hit);
  }

  // ---- render

  /** What the camera reads from the Knight: interpolated transform (Rigidbody2D interpolation) + states. */
  private heroCam(): HeroCamState {
    const h = this.hero, b = h.body, cs = h.cState;
    const a = Math.min(1, this.acc / FIXED_DT);
    return {
      x: b.prevX + (b.x - b.prevX) * a, y: b.prevY + (b.y - b.prevY) * a, bounds: b.bounds,
      facingRight: cs.facingRight, dashing: cs.dashing, vx: b.vx, falling: cs.falling,
      lookingUp: cs.lookingUp, lookingDown: cs.lookingDown, dead: cs.dead,
    };
  }

  /** The Knight's transform as it is drawn: what his child effects follow. */
  private knightXf() {
    const b = this.hero.body, a = Math.min(1, this.acc / FIXED_DT);
    return { x: b.prevX + (b.x - b.prevX) * a, y: b.prevY + (b.y - b.prevY) * a, z: KNIGHT_Z, sx: b.scaleX, sy: 1 };
  }

  /** Update phase: lock-area triggers, CameraTarget.Update, Knight light/vignette tweens. */
  private cameraUpdate(dt: number) {
    this.camera.superDashing = !!this.hero.superDash?.cameraDash;
    this.camera.update(dt, this.heroCam());
    this.knightFx.update(dt);
  }

  /** LateUpdate phase: CameraController.LateUpdate. */
  private cameraLateUpdate(dt: number) {
    this.camera.lateUpdate(dt, this.heroCam());
    this.view.x = this.camera.x;
    this.view.y = this.camera.y;
    this.view.dist = CAM_DIST - (this.hero.spells?.zoom ?? 0) - this.cameraZoom;
  }

  private render() {
    const view = this.view;
    const out = this.outCtx;
    const hero = this.hero;
    const alpha = Math.min(1, this.acc / FIXED_DT);
    this.renderAlpha = alpha;
    const hx = hero.body.prevX + (hero.body.x - hero.body.prevX) * alpha;
    const hy = hero.body.prevY + (hero.body.y - hero.body.prevY) * alpha;

    if (!this.pipeline && !HEADLESS && typeof document !== "undefined") this.pipeline = new FramePipeline(this.look);
    const pipe = this.pipeline;
    let vp: Viewport;
    if (pipe) vp = pipe.begin(out, view);
    else {
      view.ctx = out;
      view.resize();
      vp = { x: 0, y: 0, w: view.width, h: view.height, heightMult: 1 };
    }
    this.viewport = vp;
    if (vp.w < 1 || vp.h < 1) return; // zero-size window (e.g. DevTools covering the page): nothing to draw
    const ctx = view.ctx;
    const clearColor = this.arena.backgroundColor ?? "#0d0f14";

    view.screen();
    ctx.fillStyle = clearColor;
    ctx.fillRect(0, 0, view.width, view.height);

    // the room's ~900 static sprites are sorted (and split at the BlurPlane) once; only the per-frame drawables
    // are sorted each frame. Splitting before merging gives the same order as merging then filtering (the merge
    // order of two drawables depends only on the pair).
    const plane = pipe ? this.look?.blurPlane : undefined;
    const splitZ = plane ? plane.z : NaN;
    // (without a BlurPlane everything is near; with one, like the filters this replaces, a NaN depth is neither)
    const isNear = (d: Drawable) => !plane || d.z <= splitZ, isFar = (d: Drawable) => !!plane && d.z > splitZ;
    const stat = this.arena.staticScenery?.() ?? [];
    if (stat !== this.staticSrc || !Object.is(splitZ, this.staticSplitZ)) {
      this.staticSrc = stat;
      this.staticSplitZ = splitZ;
      this.staticSorted = [...stat];
      sortDrawables(this.staticSorted);
      this.staticNear = this.staticSorted.filter(isNear);
      this.staticFar = this.staticSorted.filter(isFar);
      if (!this.staticLayers && stat.length > 50 && !HEADLESS && typeof document !== "undefined") this.staticLayers = new StaticLayers();
    }
    const list = this.frameDyn;
    list.length = 0;
    for (const d of this.arena.scenery(view)) list.push(d);
    for (const e of this.enemies) for (const d of e.drawables()) list.push(d);
    this.renderHx = hx;
    this.renderHy = hy;
    list.push(this.knightDrawable);
    for (const d of this.fx.drawables()) list.push(d);
    for (const d of this.prefabFx.drawables()) list.push(d);
    if (hero.spells) for (const d of hero.spells.drawables(hx - hero.body.x, hy - hero.body.y)) list.push(d);
    for (const d of this.knightFx.drawables(hx, hy, Math.sign(hero.body.scaleX) || 1)) list.push(d);
    for (const d of hero.nailArts.drawables(hx, hy, this.knightFx.overLayer)) list.push(d);
    if (hero.superDash) for (const d of hero.superDash.drawables(hx, hy, this.knightFx.overLayer)) list.push(d);
    if (hero.dreamNail) for (const d of hero.dreamNail.drawables()) list.push(d);
    if (hero.charms) for (const d of hero.charms.drawables(alpha)) list.push(d);
    if (this.heroDeath) for (const d of this.heroDeath.drawables(alpha)) list.push(d);
    sortDrawables(list);
    const dynNear = this.frameDynNear, dynFar = this.frameDynFar;
    dynNear.length = dynFar.length = 0;
    for (const d of list) {
      if (isNear(d)) dynNear.push(d);
      else if (isFar(d)) dynFar.push(d);
    }
    const near = this.frameNear;
    const nNear = this.staticNear.length + dynNear.length;
    if (this.frameNearStatic.length < nNear) this.frameNearStatic = new Uint8Array(nNear * 2);
    near.length = mergeDrawablesInto(near, this.frameNearStatic, this.staticNear, dynNear);
    if (pipe && plane) {
      // the scene camera's far clip ends at the BlurPlane; the background camera renders the rest
      const far = this.frameFar;
      const nFar = this.staticFar.length + dynFar.length;
      if (this.frameFarStatic.length < nFar) this.frameFarStatic = new Uint8Array(nFar * 2);
      far.length = mergeDrawablesInto(far, this.frameFarStatic, this.staticFar, dynFar);
      pipe.background(view, far, clearColor);
    }
    if (this.staticLayers && pipe) this.staticLayers.draw(view, near, this.frameNearStatic);
    else for (const d of near) d.draw(view);
    if (pipe) pipe.end(out, vp);

    if (this.debug.hitboxes) {
      view.ctx = out;
      view.ox = vp.x;
      view.oy = vp.y;
      out.save();
      out.setTransform(1, 0, 0, 1, 0, 0);
      out.beginPath();
      out.rect(vp.x, vp.y, vp.w, vp.h);
      out.clip();
      this.drawDebug(hx - hero.body.x, hy - hero.body.y);
      out.restore();
    }
    view.screen();
  }

  /** The Knight, his slashes, nail arts and charm sprites (sorting layer Default, order 0, z 0.004). */
  private drawKnight(v: View) {
    const hero = this.hero, hx = this.renderHx, hy = this.renderHy;
    v.setDepth(0.004);
    const flash = hero.flash.fx;
    // Die(): renderer.enabled = false (Hero Death draws the corpse instead)
    const sd = this.spikeDeath;
    if (sd && hero.hazardKind !== 5) this.lib.draw(v.ctx, sd.anim.spriteFrame, sd.x, sd.y, sd.sx * KNIGHT_BODY.spriteScaleX, 1, 1, {});
    if (!hero.cState.dead && !hero.cState.hazardDeath && !hero.hidden) {
      this.lib.draw(v.ctx, hero.animCtrl.animator.spriteFrame, hx, hy, hero.body.scaleX * KNIGHT_BODY.spriteScaleX, 1, 1, {
        color: hero.spriteColor,
        flash,
      });
    }
    for (const s of Object.values(hero.slashes)) {
      if (!s.meshEnabled) continue;
      const p = s.worldPos();
      this.lib.draw(v.ctx, s.anim.spriteFrame, p.x + (hx - hero.body.x), p.y + (hy - hero.body.y), s.worldScaleX(), s.scale.y);
    }
    hero.drawEffects(v, hx - hero.body.x, hy - hero.body.y);
    hero.nailArts.draw(v, hx, hy);
    hero.superDash?.draw(v, hx, hy);
    hero.dreamNail?.draw(v, hx, hy);
    hero.charms?.draw(v, hx, hy);
  }

  private drawDebug(ox: number, oy: number) {
    const view = this.view;
    const ctx = view.ctx;
    const hero = this.hero;
    view.setDepth(0);
    const lw = 1.5 / view.ppu;
    ctx.lineWidth = lw;
    // what the Knight bumps into
    ctx.strokeStyle = "rgba(80,200,255,0.6)";
    for (const c of this.world.colliders) {
      if (c.isTrigger || c.noContact || c.enabled === false || !(hero.body.collideMask & (1 << c.layer))) continue;
      ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
    }
    // trail
    const colors: Record<string, string> = { ground: "#5ad17a", air: "#6fa8ff", dash: "#ffd34d", wall: "#d78bff" };
    for (const s of this.trace) {
      ctx.fillStyle = colors[s.kind];
      ctx.fillRect(s.x - 1.5 / view.ppu, s.y - 1.5 / view.ppu, 3 / view.ppu, 3 / view.ppu);
    }
    // hero collider + hurtbox
    const cb = hero.body.bounds;
    ctx.strokeStyle = "#39ff88";
    ctx.strokeRect(cb.x0 + ox, cb.y0 + oy, cb.x1 - cb.x0, cb.y1 - cb.y0);
    const hb = hero.heroBoxBounds();
    ctx.strokeStyle = "#ffe14d";
    ctx.setLineDash([4 / view.ppu, 3 / view.ppu]);
    ctx.strokeRect(hb.x0 + ox, hb.y0 + oy, hb.x1 - hb.x0, hb.y1 - hb.y0);
    ctx.setLineDash([]);
    for (const s of Object.values(hero.slashes)) {
      if (!s.meshEnabled && !s.polyEnabled) continue;
      const poly = s.worldPoly();
      ctx.beginPath();
      poly.forEach((p, i) => (i ? ctx.lineTo(p.x + ox, p.y + oy) : ctx.moveTo(p.x + ox, p.y + oy)));
      ctx.closePath();
      ctx.strokeStyle = s.polyEnabled ? "#ff3c3c" : "rgba(255,60,60,0.35)";
      ctx.stroke();
    }
    hero.drawDebug(view, ox, oy);
    hero.spells?.drawDebug(view);
    hero.nailArts.drawDebug(ctx);
    // enemies
    for (const e of this.enemies) {
      ctx.strokeStyle = "#ff8a3c";
      for (const c of e.hurtColliders()) if (c.enabled !== false) ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
      ctx.strokeStyle = "#ff3cdc";
      ctx.setLineDash([3 / view.ppu, 3 / view.ppu]);
      for (const c of e.damageColliders()) if (c.enabled !== false && c.damage?.amount) ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
      ctx.setLineDash([]);
    }
  }

  stats() {
    return { fps: this.fps };
  }
}


