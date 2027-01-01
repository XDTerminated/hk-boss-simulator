// Port of the Knight's "Dream Nail" FSM (the swing; the Dreamgate half needs an item this trainer doesn't offer), of
// Dream Effects/Hitbox and Slash, and of EnemyDreamnailReaction on the things it touches.
import { colliderOverlapsPoly, type Vec2 } from "../engine/physics";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import type { Drawable, View } from "../render/view";
import { DEG, range, type TargetNode } from "./charmHost";
import type { CharmEffects } from "./charms";
import type { HeroController } from "./heroController";

const HITBOX: Vec2[] = [
  { x: -4.5507, y: 0.2217 }, { x: -2.0037, y: 0.6723 }, { x: 0.8499, y: 0.0166 },
  { x: 0.3859, y: -1.1077 }, { x: -3.0397, y: -1.2657 }, { x: -4.62, y: -0.5664 },
];
const COOLDOWN = 0.2;

type State = "Inactive" | "Start" | "Entry Cancel Check" | "Charge" | "Charge Cancel" | "Slash Antic" | "Slash" | "Cancelable";

interface Impact { x: number; y: number; z: number; scale: number; rot: number; anim: SpriteAnimator }

export class DreamNail {
  state: State = "Inactive";
  /** The last enemy thought asked for ("Enemy Dream Msg" on the HUD): a new serial is a new DISPLAY ENEMY DREAM. */
  message: { serial: number; title: string; amount: number } = { serial: 0, title: "", amount: 0 };
  private t = 0;
  private slash: SpriteAnimator | null = null;
  private hitboxT = -1;
  private hitboxFrames = 0;
  private inside = new Set<unknown>();
  private cooling = new Map<TargetNode, number>();
  private impacts: Impact[] = [];
  private sound: { stop(): void } | null = null;

  constructor(private hero: HeroController, private charms: CharmEffects, private spellLib: SpriteLibrary | null) {}

  get hitboxActive() {
    return this.hitboxT >= 0;
  }

  private go(s: State, clip?: string) {
    this.state = s;
    this.t = 0;
    if (clip) this.hero.animCtrl.playOverride(clip, false);
  }

  private play(clip: string) {
    const b = this.hero.body;
    this.sound = this.charms.host.sound(clip, { at: { x: b.x, y: b.y } });
  }

  /** HERO DAMAGED → Cancel (Spell Control gives control back on the same event). */
  cancel() {
    if (this.state === "Inactive") return;
    this.slash = null;
    this.hitboxT = -1;
    this.sound?.stop();
    this.go("Inactive");
    this.hero.RegainControl();
    this.hero.animCtrl.releaseOverride();
  }

  /** Update, after HeroController.Update. */
  update(dt: number) {
    const h = this.hero, a = h.input.actions, dn = a.dreamNail;
    this.t = Math.fround(this.t + dt);
    for (const [n, t] of this.cooling) {
      if (t - dt <= 0) this.cooling.delete(n);
      else this.cooling.set(n, t - dt);
    }
    if (this.hitboxT >= 0) {
      this.hitboxT += dt;
      // Deactivate: Wait 0.06, then two more frames
      if (this.hitboxT >= 0.06 && this.hitboxFrames++ >= 2) this.hitboxT = -1;
    }
    switch (this.state) {
      case "Inactive":
        if (!dn.wasPressed || !h.CanDreamNail()) break;
        h.RelinquishControl();
        this.go("Start", "DN Start");
        h.body.vx = h.body.vy = 0;
        this.play("hero_dream_nail_short_charge");
        break;
      case "Entry Cancel Check":
        if (!dn.isPressed) this.chargeCancel();
        else this.charge();
        break;
      case "Charge":
        if (!dn.isPressed) this.chargeCancel();
        break;
      case "Charge Cancel":
        if (this.t >= 0.17) this.regainControl();
        break;
      case "Slash":
        if (this.t >= 0.3) this.go("Cancelable");
        break;
      case "Cancelable":
        if (h.playerData.canDash && a.dash.wasPressed) {
          h.startWithDash = true;
          this.regainControl();
        } else if (a.jump.wasPressed || a.right.isPressed || a.left.isPressed) this.regainControl();
        else if (a.attack.wasPressed) {
          h.startWithAttack = true;
          this.regainControl();
        }
        break;
    }
  }

  /** LateUpdate, after the Knight's animator: animation-complete events. */
  lateUpdate(dt: number) {
    this.slash?.update(dt);
    for (const i of this.impacts) i.anim.update(dt);
    this.impacts = this.impacts.filter((i) => i.anim.playing);
    if (this.state === "Inactive" || this.hero.animCtrl.animator.playing) return;
    switch (this.state) {
      case "Start":
        if (this.hero.input.actions.dreamNail.isPressed) this.go("Entry Cancel Check");
        else this.chargeCancel();
        break;
      case "Charge":
        this.slashAntic();
        break;
      case "Charge Cancel":
      case "Cancelable":
        this.regainControl();
        break;
      case "Slash Antic":
        this.go("Slash", "DN Slash");
        this.slash?.play("DN Slash");
        this.hitboxT = 0;
        this.hitboxFrames = 0;
        this.inside.clear();
        this.charms.host.shake("EnemyKillShake");
        this.play("hero_dream_nail_slash_only");
        break;
    }
  }

  private charge() {
    this.go("Charge", "DN Charge");
    if (this.spellLib) {
      this.slash = new SpriteAnimator(this.spellLib);
      this.slash.playFromFrame("DN Charge", 0);
    }
    if (this.hero.playerData.equipped(30)) this.slashAntic(); // Dream Wielder
  }

  private slashAntic() {
    this.go("Slash Antic", "DN Slash Antic");
    this.slash?.play("DN Antic");
  }

  private chargeCancel() {
    this.slash = null;
    this.go("Charge Cancel", "DN Cancel");
  }

  private regainControl() {
    this.slash = null;
    this.go("Inactive");
    this.hero.RegainControl();
    this.hero.animCtrl.releaseOverride();
  }

  // ------------------------------------------------------------ hits

  poly(): Vec2[] {
    const b = this.hero.body;
    return HITBOX.map((p) => ({ x: b.x + b.scaleX * p.x, y: b.y + p.y }));
  }

  /** After physics: OnTriggerEnter2D of the hitbox. */
  afterPhysics() {
    if (this.hitboxT < 0) return;
    const poly = this.poly();
    for (const { collider, node } of this.charms.host.targets()) {
      const key = collider.owner ?? collider;
      if (this.inside.has(key) || !colliderOverlapsPoly(collider, poly)) continue;
      this.inside.add(key);
      node.sendEvent("DREAM IMPACT");
      this.receive(node);
    }
  }

  /** EnemyDreamnailReaction.RecieveDreamImpact (SendDreamImpact doesn't look at parents: allowUseChildColliders is off). */
  private receive(n: TargetNode) {
    const d = n.dream;
    if (!d || this.cooling.has(n)) return;
    this.hero.AddMPCharge(this.hero.playerData.equipped(30) ? 66 : 33);
    this.message = { serial: this.message.serial + 1, title: d.title, amount: d.amount };
    const lib = this.charms.art.dreamImpact;
    if (lib) this.impacts.push({ x: n.x, y: n.y, z: (n.z ?? 0) - 1e-4, scale: range(6, 8), rot: range(-5, 5) * DEG, anim: new SpriteAnimator(lib, "Dream Impact") });
    n.recoilBy?.(this.hero.body.scaleX <= 0 ? 0 : 2, 2);
    n.flash.play("flashDreamImpact");
    this.cooling.set(n, COOLDOWN);
  }

  // ------------------------------------------------------------ drawing

  draw(v: View, hx: number, hy: number) {
    const s = this.hero.body.scaleX;
    if (this.slash) this.slash.lib.draw(v.ctx, this.slash.spriteFrame, hx - 0.98 * s, hy - 0.7, s, 1);
  }

  drawables(): Drawable[] {
    return this.impacts.map((i) => ({
      sortLayer: 0, order: 0, z: i.z,
      draw: (v: View) => {
        v.setDepth(i.z);
        i.anim.lib.draw(v.ctx, i.anim.spriteFrame, i.x, i.y, i.scale, i.scale, 1, undefined, i.rot);
      },
    }));
  }
}
