import { BLOCK_HIT } from "../engine/audioSources";
import type { Box, Vec2 } from "../engine/physics";
import { Time } from "../engine/time";
import { cardinalDirection } from "../enemy/healthManager";
import type { GO } from "../fsm/gameObject";
import type { Fight } from "../game/fight";
import type { Effects } from "../render/effects";

/**
 * The body of TinkEffect.OnTriggerEnter2D: the nail (at `o`, swinging towards `deg`) glances off the box `b`. Without
 * a BoxCollider2D, or with useNailPosition, the clash shows 2 units from the Knight.
 */
export function tink(b: Box | null, o: Vec2, deg: number, fight: Fight) {
  if (!b) {
    const { x, y } = fight.hero.body;
    b = { x0: x + 2, x1: x - 2, y0: y + 2, y1: y - 2 };
    o = { x, y };
  }
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, hw = (b.x1 - b.x0) / 2, hh = (b.y1 - b.y0) / 2;
  let p: Vec2, rot = 0;
  switch (cardinalDirection(deg)) {
    case 0: fight.hero.recoilLeft(); p = { x: cx - hw, y: o.y }; break;
    case 1: fight.hero.recoilDown(); p = { x: o.x, y: Math.max(cy - hh, o.y) }; rot = 90; break;
    case 2: fight.hero.recoilRight(); p = { x: cx + hw, y: o.y }; rot = 180; break;
    default: p = { x: o.x, y: Math.min(cy + hh, o.y) }; rot = 270;
  }
  // Block Hit v2: "Block" ×1.5 with its clank (pitch 0.85–1.15)
  fight.fx.block(p.x, p.y, rot);
  fight.audio?.play("sword_hit_reject", { pitch: 0.85 + Math.random() * 0.3, source: BLOCK_HIT, at: { x: p.x, y: p.y, z: 0 } });
}

/** TinkEffect.OnTriggerEnter2D (tag "Nail Attack", 0.25 s repeat delay). */
export function tinkEffect(go: GO, fight: Fight, fx: Effects, onBox = true) {
  let next = 0;
  go.triggerEvents = true;
  go.onTriggerEnter.add((o) => {
    const b = go.worldBox() ?? go.hitShape()?.box;
    if (!b || o.tag !== "Nail Attack" || Time.time < next) return;
    next = Time.time + 0.25;
    const deg = (o.fsm("damages_enemy")?.vars.get("direction")?.value as number) ?? 0;
    fx.cameraEvent("EnemyKillShake");
    tink(onBox ? b : null, o, deg, fight);
  });
}
