// Headless run of the bosses in src/bosses/roster.ts, or of every Godhome fight: a simple player walks up to them and swings,
// steady hits come on top, and every fight has to end in a victory. Reads the exported assets from public/.
// usage: npx tsx tools/roster-test.ts [godhome | boss id | boss id@level...]   (the roster without an id; level 0 Attuned,
// 1 Ascended, 2 Radiant; 12 at a time)
import { spawn } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { registerBosses } from "../src/bosses/index";
import { type BossLevel, BOSSES, LEVELS } from "../src/bosses/registry";
import { ROSTER } from "../src/bosses/roster";
import { SpriteLibrary } from "../src/engine/tk2d";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import type { GO } from "../src/fsm/gameObject";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import { ctx, FakeInput, missingAssets } from "./headless";

/** Where the Knight has to walk before the fight starts (the others start where he enters). */
const WALK_TO: Record<string, number> = {
  vengefly_king: 46, soul_warrior: 26, crystal_guardian: 27, enraged_guardian: 30, broken_vessel: 17, lost_kin: 22, collector: 53,
  watcher_knights: 60, uumuu: 50, nosk: 97, winged_nosk: 52, traitor_lord: 39, hornet_sentinel: 28, soul_tyrant: 20, white_defender: 75,
  grey_prince: 20, failed_champion: 46, hive_knight: 79, grimm: 90, hollow_knight: 45, nightmare_king: 80,
};
/** HP per steady hit, every 40 frames, where 40 would skip a part of the fight or take too long. */
const HIT: Record<string, number> = { failed_champion: 20, uumuu: 80, pure_vessel: 60, radiance: 90, absolute_radiance: 90 };
const MAX = 170;

/** Said here only: effects from the prefab file the browser loads, default sound settings, the orb that ends a dream. */
const QUIET = /^audio:|prefab not shown: Hit Flash|on Dream Orb Get$/;

/** Whose own collider is off while smaller ones on his body stand for it. */
const BY_PARTS = /^(Hollow Knight Boss|HK Prime)$/;

const ids = process.argv.slice(2).filter((a) => a !== "--one");
registerBosses();
/** Ascended stands for Radiant too: same rooms and health, and the Knight would never get past the first hit. */
const GODHOME = BOSSES.filter((b) => b.godhome).flatMap((b) => [`${b.id}@0`, `${b.id}@1`]);
if (!process.argv.includes("--one")) await all(ids[0] === "godhome" ? GODHOME : ids.length ? ids : ROSTER.filter((b) => b.godhome !== "only").map((b) => b.id));
else await one(...(ids[0].split("@") as [string, string?]));

async function all(list: string[]) {
  const queue = [...list], failed: string[] = [];
  const tsx = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url));
  await Promise.all(Array.from({ length: Math.min(12, Math.max(1, os.cpus().length - 4)) }, async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const name = id;
      await new Promise<void>((done) => {
        let out = "";
        const p = spawn(tsx, [fileURLToPath(import.meta.url), "--one", name], { stdio: ["ignore", "pipe", "pipe"] });
        for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
        p.on("close", (code) => {
          if (code) failed.push(name);
          console.log(out.trim().split("\n").slice(-12).join("\n"));
          done();
        });
      });
    }
  }));
  console.log(failed.length ? `${failed.length} of ${list.length} failed: ${failed.join(", ")}` : `all ${list.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

async function one(id: string, lv?: string) {
  const level = lv === undefined ? undefined : (Number(lv) as BossLevel);
  const warnings = new Set<string>();
  console.warn = (...a: unknown[]) => void (QUIET.test(a.join(" ")) || warnings.add(a.join(" ")));
  const handle = new Proxy({}, { get: () => () => {} });
  const audio = new Proxy({}, { get: (_, k) => (k === "then" ? undefined : k === "has" ? () => true : () => handle) }) as never;
  const knight = await SpriteLibrary.load("/extracted/knight");
  const arena = await BOSSES.find((b) => b.id === id)!.build({ audio, knight, level });
  const input = new FakeInput();
  const fight = new Fight(ctx, arena, input as never, knight, audio, defaultLoadout());
  const g = (fight.enemies[0] as FsmWorld).graph, hero = fight.hero, pd = hero.playerData, h = hero.body;
  let result = "", t = 0, hurt = 0, most = 0;
  fight.onEnd = (o) => (result = o.result);

  const on = (o: GO) => o.activeInHierarchy && !!o.health && !o.health.isDead && (o.colliderEnabled || BY_PARTS.test(o.name));
  const nearest = () => {
    const chained = g.findByName("Boss Control")?.fsm("Battle Start")?.stateName === "Idle";
    const chains = chained ? g.objects.filter((o) => /^hollow_knight_chain_base/.test(o.name) && !!o.fsm("Control") && o.fsm("Control")!.stateName !== "Chain Break") : [];
    const d = (o: GO) => Math.hypot(o.x - h.x, (o.y - h.y) * 1.5);
    return (chains.length ? chains : g.objects.filter((o) => on(o) && !o.health!.invincible)).sort((a, b) => d(a) - d(b))[0];
  };
  const put = (x: number, y: number) => {
    h.x = h.prevX = x;
    h.y = h.prevY = y;
    h.vy = 0;
  };
  let arrived = WALK_TO[id] === undefined || level !== undefined;
  for (let i = 0; i < MAX * 60 && !result; i++) {
    input.held.clear();
    if (!arrived && t > 1) {
      const d = WALK_TO[id] - h.x;
      if (Math.abs(d) < 0.4) arrived = true;
      else {
        input.held.add(d > 0 ? "right" : "left");
        if (h.vx === 0 && i % 30 < 12) input.held.add("jump");
      }
    } else if (arrived && t > 2) {
      const o = nearest();
      if (o) {
        const dx = o.x - h.x, dy = o.y - h.y;
        if (Math.abs(dx) > 1.8) input.held.add(dx > 0 ? "right" : "left");
        if (Math.abs(dy) > 2) input.held.add(dy > 0 ? "up" : "down");
        if (dy > 2.5 && i % 45 < 20) input.held.add("jump");
        if (Math.hypot(dx, dy * 1.5) < 5 && i % 26 < 4) input.held.add("attack");
      }
    }
    if (t > 2 && t < 2.1) input.held.add("up");
    challenge();
    climb(i);
    const fake = g.findByName("Quake Fake");
    if (fake?.activeInHierarchy && fake.fsm("Quake Fake")?.stateName === "Idle" && i % 60 === 0) put(fake.x, fake.y - 0.5);
    const before = pd.health;
    fight.advance(1);
    t += 1 / 60;
    if (pd.health < before) {
      hurt++;
      most = Math.max(most, before - pd.health);
    }
    if (!fight.ended) pd.health = pd.maxHealth;
    if (t > 12 && i % 40 === 0)
      for (const o of g.objects)
        if (on(o) && o.meshVisible && Math.abs(o.y - h.y) < 16 && !tooSoon(o)) {
          o.sendEvent("TAKE DAMAGE");
          o.health!.Hit({ source: { x: o.x - 1, y: o.y }, attackType: 0, circleDirection: false, direction: [0, 90, 180][(i / 40) % 3], damageDealt: HIT[id] ?? 40, multiplier: 1, magnitudeMultiplier: 1, ignoreInvulnerable: false } as never);
        }
  }

  /** Uumuu is only hurt by jellyfish that blow up beside it: those are left alone until they are there. */
  function tooSoon(o: GO) {
    const u = o.name.startsWith("Jellyfish") && g.findByName("Mega Jellyfish GG");
    return !!u && Math.hypot(o.x - u.x, o.y - u.y) > 5;
  }

  /** The Radiance waits above the platforms he would climb, for Up at her prompt. */
  function challenge() {
    const p = g.findByName("Challenge Prompt Radiant"), s = p?.fsm("Challenge Start")?.stateName ?? "";
    if (!p?.activeInHierarchy || !/^(Idle|In Range)/.test(s) || t < 1) return;
    if (Math.abs(h.x - p.x) > 1 || h.y < p.y - 2) put(p.x, p.y);
    if (s.startsWith("In Range") && hero.cState.onGround) input.held.add("up");
  }

  /** The Radiance's climb and last hit: the player's jumps are left out, he is put on the next platform up. */
  function climb(i: number) {
    if (!/radiance$/.test(id) || hero.cState.hazardDeath) return;
    const b = g.objects.find((o) => /^(Absolute )?Radiance$/.test(o.name) && o.activeInHierarchy), s = b?.fsm("Control")?.stateName ?? "";
    if (!b) return;
    if (b.y - h.y > 14 && i % 70 === 0) {
      const up = arena.world.colliders.filter((c) => c.enabled !== false && !c.isTrigger && c.layer === 8 && c.box.y1 > h.y + 1 && c.box.y1 < h.y + 17 && c.box.x0 > 40 && c.box.x1 < 85)
        .sort((p, q) => q.box.y1 - p.box.y1)[0];
      if (up) put((up.box.x0 + up.box.x1) / 2, up.box.y1 + 1.5);
    }
    if (h.y > 100) {
      input.held.clear();
    }
    if (/First Idle|Knight Idle|Attack Idle/.test(s) && i % 30 < 4) input.held.add("attack");
    if (/Death Ready|Ascend Cast/.test(s) && b.y - h.y < 16) {
      if (i % 20 === 0 && hero.acceptingInput) put(b.x, b.y - 2);
      input.held.add("up");
      if (i % 20 > 1 && i % 20 < 6) input.held.add("attack");
    }
  }

  const doing = (o: GO) => `${o.name} (${o.health!.hp} health) at ${o.x.toFixed(1)}, ${o.y.toFixed(1)}: ${o.fsms.map((f) => `${f.name}=${f.stateName}`).join(", ")}`;
  const problems = [
    ...(result === "victory" ? [] : [`ended with "${result || `nothing after ${MAX} s`}"`, ...g.objects.filter((o) => o.health && o.activeInHierarchy).map(doing)]),
    ...[...missingAssets].map((m) => `missing file ${m}`),
    ...[...warnings].map((w) => `warning: ${w}`),
    ...g.objects.filter((o) => !Number.isFinite(o.x + o.y)).map((o) => `${o.name} is nowhere`),
  ];
  console.log(`${problems.length ? "FAIL" : "PASS"} ${id}${lv === undefined ? "" : ` (${LEVELS[level!]})`}: ${result || "no end"} at ${t.toFixed(1)} s, the Knight was hit ${hurt} times (at most ${most} masks)`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(problems.length ? 1 : 0);
}
