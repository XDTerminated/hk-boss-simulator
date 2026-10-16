// Headless Gruz Mother fight driven by the game's FSMs. Needs `npm run dev` (assets over HTTP).
// usage: npx tsx tools/gruz-test.ts
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import { gruzMotherEntry } from "../src/bosses/gruzMother";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import { AttackTypes } from "../src/enemy/healthManager";

class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0; moveY = 0; enabled = true; held = new Set<ActionName>();
  bindings = {} as never;
  constructor() { for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(a.name === "up" || a.name === "down" ? 0.5 : 0.3); }
  update() {
    for (const a of ACTIONS) this.actions[a.name].commit(this.held.has(a.name) ? 1 : 0);
    this.moveX = (this.held.has("right") ? 1 : 0) - (this.held.has("left") ? 1 : 0);
    this.moveY = (this.held.has("up") ? 1 : 0) - (this.held.has("down") ? 1 : 0);
  }
}

const knight = await SpriteLibrary.load("/extracted/knight");
const arena = await gruzMotherEntry.build({ audio: null, knight });
const input = new FakeInput();
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
const fight = new Fight(ctx, arena, input as never, knight, null, defaultLoadout());
let outcome = "";
fight.onEnd = (o) => (outcome = o.result);
const fw = fight.enemies[0] as FsmWorld;
const g = fw.graph;
const gruz = () => g.findByName("Giant Fly");
const st = (go: string, fsm: string) => g.findByName(go)?.fsm(fsm)?.stateName ?? "-";
const log: string[] = [];
let t = 0;
const watch = new Map<string, string>();
const step = (frames: number, held: ActionName[] = []) => {
  input.held = new Set(held);
  for (let i = 0; i < frames; i++) {
    fight.advance(1);
    t += 1 / 60;
    for (const [go, fsm] of [["Giant Fly", "Big Fly Control"], ["Battle Scene", "Battle Control"], ["Battle Gate 1", "BG Control"], ["Corpse Big Fly 1", "corpse"], ["Corpse Big Fly Burster", "burster"], ["Fly", "Bouncer Control"]]) {
      const s = st(go, fsm);
      const k = `${go}/${fsm}`;
      if (watch.get(k) !== s) {
        watch.set(k, s);
        log.push(`${t.toFixed(2).padStart(6)}s  ${k.padEnd(34)} -> ${s}`);
      }
    }
  }
};

const titleEvents: string[] = [];
g.findByName("Area Title")!.nativeVarSetters.push((_f, v, val) => titleEvents.push(`${v}=${val}`));
step(30);
// walk into the throne room (jump the step at x≈83)
fight.hero.body.x = fight.hero.body.prevX = 95;
fight.hero.body.y = fight.hero.body.prevY = 15.4;
step(30);
const sleepState = st("Giant Fly", "Big Fly Control");
// strike her (facing right, she sleeps at x≈99.9)
step(2, ["attack"]);
step(30);
const awake = st("Giant Fly", "Big Fly Control");
const hp0 = gruz()!.health!.hp;
step(60 * 12);
const gates = ["Battle Gate", "Battle Gate 1"].map((n) => `${n}: collider ${g.findByName(n)?.terrainCollider?.enabled}`);
// finish her off
const hm = gruz()!.health!;
let hits = 0;
while (gruz() && !gruz()!.destroyed && hits < 50) {
  hm.Hit({ source: { x: 95, y: 15 }, attackType: AttackTypes.Nail, circleDirection: false, damageDealt: 13, direction: 0, ignoreInvulnerable: false, magnitudeMultiplier: 1, multiplier: 1 });
  hits++;
  step(15);
}
// wait for the burster to release the young
for (let i = 0; i < 60 * 20 && st("Corpse Big Fly Burster", "burster") !== "Spawn Flies 2"; i++) step(1);
step(60 * 2);
const flies = g.objects.filter((o) => /^Fly( \d)?$/.test(o.name));
const flyInfo = flies.map((f) => `${f.name}@(${f.x.toFixed(1)},${f.y.toFixed(1)}) ${f.fsm("Bouncer Control")?.stateName}`);
for (const f of flies) {
  while (f.health && !f.health.isDead) {
    f.health.Hit({ source: { x: f.x - 1, y: f.y }, attackType: AttackTypes.Nail, circleDirection: false, damageDealt: 13, direction: 0, ignoreInvulnerable: false, magnitudeMultiplier: 1, multiplier: 1 });
    step(13);
  }
}
step(60 * 4);

console.log(log.join("\n"));
console.log("\nbefore hit:", sleepState, "| after hit:", awake, "| hp after first hit:", hp0, "| title:", (arena as never as { _fx?: unknown })._fx ?? "");
console.log("area title vars:", titleEvents.join(", "));
console.log("gates during fight:", gates.join(", "));
console.log("hits to kill (13 dmg):", hits);
console.log("flies after burst:", flyInfo.join(" | "));
console.log("battle enemies left:", g.findByName("Battle Scene")?.fsm("Battle Control")?.vars.get("Battle Enemies")?.value);
console.log("gates after:", ["Battle Gate", "Battle Gate 1"].map((n) => `${n}: ${g.findByName(n)?.fsm("BG Control")?.stateName}`).join(", "));
console.log("outcome:", outcome || "(none)", "| hero hp:", fight.hero.playerData.health);
process.exit(0);
