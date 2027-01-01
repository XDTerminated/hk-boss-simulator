// AudioSource settings of the objects that make sound in the fights, exported from the game's assets
// (resources.assets prefabs, level40 Crossroads_04, level46/48 Crossroads_10).
import { type AudioSourceSpec, type Curve, Rolloff } from "./spatial";

const ONE: Curve = [[0, 1, 0, 0]];
const ZERO: Curve = [[0, 0, 0, 0]];
/** Unity's default rolloffCustomCurve (unused unless rolloffMode is Custom). */
const DEFAULT_ROLLOFF: Curve = [[0, 1, 0, 0], [1, 0, 0, 0]];
/** The standard HK custom rolloff: full volume to 0.78 × 50 = 39 units, silent from 0.941 × 50 = 47.06 units. */
const HK_ROLLOFF: Curve = [
  [0.7799999713897705, 1, 0, -4.545454025268555],
  [0.9411764740943909, 0, -9.596051216125488, -9.596051216125488],
];

function spec(name: string, o: Partial<AudioSourceSpec>): AudioSourceSpec {
  return {
    name, volume: 1, pitch: 1, spatialBlend: ONE, rolloffMode: Rolloff.Custom, minDistance: 39, maxDistance: 50,
    rolloff: HK_ROLLOFF, spread: ZERO, dopplerLevel: 0, panStereo: 0, group: "Actors", ...o,
  };
}

/** "Audio Player Actor" (resources.assets AudioSource 13920): what most one-shots spawn. 3D. */
export const AUDIO_PLAYER_ACTOR = spec("Audio Player Actor", {});
/** "Audio Player Actor 2D" (13919). */
export const AUDIO_PLAYER_ACTOR_2D = spec("Audio Player Actor 2D", { spatialBlend: ZERO });
/** "Audio Player NoDestroy" (13925): 2D, routed to the Music mixer's Master group. */
export const AUDIO_PLAYER_NODESTROY = spec("Audio Player NoDestroy", { spatialBlend: ZERO, group: "Music/Master" });
/** "Audio Player UI" (13924): 2D, UI mixer. */
export const AUDIO_PLAYER_UI = spec("Audio Player UI", { spatialBlend: ZERO, group: "UI/Master" });

/** Audio player prefabs by name, as referenced by AudioPlayerOneShot(Single).audioPlayer. */
export const AUDIO_PLAYERS: Record<string, AudioSourceSpec> = {
  "Audio Player Actor": AUDIO_PLAYER_ACTOR,
  "Audio Player Actor 2D": AUDIO_PLAYER_ACTOR_2D,
  "Audio Player NoDestroy": AUDIO_PLAYER_NODESTROY,
  "Audio Player UI": AUDIO_PLAYER_UI,
};

/** Knight's own AudioSource (13908, HeroController.audioSource): 3D, linear 39 → 50. */
export const KNIGHT = spec("Knight", { rolloffMode: Rolloff.Linear, rolloff: DEFAULT_ROLLOFF });
/** Knight/Sounds/* and Knight/Attacks/* (HeroAudioController, NailSlash): 2D, logarithmic 1 → 500. */
export const KNIGHT_SOUNDS_2D = spec("Knight/Sounds", {
  spatialBlend: ZERO, rolloffMode: Rolloff.Logarithmic, minDistance: 1, maxDistance: 500, rolloff: DEFAULT_ROLLOFF,
});
/** Knight/Sounds/Falling (13885): 3D, linear 39 → 50 (volume 0, faded in by HeroAudioController). */
export const KNIGHT_FALLING = spec("Knight/Sounds/Falling", { rolloffMode: Rolloff.Linear, rolloff: DEFAULT_ROLLOFF });
/** Knight/Charm Effects/Fury (13905) and Knight/Focus Effects/Charge Audio (13927): 3D, linear, doppler 1. */
export const KNIGHT_FURY = spec("Knight/Charm Effects/Fury", { rolloffMode: Rolloff.Linear, rolloff: DEFAULT_ROLLOFF, dopplerLevel: 1 });
export const KNIGHT_FOCUS_CHARGE = spec("Knight/Focus Effects/Charge Audio", { rolloffMode: Rolloff.Linear, rolloff: DEFAULT_ROLLOFF, dopplerLevel: 1 });

/** "Block Hit v2" (13938) and "Stun Effect" (13943, doppler 1): prefabs with their own one-shot source. */
export const BLOCK_HIT = spec("Block Hit v2", {});
export const STUN_EFFECT = spec("Stun Effect", { dopplerLevel: 1 });

/** Crossroads_04 _Enemies/Giant Fly (level40 3443): quiet custom curve (0.23 up to 40.2 units, 0 at 50). */
export const GIANT_FLY = spec("Giant Fly", {
  rolloff: [[0.8035293817520142, 0.22999991476535797, -0.04894421249628067, -0.04894421249628067], [1, 0, -3.0932326316833496, -3.0932326316833496]],
});
/** _Enemies/Giant Fly/Snore (3442): big_fly_snore_loop, play on awake, doppler 1. */
export const GIANT_FLY_SNORE = spec("Giant Fly/Snore", {
  dopplerLevel: 1,
  rolloff: [[0.806819498538971, 0.29875001311302185, -0.4796079397201538, -0.4796079397201538], [1, 0, -0.4697364270687103, -0.4697364270687103]],
});
/** _Enemies/Fly Spawn/Fly* (3453…): fly_flying, volume 0.8. */
export const FLY = spec("Fly Spawn/Fly", {
  volume: 0.800000011920929,
  rolloff: [[0.7799999713897705, 1, -3.8928449153900146, -3.8928449153900146], [0.9450980424880981, 0, -13.040788650512695, -13.040788650512695]],
});
/** Battle Scene/False Knight New (level48 170). */
export const FALSE_KNIGHT = spec("False Knight New", {});
/** Husks (Zombie Runner/Hornhead/Barger, level40/48): zombie_five_footstep, custom curve over 1 → 500. */
export const ZOMBIE = spec("Zombie", {
  pitch: 0.9973541498184204, minDistance: 1, maxDistance: 500,
  rolloff: [[0.0020000000949949026, 1, 0, -1.0020040273666382], [0.1032201424241066, 0, -21.77566146850586, -21.77566146850586]],
});
/** Mace Head Bug (sharedassets48 prefab): crawler loop, pitch 1.15, standard curve. */
export const MACE_HEAD_BUG = spec("Mace Head Bug", { pitch: 1.15 });
/** Battle Gate* (level40 3472, level46 5549…): linear 39 → 50, no mixer group. */
export const BATTLE_GATE = spec("Battle Gate", { rolloffMode: Rolloff.Linear, rolloff: DEFAULT_ROLLOFF, group: null });
/** Fk Break Wall/Breakable (level46 5545): linear 39 → 50, doppler 1. */
export const BREAKABLE_WALL = spec("Fk Break Wall/Breakable", { rolloffMode: Rolloff.Linear, rolloff: DEFAULT_ROLLOFF, dopplerLevel: 1 });

/** Which AudioSource a Knight sound plays on: its own (follows him) or a spawned player (stays where spawned). */
export interface HeroSoundSource {
  spec: AudioSourceSpec;
  follow: boolean;
}
const ON_KNIGHT: HeroSoundSource = { spec: KNIGHT, follow: true };
const AT_KNIGHT: HeroSoundSource = { spec: AUDIO_PLAYER_ACTOR, follow: false };
const HERO_2D: HeroSoundSource = { spec: KNIGHT_SOUNDS_2D, follow: true };
const HERO_SOUNDS_BY_CLIP: Record<string, HeroSoundSource> = {
  // HeroController.audioSource.PlayOneShot (mantis claw, double jump, shadow dash, blocker, nail art complete)
  hero_mantis_claw: ON_KNIGHT, hero_blocker_charm_block: ON_KNIGHT, hero_wings: ON_KNIGHT, hero_shade_dash_1: ON_KNIGHT,
  hero_shade_dash_2: ON_KNIGHT, hero_shade_dash_charge_pt_1: ON_KNIGHT, hero_shade_dash_charge_pt_2: ON_KNIGHT, hero_nail_art_charge_complete: ON_KNIGHT,
  // Spell Control / Nail Arts / Superdash AudioPlay(Simple) on the owner (the Knight)
  hero_quake_spell_prepare: ON_KNIGHT, hero_quake_spell_impact: ON_KNIGHT, hero_void_quake_impact: ON_KNIGHT,
  hero_scream_spell: ON_KNIGHT, hero_void_scream_spell: ON_KNIGHT, hero_quake_spell_dash: ON_KNIGHT,
  hero_nail_art_great_slash: ON_KNIGHT, hero_super_dash_ready: ON_KNIGHT, hero_super_dash_burst: ON_KNIGHT,
  hero_super_dash_air_brake: ON_KNIGHT, hero_super_dash_impact_wall: ON_KNIGHT,
  // AudioPlayerOneShotSingle(Audio Player Actor) at the Knight / Fireball Top
  focus_health_heal: AT_KNIGHT, focus_ready: AT_KNIGHT, hero_fireball: AT_KNIGHT, hero_fluke_cast: AT_KNIGHT, hero_nail_art_cyclone_slash_long: AT_KNIGHT,
  // Charm Effects/Fury "Activate": Audio Player UI
  hero_fury_charm_burst: { spec: AUDIO_PLAYER_UI, follow: false },
  // looping sources on Knight children
  hero_falling: { spec: KNIGHT_FALLING, follow: true },
  hero_fury_charm_loop: { spec: KNIGHT_FURY, follow: true },
  focus_health_charging: { spec: KNIGHT_FOCUS_CHARGE, follow: true },
};

/** The source of a Knight sound; anything not listed is on a 2D Knight/Sounds or Knight/Attacks child. */
export function heroSoundSource(clip: string): HeroSoundSource {
  return HERO_SOUNDS_BY_CLIP[clip] ?? HERO_2D;
}

/** Hero Death Anim: hero_death_extra_details on Audio Player NoDestroy (2D), the rest on Audio Player Actor. */
export function heroDeathSoundSource(clip: string): AudioSourceSpec {
  return clip === "hero_death_extra_details" ? AUDIO_PLAYER_NODESTROY : AUDIO_PLAYER_ACTOR;
}

/** The listener: AudioListener on _GameCameras/CameraParent/tk2dCamera, which sits at z -38.1. */
export const LISTENER_Z = -38.1;
/** The Knight's transform z. */
export const KNIGHT_Z = 0.004;
