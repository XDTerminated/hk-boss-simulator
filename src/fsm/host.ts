// What FSM actions need from the running fight (audio, effects, camera, hero…).
import type { Vec2 } from "../engine/physics";
import type { GO } from "./gameObject";

export interface FsmHost {
  hero: GO;
  camera: GO;
  /** AudioPlayerOneShotSingle etc. */
  playClip(clip: string, volume: number, pitch: number, at?: Vec2): void;
  /** AudioSource on a GameObject (looping or not). */
  playSource(go: GO): void;
  stopSource(go: GO): void;
  applyMusicCue(cue: string): void;
  audioSnapshot(name: string, time: number): void;
  /** CreateObject / SpawnObjectFromGlobalPool: returns the spawned GameObject if it is simulated. */
  spawn(prefab: string, pos: Vec2, rotZ: number, z?: number): GO | null;
  /** Particle-ish spawners (rocks, blood, geo). */
  spawnParticles(kind: string, pos: Vec2, count: number, speedMin: number, speedMax: number, angleMin: number, angleMax: number, originVariation?: number): void;
  cameraEvent(name: string): void;
  cameraVar(name: string, value: unknown): void;
  areaTitle(event: string): void;
  isBossScene: boolean;
}
