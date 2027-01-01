// Hornet Protector — Greenpath (Fungus1_04 with the additive Fungus1_04_boss).
import { buildBoss } from "./kit";
import type { BossEntry } from "./registry";

export const hornetEntry: BossEntry = {
  id: "hornet_protector",
  name: "Hornet Protector",
  area: "Greenpath",
  description: "Needle and thread. Watch for the throw, jump the lunge, and keep clear when she calls the silk.",
  portrait: "/extracted/ui/icons/journal/hornet_portrait.png",
  build: (ctx) => buildBoss({
    id: "hornet",
    name: "Hornet Protector",
    scenes: ["Fungus1_04", "Fungus1_04_boss"],
    spawn: { x: 36, groundY: 28, faceRight: false },
    // the silent first meeting (it removes itself once she has been met)
    skip: /^Hornet Infected Knight Encounter/,
    // a return visit: she has already said her piece, and waits for the Knight to come close
    playerData: [["hornetGreenpath", 4]],
    // her corpse's Control FSM: she leaps away on her thread and broadcasts HORNET LEAVE
    won: (w) => w.graph.findByName("Corpse Hornet 1")?.fsm("Control")?.stateName === "End",
  }, ctx),
};
