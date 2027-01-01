// Input layer modelled on the InControl setup in HeroActions.cs:
//   left/right StateThreshold 0.3, up/down 0.5, moveVector = TwoAxis(left,right,down,up)
//   with circular dead zone lower 0.15 / upper 0.95. Every other action has threshold 0.
//   InControl's default device profile first: sticks get a circular dead zone 0.2 / 0.9, triggers a linear one.
// State is sampled once per rendered frame (InControlManager updates before Update()).
// Bindings are user-configurable and persisted.

export type ActionName =
  | "left" | "right" | "up" | "down"
  | "jump" | "attack" | "dash" | "cast" | "quickCast" | "superDash" | "dreamNail" | "pause";

export const ACTIONS: { name: ActionName; label: string }[] = [
  { name: "up", label: "Up" },
  { name: "down", label: "Down" },
  { name: "left", label: "Left" },
  { name: "right", label: "Right" },
  { name: "jump", label: "Jump" },
  { name: "attack", label: "Attack" },
  { name: "dash", label: "Dash" },
  { name: "cast", label: "Focus / Cast" },
  { name: "quickCast", label: "Quick Cast" },
  { name: "superDash", label: "Super Dash" },
  { name: "dreamNail", label: "Dream Nail" },
  { name: "pause", label: "Pause" },
];

const THRESHOLD: Partial<Record<ActionName, number>> = { left: 0.3, right: 0.3, up: 0.5, down: 0.5 };

export interface Binding {
  keys: string[];
  /** Standard-mapping gamepad button indices. */
  pad: number[];
}

export type Bindings = Record<ActionName, Binding>;

// Hollow Knight defaults (keyboard + Xbox layout).
export function defaultBindings(): Bindings {
  return {
    up: { keys: ["ArrowUp"], pad: [12] },
    down: { keys: ["ArrowDown"], pad: [13] },
    left: { keys: ["ArrowLeft"], pad: [14] },
    right: { keys: ["ArrowRight"], pad: [15] },
    jump: { keys: ["KeyZ"], pad: [0] },
    attack: { keys: ["KeyX"], pad: [2] },
    dash: { keys: ["KeyC"], pad: [7] },
    cast: { keys: ["KeyA"], pad: [1] },
    quickCast: { keys: ["KeyF"], pad: [5] },
    superDash: { keys: ["KeyS"], pad: [6] },
    dreamNail: { keys: ["KeyD"], pad: [3] },
    pause: { keys: ["Escape"], pad: [9] },
  };
}

const STORAGE_KEY = "hkbt.bindings.v1";

export function loadBindings(): Bindings {
  const d = defaultBindings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Record<string, { keys?: unknown; pad?: unknown } | undefined>;
      for (const a of ACTIONS) {
        const s = saved?.[a.name];
        if (!s || typeof s !== "object") continue;
        d[a.name] = {
          keys: Array.isArray(s.keys) ? s.keys.filter((k): k is string => typeof k === "string") : d[a.name].keys,
          pad: Array.isArray(s.pad) ? s.pad.filter((p): p is number => Number.isInteger(p) && p >= 0 && p < 32) : d[a.name].pad,
        };
      }
    }
  } catch {
    /* storage unavailable */
  }
  return d;
}

export function saveBindings(b: Bindings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(b));
  } catch {
    /* storage unavailable */
  }
}

/** Mouse buttons are bound like keys: "Mouse0" left, "Mouse1" middle, "Mouse2" right, "Mouse3" back, "Mouse4" forward. */
export const mouseCode = (button: number) => `Mouse${button}`;

export function keyLabel(code: string): string {
  const map: Record<string, string> = {
    Mouse0: "Mouse Left", Mouse1: "Mouse Middle", Mouse2: "Mouse Right", Mouse3: "Mouse Back", Mouse4: "Mouse Forward",
    ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Space: "Space", Escape: "Esc",
    ShiftLeft: "L-Shift", ShiftRight: "R-Shift", ControlLeft: "L-Ctrl", ControlRight: "R-Ctrl",
    AltLeft: "L-Alt", AltRight: "R-Alt", Enter: "Enter", Tab: "Tab", Backspace: "Backspace",
  };
  if (map[code]) return map[code];
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return "Num " + code.slice(6);
  return code;
}

const PAD_NAMES = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start", "LS", "RS", "D-Up", "D-Down", "D-Left", "D-Right", "Home"];
export const padLabel = (i: number) => PAD_NAMES[i] ?? `Button ${i}`;

export class PlayerAction {
  value = 0;
  isPressed = false;
  wasPressed = false;
  wasReleased = false;
  constructor(readonly threshold: number) {}
  commit(raw: number) {
    const was = this.isPressed;
    this.value = raw;
    this.isPressed = raw > this.threshold;
    this.wasPressed = this.isPressed && !was;
    this.wasReleased = !this.isPressed && was;
  }
}

function valueFromSides(neg: number, pos: number): number {
  const n = Math.abs(neg), p = Math.abs(pos);
  if (Math.abs(n - p) < 1e-6) return 0;
  return n > p ? -n : p;
}

function circularDeadZone(x: number, y: number, lower: number, upper: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag < 1e-9) return [0, 0];
  const t = Math.min(1, Math.max(0, (mag - lower) / (upper - lower)));
  return [(x / mag) * t, (y / mag) * t];
}

export class Input {
  readonly actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0;
  moveY = 0;
  bindings: Bindings = loadBindings();
  /** When false, game actions read as released (menus open). */
  enabled = true;

  private down = new Set<string>();
  private fresh = new Set<string>(); // pressed since the last sample
  private tapped = new Set<string>(); // pressed and released between two samples

  constructor(target: Window = window) {
    for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(THRESHOLD[a.name] ?? 0);
    target.addEventListener("keydown", (e) => {
      if (this.isBound(e.code) && !(e.target instanceof HTMLInputElement)) e.preventDefault();
      if (!e.repeat) this.press(e.code);
    });
    target.addEventListener("keyup", (e) => {
      this.release(e.code);
    });
    target.addEventListener("blur", () => {
      this.down.clear();
      this.fresh.clear();
    });

    // Mouse buttons. Side buttons (3/4) would navigate the page Back/Forward and right-click opens the
    // context menu, so their default actions are always suppressed while the game is open.
    const isUi = (e: Event) => e.target instanceof Element && !!e.target.closest("#ui button, #ui select, #ui input");
    target.addEventListener("mousedown", (e) => {
      const code = mouseCode(e.button);
      if (e.button >= 3 || (this.enabled && this.isBound(code) && !isUi(e))) e.preventDefault();
      if (!isUi(e)) this.press(code);
    }, true);
    target.addEventListener("mouseup", (e) => {
      const code = mouseCode(e.button);
      if (e.button >= 3) e.preventDefault();
      this.release(code);
    }, true);
    target.addEventListener("auxclick", (e) => {
      if (e.button >= 3 || this.isBound(mouseCode(e.button))) e.preventDefault();
    }, true);
    target.addEventListener("contextmenu", (e) => e.preventDefault());
    // Belt and braces for Back/Forward: keep a history entry to absorb navigation attempts.
    try {
      history.pushState({ hkbt: true }, "", location.href);
      target.addEventListener("popstate", () => history.pushState({ hkbt: true }, "", location.href));
    } catch {
      /* history unavailable */
    }
  }

  private press(code: string) {
    this.down.add(code);
    this.fresh.add(code);
  }

  private release(code: string) {
    // only a press the game hasn't sampled yet is kept for one more sample
    if (this.fresh.has(code)) this.tapped.add(code);
    this.down.delete(code);
  }

  /**
   * Back in the fight from a menu: whatever is physically held reads as held, but not as newly pressed (so a held
   * direction survives a pause, and the button that chose "Resume" doesn't make the Knight jump).
   */
  resume() {
    this.tapped.clear();
    this.update();
    this.update();
  }

  /** Forget held/tapped keys: nothing carries over as a press. */
  reset() {
    this.down.clear();
    this.fresh.clear();
    this.tapped.clear();
    for (const a of ACTIONS) this.actions[a.name].commit(0);
    this.moveX = this.moveY = 0;
  }

  setBindings(b: Bindings) {
    this.bindings = b;
    saveBindings(b);
  }

  isBound(code: string) {
    return Object.values(this.bindings).some((b) => b.keys.includes(code));
  }

  private keyValue(action: ActionName): number {
    for (const code of this.bindings[action].keys) if (this.down.has(code) || this.tapped.has(code)) return 1;
    return 0;
  }

  static pad(): Gamepad | null {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    return Array.from(pads).find((p) => p && p.connected) ?? null;
  }

  /** Right stick up / down (HeroActions rs_up, rs_down; threshold 0.5): look up / down. */
  rsUp = false;
  rsDown = false;

  /** Sample all devices. Call once per rendered frame, before the hero's Update(). */
  update() {
    const pad = Input.pad();
    const raw = {} as Record<ActionName, number>;
    const stick = (i: number): [number, number] => (pad ? circularDeadZone(pad.axes[i] ?? 0, pad.axes[i + 1] ?? 0, 0.2, 0.9) : [0, 0]);
    const [ax, ay] = stick(0);
    const ry = this.enabled ? stick(2)[1] : 0;
    this.rsUp = -ry > 0.5;
    this.rsDown = ry > 0.5;
    for (const a of ACTIONS) {
      const name = a.name;
      let v = this.keyValue(name);
      if (pad) {
        for (const b of this.bindings[name].pad) v = Math.max(v, Math.min(1, ((pad.buttons[b]?.value ?? 0) - 0.2) / 0.7));
        if (name === "left") v = Math.max(v, -ax);
        if (name === "right") v = Math.max(v, ax);
        if (name === "up") v = Math.max(v, -ay);
        if (name === "down") v = Math.max(v, ay);
      }
      raw[name] = this.enabled ? Math.max(0, v) : 0;
      this.actions[name].commit(raw[name]);
    }
    const x = valueFromSides(raw.left, raw.right);
    const y = valueFromSides(raw.down, raw.up);
    [this.moveX, this.moveY] = circularDeadZone(x, y, 0.15, 0.95);
    this.tapped.clear();
    this.fresh.clear();
  }
}
