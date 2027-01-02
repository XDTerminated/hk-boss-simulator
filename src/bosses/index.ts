// Registers every implemented boss with the boss-select screen.
import { falseKnightEntry } from "./falseKnight";
import { gruzMotherEntry } from "./gruzMother";
import { mantisLordsEntry } from "./mantisLords";
import { dungDefenderEntry } from "./dungDefender";
import { withGodhome } from "./godhome";
import { hornetEntry } from "./hornet";
import { mawlekEntry } from "./mawlek";
import { mossChargerEntry } from "./mossCharger";
import { registerBoss } from "./registry";
import { ROSTER } from "./roster";
import { soulMasterEntry } from "./soulMaster";

export function registerBosses() {
  for (const b of [gruzMotherEntry, falseKnightEntry, mawlekEntry, hornetEntry, mossChargerEntry, mantisLordsEntry, soulMasterEntry, dungDefenderEntry, ...ROSTER]) registerBoss(withGodhome(b));
}
