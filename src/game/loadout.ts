// Everything chosen before a fight. Persisted per browser.

export interface Loadout {
  abilities: { mothwingCloak: boolean; shadeCloak: boolean; mantisClaw: boolean; monarchWings: boolean; crystalHeart: boolean };
  spells: { fireball: 0 | 1 | 2; quake: 0 | 1 | 2; scream: 0 | 1 | 2 };
  nailArts: { cyclone: boolean; greatSlash: boolean; dashSlash: boolean };
  /** 0 = Old Nail … 4 = Pure Nail */
  nailLevel: 0 | 1 | 2 | 3 | 4;
  masks: number; // 5..9
  soulVessels: number; // 0..3
  notches: number; // 3..11
  charms: number[];
  overcharmed: boolean;
}

export interface CharmInfo {
  id: number;
  name: string;
  cost: number;
  /** Whether the fight simulation implements its effect yet. */
  implemented: boolean;
}

// PlayerData.charmCost_N defaults (1.5.12620)
const COSTS = [0, 1, 1, 1, 2, 2, 2, 3, 2, 3, 1, 3, 1, 3, 1, 2, 2, 1, 2, 3, 2, 4, 2, 2, 2, 3, 1, 4, 2, 4, 1, 2, 3, 2, 4, 3, 5, 1, 3, 2, 2];
const NAMES = [
  "", "Gathering Swarm", "Wayward Compass", "Grubsong", "Stalwart Shell", "Baldur Shell", "Fury of the Fallen", "Quick Focus",
  "Lifeblood Heart", "Lifeblood Core", "Defender's Crest", "Flukenest", "Thorns of Agony", "Mark of Pride", "Steady Body",
  "Heavy Blow", "Sharp Shadow", "Spore Shroom", "Longnail", "Shaman Stone", "Soul Catcher", "Soul Eater", "Glowing Womb",
  "Unbreakable Heart", "Unbreakable Greed", "Unbreakable Strength", "Nailmaster's Glory", "Joni's Blessing", "Shape of Unn",
  "Hiveblood", "Dream Wielder", "Dashmaster", "Quick Slash", "Spell Twister", "Deep Focus", "Grubberfly's Elegy", "Kingsoul",
  "Sprintmaster", "Dreamshield", "Weaversong", "Carefree Melody",
];

/** Charms whose effects are simulated. Updated as features land. */
// 1, 2, 24 have no effect in a boss fight (geo / map), so they count as faithfully "simulated".
export const IMPLEMENTED_CHARMS = new Set<number>([1, 2, 3, 4, 5, 6, 7, 8, 9, 13, 14, 15, 16, 18, 19, 20, 21, 23, 24, 25, 27, 31, 32, 33, 34, 37]);

export const CHARMS: CharmInfo[] = NAMES.slice(1).map((name, i) => ({
  id: i + 1,
  name,
  cost: COSTS[i + 1],
  implemented: IMPLEMENTED_CHARMS.has(i + 1),
}));

export const NAIL_NAMES = ["Old Nail", "Sharpened Nail", "Channelled Nail", "Coiled Nail", "Pure Nail"];

export const SPELL_NAMES = {
  fireball: ["None", "Vengeful Spirit", "Shade Soul"],
  quake: ["None", "Desolate Dive", "Descending Dark"],
  scream: ["None", "Howling Wraiths", "Abyss Shriek"],
} as const;

export function defaultLoadout(): Loadout {
  return {
    abilities: { mothwingCloak: true, shadeCloak: true, mantisClaw: true, monarchWings: true, crystalHeart: false },
    spells: { fireball: 1, quake: 1, scream: 1 },
    nailArts: { cyclone: false, greatSlash: false, dashSlash: false },
    nailLevel: 1,
    masks: 6,
    soulVessels: 1,
    notches: 5,
    charms: [],
    overcharmed: false,
  };
}

const KEY = "hkbt.loadout.v1";

export function loadLoadout(): Loadout {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaultLoadout(), ...JSON.parse(raw) };
  } catch {
    /* storage unavailable */
  }
  return defaultLoadout();
}

export function saveLoadout(l: Loadout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* storage unavailable */
  }
}

export function notchesUsed(l: Loadout) {
  return l.charms.reduce((s, id) => s + COSTS[id], 0);
}
