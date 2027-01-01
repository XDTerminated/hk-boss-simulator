// HudCamera/…/Hud Canvas/Geo Counter: GeoCounter.cs with its "Geo Sprite" FSM and the two text faders.
// Text is a Unity TextMesh (Trajan Pro Bold, size 45 at scale 0.1527, anchored middle left).
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { Fight } from "../game/fight";

const ROLLER_START_PAUSE = 1.5;
const DIGIT_CHANGE_TIME = 0.025;
/** World size of an em: font size 45 × character size 1 × 0.1 × scale 0.1527. */
const EM = 45 * 0.1 * 0.1527;
/** TrajanPro-Bold: line spacing 19.2 and ascent 12 at size 16, so the baseline of a vertically centred line: */
const BASELINE = (19.2 / 2 - 12) / 16;

interface Layout { sprite: [number, number]; text: [number, number] }

export class GeoCounter {
  private current: number;
  private serial: number;
  private addCounter = 0;
  private rollerState: 0 | 1 | 2 = 0;
  private changePerTick = 1;
  private startTimer = 0;
  private digitTimer = 0;
  private toZero = false;
  private zeroed = false;
  private addAlpha = 0;
  private textAlpha = 0;
  private sprite: "Idle" | "Get" | "Lose" | "Shatter" | "Gone" = "Gone";
  /** Geo Sprite "Load Anim Pause" (4 s), then "Coin Appear". */
  private load: number | null = 4;
  private readonly anim: SpriteAnimator;

  constructor(lib: SpriteLibrary, private at: Layout, f: Fight) {
    this.current = f.hero.playerData.geo;
    this.serial = f.hero.geoEvents.serial;
    this.anim = new SpriteAnimator(lib, "Coin Idle");
  }

  private addGeo(f: Fight, amount: number) {
    if (this.rollerState === 2) {
      this.idle();
      this.current = f.hero.playerData.geo; // already holds the new amount, as in the game: it overshoots until the roller ends
    }
    this.addCounter = this.rollerState === 1 ? this.addCounter + amount : amount;
    this.rollerState = 1;
    this.startTimer = ROLLER_START_PAUSE;
    this.changePerTick = Math.max(1, Math.trunc(this.addCounter * DIGIT_CHANGE_TIME * 1.75));
  }

  private idle() {
    if (this.sprite !== "Get") return;
    this.sprite = "Idle";
    this.anim.play("Coin Get");
  }

  private shatter() {
    this.sprite = "Shatter";
    this.anim.playFromFrame("Coin Break", 0);
  }

  private update(f: Fight, dt: number) {
    const ev = f.hero.geoEvents;
    if (ev.serial !== this.serial) {
      this.serial = ev.serial;
      this.addGeo(f, ev.pending);
      ev.pending = 0;
    }
    if (ev.toZero && !this.zeroed) {
      this.zeroed = true;
      if (this.current === 0) this.shatter();
      else {
        this.changePerTick = Math.min(-1, -Math.trunc(this.current * DIGIT_CHANGE_TIME * 1.75));
        this.sprite = "Lose";
        this.anim.play("Coin Idle");
        this.toZero = true;
      }
      this.rollerState = 0;
    }
    if (this.toZero) {
      if (this.digitTimer < 0) {
        this.current += this.changePerTick;
        if (this.current <= 0) {
          this.current = 0;
          this.toZero = false;
          this.shatter();
        }
        this.digitTimer += DIGIT_CHANGE_TIME;
      } else this.digitTimer -= dt;
    } else if (!this.zeroed) {
      if (this.rollerState === 1) {
        if (this.startTimer > 0) this.startTimer -= dt;
        else this.rollerState = 2;
      }
      if (this.rollerState === 2 && this.addCounter > 0) {
        if (this.sprite === "Idle") {
          this.sprite = "Get";
          this.anim.play("Coin Get Loop");
        }
        if (this.digitTimer < 0) {
          this.addCounter -= this.changePerTick;
          this.current += this.changePerTick;
          if (this.addCounter <= 0) {
            this.idle();
            this.addCounter = 0;
            this.rollerState = 0;
            this.current = f.hero.playerData.geo;
          }
          this.digitTimer += DIGIT_CHANGE_TIME;
        } else this.digitTimer -= dt;
      }
    }
    this.anim.update(dt);
    if (this.load !== null) {
      if (this.load > 0 && (this.load -= dt) <= 0) {
        if (this.sprite === "Gone") this.sprite = "Idle";
        this.anim.playFromFrame("Coin Appear", 0);
      } else if (this.load <= 0 && !this.anim.playing) {
        this.load = null;
        if (this.sprite === "Idle") this.anim.play("Coin Idle");
      }
    }
    if (this.sprite === "Shatter" && !this.anim.playing) this.sprite = "Gone";
    // faders: 0.25 s, linear
    const ease = (v: number, up: boolean) => Math.max(0, Math.min(1, v + (up ? dt : -dt) / 0.25));
    this.addAlpha = ease(this.addAlpha, this.rollerState > 0);
    this.textAlpha = ease(this.textAlpha, this.sprite !== "Gone");
  }

  /** (x0, y0): canvas position of the HUD origin; ppu: pixels per HUD unit. */
  draw(ctx: CanvasRenderingContext2D, f: Fight, dt: number, x0: number, y0: number, ppu: number) {
    this.update(f, dt);
    ctx.save();
    if (this.sprite !== "Gone") {
      const j = this.sprite === "Lose" ? 0.1 : 0;
      const jitter = () => (Math.random() * 2 - 1) * j;
      ctx.setTransform(ppu, 0, 0, -ppu, x0, y0);
      this.anim.lib.draw(ctx, this.anim.spriteFrame, this.at.sprite[0] + jitter(), this.at.sprite[1] + jitter(), 1, 1);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.font = `700 ${EM * ppu}px "Trajan Pro", TrajanPro-Bold, serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const text = (s: string, [x, y]: [number, number], alpha: number, color: string) => {
      if (alpha <= 0) return;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fillText(s, x0 + x * ppu, y0 - (y + BASELINE * EM) * ppu);
    };
    text(String(this.current), this.at.text, this.textAlpha, "#fff");
    // Add Text: 0.59 left of and 0.77 below the total; vertex colour and material colour are both 0.7059 grey
    text(`+ ${this.addCounter}`, [this.at.text[0] - 0.59, this.at.text[1] - 0.77], this.addAlpha, "#7f7f7f");
    ctx.restore();
  }
}
