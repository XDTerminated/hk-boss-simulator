// Engine regressions that need no game assets: npx tsx tools/engine-test.ts
import { Body, layerMask, World } from "../src/engine/physics";
import { Input } from "../src/engine/input";
import { Time } from "../src/engine/time";
import { CameraShake } from "../src/game/cameraShake";

let failed = 0;
const check = (name: string, ok: boolean, info: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${info}`);
};

// ---- a body pressed to a wall falls past a nearly flush ledge corner (Crossroads_04: gate x 85.99989, ledge x 86)
for (const mirror of [1, -1]) {
  const w = new World();
  const box = (x0: number, y0: number, x1: number, y1: number) =>
    w.add({ box: { x0: Math.min(x0 * mirror, x1 * mirror), y0, x1: Math.max(x0 * mirror, x1 * mirror), y1 }, layer: 8, friction: 0.2 } as never);
  box(85.49989, 13, 85.99989, 25.7);
  box(83, 18, 86, 18);
  box(86, 14, 96, 14);
  const b = new Body({ x: 0, y: 0 }, { x: 3, y: 2 }, 0, layerMask(8));
  b.friction = 0.2;
  b.x = 88.5 * mirror; b.y = 20; b.vx = -12.5 * mirror;
  for (let i = 0; i < 200; i++) b.step(w, 0.02);
  check(`falls past the flush corner (${mirror > 0 ? "left" : "right"})`, Math.abs(b.bounds.y0 - 14.01) < 1e-3, b.bounds.y0.toFixed(3));

  // still lands on a ledge it really overlaps
  const c = new Body({ x: 0, y: 0 }, { x: 1, y: 1 }, 0, layerMask(8));
  c.x = 86.45 * mirror; c.y = 20;
  const w2 = new World();
  w2.add({ box: { x0: Math.min(83 * mirror, 86 * mirror), y0: 17, x1: Math.max(83 * mirror, 86 * mirror), y1: 18 }, layer: 8 } as never);
  for (let i = 0; i < 100; i++) c.step(w2, 0.02);
  check(`stands on a ledge by its edge (${mirror > 0 ? "left" : "right"})`, Math.abs(c.bounds.y0 - 18.01) < 1e-3, c.bounds.y0.toFixed(3));
}

// ---- two moving bodies (flies, mass 1, no friction or bounce): head-on they stop each other, a chase shares its speed
{
  const pair = (va: number, vb: number) => {
    const w = new World();
    const mk = (x: number, vx: number) => {
      const b = new Body({ x: 0, y: 0 }, { x: 1, y: 1 }, 0, layerMask(24));
      b.x = x; b.y = 0; b.vx = vx;
      return b;
    };
    const a = mk(0, va), b = mk(3, vb);
    const ca = w.add({ box: a.bounds, layer: 24, body: a } as never), cb = w.add({ box: b.bounds, layer: 24, body: b } as never);
    let overlap = 0;
    for (let i = 0; i < 100; i++) { a.step(w, 0.02); (ca as { box: unknown }).box = a.bounds; b.step(w, 0.02); (cb as { box: unknown }).box = b.bounds; overlap = Math.max(overlap, a.bounds.x1 - b.bounds.x0); }
    return { a, b, overlap };
  };
  const h = pair(5, -5), c = pair(6, 2);
  check("two flies head-on stop each other", Math.abs(h.a.vx) < 1e-6 && Math.abs(h.b.vx) < 1e-6 && h.overlap < 0.02, `${h.a.vx} ${h.b.vx} overlap ${h.overlap.toFixed(3)}`);
  check("a faster fly pushes a slower one: both at the average", Math.abs(c.a.vx - 4) < 1e-6 && Math.abs(c.b.vx - 4) < 1e-6 && c.overlap < 0.2, `${c.a.vx} ${c.b.vx} overlap ${c.overlap.toFixed(3)}`);
}

// ---- input edges
const on: Record<string, ((e: unknown) => void)[]> = {};
let padButtons: { value: number }[] | null = null;
Object.assign(globalThis, { HTMLInputElement: class {}, Element: class {}, history: { pushState() {} }, location: { href: "" } });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads: () => (padButtons ? [{ connected: true, buttons: padButtons, axes: [0, 0] }] : []) } });
const input = new Input({ addEventListener: (n: string, f: (e: unknown) => void) => (on[n] ??= []).push(f) } as never);
const key = (type: string, code: string) => on[type].forEach((f) => f({ code, repeat: false, target: null, preventDefault() {} }));
const { jump, left } = input.actions;
key("keydown", "KeyZ"); input.update(); input.update();
key("keyup", "KeyZ"); input.update();
check("a release registers on the next sample", !jump.isPressed && jump.wasReleased);
key("keydown", "KeyZ"); key("keyup", "KeyZ"); input.update();
check("a tap between two samples still counts", jump.wasPressed);
input.update();
check("…for one sample", !jump.isPressed);
key("keydown", "ArrowLeft"); input.update();
input.enabled = false; input.enabled = true; input.resume();
check("a held direction survives a pause", left.isPressed && !left.wasPressed && input.moveX < 0, input.moveX);
padButtons = Array.from({ length: 17 }, (_, i) => ({ value: i === 0 ? 1 : 0 }));
input.resume(); input.update();
check("the button that chose Resume is not a jump press", jump.isPressed && !jump.wasPressed);

// ---- gamepad: InControl's stick dead zone 0.2–0.9, then each action's own threshold
{
  const pad = { axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false })), connected: true, mapping: "standard" };
  const real = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads: () => [pad] } });
  const inp = new Input(new EventTarget() as unknown as Window);
  const at = (x: number, y = 0, ry = 0) => { pad.axes = [x, y, 0, ry]; inp.update(); return inp; };
  check("stick inside the dead zone does nothing", !at(0.19).actions.right.isPressed && inp.moveX === 0, inp.moveX);
  check("stick at 0.3: below the 0.3 threshold after the dead zone", !at(0.3).actions.right.isPressed);
  check("stick at 0.5 walks", at(0.5).actions.right.isPressed);
  check("right stick looks up and down", at(0, 0, -0.9).rsUp && !inp.rsDown && at(0, 0, 0.9).rsDown && !inp.rsUp);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: real });
}

// ---- CameraShake FSM
const run = (s: CameraShake, seconds: number) => {
  let max = 0;
  for (let i = 0; i < Math.round(seconds * 60); i++) {
    Time.unscaledTime += 1 / 60;
    s.update(1 / 60);
    max = Math.max(max, Math.abs(s.x), Math.abs(s.y));
  }
  return max;
};
const s = new CameraShake();
s.event("AverageShake");
const early = run(s, 0.5), late = run(s, 0.45);
check("AverageShake fades linearly over 1 s", early > 0.08 && early <= 0.15 && late > 0 && late <= 0.075, `${early.toFixed(3)} ${late.toFixed(3)}`);
run(s, 0.1);
check("…and ends", s.x === 0 && s.y === 0);
s.event("BigShake"); s.event("SmallShake");
check("a weaker shake doesn't replace a stronger one", run(s, 0.2) > 0.2);
run(s, 0.85);
check("BigShake lasts 1 s even if restarted by a weaker one", s.x === 0 && s.y === 0);
s.setVar("RumblingMed", true);
const rumble = run(s, 3);
check("rumble holds until switched off", rumble > 0.1 && rumble <= 0.15, rumble.toFixed(3));
s.setVar("RumblingMed", false); run(s, 0.05);
check("…then stops", s.x === 0 && s.y === 0);

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
