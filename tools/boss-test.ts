// Headless run of a boss built with src/bosses/kit.ts, from the start to the victory. Needs `npm run dev` (assets over HTTP).
// usage: npx tsx tools/boss-test.ts <hornet|mawlek|lords>
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import { registerBosses } from "../src/bosses/index";
import { BOSSES } from "../src/bosses/registry";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import type { FsmWorld } from "../src/fsm/fsmWorld";

class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0; moveY = 0; enabled = true; held = new Set<ActionName>();
  bindings = {} as never;
  constructor() { for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(a.name === "up" || a.name === "down" ? 0.5 : 0.3); }
  update() { for (const a of ACTIONS) this.actions[a.name].commit(this.held.has(a.name) ? 1 : 0); }
}

interface Case { id: string; watch: [string, string][]; near: string[]; startX: number; attackAfter: number; must: [string, string][]; max: number }
const CASES: Record<string, Case> = {
  hornet: {
    id: "hornet_protector", startX: 30, attackAfter: 20, max: 90, near: ["Hornet Boss 1"],
    watch: [["Hornet Boss 1", "Control"], ["Hornet Boss 1", "Stun Control"], ["Corpse Hornet 1", "Control"]],
    must: [["Corpse Hornet 1/Control", "End"]],
  },
  mawlek: {
    id: "brooding_mawlek", startX: 66, attackAfter: 14, max: 70, near: ["Mawlek Body"],
    watch: [["Mawlek Body", "Mawlek Control"], ["Battle Scene", "Battle Control"]],
    must: [["Mawlek Body/Mawlek Control", "Wake Roar"], ["Battle Scene/Battle Control", "End"]],
  },
  lords: {
    id: "mantis_lords", startX: 30.2, attackAfter: 20, max: 100, near: ["Mantis Lord", "Mantis Lord S1", "Mantis Lord S2"],
    watch: [["mantis_lord_opening_floors", "Floor Control"], ["Mantis Battle", "Battle Control"], ["Mantis Lord", "Mantis Lord"], ["Mantis Lord S1", "Mantis Lord"], ["Mantis Lord S2", "Mantis Lord"]],
    must: [["Mantis Lord/Mantis Lord", "Throw"], ["Mantis Battle/Battle Control", "Return 1"], ["Mantis Battle/Battle Control", "Return 2"], ["Mantis Battle/Battle Control", "Bow"], ["Mantis Battle/Battle Control", "Floor + Cage"]],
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
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
const fight = new Fight(ctx, arena, input as never, knight, null, defaultLoadout());
let outcome = "";
fight.onEnd = (o) => (outcome = o.result);
const g = (fight.enemies[0] as FsmWorld).graph, hero = fight.hero, pd = hero.playerData;
const seen = new Map<string, number>(), last = new Map<string, string>();
let t = 0, failed = 0, heroHits = 0;
const check = (name: string, ok: boolean, info: unknown = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${which}: ${name}${info === "" ? "" : ` (${info})`}`); if (!ok) failed++; };
const frame = () => {
  const before = pd.health;
  fight.advance(1);
  t += 1 / 60;
  if (pd.health < before) heroHits++;
  for (const [go, fsm] of c.watch) {
    const k = `${go}/${fsm}`, s = g.findByName(go)?.fsm(fsm)?.stateName ?? "-";
    if (last.get(k) === s) continue;
    last.set(k, s);
    if (!seen.has(`${k}:${s}`)) seen.set(`${k}:${s}`, t);
    if (process.argv[3] === "-v") console.log(t.toFixed(2).padStart(7), k, "->", s);
  }
};

// The spikes, once the floors over them have opened: an invulnerable Knight is hurt as well, comes back at the marker and can move again
function testSpikes() {
  const spikes = arena.hazards ?? [];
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
}

for (let i = 0; i < 60; i++) frame(); // where the game's entrance leaves him
hero.body.x = hero.body.prevX = c.startX;
let spikesDone = !arena.hazards;
const t0 = t;
while (!outcome && t - t0 < c.max) {
  input.held.clear();
  if (which === "lords" && t - t0 > 1 && t - t0 < 1.1) input.held.add("up");
  frame();
  if (!spikesDone && seen.has("mantis_lord_opening_floors/Floor Control:Retracted")) { // before the first Lord arrives
    spikesDone = true;
    testSpikes();
  }
  if (!fight.ended) pd.health = pd.maxHealth;
  if (t - t0 > c.attackAfter && Math.round(t * 60) % 24 === 0)
    for (const n of c.near) {
      const o = g.findByName(n);
      if (o?.health && !o.health.isDead && o.activeInHierarchy && o.colliderEnabled && o.meshVisible) {
        o.health.Hit({ source: { x: o.x - 1, y: o.y }, attackType: 0, circleDirection: false, direction: 0, damageDealt: 13, multiplier: 1, magnitudeMultiplier: 1, ignoreInvulnerable: false } as never);
        break; // one at a time: two Lords dying on the same frame would skip a state
      }
    }
}
for (const [k, s] of c.must) check(`${k} reaches ${s}`, seen.has(`${k}:${s}`), seen.get(`${k}:${s}`)?.toFixed(1) ?? "never");
if (which === "hornet") check("she is stunned by the hits", [...seen.keys()].some((k) => /Stun (Start|Air|Land)|Stun/.test(k.split(":")[1])), [...seen.keys()].filter((k) => /Stun/.test(k.split(":")[1])).join(", ") || "never");
check("the boss hurts a Knight standing still", heroHits > 0, heroHits);
check("victory", outcome === "victory", `${outcome || "none"} at ${t.toFixed(1)}s`);
check("nothing unported", warnings.length === 0, [...new Set(warnings)].join("; ") || "");
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
