// Headless checks for the Soul Orb HUD state machines (src/ui/hudSoul.ts), the Knight's move effects, enemy geo and
// spell-burnt corpses. Needs `npm run dev`.
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { falseKnightEntry } from "../src/bosses/falseKnight";
import { AttackTypes } from "../src/enemy/healthManager";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import { buildTrainingRoom } from "../src/game/room";
import { loadCharmArt } from "../src/hero/charmAssets";
import { HudSoul } from "../src/ui/hudSoul";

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
const [knight, spells, art, hudLib] = await Promise.all([
  SpriteLibrary.load("/extracted/knight"), SpriteLibrary.load("/extracted/spells"), loadCharmArt([]), SpriteLibrary.load("/extracted/ui/hud/hud_anim"),
]);
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
let failed = 0, passed = 0;
const check = (n: string, ok: boolean, d = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n.padEnd(52)} ${d}`); };
const near = (a: number, b: number, e = 0.002) => Math.abs(a - b) <= e;
const DT = 1 / 60;

function setup(mp: number, reserveMax = 99) {
  const input = new FakeInput();
  const f = new Fight(ctx, buildTrainingRoom(), input as never, knight, null, defaultLoadout(), spells, null, art);
  const h = f.hero, pd = h.playerData;
  f.advance(10);
  pd.MPReserveMax = reserveMax; pd.MPReserve = 0; pd.MPCharge = mp;
  const hud = new HudSoul(hudLib, null, { liquidLib: null, vessels: [], maskRect: { cx: 0, cy: 0, w: 1, h: 1 } }, f);
  const run = (s: number) => { for (let i = 0; i < Math.round(s / DT); i++) hud.update(DT); };
  return { f, h, pd, hud, run, input };
}
const y = (mp: number) => -0.59 + mp * 0.0171;

// opening: vessels at 2.0 / 2.2 / 2.4 s
{
  const { hud, run } = setup(0);
  run(1.95); const a = hud.vessels.filter((v) => v.visible).length;
  run(0.1); const b = hud.vessels.filter((v) => v.visible).length;
  run(0.2); const c = hud.vessels.filter((v) => v.visible).length;
  run(0.2); const d = hud.vessels.filter((v) => v.visible).length;
  check("vessels appear 2.0, 2.2, 2.4 s in", a === 0 && b === 1 && c === 2 && d === 3, [a, b, c, d].join(" "));
}
// gain: at once, flash, eyes from 50, bright from 33
{
  const { h, hud, run } = setup(0);
  run(4);
  check("empty orb shows no liquid", hud.liquidY.value < -5 && near(hud.tint.value, 0.4314));
  h.AddMPCharge(22); hud.update(DT);
  check("a hit's soul shows at once, with a flash", near(hud.liquidY.value, y(22)) && hud.flash.value > 0.5, `y ${hud.liquidY.value.toFixed(3)}, flash ${hud.flash.value.toFixed(2)}`);
  run(0.2);
  check("flash gone after 0.15 s; too little to heal stays dark", hud.flash.value === 0 && near(hud.tint.value, 0.4314));
  h.fx!.log.length = 0;
  h.AddMPCharge(22); run(0.25);
  check("33 soul: bright, Soul Burst on the Knight", near(hud.tint.value, 1) && h.fx!.log.includes("Soul Burst") && hud.eyesAlpha.value === 0, h.fx!.log.join());
  h.fx!.log.length = 0;
  h.AddMPCharge(11); run(0.9);
  check("50 soul: eyes open, no second burst", near(hud.eyesAlpha.value, 1) && near(hud.eyesY.value, 1) && !h.fx!.log.includes("Soul Burst"));
  h.AddMPCharge(44); hud.update(DT);
  check("full orb glows without the gain flash", hud.full && hud.flash.value === 0);
  // a spell: eased over 0.5 s, other events unheard meanwhile
  h.TakeMP(33); run(0.25);
  const mid = hud.liquidY.value;
  check("spending soul eases down over 0.5 s", !hud.full && mid < y(99) && mid > y(66) && hud.state === "MP Lose", `y ${mid.toFixed(3)}`);
  run(0.3);
  check("…to the new level", near(hud.liquidY.value, y(66)) && hud.state === "Idle");
  for (let i = 0; i < 20; i++) { h.TakeMP(1); hud.update(DT); }
  check("focus drains it point by point", near(hud.liquidY.value, y(46)) && hud.state === "Idle");
  run(0.3);
  check("below 50: eyes close", hud.eyesAlpha.value === 0 && near(hud.eyesY.value, 0.4));
  h.SetMPCharge(66); h.fx!.log.length = 0; hud.update(DT);
  check("a cancelled focus gives soul back silently", near(hud.liquidY.value, y(66)) && hud.flash.value === 0);
}
// vessels
{
  const { h, pd, hud, run } = setup(99);
  run(4);
  h.AddMPCharge(20); hud.update(DT);
  const [v1, v2, v3] = hud.vessels;
  const c1 = v1.anim.currentClip?.name, f1 = v1.flash.value;
  h.AddMPCharge(10); hud.update(DT);
  check("first vessel fills by halves; flashes from the second gain", c1 === "V_UpToHalf" && f1 === 0 && v1.anim.currentClip?.name === "V_UpTo3Quarter" && v1.flash.value > 0.5, `${c1}, ${v1.anim.currentClip?.name}`);
  h.AddMPCharge(69); run(1);
  check("all full: last one large, the others small", v3.anim.currentClip?.name === "V_UpToFull" && near(v1.size.value, 0.75) && near(v3.size.value, 1) && near(v2.size.value, 0.75), `${hud.vessels.map((v) => v.size.value.toFixed(2))}`);
  pd.MPReserve = 20; h.soulEvent("MP RESERVE DOWN"); hud.update(DT);
  check("draining: Down clips", v1.anim.currentClip?.name === "V_DownToHalf" && v3.anim.currentClip?.name === "V_DownToEmpty", hud.vessels.map((v) => v.anim.currentClip?.name).join());
}
// move effects
{
  const { f, h, input } = setup(0);
  const log = h.fx!.log;
  const go = (n: number, ...k: ActionName[]) => { input.held = new Set(k); f.advance(n); };
  go(30); log.length = 0; go(12, "jump");
  const j = log.join(); go(60); log.length = 0; go(10, "dash");
  const d = log.join();
  check("jump and dash spawn their effects", j.length > 0 && d.length > 0, `jump: ${j}; dash: ${d}`);
}
// husks: geo by type, a spell burns the corpse
{
  const arena = await falseKnightEntry.build({ audio: null as never, knight });
  const f = new Fight(ctx, arena, new FakeInput() as never, knight, null, defaultLoadout());
  const g = (f.enemies[0] as FsmWorld).graph;
  f.advance(5);
  const count = () => g.objects.filter((o) => o.name === "Geo Small").length;
  const kill = (n: string, type: AttackTypes) => {
    const z = g.findByName(n)!;
    z.health!.Hit({ attackType: type, damageDealt: 99, direction: 0, magnitudeMultiplier: 1, multiplier: 1, source: { x: z.x - 1, y: z.y } } as never);
  };
  const c0 = count();
  kill("Zombie Hornhead", AttackTypes.Nail); const a = count() - c0;
  kill("Zombie Runner", AttackTypes.Spell); const b = count() - c0 - a;
  check("husks drop 4 and 3 geo", a === 4 && b === 3, `${a} ${b}`);
  const plain = g.objects.find((o) => o.name === "Corpse Zombie Basic Five"), burnt = g.objects.find((o) => o.name === "Corpse Zombie Basic One");
  check("a spell leaves a burnt corpse, a nail does not", !!burnt && near(burnt.color[0], 50 / 255) && plain?.color[0] === 1 && burnt.children.some((c) => c.name === "Corpse Flame"));
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
