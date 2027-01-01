// Headless checks of the Knight port: scripted input at a fixed 60 fps, Unity frame order.
// usage: npx tsx tools/sim-test.ts
import { readFileSync } from "node:fs";
import { CoroutineRunner, type Coroutine } from "../src/engine/coroutine";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { FIXED_DT, Layer, polyOverlapsBox, World } from "../src/engine/physics";
import { SpriteLibrary } from "../src/engine/tk2d";
import { Time } from "../src/engine/time";
import { HeroController } from "../src/hero/heroController";
import { CHARMS } from "../src/hero/states";

const anim = JSON.parse(readFileSync("public/extracted/knight/anim.json", "utf8"));
const clips = new Map(Object.entries<any>(anim.clips).map(([name, c]) => [name, { name, ...c }]));
const lib = new SpriteLibrary(anim.ppu, [], anim.frames, clips);

class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0;
  moveY = 0;
  held = new Set<ActionName>();
  constructor() {
    for (const { name: k } of ACTIONS) this.actions[k] = new PlayerAction(k === "up" || k === "down" ? 0.5 : 0.3);
  }
  update() {
    for (const [k, a] of Object.entries(this.actions)) a.commit(this.held.has(k as ActionName) ? 1 : 0);
    const x = (this.held.has("right") ? 1 : 0) - (this.held.has("left") ? 1 : 0);
    const y = (this.held.has("up") ? 1 : 0) - (this.held.has("down") ? 1 : 0);
    const m = Math.hypot(x, y);
    const t = m ? Math.min(1, Math.max(0, (m - 0.15) / 0.8)) / m : 0;
    this.moveX = x * t;
    this.moveY = y * t;
  }
}

/** Same geometry as the training room (src/game/room.ts). */
function buildRoom() {
  const world = new World();
  const t = (x0: number, y0: number, x1: number, y1: number) => world.add({ name: "t", box: { x0, y0, x1, y1 }, layer: Layer.TERRAIN });
  t(-6, -6, 86, 0); t(-6, 0, 0, 40); t(80, 0, 86, 40); t(-6, 34, 86, 40);
  t(10, 4, 16, 4.6); t(19, 8, 23, 8.6); t(10, 12, 14, 12.6);
  t(30, 3, 32, 24); t(36, 0, 38, 20); t(26, 24, 32, 25); t(44, 2.4, 54, 6);
  t(58, 0, 62, 0.25); t(62, 0, 66, 0.5); t(70, 0, 80, 6);
  const dummy = (name: string, cx: number, cy: number) =>
    world.add({ name, box: { x0: cx - 0.5, y0: cy - 0.7, x1: cx + 0.5, y1: cy + 0.7 }, layer: Layer.ENEMIES, isTrigger: true });
  const dummies = [dummy("dummy ground", 6, 0.7), dummy("pogo 1", 20, 3)];
  return { world, spawn: { x: 4, groundY: 0 }, dummies };
}

function setup(charms: number[] = []) {
  const room = buildRoom();
  const input = new FakeInput();
  const co = new CoroutineRunner();
  const events: string[] = [];
  function* freeze(down: number, wait: number, up: number, target: number): Coroutine {
    Time.timeScale = target;
    for (let t = 0; t < down + wait; t += Time.unscaledDeltaTime) yield;
    for (let t = 0; t < up; t += Time.unscaledDeltaTime) yield;
    Time.timeScale = 1;
  }
  const hero = new HeroController({ world: room.world, input: input as any, co, freezeMoment: freeze, sfx: () => {}, loop: () => {}, emit: (e) => events.push(e) }, lib);
  hero.playerData.setCharms(charms);
  hero.spawn(room.spawn.x, room.spawn.groundY, true);
  let acc = 0;
  let frame = 0;
  const DT = 1 / 60;
  const step = () => {
    Time.unscaledDeltaTime = DT;
    const dt = DT * Time.timeScale;
    acc += dt;
    Time.deltaTime = FIXED_DT;
    while (acc >= FIXED_DT) {
      hero.fixedUpdate();
      for (const s of Object.values(hero.slashes)) s.fixedUpdate();
      hero.physicsStep();
      for (const s of Object.values(hero.slashes)) {
        if (!s.polyEnabled) continue;
        for (const d of room.dummies) if (polyOverlapsBox(s.worldPoly(), d.box)) s.onTrigger(d);
      }
      acc -= FIXED_DT;
    }
    Time.deltaTime = dt;
    input.update();
    hero.update(dt);
    hero.animCtrl.update();
    hero.runCoroutines(dt);
    co.tick();
    hero.lateUpdate();
    hero.animCtrl.animator.update(dt);
    for (const s of Object.values(hero.slashes)) s.anim.update(dt);
    frame++;
  };
  const run = (frames: number, held: ActionName[] = [], each?: () => void) => {
    input.held = new Set(held);
    for (let i = 0; i < frames; i++) { step(); each?.(); }
  };
  return { hero, input, run, room, events, frameNo: () => frame };
}

const feetY = (h: HeroController) => h.body.bounds.y0;
const results: string[] = [];
const check = (name: string, ok: boolean, detail: string) => results.push(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(34)} ${detail}`);

// --- idle settles on ground
{
  const { hero, run } = setup();
  run(30);
  check("spawn grounded idle", hero.cState.onGround && hero.hero_state === "idle", `state=${hero.hero_state} feet=${feetY(hero).toFixed(4)}`);
}

// --- run speed
{
  const { hero, run } = setup();
  run(10);
  const x0 = hero.body.x;
  run(60, ["right"]);
  const speed = (hero.body.x - x0) / 1;
  check("run speed ≈ 8.3 u/s", Math.abs(hero.body.vx - 8.3) < 1e-4, `vx=${hero.body.vx.toFixed(3)} dist/s=${speed.toFixed(2)} anim=${hero.animCtrl.animator.currentClip?.name}`);
}
{
  const { hero, run } = setup([CHARMS.sprintmaster]);
  run(10);
  run(30, ["right"]);
  check("sprintmaster speed 10", Math.abs(hero.body.vx - 10) < 1e-4, `vx=${hero.body.vx.toFixed(3)} anim=${hero.animCtrl.animator.currentClip?.name}`);
}

// --- full jump height & air time
for (const [label, holdFrames] of [["full jump", 60], ["tap jump (1 frame)", 1], ["half jump (8 frames)", 8]] as const) {
  const { hero, run } = setup();
  run(10);
  const y0 = feetY(hero);
  let peak = y0, frames = 0, landed = false;
  run(1, ["jump"]);
  for (let i = 0; i < 120 && !landed; i++) {
    run(1, i < holdFrames - 1 ? ["jump"] : []);
    peak = Math.max(peak, feetY(hero));
    frames++;
    if (hero.cState.onGround && i > 2) landed = true;
  }
  check(label, landed, `height=${(peak - y0).toFixed(3)}u airtime=${((frames + 1) / 60).toFixed(3)}s`);
}

// --- double jump
{
  const { hero, run } = setup();
  run(10);
  const y0 = feetY(hero);
  run(1, ["jump"]);
  run(40, ["jump"]);
  run(1, []);
  run(1, ["jump"]);
  let peak = 0;
  run(60, ["jump"], () => (peak = Math.max(peak, feetY(hero))));
  check("double jump", hero.cState.onGround === false || peak > y0 + 4, `peak=${(peak - y0).toFixed(3)}u`);
}

// --- dash distance & duration
{
  const { hero, run } = setup();
  run(10);
  const x0 = hero.body.x;
  let dashFrames = 0;
  run(1, ["dash"]);
  for (let i = 0; i < 60; i++) {
    run(1, []);
    if (hero.cState.dashing) dashFrames++;
  }
  // 13 dash steps + the FinishedDashing step that keeps dash velocity = 14 * 0.4
  const dist = hero.body.x - x0;
  check("ground dash 5.6u", Math.abs(dist - 5.6) < 1e-3, `dist=${dist.toFixed(3)}u dash frames=${dashFrames}`);
}
{
  const { hero, run } = setup();
  run(10);
  run(1, ["dash"]);
  run(40);
  run(1, ["dash"]);
  run(2);
  check("ground re-dash after 0.6s cooldown", hero.cState.dashing, `dashing=${hero.cState.dashing}`);
}

// --- air dash once
{
  const { hero, run } = setup();
  hero.spawn(40, 0, true);
  hero.body.y = 28; // start high in the air so cooldown expires before landing
  run(2);
  run(1, ["dash"]);
  run(45);
  const firstOk = !hero.cState.onGround;
  run(1, ["dash"]);
  run(1);
  check("only one air dash", firstOk && !hero.cState.dashing, `airborne=${firstOk} dashing=${hero.cState.dashing}`);
}

// --- nail: slash hitbox active steps & cooldown
{
  const { hero, run } = setup();
  run(10);
  let active = 0;
  run(1, ["attack"]);
  for (let i = 0; i < 30; i++) run(1, [], () => {});
  // count active fixed steps by re-running with instrumentation
  const t = setup();
  t.run(10);
  let steps = 0;
  const s = t.hero.slashes.Slash;
  const orig = s.fixedUpdate.bind(s);
  s.fixedUpdate = () => { orig(); if (s.polyEnabled) steps++; };
  t.run(1, ["attack"]);
  t.run(40);
  active = steps;
  check("slash poly active 4 physics steps", active === 4, `active steps=${active}`);
}

// --- pogo off a dummy
{
  const { hero, run, room } = setup();
  const target = room.dummies.find((d) => d.name === "pogo 1")!;
  hero.spawn(20, 0, true);
  run(5);
  // jump up past the dummy then down-slash on the way down
  run(1, ["jump"]);
  let bounced = false;
  for (let i = 0; i < 90 && !bounced; i++) {
    const falling = hero.body.vy < 0 && feetY(hero) > target.box.y1 + 0.3;
    run(1, falling ? ["jump", "down", "attack"] : ["jump"]);
    if (hero.cState.bouncing) bounced = true;
  }
  check("pogo bounce", bounced, `vy=${hero.body.vy.toFixed(2)} (BOUNCE_VELOCITY 12)`);
}

// --- wall slide + wall jump in the shaft
{
  const { hero, run } = setup();
  hero.spawn(34, 0, true); // between shaft L (x 30-32, from y 3) and shaft R (x 36-38, to y 20)
  hero.body.y = 16;
  let slid = false;
  for (let i = 0; i < 60 && !slid; i++) {
    run(1, ["right"]);
    slid = hero.cState.wallSliding;
  }
  run(20, ["right"]);
  const slideVy = hero.body.vy;
  run(3, ["right", "jump"]); // 60 fps vs 50 Hz: some frames have no physics step
  // FixedUpdate clamps to WALLSLIDE_SPEED, then the physics step adds one tick of gravity
  const expected = -8 + -60 * 0.79 * FIXED_DT;
  check("wall slide", slid && Math.abs(slideVy - expected) < 1e-3, `slide vy=${slideVy.toFixed(3)} (expect ${expected.toFixed(3)})`);
  check("wall jump kicks off", hero.wallLocked && hero.body.vx < 0, `vx=${hero.body.vx.toFixed(2)} vy=${hero.body.vy.toFixed(2)} wallLocked=${hero.wallLocked}`);
}

// --- hard landing after long fall
{
  const { hero, run } = setup();
  hero.spawn(4, 30, true);
  hero.body.y = 30;
  run(120);
  check("hard landing after >1.1s fall", hero.hero_state === "hard_landing" || hero.debugInfo().hardLanded, `state=${hero.hero_state}`);
}

// --- taking damage: knockback, hit-stop, i-frames
{
  const { hero, run, events } = setup();
  run(10);
  const spike = { name: "spike", box: { x0: 4.4, y0: 0, x1: 5.4, y1: 1 }, layer: Layer.ENEMIES, isTrigger: true, damage: { amount: 1, hazardType: 1 } };
  const hp0 = hero.playerData.health;
  hero.CheckForDamage(spike, 4.9);
  const frozen = Time.timeScale === 0 || hero.cState.recoilFrozen;
  run(30);
  const knocked = hero.body.x < 4;
  hero.CheckForDamage(spike, 4.9);
  const iframes = hero.playerData.health === hp0 - 1;
  run(120);
  hero.CheckForDamage(spike, 4.9);
  check("hit: lose a mask + hit-stop", frozen && events.includes("damaged"), `hp ${hp0}->${hero.playerData.health}`);
  check("hit: knocked away from source", knocked, `x=${hero.body.x.toFixed(2)}`);
  check("i-frames block 2nd hit", iframes, "");
  check("hit again after i-frames (1.3s)", hero.playerData.health === hp0 - 2, `hp=${hero.playerData.health}`);
}
{
  const { hero, run } = setup();
  run(5);
  hero.spawn(40, 0, true);
  hero.body.y = 20;
  run(2);
  run(1, ["dash"]);
  run(2);
  const sd = hero.cState.shadowDashing;
  hero.CheckForDamage({ name: "e", box: { x0: 0, y0: 0, x1: 1, y1: 1 }, layer: Layer.ENEMIES, damage: { amount: 1, hazardType: 1 } }, 41);
  check("shade cloak dash ignores enemy damage", sd && hero.playerData.health === hero.playerData.maxHealth, `shadowDashing=${sd} hp=${hero.playerData.health}`);
}
{
  const { hero, run, events } = setup();
  run(5);
  hero.playerData.health = 1;
  hero.CheckForDamage({ name: "e", box: { x0: 0, y0: 0, x1: 1, y1: 1 }, layer: Layer.ENEMIES, damage: { amount: 1, hazardType: 1 } }, 5);
  run(5);
  check("death at 0 masks", hero.cState.dead && events.includes("death"), `dead=${hero.cState.dead}`);
}

console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
