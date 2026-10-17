// Registers every implemented boss with the boss-select screen.
import { falseKnightEntry } from "./falseKnight";
import { gruzMotherEntry } from "./gruzMother";
import { registerBoss } from "./registry";

export function registerBosses() {
  registerBoss(gruzMotherEntry);
  registerBoss(falseKnightEntry);
}
