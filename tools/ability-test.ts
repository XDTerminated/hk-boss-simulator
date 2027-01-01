// Headless checks for Crystal Heart and the Dream Nail (src/hero/superDash.ts, dreamNail.ts). Needs `npm run dev`.
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import { buildTrainingRoom } from "../src/game/room";
import { loadCharmArt } from "../src/hero/charmAssets";
import { CollisionSide } from "../src/hero/heroController";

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
const art = await loadCharmArt([], { dreamNail: true, crystalHeart: true });
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
let failed = 0;
const check = (n: string, ok: boolean, d: string) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n.padEnd(44)} ${d}`); };

function setup(charms: number[] = [], on = true) {
  const input = new FakeInput();
  const lo = defaultLoadout();
  lo.charms = charms;
  lo.abilities.crystalHeart = lo.abilities.dreamNail = on;
  const f = new Fight(ctx, buildTrainingRoom(), input as never, knight, null, lo, spells, null, art);
  const run = (frames: number, held: ActionName[] = []) => { input.held = new Set(held); f.advance(frames); };
  const h = f.hero, sd = h.superDash!, dn = h.dreamNail!;
  const at = (x: number, y = h.body.y) => { h.body.x = h.body.prevX = x; h.body.y = h.body.prevY = y; };
  const clip = () => h.animCtrl.animator.currentClip?.name;
  /** Frames (up to `max`) until the condition holds. */
  const until = (c: () => boolean, max = 300, held: ActionName[] = []) => { let n = 0; while (!c() && n < max) { run(1, held); n++; } return n; };
  run(10);
  return { f, run, h, sd, dn, at, clip, until };
}
const dummy = (f: Fight) => f.enemies.find((e) => e.name === "dummy ground")!;

// ---------------------------------------------------------------- Crystal Heart
{
  const { h, sd, run, at, clip, until } = setup();
  at(40); h.FaceRight();
  const n = until(() => sd.state === "Ground Charged", 200, ["superDash"]);
  check("Charge takes 0.8 s", Math.abs(n - 49) <= 1, `${n} frames`);
  const y = h.body.y, x = h.body.x;
  run(1);
  check("Release launches at 30 u/s", sd.state === "Dashing" && h.body.vx === 30 && h.cState.superDashing && clip() === "SD Dash", `${sd.state} vx ${h.body.vx}`);
  run(1, ["jump"]); run(4);
  check("Not cancelable in the first 0.2 s", sd.state === "Dashing", sd.state);
  run(20);
  check("Flies level", Math.abs(h.body.y - y - 0.01) < 0.02 && Math.abs(h.body.x - x - 30 * (26 / 60)) < 1.3, `dy ${(h.body.y - y).toFixed(3)}, dx ${(h.body.x - x).toFixed(2)}`);
  const x2 = h.body.x;
  run(1, ["jump"]);
  const brake = clip();
  const t = until(() => sd.state === "Inactive");
  check("Jump brakes (0.9 a step, 0.53 s)", brake === "SD Air Brake" && Math.abs(t - 32) <= 2 && h.body.x - x2 > 3 && h.body.x - x2 < 7, `${brake}, ${t} frames, ${(h.body.x - x2).toFixed(2)} units`);
  run(30);
  check("Control and gravity come back", !h.controlReqlinquished && h.cState.onGround && !h.cState.superDashing && h.body.gravityScale > 0, `ground ${h.cState.onGround}`);
}
{
  // the burst is behind him and pushes what it hits away, the other way from his flight
  for (const right of [true, false]) {
    const k = setup();
    k.at(40); right ? k.h.FaceRight() : k.h.FaceLeft(); k.run(3);
    k.until(() => k.sd.state === "Ground Charged", 200, ["superDash"]);
    let dir = -1;
    for (let i = 0; i < 20 && dir < 0; i++) { k.run(1); dir = (k.sd as unknown as { burst: { dir: number } | null }).burst?.dir ?? -1; }
    check(`Burst direction (${right ? "right" : "left"})`, dir === (right ? 180 : 0), `${dir}`);
  }
}
{
  const { h, sd, run, at, until, clip } = setup();
  at(40); h.FaceRight();
  run(25, ["superDash"]); run(1);
  const c = clip(), t = until(() => sd.state === "Inactive");
  check("Early release", c === "SD Charge Ground End" && Math.abs(t - 20) <= 2 && !h.controlReqlinquished, `${c}, ${t} frames`);
}
{
  const no = setup([], false);
  no.run(60, ["superDash"]);
  const sdState = no.sd.state;
  no.run(5); no.run(60, ["dreamNail"]);
  check("Both need the item", sdState === "Inactive" && no.dn.state === "Inactive", `${sdState}, ${no.dn.state}`);
  // into the left shaft wall (x 30) – the tunnel under it starts at y 3, so raise him
  const k = setup();
  k.at(21, 9.5); k.run(30); k.h.FaceRight();
  const n = k.until(() => k.sd.state === "Ground Charged", 200, ["superDash"]);
  k.run(1);
  const m = k.until(() => k.sd.state === "Hit Wall", 60);
  const wx = k.h.body.x, anim = k.clip();
  check("Hits a wall", k.sd.state === "Hit Wall" && anim === "SD Hit Wall" && wx > 29 && wx < 30, `charged after ${n}, hit after ${m}, x ${wx.toFixed(2)}`);
  const y = k.h.body.y;
  k.run(20);
  check("Sticks for 0.5 s", k.h.body.y === y && k.sd.state === "Hit Wall", `dy ${(k.h.body.y - y).toFixed(3)}`);
  k.until(() => k.sd.state === "Inactive"); k.run(2);
  check("Then slides down the wall", k.h.cState.wallSliding && k.h.cState.facingRight && k.h.wallSlidingR, `sliding ${k.h.cState.wallSliding}`);
  // and charges off it the other way
  const c = k.until(() => k.sd.state === "Wall Charged", 200, ["superDash"]);
  const wy = k.h.body.y;
  check("Wall charge holds still", k.sd.state === "Wall Charged" && Math.abs(c - 49) <= 1, `${c} frames`);
  k.run(6);
  check("Flies off the wall", k.h.body.vx === -30 && !k.h.cState.facingRight && Math.abs(k.h.body.y - wy) < 0.02, `vx ${k.h.body.vx}`);
}
{
  // damage: blast and body, each 10, evasion 0.2 s apart
  const { f, h, sd, run, at, until } = setup();
  at(14); h.FaceLeft(); run(3);
  const hp = dummy(f).health!.hp;
  until(() => sd.state === "Ground Charged", 200, ["superDash"]);
  run(60);
  const d = hp - dummy(f).health!.hp;
  check("Deals 10 damage a hit", d >= 10 && d % 10 === 0 && d <= 20, `${d}`);
}
{
  const { h, sd, run, at, until } = setup();
  at(40); h.FaceRight();
  until(() => sd.state === "Ground Charged", 200, ["superDash"]); run(6);
  h.TakeDamage(null, CollisionSide.right, 1, 1);
  run(1);
  check("A hit ends the flight", sd.state === "Inactive" && !h.cState.superDashing && !sd.cameraDash && sd.hits().length <= 1, sd.state);
  run(90);
  check("…and control returns after the recoil", !h.controlReqlinquished && h.cState.onGround && h.body.gravityScale > 0 && !h.cState.wallSliding, `${h.hero_state}`);
}

// ---------------------------------------------------------------- Dream Nail
const X = dummy(setup().f).hurtColliders()[0].box.x0;
{
  const { f, h, dn, run, at, clip, until } = setup();
  at(X - 2.5); h.FaceRight();
  const hp = dummy(f).health!.hp;
  const n = until(() => dn.state === "Slash", 200, ["dreamNail"]);
  check("Swing comes after 1.33 s", Math.abs(n - 82) <= 4 && clip() === "DN Slash", `${n} frames`);
  run(12);
  check("One hit: 33 soul, no damage", h.playerData.MPCharge === 33 && dummy(f).health!.hp === hp, `${h.playerData.MPCharge} soul`);
  check("…and a thought", dn.message.serial === 1 && dn.message.title === "GENERIC" && dn.message.amount === 8, JSON.stringify(dn.message));
  const m = until(() => dn.state === "Inactive");
  check("Ends with its animation", Math.abs(m + 12 - 33) <= 2 && !h.controlReqlinquished, `${m + 12} frames after the swing`);
}
{
  const { h, dn, run, at, until } = setup([30]);
  at(X - 2.5); h.FaceRight();
  const n = until(() => dn.state === "Slash", 200, ["dreamNail"]);
  run(12);
  check("Dream Wielder: no charge, 66 soul", Math.abs(n - 47) <= 4 && h.playerData.MPCharge === 66, `${n} frames, ${h.playerData.MPCharge} soul`);
}
{
  const { h, dn, run, at, clip, until } = setup();
  at(X - 2.5); h.FaceRight();
  run(40, ["dreamNail"]); run(1);
  const c = clip(), n = until(() => dn.state === "Inactive");
  check("Early release", c === "DN Cancel" && n <= 12 && h.playerData.MPCharge === 0, `${c}, ${n} frames`);
}
{
  const { h, dn, at, until, run } = setup();
  at(40); h.FaceRight();
  until(() => dn.state === "Cancelable", 200, ["dreamNail"]);
  run(1, ["attack"]);
  check("Attack cancels the recovery", dn.state === "Inactive" && h.cState.attacking, dn.state);
  const k = setup();
  k.at(40); k.h.FaceRight();
  k.until(() => k.dn.state === "Cancelable", 200, ["dreamNail"]);
  k.run(1, ["dash"]);
  check("So does a dash", k.dn.state === "Inactive" && k.h.cState.dashing, k.dn.state);
  const j = setup();
  j.at(40); j.run(1, ["jump"]); j.run(4, ["jump"]); j.run(3, ["jump", "dreamNail"]);
  check("Ground only", j.dn.state === "Inactive", j.dn.state);
}
{
  const { h, dn, run, at } = setup();
  at(40);
  run(50, ["dreamNail"]);
  h.TakeDamage(null, CollisionSide.right, 1, 1);
  run(90);
  check("A hit interrupts it", dn.state === "Inactive" && !h.controlReqlinquished, dn.state);
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
