// Mantis Lords — Mantis Village (Fungus2_15 with the additive Fungus2_15_boss).
import { buildBoss } from "./kit";
import type { BossEntry } from "./registry";

export const mantisLordsEntry: BossEntry = {
  id: "mantis_lords",
  name: "Mantis Lords",
  area: "Fungal Wastes",
  description: "Three sisters on three thrones. Press Up to challenge them: one comes first, then two at once.",
  portrait: "/extracted/ui/icons/journal/mantis_lords_portrait.png",
  build: (ctx) => buildBoss({
    id: "mantis_lords",
    name: "Mantis Lords",
    scenes: ["Fungus2_15", "Fungus2_15_boss"],
    spawn: { x: 24, groundY: 7, faceRight: true },
    // both Deep Spikes sit under the floors that open; Hazard Respawn Trigger (5) → Marker (5)
    hazards: { names: /^Deep Spikes( \(2\))?$/, respawn: { x: 30.10263, y: 7.18272, faceRight: false } },
    // Battle Control: the Lords have bowed, the floors and the cage are opening
    won: (w) => w.graph.findByName("Mantis Battle")?.fsm("Battle Control")?.stateName === "Floor + Cage",
  }, ctx),
};
