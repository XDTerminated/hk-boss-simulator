// Port of SpriteFlash.cs: animates the "_FlashAmount" shader parameter (lerp toward a colour).

type Preset = [r: number, g: number, b: number, amount: number, up: number, stay: number, down: number, repeat?: boolean];

const PRESETS: Record<string, Preset> = {
  flashInfected: [1, 0.31, 0, 0.9, 0.01, 0.01, 0.25],
  flashDung: [0.45, 0.27, 0, 0.9, 0.01, 0.01, 0.25],
  flashDungQuick: [0.45, 0.27, 0, 0.75, 0.001, 0.05, 0.1],
  flashSporeQuick: [0.95, 0.9, 0.15, 0.75, 0.001, 0.05, 0.1],
  flashWhiteQuick: [1, 1, 1, 1, 0.001, 0.05, 0.001],
  flashInfectedLong: [1, 0.31, 0, 0.9, 0.01, 0.25, 0.35],
  flashArmoured: [1, 1, 1, 0.9, 0.01, 0.01, 0.25],
  flashSoulGet: [1, 1, 1, 0.5, 0.01, 0.01, 0.25],
  flashShadeGet: [0, 0, 0, 0.5, 0.01, 0.01, 0.25],
  flashWhiteLong: [1, 1, 1, 1, 0.01, 0.01, 2],
  flashFocusHeal: [1, 1, 1, 0.85, 0.01, 0.01, 0.35],
  flashFocusGet: [1, 1, 1, 0.5, 0.01, 0.01, 0.35],
  flashHealBlue: [0, 0.584, 1, 0.75, 0.01, 0.01, 0.5],
  flashShadowRecharge: [0, 0, 0, 0.75, 0.01, 0.01, 0.35],
  flashDreamImpact: [1, 1, 1, 0.9, 0.01, 0.25, 0.75],
  FlashingSuperDash: [1, 1, 1, 0.7, 0.1, 0.01, 0.1, true],
  FlashingWhiteStay: [1, 1, 1, 0.6, 0.01, 999, 0.01, true],
  FlashingFury: [0.71, 0.18, 0.18, 0.75, 0.25, 0.01, 0.25, true],
  FlashingGhostWounded: [1, 1, 1, 0.7, 0.5, 0.01, 0.5, true],
  FlashingOrange: [1, 0.31, 0, 0.7, 0.1, 0.01, 0.1, true],
  FlashGrimmflame: [1, 0.25, 0.25, 0.75, 0.01, 0.01, 1],
  flashInfectedLoop: [1, 0.31, 0, 0.9, 0.2, 0.01, 0.2, true],
};

export class SpriteFlash {
  private state = 0;
  private timer = 0;
  private color = { r: 1, g: 1, b: 1 };
  private amount = 0;
  private up = 0;
  private stay = 0;
  private down = 0;
  private repeat = false;
  current = 0;

  play(name: keyof typeof PRESETS | string) {
    const p = PRESETS[name];
    if (!p) return;
    this.flash({ r: p[0], g: p[1], b: p[2] }, p[3], p[4], p[5], p[6], p[7] ?? false);
  }

  flash(color: { r: number; g: number; b: number }, amount: number, up: number, stay: number, down: number, repeat = false) {
    this.color = color;
    this.amount = amount;
    this.up = up;
    this.stay = stay;
    this.down = down;
    this.repeat = repeat;
    this.state = 1;
    this.timer = 0;
  }

  cancel() {
    this.state = 0;
    this.current = 0;
  }

  update(dt: number) {
    if (this.state === 1) {
      if (this.timer < this.up) {
        this.timer += dt;
        this.current = this.amount * Math.min(1, this.timer / this.up);
      } else {
        this.current = this.amount;
        this.timer = 0;
        this.state = 2;
      }
    }
    if (this.state === 2) {
      if (this.timer < this.stay) this.timer += dt;
      else {
        this.timer = 0;
        this.state = 3;
      }
    }
    if (this.state === 3) {
      if (this.timer < this.down) {
        this.timer += dt;
        this.current = this.amount + (0 - this.amount) * Math.min(1, this.timer / this.down);
      } else {
        this.current = 0;
        this.timer = 0;
        this.state = this.repeat ? 1 : 0;
      }
    }
  }

  get fx() {
    return this.current > 0 ? { ...this.color, amount: this.current } : undefined;
  }
}
