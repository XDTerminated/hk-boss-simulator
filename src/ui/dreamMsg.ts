// HudCamera/DialogueManager/Dream Msg ("Display" FSM): the thought of an enemy struck with the Dream Nail.
// Next frame → a random line of the "Enemy Dreams" sheet fades in over 0.4 s, and out over 1 s after 4 s.
import { assetUrl } from "../engine/assets";
import type { Fight } from "../game/fight";
import type { Viewport } from "../render/pipeline";
import type { HudSprite } from "./hudHealth";

/** perpetua_tmpro: size 7.2 (0.1 units a point), ascender 95.94 of 117. */
const FONT_SIZE = 0.72;
const ASCENT = (FONT_SIZE * 95.9375) / 117;
const TEXT_TOP = 6.6 - 3.07 + 4.110867 / 2;
/** FadeGroup.fullAlpha of the Backboard. */
const BOARD_ALPHA = 0.7;

let sheet: Record<string, string> = {};

export async function loadDreamText() {
  try {
    const r = await fetch(assetUrl("/extracted/ui/text/EN_Enemy Dreams.json"));
    if (r.ok) sheet = await r.json();
  } catch {
    /* missing export: no message */
  }
}

export class DreamMsg {
  private serial: number;
  private state: "Idle" | "Cancel Existing" | "Display Text" | "Text Down" = "Idle";
  private t = 0;
  private text = "";

  constructor(f: Fight, private board: HudSprite | undefined, private back: HudSprite | undefined) {
    this.serial = f.hero.dreamNail?.message.serial ?? 0;
  }

  private alpha() {
    if (this.state === "Display Text") return Math.min(1, this.t / 0.4);
    if (this.state === "Text Down") return Math.max(0, 1 - this.t);
    return 0;
  }

  draw(ctx: CanvasRenderingContext2D, f: Fight, dt: number, vp: Viewport, ppu: number) {
    this.t += dt;
    const m = f.hero.dreamNail?.message;
    if (m && m.serial !== this.serial) {
      this.serial = m.serial;
      this.state = "Cancel Existing";
      this.text = sheet[`${m.title}_${1 + Math.floor(Math.random() * m.amount)}`] ?? "";
    } else if (this.state === "Cancel Existing") {
      this.state = this.text ? "Display Text" : "Idle";
      this.t = 0;
    } else if (this.state === "Display Text" && this.t >= 4) {
      this.state = "Text Down";
      this.t = 0;
    } else if (this.state === "Text Down" && this.t >= 1) this.state = "Idle";
    const a = this.alpha();
    if (a <= 0) return;
    const cx = vp.x + vp.w / 2, cy = vp.y + vp.h / 2;
    const sprite = (s: HudSprite | undefined, x: number, y: number, sx: number, sy: number, op: GlobalCompositeOperation) => {
      if (!s) return;
      const w = (s.w / s.ppu) * sx * ppu, h = (s.h / s.ppu) * sy * ppu;
      ctx.globalCompositeOperation = op;
      ctx.globalAlpha = a * BOARD_ALPHA;
      ctx.drawImage(s.img, cx + x * ppu - w / 2, cy - y * ppu - h / 2, w, h);
    };
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    sprite(this.back, -0.03, 6.6 - 1.5, 20.218353, 4.152266, "source-over");
    sprite(this.board, -0.27262, 6.6 - 1.466782, 2.776586, 2.459876, "screen");
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = a;
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.font = `${FONT_SIZE * ppu}px Perpetua, serif`;
    ctx.fillText(this.text, cx, cy - (TEXT_TOP - ASCENT) * ppu);
    ctx.restore();
  }
}
