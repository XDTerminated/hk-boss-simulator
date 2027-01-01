// Brooding Mawlek — Forgotten Crossroads (Crossroads_09).
import { buildBoss } from "./kit";
import type { BossEntry } from "./registry";

export const mawlekEntry: BossEntry = {
  id: "brooding_mawlek",
  name: "Brooding Mawlek",
  area: "Forgotten Crossroads",
  description: "A lonely mass of limbs. Slip under its leaps and out of the rain of acid.",
  portrait: "/extracted/ui/icons/journal/brooding_mawlek_portrait.png",
  build: (ctx) => buildBoss({
    id: "mawlek",
    name: "Brooding Mawlek",
    scenes: ["Crossroads_09"],
    spawn: { x: 80, groundY: 4, faceRight: false },
    // Battle Scene: the gates open once the corpse has blown up
    won: (w) => w.graph.findByName("Battle Scene")?.fsm("Battle Control")?.stateName === "End",
  }, ctx),
};
