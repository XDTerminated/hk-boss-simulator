// Port of NailSlash.cs: one per slash GameObject under Knight/Attacks.
import { type Collider, Layer, type Vec2 } from "../engine/physics";
import { SpriteAnimator, type SpriteLibrary } from "../engine/tk2d";
import { CLASH_TINK, type SlashDef } from "./constants";
import type { HeroController } from "./heroController";

export class NailSlash {
  slashing = false;
  polyEnabled = false;
  meshEnabled = false;
  slashAngle = 0;
  longnail = false;
  mantis = false;
  /** SetFury (Charm Effects "Fury" FSM) */
  fury = false;
  /** LimitSendEvents.previousColliderState */
  limitPrev: boolean | undefined = undefined;
  scale: Vec2;
  readonly anim: SpriteAnimator;
  private stepCounter = 0;
  private polyCounter = 0;
  private animCompleted = false;

  constructor(readonly def: SlashDef, lib: SpriteLibrary, private hero: HeroController) {
    this.scale = { ...def.scale };
    this.anim = new SpriteAnimator(lib);
    this.anim.onComplete = () => {
      this.animCompleted = true;
    };
  }

  startSlash(direction: number) {
    this.slashAngle = direction;
    this.hero.env.sfx(this.def.name === "AltSlash" ? "sword_4" : this.def.name === "DownSlash" ? "sword_2" : "sword_3");
    const { x, y } = this.def.scale;
    let clip = this.def.animName;
    if (this.mantis && this.longnail) {
      this.scale = { x: x * 1.4, y: y * 1.4 };
      clip += " M";
    } else if (this.mantis) {
      this.scale = { x: x * 1.25, y: y * 1.25 };
      clip += " M";
    } else if (this.longnail) {
      this.scale = { x: x * 1.15, y: y * 1.15 };
    } else {
      this.scale = { x, y };
    }
    if (this.fury) clip = this.def.animName + " F";
    this.anim.play(clip);
    this.anim.playFromFrame(clip, 0);
    this.stepCounter = 0;
    this.polyCounter = 0;
    this.polyEnabled = false;
    this.animCompleted = false;
    this.slashing = true;
    this.meshEnabled = true;
  }

  fixedUpdate() {
    if (!this.slashing) return;
    if (this.stepCounter === 1) this.polyEnabled = true;
    if (this.stepCounter >= 5 && this.polyCounter > 0) this.polyEnabled = false;
    if (this.animCompleted && this.polyCounter > 1) this.cancelAttack();
    if (this.polyEnabled) this.polyCounter++;
    this.stepCounter++;
  }

  cancelAttack() {
    this.slashing = false;
    this.polyEnabled = false;
    this.meshEnabled = false;
  }

  /** World transform of this slash object (child of Knight, whose scale.x flips everything). */
  worldPos(): Vec2 {
    const h = this.hero;
    return { x: h.body.x + h.body.scaleX * this.def.localPos.x, y: h.body.y + this.def.localPos.y };
  }

  worldScaleX() {
    return this.hero.body.scaleX * this.scale.x;
  }

  worldPoly(pts = this.def.poly): Vec2[] {
    const p = this.worldPos(), sx = this.worldScaleX(), sy = this.scale.y;
    return pts.map((v) => ({ x: p.x + sx * v.x, y: p.y + sy * v.y }));
  }

  /** The "Clash Tink" child's collider: on and off together with the slash's own. */
  clashPoly(): Vec2[] {
    return this.worldPoly(CLASH_TINK[this.def.name]);
  }

  /** OnTriggerEnter2D / OnTriggerStay2D (both route here). */
  onTrigger(other: Collider) {
    const h = this.hero;
    const layer = other.layer;
    const nonBouncer = other.tags?.has("NonBouncer");
    const shroom = other.tags?.has("BounceShroom");
    if (this.slashAngle === 0) {
      if (layer === Layer.ENEMIES && !nonBouncer) {
        if (shroom) h.recoilLeftLong();
        else h.recoilLeft();
      }
    } else if (this.slashAngle === 180) {
      if (layer === Layer.ENEMIES && !nonBouncer) {
        if (shroom) h.recoilRightLong();
        else h.recoilRight();
      }
    } else if (this.slashAngle === 90) {
      if (layer === Layer.ENEMIES && !nonBouncer) h.recoilDown();
    } else if (this.slashAngle === 270) {
      if ((layer === Layer.ENEMIES || layer === Layer.INTERACTIVE_OBJECT || layer === Layer.HERO_ATTACK) && !nonBouncer) {
        if (other.tags?.has("BigBouncer")) h.bounceHigh();
        else if (shroom) h.shroomBounce();
        else h.bounce();
      }
    }
  }
}
