// What FSM actions need from the running fight (audio, effects, camera, hero…).
import type { AudioPos, AudioSystem } from "../engine/audio";
import { AUDIO_PLAYER_ACTOR, AUDIO_PLAYERS } from "../engine/audioSources";
import type { Vec2 } from "../engine/physics";
import type { GO } from "./gameObject";

const warned = new Set<string>();

/** The audio half of an FsmHost, shared by the bosses: every sound is placed where its AudioSource is. */
export function audioHost(audio: AudioSystem | null): Pick<FsmHost, "playClip" | "playOneShot" | "playSource" | "stopSource"> {
  const sourceOf = (go: GO) => {
    if (!go.audioSpec && !warned.has(go.name)) {
      warned.add(go.name);
      console.warn(`audio: ${go.name} has no AudioSource settings; playing it 2D`);
    }
    return go.audioSpec ?? undefined;
  };
  return {
    playClip: (clip, volume, pitch, at, player) => {
      const source = (player && AUDIO_PLAYERS[player]) || AUDIO_PLAYER_ACTOR;
      audio?.play(clip, { volume, pitch, source, at: at && { x: at.x, y: at.y, z: at.z ?? 0 } });
    },
    playOneShot: (go, clip, volume, pitch) => {
      audio?.play(clip, { volume, pitch: pitch ?? go.audioPitch, source: sourceOf(go), at: go });
    },
    playSource: (go) => {
      go.audioHandle?.stop();
      go.audioHandle = go.audioClip
        ? audio?.play(go.audioClip, { volume: go.audioVolume, pitch: go.audioPitch, loop: go.audioLoop, source: sourceOf(go), at: go }) ?? null
        : null;
    },
    stopSource: (go) => {
      go.audioHandle?.stop();
      go.audioHandle = null;
    },
  };
}

export interface FsmHost {
  hero: GO;
  camera: GO;
  /**
   * AudioPlayerOneShot(Single): spawn the `player` prefab ("Audio Player Actor" if unnamed) at `at` (world position,
   * the spawned player stays there) and PlayOneShot the clip on it.
   */
  playClip(clip: string, volume: number, pitch: number, at?: AudioPos, player?: string): void;
  /** AudioSource.PlayOneShot on `go`'s own AudioSource (follows the object, uses go.audioSpec). */
  playOneShot(go: GO, clip: string, volume: number, pitch?: number): void;
  /** AudioSource on a GameObject (looping or not). */
  playSource(go: GO): void;
  stopSource(go: GO): void;
  applyMusicCue(cue: string): void;
  audioSnapshot(name: string, time: number): void;
  /** CreateObject / SpawnObjectFromGlobalPool: returns the spawned GameObject if it is simulated. */
  spawn(prefab: string, pos: Vec2, rotZ: number, z?: number, euler?: number[]): GO | null;
  /**
   * SpawnRandomObjects / FlingObjects* (one object per call: debris rocks, spatter, geo) and SpawnBlood (kind
   * "Blood:min:max", GlobalPrefabDefaults.SpawnBlood).
   */
  spawnParticles(kind: string, pos: Vec2, count: number, speedMin: number, speedMax: number, angleMin: number, angleMax: number, originVariation?: number, event?: string): void;
  cameraEvent(name: string): void;
  cameraVar(name: string, value: unknown): void;
  areaTitle(event: string): void;
  /** BossSceneController.BossLevel (0 Attuned, 1 Ascended, 2 Radiant), null outside Godhome (IsBossScene). */
  bossLevel: number | null;
  /** GameManager.GetCurrentMapZone */
  mapZone?: string;
  /** InputHandler.inputActions (ListenForUp / ListenForDown…). */
  input?(name: "up" | "down" | "left" | "right" | "attack" | "jump" | "cast"): { wasPressed: boolean; wasReleased: boolean; isPressed: boolean };
  /** GameManager PlayerData access (PlayerDataBoolTest, SetPlayerDataBool/Int); absent = nothing stored. */
  playerData?: { getBool(name: string): boolean; getInt?(name: string): number; setBool(name: string, v: boolean): void; setInt(name: string, v: number): void };
}
