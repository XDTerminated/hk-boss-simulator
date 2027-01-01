// Movement / combat sandbox arena. Units are Unity world units (1 unit = 64 px of Knight art).
import { type Box, type Collider, Layer, World } from "../engine/physics";
import { SpriteFlash } from "../engine/spriteFlash";
import { HealthManager } from "../enemy/healthManager";
import type { Drawable } from "../render/view";
import type { Arena, Enemy, Fight } from "./fight";

const box = (x0: number, y0: number, x1: number, y1: number): Box => ({ x0, y0, x1, y1 });

class Dummy implements Enemy {
  active = true;
  health: HealthManager;
  private hurt: Collider;
  private dmg: Collider[] = [];
  readonly flash = new SpriteFlash();
  readonly parent = null;
  readonly dream = { title: "GENERIC", amount: 8 };

  constructor(fight: Fight, readonly name: string, b: Box, damaging = false) {
    this.hurt = { name, box: b, layer: Layer.ENEMIES, isTrigger: true, owner: this };
    if (damaging) this.dmg = [{ name: name + " dmg", box: b, layer: Layer.ENEMIES, isTrigger: true, damage: { amount: 1, hazardType: 1 } }];
    this.health = new HealthManager(9999, {
      sendEvent: () => {},
      position: () => this.position(),
      hero: fight.hero,
      freezeMoment: (t) => fight.freezeMomentType(t),
      onHitEffects: (h, dir) => {
        this.flash.play("flashInfected");
        const p = this.position();
        if (h.attackType === 0) fight.fx.nailImpact((h.source.x + p.x) / 2, (h.source.y + p.y) / 2, dir);
        fight.sfx("enemy_damage", 1, 1, { x: p.x, y: p.y, z: 0 });
      },
    });
  }

  position() {
    return { x: (this.hurt.box.x0 + this.hurt.box.x1) / 2, y: (this.hurt.box.y0 + this.hurt.box.y1) / 2 };
  }
  hurtColliders() { return [this.hurt]; }
  get x() { return this.position().x; }
  get y() { return this.position().y; }
  node() { return this; }
  sendEvent() {}
  damageColliders() { return this.dmg; }
  update(dt: number) {
    this.health.update();
    this.flash.update(dt);
    if (this.health.hp < 5000) this.health.hp = 9999;
  }

  drawables(): Drawable[] {
    const b = this.hurt.box;
    return [{
      sortLayer: 0, order: 0, z: 0.01,
      draw: (v) => {
        v.setDepth(0);
        const ctx = v.ctx;
        const f = this.flash.current;
        ctx.fillStyle = this.dmg.length ? "#6a2a3a" : "#8c5a3c";
        ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
        if (f > 0) {
          ctx.fillStyle = `rgba(255,79,0,${f})`;
          ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
        }
        ctx.strokeStyle = this.dmg.length ? "#ff6080" : "#e0a070";
        ctx.lineWidth = 2 / v.ppu;
        ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      },
    }];
  }
}

export function buildTrainingRoom(): Arena {
  const world = new World();
  const terrain = (name: string, b: Box, tags?: string[]) =>
    world.add({ name, box: b, layer: Layer.TERRAIN, tags: tags ? new Set(tags) : undefined });

  terrain("floor", box(-6, -6, 86, 0));
  terrain("wall L", box(-6, 0, 0, 40));
  terrain("wall R", box(80, 0, 86, 40));
  terrain("ceiling", box(-6, 34, 86, 40));
  terrain("platform 1", box(10, 4, 16, 4.6));
  terrain("platform 2", box(19, 8, 23, 8.6));
  terrain("platform 3", box(10, 12, 14, 12.6));
  terrain("shaft L", box(30, 3, 32, 24));
  terrain("shaft R", box(36, 0, 38, 20));
  terrain("shaft top", box(26, 24, 32, 25));
  terrain("tunnel roof", box(44, 2.4, 54, 6));
  terrain("step", box(58, 0, 62, 0.25));
  terrain("step 2", box(62, 0, 66, 0.5));
  terrain("ledge", box(70, 0, 80, 6));

  const terrainDrawable: Drawable = {
    sortLayer: -1, order: 0, z: 0,
    draw: (v) => {
      v.setDepth(0);
      const ctx = v.ctx;
      // grid
      const r = v.visibleRect(0);
      ctx.strokeStyle = "rgba(255,255,255,0.04)";
      ctx.lineWidth = 0.02;
      ctx.beginPath();
      for (let x = Math.floor(r.x0); x <= r.x1; x++) { ctx.moveTo(x, r.y0); ctx.lineTo(x, r.y1); }
      for (let y = Math.floor(r.y0); y <= r.y1; y++) { ctx.moveTo(r.x0, y); ctx.lineTo(r.x1, y); }
      ctx.stroke();
      for (const c of world.colliders) {
        if (c.layer !== Layer.TERRAIN) continue;
        ctx.fillStyle = "#0b0d12";
        ctx.fillRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
        ctx.strokeStyle = "#3b4357";
        ctx.lineWidth = 1.5 / v.ppu;
        ctx.strokeRect(c.box.x0, c.box.y0, c.box.x1 - c.box.x0, c.box.y1 - c.box.y0);
      }
    },
  };

  return {
    name: "Training Room",
    world,
    bounds: box(0, 0, 80, 34),
    spawn: { x: 4, groundY: 0, faceRight: true },
    backgroundColor: "#1a1f2b",
    scenery: () => [terrainDrawable],
    start(fight) {
      const d = (name: string, cx: number, cy: number, w = 1, h = 1.4, dmg = false) =>
        new Dummy(fight, name, box(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), dmg);
      fight.enemies.push(
        d("dummy ground", 6, 0.7),
        d("pogo 1", 20, 3),
        d("pogo 2", 23.5, 4.2),
        d("pogo 3", 27, 5.4),
        d("high dummy", 52, 13, 1.2, 1.2),
        d("spiky dummy", 64, 1.5, 1, 1, true),
      );
    },
  };
}
