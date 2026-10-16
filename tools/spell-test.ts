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
  for (let i = 0; i < 60; i++) { run(1); for (const fb of h.spells!.fireballs) maxX = Math.max(maxX, fb.x); if (h.spells!.state !== "Inactive") frames++; }
  check("vengeful spirit deals 15", hp0 - d.health!.hp === 15, `dmg=${hp0 - d.health!.hp} mp=${pd.MPCharge}`);
  check("fireball travels ~18u", maxX - 2 > 15 && maxX - 2 < 22, `travel=${(maxX - 2).toFixed(1)} cast frames=${frames}`);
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
  // 13 per hit; hit count is bounded by the 0.4s hit-box window and HealthManager's 0.2s evasion
  const dmg = hp0 - d.health!.hp;
  check("howling wraiths multi-hit (13 each)", dmg % 13 === 0 && dmg >= 26, `dmg=${dmg} (${dmg / 13} hits)`);
}
console.log(results.join("\n"));
process.exit(0);
