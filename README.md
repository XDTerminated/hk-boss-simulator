# HK Boss Trainer

A browser recreation of Hollow Knight boss fights for practice. The Knight is a port of the game's own
`HeroController`. Bosses run on the game's own PlayMaker state machines, which are decoded from your install and
executed by a PlayMaker runtime written in TypeScript. Art, sounds, music, fonts and scene layouts are extracted
from your local copy of the game.

Personal project. All extracted material (`public/extracted/`, `reference/`) is Team Cherry's copyrighted data. It
is git-ignored and never distributed, so anyone running this extracts it from their own install.

## What's in

- **Knight:** movement (exact port), nail with pogo and recoil, taking damage (knockback, hit-stop, i-frames,
  invulnerability blink), the full death sequence (Hero Death FSM: collapse, flung nail and shell, Shade, fade), soul gain, focus/heal, Vengeful Spirit and Shade Soul, Desolate Dive and
  Descending Dark, Howling Wraiths and Abyss Shriek.
- **Abilities:** the three nail arts, Crystal Heart (floor and wall charge) and the Dream Nail (with the bosses' thoughts).
  Isma's Tear is a choice: with it the Knight swims in acid, without it acid is a hazard. Plain water can always be swum in.
- **Charms:** all 40, with the game's own effects, companions and sounds.
- **Gruz Mother**, in her original Crossroads_04 throne room:
  - The real room art with parallax, and the room's real collision.
  - Battle gates and camera locks.
  - Her full AI, the corpse sequence, the burster and the seven babies.
  - Victory when the battle's enemy count reaches 0, as in the game.
- **False Knight**, in his Crossroads_10 arena (the room merged with the additive Crossroads_10_boss scene):
  - The drop through the ceiling, jumps, jump attacks, mace slams with shockwaves, the stun roll and the exposed
    head, the three rages with falling barrels (which the nail can send back into him), the cracking and breaking
    floor, the final head phase in the lower room and the death sequence.
  - Per-frame tk2d hitboxes for the armour and the mace, the armour platform while he is stunned, the five gates,
    the camera locks, and the breakable west wall with the escape (when the Knight has no spells).
  - Music: the Crossroads drone before the fight, Boss Battle 1, silence after the floor breaks, the Boss Defeat sting.
- **Brooding Mawlek** (Crossroads_09): the wake-up and roar, leaps, acid spit, the corpse and the gates.
- **Hornet Protector** (Fungus1_04): dashes, needle throw, thread sphere, evades, stuns and her leap away. It is set up
  as a return visit, so her opening speech is skipped.
- **Massive Moss Charger** (Fungus1_29): asleep until you come close, then burrows, charges and leaps, and its small
  chargers run off at the end.
- **Soul Master** (Ruins1_24): both fights, with the false Desolate Dive, the breaking floor and the fall between them. A
  second attempt skips the long introductions, as in the game.
- **Dung Defender** (Waterways_05): walk to the middle to wake him. Dung balls can be struck away with the nail, and
  a Desolate Dive throws him out of the ground.
- **Mantis Lords** (Fungus2_15): the Challenge prompt (press Up), one Lord and then two at once, the floors that open
  onto spikes, and the bow.
- **38 more bosses**, run from their own state machines and components, in their own rooms:
  - Crossroads to the City: Vengefly King, Soul Warrior, Crystal Guardian, Enraged Guardian, Watcher Knights, the Collector.
  - Further out: Uumuu, Nosk, Broken Vessel, Flukemarm, Traitor Lord, Hornet Sentinel, Hive Knight, God Tamer, Oblobbles.
  - Warrior dreams: Xero, Gorb, Elder Hu, Marmu, No Eyes, Markoth, Galien.
  - Dreams and the Troupe: Failed Champion, Soul Tyrant, Lost Kin, White Defender, Grey Prince Zote, Grimm, Nightmare King Grimm.
  - Endings: the Hollow Knight (cut the four chains to wake him) and the Radiance.
  - Godhome: Sisters of Battle, Winged Nosk, Oro & Mato, Sheo, Sly, Pure Vessel, Absolute Radiance.
- **Godhome difficulties:** 44 of the bosses can also be fought as at their Hall of Gods statue: Attuned, Ascended or Radiant.
  Each uses its Godhome room and health there. Twelve have a harder room from Ascended on, Ascended hits take twice the
  masks, and on Radiant one hit kills. The Hollow Knight and the Radiance have no statue of their own and stay in their rooms.
- **Training Room:** a sandbox with dummies to pogo, a wall-jump shaft and a spiky dummy.
- **Interface:** Hollow Knight–style menus (Trajan Pro and Perpetua fonts, fleurs, cursor, logo).
  - The fight HUD: masks, lifeblood, soul and vessels, geo counter, low-health vignette, and its opening animation.
  - Equipment screen: abilities, nail arts, spells, nail level, masks, vessels, notches, charms.
  - Boss select with the difficulty, pause menu, and a results screen with retry, equipment, boss select or title.
- **Controls:** rebindable keyboard and gamepad, saved per browser. Audio volume settings.

## Setup

Requirements: Node 22+ and Hollow Knight installed through Steam (1.5.12620, Unity 6000.0.61f1). `npm run setup` has
been run on macOS. It needs [`uv`](https://docs.astral.sh/uv/) and a C compiler with `make` (on a Mac: the Xcode command
line tools), and downloads its own Python and .NET.

```sh
npm install
npm run setup         # Python packages, audio libraries, game-code decompile, then every asset (a few minutes, about 1.3 GB)
npm run dev           # http://localhost:5173
```

Everything `setup` downloads or builds stays in this folder, in `.tools/` and `.venv/` (git-ignored). Assets go to
`public/extracted/`. To redo only the assets, or some of them:

```sh
npm run extract                       # all steps, in parallel
npm run extract -- --list             # the steps
npm run extract -- --only <step>      # one step
```

[tools/setup_assets.py](tools/setup_assets.py) lists the exact exporter call behind each step. The game is looked up in
Steam's default folders on macOS, Windows and Linux; if yours is elsewhere, set `HK_DIR` to the `Hollow Knight`
folder.

Checks (they run without a browser or the dev server; all but `test:engine` read the extracted assets):

```sh
npm run test:all      # the type check and every test below except test:soak, side by side (under a minute)
npm run test:soak     # random play against every boss, looking for crashes, stalls and lost objects
                      # (after --: --seeds N, --from N, ids, id@level or godhome; --one <id> <seed> repeats a run)
npm run typecheck
npm run test:engine   # physics, input and camera-shake regressions
npm test              # Knight movement/damage
npm run test:spells   # spells/focus
npm run test:nailarts # nail arts
npm run test:charms   # charm effects
npm run test:abilities # Crystal Heart and Dream Nail
npm run test:mixer    # audio mixer snapshots and effects
npm run test:hud      # soul orb HUD, move effects, enemy geo
npm run test:gruz     # full Gruz Mother fight, headless
npm run test:fk       # full False Knight fight (stuns, rages, floor break, death, escape), headless
npm run test:hornet   # the other bosses, each from start to victory, headless
npm run test:mawlek
npm run test:lords
npm run test:moss
npm run test:soul
npm run test:dung
npm run test:roster   # the 38 others, each from start to victory (after --: ids, id@level (0 Attuned, 1 Ascended, 2 Radiant),
                      # or godhome for every Godhome fight)
npm run test:godhome  # health, damage and rooms of the difficulties, swimming with and without Isma's Tear
npm run test:death    # Knight death sequence timing
npm run test:spatial  # positional audio
```

## Controls

The game's defaults:

| Action | Keys |
| --- | --- |
| Move / aim | Arrows |
| Jump | `Z` |
| Nail | `X` |
| Dash | `C` |
| Focus / cast | `A` (tap to cast, hold to focus) |
| Quick cast | `F` |
| Crystal Heart | `S` (hold, release to fly) |
| Dream Nail | `D` (hold) |
| Pause | `Esc` |

Change them under **Controls**. Keyboard keys, all mouse buttons (left, right, middle, and the two side buttons)
and gamepad buttons can be bound. The browser's right-click menu and the side buttons' Back/Forward navigation are
suppressed while the game is open. In a fight, `F1` toggles hitboxes and a state readout. The pause menu has restart,
game speed (1×, 0.5×, 0.25×) and hitbox toggles.

## How fidelity is achieved

| Piece | Source |
| --- | --- |
| Knight logic | `HeroController.cs`, ported method by method ([src/hero/heroController.ts](src/hero/heroController.ts)) |
| Knight numbers | Values serialized on the Knight prefab ([src/hero/constants.ts](src/hero/constants.ts)) |
| Spells and focus | The Knight's "Spell Control" FSM, ported state by state; damage, timings and hitboxes come from the spell objects' FSMs ([src/hero/spells.ts](src/hero/spells.ts)) |
| Boss AI | PlayMaker FSMs decoded by `tools/fsmdecode.py` and executed by [src/fsm/runtime.ts](src/fsm/runtime.ts), a port of `Fsm`/`FsmState` event and transition semantics, with actions ported from their C# sources ([src/fsm/actions.ts](src/fsm/actions.ts)) |
| Enemy health | `HealthManager`, `Recoil`, `SpriteFlash`, `InfectedEnemyEffects` and `EnemyDeathEffects` ports |
| Rooms | `tools/export_scene.py`: tile-map edge colliders, every sprite with its world transform, depth and sorting, drawn through the game's perspective camera (FOV 24°, z −38.1) |
| Timing | Unity frame order: FixedUpdate at 50 Hz, then physics, collision and trigger callbacks, then input, Update, coroutines and LateUpdate animators. `Time.timeScale` hit-stop (`GameManager.FreezeMoment`) is included |
| Camera | `CameraTarget` + `CameraController` ported (SmoothDamp, facing lookahead, dash offset, look up/down, lock areas, `ForceCameraAspect`) ([src/render/camera.ts](src/render/camera.ts)) |
| Look | The scene camera's post-processing: `ColorCorrectionCurves` (the room's curves and saturation), `BloomOptimized`, the blur plane behind the play area, and the Knight's HeroLight and vignette with their FSM tweens ([src/render/post.ts](src/render/post.ts), [src/render/knightFx.ts](src/render/knightFx.ts)) |
| HUD | Layout read from the game's HUD prefab; masks, soul orb, vessels and geo counter follow their own FSMs ([src/ui/hudSoul.ts](src/ui/hudSoul.ts), [src/ui/hudHealth.ts](src/ui/hudHealth.ts)) |
| Effects | The sprite and particle prefabs the Knight's and bosses' FSMs spawn, with their Animator curves (`tools/export_fx.py`, `tools/export_particles.py`, [src/render/prefabFx.ts](src/render/prefabFx.ts)) |
| Sound | The game's AudioMixer groups, snapshots and effects (`tools/export_mixer.py`, [src/engine/mixer.ts](src/engine/mixer.ts)), FMOD's panning and each source's rolloff |

Behaviour the port keeps from the original code:

- Releasing jump cuts vertical speed to 0 once the jump has lasted at least 4 steps.
- A dash lasts 14 physics steps.
- Wall-slide speed reads −8.95, because one tick of gravity is applied after the clamp.
- Multi-hit spells are spaced by each enemy's 0.2 s hit evasion. Howling Wraiths hits three times; the dive slam after
  a fall hit only connects when timing allows, which is also true in the game.

## Layout

```
src/engine/   input (rebindable, InControl-style), physics, tk2d animator, coroutines, Time, audio, sprite flash
src/hero/     HeroController, animation controller, NailSlash, Spell Control, PlayerData
src/fsm/      PlayMaker runtime, GameObject model, actions, FsmWorld (bridge into a fight)
src/enemy/    HealthManager
src/bosses/   boss registry, the Gruz Mother and False Knight scenes, kit.ts (builds the other bosses from their exported
              objects), components.ts (ports of the scripts on those objects), roster.ts (the 38 bosses' settings),
              godhome.ts (their Godhome rooms)
src/render/   view/camera, scene renderer, effects
src/game/     Fight loop, loadout, training room
src/ui/       app shell, menus, HUD, icons, navigation
tools/        extraction (UnityPy), FSM decoder/printer, headless tests (headless.ts is their stand-in for the browser),
              screenshot harness
```

## Not done yet

Differences from the game that remain:

- **Physics:** the Knight and upright bodies use a swept-box solver, and rotating bodies (corpses, staff, rubble) a Box2D
  port ([src/engine/rigid.ts](src/engine/rigid.ts)). Stacked contacts can differ slightly from Box2D.
- **False Knight's broken west wall:** the sloped underside of its roof is built from 0.06-unit steps.
- **Soul Warrior:** in the game's files he cancels his teleport every frame while the Knight stands in the right-hand corner.
  Here he teleports to the open side instead ([src/bosses/soulWarrior.ts](src/bosses/soulWarrior.ts)).
- **Particles:** Shuriken features that no system in these fights uses (noise, trails, lights) are not simulated.
- **Audio:** the room reverb is a recorded impulse response of FMOD's own reverb. The music mixer's 10 Hz high-pass is
  left out because it can't be heard.
- **Room light:** whether the scene's ambient light tints the sprites could not be settled from the files.
- **Falling barrels:** whether the game's object pool ever reuses a barrel in a changed state is not known.
- **Not built:** essence, the Hunter's Journal message, and
  entering through a door.
- **Bosses after False Knight**: the dust a roar kicks up around the Knight and the white flashes of a
  spike death are not shown yet. Their rooms' grass doesn't sway or get cut, water doesn't drip, and the breakable
  scenery (Mawlek's entrance floor, mushrooms, poles) can't be broken.
- **Soul Master:** the invisible roof over the first arena blocks as a plain rectangle around its real outline.
- **Conversations** are skipped; where one would ask a question, the answer is yes. Grimm's fight starts after his talk, without
  the Grimmchild.
- **Ways out of a room** are closed: a wall at the sides and top, and a fall puts the Knight back where a hazard would.
- **Grey Prince Zote** killed while he drops through the floor counts as beaten. By the game's files his body then falls
  forever, and the fight would never end.
- **Looks:** Sheo's paint stains, rooms that darken during a fight, and the item chest after Grimm are not shown.
- **Not included:** Pale Lurker, Zote and the Eternal Ordeal, and Godhome's pantheons
  (with their bindings).

False Knight's west wall can only be broken by a Knight without spells. That is the game's rule, not a gap.
