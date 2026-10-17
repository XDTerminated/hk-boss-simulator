// Keyboard / gamepad / mouse navigation for menus, in the spirit of Hollow Knight's UI:
// up/down (and left/right in grids) move the selection, confirm activates, cancel goes back.
import { Input, type Bindings } from "../engine/input";

export interface NavOptions {
  onBack?: () => void;
  /** Number of columns for grid navigation (default: vertical list). */
  columns?: number;
  /** Elements whose left/right should adjust a value instead of moving. */
  wrap?: boolean;
}

type Dir = "up" | "down" | "left" | "right";

/** Items are elements with [data-nav]; activation clicks them; left/right dispatch "navleft"/"navright". */
export class MenuNav {
  private items: HTMLElement[] = [];
  index = 0;
  private disposed = false;

  constructor(private root: HTMLElement, private opts: NavOptions = {}) {
    this.refresh();
    root.addEventListener("mousemove", (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>("[data-nav]");
      if (t && this.items.includes(t)) this.select(this.items.indexOf(t), false);
    });
    NavHub.push(this);
  }

  refresh() {
    this.items = Array.from(this.root.querySelectorAll<HTMLElement>("[data-nav]")).filter((e) => !e.hasAttribute("disabled-nav"));
    if (this.index >= this.items.length) this.index = Math.max(0, this.items.length - 1);
    this.select(this.index, false);
  }

  select(i: number, scroll = true) {
    if (!this.items.length) return;
    this.index = (i + this.items.length) % this.items.length;
    this.items.forEach((el, j) => el.classList.toggle("selected", j === this.index));
    if (scroll) this.items[this.index].scrollIntoView({ block: "nearest" });
  }

  current() {
    return this.items[this.index];
  }

  move(d: Dir) {
    const cur = this.current();
    if (!cur) return;
    if ((d === "left" || d === "right") && cur.dataset.adjust !== undefined) {
      cur.dispatchEvent(new CustomEvent(d === "left" ? "navleft" : "navright"));
      return;
    }
    const cols = this.opts.columns ?? 1;
    if (cols > 1 || cur.dataset.row !== undefined) {
      this.moveSpatial(d);
      return;
    }
    if (d === "up") this.select(this.index - 1);
    if (d === "down") this.select(this.index + 1);
  }

  /** Spatial navigation: pick the nearest item in the pressed direction. */
  private moveSpatial(d: Dir) {
    const cur = this.current().getBoundingClientRect();
    const cx = cur.left + cur.width / 2, cy = cur.top + cur.height / 2;
    let best = -1, bestScore = Infinity;
    this.items.forEach((el, i) => {
      if (i === this.index) return;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const dx = x - cx, dy = y - cy;
      const along = d === "left" ? -dx : d === "right" ? dx : d === "up" ? -dy : dy;
      const across = d === "left" || d === "right" ? Math.abs(dy) : Math.abs(dx);
      if (along <= 4) return;
      const score = along + across * 3;
      if (score < bestScore) { bestScore = score; best = i; }
    });
    if (best >= 0) this.select(best);
  }

  confirm() {
    this.current()?.click();
  }

  back() {
    this.opts.onBack?.();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    NavHub.remove(this);
  }
}

/** Routes device input to the top-most active MenuNav. */
export const NavHub = {
  stack: [] as MenuNav[],
  bindings: null as Bindings | null,
  /** Set while capturing a key for rebinding. */
  capture: null as ((code: string) => void) | null,
  padCapture: null as ((button: number) => void) | null,
  enabled: true,
  /** Swallow the mouseup that follows a captured mousedown (so it doesn't click the menu underneath). */
  swallowMouseUp: false,
  swallowSince: 0,
  private_lastPad: [] as boolean[],
  private_repeat: { dir: "", t: 0 },

  push(n: MenuNav) {
    this.stack.push(n);
  },
  remove(n: MenuNav) {
    this.stack = this.stack.filter((x) => x !== n);
  },
  top(): MenuNav | undefined {
    return this.stack[this.stack.length - 1];
  },

  install(getBindings: () => Bindings) {
    // rebinding: mouse buttons can be captured too
    window.addEventListener("mousedown", (e) => {
      if (!this.capture) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const cb = this.capture;
      this.capture = null;
      this.swallowSince = performance.now();
      cb(`Mouse${e.button}`);
    }, true);
    const swallowing = () => this.swallowMouseUp && performance.now() - this.swallowSince < 1000;
    window.addEventListener("mouseup", (e) => {
      if (swallowing()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener("click", (e) => {
      if (swallowing()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.swallowMouseUp = false;
      }
    }, true);
    window.addEventListener("keydown", (e) => {
      if (this.capture) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const cb = this.capture;
        this.capture = null;
        cb(e.code);
        return;
      }
      const nav = this.top();
      if (!nav || !this.enabled || e.repeat && !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) return;
      const b = getBindings();
      const is = (a: keyof Bindings) => b[a].keys.includes(e.code);
      let handled = true;
      if (e.code === "ArrowUp" || is("up")) nav.move("up");
      else if (e.code === "ArrowDown" || is("down")) nav.move("down");
      else if (e.code === "ArrowLeft" || is("left")) nav.move("left");
      else if (e.code === "ArrowRight" || is("right")) nav.move("right");
      else if (e.code === "Enter" || e.code === "Space" || is("jump")) nav.confirm();
      else if (e.code === "Escape" || e.code === "Backspace" || is("pause")) nav.back();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);

    const poll = () => {
      const pad = Input.pad();
      if (pad) {
        const pressed = pad.buttons.map((b) => b.pressed);
        const edge = (i: number) => pressed[i] && !this.private_lastPad[i];
        if (this.padCapture) {
          const i = pressed.findIndex((p, j) => p && !this.private_lastPad[j]);
          if (i >= 0) {
            const cb = this.padCapture;
            this.padCapture = null;
            cb(i);
          }
        } else {
          const nav = this.top();
          if (nav && this.enabled && !this.capture) {
            if (edge(0)) nav.confirm();
            if (edge(1) || edge(9)) nav.back();
            const ax = pad.axes[0] ?? 0, ay = pad.axes[1] ?? 0;
            let dir = "";
            if (pressed[12] || ay < -0.6) dir = "up";
            else if (pressed[13] || ay > 0.6) dir = "down";
            else if (pressed[14] || ax < -0.6) dir = "left";
            else if (pressed[15] || ax > 0.6) dir = "right";
            const r = this.private_repeat;
            const now = performance.now();
            if (dir && (dir !== r.dir || now > r.t)) {
              nav.move(dir as Dir);
              r.t = now + (dir !== r.dir ? 380 : 110);
            }
            r.dir = dir;
          }
        }
        this.private_lastPad = pressed;
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  },
};
