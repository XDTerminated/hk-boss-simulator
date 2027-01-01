// Headless checks for the Nail Arts port. Needs `npm run dev` (assets over HTTP).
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

type Arts = { cyclone?: boolean; greatSlash?: boolean; dashSlash?: boolean };
function setup(arts: Arts = { cyclone: true, greatSlash: true, dashSlash: true }, charms: number[] = [], nail: 0 | 1 | 2 | 3 | 4 = 1) {
  const input = new FakeInput();
  const lo = defaultLoadout();
  lo.nailArts = { cyclone: false, greatSlash: false, dashSlash: false, ...arts };
  lo.charms = charms;
  lo.nailLevel = nail;
  const f = new Fight(ctx, buildTrainingRoom(), input as never, knight, null, lo, spells);
  const run = (frames: number, held: ActionName[] = []) => { input.held = new Set(held); f.advance(frames); };
  run(10);
  const h = f.hero;
  const at = (x: number, y = h.body.y) => { h.body.x = h.body.prevX = x; h.body.y = h.body.prevY = y; };
  /** Hold attack until charged (plus the swing that the press itself makes). */
  const charge = (held: ActionName[] = []) => { let n = 0; while (!h.nailArts.chargedEffect && n < 200) { run(1, ["attack", ...held]); n++; } return n; };
  return { f, run, h, at, charge, pd: h.playerData };
}
const D = "dummy ground";
const dummy = (f: Fight) => f.enemies.find((e) => e.name === D)!;
const dx = dummy(setup().f).hurtColliders()[0].box;

// charge time: from the end of the swing (0.35 s), 1.35 s or 0.75 s with Nailmaster's Glory
for (const [charms, time] of [[[], 1.35], [[26], 0.75]] as [number[], number][]) {
  const { charge, at } = setup({ greatSlash: true }, charms);
  at(2);
  const t = charge() / 60;
  check(`charge time ${charms.length ? "(Nailmaster's Glory)" : ""}`, Math.abs(t - time - 0.35) < 0.06, `${t.toFixed(3)} s (expect ${(time + 0.35).toFixed(2)})`);
}
// Great Slash: ×2.5 rounded to nearest (even on .5), once; Strength doesn't count; Fury ×1.75
for (const [label, charms, nail, fury, expect] of [
  ["Great Slash, nail 9", [], 1, false, 22], ["Great Slash, Strength ignored", [25], 4, false, 52], ["Great Slash, Fury", [6], 4, true, 92],
] as [string, number[], 0 | 1 | 2 | 3 | 4, boolean, number][]) {
  const { f, run, h, at, charge, pd } = setup({ greatSlash: true }, charms, nail);
  at(2); charge();
  at(dx.x0 - 2.5); h.FaceRight();
  if (fury) h.SetFury(true);
  const d = dummy(f).health!, hp = d.hp, mp = pd.MPCharge;
  let hitAt = -1, frames = 0;
  run(1);
  const first = h.nailArts.state;
  while (h.nailArts.state !== "Inactive" && frames < 120) { if (hitAt < 0 && d.hp < hp) hitAt = frames; run(1); frames++; }
  check(label, first === "G Slash" && hp - d.hp === expect && !h.controlReqlinquished, `dmg ${hp - d.hp} (expect ${expect}), hit ${(hitAt / 60).toFixed(3)} s, total ${(frames / 60).toFixed(2)} s`);
  if (!charms.length) {
    check("Great Slash gives soul", pd.MPCharge > mp, `+${pd.MPCharge - mp}`);
    check("Great Slash timing", Math.abs(frames / 60 - 0.4) < 0.04 && hitAt / 60 > 0.07 && hitAt / 60 < 0.16, `${(frames / 60).toFixed(3)} s (8 frames at 20 fps)`);
  }
}
// Cyclone: 0.45 s, longer with presses, capped at 1.2 s; moves at 6; ×1.25 per hit
{
  const spin = (mash: boolean, charms: number[] = []) => {
    const { f, run, h, at, charge } = setup({ cyclone: true }, charms);
    let mag = -1;
    at(2); charge(["up"]); at((dx.x0 + dx.x1) / 2);
    const d = dummy(f).health!, hp = d.hp;
    let n = 0, on = 0;
    run(1, ["up"]);
    const ok = h.nailArts.cyclone;
    while (h.nailArts.state !== "Inactive" && n < 240) { run(1, mash && n % 6 < 3 ? ["attack"] : []); n++; const hs = h.nailArts.hits(); if (hs.length) { on++; mag = hs[0].magnitude; } }
    return { ok, t: on / 60, dmg: hp - d.hp, h, mag };
  };
  // (the FSM's timers also tick on every state change, so mashing ends a little before 1.2 s of real time)
  const a = spin(false), b = spin(true);
  check("Cyclone Slash: hits for 0.45 s", a.ok && Math.abs(a.t - 0.45) < 0.04, `${a.t.toFixed(3)} s, dmg ${a.dmg}`);
  check("Cyclone Slash: 11 per hit (nail 9)", a.dmg > 0 && a.dmg % 11 === 0 && a.dmg >= 22, `dmg ${a.dmg}`);
  check("Cyclone Slash: mashing extends to the 1.2 s cap", b.t > 1.05 && b.t < 1.22 && b.dmg > a.dmg, `${b.t.toFixed(3)} s, dmg ${b.dmg}`);
  check("Cyclone pushes with magnitude 1", a.mag === 1 && spin(false, [15]).mag === 1, `${a.mag}, Heavy Blow ${spin(false, [15]).mag}`);
  check("control returns after Cyclone", !a.h.controlReqlinquished && !a.h.nailArts.cyclone && a.h.animCtrl.override === null, `state ${a.h.hero_state}`);
  const { run, h, at, charge } = setup({ cyclone: true });
  at(2); charge(); run(1); run(12, ["right"]);
  const x = h.body.x; run(6, ["right"]);
  check("Cyclone moves at 6 u/s", Math.abs((h.body.x - x) / 0.1 - 6) < 1.3, `${((h.body.x - x) / 0.1).toFixed(2)}`);
}
// Dash Slash: released during a dash, starts when the dash ends; a dash keeps the charge
{
  const { f, run, h, at, charge } = setup();
  at(2); charge(); at(dx.x0 - 8); h.FaceRight();
  const d = dummy(f).health!, hp = d.hp;
  run(1, ["attack", "dash"]);
  const kept = h.nailArts.chargedEffect && h.cState.dashing;
  run(1, ["dash"]);
  const ready = h.nailArts.state === "Dash Slash Ready";
  let n = 0, vmax = 0;
  while (h.nailArts.state !== "Dash Slash" && n < 60) { run(1); n++; }
  const x0 = h.body.x;
  while (h.nailArts.state === "Dash Slash" && n < 120) { vmax = Math.max(vmax, h.body.vx); run(1); n++; }
  check("Dash Slash waits for the dash to end", kept && ready, `kept ${kept}, ready ${ready}`);
  check("Dash Slash: 22 damage, slides to a stop", hp - d.hp === 22 && h.body.x - x0 < 2 && vmax <= 15.01 && !h.controlReqlinquished, `dmg ${hp - d.hp}, moved ${(h.body.x - x0).toFixed(2)}, v ${vmax.toFixed(1)}`);
}
// without Dash Slash the release is used up; missing arts fall back to the other
{
  const a = setup({ greatSlash: true });
  a.at(2); a.charge(); a.h.FaceRight(); a.run(1, ["attack", "dash"]); a.run(1, ["dash"]); a.run(40);
  check("no Dash Slash: nothing after the dash", a.h.nailArts.state === "Inactive" && !a.h.controlReqlinquished, a.h.nailArts.state);
  const b = setup({ greatSlash: true });
  b.at(2); b.charge(["up"]); b.run(1, ["up"]);
  const c = setup({ cyclone: true });
  c.at(2); c.charge(); c.run(1);
  const e = setup({ dashSlash: true });
  e.at(2); e.charge(); e.run(1); e.run(2);
  check("missing art falls back", b.h.nailArts.state === "G Slash" && c.h.nailArts.cyclone && e.h.nailArts.state === "Inactive" && !e.h.controlReqlinquished,
    `up → ${b.h.nailArts.state}, neutral → ${c.h.nailArts.state}, dash only → ${e.h.nailArts.state}`);
}
// early release, a hit, and letting go while paused all lose the charge
{
  const a = setup();
  a.at(2); a.run(60, ["attack"]); a.run(3);
  const early = a.h.nailArts.state === "Inactive";
  const hit = (x: ReturnType<typeof setup>) => x.h.TakeDamage(null, 1, 1, 1);
  const b = setup();
  b.at(2); b.charge(); hit(b); b.run(1);
  const noCharge = b.h.nailArts.state === "Inactive" && !b.h.nailArts.chargedEffect;
  const c = setup({ cyclone: true });
  c.at(2); c.charge(); c.run(15); const was = c.h.nailArts.cyclone; hit(c);
  const off = !c.h.nailArts.cyclone && c.h.nailArts.hits().length === 0;
  c.run(90);
  const d = setup();
  d.at(2); d.charge(); d.h.unpaused = true; d.run(2);
  check("early release does nothing", early, a.h.nailArts.state);
  check("a hit drops the charge / stops Cyclone", noCharge && was && off && !c.h.controlReqlinquished && c.h.animCtrl.override === null, `${noCharge} ${was} ${off}`);
  check("released while paused: charge lost", d.h.nailArts.state === "Inactive", d.h.nailArts.state);
  const e = setup({});
  e.at(2); e.run(150, ["attack"]);
  check("no arts owned: no charging", !e.h.cState.nailCharging && !e.h.nailArts.chargedEffect, "");
}
console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
