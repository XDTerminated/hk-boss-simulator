// Values serialized on the Knight prefab (resources.assets, HeroController #20602), game build 1.5.12620.
// Extracted with tools/find_behaviour.py + tools/dump_hierarchy.py.
// Floats are float32 in Unity; Math.fround keeps comparisons identical.
const f = Math.fround;

export const HC = {
  RUN_SPEED: f(8.3),
  RUN_SPEED_CH: f(10),
  RUN_SPEED_CH_COMBO: f(11.5),
  WALK_SPEED: f(6),
  JUMP_SPEED: f(16.65),
  MIN_JUMP_SPEED: f(3),
  JUMP_STEPS: 9,
  JUMP_STEPS_MIN: 4,
  DOUBLE_JUMP_STEPS: 9,
  WJLOCK_STEPS_SHORT: 5,
  WJLOCK_STEPS_LONG: 10,
  WJ_KICKOFF_SPEED: f(16),
  WALL_STICKY_STEPS: 3,
  DASH_SPEED: f(20),
  DASH_SPEED_SHARP: f(28),
  DASH_TIME: f(0.25),
  DASH_QUEUE_STEPS: 10,
  SHADOW_DASH_SPEED: f(20),
  SHADOW_DASH_TIME: f(0.25),
  SHADOW_DASH_COOLDOWN: f(1.5),
  DASH_COOLDOWN: f(0.6),
  DASH_COOLDOWN_CH: f(0.4),
  WALLSLIDE_SPEED: f(-8),
  WALLSLIDE_DECEL: f(0),
  NAIL_CHARGE_TIME_DEFAULT: f(1.35),
  NAIL_CHARGE_TIME_CHARM: f(0.75),
  CYCLONE_HORIZONTAL_SPEED: f(6),
  DEFAULT_GRAVITY: f(0.79),
  ATTACK_DURATION: f(0.35),
  ATTACK_DURATION_CH: f(0.28),
  ALT_ATTACK_RESET: f(0.5),
  ATTACK_RECOVERY_TIME: f(0.1),
  ATTACK_COOLDOWN_TIME: f(0.41),
  ATTACK_COOLDOWN_TIME_CH: f(0.25),
  BOUNCE_TIME: f(0.25),
  BOUNCE_VELOCITY: f(12),
  SHROOM_BOUNCE_VELOCITY: f(25),
  RECOIL_HOR_VELOCITY: f(3.75),
  RECOIL_HOR_VELOCITY_LONG: f(16),
  RECOIL_HOR_STEPS: f(8),
  RECOIL_DOWN_VELOCITY: f(0),
  BIG_FALL_TIME: f(1.1),
  HARD_LANDING_TIME: f(0.8),
  FLOATING_CHECK_TIME: f(0.18),
  WALLSLIDE_CLIP_DELAY: f(0.1),
  DOWN_DASH_TIME: f(0),
  MAX_FALL_VELOCITY: f(20),
  RECOIL_DURATION: f(0.2),
  RECOIL_DURATION_STAL: f(0.08),
  RECOIL_VELOCITY: f(15),
  DAMAGE_FREEZE_DOWN: f(0.001),
  DAMAGE_FREEZE_WAIT: f(0.25),
  DAMAGE_FREEZE_UP: f(0.05),
  INVUL_TIME: f(1.3),
  INVUL_TIME_STAL: f(1.75),
  INVUL_TIME_PARRY: f(0.25),
  INVUL_TIME_QUAKE: f(0.4),
  INVUL_TIME_CYCLONE: f(0.25),
  CAST_TIME: f(0.4),
  CAST_RECOIL_TIME: f(0.1),
  CAST_RECOIL_VELOCITY: f(10),
  GRUB_SOUL_MP: 15,
  GRUB_SOUL_MP_COMBO: 25,
  DEATH_WAIT: f(2.85),

  // private field initialisers in HeroController.cs
  JUMP_QUEUE_STEPS: 2,
  JUMP_RELEASE_QUEUE_STEPS: 2,
  DOUBLE_JUMP_QUEUE_STEPS: 10,
  ATTACK_QUEUE_STEPS: 5,
  LOOK_DELAY: f(0.85),
  LOOK_ANIM_DELAY: f(0.25),
  NAIL_TERRAIN_CHECK_TIME: f(0.12),
  BUMP_VELOCITY: f(4),
  BUMP_VELOCITY_DASH: f(5),
  LANDING_BUFFER_STEPS: 5,
  LEDGE_BUFFER_STEPS: 2,
  HEAD_BUMP_STEPS: 3,
  MANTIS_CHARM_SCALE: f(1.35),
} as const;

/** Rigidbody2D / BoxCollider2D on the Knight. Material: FrictionlessSurface (friction 0). */
export const KNIGHT_BODY = {
  colliderOffset: { x: 0, y: -0.75 },
  colliderSize: { x: 0.5, y: 1.28125 },
  edgeRadius: 0.0024999999441206455,
  gravityScale: f(0.79),
  /** tk2dSprite._scale */
  spriteScaleX: 1.0037941932678223,
};

/** InvulnerablePulse on the Knight: lerps sprite colour white -> invulColor -> white. */
export const INVUL_PULSE = { color: [0, 0, 0] as const, duration: f(0.1) };

/** HeroBox (damage hurtbox, trigger, layer 20). */
export const HERO_BOX = {
  offset: { x: 0.005573272705078125, y: -0.6942672729492188 },
  size: { x: 0.455413818359375, y: 1.1697864532470703 },
};

export interface SlashDef {
  name: string;
  animName: string;
  localPos: { x: number; y: number };
  /** NailSlash.scale — applied to the transform in StartSlash(). */
  scale: { x: number; y: number };
  poly: { x: number; y: number }[];
}

/** PolygonCollider2D of each slash's "Clash Tink" child (layer 16, same transform): what enemy nails parry against. */
export const CLASH_TINK: Record<string, { x: number; y: number }[]> = {
  Slash: [{ x: -1.2709, y: 0.7414 }, { x: -1.9154, y: 0.3402 }, { x: -2.0418, y: -0.175 }, { x: -1.7475, y: -0.487 }, { x: -0.1562, y: -0.7891 }, { x: 0.2109, y: 1.0156 }],
  AltSlash: [{ x: -1.0717, y: 1.0284 }, { x: -2.3064, y: 0.5706 }, { x: -2.6357, y: -0.0519 }, { x: -2.0884, y: -0.5914 }, { x: -0.3923, y: -0.8808 }, { x: 0.1108, y: 0.9994 }],
  DownSlash: [{ x: 1.2783, y: 0.6066 }, { x: 1.1191, y: -0.8766 }, { x: 0.5875, y: -1.6217 }, { x: -0.4472, y: -1.6461 }, { x: -1.0696, y: -0.7313 }, { x: -1.3821, y: 0.6371 }],
  UpSlash: [{ x: -0.4705, y: 1.4425 }, { x: 0.4715, y: 1.4634 }, { x: 1.0818, y: 0.6738 }, { x: 1.1485, y: -0.8904 }, { x: -1.2854, y: -0.866 }, { x: -1.0723, y: 0.6189 }],
  WallSlash: [{ x: -1.3438, y: 0.7891 }, { x: -2.1875, y: 0.1016 }, { x: -1.8516, y: -0.5156 }, { x: -0.1562, y: -0.7891 }, { x: 0.2109, y: 1.0156 }],
};

/** Children of Knight/Attacks (Attacks itself sits at local 0,0). Knight art faces left at scale.x = +1. */
export const SLASHES: Record<"Slash" | "AltSlash" | "DownSlash" | "UpSlash" | "WallSlash", SlashDef> = {
  Slash: {
    name: "Slash", animName: "SlashEffect",
    localPos: { x: -0.009999999776482582, y: -0.4099999964237213 },
    scale: { x: 1.6010780334472656, y: 1.6452440023422241 },
    poly: [
      { x: -1.2709146738052368, y: 0.7413743734359741 }, { x: -1.9154043197631836, y: 0.3402300179004669 },
      { x: -2.0418283939361572, y: -0.17502786219120026 }, { x: -1.6737576723098755, y: -0.4435550272464752 },
      { x: -0.07470721006393433, y: -0.6419124603271484 }, { x: 0.00786682404577732, y: 0.9683738946914673 },
    ],
  },
  AltSlash: {
    name: "AltSlash", animName: "SlashEffectAlt",
    localPos: { x: 0.07999999821186066, y: -0.4359999895095825 },
    scale: { x: 1.2569700479507446, y: 1.4224339723587036 },
    poly: [
      { x: -1.2172119617462158, y: 0.980635941028595 }, { x: -2.3899104595184326, y: 0.5705993175506592 },
      { x: -2.646411418914795, y: -0.07924369722604752 }, { x: -2.1236798763275146, y: -0.5379018783569336 },
      { x: -0.3672334849834442, y: -0.6931571364402771 }, { x: -0.24343423545360565, y: 1.090122103691101 },
    ],
  },
  DownSlash: {
    name: "DownSlash", animName: "DownSlashEffect",
    localPos: { x: 0.1599999964237213, y: -1.590000033378601 },
    scale: { x: 1.125, y: 1.280019998550415 },
    poly: [
      { x: 1.2783163785934448, y: 0.6065824031829834 }, { x: 1.1190680265426636, y: -0.8765928745269775 },
      { x: 0.5875433683395386, y: -1.6216661930084229 }, { x: -0.44720855355262756, y: -1.6460726261138916 },
      { x: -1.0696145296096802, y: -0.7312643527984619 }, { x: -1.3820534944534302, y: 0.637094259262085 },
    ],
  },
  UpSlash: {
    name: "UpSlash", animName: "UpSlashEffect",
    localPos: { x: 0, y: 0.6899999976158142 },
    scale: { x: 1.149999976158142, y: 1.399999976158142 },
    poly: [
      { x: -0.4705163538455963, y: 1.442496418952942 }, { x: 0.4715460240840912, y: 1.4633876085281372 },
      { x: 1.0817831754684448, y: 0.6738139390945435 }, { x: 1.1484640836715698, y: -0.8903969526290894 },
      { x: -1.2853814363479614, y: -0.8659905195236206 }, { x: -1.0722543001174927, y: 0.618897557258606 },
    ],
  },
  WallSlash: {
    name: "WallSlash", animName: "SlashEffect",
    localPos: { x: 0.03999999910593033, y: -0.4099999964237213 },
    scale: { x: -1.6200000047683716, y: 1.6452440023422241 },
    poly: [
      { x: -1.2709146738052368, y: 0.7413743734359741 }, { x: -1.9154043197631836, y: 0.3402300179004669 },
      { x: -2.0418283939361572, y: -0.17502786219120026 }, { x: -1.7475107908248901, y: -0.48701220750808716 },
      { x: -0.15625, y: -0.7890625 }, { x: -0.06817115843296051, y: 1.0156245231628418 },
    ],
  },
};
