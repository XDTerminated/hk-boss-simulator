// Registers every implemented boss with the boss-select screen.
import { falseKnightEntry } from "./falseKnight";
import { gruzMotherEntry } from "./gruzMother";
import { mantisLordsEntry } from "./mantisLords";
import { hornetEntry } from "./hornet";
import { mawlekEntry } from "./mawlek";
import { registerBoss } from "./registry";

export function registerBosses() {
  registerBoss(gruzMotherEntry);
  registerBoss(falseKnightEntry);
  registerBoss(mawlekEntry);
  registerBoss(hornetEntry);
  registerBoss(mantisLordsEntry);
}
