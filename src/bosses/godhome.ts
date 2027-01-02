// Godhome's versions of the bosses that also have a room of their own (Hall of Gods): Attuned, Ascended and Radiant.
// The scenes, the enemies' health at each level and the end of the fight are the game's data; only what the Knight's
// save would say, and what the scene's own exports don't, is here.
import { type BossConfig, buildBoss } from "./kit";
import type { BossBuildContext, BossEntry } from "./registry";
import { freeSoulWarrior } from "./soulWarrior";

interface Version extends Partial<BossConfig> {
  scene: string;
  /** Ascended and Radiant load another room (BossScene.tier2Scene, tier3Scene): this scene with "_V". */
  v?: true;
}

const VERSIONS: Record<string, Version> = {
  vengefly_king: { scene: "GG_Vengefly", v: true },
  gruz_mother: { scene: "GG_Gruz_Mother", v: true },
  false_knight: { scene: "GG_False_Knight" },
  brooding_mawlek: { scene: "GG_Brooding_Mawlek", v: true },
  hornet_protector: { scene: "GG_Hornet_1" },
  moss_charger: { scene: "GG_Mega_Moss_Charger" },
  mantis_lords: { scene: "GG_Mantis_Lords" },
  soul_master: { scene: "GG_Soul_Master" },
  dung_defender: { scene: "GG_Dung_Defender" },
  soul_warrior: { scene: "GG_Mage_Knight", v: true, setup: freeSoulWarrior },
  crystal_guardian: { scene: "GG_Crystal_Guardian" },
  enraged_guardian: { scene: "GG_Crystal_Guardian_2" },
  broken_vessel: { scene: "GG_Broken_Vessel" },
  lost_kin: { scene: "GG_Lost_Kin" },
  collector: { scene: "GG_Collector", v: true },
  watcher_knights: { scene: "GG_Watcher_Knights" },
  uumuu: { scene: "GG_Uumuu", v: true },
  nosk: { scene: "GG_Nosk", v: true },
  traitor_lord: { scene: "GG_Traitor_Lord" },
  hornet_sentinel: { scene: "GG_Hornet_2" },
  flukemarm: { scene: "GG_Flukemarm" },
  hive_knight: { scene: "GG_Hive_Knight" },
  failed_champion: { scene: "GG_Failed_Champion" },
  soul_tyrant: { scene: "GG_Soul_Tyrant" },
  white_defender: { scene: "GG_White_Defender" },
  grey_prince: { scene: "GG_Grey_Prince_Zote" },
  grimm: { scene: "GG_Grimm" },
  nightmare_king: { scene: "GG_Grimm_Nightmare" },
  xero: { scene: "GG_Ghost_Xero", v: true },
  gorb: { scene: "GG_Ghost_Gorb", v: true },
  elder_hu: { scene: "GG_Ghost_Hu" },
  marmu: { scene: "GG_Ghost_Marmu", v: true },
  no_eyes: { scene: "GG_Ghost_No_Eyes", v: true },
  markoth: { scene: "GG_Ghost_Markoth", v: true },
  galien: { scene: "GG_Ghost_Galien" },
};

/** A statue opens once its boss has been beaten, so every one of them has been met before. */
const MET: [string, boolean | number][] = [
  ...["infectedKnightEncountered", "mageLordEncountered", "mageLordEncountered_2", "flukeMotherEncountered", "megaMossChargerEncountered", "encounteredHornet",
    "metGrimm", "foughtGrimm", "killedGrimm", "falseKnightFirstPlop", "defeatedMantisLords", "hasDreamNail"].map((n): [string, boolean] => [n, true]),
  ["hornetGreenpath", 4],
];

/** The entry with its fight in Godhome added. */
export function withGodhome(b: BossEntry): BossEntry {
  const g = VERSIONS[b.id];
  if (!g) return b;
  const { scene, v, ...cfg } = g;
  const build = (ctx: BossBuildContext) => {
    if (ctx.level === undefined) return b.build(ctx);
    const other = v && ctx.level > 0;
    return buildBoss({ id: `gg_${b.id}${other ? "_v" : ""}`, name: b.name, scenes: [other ? `${scene}_V` : scene], playerData: MET, ...cfg }, ctx);
  };
  return { ...b, godhome: "too", build };
}
