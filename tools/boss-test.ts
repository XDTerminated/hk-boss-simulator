// Headless run of a boss built with src/bosses/kit.ts, from the start to the victory.
// usage: npx tsx tools/boss-test.ts <hornet|mawlek|lords|moss|soul|dung>
import { SpriteLibrary } from "../src/engine/tk2d";
import { registerBosses } from "../src/bosses/index";
import { BOSSES } from "../src/bosses/registry";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import { ctx, FakeInput } from "./headless";

interface Case { id: string; watch: [string, string][]; near: string[]; startX: number; attackAfter: number; must: [string, string][]; max: number; speeds: [go: string, fsm: string, state: string, unitsPerSecond: number, axis?: "y"][]; /** Another attempt: the object that must appear, a state that must be reached and one that must not. */ refight?: { spawns: string; reaches: [go: string, fsm: string, state: string]; skips: [go: string, fsm: string, state: string] } }
const CASES: Record<string, Case> = {
  hornet: {
    id: "hornet_protector", startX: 30, attackAfter: 20, max: 90, near: ["Hornet Boss 1"],
    watch: [["Hornet Boss 1", "Control"], ["Hornet Boss 1", "Stun Control"], ["Corpse Hornet 1", "Control"]],
    must: [["Corpse Hornet 1/Control", "End"]],
    speeds: [["Hornet Boss 1", "Control", "Run", 8], ["Hornet Boss 1", "Control", "G Dash", 25]],
  },
  mawlek: {
    id: "brooding_mawlek", startX: 66, attackAfter: 14, max: 70, near: ["Mawlek Body"],
    watch: [["Mawlek Body", "Mawlek Control"], ["Battle Scene", "Battle Control"]],
    must: [["Mawlek Body/Mawlek Control", "Wake Roar"], ["Battle Scene/Battle Control", "End"]],
    speeds: [["Mawlek Body", "Mawlek Control", "Idle", 3]],
  },
  lords: {
    id: "mantis_lords", startX: 30.2, attackAfter: 20, max: 100, near: ["Mantis Lord", "Mantis Lord S1", "Mantis Lord S2"],
    watch: [["mantis_lord_opening_floors", "Floor Control"], ["Mantis Battle", "Battle Control"], ["Mantis Lord", "Mantis Lord"], ["Mantis Lord S1", "Mantis Lord"], ["Mantis Lord S2", "Mantis Lord"]],
    must: [["Mantis Lord/Mantis Lord", "Throw"], ["Mantis Battle/Battle Control", "Return 1"], ["Mantis Battle/Battle Control", "Return 2"], ["Mantis Battle/Battle Control", "Bow"], ["Mantis Battle/Battle Control", "Floor + Cage"]],
    speeds: [["Mantis Lord", "Mantis Lord", "Dash Attack", 55]],
  },
  moss: {
    id: "moss_charger", startX: 45, attackAfter: 20, max: 80, near: ["Mega Moss Charger"],
    watch: [["Mega Moss Charger", "Mossy Control"], ["Corpse Mega Moss Charger", "Corpse"], ["Moss Charger Nibbler", "Mossy Control"]],
    must: [["Mega Moss Charger/Mossy Control", "Roar"], ["Corpse Mega Moss Charger/Corpse", "Blow"], ["Moss Charger Nibbler/Mossy Control", "Dig Start"]],
    speeds: [["Mega Moss Charger", "Mossy Control", "Charge", 18], ["Mega Moss Charger", "Mossy Control", "In Air", 21.6]],
  },
  soul: {
    id: "soul_master", startX: 21, attackAfter: 45, max: 150, near: ["Mage Lord", "Mage Lord Phase2"],
    watch: [["Mage Lord", "Mage Lord"], ["Corpse Mage Lord 1", "Corpse"], ["Quake Fake", "Quake Fake"], ["Knight Get Quake Fake", "Get Quake"], ["mage_window", "Break"], ["Mage Lord Phase2", "Mage Lord 2"], ["Corpse Mage Lord 2", "corpse"]],
    must: [["Mage Lord/Mage Lord", "Start Arena"], ["Corpse Mage Lord 1/Corpse", "Fake Quake"], ["Quake Fake/Quake Fake", "Get"], ["mage_window/Break", "Break"], ["Mage Lord Phase2/Mage Lord 2", "Quake Down"], ["Corpse Mage Lord 2/corpse", "Quake Pickup"]],
    speeds: [["Mage Lord", "Mage Lord", "Quake Down", 80, "y"]],
    refight: { spawns: "Corpse Dream Mage Lord 1", reaches: ["Mage Lord Phase2", "Mage Lord 2", "Quake Down"], skips: ["Mage Lord", "Mage Lord", "Start Arena"] },
  },
  dung: {
    id: "dung_defender", startX: 76, attackAfter: 45, max: 150, near: ["Dung Defender"],
    watch: [["Dung Defender", "Dung Defender"], ["Battle Scene", "Battle Scene"]],
    must: [["Dung Defender/Dung Defender", "Throw 1"], ["Dung Defender/Dung Defender", "Diving"], ["Battle Scene/Battle Scene", "End"]],
    speeds: [["Dung Defender", "Dung Defender", "Tunneling R", 15]],
  },
};

const which = process.argv[2], c = CASES[which];
if (!c) throw new Error(`usage: boss-test.ts <${Object.keys(CASES).join("|")}>`);
const warnings: string[] = [];
const warn = console.warn;
console.warn = (...a) => { warnings.push(a.join(" ")); warn(...a); };
registerBosses();
const knight = await SpriteLibrary.load("/extracted/knight");
const arena = await BOSSES.find((b) => b.id === c.id)!.build({ audio: null, knight });
const input = new FakeInput();
const fight = new Fight(ctx, arena, input as never, knight, null, defaultLoadout());
let outcome = "";
fight.onEnd = (o) => (outcome = o.result);
const g = (fight.enemies[0] as FsmWorld).graph, hero = fight.hero, pd = hero.playerData;
/** The object of that name with that FSM (an animated copy can share its name). */
const find = (graph: typeof g, name: string, fsm: string) => graph.objects.find((o) => o.name === name && !o.destroyed && o.fsm(fsm));
const trail = new Map<string, number[]>(), fastest = new Map<string, number>(), matched = new Set<string>();
const seen = new Map<string, number>(), last = new Map<string, string>();
let hitting = false;
let t = 0, failed = 0, heroHits = 0;
const check = (name: string, ok: boolean, info: unknown = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${which}: ${name}${info === "" ? "" : ` (${info})`}`); if (!ok) failed++; };
const frame = () => {
  const before = pd.health;
  fight.advance(1);
  t += 1 / 60;
  if (pd.health < before) heroHits++;
  // distance over 6 frames (exactly 5 physics steps): one stretch must match, and none may be faster until hits push the boss
  for (const [go, fsm, state, want, axis] of c.speeds) {
    const o = find(g, go, fsm), k = `${go}:${state}`;
    if (o?.fsm(fsm)?.stateName !== state) { trail.delete(k); continue; }
    const xs = trail.get(k) ?? [];
    trail.set(k, xs);
    const at = axis ? o.y : o.x;
    xs.push(at);
    if (xs.length <= 6) continue;
    const v = Math.abs(at - xs[xs.length - 7]) / 0.1;
    if (Math.abs(v - want) < want * 0.02) matched.add(k);
    if (!hitting) fastest.set(k, Math.max(fastest.get(k) ?? 0, v));
  }
  for (const [go, fsm] of c.watch) {
    const k = `${go}/${fsm}`, s = find(g, go, fsm)?.fsm(fsm)!.stateName ?? "-";
    if (last.get(k) === s) continue;
    last.set(k, s);
    if (!seen.has(`${k}:${s}`)) seen.set(`${k}:${s}`, t);
    if (process.argv[3] === "-v") console.log(t.toFixed(2).padStart(7), k, "->", s);
  }
};

// The spikes, once the floors over them have opened: an invulnerable Knight is hurt as well, comes back at the marker and can move again
function testSpikes() {
  const spikes = (arena.hazards ?? []).filter((c) => /^Deep Spikes( \(2\))?#/.test(c.name)); // ((1) and (3) lie beside them)
  check("two spike pits", spikes.length === 2, spikes.length);
  for (const [i, s] of spikes.entries()) {
    const health = pd.health;
    hero.body.x = hero.body.prevX = (s.box.x0 + s.box.x1) / 2;
    hero.body.y = hero.body.prevY = (s.box.y0 + s.box.y1) / 2;
    frame();
    frame();
    check(`spikes ${i + 1} take one mask`, pd.health === health - 1, `${health} -> ${pd.health}`);
    check(`spikes ${i + 1} hide the Knight`, hero.cState.hazardDeath);
    for (let k = 0; k < 110; k++) frame();
    const at = arena.hazardRespawn!;
    check(`back at the marker ${i + 1}`, !hero.cState.hazardDeath && Math.abs(hero.body.x - at.x) < 0.01 && hero.cState.onGround, `${hero.body.x.toFixed(2)}, ${hero.body.y.toFixed(2)}`);
    for (let k = 0; k < 60; k++) frame();
    check(`still safe from the Lords ${i + 1}`, hero.cState.invulnerable);
    check(`has control again ${i + 1}`, !hero.disablePause && hero.cState.onGround && pd.health === health - 1);
  }
  pd.health = pd.maxHealth;
  // a down slash just above them bounces the Knight (nail on the spikes, feet still clear)
  const top = spikes[0].box;
  hero.body.x = hero.body.prevX = (top.x0 + top.x1) / 2;
  hero.body.y = hero.body.prevY = top.y1 + 3.5;
  hero.body.vy = 0;
  let tinks = 0, rise = 0;
  const on = arena.hazardTink!;
  arena.hazardTink = (...a) => { tinks++; on.apply(arena, a); };
  input.held.add("down");
  for (let k = 0; k < 40; k++) {
    input.held.delete("attack");
    if (k % 30 === 4) input.held.add("attack");
    frame();
    rise = Math.max(rise, hero.body.vy);
  }
  arena.hazardTink = on;
  input.held.clear();
  check("a down slash bounces off the spikes", tinks > 0 && rise > 5, `${tinks} contacts, up at ${rise.toFixed(1)}`);
  for (let k = 0; k < 200; k++) frame();
  hero.body.x = hero.body.prevX = arena.hazardRespawn!.x;
  hero.body.y = hero.body.prevY = arena.hazardRespawn!.y + 0.3;
  pd.health = pd.maxHealth;
}

// A swing that meets Mawlek's arm mid-swipe (the slash's "Clash Tink" on the arm's nail_clash_tink)
function testParry() {
  const body = g.findByName("Mawlek Body")!, arms = ["Mawlek Arm L", "Mawlek Arm R"].map((n) => g.findByName(n)!);
  const states = new Set<string>();
  let parried = false, hurt = false;
  for (let i = 0; i < 60 * 25 && !parried; i++) {
    input.held.clear();
    const arm = arms.find((a) => /^Swipe/.test(a.fsm("Mawlek Arm Control")!.stateName));
    if (!arm && body.fsm("Mawlek Control")!.stateName === "Idle") {
      hero.body.x = hero.body.prevX = body.x + 4;
      hero.body.y = hero.body.prevY = Math.max(hero.body.y, 5.4);
      input.held.add("left");
    }
    if (arm?.fsm("Mawlek Arm Control")!.stateName === "Swipe" && i % 2) input.held.add("attack");
    const before = pd.health;
    frame();
    for (const a of arms) {
      const s = a.fsm("nail_clash_tink")!.stateName;
      if (!/^(No Box|Pause Frame|Blocked)/.test(s)) continue;
      states.add(s);
      parried = true;
      hurt = pd.health < before;
    }
    pd.health = pd.maxHealth;
  }
  input.held.clear();
  check("the nail parries his arm", parried, [...states].join(", "));
  check("a parry is safe for a moment", parried && !hurt && hero.parryInvulnTimer > 0, hero.parryInvulnTimer);
}

// A dung ball next to the Knight, hit by his nail: it flies off at 18 (its "Nail Hit" FSM) and the Knight recoils
function testDungBall() {
  const live = () => g.objects.filter((o) => /^Dung Ball/.test(o.name) && !o.destroyed && o.activeInHierarchy && o.fsm("Ball Control")?.stateName === "Detect");
  const states = new Set<string>();
  let fastestBall = 0;
  for (let i = 0; i < 60 * 30 && !states.size; i++) {
    input.held.clear();
    const ball = live().find((b) => b.y > 7 && b.y < 11 && b.fsm("Nail Hit")?.stateName === "Detecting");
    if (ball) {
      const side = hero.cState.facingRight ? -1 : 1;
      hero.body.x = hero.body.prevX = Math.min(90, Math.max(62, ball.x + side * 2));
      hero.body.y = hero.body.prevY = ball.y;
      if (i % 2) input.held.add("attack");
    }
    frame();
    const s = ball?.fsm("Nail Hit")?.stateName ?? "";
    if (/^(No Box|Blocked|Pause$)/.test(s)) {
      states.add(s);
      fastestBall = Math.abs(ball!.body!.vx);
    }
    pd.health = pd.maxHealth;
  }
  input.held.clear();
  check("the nail knocks a dung ball away", states.size > 0 && Math.abs(fastestBall - 18) < 0.5, `${[...states].join(", ")} at ${fastestBall.toFixed(1)}`);
}

// Desolate Dive's landing while he digs throws him out of the ground
function testQuakedOut() {
  const d = g.findByName("Dung Defender")!, f = d.fsm("Dung Defender")!;
  for (let i = 0; i < 60 * 40 && !/^Tunneling/.test(f.stateName); i++) { frame(); pd.health = pd.maxHealth; }
  hero.env.emit("quakeCam", true);
  frame();
  hero.env.emit("quakeCam", false);
  for (let i = 0; i < 20; i++) frame();
  check("a dive's landing throws him out", /Stun/.test(f.stateName) && d.y > 8, `${f.stateName} at y ${d.y.toFixed(1)}`);
}

for (let i = 0; i < 60; i++) frame(); // where the game's entrance leaves him
hero.body.x = hero.body.prevX = c.startX;
if (which === "mawlek") hero.body.y = hero.body.prevY = 6; // the middle of the room is one unit higher
/** The spell Soul Master leaves behind hangs above the floor: the Knight jumps into it. */
function touchQuakeFake(graph = g, h = hero) {
  const q = which === "soul" ? graph.findByName("Quake Fake") : null;
  if (!q?.activeInHierarchy || q.fsm("Quake Fake")?.stateName !== "Idle") return;
  h.body.x = h.body.prevX = q.x;
  h.body.y = h.body.prevY = q.y - 0.5;
}
let spikesDone = which !== "lords";
let parryDone = which !== "mawlek";
let ballDone = which !== "dung";
const t0 = t;
while (!outcome && t - t0 < c.max) {
  input.held.clear();
  if (which === "lords" && t - t0 > 1 && t - t0 < 1.1) input.held.add("up");
  frame();
  if (!spikesDone && seen.has("mantis_lord_opening_floors/Floor Control:Retracted")) { // before the first Lord arrives
    spikesDone = true;
    testSpikes();
  }
  if (!parryDone && seen.has("Mawlek Body/Mawlek Control:Idle")) {
    parryDone = true;
    testParry();
  }
  if (!ballDone && seen.has("Dung Defender/Dung Defender:Throw 1")) {
    ballDone = true;
    testDungBall();
    testQuakedOut();
  }
  touchQuakeFake();
  // (the charger waits for a Knight who was knocked past the end of his patrol)
  if (which === "moss" && Math.abs(hero.body.x - c.startX) > 6 && hero.cState.onGround) hero.body.x = hero.body.prevX = c.startX;
  if (!fight.ended) pd.health = pd.maxHealth;
  // from here on his recoil adds to the speeds: hits wait (up to 25 s more) until each has been seen
  hitting ||= t - t0 > c.attackAfter && (c.speeds.every(([go, , state]) => matched.has(`${go}:${state}`)) || t - t0 > c.attackAfter + 25);
  if (hitting && Math.round(t * 60) % 24 === 0)
    for (const n of c.near) {
      const o = g.objects.find((q) => q.name === n && !q.destroyed && q.health);
      if (o?.health && !o.health.isDead && o.activeInHierarchy && o.colliderEnabled && o.meshVisible) {
        o.health.Hit({ source: { x: o.x - 1, y: o.y }, attackType: 0, circleDirection: false, direction: 0, damageDealt: 13, multiplier: 1, magnitudeMultiplier: 1, ignoreInvulnerable: false } as never);
        break; // one at a time: two Lords dying on the same frame would skip a state
      }
    }
}
for (const [k, s] of c.must) check(`${k} reaches ${s}`, seen.has(`${k}:${s}`), seen.get(`${k}:${s}`)?.toFixed(1) ?? "never");
if (which === "hornet") check("she is stunned by the hits", [...seen.keys()].some((k) => /Stun (Start|Air|Land)|Stun/.test(k.split(":")[1])), [...seen.keys()].filter((k) => /Stun/.test(k.split(":")[1])).join(", ") || "never");
for (const [go, , state, want] of c.speeds) {
  const k = `${go}:${state}`, top = fastest.get(k) ?? 0;
  check(`${state} covers ${want} units/s`, matched.has(k) && top < want * 1.02, `fastest before the hits: ${top.toFixed(2)}`);
}
check("the boss hurts a Knight standing still", heroHits > 0, heroHits);
check("victory", outcome === "victory", `${outcome || "none"} at ${t.toFixed(1)}s`);
if (which === "soul") check("the Knight is shown again and falls to the second floor", !hero.hidden && hero.body.y < 13, `y ${hero.body.y.toFixed(1)}`);
if (c.refight) { // another attempt: the game remembers that he was met before
  const again = await BOSSES.find((b) => b.id === c.id)!.build({ audio: null, knight });
  const second = new Fight(ctx, again, input as never, knight, null, defaultLoadout()), g2 = (second.enemies[0] as FsmWorld).graph;
  const { spawns, reaches, skips } = c.refight, at = ([go, fsm, state]: [string, string, string]) => find(g2, go, fsm)?.fsm(fsm)!.stateName === state;
  let spawned = false, reached = false, skipped = true;
  input.held.clear();
  for (let i = 0; i < 60 * 90 && !reached; i++) {
    if (i === 60) second.hero.body.x = second.hero.body.prevX = c.startX;
    second.advance(1);
    second.hero.playerData.health = second.hero.playerData.maxHealth;
    touchQuakeFake(g2, second.hero);
    spawned ||= !!g2.findByName(spawns);
    reached ||= at(reaches);
    if (at(skips)) skipped = false;
    if (i % 24 === 0) for (const n of c.near) {
      const o = g2.objects.find((q) => q.name === n && !q.destroyed && q.health);
      if (o?.health && !o.health.isDead && o.activeInHierarchy && o.colliderEnabled && o.meshVisible) o.health.Hit({ source: { x: o.x - 1, y: o.y }, attackType: 0, circleDirection: false, direction: 0, damageDealt: n === "Mage Lord" ? 13 : 1, multiplier: 1, magnitudeMultiplier: 1, ignoreInvulnerable: false } as never);
    }
  }
  check(`second attempt skips ${skips[2]}`, skipped);
  check(`second attempt spawns ${spawns}`, spawned);
  check(`second attempt reaches ${reaches[2]}`, reached);
}
check("nothing unported", warnings.length === 0, [...new Set(warnings)].join("; ") || "");
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
