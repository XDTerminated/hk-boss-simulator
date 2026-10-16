// GlobalEnums.ActorStates
export enum ActorStates {
  grounded = "grounded",
  idle = "idle",
  running = "running",
  airborne = "airborne",
  wall_sliding = "wall_sliding",
  hard_landing = "hard_landing",
  dash_landing = "dash_landing",
  no_input = "no_input",
  previous = "previous",
}

/** PlayerData.equippedCharm_N ids for the charms the movement code reads. */
export const CHARMS = {
  grubsong: 3,
  stalwartShell: 4,
  baldurShell: 5,
  furyOfTheFallen: 6,
  quickFocus: 7,
  lifebloodHeart: 8,
  lifebloodCore: 9,
  markOfPride: 13,
  steadyBody: 14,
  heavyBlow: 15,
  sharpShadow: 16,
  longnail: 18,
  shamanStone: 19,
  soulCatcher: 20,
  soulEater: 21,
  unbreakableHeart: 23,
  unbreakableStrength: 25,
  jonisBlessing: 27,
  spellTwister: 33,
  deepFocus: 34,
  dashmaster: 31,
  quickSlash: 32,
  sprintmaster: 37,
} as const;
