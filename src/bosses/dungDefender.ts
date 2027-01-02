// Dung Defender — Royal Waterways (Waterways_05 with the additive Waterways_05_boss).
import { buildBoss } from "./kit";
import type { BossEntry } from "./registry";

export const dungDefenderEntry: BossEntry = {
  id: "dung_defender",
  name: "Dung Defender",
  area: "Royal Waterways",
  description: "A knight of Hallownest and his dung. He throws it, bounces it, dives through the floor and bursts out again.",
  portrait: "/extracted/ui/icons/journal/dung_defender_portrait.png",
  build: (ctx) => buildBoss({
    id: "dung_defender",
    name: "Dung Defender",
    scenes: ["Waterways_05", "Waterways_05_boss"],
    spawn: { x: 89, groundY: 6, faceRight: false },
    won: (w) => w.graph.findByName("Battle Scene")?.fsm("Battle Scene")?.stateName === "End",
  }, ctx),
};
