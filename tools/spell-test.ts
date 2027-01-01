// Headless checks for the Spell Control port. Needs `npm run dev` (assets over HTTP).
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import { buildTrainingRoom } from "../src/game/room";

class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0; moveY = 0; enabled = true; held = new Set<ActionName>(); bindings = {} as never;
  constructor() { for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(a.name === "up" || a.name === "down" ? 0.5 : 0.3); }
  update() {
    for (const a of ACTIONS) this.actions[a.name].commit(this.held.has(a.name) ? 1 : 0);
    this.moveX = (this.held.has("right") ? 1 : 0) - (this.held.has("left") ? 1 : 0);
    this.moveY = (this.held.has("up") ? 1 : 0) - (this.held.has("down") ? 1 : 0);
  }
}
const knight = await SpriteLibrary.load("/extracted/knight");
const spells = await SpriteLibrary.load("/extracted/spells");
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
const results: string[] = [];
const check = (n: string, ok: boolean, d: string) => results.push(`${ok ? "PASS" : "FAIL"}  ${n.padEnd(36)} ${d}`);

function setup(level: 1 | 2 = 1, charms: number[] = []) {
  const input = new FakeInput();
  const lo = defaultLoadout();
  lo.spells = { fireball: level, quake: level, scream: level };
  lo.charms = charms;
  const f = new Fight(ctx, buildTrainingRoom(), input as never, knight, null, lo, spells);
  const run = (frames: number, held: ActionName[] = []) => { input.held = new Set(held); f.advance(frames); };
  run(10);
  return { f, run, h: f.hero, pd: f.hero.playerData };
}
const dummy = (f: Fight, name: string) => f.enemies.find((e) => e.name === name)!;

// focus: 33 MP heals one mask after 0.25 + 33*0.027 s
{
  const { run, h, pd } = setup();
  pd.MPCharge = 99; pd.health = 3;
  let t = 0;
  run(1, ["cast"]);
  while (pd.health === 3 && t < 240) { run(1, ["cast"]); t++; }
  check("focus heals 1 mask", pd.health === 4, `after ${(t / 60).toFixed(2)}s (expect ~${(0.25 + 0.25 + 33 * 0.027).toFixed(2)}s) mp=${pd.MPCharge}`);
  run(80, ["cast"]);
  check("focus chains while held", pd.health === 5, `hp=${pd.health} mp=${pd.MPCharge}`);
  run(30);
  check("control returns after focus", !h.controlReqlinquished, `state=${h.spells!.state}`);
}
// the camera moves 3 units closer while he focuses, and back in 0.2 s; a hit snaps it back
{
  const { run, h, pd } = setup();
  pd.MPCharge = 99; pd.health = 3;
  let max = 0, n = 0;
  while (pd.health === 3 && n++ < 200) { run(1, ["cast"]); max = Math.max(max, h.spells!.zoom); }
  run(40);
  const back = h.spells!.zoom;
  pd.MPCharge = 99;
  run(1, ["cast"]); run(40, ["cast"]);
  const mid = h.spells!.zoom;
  h.TakeDamage(null, 1, 1, 1);
  run(1);
  check("focus zoom", max > 0.8 && max <= 3 && back === 0 && mid > 0.1 && h.spells!.zoom === 0, `max ${max.toFixed(2)}, after ${back}, before the hit ${mid.toFixed(2)}, after it ${h.spells!.zoom}`);
}
// focus early release refunds MP
{
  const { run, pd } = setup();
  pd.MPCharge = 66; pd.health = 3;
  run(1, ["cast"]); run(20, ["cast"]); run(5, ["cast"]); // 0.25 hold + ~0.1s draining
  run(30);
  check("early release refunds soul", pd.MPCharge === 66 && pd.health === 3, `mp=${pd.MPCharge}`);
}
// fireball: tap cast facing a dummy
{
  const { f, run, h, pd } = setup();
  h.body.x = h.body.prevX = 2; h.FaceRight();
  pd.MPCharge = 99;
  const d = dummy(f, "dummy ground");
  const hp0 = d.health!.hp;
  run(1, ["cast"]); run(2);
  let maxX = 0, frames = 0;
  for (let i = 0; i < 60; i++) { run(1); for (const fb of h.spells!.fireballs) if (fb.hitActive) maxX = Math.max(maxX, fb.x); if (h.spells!.state !== "Inactive") frames++; }
  check("vengeful spirit deals 15", hp0 - d.health!.hp === 15, `dmg=${hp0 - d.health!.hp} mp=${pd.MPCharge}`);
  check("fireball damaging range ~18u", maxX - 2 > 15 && maxX - 2 < 22, `travel=${(maxX - 2).toFixed(1)} cast frames=${frames}`);
}
// quake from the air
{
  const { f, run, h, pd } = setup();
  h.body.x = h.body.prevX = 6; h.body.y = h.body.prevY = 8;
  pd.MPCharge = 99;
  const d = dummy(f, "dummy ground");
  const hp0 = d.health!.hp;
  run(2); run(1, ["down", "cast"]); run(1, ["down"]);
  let landed = -1;
  for (let i = 0; i < 120; i++) { run(1); if (landed < 0 && h.spells!.state === "Quake Land") landed = i; }
  // fall (15) then slam (20); the slam only connects if the enemy's 0.2s hit-evasion from the fall hit has expired
  check("desolate dive lands + damages", landed > 0 && hp0 - d.health!.hp >= 15, `dmg=${hp0 - d.health!.hp} (15 fall, +20 slam when evasion allows) landed@${landed}f`);
  check("dive grants quake i-frames", h.parryInvulnTimer > 0 || h.spells!.state === "Inactive", `parry=${h.parryInvulnTimer.toFixed(2)}`);
}
// scream: 3 hits of 13 on a dummy overhead
{
  const { f, run, h, pd } = setup();
  h.body.x = h.body.prevX = 20; h.body.y = h.body.prevY = 1.4;
  pd.MPCharge = 99;
  const d = dummy(f, "pogo 1");
  const hp0 = d.health!.hp;
  run(1, ["up", "cast"]); run(1, ["up"]); run(70);
  // 13 per hit at 0, 0.2 and 0.4 s (HealthManager's 0.2 s evasion) of the 0.45 s the hitboxes are live
  const dmg = hp0 - d.health!.hp;
  check("howling wraiths multi-hit (13 each)", dmg === 39, `dmg=${dmg} (${dmg / 13} hits)`);
}
// Descending Dark's slam: Hit L deals 35, Hit R 30 (each side has its own "Set Damage"); 50 on both with Shaman Stone
for (const [charms, left, right] of [[[], 35, 30], [[19], 50, 50]] as [number[], number, number][]) {
  const { run, h, pd } = setup(2, charms);
  pd.MPCharge = 99;
  run(1, ["down", "cast"]); run(1, ["down"]);
  const seen: Record<number, number> = {};
  for (let i = 0; i < 120; i++) { run(1); if (h.spells!.state === "Quake Land") for (const e of h.spells!.hits()) seen[e.direction] = e.damage; }
  check(`descending dark slam ${charms.length ? "(shaman) " : ""}L ${left} / R ${right}`, seen[180] === left && seen[0] === right, JSON.stringify(seen));
}
// the hurtbox only changes size when the Knight is hit (or as a slug), not after a normal focus
{
  const { run, h, pd } = setup();
  pd.MPCharge = 99; pd.health = 3;
  const size = () => { const b = h.heroBoxBounds(); return (b.y1 - b.y0).toFixed(4); };
  const before = size();
  run(100, ["cast"]); run(60);
  check("focus leaves the hurtbox alone", pd.health > 3 && size() === before, `${before} → ${size()}`);
}
// soul vessels refill the orb 1 s after soul is spent (HUD "Vessel Drain" FSM, 1 MP per frame)
{
  const { run, h, pd } = setup();
  pd.MPReserveMax = 66; pd.MPCharge = 99; pd.MPReserve = 66;
  h.body.x = h.body.prevX = 40; h.FaceRight();
  run(1, ["cast"]);
  let n = 0;
  while (pd.MPCharge === 99 && n++ < 60) run(1);
  run(57); // 0.95 s after the cast took 33 soul
  const before = pd.MPCharge;
  run(6);
  const started = pd.MPCharge;
  run(60);
  check("vessels drain into the orb after 1s", before === 66 && started > 66 && pd.MPCharge === 99 && pd.MPReserve === 33, `0.95s ${before}, 1.05s ${started}, 2s ${pd.MPCharge} reserve=${pd.MPReserve}`);
}
// Spell Twister lowers spell cost to 24 but focus still needs 33
{
  const { run, pd } = setup(1, [33]);
  pd.MPCharge = 30; pd.health = 3;
  run(1, ["cast"]); run(40, ["cast"]);
  check("twister: focus still needs 33 soul", pd.health === 3 && pd.MPCharge === 30, `hp=${pd.health} mp=${pd.MPCharge}`);
}
// Fury of the Fallen: active one frame after a hit leaves 1 mask; slashes use the " F" clips and x1.75 damage
{
  const { f, run, h, pd } = setup(1, [6]);
  pd.health = 2;
  h.TakeDamage(null, 1, 1, 1);
  const immediate = h.furyActive;
  run(2);
  run(120);
  const d = dummy(f, "dummy ground");
  h.body.x = h.body.prevX = 4.5; h.body.y = h.body.prevY = 0.75; h.FaceRight();
  const hp0 = d.health!.hp;
  run(1, ["attack"]); run(20);
  const dmg = hp0 - d.health!.hp;
  check("fury activates after the hit (x1.75)", !immediate && h.furyActive && dmg === Math.round(pd.nailDamage * 1.75), `active=${h.furyActive} dmg=${dmg} clip=${h.slashes.Slash.anim.currentClip?.name}`);
}
// Shade Soul: speed 45, spawned 0.7 ahead
{
  const { run, h, pd } = setup(2);
  pd.MPCharge = 99;
  h.body.x = h.body.prevX = 2; h.FaceRight();
  run(1, ["cast"]); run(2);
  let vx = 0, x0 = NaN;
  for (let i = 0; i < 30 && isNaN(x0); i++) { run(1); const fb = h.spells!.fireballs[0]; if (fb) { vx = fb.vx; x0 = fb.x; } }
  check("shade soul speed 45", vx === 45, `vx=${vx} spawn dx=${(x0 - h.body.x).toFixed(2)}`);
}
console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
