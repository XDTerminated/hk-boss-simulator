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
- **Charms:** 26 of 40 are simulated. The rest can be equipped but show as dimmed.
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
- **Training Room:** a sandbox with dummies to pogo, a wall-jump shaft and a spiky dummy.
- **Interface:** Hollow Knight–style menus (Trajan Pro and Perpetua fonts, fleurs, cursor, logo).
  - Equipment screen: abilities, spells, nail level, masks, vessels, notches, charms.
  - Boss select, pause menu, and a results screen with retry, equipment, boss select or title.
- **Controls:** rebindable keyboard and gamepad, saved per browser. Audio volume settings.

## Setup

Requirements: Node 22+, Python 3.11+, Hollow Knight (Steam 1.5.12620, Unity 6000.0.61f1), and the .NET SDK for
`ilspycmd` (only needed to read game code).

```sh
npm install
pip install UnityPy TypeTreeGeneratorAPI fsb5 soundfile fonttools pycryptodome
pip install --pre pyogg        # libogg/libvorbis for the audio rebuild

cd tools
python export_tk2d.py resources.assets 20600 ../public/extracted/knight            # Knight animations
python export_tk2d.py resources.assets 23263 ../public/extracted/spells            # spell effects
python export_tk2d.py resources.assets 22801 ../public/extracted/knight_shade      # Shade (death sequence)
python export_hero_death.py                                                        # death crack, head/nail corpses
python export_tk2d.py sharedassets32.assets 765 ../public/extracted/enemies/giant_fly
python export_tk2d.py sharedassets40.assets 208 ../public/extracted/enemies/fly
python export_tk2d.py sharedassets9.assets 197 ../public/extracted/props/gates
python export_scene.py level40 --out ../public/extracted/scenes/Crossroads_04       # room art + collision
python export_scene.py level46 --out ../public/extracted/scenes/Crossroads_10       # False Knight room
python export_scene.py level48 --out ../public/extracted/scenes/Crossroads_10_boss  # its additive boss scene
python export_tk2d.py sharedassets47.assets 9 ../public/extracted/enemies/false_knight
python export_tk2d_colliders.py sharedassets47.assets 9 ../public/extracted/enemies/false_knight/colliders.json
python export_particles.py                                                         # ParticleSystems + debris prefabs → ../public/extracted/particles
python export_tk2d.py sharedassets32.assets 745 ../public/extracted/enemies/false_knight/shockwave --clips "Shockwave Spurt"
# FK props (barrel, floor, wall, staff, stun effect): export_sprites.py --out ../public/extracted/enemies/false_knight/props
#   with the specs listed as "source" in that folder's sprites.json
python export_ui.py                                                                # fonts, HUD, menus, icons, text
python make_icon_map.py
python export_area_title.py                                                        # boss title card (layout, SDF font atlas)
# audio: see export_audio.py / collect_audio_refs.py (Knight → audio/knight, Gruz room → audio/gruz)
python export_audio.py export sharedassets0.assets ui_button_confirm ui_change_selection ui_option_click resources.assets:1182 --out ../public/extracted/audio/ui --manifest   # menu sounds
# FSMs:  see dump_fsm.py; the Gruz fight's dumps are copied into ../public/extracted/fsm/gruz/, False Knight's into
#        ../public/extracted/fsm/false_knight/ (reference/false_knight_notes.md lists the objects)
cd ..

npm run dev           # http://localhost:5173
npm test              # Knight movement/damage checks (headless)
npm run test:spells   # spell/focus checks (needs the dev server running)
npm run test:gruz     # full Gruz Mother fight, headless (needs the dev server running)
npm run test:fk       # full False Knight fight (stuns, rages, floor break, death, escape), headless (dev server)
npx tsx tools/death-test.ts   # Knight death sequence timing (needs the dev server running)
```

If the game isn't at the default Steam path, set `HK_DIR`.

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
| HUD | Layout read from the game's HUD prefab; soul vessels refill the orb as the HUD's "Vessel Drain" FSM does |

Behaviour the port keeps from the original code:

- Releasing jump cuts vertical speed to 0 once the jump has lasted at least 4 steps.
- A dash lasts 14 physics steps.
- Wall-slide speed reads −8.95, because one tick of gravity is applied after the clamp.
- Multi-hit spells are spaced by each enemy's 0.2 s hit evasion. Howling Wraiths' third hit and the dive slam after a
  fall hit only connect when timing allows, which is also true in the game.

## Layout

```
src/engine/   input (rebindable, InControl-style), physics, tk2d animator, coroutines, Time, audio, sprite flash
src/hero/     HeroController, animation controller, NailSlash, Spell Control, PlayerData
src/fsm/      PlayMaker runtime, GameObject model, actions, FsmWorld (bridge into a fight)
src/enemy/    HealthManager
src/bosses/   boss registry + Gruz Mother scene builder
src/render/   view/camera, scene renderer, effects
src/game/     Fight loop, loadout, training room
src/ui/       app shell, menus, HUD, icons, navigation
tools/        extraction (UnityPy), FSM decoder/printer, headless tests, screenshot harness
```

## Not done yet

- Charms: Defender's Crest, Flukenest, Thorns of Agony, Spore Shroom, Glowing Womb, Nailmaster's Glory, Shape of
  Unn (partial), Hiveblood, Dream Wielder, Grubberfly's Elegy, Kingsoul, Dreamshield, Weaversong, Carefree Melody.
- Nail arts, Crystal Heart, dream nail.
- Physics: the Knight and upright bodies use a swept-AABB solver; rotating bodies (corpses, staff, rubble) use a Box2D
  port (src/engine/rigid.ts). Contacts between several moving bodies at once can still differ slightly from Box2D.
- Particles: a few Shuriken features no system in these fights uses (noise, trails, lights) are not simulated.
- Audio: FMOD's exact stereo pan law and the mixer effects (reverb, the "Damaged" duck) are approximated / omitted
  (see reference/audio_spatial_notes.md).
- The HUD low-health vignette and the geo counter.
- The Godhome (Hall of Gods) versions of the fights.
- False Knight: the broken wall's roof jump-cancel and spell hits on the breakable wall are not simulated.
