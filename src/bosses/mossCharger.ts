// Massive Moss Charger — Greenpath (Fungus1_29).
import { buildBoss } from "./kit";
import type { BossEntry } from "./registry";

export const mossChargerEntry: BossEntry = {
  id: "moss_charger",
  name: "Massive Moss Charger",
  area: "Greenpath",
  description: "A heap of moss asleep in the grass. It burrows, then charges or leaps out from either side.",
  portrait: "/extracted/ui/icons/journal/moss_charger_portrait.png",
  build: (ctx) => buildBoss({
    id: "moss_charger",
    name: "Massive Moss Charger",
    scenes: ["Fungus1_29"],
    spawn: { x: 34, groundY: 6, faceRight: true },
    remember: ["megaMossChargerEncountered"],
    // Corpse: it has burst and the little ones inside run for it
    won: (w) => w.graph.findByName("Corpse Mega Moss Charger")?.fsm("Corpse")?.stateName === "Blow" && !w.graph.objects.some((o) => o.name.startsWith("Moss Charger Nibbler")),
  }, ctx),
};
