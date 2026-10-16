// Boss list shown on the boss-select screen.
import type { SpriteLibrary } from "../engine/tk2d";
import type { AudioSystem } from "../engine/audio";
import type { Arena } from "../game/fight";
import { buildTrainingRoom } from "../game/room";

export interface BossEntry {
  id: string;
  name: string;
  area: string;
  description: string;
  portrait?: string;
  /** Build a fresh arena for one attempt. */
  build(ctx: BossBuildContext): Promise<Arena>;
}

export interface BossBuildContext {
  audio: AudioSystem | null;
  knight: SpriteLibrary;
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
