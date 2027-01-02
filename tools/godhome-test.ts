// Godhome's difficulties (health, rooms, damage) and swimming with and without Isma's Tear. usage: npx tsx tools/godhome-test.ts
import fs from "node:fs";
import { registerBosses } from "../src/bosses/index";
import { type BossLevel, BOSSES } from "../src/bosses/registry";
import { SpriteLibrary } from "../src/engine/tk2d";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import type { GO } from "../src/fsm/gameObject";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import { ctx, FakeInput } from "./headless";

registerBosses();
const handle = new Proxy({}, { get: () => () => {} });
const audio = new Proxy({}, { get: (_, k) => (k === "then" ? undefined : k === "has" ? () => true : () => handle) }) as never;
const knight = await SpriteLibrary.load("/extracted/knight");
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, info: unknown = "") => void results.push([name, ok, String(info)]);

async function start(id: string, level?: BossLevel, ismasTear = false) {
  const lo = defaultLoadout();
  lo.abilities.ismasTear = ismasTear;
  lo.charms = [];
  const arena = await BOSSES.find((b) => b.id === id)!.build({ audio, knight, level });
  const input = new FakeInput(), fight = new Fight(ctx, arena, input as never, knight, audio, lo);
  const g = (fight.enemies[0] as FsmWorld).graph;
  return { fight, input, g, hero: fight.hero, find: (n: string) => g.objects.find((o) => o.name === n)! };
}
const hp = async (id: string, name: string, level?: BossLevel) => (await start(id, level)).find(name).health!.hp;

// ---- health: what the boss's HealthManager.hpScale says in his Godhome room
for (const [id, name, file] of [["hornet_sentinel", "Hornet Boss 2", "gg_hornet_sentinel"], ["dung_defender", "Dung Defender", "gg_dung_defender"]] as const) {
  const data = JSON.parse(fs.readFileSync(new URL(`../public/extracted/bosses/${file}/objects.json`, import.meta.url), "utf8"));
  type Node = { n: string; c?: Node[]; mb?: Record<string, { hp: number; hpScale: Record<string, number> }[]> };
  const find = (n: Node): Node | undefined => (n.n === name ? n : n.c?.map(find).find(Boolean));
  const hm = data.roots.map(find).find(Boolean).mb.HealthManager[0];
  const at = [await hp(id, name, 0), await hp(id, name, 1), await hp(id, name, 2)];
  check(`${id}: health at each level`, at.every((v, i) => v === (hm.hpScale[`level${i + 1}`] || hm.hp)) && at[1] > at[0], at);
}

// ---- damage: as it is, twice, and everything
for (const level of [undefined, 0, 1, 2] as const) {
  const { fight, hero } = await start("hornet_sentinel", level);
  fight.advance(30);
  const before = hero.playerData.health;
  hero.TakeDamage(null, 0 as never, 1, 1);
  const lost = before - hero.playerData.health;
  check(`a hit at level ${level ?? "-"}`, level === 2 ? hero.cState.dead : lost === (level === 1 ? 2 : 1) && !hero.cState.dead, lost);
}

// ---- the guardians' beam leaves its parent in the first frames and has to outlive that
for (const level of [undefined, 1] as const) {
  const { fight, g } = await start("enraged_guardian", level), beam = g.objects.find((o: GO) => o.name === "Beam" && /Miner/.test(o.parent?.name ?? ""))!;
  fight.advance(60);
  check(`enraged_guardian's beam (${level ?? "own room"})`, !beam.destroyed && !beam.parent);
}

// ---- Soul Warrior with the Knight pressed into a corner: he keeps teleporting (soulWarrior.ts)
for (const level of [undefined, 0, 1] as const) for (const side of ["left", "right"] as const) {
  const { fight, input, hero, find } = await start("soul_warrior", level), boss = find("Mage Knight"), fsm = boss.fsm("Mage Knight")!;
  let still = 0, longest = 0, moves = 0, last = "";
  for (let i = 0; i < 60 * 40 && !fight.ended; i++) {
    const waking = i < 60 * 10;
    input.held.clear();
    input.held.add(waking ? (Math.floor(i / 240) % 2 ? "left" : "right") : side);
    if (waking && i % 50 < 15) input.held.add("jump");
    fight.advance(1);
    hero.playerData.health = 9;
    if (waking) continue;
    still = fsm.stateName === "Cancel Frame" ? still + 1 : 0;
    longest = Math.max(longest, still);
    if (fsm.stateName !== last && /^(Side Tele|Up Tele|Dash|Shoot)$/.test(last = fsm.stateName)) moves++;
  }
  check(`soul_warrior (${level ?? "own room"}) with the Knight in the ${side} corner`, moves >= 5 && longest <= 10, `${moves} moves, ${longest} frames of cancels`);
}

// ---- acid and water
async function swim(id: string, x: number, y: number, tear: boolean) {
  const r = await start(id, undefined, tear), b = r.hero.body;
  r.fight.advance(30);
  [b.x, b.y, b.prevX, b.prevY, b.vx, b.vy] = [x, y, x, y, 0, 0];
  for (let i = 0; i < 90 && !r.hero.cState.hazardDeath && r.hero.animCtrl.animator.currentClip?.name !== "Surface InToIdle"; i++) r.fight.advance(1);
  return r;
}
{
  const { hero } = await swim("uumuu", 50, 108, false);
  check("acid without Isma's Tear", hero.cState.hazardDeath);
}
{
  const { fight, input, hero, find } = await swim("uumuu", 50, 108, true), b = hero.body, region = find("Surface Water Region"), full = hero.playerData.health;
  const surface = region.y + Number(region.fsm("Surface Water Region")!.vars.get("Hero Offset")!.value);
  check("acid with Isma's Tear: afloat at the surface", !hero.cState.hazardDeath && Math.abs(b.y - surface) < 0.01 && b.vy === 0, b.y);
  input.held.add("right");
  fight.advance(3);
  const x = b.x;
  fight.advance(6);
  check("swims at 5 units/s", Math.abs(b.x - x - 0.5) < 0.11 && hero.playerData.health === full, b.x - x);
  input.held.clear();
  fight.advance(6);
  input.held.add("jump");
  fight.advance(12);
  check("jumps out", b.y > surface + 1.5 && hero.acceptingInput, b.y);
}
{
  const { hero, fight } = await swim("flukemarm", 41, 9, false);
  check("plain water needs no Tear", !hero.cState.hazardDeath && hero.playerData.health === hero.playerData.maxHealth && hero.body.vy === 0, hero.body.y);
  hero.TakeDamage(null, 2 as never, 1, 1);
  fight.advance(120);
  check("hit in the water: swims again", /^Surface/.test(hero.animCtrl.animator.currentClip?.name ?? "") && !hero.cState.hazardDeath, hero.animCtrl.animator.currentClip?.name);
}

for (const [n, ok, info] of results) console.log(`${ok ? "PASS" : "FAIL"} ${n}${info ? ` (${info})` : ""}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
