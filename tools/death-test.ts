// Headless Knight death sequence in Gruz Mother's room: Hero Death FSM, corpses, PlayerDead timing.
// Needs `npm run dev` (assets over HTTP).  usage: npx tsx tools/death-test.ts
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import { Time } from "../src/engine/time";
import { gruzMotherEntry } from "../src/bosses/gruzMother";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";

class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0; moveY = 0; enabled = true;
  bindings = {} as never;
  constructor() { for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(0.3); }
  update() { for (const a of ACTIONS) this.actions[a.name].commit(0); }
}

const knight = await SpriteLibrary.load("/extracted/knight");
const arena = await gruzMotherEntry.build({ audio: null, knight });
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
const fight = new Fight(ctx, arena, new FakeInput() as never, knight, null, defaultLoadout());
let endedAt = -1;
let t = 0;
let result = "";
fight.onEnd = (o) => (result = o.result);
fight.advance(60);
fight.hero.playerData.health = 1;
fight.hero.TakeDamage(null, 0 as never, 1, 1);
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, info = "") => results.push([name, ok, info]);
check("dead + Hero Death active", fight.hero.cState.dead && !!fight.heroDeath, "");
const camX0 = fight.camera.x;
const marks: Record<string, number> = {};
let sawFreeze = false;
for (let i = 0; i < 60 * 6 && endedAt < 0; i++) {
  fight.advance(1);
  t += 1 / 60;
  if (fight.ended && endedAt < 0) endedAt = t;
  if (Time.timeScale === 0) sawFreeze = true;
  const d = fight.heroDeath!.debugState();
  if (d.deathDone && marks.deathDone === undefined) marks.deathDone = t;
  if (d.corpses.some((c) => c.kind === "nail") && marks.nail === undefined) marks.nail = t;
  if (d.corpses.some((c) => c.kind === "head") && marks.head === undefined) marks.head = t;
  if (d.shade && marks.shade === undefined) marks.shade = t;
  if (fight.blanker.alpha > 0 && marks.fade === undefined) marks.fade = t;
  if (fight.blanker.alpha >= 1 && marks.black === undefined) marks.black = t;
}
const d = fight.heroDeath!.debugState();
check("FreezeMoment(0) stopped time", sawFreeze);
check("nail flung after 0.5 s scaled", marks.nail !== undefined, `t=${marks.nail?.toFixed(2)}`);
check("Death clip completes (1.8 s scaled)", marks.deathDone !== undefined, `t=${marks.deathDone?.toFixed(2)}`);
check("head spawned at Facing Check", marks.head !== undefined && Math.abs(marks.head - marks.deathDone) < 0.05, `t=${marks.head?.toFixed(2)}`);
check("Hero Death hidden at End", !d.visible);
check("shade activated at End", !!d.shade && Math.abs(marks.shade - marks.head) < 0.05, `t=${marks.shade?.toFixed(2)}`);
check("soul drained", fight.hero.playerData.MPCharge === 0);
check("camera frozen", Math.abs(fight.camera.x - camX0) < 1e-6 && fight.camera.frozen);
check("fade starts after DEATH_WAIT", marks.fade !== undefined && marks.fade > 2.85, `t=${marks.fade?.toFixed(2)}`);
check("outcome death", result === "death");
check("black before results", marks.black !== undefined && endedAt >= marks.black, `black=${marks.black?.toFixed(2)} end=${endedAt.toFixed(2)}`);
check("results after fade + 0.8 s", endedAt > 0 && endedAt - marks.fade >= 0.79, `end=${endedAt.toFixed(2)}`);
check("corpses came to rest", d.corpses.every((c) => c.y > 0), d.corpses.map((c) => `${c.kind}@(${c.x.toFixed(1)},${c.y.toFixed(1)})${c.stuck ? " stuck" : ""}`).join(" "));
for (const [n, ok, info] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${n.padEnd(38)} ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
