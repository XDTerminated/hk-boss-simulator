// Soul Master — Soul Sanctum (Ruins1_24 with the additive Ruins1_24_boss). Both fights and the fall between them.
import { buildBoss } from "./kit";
import type { BossEntry } from "./registry";

export const soulMasterEntry: BossEntry = {
  id: "soul_master",
  name: "Soul Master",
  area: "City of Tears",
  description: "He teleports around his sanctum with soul orbs, charges and dives. The spell he leaves behind is not the end.",
  portrait: "/extracted/ui/icons/journal/soul_master_portrait.png",
  build: (ctx) => buildBoss({
    id: "soul_master",
    name: "Soul Master",
    scenes: ["Ruins1_24", "Ruins1_24_boss"],
    spawn: { x: 34, groundY: 28, faceRight: false },
    remember: ["mageLordEncountered", "mageLordEncountered_2"],
    // corpse: he has landed and the soul leaves him
    won: (w) => w.graph.findByName("Corpse Mage Lord 2")?.fsm("corpse")?.stateName === "Quake Pickup",
  }, ctx),
};
