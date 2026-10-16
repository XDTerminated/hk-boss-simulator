// Registers every implemented boss with the boss-select screen.
import { gruzMotherEntry } from "./gruzMother";
import { registerBoss } from "./registry";

export function registerBosses() {
  registerBoss(gruzMotherEntry);
}
