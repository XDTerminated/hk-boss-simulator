// More FSM actions: what the fights beyond the first eleven use (reference/decompiled/actions/*.cs).
import { FIXED_DT, type Vec2 } from "../engine/physics";
import { Time } from "../engine/time";
import {
  BodyAction, EveryFrame, FixedAction, host, prefabOf, rand, randInt, setFsmVar, spawnFlung, spawnPos, TriggerEventBase, TweenAction, vec3, weightedIndexOf,
} from "./actions";
import type { GO } from "./gameObject";
import { Action, registerAction } from "./runtime";
import type { EventTargetParam, FsmParam } from "./types";
import type { LineOfSightDetector } from "./walker";

const D2R = Math.PI / 180;
type Body = NonNullable<GO["body"]>;
const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
/** FsmFloat.Value: 0 for a variable that was never picked. */
const num = (a: Action, n: string) => a.get<number>(n, 0) ?? 0;

// ------------------------------------------------------------- flight and walking

/** ChaseObject: accelerates on each axis towards the target, which may be given a random spread. */
registerAction("ChaseObject", class extends FixedAction {
  private timer = 0;
  private reset = 0;
  private spread = { x: 0, y: 0 };
  tick(go: GO, b: Body) {
    const t = this.goParam("target"), s = num(this, "targetSpread"), a = num(this, "acceleration"), max = num(this, "speedMax");
    if (!t) return;
    if (s > 0) {
      if (this.timer >= this.reset) {
        this.spread = { x: rand(-s, s), y: rand(-s, s) };
        this.timer = 0;
        this.reset = rand(num(this, "spreadResetTimeMin"), num(this, "spreadResetTimeMax"));
      } else this.timer += Time.deltaTime;
    }
    b.vx = clamp(b.vx + (go.x < t.x + this.spread.x ? a : -a), max);
    b.vy = clamp(b.vy + (go.y < t.y + this.spread.y ? a : -a), max);
  }
});

registerAction("DistanceFly", class extends FixedAction {
  tick(go: GO, b: Body) {
    const t = this.goParam("target");
    if (!t) return;
    const a = num(this, "acceleration"), max = num(this, "speedMax"), ground = this.raw<boolean>("targetsHeight");
    const k = Math.hypot(go.x - t.x, go.y - t.y) > num(this, "distance") ? a : -a;
    b.vx += go.x < t.x ? k : -k;
    if (!ground) b.vy += go.y < t.y ? k : -k;
    else {
      const y = t.y + num(this, "height");
      if (go.y < y) b.vy += a;
      if (go.y > y) b.vy -= a;
    }
    b.vx = clamp(b.vx, max);
    b.vy = clamp(b.vy, max);
  }
});

registerAction("DistanceFlySmooth", class extends FixedAction {
  tick(go: GO, b: Body) {
    const t = this.goParam("target"), o = vec3(this, "offset");
    if (!t) return;
    let dx = t.x + o.x - go.x, dy = t.y + o.y - go.y;
    const away = Math.hypot(dx, dy), d = num(this, "distance"), r = num(this, "targetRadius");
    if (away > d - r && away < d + r) {
      const k = num(this, "deceleration");
      b.vx *= k;
      b.vy *= k;
      return;
    }
    const l = Math.max(1, away), f = num(this, "accelerationForce") * (away < d ? -1 : 1), max = num(this, "speedMax");
    dx = (dx / l) * f;
    dy = (dy / l) * f;
    // (clamped before the solver adds this step's force, as in ChaseObjectV2)
    const v = Math.hypot(b.vx, b.vy), k = v > max ? max / v : 1;
    b.vx = b.vx * k + dx * FIXED_DT;
    b.vy = b.vy * k + dy * FIXED_DT;
  }
});

registerAction("DistanceWalk", class extends FixedAction {
  private right = false;
  private change = 0;
  onUpdate() {
    if (this.change > 0) this.change -= Time.deltaTime;
  }
  tick(go: GO, b: Body) {
    const t = this.goParam("target");
    if (!t) return;
    const s = num(this, "speed"), d = num(this, "distance"), r = num(this, "range"), away = Math.abs(go.x - t.x), still = Math.abs(b.vx) < 0.1;
    const turn = (right: boolean) => {
      if (this.right === right || this.change > 0) return;
      b.vx = right ? s : -s;
      this.right = right;
      this.change = 0.6;
    };
    if (away > d + r) turn(go.x < t.x);
    else if (away < d - r) turn(!(go.x < t.x));
    if (still) {
      this.right = Math.random() > 0.5;
      b.vx = this.right ? s : -s;
    }
    if (!this.raw<boolean>("changeAnimation")) return;
    const forward = (this.raw<boolean>("spriteFacesRight") === this.right) === go.sx > 0;
    go.anim?.play(this.get<string>(forward ? "forwardAnimation" : "backAnimation"));
  }
});

/** IdleBuzz and IdleBuzzV3: a random drift that turns back at the edge of its range. */
for (const n of ["IdleBuzz", "IdleBuzzV3"]) {
  const v3 = n === "IdleBuzzV3";
  registerAction(n, class extends FixedAction {
    private start = { x: 0, y: 0 };
    private accel = { x: 0, y: 0 };
    private wait = 0;
    onEnter() {
      const go = this.ownerTarget();
      if (go) this.start = v3 && !this.isNone("manualStartPos") ? vec3(this, "manualStartPos") : { x: go.x, y: go.y };
      super.onEnter();
    }
    private time() {
      return rand(num(this, "waitMin"), num(this, "waitMax"));
    }
    tick(go: GO, b: Body) {
      const a = num(this, "accelerationMax"), low = v3 ? num(this, "accelerationMin") : 0, max = num(this, "speedMax");
      const edges = (["y", "x"] as const).map((k) => {
        const r = num(this, v3 ? (k === "x" ? "roamingRangeX" : "roamingRangeY") : "roamingRange"), p = go[k] - this.start[k];
        return { k, v: k === "x" ? ("vx" as const) : ("vy" as const), side: p < -r ? -1 : p > r ? 1 : 0 };
      });
      for (const { k, v, side } of edges) {
        if (!side || b[v] * side <= 0) continue;
        this.accel[k] = (-side * a) / 2000;
        b[v] /= 1.125;
        this.wait = this.time();
      }
      if (this.wait <= 1.401298e-45) {
        for (const { k, side } of edges) this.accel[k] = (side < 0 ? rand(low, a) : side > 0 ? rand(-a, low) : rand(-a, a)) / 2000;
        this.wait = this.time();
      }
      if (this.wait > 1.401298e-45) this.wait -= Time.deltaTime;
      b.vx = clamp(b.vx + this.accel.x, max);
      b.vy = clamp(b.vy + this.accel.y, max);
    }
  });
}

registerAction("AddForce2dV2", class extends BodyAction {
  apply(go: GO) {
    const b = go.body;
    if (!b) return;
    const v = !this.isNone("vector3") ? vec3(this, "vector3") : this.isNone("vector") ? { x: 0, y: 0 } : this.get<Vec2>("vector");
    // the limits apply to the speed before this step's force; one that isn't set is 0
    const max = num(this, "maxSpeed");
    b.vx = clamp(b.vx, num(this, "maxSpeedX"));
    b.vy = clamp(b.vy, num(this, "maxSpeedY"));
    const s = Math.hypot(b.vx, b.vy);
    if (s > max) {
      b.vx *= max / s;
      b.vy *= max / s;
    }
    b.vx += (this.isNone("x") ? v.x : num(this, "x")) * FIXED_DT;
    b.vy += (this.isNone("y") ? v.y : num(this, "y")) * FIXED_DT;
  }
});

registerAction("FlingObject", class extends Action {
  onEnter() {
    const s = rand(num(this, "speedMin"), num(this, "speedMax")), a = rand(num(this, "angleMin"), num(this, "angleMax")) * D2R;
    this.ownerTarget("flungObject")?.setVelocity(s * Math.cos(a), s * Math.sin(a));
    this.finish();
  }
});

registerAction("RotateTo", class extends Action {
  onUpdate() {
    const go = this.ownerTarget();
    if (!go) return;
    const to = num(this, "targetAngle"), angle = () => ((go.rot % 360) + 360) % 360, d = to - angle(), step = num(this, "speed") * Time.deltaTime;
    const up = d < 0 ? d < -180 : !(d > 180);
    go.rot += up ? step : -step;
    if (up ? angle() > to : angle() < to) go.rot = to;
  }
});

/** ProjectileSquash: stretched along its flight. */
registerAction("ProjectileSquash", class extends Action {
  onEnter() {
    this.stretch();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onFixedUpdate() {
    this.stretch();
  }
  private stretch() {
    const go = this.ownerTarget(), b = go?.body;
    if (!go || !b) return;
    const k = Math.hypot(b.vx, b.vy) * num(this, "stretchFactor") * 0.01, m = num(this, "scaleModifier");
    go.sx = Math.max(1 + k, this.raw<number>("stretchMinX")) * m;
    go.sy = Math.min(1 - k, this.raw<number>("stretchMaxY")) * m;
    go.syncBodyShape();
  }
});

// ------------------------------------------------------------- spawning

/** FlingObjectsFromGlobalPoolTime, SpawnRandomObjectsOverTime, SpawnObjectFromGlobalPoolOverTime: every `frequency` seconds. */
for (const n of ["FlingObjectsFromGlobalPoolTime", "SpawnRandomObjectsOverTime", "SpawnObjectFromGlobalPoolOverTime"]) {
  registerAction(n, class extends Action {
    private timer = 0;
    onUpdate() {
      this.timer += Time.deltaTime;
      if (this.timer < num(this, "frequency")) return;
      this.timer = 0;
      const prefab = prefabOf(this);
      if (!prefab) return;
      if (n === "SpawnObjectFromGlobalPoolOverTime") {
        const { pos, rot, z, euler } = spawnPos(this, [0, 1, 0]);
        host(this).spawn(prefab, pos, rot, z, euler);
      } else if (n === "SpawnRandomObjectsOverTime") spawnFlung(this, prefab, num(this, "originVariation"), num(this, "originVariation"));
      else spawnFlung(this, prefab, num(this, "originVariationX"), num(this, "originVariationY"));
    }
  });
}

registerAction("FlingObjectsFromGlobalPoolVel", class extends Action {
  onEnter() {
    const prefab = prefabOf(this), { pos, z } = spawnPos(this), ox = num(this, "originVariationX"), oy = num(this, "originVariationY");
    for (let i = randInt(num(this, "spawnMin"), num(this, "spawnMax") + 1); prefab && i > 0; i--) {
      const go = host(this).spawn(prefab, { x: pos.x + rand(-ox, ox), y: pos.y + rand(-oy, oy) }, 0, z);
      go?.setVelocity(rand(num(this, "speedMinX"), num(this, "speedMaxX")), rand(num(this, "speedMinY"), num(this, "speedMaxY")));
    }
    this.finish();
  }
});

interface Grimmball { TweenY: number; Force: number; Fire(): void }
registerAction("FireGrimmBall", class extends Action {
  onEnter() {
    const c = this.goParam("storedObject")?.components.get("GrimmballControl") as Grimmball | undefined;
    if (c) {
      c.TweenY = num(this, "tweenY");
      c.Force = num(this, "force");
      c.Fire();
    }
    this.finish();
  }
});

registerAction("SetSpawnJarContents", class extends Action {
  onEnter() {
    const c = this.goParam("storedObject")?.components.get("SpawnJarControl") as { set(prefab: string | null, hp: number): void } | undefined;
    c?.set(prefabOf(this, "enemyPrefab"), num(this, "enemyHealth"));
    this.finish();
  }
});

// ------------------------------------------------------------- objects

registerAction("FindClosest", class extends EveryFrame {
  tick() {
    const at = this.ownerTarget(), tag = this.get<string>("withTag", "Untagged") || "Untagged";
    if (!at) return;
    let best: GO | null = null, d = Infinity;
    for (const o of this.fsm.graph.objects) {
      if (!o.activeInHierarchy || (tag !== "Untagged" && o.tag !== tag) || (this.get<boolean>("ignoreOwner", false) && o === this.owner)) continue;
      const k = Math.hypot(at.x - o.x, at.y - o.y, at.z - o.z);
      if (k < d) [best, d] = [o, k];
    }
    this.set("storeObject", best);
    this.set("storeDistance", d);
  }
});

registerAction("GameObjectCompare", class extends EveryFrame {
  tick() {
    const same = this.ownerTarget("gameObjectVariable") === this.goParam("compareTo");
    this.set("storeResult", same);
    this.event(this.ev(same ? "equalEvent" : "notEqualEvent"));
  }
});

registerAction("GameObjectCompareTag", class extends EveryFrame {
  tick() {
    const same = this.goParam("gameObject")?.tag === this.get<string>("tag");
    this.set("storeResult", same);
    this.event(this.ev(same ? "trueEvent" : "falseEvent"));
  }
});

registerAction("GetTagCount", class extends Action {
  onEnter() {
    const tag = this.get<string>("tag");
    this.set("storeResult", this.fsm.graph.objects.filter((o) => o.tag === tag && o.activeInHierarchy).length);
    this.finish();
  }
});

registerAction("GetChildCount", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) this.set("storeResult", go.children.length);
    this.finish();
  }
});

registerAction("GetRandomChild", class extends Action {
  onEnter() {
    const c = this.ownerTarget()?.children;
    if (c?.length) this.set("storeResult", c[randInt(0, c.length)]);
    this.finish();
  }
});

registerAction("GetNextChild", class extends Action {
  private parent: GO | null = null;
  private next = 0;
  onEnter() {
    const p = this.ownerTarget();
    if (p) {
      if (p !== this.parent) [this.parent, this.next] = [p, 0];
      if (this.next >= p.children.length) {
        this.next = 0;
        this.event(this.ev("finishedEvent"));
      } else {
        this.set("storeNextChild", p.children[this.next++]);
        this.event(this.ev("loopEvent"));
      }
    }
    this.finish();
  }
});

/** BounceShroom is the only component the fights add or remove (Uumuu). */
for (const n of ["AddComponent", "DestroyComponent"]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.ownerTarget()?.messages.get(n)?.(this.get<string>("component"));
      this.finish();
    }
  });
}

registerAction("SetTag", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) go.tag = this.get<string>("tag");
    this.finish();
  }
});

registerAction("SetLayer", class extends Action {
  onEnter() {
    this.ownerTarget()?.setLayer(this.raw<number>("layer"));
    this.finish();
  }
});

registerAction("SetVisibility", class extends Action {
  private before = true;
  onEnter() {
    const go = this.ownerTarget();
    if (go) {
      this.before = go.meshVisible;
      go.meshVisible = this.get<boolean>("toggle", false) ? !go.meshVisible : !!this.get<boolean>("visible", false);
    }
    this.finish();
  }
  onExit() {
    const go = this.ownerTarget();
    if (go && this.raw<boolean>("resetOnExit")) go.meshVisible = this.before;
  }
});

registerAction("SetRigidbodySimulated2D", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go?.body) go.simulated = !!this.get<boolean>("isSimulated");
    this.finish();
  }
});

registerAction("SetCollider2dIsTrigger", class extends Action {
  onEnter() {
    const go = this.ownerTarget(), on = !!this.get<boolean>("isTrigger");
    if (go?.box) go.box = { ...go.box, isTrigger: on };
    if (go?.poly) go.polySolid = !on;
    this.finish();
  }
});

registerAction("SetBoxCollider2DSize", class extends Action {
  onEnter() {
    const go = this.ownerTarget("gameObject1"), b = go?.box;
    if (go && b) {
      const v = (n: string, now: number) => (this.isNone(n) ? now : num(this, n));
      go.box = { ...b, size: { x: v("width", b.size.x), y: v("height", b.size.y) }, offset: { x: v("offsetX", b.offset.x), y: v("offsetY", b.offset.y) } };
      go.syncBodyShape();
    }
    this.finish();
  }
});

registerAction("EnemyPusherIgnore", class extends Action {
  onEnter() {
    // (Enemy Pusher only parts two bodies that overlap by 0.01; here they pass through each other)
    this.finish();
  }
});

// ------------------------------------------------------------- reading things

/** One value into one variable. */
const getter = (name: string, store: string, read: (a: Action) => unknown) =>
  registerAction(name, class extends EveryFrame {
    tick() {
      const v = read(this);
      if (v !== undefined) this.set(store, v);
    }
  });

getter("GetXDistance", "storeResult", (a) => {
  const go = a.ownerTarget(), t = a.goParam("target");
  return go && t ? Math.abs(go.x - t.x) : undefined;
});
getter("GetYDistance", "storeResult", (a) => {
  const go = a.ownerTarget(), t = a.goParam("target");
  return go && t ? Math.abs(go.y - t.y) : undefined;
});
getter("GetVelocityAsAngle", "storeAngle", (a) => {
  const b = a.ownerTarget()?.body;
  if (!b) return undefined;
  const d = Math.atan2(b.vx, -b.vy) / D2R - 90;
  return d < 0 ? d + 360 : d;
});
getter("DistanceBetweenPoints2D", "distanceResult", (a) => {
  const p = vec3(a, "point1"), q = vec3(a, "point2");
  return Math.hypot(p.x - q.x, p.y - q.y);
});
getter("GetMidPoint", "midPoint", (a) => {
  const p = a.ownerTarget(), q = a.goParam("target");
  return p && q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 } : undefined;
});
getter("ConvertIntToFloat", "floatVariable", (a) => num(a, "intVariable"));
getter("ConvertIntToString", "stringVariable", (a) => String(num(a, "intVariable")));
getter("ConvertFloatToInt", "intVariable", (a) => {
  const v = num(a, "floatVariable"), f = Math.floor(v), half = v - f === 0.5;
  return [f, Math.ceil(v), half ? f + (f & 1) : Math.round(v)][a.raw<number>("rounding")]; // (Mathf.RoundToInt: halves go to the even number)
});
getter("IntClamp", "intVariable", (a) => Math.min(num(a, "maxValue"), Math.max(num(a, "minValue"), num(a, "intVariable"))));
getter("BoolFlipEveryFrame", "boolVariable", (a) => !a.get<boolean>("boolVariable"));
getter("CheckCanSeeHero", "storeResult", (a) => !!(a.owner.components.get("LineOfSightDetector") as LineOfSightDetector | undefined)?.canSeeHero);
getter("BuildString", "storeResult", (a) => {
  const parts = ((a.params.stringParts as FsmParam[]) ?? []).map((p) => String(a.fsm.read(p, "") ?? "").replace(/\\n/g, "\n")), sep = a.get<string>("separator", "") ?? "";
  return parts.join(sep) + (a.get<boolean>("addToEnd", false) ? sep : "");
});
getter("Tk2dSpriteGetColor", "color", (a) => {
  const c = a.ownerTarget()?.color;
  return c && { r: c[0], g: c[1], b: c[2], a: c[3] };
});
getter("Vector3Add", "vector3Variable", (a) => {
  const v = vec3(a, "vector3Variable"), d = vec3(a, "addVector"), k = a.raw<boolean>("perSecond") ? Time.deltaTime : 1;
  return { x: v.x + d.x * k, y: v.y + d.y * k, z: v.z + d.z * k };
});

registerAction("GetPosition2D", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const p = this.raw<number>("space") === 1 ? go.localPosition : { x: go.x, y: go.y };
    this.set("vector", p);
    this.set("x", p.x);
    this.set("y", p.y);
  }
});

registerAction("GetVector2XY", class extends EveryFrame {
  tick() {
    const v = vec3(this, "vector2Variable");
    this.set("storeX", v.x);
    this.set("storeY", v.y);
  }
});

/** GetSpeed asks for a 3D Rigidbody; nothing here has one. */
registerAction("GetSpeed", class extends EveryFrame {
  tick() {}
});

registerAction("IntTestToBool", class extends EveryFrame {
  tick() {
    const a = num(this, "int1"), b = num(this, "int2");
    this.set("equalBool", a === b);
    this.set("lessThanBool", a < b);
    this.set("greaterThanBool", a > b);
  }
});

registerAction("FloatSignTest", class extends EveryFrame {
  tick() {
    this.event(this.ev(num(this, "floatValue") < 0 ? "isNegative" : "isPositive"));
  }
});

registerAction("FloatDivideV2", class extends Action {
  onEnter() {
    this.divide();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    if (!this.raw<boolean>("fixedUpdate")) this.divide();
  }
  onFixedUpdate() {
    if (this.raw<boolean>("fixedUpdate")) this.divide();
  }
  private divide() {
    this.set("floatVariable", num(this, "floatVariable") / num(this, "divideBy"));
  }
});

registerAction("SetFloatValueV2", class extends EveryFrame {
  tick() {
    if (this.isNone("activeBool") || this.get<boolean>("activeBool")) this.set("floatVariable", num(this, "floatValue"));
  }
});

registerAction("ReflectAngle", class extends Action {
  onEnter() {
    let a = num(this, "angle");
    if (this.raw<boolean>("reflectHorizontally")) a = 180 - a;
    if (this.raw<boolean>("reflectVertically")) a = -a;
    while (a > 360) a -= 360;
    while (a < -360) a += 360;
    this.set("storeResult", a);
    this.finish();
  }
});

for (const [n, list, store] of [["SelectRandomString", "strings", "storeString"], ["SelectRandomVector3", "vector3Array", "storeVector3"]]) {
  registerAction(n, class extends Action {
    onEnter() {
      const i = weightedIndexOf(this, "weights"), from = this.params[list] as FsmParam[];
      if (i >= 0 && from?.length) this.set(store, this.fsm.read(from[i]));
      this.finish();
    }
  });
}

setFsmVar("SetFsmVector3");

/** RayCast2d that stores the fraction and the distance, and casts again every `repeatInterval` frames. */
registerAction("RayCast2dV2", class extends Action {
  private repeat = 0;
  onEnter() {
    this.cast();
    if (num(this, "repeatInterval") === 0) this.finish();
  }
  onUpdate() {
    if (--this.repeat === 0) this.cast();
  }
  private cast() {
    this.repeat = num(this, "repeatInterval");
    const dist = num(this, "distance"), from = this.ownerTarget("fromGameObject"), p = vec3(this, "fromPosition"), dir = vec3(this, "direction");
    if (!dist) return;
    const l = Math.hypot(dir.x, dir.y) || 1;
    let d = { x: dir.x / l, y: dir.y / l };
    if (from && this.raw<number>("space") === 1) {
      const r = from.worldRot * D2R, x = d.x * (from.ry === 180 ? -1 : 1);
      d = { x: x * Math.cos(r) - d.y * Math.sin(r), y: x * Math.sin(r) + d.y * Math.cos(r) };
    }
    let mask = 0;
    for (const k of (this.params.layerMask as FsmParam[]) ?? []) mask |= 1 << (this.fsm.read(k, 0) as number);
    if (this.get<boolean>("invertMask", false)) mask = ~mask;
    const hit = this.fsm.graph.world.raycast({ x: p.x + (from?.x ?? 0), y: p.y + (from?.y ?? 0) }, d, dist > 0 ? dist : Infinity, mask);
    this.set("storeDidHit", !!hit);
    if (!hit) return;
    this.set("storeHitObject", this.fsm.graph.colliderGO(hit.collider));
    this.set("storeHitPoint", { ...hit.point });
    this.set("storeHitNormal", { ...hit.normal });
    this.set("storeHitDistance", dist > 0 ? hit.distance / dist : 0);
    this.set("storeDistance", hit.distance);
    this.event(this.ev("hitEvent"));
  }
});

// ------------------------------------------------------------- health

const onHealth = (name: string, fn: (a: Action, h: NonNullable<GO["health"]>) => void) =>
  registerAction(name, class extends Action {
    onEnter() {
      const h = this.ownerTarget("target")?.health;
      if (h) fn(this, h);
      this.finish();
    }
  });
onHealth("SetIsDead", (a, h) => (h.isDead = !!a.get<boolean>("setValue")));
onHealth("SetDamageOverride", (a, h) => (h.damageOverride = !!a.get<boolean>("damageOverride")));
onHealth("SetSpecialDeath", (a, h) => !a.isNone("hasSpecialDeath") && (h.hasSpecialDeath = !!a.get<boolean>("hasSpecialDeath")));

registerAction("GetHPEveryFrame", class extends Action {
  onUpdate() {
    const h = this.ownerTarget("target")?.health;
    if (h) this.set("storeValue", h.hp);
  }
});

registerAction("BeginRecoil", class extends Action {
  onEnter() {
    const d = ((num(this, "attackDirection") % 360) + 360) % 360;
    const go = this.ownerTarget("target");
    if (go?.recoil) go.graph.beginRecoil(go, d < 45 || d >= 315 ? 0 : d < 135 ? 1 : d < 225 ? 2 : 3, num(this, "attackMagnitude"));
    this.finish();
  }
});

// ------------------------------------------------------------- flow

registerAction("RandomWait", class extends Action {
  private time = 0;
  private timer = 0;
  private start = 0;
  onEnter() {
    this.time = rand(num(this, "min"), num(this, "max"));
    this.timer = 0;
    this.start = Time.unscaledTime;
    if (this.time > 0) return;
    this.event(this.ev("finishEvent"));
    this.finish();
  }
  onUpdate() {
    if (this.raw<boolean>("realTime")) this.timer = Time.unscaledTime - this.start;
    else this.timer += Time.deltaTime;
    if (this.timer < this.time) return;
    this.finish();
    this.event(this.ev("finishEvent"));
  }
});

registerAction("GotoPreviousState", class extends Action {
  onEnter() {
    this.fsm.gotoPreviousState();
    this.finish();
  }
});

registerAction("FinishFSM", class extends Action {
  onEnter() {
    this.fsm.stop();
  }
});

registerAction("EnableFSM", class extends Action {
  private target() {
    const go = this.ownerTarget(), name = this.get<string>("fsmName", "");
    return (name ? go?.fsm(name) : go?.fsms[0]) ?? null;
  }
  onEnter() {
    this.target()?.setEnabled(!!this.get<boolean>("enable"));
    this.finish();
  }
  onExit() {
    if (this.get<boolean>("resetOnExit", false)) this.target()?.setEnabled(!this.get<boolean>("enable"));
  }
});

registerAction("SendEventByNameV2", class extends Action {
  private delayed: { sent: boolean } | null = null;
  onEnter() {
    const target = this.params.eventTarget as EventTargetParam, name = this.get<string>("sendEvent"), delay = num(this, "delay");
    if (delay >= 0.001) {
      this.delayed = this.fsm.delayedEvent(target, name, delay);
      return;
    }
    this.fsm.eventTo(target, name);
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    if (this.raw<boolean>("everyFrame")) this.fsm.eventTo(this.params.eventTarget as EventTargetParam, this.get<string>("sendEvent"));
    else if (this.delayed?.sent) this.finish();
  }
});

registerAction("SendTrigger2DEvent", class extends TriggerEventBase {
  matches(other: GO) {
    return this.tagOk(other, false) && (this.isNone("collideLayer") || other.layer === num(this, "collideLayer"));
  }
  protected send() {
    this.fsm.eventTo(this.params.eventTarget as EventTargetParam, this.ev("sendEvent") ?? "");
  }
});

registerAction("SendEventToRegister", class extends Action {
  onEnter() {
    this.fsm.graph.sendToRegister(this.get<string>("eventName"));
    this.finish();
  }
});

registerAction("SendEventToRegisterV2", class extends Action {
  onEnter() {
    this.fsm.graph.sendToRegister(this.get<string>("EventName"), this.ownerTarget("ExcludeTarget"));
    this.finish();
  }
});

registerAction("AddEventRegister", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target"), event = this.get<string>("eventName", ""), r = this.fsm.graph.registers;
    if (go && event && !r.some((x) => x.go === go && x.event === event)) r.push({ go, event });
    this.finish();
  }
});

registerAction("SendMessageByTag", class extends Action {
  onEnter() {
    const tag = this.get<string>("tag"), message = this.get<string>("message");
    for (const o of this.fsm.graph.objects) if (o.tag === tag && o.activeInHierarchy) o.messages.get(message)?.();
  }
});

registerAction("CallStaticMethod", class extends Action {
  onEnter() {
    this.fsm.graph.statics.get(this.get<string>("methodName"))?.();
    this.finish();
  }
});

for (const [n, key] of [["ListenForAttack", "attack"], ["ListenForJump", "jump"], ["ListenForCast", "cast"], ["ListenForLeft", "left"], ["ListenForRight", "right"]] as const) {
  registerAction(n, class extends Action {
    onUpdate() {
      const a = host(this).input?.(key);
      if (!a) return;
      if (a.wasPressed) this.event(this.ev("wasPressed"));
      if (a.wasReleased) this.event(this.ev("wasReleased"));
      this.event(this.ev(a.isPressed ? "isPressed" : "isNotPressed"));
    }
  });
}

/** TrackTriggerObjects: how many objects are inside the trigger. */
registerAction("AddTrackTrigger", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target");
    if (go) go.triggerEvents = true;
    this.finish();
  }
});

registerAction("CheckTrackTriggerCount", class extends Action {
  private check() {
    const inside = [...(this.ownerTarget("target")?.triggerContacts ?? [])].filter((o) => o.activeInHierarchy).length, n = num(this, "count");
    return [inside === n, inside < n, inside > n, inside <= n, inside >= n][this.raw<number>("test")];
  }
  onEnter() {
    if (this.check()) this.event(this.ev("successEvent"));
    else if (this.raw<boolean>("everyFrame")) return;
    this.finish();
  }
  onFixedUpdate() {
    if (this.raw<boolean>("everyFrame") && this.check()) this.event(this.ev("successEvent"));
  }
});

// ------------------------------------------------------------- Godhome, PlayerData

registerAction("CheckGGBossLevel", class extends Action {
  onEnter() {
    const level = host(this).bossLevel;
    this.event(this.ev(level === null ? "notGG" : `level${level + 1}`));
    this.finish();
  }
});

/** CheckFsmStateAction: not in a Pantheon. */
for (const n of ["GGCheckBossSequenceList", "GGCheckIsBossRushMode"]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.set("storeValue", false);
      this.event(this.ev("falseEvent"));
      this.finish();
    }
  });
}

/** Instantiates them ahead of time, asleep: here the array holds the prefab and each one is made when it is taken. */
registerAction("PreSpawnGameObjects", class extends Action {
  onEnter() {
    const n = this.get<number>("spawnAmount", 0) * this.get<number>("spawnAmountMultiplier", 0), prefab = this.get<{ name?: string } | null>("prefab");
    if (prefab?.name && n > 0) this.set("storeArray", Array.from({ length: n }, () => prefab.name));
    this.finish();
  }
});

registerAction("GetNextPreSpawnedGameObject", class extends Action {
  onEnter() {
    const list = this.get<unknown>("storedArray"), i = this.get<number>("currentIndex", 0);
    if (Array.isArray(list) && i < list.length) {
      const at = vec3(this, "spawnPosition");
      this.set("storeObject", host(this).spawn(list[i] as string, at, 0, at.z));
      this.set("currentIndex", i + 1);
    }
    this.finish();
  }
});

/** TrackSpawnedEnemies: the enemies a summoner has called, or those its EnemySpawners turn into. */
const tracked = new WeakMap<GO, GO[]>();
registerAction("TrackSpawnedEnemiesAdd", class extends Action {
  onEnter() {
    const go = this.ownerTarget("Target"), enemy = this.goParam("SpawnedEnemy");
    if (go && enemy) {
      const list = tracked.get(go) ?? [];
      tracked.set(go, list);
      const add = (e: GO) => e.health && list.push(e);
      if (!this.get<boolean>("UsesEnemySpawner", false as never)) add(enemy);
      else (enemy.components.get("EnemySpawner") as { spawned: ((e: GO) => void)[] } | undefined)?.spawned.push(add);
    }
    this.finish();
  }
});

registerAction("TrackSpawnedEnemiesGetInfo", class extends Action {
  onEnter() {
    const go = this.ownerTarget("Target"), list = go && tracked.get(go);
    if (list) {
      this.set("TotalTracked", list.length);
      this.set("TotalAlive", list.filter((e) => !e.destroyed && e.health!.hp > 0).length);
    }
    this.finish();
  }
});

for (const n of ["VibrationPlayerPlay", "VibrationPlayerStop"]) registerAction(n, class extends Action {
  onEnter() {
    this.finish();
  }
});

registerAction("WaitForBossLoad", class extends Action {
  onEnter() {
    this.event(this.ev("sendEvent"));
    this.finish();
  }
});

registerAction("GetPlayerDataBool", class extends Action {
  onEnter() {
    this.set("storeValue", !!host(this).playerData?.getBool(this.get<string>("boolName")));
    this.finish();
  }
});

for (const n of ["IncrementPlayerDataInt", "PlayerDataIntAdd"]) {
  registerAction(n, class extends Action {
    onEnter() {
      const pd = host(this).playerData, name = this.get<string>("intName");
      pd?.setInt(name, (pd.getInt?.(name) ?? 0) + (n === "PlayerDataIntAdd" ? num(this, "amount") : 1));
      this.finish();
    }
  });
}

// ------------------------------------------------------------- looks and sound

registerAction("Tk2dStopAnimation", class extends Action {
  onEnter() {
    this.ownerTarget()?.anim?.stop();
    this.finish();
  }
});

registerAction("PlayParticleEmitterInState", class extends Action {
  onEnter() {
    this.ownerTarget()?.particles?.burst(0);
  }
  onExit() {
    this.ownerTarget()?.particles?.stop?.();
  }
});

registerAction("SetAudioVolume", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go || this.isNone("volume")) return;
    go.audioVolume = num(this, "volume");
    if (go.audioHandle?.gain) go.audioHandle.gain.value = go.audioVolume;
  }
});

registerAction("ColorInterpolate", class extends Action {
  private t = 0;
  private colors() {
    return ((this.params.colors as FsmParam[]) ?? []).map((c) => this.fsm.read(c) as Record<"r" | "g" | "b" | "a", number>);
  }
  onEnter() {
    this.t = 0;
    const c = this.colors();
    if (c.length) this.set("storeColor", c[0]);
    if (c.length < 2) this.finish();
  }
  onUpdate() {
    this.t += this.raw<boolean>("realTime") ? Time.unscaledDeltaTime : Time.deltaTime;
    const c = this.colors(), time = num(this, "time");
    if (this.t > time) {
      this.finish();
      this.set("storeColor", c[c.length - 1]);
      this.event(this.ev("finishEvent"));
      return;
    }
    const k = ((c.length - 1) * this.t) / time, a = c[Math.floor(k)], b = c[Math.ceil(k)], f = k - Math.floor(k);
    this.set("storeColor", { r: a.r + (b.r - a.r) * f, g: a.g + (b.g - a.g) * f, b: a.b + (b.b - a.b) * f, a: a.a + (b.a - a.a) * f });
  }
});

interface Fades { FadeUp(): void; FadeDown(fast?: boolean): void }
registerAction("FadeGroupUp", class extends Action {
  onEnter() {
    (this.ownerTarget("target")?.components.get("FadeGroup") as Fades | undefined)?.FadeUp();
    this.finish();
  }
});
registerAction("FadeGroupDown", class extends Action {
  onEnter() {
    (this.ownerTarget("target")?.components.get("FadeGroup") as Fades | undefined)?.FadeDown(!!this.get<boolean>("fast", false));
    this.finish();
  }
});

registerAction("iTweenRotateBy", class extends TweenAction {
  readonly type = "rotate";
  begin(go: GO) {
    let prev = 0; // (amount is in turns)
    return {
      from: { x: 0, y: 0, z: 0 }, to: { x: 0, y: 0, z: vec3(this, "vector").z * 360 },
      apply: (v: { z: number }) => {
        go.rot += v.z - prev;
        prev = v.z;
      },
    };
  }
});

registerAction("iTweenRotateTo", class extends TweenAction {
  readonly type = "rotate";
  begin(go: GO) {
    const world = (this.raw<number>("space") ?? 0) === 0, ref = this.goParam("transformRotation");
    const from = world ? go.worldRot : go.rot, to = vec3(this, "vectorRotation").z + (ref ? (world ? ref.worldRot : ref.rot) : 0);
    // the short way round
    const d = ((((to - from) % 360) + 540) % 360) - 180;
    return {
      from: { x: 0, y: 0, z: from }, to: { x: 0, y: 0, z: from + d },
      apply: (v: { z: number }) => void (go.rot = v.z - (world && go.parent ? go.parent.worldRot : 0)),
    };
  }
});

registerAction("iTweenFadeTo", class extends TweenAction {
  readonly type = "fade";
  begin(go: GO) {
    const all: { go: GO; a: number }[] = [], children = this.isNone("includeChildren") || !!this.get<boolean>("includeChildren"), to = num(this, "alpha");
    const add = (g: GO) => {
      all.push({ go: g, a: g.color[3] });
      if (children) g.children.forEach(add);
    };
    add(go);
    return {
      from: { x: 0, y: 0, z: 0 }, to: { x: 1, y: 0, z: 0 },
      apply: (v: { x: number }) => {
        for (const o of all) o.go.color = [o.go.color[0], o.go.color[1], o.go.color[2], o.a + (to - o.a) * v.x];
      },
    };
  }
});

/** Grimm's bow, the only Animator state something waits for, is a tk2d clip's length away from nothing: the event comes at once. */
registerAction("AnimatorPlayStateWait", class extends Action {
  onUpdate() {
    this.event(this.ev("finishEvent"));
  }
});

// menus, messages, saving, footsteps, memory: nothing to do in a practice arena
for (const n of [
  "BeginSceneTransition", "Comment", "CreatePoolObjects", "CreateUIMsgGetItem", "ForceHeroFootstepSound", "GetPlayerDataString", "GlowResponseEnd", "HidePromptMarker",
  "PreBuildTK2DSprites", "PreSpawnCorpse", "SetPlayerDataString", "SetStaticVariable", "SetTextMeshProAlignment", "SetTextMeshProText", "ShowPromptMarker",
  "GetLanguageString", "GetCurrentMusicCueName",
]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.finish();
    }
  });
}


registerAction("SetGameObjectSelf", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) this.set("variable", go);
    this.finish();
  }
});

/** The item in Grimm's chest after his fight: its menu and icon are not shown here. */
for (const n of ["ListenForInventory", "SetSpriteRendererSprite"]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.finish();
    }
  });
}
