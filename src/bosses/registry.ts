// Boss list shown on the boss-select screen.
import type { SpriteLibrary } from "../engine/tk2d";
import type { AudioSystem } from "../engine/audio";
import type { Arena } from "../game/fight";
import { buildTrainingRoom } from "../game/room";

/** BossSceneController.BossLevel, the difficulties of a Hall of Gods statue. */
export type BossLevel = 0 | 1 | 2;
export const LEVELS = ["Attuned", "Ascended", "Radiant"] as const;

export interface BossEntry {
  id: string;
  name: string;
  area: string;
  description: string;
  portrait?: string;
  /** Whether the boss has a fight in Godhome beside its own room, or only there. */
  godhome?: "too" | "only";
  /** Build a fresh arena for one attempt. */
  build(ctx: BossBuildContext): Promise<Arena>;
}

export interface BossBuildContext {
  audio: AudioSystem | null;
  knight: SpriteLibrary;
  /** Godhome's fight at this level; without it the boss's own room (or Attuned, for those who have none). */
  level?: BossLevel;
}

export const BOSSES: BossEntry[] = [
  {
    id: "training",
    name: "Training Room",
    area: "Sandbox",
    description: "Practice dummies, platforms, a wall-jump shaft and a spiky dummy to take hits from.",
    build: async () => buildTrainingRoom(),
  },
];

export function registerBoss(b: BossEntry) {
  const i = BOSSES.findIndex((x) => x.id === b.id);
  if (i >= 0) BOSSES[i] = b;
  else BOSSES.splice(BOSSES.length - 1, 0, b);
}
