// Headless checks for the charm effects (src/hero/charms.ts, companions.ts, Shape of Unn). Needs `npm run dev`.
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { Layer } from "../src/engine/physics";
import { SpriteLibrary } from "../src/engine/tk2d";
import { Fight } from "../src/game/fight";
import { COSTS, defaultLoadout } from "../src/game/loadout";
import { buildTrainingRoom } from "../src/game/room";
import { loadCharmArt } from "../src/hero/charmAssets";
import { Fluke, Hatchling, OrbitShield, Weaverling } from "../src/hero/companions";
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
const art = await loadCharmArt(Array.from({ length: 40 }, (_, i) => i + 1));
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
let failed = 0;
const check = (n: string, ok: boolean, d: string) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n.padEnd(44)} ${d}`); };

function setup(charms: number[], nail: 0 | 1 | 2 | 3 | 4 = 1) {
  const input = new FakeInput();
  const lo = defaultLoadout();
  lo.charms = charms;
  lo.nailLevel = nail;
  const f = new Fight(ctx, buildTrainingRoom(), input as never, knight, null, lo, spells, null, art);
  const run = (frames: number, held: ActionName[] = []) => { input.held = new Set(held); f.advance(frames); };
  const h = f.hero, pd = h.playerData, c = h.charms!;
  const at = (x: number, y = h.body.y) => { h.body.x = h.body.prevX = x; h.body.y = h.body.prevY = y; };
  const objs = <T>(k: new (...a: never[]) => T) => c.companions.filter((o) => o instanceof k) as unknown as T[];
  const hurt = (n = 1) => h.TakeDamage(null, CollisionSide.right, n, 1);
  run(10);
  return { f, run, h, pd, c, at, objs, hurt };
}
const D = "dummy ground";
const dummy = (f: Fight) => f.enemies.find((e) => e.name === D)!;
const dx = dummy(setup([]).f).hurtColliders()[0].box;
const beside = dx.x0 - 1.2;
/** Total damage the ground dummy took (it refills below 5000). */
const hpOf = (f: Fight) => dummy(f).health!.hp;

// Kingsoul: 4 soul every 2 s
{
  const { run, pd } = setup([36]);
  run(60 * 10);
  check("Kingsoul", pd.MPCharge === 20, `${pd.MPCharge} soul after 10 s (expect 20)`);
}
// Hiveblood: one mask 10 s after losing it; new damage restarts
{
  const { run, pd, hurt, c } = setup([29]);
  hurt(); run(60 * 9);
  const before = pd.health, phase = c.hive.phase;
  run(60 * 2);
  check("Hiveblood heals one mask", before === 5 && phase === 2 && pd.health === 6, `${before} → ${pd.health}`);
  hurt(); run(60 * 8); hurt(); run(60 * 8);
  const mid = pd.health; run(60 * 20);
  check("Hiveblood restarts, never heals two", mid === 4 && pd.health === 5, `${mid} → ${pd.health}`);
}
// Hiveblood + Joni's Blessing: a lifeblood mask after 20 s
{
  const { run, pd, hurt } = setup([27, 29]);
  const full = pd.healthBlue;
  hurt(); run(60 * 19);
  const a = pd.healthBlue; run(90);
  check("Hiveblood + Joni", a === full - 1 && pd.healthBlue === full, `${full} → ${a} → ${pd.healthBlue}`);
}
// Carefree Melody: never on the first hit; measured chance over many hits
{
  const { c } = setup([40]);
  let first = 0, blocks = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) if (c.tryCarefree()) { blocks++; if (c.tryCarefree()) first++; }
  check("Carefree Melody", first === 0 && blocks / N > 0.15 && blocks / N < 0.35, `${((100 * blocks) / N).toFixed(1)}% of hits, ${first} right after a block`);
}
// Thorns: nail damage in all four directions once the recoil ends; the Knight is held still
{
  const { f, run, h, at, hurt } = setup([12], 4);
  at(beside);
  const hp = hpOf(f);
  hurt();
  let held = 0;
  for (let i = 0; i < 90; i++) { run(1); if (h.animCtrl.animator.currentClip?.name === "Thorn Attack") held++; }
  check("Thorns of Agony", [21, 42].includes(hp - hpOf(f)) && held > 15 && !h.controlReqlinquished, `dmg ${hp - hpOf(f)} (21 a hit, 0.24 s window), ${held} frames`);
}
// Grubberfly: full health only; half nail damage; range; fury beam at one mask
{
  const swing = (charms: number[], health: number | null, nail: 1 | 4 = 4) => {
    const { f, run, h, at, pd } = setup(charms, nail);
    at(dx.x0 - 5.5); h.FaceRight();
    if (health !== null) pd.health = health;
    const hp = hpOf(f);
    run(2, ["attack"]); run(40);
    return hp - hpOf(f);
  };
  check("Grubberfly beam", swing([35], null) === 10, `${swing([35], null)} (Pure Nail 21 × 0.5 = 10)`);
  check("Grubberfly needs full health", swing([35], 3) === 0, `${swing([35], 3)}`);
  check("Grubberfly + Strength", swing([35, 25], null) === 16, `${swing([35, 25], null)} (32 × 0.5)`);
  check("Grubberfly + Fury at 1 mask", swing([35, 6], 1) === 15, `${swing([35, 6], 1)} (10 × 1.5)`);
}
// Focus with Spore Shroom / Defender's Crest / Deep Focus, and Baldur Shell
const focus = (charms: number[]) => {
  const s = setup(charms);
  s.at(beside);
  s.pd.MPCharge = 99; s.pd.health = 3;
  const hp = hpOf(s.f);
  let n = 0;
  while (s.pd.health === 3 && n++ < 200) s.run(1, ["cast"]);
  s.run(60 * 6);
  return { ...s, dealt: hp - hpOf(s.f) };
};
check("Spore Shroom", Math.abs(focus([17]).dealt - 27) <= 1, `${focus([17]).dealt} damage (4.1 s / 0.15 s = 27)`);
{
  const d = focus([17, 10]).dealt;
  check("Spore Shroom + Defender's Crest", d > 38 && d < 75, `${d} damage (cloud ~40 + trail)`);
}
{
  const { f, run, at } = setup([10]);
  at(beside); run(60);
  const hp = hpOf(f); run(600);
  check("Defender's Crest trail", hp - hpOf(f) >= 30 && hp - hpOf(f) <= 50, `${hp - hpOf(f)} in 10 s`);
}
{
  const { run, pd, hurt, h } = setup([5]);
  pd.MPCharge = 99; pd.health = 3;
  const seen: number[] = [];
  for (let i = 0; i < 5; i++) {
    for (let n = 0; n < 200 && !h.cState.focusing; n++) run(1, ["cast"]);
    pd.MPCharge = 99; hurt(); seen.push(pd.blockerHits);
    run(120);
  }
  check("Baldur Shell", seen.join() === "3,2,1,0,0", `blocks left ${seen.join()}`);
}
// Shape of Unn: crawls while focusing at 6 (12 with Quick Focus), lower Hero Box
for (const [charms, v] of [[[28], 6], [[28, 7], 12], [[28, 5, 17], 6]] as [number[], number][]) {
  const { run, h, pd, at } = setup(charms);
  at(20); pd.MPCharge = 99; pd.health = 3;
  run(40, ["cast"]);
  const idle = h.animCtrl.animator.currentClip?.name, x = h.body.x;
  run(15, ["cast", "right"]);
  const box = h.heroBoxBounds();
  const moved = (h.body.x - x) / (15 / 60), clip = h.animCtrl.animator.currentClip?.name;
  for (let i = 0; i < 90 && pd.health === 3; i++) run(1, ["cast", "right"]);
  const healed = pd.health;
  run(60);
  const after = h.heroBoxBounds();
  check(`Shape of Unn ${charms}`, Math.abs(moved - v) < 1 && Math.abs(box.y1 - box.y0 - 0.6125) < 1e-6 && Math.abs(after.y1 - after.y0 - 1.1875) < 1e-6 && healed === 4 && !h.controlReqlinquished,
    `${moved.toFixed(1)} u/s, ${idle} → ${clip}, healed to ${healed}`);
}
// Flukenest
for (const [lv, count, black] of [[1, 9, ""], [2, 16, ""]] as [1 | 2, number, string][]) {
  const { f, run, h, pd, at, objs } = setup([11]);
  pd.fireballLevel = lv; pd.MPCharge = 99;
  at(beside + 0.2); h.FaceRight();
  const hp = hpOf(f);
  let max = 0;
  // where they fly is random: three casts, so that some always land on the dummy
  for (let cast = 0; cast < 3; cast++) {
    at(beside + 0.2); h.FaceRight(); pd.MPCharge = 99;
    run(2, ["quickCast"]);
    for (let i = 0; i < 60; i++) { run(1); max = Math.max(max, objs(Fluke).length); }
    run(240);
  }
  const dealt = hp - hpOf(f);
  check(`Flukenest level ${lv}${black}`, max === count && dealt > 0 && dealt % 4 === 0 && objs(Fluke).length === 0, `${max} flukes, ${dealt} damage in 3 casts (max ${count * 12})`);
}
{
  const { f, run, h, pd, at } = setup([11, 10]);
  pd.MPCharge = 99; at(beside - 0.2); h.FaceRight();
  const hp = hpOf(f);
  run(2, ["quickCast"]); run(60 * 5);
  check("Flukenest + Defender's Crest", hp - hpOf(f) > 15, `${hp - hpOf(f)} damage`);
}
// Spore Shroom's 4.25 s wait: a hit clears the block but not the wait
{
  const s = setup([17]);
  const blocked = () => (s.c as unknown as { sporeBlocked: boolean }).sporeBlocked;
  s.at(40); s.pd.MPCharge = 99; s.pd.health = 3;
  let n = 0;
  while (s.pd.health === 3 && n++ < 200) s.run(1, ["cast"]);
  const first = blocked();
  s.run(5); s.hurt(); s.run(2);
  const cleared = !blocked();
  s.run(60 * 5);
  check("Spore Shroom cooldown", first && cleared && !blocked(), `blocked ${first}, cleared by a hit ${cleared}`);
}
// Carefree Melody costs 3
check("Carefree Melody costs 3 notches", COSTS[40] === 3, `${COSTS[40]}`);
// Hatchlings vanish when the Knight dies
{
  const { run, h, pd, objs, at } = setup([22]);
  at(40); pd.MPCharge = 99;
  run(60 * 10);
  const alive = objs(Hatchling).length;
  pd.health = 1; pd.healthBlue = 0;
  h.cState.invulnerable = false; h.parryInvulnTimer = 0;
  h.TakeDamage(null, CollisionSide.right, 1, 1);
  run(60 * 2);
  check("hatchlings vanish with the Knight", alive > 0 && h.cState.dead && objs(Hatchling).length === 0, `${alive} → ${objs(Hatchling).length}`);
}
// Glowing Womb
{
  const { f, run, pd, at, objs } = setup([22]);
  at(40); pd.MPCharge = 99;
  let max = 0;
  const born = new Set<Hatchling>(); // one that strays into a dummy's range attacks it and is replaced
  const range = f.enemies.map((e) => e.health?.hp ?? 0).join();
  for (let i = 0; i < 60 * 22; i++) { run(1); const o = objs(Hatchling); o.forEach((x) => born.add(x)); max = Math.max(max, o.length); }
  const attacked = f.enemies.map((e) => e.health?.hp ?? 0).join() !== range;
  check("Glowing Womb: at most four, 8 soul each", max === 4 && pd.MPCharge === 99 - 8 * born.size && (born.size === 4 || attacked), `${max} alive, ${born.size} born, ${pd.MPCharge} soul${attacked ? ", a dummy was hit" : ""}`);
  const hp = hpOf(f);
  pd.MPCharge = 0;
  at(beside); run(60 * 6);
  const d = hp - hpOf(f);
  check("Glowing Womb attack", d > 0 && d % 9 === 0, `${d} damage, ${objs(Hatchling).length} left`);
}
// Weaversong
{
  const { f, run, at, objs, pd } = setup([39, 3]);
  run(70); at(beside);
  const hp = hpOf(f);
  run(60 * 20);
  const w = objs(Weaverling), dealt = hp - hpOf(f);
  const inside = w.every((o) => o.body.y > -0.1 && o.body.x > 0 && o.body.x < 80);
  check("Weaversong", w.length === 3 && dealt > 0 && dealt % 3 === 0 && inside && pd.MPCharge > 0, `${w.length} weaverlings, ${dealt} damage and ${pd.MPCharge} soul in 20 s`);
}
// Dreamshield: nail damage, then 2 s off
{
  const { f, run, at, objs } = setup([38], 4);
  at(dx.x0 - 2.6);
  const hp = hpOf(f);
  run(60 * 12);
  const d = hp - hpOf(f);
  check("Dreamshield", objs(OrbitShield).length === 1 && d % 21 === 0 && d >= 42 && d <= 126, `${d} damage in 12 s`);
}
// Dreamshield tells whatever it meets: a Falling Barrel (layer 17 once nailed, 12 before) hears ORBIT SHIELD
{
  const { f, run, at } = setup([38]);
  at(40); run(180); // (clear of the dummies, which break it)
  const heard: string[] = [];
  const owner = { sendEvent: (n: string) => heard.push(`own ${n}`), parent: { sendEvent: (n: string) => heard.push(`parent ${n}`) } };
  const col = { box: { x0: -50, y0: -50, x1: 90, y1: 90 }, layer: Layer.HERO_ATTACK, owner, enabled: true, isTrigger: true };
  dummy(f).shieldColliders = () => [col as never];
  run(5);
  check("Dreamshield sends ORBIT SHIELD", heard.includes("own ORBIT SHIELD") && heard.includes("parent ORBIT SHIELD"), heard.slice(0, 2).join());
}
// Everything at once stays finite and keeps running
{
  const { run, h, pd, hurt } = setup([5, 6, 10, 11, 12, 17, 22, 28, 29, 35, 36, 38, 39, 40]);
  let bad = false;
  const acts: ActionName[] = ["left", "right", "jump", "attack", "cast", "dash", "quickCast", "up", "down"];
  for (let i = 0; i < 400; i++) {
    run(15, acts.filter(() => Math.random() < 0.3));
    pd.MPCharge = Math.max(pd.MPCharge, 50);
    if (i % 20 === 0) { pd.health = Math.max(pd.health, 4); hurt(); }
    if (!Number.isFinite(h.body.x + h.body.y)) bad = true;
  }
  check("all charms, 100 s of random input", !bad && !h.cState.dead, `x ${h.body.x.toFixed(1)} y ${h.body.y.toFixed(1)}`);
}
void Layer;
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
