// The bosses whose fights are wholly in their exported objects and FSMs (kit.ts): where each one starts, what it expects
// of the save file, and which state says it is over.
import { Time } from "../engine/time";
import type { FsmWorld } from "../fsm/fsmWorld";
import { type BossConfig, buildBoss } from "./kit";
import type { BossEntry } from "./registry";
import { freeSoulWarrior } from "./soulWarrior";

type Won = NonNullable<BossConfig["won"]>;
type Spec = Omit<BossConfig, "id" | "name" | "scenes" | "spawn">;

/** An object's FSM has reached one of these states. */
const in_ = (object: string, fsm: string, ...states: string[]): Won => (w: FsmWorld) =>
  w.graph.objects.some((o) => o.name === object && !o.destroyed && states.includes(o.fsm(fsm)?.stateName ?? ""));

/** Killed on his way through the floor: the body falls forever and its FSM waits for a landing (in the game's files too). */
const fellOut = (w: FsmWorld, object: string) => w.graph.objects.some((o) => o.name === object && !o.destroyed && o.activeInHierarchy && o.y < -40);

/** Its death sequence, which no FSM follows, is over. */
const deadFor = (seconds: number, name: string): Won => {
  const at = new WeakMap<FsmWorld, number>();
  return (w) => {
    if (!at.has(w) && !w.graph.objects.some((o) => o.name === name && o.health && !o.health.isDead)) at.set(w, Time.time);
    return Time.time - (at.get(w) ?? Infinity) >= seconds;
  };
};

/**
 * A warrior's dream: the ghost talks, asks and is challenged; the fight starts where that conversation ends.
 * He is beaten when the ghost is back in his place.
 */
const ghost = {
  playerData: [["hasDreamNail", true]],
  start: [["Ghost Warrior NPC", "Conversation Control", ["Idle"], "Box Down Yes"]],
  won: in_("Ghost Warrior NPC", "Appear", "Reappear"),
} satisfies Spec;

function boss(id: string, name: string, area: string, description: string, scenes: string[], at: [x: number, groundY: number, faceRight: boolean] | undefined, spec: Spec): BossEntry {
  const spawn = at && { x: at[0], groundY: at[1], faceRight: at[2] };
  return {
    id, name, area, description,
    portrait: `/extracted/ui/icons/journal/${id}_portrait.png`,
    build: (ctx) => buildBoss({ id, name, scenes, spawn, ...spec }, ctx),
  };
}

/** A fight that only Godhome has: where he starts and when it is over come with the scene. */
function only(id: string, name: string, area: string, description: string, scene: string, spec: Spec = {}): BossEntry {
  return { ...boss(id, name, area, description, [scene], undefined, spec), godhome: "only" };
}

export const ROSTER: BossEntry[] = [
  boss("vengefly_king", "Vengefly King", "Greenpath",
    "A bloated vengefly that swoops low and calls smaller ones to its side.",
    ["Fungus1_20_v02"], [42.5, 12, true], { won: deadFor(5.5, "Giant Buzzer") }),
  boss("soul_warrior", "Soul Warrior", "Soul Sanctum",
    "A lunging, teleporting knight of the Sanctum with homing soul and a follower or two.",
    ["Ruins1_31b"], [20, 38, true], { setup: freeSoulWarrior, won: in_("Battle Scene v2", "Battle Control", "End") }),
  boss("crystal_guardian", "Crystal Guardian", "Crystal Peak",
    "A husk fused with crystal. Sleeps on the bench until it is struck, then fires lasers and leaps.",
    ["Mines_18", "Mines_18_boss"], [21, 10, true], { won: in_("Battle Scene", "Battle Scene", "Open") }),
  boss("enraged_guardian", "Enraged Guardian", "Crystal Peak",
    "The Crystal Guardian again, faster, with beams from the ceiling and double the damage.",
    ["Mines_32"], [37, 10, false], { playerData: [["killsMegaBeamMiner", 1], ["defeatedMegaBeamMiner", true]], won: in_("Battle Scene", "Battle Scene", "Open") }),
  boss("broken_vessel", "Broken Vessel", "Ancient Basin",
    "A dead Vessel moved by the infection: leaps, dashes, slashes and a rain of blobs.",
    ["Abyss_19"], [12, 27, true], { remember: ["infectedKnightEncountered"], won: in_("Corpse Infected Knight", "corpse", "BG Open") }),
  boss("lost_kin", "Lost Kin", "Ancient Basin (dream)",
    "The dream of the Broken Vessel. Faster, tougher, and its balloons never stop.",
    ["Dream_03_Infected_Knight"], [28, 27, false], { mapZone: "DREAM_WORLD", won: in_("Corpse Infected Knight Dream", "corpse", "State 1", "Set Defeated") }),
  boss("collector", "The Collector", "Tower of Love",
    "Leaps about the tower, grabs, and drops jars full of living things.",
    ["Ruins2_11", "Ruins2_11_boss"], [46, 94, true], { skip: /Inverse Remasker|Secret Mask/, won: in_("Battle Scene", "Control", "End") }),
  boss("watcher_knights", "Watcher Knights", "Watcher's Spire",
    "Six armoured husks, two at a time: slashes, leaps and rolls that bounce.",
    ["Ruins2_03", "Ruins2_03_boss"], [66, 69, false], { won: in_("Battle Control", "Battle Control", "End") }),
  boss("uumuu", "Uumuu", "Teacher's Archives",
    "A giant jellyfish no nail can hurt until Quirrel opens its shell.",
    ["Fungus3_archive_02", "Fungus3_archive_02_boss"], [53, 109, true], { respawn: { x: 53.01, y: 110.28, faceRight: false }, won: in_("Battle Scene", "Control", "End") }),
  boss("nosk", "Nosk", "Deepnest",
    "It wears the Knight's own shape until it is close. Charges, leaps and rains infection from the roof.",
    ["Deepnest_32"], [75, 3, true], { remember: ["encounteredMimicSpider"], won: in_("Battle Scene", "Battle Scene", "Open") }),
  only("winged_nosk", "Winged Nosk", "Godhome",
    "Nosk in Hornet's shape, with wings: swoops, spits and calls its young.",
    "GG_Nosk_Hornet", { respawn: { x: 41.3, y: 13.65, faceRight: false } }),
  boss("traitor_lord", "Traitor Lord", "Queen's Gardens",
    "First two of its mantis followers, then the lord himself: dives, waves and slashes for two masks.",
    ["Fungus3_23", "Fungus3_23_boss"], [33, 28.4, false], { won: in_("Battle Scene", "Battle Control", "End") }),
  boss("hornet_sentinel", "Hornet Sentinel", "Kingdom's Edge",
    "The second meeting: everything from Greenpath, faster, with a counter and barbs in the air.",
    ["Deepnest_East_Hornet", "Deepnest_East_Hornet_boss"], [20, 27, true], { remember: ["encounteredHornet"], won: in_("Corpse Hornet Outskirts", "Control", "Can Talk", "Don't Talk") }),
  boss("flukemarm", "Flukemarm", "Royal Waterways",
    "She never moves. Her young do, and there is no end to them.",
    ["Waterways_12", "Waterways_12_boss"], [15, 4, true], { remember: ["flukeMotherEncountered"], won: in_("Corpse Fluke Mother", "Corpse Control", "After", "Dribbler On", "Dribbler Low", "Dribbler Low 2", "Dribbler Off") }),
  only("god_tamer", "God Tamer", "Colosseum of Fools",
    "A lancer and her beast. Only the beast's death ends it.",
    "GG_God_Tamer"),
  only("oblobbles", "Oblobbles", "Colosseum of Fools",
    "Two fat flies that fill the air with infection. Kill one and the other rages.",
    "GG_Oblobbles"),
  boss("hive_knight", "Hive Knight", "The Hive",
    "The Hive Queen's guard: dashes, leaps and teleports with bee swarms and stingers.",
    ["Hive_05"], [70, 26, true], { won: in_("Battle Scene", "Control", "End") }),
  boss("hollow_knight", "The Hollow Knight", "Temple of the Black Egg",
    "Cut the four chains and fight the sealed Vessel, until it turns its nail on itself.",
    ["Room_Final_Boss_Core"], [36, 5, true], { remember: ["unchainedHollowKnight"], won: in_("Boss Corpse", "Corpse", "Idle", "Set Knight Focus") }),
  boss("radiance", "The Radiance", "Dream of the Hollow Knight",
    "Climb to the top platform and press Up to challenge the light itself: orbs, beams, walls of nails and spikes, then a climb to finish it.",
    ["Dream_Final_Boss"], [60.47, 20, true], { mapZone: "DREAM_WORLD", won: in_("Radiance", "Control", "Final Black", "Ending Scene") }),
  boss("failed_champion", "Failed Champion", "Forgotten Crossroads (dream)",
    "The False Knight as it dreams itself: quicker, and the whole ceiling comes down.",
    ["Dream_01_False_Knight"], [43.5, 26.01, true], { mapZone: "DREAM_WORLD", won: in_("False Knight Dream", "FalseyControl", "Cough", "Decrement Battle Enemies") }),
  boss("soul_tyrant", "Soul Tyrant", "Soul Sanctum (dream)",
    "Soul Master's dream. The dives come in pairs and the second phase hides in orbs.",
    ["Dream_02_Mage_Lord"], [12, 28.01, true], { mapZone: "DREAM_WORLD", won: in_("Corpse Dream Mage Lord 2", "corpse", "Soul Breath") }),
  boss("white_defender", "White Defender", "Royal Waterways (dream)",
    "The Dung Defender in his prime: dung walls, rolling charges and bursts from the ground.",
    ["Dream_04_White_Defender"], [66, 6, true], { mapZone: "DREAM_WORLD", won: in_("Corpse White Defender", "Control", "Slump", "Fade Out", "New Scene") }),
  boss("grey_prince", "Grey Prince Zote", "Dirtmouth (dream)",
    "Bretta's hero. Great leaps, falls, charges and his own zotelings.",
    ["Dream_Mighty_Zote"], [12, 5, true], { mapZone: "DREAM_WORLD", faced: ["Faced Zote"], won: (w) => in_("Corpse Grey Prince", "Control", "Blow")(w) || fellOut(w, "Corpse Grey Prince") }),
  boss("grimm", "Grimm", "The Grimm Troupe",
    "Master of the troupe: bats, dives, slashes, uppercuts, spikes and the great pufferfish.",
    ["Grimm_Main_Tent", "Grimm_Main_Tent_boss"], [80, 5, true], { remember: ["foughtGrimm"], playerData: [["metGrimm", true]], start: [["Grimm Scene", "Initial Scene", ["Absent", "Meet Ready", "1st Ready"], "Battle Ready"], ["Grimm Scene", "Initial Scene", ["Call Child"], "Absorb End"], ["Grimm Scene", "Initial Scene", ["Call Child 2"], "Absorb End 2"]], won: in_("Grimm Boss", "Control", "Send NPC Event", "Send Death Event") }),
  boss("nightmare_king", "Nightmare King Grimm", "The Grimm Troupe (dream)",
    "The heart of the troupe. Every blow costs two masks and fire follows every move.",
    ["Grimm_Nightmare"], [70, 5, true], { mapZone: "DREAM_WORLD", faced: ["Faced Nightmare"], won: in_("Grimm Control", "Control", "Fade", "Set PD", "Divine Leaves?", "Return") }),
  boss("xero", "Xero", "Resting Grounds",
    "A warrior's dream. His nails fly at you and come back.",
    ["RestingGrounds_02", "RestingGrounds_02_boss"], [92, 10, true], ghost),
  boss("gorb", "Gorb", "Howling Cliffs",
    "A warrior's dream. It hovers near and sends out rings of needles.",
    ["Cliffs_02", "Cliffs_02_boss"], [50, 32, true], ghost),
  boss("elder_hu", "Elder Hu", "Fungal Wastes",
    "A warrior's dream. Rings fall where you stand.",
    ["Fungus2_32"], [44, 2, true], ghost),
  boss("marmu", "Marmu", "Queen's Gardens",
    "A warrior's dream. A bouncing caterpillar that can be knocked back.",
    ["Fungus3_40", "Fungus3_40_boss"], [66, 9, true], ghost),
  boss("no_eyes", "No Eyes", "Stone Sanctuary",
    "A warrior's dream. Wailing heads cross the room from both sides.",
    ["Fungus1_35"], [49.55, 2, true], { respawn: { x: 49.55, y: 3.52, faceRight: false }, ...ghost, playerData: [["hasDreamNail", true], ["hasLantern", true]] }),
  boss("markoth", "Markoth", "Kingdom's Edge",
    "A warrior's dream. A turning shield and nails from every side.",
    ["Deepnest_East_10"], [20, 2, true], ghost),
  boss("galien", "Galien", "Deepnest",
    "A warrior's dream. His scythe spins and bounces about the hall.",
    ["Deepnest_40"], [44, 13, true], ghost),
  only("sheo", "Paintmaster Sheo", "Godhome",
    "A nailmaster turned painter: great slashes, dives and paint in four colours.",
    "GG_Painter"),
  only("nailmasters", "Brothers Oro & Mato", "Godhome",
    "First Oro alone, then both nailmasters together.",
    "GG_Nailmasters"),
  only("sly", "Great Nailsage Sly", "Godhome",
    "The sage of nails, small and very fast, with every nail art he ever taught.",
    "GG_Sly"),
  only("pure_vessel", "Pure Vessel", "Godhome",
    "The Hollow Knight before the infection: blades of light, spikes and tendrils of void.",
    "GG_Hollow_Knight", { unmask: { white_scene_glow: 7, "white_scene_glow (1)": 3 } }),
  only("absolute_radiance", "Absolute Radiance", "Godhome",
    "The Radiance with nothing holding her back. Every attack is faster, and there are more of them.",
    "GG_Radiance"),
  only("sisters", "Sisters of Battle", "Godhome",
    "The Mantis Lords with all three sisters fighting at once.",
    "GG_Mantis_Lords_V", { respawn: { x: 30.09, y: 7.42, faceRight: false }, remember: ["defeatedMantisLords"] }),
];
