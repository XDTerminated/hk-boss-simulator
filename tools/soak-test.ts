// Random play on every boss: random loadout and buttons, seeded, looking for crashes, bodies that leave the room, NaN,
// objects that pile up and fights that stop moving. Not part of test:all (random by nature).
// usage: npm run test:soak [-- --seeds N --from N] [boss id | boss id@level | godhome...]   (godhome: every fight there,
// Attuned and Ascended; without a name those and the bosses' own rooms)
import { spawn } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { registerBosses } from "../src/bosses/index";
import { type BossLevel, BOSSES } from "../src/bosses/registry";
import type { ActionName } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import { Fight } from "../src/game/fight";
import { defaultLoadout, type Loadout } from "../src/game/loadout";
import { loadCharmArt } from "../src/hero/charmAssets";
import { ctx, FakeInput, missingAssets } from "./headless";

const QUIET = /^audio:|prefab not shown: Hit Flash|on Dream Orb Get$/;
/** Off-screen or still on purpose: unhatched flies, Grey Prince's fall through the floor, Soul Master away before his dive, Flukemarm's caged flies, and whoever waits for the Knight to come. */
const PARKED = /^(Initialise|FT Through|Tele Out|Inert)/, WAITING = /Dormant|Sleep|Init(?!ialise)|Ascend Cast/;
const args = process.argv.slice(2), at = args.indexOf("--one");
registerBosses();
if (at >= 0) await one(args[at + 1], Number(args[at + 2]));
else {
  const n = args.indexOf("--seeds"), seeds = n >= 0 ? Number(args.splice(n, 2)[1]) : 2;
  const f = args.indexOf("--from"), first = f >= 0 ? Number(args.splice(f, 2)[1]) : 1;
  const godhome = BOSSES.filter((b) => b.godhome).flatMap((b) => [`${b.id}@0`, `${b.id}@1`]);
  const own = BOSSES.filter((b) => b.godhome !== "only" && b.id !== "training").map((b) => b.id);
  const jobs = (args.length ? args.flatMap((a) => (a === "godhome" ? godhome : [a])) : [...own, ...godhome]).flatMap((id) => Array.from({ length: seeds }, (_, s) => [id, String(first + s)]));
  const tsx = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url)), total = jobs.length;
  let bad = 0;
  await Promise.all(Array.from({ length: Math.max(1, os.cpus().length - 6) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const j = job;
      await new Promise<void>((done) => {
        let out = "";
        const p = spawn(tsx, [fileURLToPath(import.meta.url), "--one", ...j]);
        for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
        p.on("close", (code) => {
          if (code) bad++;
          console.log(out.trim().split("\n").slice(-14).join("\n"));
          done();
        });
      });
    }
  }));
  console.log(bad ? `${bad} of ${total} runs found something` : `all ${total} runs clean`);
  process.exit(bad ? 1 : 0);
}

async function one(name: string, seed: number) {
  const [id, lv] = name.split("@"), level = lv === undefined ? undefined : (Number(lv) as BossLevel);
  let s = seed * 7919 + [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  const random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = random;
  const problems = new Set<string>();
  console.warn = (...a: unknown[]) => void (QUIET.test(a.join(" ")) || problems.add(`warning: ${a.join(" ")}`));
  const pick = (n: number) => Math.floor(random() * n);
  const lo: Loadout = {
    ...defaultLoadout(),
    abilities: { mothwingCloak: true, shadeCloak: pick(2) > 0, mantisClaw: true, monarchWings: pick(3) > 0, crystalHeart: pick(2) > 0, dreamNail: pick(2) > 0, ismasTear: pick(2) > 0 },
    spells: { fireball: pick(3) as 0 | 1 | 2, quake: pick(3) as 0 | 1 | 2, scream: pick(3) as 0 | 1 | 2 },
    nailArts: { cyclone: pick(2) > 0, greatSlash: pick(2) > 0, dashSlash: pick(2) > 0 },
    nailLevel: pick(5) as 0 | 1 | 2 | 3 | 4, masks: 5 + pick(5), soulVessels: pick(4), notches: 11,
    charms: [...new Set(Array.from({ length: 5 }, () => 1 + pick(40)))],
  };
  const handle = new Proxy({}, { get: () => () => {} });
  const audio = new Proxy({}, { get: (_, k) => (k === "then" ? undefined : k === "has" ? () => true : () => handle) }) as never;
  const [knight, spells, art] = await Promise.all([SpriteLibrary.load("/extracted/knight"), SpriteLibrary.load("/extracted/spells"), loadCharmArt(lo.charms)]);
  const arena = await BOSSES.find((b) => b.id === id)!.build({ audio, knight, level });
  const input = new FakeInput(), fight = new Fight(ctx, arena, input as never, knight, audio, lo, spells, null, art);
  const g = (fight.enemies[0] as FsmWorld).graph, hero = fight.hero, pd = hero.playerData, h = hero.body, b = arena.bounds;
  let result = "", t = 0, most = 0, quiet = 0, last = "";
  fight.onEnd = (o) => (result = o.result);
  const until = new Map<ActionName, number>();
  const hold = (a: ActionName, sec: number) => until.set(a, t + sec);
  const mortal = seed % 4 === 0;
  try {
    for (let i = 0; i < 150 * 60 && !result; i++) {
      if (i % 9 === 0) {
        const foes = g.objects.filter((o) => o.health && !o.health.isDead && o.activeInHierarchy), f = foes[pick(foes.length)];
        const r = random();
        if (r < 0.35) {
          const right = f && random() < 0.7 ? f.x > h.x : random() < 0.5;
          until.delete(right ? "left" : "right");
          hold(right ? "right" : "left", 0.1 + random() * 0.8);
        } else if (r < 0.5) hold("jump", 0.05 + random() * 0.4);
        else if (r < 0.7) hold("attack", random() < 0.1 ? 1.6 : 0.05);
        else if (r < 0.78) hold("dash", 0.05);
        else if (r < 0.84) hold(random() < 0.5 ? "up" : "down", 0.3);
        else if (r < 0.9) hold("quickCast", 0.05);
        else if (r < 0.93) hold("cast", 0.05 + random() * 1.5);
        else if (r < 0.95) hold("superDash", 1 + random());
        else if (r < 0.97) hold("dreamNail", 0.5 + random());
      }
      input.held = new Set([...until].filter(([, e]) => e > t).map(([a]) => a));
      fight.advance(1, random() < 0.02 ? 1 / 20 : 1 / 60);
      t += 1 / 60;
      if (!mortal && !fight.ended) {
        pd.health = pd.maxHealth;
        if (i % 300 === 0) hero.AddMPCharge(33);
      }
      if (i > 15 * 60 && i % 40 === 0)
        for (const o of g.objects)
          if (o.health && !o.health.isDead && o.activeInHierarchy && o.meshVisible && o.colliderEnabled && Math.abs(o.y - h.y) < 16) {
            o.sendEvent("TAKE DAMAGE");
            o.health.Hit({ source: { x: o.x - 1, y: o.y }, attackType: 0, circleDirection: false, direction: pick(3) * 90, damageDealt: 25, multiplier: 1, magnitudeMultiplier: 1, ignoreInvulnerable: false } as never);
          }
      if (!Number.isFinite(h.x + h.y + h.vx + h.vy)) throw new Error("the Knight is nowhere");
      if (h.x < b.x0 - 3 || h.x > b.x1 + 3 || h.y < b.y0 - 12 || h.y > b.y1 + 12) throw new Error(`the Knight left the room at ${h.x.toFixed(1)}, ${h.y.toFixed(1)}`);
      if (i % 30) continue;
      for (const o of g.objects) {
        if (!Number.isFinite(o.x + o.y + o.rot)) problems.add(`${o.name} is nowhere`);
        if (o.health && !o.health.isDead && o.activeInHierarchy && o.meshVisible && o.body && !o.body.kinematic && !PARKED.test(o.fsms[0]?.stateName ?? "") && (o.y < b.y0 - 8 || o.x < b.x0 - 8 || o.x > b.x1 + 8))
          problems.add(`${o.name} left the room (${o.fsms.map((f) => f.stateName).join("/")})`);
      }
      most = Math.max(most, g.objects.length);
      const now = g.objects.filter((o) => o.health && o.activeInHierarchy).map((o) => `${o.name}${o.fsms.map((f) => f.stateName)}${o.x.toFixed(1)}${o.y.toFixed(1)}`).join();
      quiet = now && now === last ? quiet + 0.5 : 0;
      last = now;
      if (quiet === 25 && !WAITING.test(now)) problems.add(`nothing moved for 25 s at ${t.toFixed(0)} s: ${now.slice(0, 200)}`);
    }
  } catch (e) {
    problems.add(`crash at ${t.toFixed(1)} s: ${(e as Error).stack?.split("\n").slice(0, 6).join(" | ")}`);
  }
  for (const m of missingAssets) problems.add(`missing file ${m}`);
  if (most > 2500) problems.add(`${most} objects at once`);
  console.log(`${problems.size ? "FAIL" : "ok  "} ${name} #${seed}: ${result || "still going"} at ${t.toFixed(0)} s, up to ${most} objects, charms ${lo.charms.join(",")}`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(problems.size ? 1 : 0);
}
