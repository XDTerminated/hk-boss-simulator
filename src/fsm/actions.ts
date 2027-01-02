// PlayMaker / Hollow Knight FSM actions, ported from reference/decompiled/actions/*.cs.
// What the bosses added later need on top is in bossActions.ts; an unknown action logs once and finishes immediately.
import { type ContactEvent, FIXED_DT, type Vec2 } from "../engine/physics";
import { Time } from "../engine/time";
import type { AttackTypes, HitInstance } from "../enemy/healthManager";
import type { GO } from "./gameObject";
import { Action, lastEventSender, registerAction } from "./runtime";
import { AlertRange, LineOfSightDetector, StopReasons, type Walker } from "./walker";
import type { FsmParam, EventTargetParam, ObjRef } from "./types";

const D2R = Math.PI / 180;
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const host = (a: Action) => a.fsm.graph.host;

/** Base for actions with an optional everyFrame flag. */
export abstract class EveryFrame extends Action {
  get everyFrame() {
    return !!this.raw<boolean>("everyFrame");
  }
  abstract tick(): void;
  onEnter() {
    this.tick();
    if (!this.everyFrame) this.finish();
  }
  onUpdate() {
    this.tick();
  }
}

// ------------------------------------------------------------- logic

registerAction("BoolTest", class extends EveryFrame {
  tick() {
    this.event(this.get<boolean>("boolVariable") ? this.ev("isTrue") : this.ev("isFalse"));
  }
});

registerAction("FloatCompare", class extends EveryFrame {
  tick() {
    const a = this.get<number>("float1"), b = this.get<number>("float2"), tol = this.get<number>("tolerance", 0);
    if (Math.abs(a - b) <= tol) this.event(this.ev("equal"));
    else if (a < b) this.event(this.ev("lessThan"));
    else if (a > b) this.event(this.ev("greaterThan"));
  }
});

registerAction("IntCompare", class extends EveryFrame {
  tick() {
    const a = this.get<number>("integer1"), b = this.get<number>("integer2");
    if (a === b) this.event(this.ev("equal"));
    else if (a < b) this.event(this.ev("lessThan"));
    else this.event(this.ev("greaterThan"));
  }
});

registerAction("StringCompare", class extends EveryFrame {
  tick() {
    this.event(this.get<string>("stringVariable") === this.get<string>("compareTo") ? this.ev("equalEvent") : this.ev("notEqualEvent"));
  }
});

registerAction("FloatSwitch", class extends EveryFrame {
  tick() {
    if (this.isNone("floatVariable")) return;
    const v = this.get<number>("floatVariable");
    const lt = (this.params.lessThan as unknown[]) ?? [];
    const evs = (this.params.sendEvent as (string | null)[]) ?? [];
    for (let i = 0; i < lt.length; i++) {
      if (v < (this.fsm.read(lt[i] as never, 0) as number)) {
        this.event(evs[i]);
        break;
      }
    }
  }
});

registerAction("RandomFloat", class extends Action {
  onEnter() {
    this.set("storeResult", rand(this.get("min"), this.get("max")));
    this.finish();
  }
});

/** ActionHelpers.GetRandomWeightedIndex */
function weightedIndex(weights: number[]) {
  const sum = weights.reduce((s, w) => s + w, 0);
  let r = Math.random() * sum;
  for (let i = 0; i < weights.length; i++) {
    if (r < weights[i]) return i;
    r -= weights[i];
  }
  return -1;
}

registerAction("SendRandomEventV2", class extends Action {
  onEnter() {
    const events = this.params.events as (string | null)[];
    const weights = (this.params.weights as unknown[]).map((w) => this.fsm.read(w as never, 1) as number);
    const tracking = this.params.trackingInts as never[];
    const max = (this.params.eventMax as unknown[]).map((m) => this.fsm.read(m as never, 0) as number);
    for (let guard = 0; guard < 1000; guard++) {
      const i = weightedIndex(weights);
      if (i !== -1 && (this.fsm.read(tracking[i], 0) as number) < max[i]) {
        const value = (this.fsm.read(tracking[i], 0) as number) + 1;
        for (const t of tracking) this.fsm.write(t, 0);
        this.fsm.write(tracking[i], value);
        this.event(events[i]);
        break;
      }
    }
    this.finish();
  }
});

// math
const mathOp = (name: string, varName: string, operand: string, op: (a: number, b: number) => number, perSecondable = false) =>
  registerAction(name, class extends EveryFrame {
    tick() {
      let b = this.get<number>(operand);
      if (perSecondable && this.raw<boolean>("perSecond")) b *= Time.deltaTime;
      this.set(varName, op(this.get<number>(varName), b));
    }
  });
mathOp("FloatAdd", "floatVariable", "add", (a, b) => a + b, true);
mathOp("FloatSubtract", "floatVariable", "subtract", (a, b) => a - b, true);
mathOp("FloatMultiply", "floatVariable", "multiplyBy", (a, b) => a * b);
mathOp("FloatDivide", "floatVariable", "divideBy", (a, b) => a / b);
mathOp("IntAdd", "intVariable", "add", (a, b) => Math.trunc(a + b));

registerAction("FloatClamp", class extends EveryFrame {
  tick() {
    this.set("floatVariable", Math.min(this.get("maxValue"), Math.max(this.get("minValue"), this.get<number>("floatVariable"))));
  }
});

const setter = (name: string, varName: string, valueName: string) =>
  registerAction(name, class extends EveryFrame {
    tick() {
      this.set(varName, this.get(valueName));
    }
  });
setter("SetFloatValue", "floatVariable", "floatValue");
setter("SetIntValue", "intVariable", "intValue");
setter("SetBoolValue", "boolVariable", "boolValue");
setter("SetStringValue", "stringVariable", "stringValue");

registerAction("SetGameObject", class extends EveryFrame {
  tick() {
    // a prefab reference (no scene instance) is stored as-is: spawn actions read its name
    const v = this.fsm.read(this.p("gameObject"), null);
    this.set("variable", this.fsm.resolveGO(v) ?? (v && typeof v === "object" && "pathID" in (v as object) ? v : null));
  }
});

/** EaseFsmAction with its EaseFloat and EaseColor subclasses: 1 or 4 channels. */
abstract class EaseAction extends Action {
  abstract readonly variable: string;
  abstract read(name: string): number[];
  abstract write(v: number[]): void;
  private t = 0;
  private delay = 0;
  private running = false;
  private finishNext = false;
  /** EaseFloat.OnEnter keeps them: fromValue is often the eased variable itself. */
  private from: number[] = [];
  private to: number[] = [];
  onEnter() {
    this.from = this.read("fromValue");
    this.to = this.read("toValue");
    this.t = 0;
    this.delay = this.get<number>("delay", 0) ?? 0;
    this.running = this.finishNext = false;
    this.write(this.from);
  }
  onUpdate() {
    // EaseFsmAction.OnUpdate: the delay is counted down to below 0 (at least one Update) before the ease starts
    if (!this.running) {
      if (this.delay >= 0) {
        this.delay -= this.raw<boolean>("realTime") ? Time.unscaledDeltaTime : Time.deltaTime;
        return;
      }
      this.running = true;
    }
    // EaseFloat.OnUpdate: finishes on the Update after the target was reached
    if (this.finishNext) {
      this.finish();
      this.event(this.ev("finishEvent"));
      return;
    }
    const dur = this.get<number>("time");
    this.t += this.raw<boolean>("realTime") ? Time.unscaledDeltaTime : Time.deltaTime;
    const k = dur > 0 ? Math.min(1, this.t / dur) : 1;
    const label = (this.params.easeType as { label?: string } | undefined)?.label ?? "linear";
    const e = (EASE[label] ?? EASE.linear)(this.get<boolean>("reverse", false) ? 1 - k : k);
    this.write(this.from.map((f, i) => f + (this.to[i] - f) * e));
    if (k >= 1) this.finishNext = true;
  }
}

registerAction("EaseFloat", class extends EaseAction {
  readonly variable = "floatVariable";
  read(name: string) {
    return [this.get<number>(name)];
  }
  write(v: number[]) {
    this.set(this.variable, v[0]);
  }
});

interface Rgba { r: number; g: number; b: number; a: number }
registerAction("EaseColor", class extends EaseAction {
  readonly variable = "colorVariable";
  read(name: string) {
    const c = this.get<Rgba>(name);
    return [c.r, c.g, c.b, c.a];
  }
  write([r, g, b, a]: number[]) {
    this.set(this.variable, { r, g, b, a });
  }
});

// ------------------------------------------------------------- flow

registerAction("Wait", class extends Action {
  private timer = 0;
  private start = 0;
  onEnter() {
    if (this.get<number>("time") <= 0) {
      this.event(this.ev("finishEvent"));
      this.finish();
      return;
    }
    this.timer = 0;
    this.start = Time.unscaledTime;
  }
  onUpdate() {
    if (this.raw<boolean>("realTime")) this.timer = Time.unscaledTime - this.start;
    else this.timer += Time.deltaTime;
    if (this.timer >= this.get<number>("time")) {
      this.finish();
      this.event(this.ev("finishEvent"));
    }
  }
});

registerAction("NextFrameEvent", class extends Action {
  onUpdate() {
    this.finish();
    this.event(this.ev("sendEvent"));
  }
});

registerAction("GGCheckIfBossScene", class extends Action {
  onEnter() {
    this.event(host(this).bossLevel !== null ? this.ev("bossSceneEvent") : this.ev("regularSceneEvent"));
    this.finish();
  }
});

registerAction("CheckIsChineseBuild", class extends Action {
  onEnter() {
    this.event(this.ev("falseEvent"));
    this.finish();
  }
});

registerAction("WaitForFinishedEnteringScene", class extends Action {
  onEnter() {
    this.event(this.ev("sendEvent"));
    this.finish();
  }
});

registerAction("SendEventByName", class extends Action {
  private delayed: object | null = null;
  onEnter() {
    const target = this.params.eventTarget as EventTargetParam;
    const name = this.get<string>("sendEvent");
    const delay = this.get<number>("delay", 0);
    if (delay < 0.001) {
      this.fsm.eventTo(target, name);
      if (!this.raw<boolean>("everyFrame")) this.finish();
    } else {
      this.delayed = this.fsm.delayedEvent(target, name, delay);
    }
  }
  onUpdate() {
    if (!this.raw<boolean>("everyFrame")) {
      if (this.delayed && (this.delayed as { sent: boolean }).sent) this.finish();
    } else {
      this.fsm.eventTo(this.params.eventTarget as EventTargetParam, this.get<string>("sendEvent"));
    }
  }
});

registerAction("SendEvent", class extends Action {
  onEnter() {
    const target = this.params.eventTarget as EventTargetParam;
    const name = this.ev("sendEvent");
    const delay = this.get<number>("delay", 0);
    if (name) {
      if (delay < 0.001) this.fsm.eventTo(target, name);
      else this.fsm.delayedEvent(target, name, delay);
    }
    this.finish();
  }
});

// ------------------------------------------------------------- game objects

registerAction("GetOwner", class extends Action {
  onEnter() {
    this.set("storeGameObject", this.owner);
    this.finish();
  }
});

registerAction("GetHero", class extends Action {
  onEnter() {
    this.set("storeResult", host(this).hero);
    this.finish();
  }
});

registerAction("FindGameObject", class extends Action {
  onEnter() {
    const name = this.get<string>("objectName", "");
    const tag = this.get<string>("withTag", "Untagged");
    const g = this.fsm.graph;
    let found: GO | null;
    if (tag !== "Untagged") found = name ? g.objects.find((o) => o.tag === tag && o.name === name && o.activeInHierarchy) ?? null : g.findByTag(tag);
    else found = g.objects.find((o) => o.name === name && o.activeInHierarchy) ?? null;
    this.set("store", found);
    this.finish();
  }
});

registerAction("FindChild", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    this.set("storeResult", go?.find(this.get<string>("childName")) ?? null);
    this.finish();
  }
});

function findChildRecursive(go: GO, name: string, tag: string): GO | null {
  for (const c of go.children) {
    if ((!name || c.name === name) && (tag === "Untagged" || c.tag === tag)) return c;
    const r = findChildRecursive(c, name, tag);
    if (r) return r;
  }
  return null;
}

registerAction("GetChild", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    this.set("storeResult", go ? findChildRecursive(go, this.get<string>("childName", ""), this.get<string>("withTag", "Untagged")) : null);
    this.finish();
  }
});

registerAction("GetParent", class extends Action {
  onEnter() {
    this.set("storeResult", this.ownerTarget()?.parent ?? null);
    this.finish();
  }
});

registerAction("SetParent", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    const parent = this.goParam("parent");
    if (go && go.parent !== parent) {
      go.setParent(parent);
      if (this.get<boolean>("resetLocalPosition", false)) go.lx = go.ly = 0;
      if (this.get<boolean>("resetLocalRotation", false)) go.rot = 0;
      go.syncBodyShape();
    }
    this.finish();
  }
});

registerAction("ActivateGameObject", class extends Action {
  private target: GO | null = null;
  onEnter() {
    this.target = this.ownerTarget();
    this.apply(this.get<boolean>("activate"));
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    this.apply(this.get<boolean>("activate"));
  }
  onExit() {
    if (this.raw<boolean>("resetOnExit")) this.apply(!this.get<boolean>("activate"));
  }
  private apply(v: boolean) {
    const go = this.target;
    if (!go) return;
    if (this.get<boolean>("recursive")) {
      const rec = (g: GO) => { g.setActive(v); g.children.forEach(rec); };
      rec(go);
    } else go.setActive(v);
  }
});

registerAction("DestroyObject", class extends Action {
  onEnter() {
    const go = this.goParam("gameObject");
    const delay = this.get<number>("delay", 0);
    if (go) {
      if (delay <= 0) go.destroy();
      else setTimeoutScaled(go, delay);
    }
    this.finish();
  }
});

/** Destroy after scaled time (Object.Destroy(go, delay)). */
function setTimeoutScaled(go: GO, delay: number) {
  go.graph.pendingDestroy.push({ go, t: delay });
}

registerAction("DestroySelf", class extends Action {
  onEnter() {
    this.owner.destroy();
    this.finish();
  }
});

export const setFsmVar = (name: string) =>
  registerAction(name, class extends EveryFrame {
    tick() {
      const go = this.ownerTarget();
      if (!go) return;
      const fsmName = this.get<string>("fsmName", "");
      const varName = this.get<string>("variableName");
      const value = this.get("setValue");
      for (const h of go.nativeVarSetters) h(fsmName, varName, value);
      const f = fsmName ? go.fsms.find((x) => x.name === fsmName) : go.fsms[0];
      const v = f?.vars.get(varName);
      if (v) v.value = value;
    }
  });
setFsmVar("SetFsmBool");
setFsmVar("SetFsmInt");
setFsmVar("SetFsmFloat");
setFsmVar("SetFsmString");
setFsmVar("SetFsmGameObject");

// ------------------------------------------------------------- transform

registerAction("GetPosition", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const local = this.raw<number>("space") === 1;
    const { x, y } = local ? go.localPosition : go, z = local ? go.lz : go.z;
    this.set("vector", { x, y, z });
    this.set("x", x);
    this.set("y", y);
    this.set("z", z);
  }
});

registerAction("SetPosition", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const local = this.raw<number>("space") === 1;
    const { x: cx, y: cy } = local ? go.localPosition : go;
    const v = this.isNone("vector") ? { x: cx, y: cy } : (this.get<Vec2>("vector") ?? { x: cx, y: cy });
    const x = this.isNone("x") ? v.x : this.get<number>("x");
    const y = this.isNone("y") ? v.y : this.get<number>("y");
    if (local) go.setLocalPosition(x, y);
    else go.setPosition(x, y);
  }
});

registerAction("GetScale", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    this.set("vector", { x: go.sx, y: go.sy, z: 1 });
    this.set("xScale", go.sx);
    this.set("yScale", go.sy);
    this.set("zScale", 1);
  }
});

registerAction("SetScale", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const v = this.isNone("vector") ? null : this.get<{ x: number; y: number }>("vector");
    const x = !this.isNone("x") ? this.get<number>("x") : v ? v.x : go.sx;
    const y = !this.isNone("y") ? this.get<number>("y") : v ? v.y : go.sy;
    go.sx = x;
    go.sy = y;
    go.syncBodyShape();
  }
});

registerAction("Translate", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const k = this.raw<boolean>("perSecond") ? Time.deltaTime : 1;
    const dx = (this.isNone("x") ? 0 : this.get<number>("x")) * k;
    const dy = (this.isNone("y") ? 0 : this.get<number>("y")) * k;
    go.setPosition(go.x + dx, go.y + dy);
  }
});

registerAction("GetDistance", class extends EveryFrame {
  tick() {
    const a = this.ownerTarget(), b = this.goParam("target");
    if (!a || !b) return;
    this.set("storeResult", Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  }
});

registerAction("GetAngleToTarget2D", class extends EveryFrame {
  tick() {
    const self = this.ownerTarget(), t = this.goParam("target");
    if (!self || !t) return;
    const ox = this.isNone("offsetX") ? 0 : this.get<number>("offsetX");
    const oy = this.isNone("offsetY") ? 0 : this.get<number>("offsetY");
    let a = Math.atan2(t.y + oy - self.y, t.x + ox - self.x) / D2R;
    while (a < 0) a += 360;
    this.set("storeAngle", a);
  }
});

registerAction("ObjectJitter", class extends Action {
  private sx = 0;
  private sy = 0;
  onEnter() {
    const go = this.ownerTarget();
    if (go) {
      this.sx = go.x;
      this.sy = go.y;
    }
  }
  onFixedUpdate() {
    const go = this.ownerTarget();
    if (!go) return;
    const x = this.get<number>("x", 0), y = this.get<number>("y", 0);
    if (this.get<boolean>("allowMovement")) go.setPosition(go.x + rand(-x, x), go.y + rand(-y, y));
    else go.setPosition(this.sx + rand(-x, x), this.sy + rand(-y, y));
  }
});

registerAction("FaceObject", class extends Action {
  private xScale = 1;
  onEnter() {
    const a = this.goParam("objectA");
    if (!a || !a.anim) return this.finish();
    this.xScale = Math.abs(a.sx);
    this.face();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    this.face();
  }
  private face() {
    const a = this.goParam("objectA"), b = this.goParam("objectB");
    if (!a || !b) return this.finish();
    const right = this.get<boolean>("spriteFacesRight");
    const want = a.x < b.x ? (right ? this.xScale : -this.xScale) : right ? -this.xScale : this.xScale;
    if (Math.abs(a.sx - want) > 1e-6) {
      a.setScaleX(want);
      if (this.raw<boolean>("resetFrame") && a.anim?.currentClip) a.anim.playFromFrame(a.anim.currentClip.name, 0);
      if (this.raw<boolean>("playNewAnimation")) a.anim?.play(this.get<string>("newAnimationClip"));
    }
  }
});

registerAction("FaceDirection", class extends Action {
  private xScale = 1;
  onEnter() {
    const go = this.ownerTarget();
    if (!go) return this.finish();
    this.xScale = Math.abs(go.sx);
    this.face();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    this.face();
  }
  private face() {
    const go = this.ownerTarget();
    if (!go?.body) return;
    const right = this.get<boolean>("spriteFacesRight");
    const want = go.body.vx > 0 ? (right ? this.xScale : -this.xScale) : right ? -this.xScale : this.xScale;
    if (go.sx !== want) go.setScaleX(want);
  }
});

// ------------------------------------------------------------- rigidbody

/** RigidBody2dActionBase-style velocity setters run in FixedUpdate when everyFrame. */
export abstract class BodyAction extends Action {
  get everyFrame() {
    return !!this.raw<boolean>("everyFrame");
  }
  abstract apply(go: GO): void;
  onEnter() {
    const go = this.ownerTarget();
    if (go) this.apply(go);
    if (!this.everyFrame) this.finish();
  }
  onFixedUpdate() {
    const go = this.ownerTarget();
    if (go) this.apply(go);
    if (!this.everyFrame) this.finish();
  }
}

registerAction("SetVelocity2d", class extends BodyAction {
  apply(go: GO) {
    const b = go.body ?? go.outsideBody;
    if (!b) return;
    let vx = b.vx, vy = b.vy;
    if (!this.isNone("vector")) {
      const v = this.get<Vec2>("vector");
      vx = v.x;
      vy = v.y;
    }
    if (!this.isNone("x")) vx = this.get<number>("x");
    if (!this.isNone("y")) vy = this.get<number>("y");
    b.vx = vx;
    b.vy = vy;
  }
});

registerAction("SetVelocityAsAngle", class extends BodyAction {
  apply(go: GO) {
    const a = this.get<number>("angle") * D2R, s = this.get<number>("speed");
    go.setVelocity(s * Math.cos(a), s * Math.sin(a));
  }
});

registerAction("GetVelocity2d", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go?.body) return;
    this.set("vector", { x: go.body.vx, y: go.body.vy });
    this.set("x", go.body.vx);
    this.set("y", go.body.vy);
  }
});

registerAction("DecelerateV2", class extends Action {
  onEnter() {
    this.decel();
  }
  onFixedUpdate() {
    this.decel();
  }
  private decel() {
    const go = this.ownerTarget();
    if (!go?.body) return;
    const d = this.get<number>("deceleration");
    go.body.vx *= d;
    go.body.vy *= d;
  }
});

registerAction("SetCollider", class extends Action {
  onEnter() {
    const go = this.ownerTarget()?.colliderPart("box");
    if (go) {
      go.colliderEnabled = this.get<boolean>("active");
      if (go.terrainCollider) go.terrainCollider.enabled = go.colliderEnabled;
    }
    this.finish();
  }
});

registerAction("SetMeshRenderer", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) go.meshVisible = this.get<boolean>("active");
    this.finish();
  }
});

// ------------------------------------------------------------- collisions

/**
 * CheckCollisionSide(+Enter): raycasts 0.08 out of each side of the collider bounds. The Stay variant also re-checks
 * every Update while any side was last found touching; the hit flags live in the action's FsmBools (even when they are
 * None) and survive leaving the state, so re-entering e.g. Gruz's Charge next to a wall ends it without a new contact.
 */
abstract class CollisionSideBase extends Action {
  private handler = (c: ContactEvent) => this.onContact(c);
  abstract readonly enter: boolean;
  private hits: Record<string, boolean> = {};
  onEnter() {
    (this.enter ? this.owner.onCollisionEnter : this.owner.onCollisionStay).add(this.handler);
  }
  onExit() {
    (this.enter ? this.owner.onCollisionEnter : this.owner.onCollisionStay).delete(this.handler);
  }
  onUpdate() {
    if (this.enter || !Object.values(this.hits).some(Boolean)) return;
    this.checkTouching(this.raw<boolean>("otherLayer") ? this.raw<number>("otherLayerNumber") : 8);
  }
  private onContact(c: ContactEvent) {
    const otherLayer = this.raw<boolean>("otherLayer");
    const layer = otherLayer ? this.raw<number>("otherLayerNumber") : 8;
    if (!otherLayer && c.collider.layer !== 8) return;
    this.checkTouching(layer);
  }
  private checkTouching(layer: number) {
    const go = this.owner;
    const b = go.body?.bounds ?? go.worldBox();
    if (!b) return;
    const w = this.fsm.graph.world;
    const mask = 1 << layer;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const hit = (o: Vec2, d: Vec2) => {
      const h = w.raycast(o, d, 0.08, mask);
      return !!h && !(this.get<boolean>("ignoreTriggers", false) && h.collider.isTrigger);
    };
    const check = (evName: string, boolName: string, rays: Vec2[], dir: Vec2) => {
      if (this.isNone(boolName) && !this.ev(evName)) return;
      let r = false;
      for (const o of rays) if (hit(o, dir)) { r = true; break; }
      this.hits[boolName] = r;
      this.set(boolName, r);
      if (r) this.event(this.ev(evName));
    };
    check("topHitEvent", "topHit", [{ x: b.x0, y: b.y1 }, { x: cx, y: b.y1 }, { x: b.x1, y: b.y1 }], { x: 0, y: 1 });
    check("rightHitEvent", "rightHit", [{ x: b.x1, y: b.y1 }, { x: b.x1, y: cy }, { x: b.x1, y: b.y0 }], { x: 1, y: 0 });
    check("bottomHitEvent", "bottomHit", [{ x: b.x0, y: b.y0 }, { x: cx, y: b.y0 }, { x: b.x1, y: b.y0 }], { x: 0, y: -1 });
    check("leftHitEvent", "leftHit", [{ x: b.x0, y: b.y1 }, { x: b.x0, y: cy }, { x: b.x0, y: b.y0 }], { x: -1, y: 0 });
  }
}
registerAction("CheckCollisionSide", class extends CollisionSideBase { readonly enter = false; });
registerAction("CheckCollisionSideEnter", class extends CollisionSideBase { readonly enter = true; });

registerAction("SendTrigger2DEventByName", class extends Action {
  private h = (other: GO) => this.fire(other);
  private set_: Set<(o: GO) => void> | null = null;
  onEnter() {
    const t = this.raw<number>("trigger");
    this.set_ = t === 0 ? this.owner.onTriggerEnter : t === 1 ? this.owner.onTriggerStay : this.owner.onTriggerExit;
    this.set_.add(this.h);
  }
  onExit() {
    this.set_?.delete(this.h);
  }
  private fire(other: GO) {
    const tag = this.isNone("collideTag") ? "" : this.get<string>("collideTag", "");
    if (tag && other.tag !== tag) return;
    if (!this.isNone("collideLayer") && other.layer !== this.get<number>("collideLayer")) return;
    this.set("storeCollider", other);
    this.fsm.eventTo(this.params.eventTarget as EventTargetParam, this.get<string>("sendEvent"));
  }
});

// ------------------------------------------------------------- tk2d

registerAction("Tk2dPlayAnimation", class extends Action {
  onEnter() {
    this.ownerTarget()?.anim?.play(this.get<string>("clipName"));
    this.finish();
  }
});

registerAction("Tk2dPlayFrame", class extends Action {
  onEnter() {
    const a = this.ownerTarget()?.anim;
    if (a?.currentClip) a.playFromFrame(a.currentClip.name, this.get<number>("frame"));
    this.finish();
  }
});

registerAction("Tk2dPlayAnimationWithEvents", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    const anim = go?.anim;
    if (!anim) return;
    anim.play(this.get<string>("clipName"));
    const done = this.ev("animationCompleteEvent");
    if (done) anim.onComplete = () => this.fsm.event(done);
    const trigger = this.ev("animationTriggerEvent");
    if (trigger) anim.onTrigger = () => this.fsm.event(trigger);
  }
});

registerAction("Tk2dWatchAnimationEvents", class extends Action {
  onEnter() {
    const anim = this.ownerTarget()?.anim;
    const done = this.ev("animationCompleteEvent");
    if (anim && done) anim.onComplete = () => this.fsm.event(done);
    const trigger = this.ev("animationTriggerEvent");
    if (anim && trigger) anim.onTrigger = () => this.fsm.event(trigger);
  }
  onUpdate() {
    const anim = this.ownerTarget()?.anim;
    if (anim && !anim.playing) {
      this.event(this.ev("animationCompleteEvent"));
      this.finish();
    }
  }
});

registerAction("Tk2dSpriteGetId", class extends EveryFrame {
  tick() {
    const a = this.ownerTarget()?.anim;
    this.set("spriteID", a ? a.spriteFrame : -1);
  }
});

// ------------------------------------------------------------- health

registerAction("SetInvincible", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target");
    if (go?.health) {
      go.health.invincible = this.get<boolean>("Invincible");
      if (!this.isNone("InvincibleFromDirection")) go.health.invincibleFromDirection = this.get<number>("InvincibleFromDirection", 0);
    }
    this.finish();
  }
});

// ------------------------------------------------------------- audio

registerAction("AudioPlay", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    const one = this.raw<ObjRef | null>("oneShotClip");
    if (go) {
      // PlayOneShot(clip, volumeScale) on the object's own AudioSource: source volume × scale, follows the object
      if (one?.name) host(this).playOneShot(go, one.name, this.get<number>("volume", 1) * go.audioVolume);
      else host(this).playSource(go);
    }
    this.finish();
  }
});

registerAction("AudioStop", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) host(this).stopSource(go);
    this.finish();
  }
});

registerAction("SetAudioClip", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    const clip = this.raw<ObjRef | null>("audioClip");
    if (go) {
      // AudioSource.clip = x: assigning a different clip stops a playing source; it doesn't start one
      const name = clip?.name ?? null;
      if (name !== go.audioClip && go.audioHandle) host(this).stopSource(go);
      go.audioClip = name;
    }
    this.finish();
  }
});

registerAction("AudioPlayerOneShotSingle", class extends Action {
  private timer = 0;
  onEnter() {
    this.timer = 0;
    if (this.get<number>("delay", 0) === 0) {
      this.play();
      this.finish();
    }
  }
  onUpdate() {
    const delay = this.get<number>("delay", 0);
    if (delay <= 0) return;
    if (this.timer < delay) {
      this.timer += Time.deltaTime;
      return;
    }
    this.play();
    this.finish();
  }
  private play() {
    // nothing without a spawn point; AudioSource.volume clamps to [0, 1]
    const clip = this.raw<ObjRef | null>("audioClip");
    const at = this.goParam("spawnPoint");
    if (!at || !clip?.name) return;
    const vol = Math.min(1, Math.max(0, this.get<number>("volume", 1)));
    host(this).playClip(clip.name, vol, rand(this.get("pitchMin", 1), this.get("pitchMax", 1)), { x: at.x, y: at.y, z: at.z }, this.raw<ObjRef | null>("audioPlayer")?.name);
  }
});

registerAction("ApplyMusicCue", class extends Action {
  onEnter() {
    const cue = this.raw<ObjRef | null>("musicCue");
    if (cue?.name) host(this).applyMusicCue(cue.name);
    this.finish();
  }
});

registerAction("TransitionToAudioSnapshot", class extends Action {
  onEnter() {
    const s = this.raw<ObjRef | null>("snapshot");
    if (s?.name) host(this).audioSnapshot(s.name, this.get<number>("transitionTime", 0));
    this.finish();
  }
});

// ------------------------------------------------------------- spawning / effects

/** The prefab a spawn action names: an asset, or what its variable holds. */
export function prefabOf(a: Action, name = "gameObject"): string | null {
  return (a.fsm.read(a.p(name), null) as { name?: string } | null)?.name || null;
}

export function spawnPos(a: Action, defEuler: number[] = [0, 0, 0]): { pos: Vec2; rot: number; z: number; euler: number[] } {
  const sp = a.goParam("spawnPoint");
  const p = a.isNone("position") ? null : a.get<{ x: number; y: number; z?: number }>("position");
  const r = a.isNone("rotation") ? null : a.get<{ x: number; y: number; z: number }>("rotation");
  // the spawned object's full rotation (Quaternion.Euler: a particle prefab's own tilt is replaced by it)
  if (sp) {
    const euler = r ? [r.x ?? 0, r.y ?? 0, r.z ?? 0] : [0, sp.ry, sp.worldRot];
    return { pos: { x: sp.x + (p?.x ?? 0), y: sp.y + (p?.y ?? 0) }, rot: r ? r.z : sp.rot, z: sp.z + (p?.z ?? 0), euler };
  }
  return { pos: { x: p?.x ?? 0, y: p?.y ?? 0 }, rot: r?.z ?? 0, z: p?.z ?? 0, euler: r ? [r.x ?? 0, r.y ?? 0, r.z ?? 0] : defEuler };
}

const spawnAction = (name: string) =>
  registerAction(name, class extends Action {
    onEnter() {
      const prefab = prefabOf(this);
      if (prefab) {
        // SpawnObjectFromGlobalPool's default rotation is Euler(Vector3.up), CreateObject's Euler(zero)
        const { pos, rot, z, euler } = spawnPos(this, name === "SpawnObjectFromGlobalPool" ? [0, 1, 0] : [0, 0, 0]);
        const go = host(this).spawn(prefab, pos, rot, z, euler);
        this.set("storeObject", go);
      }
      this.finish();
    }
  });
spawnAction("CreateObject");
spawnAction("SpawnObjectFromGlobalPool");

/**
 * Spawn Random.Range(min, max + 1) prefab objects, each moved by its own origin variation and flung at a random
 * speed/angle (SpawnRandomObjects, SpawnRandomObjectsV2, FlingObjectsFromGlobalPool): one host call per object.
 */
export function spawnFlung(a: Action, prefab: string, ovx: number, ovy: number, event?: string) {
  const { pos } = spawnPos(a);
  const n = randInt(a.get<number>("spawnMin"), a.get<number>("spawnMax") + 1);
  for (let i = 0; i < n; i++) {
    const p = { x: pos.x + (ovx ? rand(-ovx, ovx) : 0), y: pos.y + (ovy ? rand(-ovy, ovy) : 0) };
    host(a).spawnParticles(prefab, p, 1, a.get("speedMin", 0), a.get("speedMax", 0), a.get("angleMin", 0), a.get("angleMax", 0), 0, event);
  }
}

registerAction("SpawnRandomObjects", class extends Action {
  onEnter() {
    const prefab = prefabOf(this);
    const ov = this.isNone("originVariation") ? 0 : this.get<number>("originVariation", 0) ?? 0;
    if (prefab) spawnFlung(this, prefab, ov, ov);
    this.finish();
  }
});

registerAction("FlingObjectsFromGlobalPool", class extends Action {
  onEnter() {
    const prefab = prefabOf(this);
    const ovx = this.isNone("originVariationX") ? 0 : this.get<number>("originVariationX", 0) ?? 0;
    const ovy = this.isNone("originVariationY") ? 0 : this.get<number>("originVariationY", 0) ?? 0;
    if (prefab) spawnFlung(this, prefab, ovx, ovy, this.isNone("FSMEvent") ? undefined : this.get<string>("FSMEvent"));
    this.finish();
  }
});

/** GlobalPrefabDefaults.SpawnBlood(position, min, max, speeds, angles): the counts travel in the kind string. */
function spawnBlood(a: Action) {
  const { pos } = spawnPos(a);
  const kind = "Blood:" + a.get<number>("spawnMin") + ":" + a.get<number>("spawnMax");
  host(a).spawnParticles(kind, pos, 0, a.get("speedMin"), a.get("speedMax"),
    a.isNone("angleMin") ? 0 : a.get("angleMin"), a.isNone("angleMax") ? 360 : a.get("angleMax"));
}

registerAction("SpawnBlood", class extends Action {
  onEnter() {
    spawnBlood(this);
    this.finish();
  }
});

registerAction("SpawnBloodTime", class extends Action {
  private next = 0; // nextSpawnTime: the first Update spawns at once
  onUpdate() {
    if (Time.time > this.next) {
      spawnBlood(this);
      this.next = Time.time + this.get<number>("delay", 0.1);
    }
  }
});

// Particle-system controls: the object's ParticleSystem (render/particles.ts PSInstance): PlayParticleEmitter
// (Play() when stopped and emit <= 0, else Emit(n)), SetParticleEmission (enableEmission), SetParticleEmissionRate
// (emissionRate), SetParticleEmissionSpeed (startSpeed). Visual only.
for (const n of ["PlayParticleEmitter", "SetParticleEmission", "SetParticleEmissionRate", "SetParticleEmissionSpeed"]) {
  registerAction(n, class extends EveryFrame {
    tick() {
      const go = this.ownerTarget();
      if (!go?.particles) return;
      if (n === "PlayParticleEmitter") go.particles.burst(this.get<number>("emit", 0));
      if (n === "SetParticleEmission") go.particles.emitting = this.get<boolean>("emission");
      if (n === "SetParticleEmissionRate") go.particles.rate = this.get<number>("emissionRate");
      if (n === "SetParticleEmissionSpeed") go.particles.speed = this.get<number>("emissionSpeed");
    }
  });
}

// =============================================================== False Knight batch
// (reference/decompiled/actions/*.cs; OnEnter/OnUpdate/OnFixedUpdate split and Finish timing as in the C#)

/** FsmArray / FsmXxx[] param → plain values. */
function readArray(a: Action, name: string): unknown[] {
  const raw = a.params[name] as unknown;
  if (Array.isArray(raw)) return raw.map((p) => a.fsm.read(p as never, (p as { value?: unknown })?.value ?? p));
  const v = a.fsm.read(raw as never, null) as unknown;
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object" && Array.isArray((v as { value?: unknown }).value)) return (v as { value: unknown[] }).value;
  return [];
}

/** ActionHelpers.GetRandomWeightedIndex over FsmFloat[] weights. */
export function weightedIndexOf(a: Action, name: string) {
  return weightedIndex(((a.params[name] as unknown[]) ?? []).map((w) => a.fsm.read(w as never, 1) as number));
}

/** Random.Range(int, int): max exclusive. */
export const randInt = (min: number, max: number) => (max <= min ? min : min + Math.floor(Math.random() * (max - min)));

registerAction("ActivateAllChildren", class extends Action {
  onEnter() {
    const go = this.goParam("gameObject");
    const v = this.raw<boolean>("activate") !== false;
    if (go) for (const c of [...go.children]) c.setActive(v);
    this.finish();
  }
});

registerAction("AddTorque2d", class extends Action {
  onEnter() {
    this.torque();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onFixedUpdate() {
    this.torque();
  }
  private torque() {
    const go = this.ownerTarget();
    // a free body's inertia comes from its collider shapes (about its centre of mass, mass 1)
    const inertia = go?.body?.rigid?.I || go?.inertia;
    if (!go?.body || !inertia) return;
    // Rigidbody2D.AddTorque: Force integrates over the next step, Impulse changes angular velocity at once
    const impulse = this.raw<number>("forceMode") === 1;
    const dw = (this.get<number>("torque") / inertia) * (impulse ? 1 : FIXED_DT);
    go.angularVelocity += dw / D2R;
  }
});

registerAction("AudioPlaySimple", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) {
      const clip = this.raw<ObjRef | null>("oneShotClip");
      if (!clip?.name) {
        if (!go.audioHandle) host(this).playSource(go);
        if (!this.isNone("volume")) go.audioVolume = this.get<number>("volume");
      } else {
        // AudioSource.PlayOneShot(clip, volumeScale) on the object's own source (volume 1)
        const vol = this.isNone("volume") ? 1 : this.get<number>("volume");
        host(this).playOneShot(go, clip.name, vol * go.audioVolume);
      }
    }
    this.finish();
  }
});

registerAction("AudioPlayerOneShot", class extends Action {
  private timer = 0;
  onEnter() {
    this.timer = 0;
    if (this.get<number>("delay", 0) === 0) {
      this.play();
      this.finish();
    }
  }
  onUpdate() {
    const delay = this.get<number>("delay", 0);
    if (delay > 0) {
      if (this.timer < delay) {
        this.timer += Time.deltaTime;
        return;
      }
      this.play();
      this.finish();
    }
  }
  private play() {
    const clips = (this.params.audioClips as (ObjRef | null)[]) ?? [];
    if (!clips.length) return;
    const at = this.goParam("spawnPoint");
    if (!at) return;
    const i = weightedIndexOf(this, "weights");
    const clip = i >= 0 ? clips[i] : null;
    if (!clip?.name) return;
    const pitch = rand(this.get("pitchMin", 1), this.get("pitchMax", 1));
    const vol = Math.min(1, Math.max(0, this.get<number>("volume", 1)));
    host(this).playClip(clip.name, vol, pitch, { x: at.x, y: at.y, z: at.z }, this.raw<ObjRef | null>("audioPlayer")?.name);
  }
});

registerAction("AudioPlayRandom", class extends Action {
  onEnter() {
    const go = this.goParam("gameObject") ?? this.ownerTarget();
    const clips = (this.params.audioClips as (ObjRef | null)[]) ?? [];
    const i = weightedIndexOf(this, "weights");
    const clip = i >= 0 ? clips[i] : null;
    if (go && clip?.name) host(this).playOneShot(go, clip.name, go.audioVolume, rand(this.get("pitchMin", 1), this.get("pitchMax", 1)));
    this.finish();
  }
});

registerAction("BoolTestMulti", class extends EveryFrame {
  tick() {
    const vars = (this.params.boolVariables as never[]) ?? [];
    const states = (this.params.boolStates as never[]) ?? [];
    if (!vars.length || !states.length || vars.length !== states.length) return;
    let ok = true;
    for (let i = 0; i < vars.length; i++) {
      if (!!this.fsm.read(vars[i], false) !== !!this.fsm.read(states[i], false)) {
        ok = false;
        break;
      }
    }
    this.set("storeResult", ok);
    this.event(ok ? this.ev("trueEvent") : this.ev("falseEvent"));
  }
});

registerAction("BoolAllTrue", class extends EveryFrame {
  tick() {
    const vars = (this.params.boolVariables as never[]) ?? [];
    let ok = vars.length > 0;
    for (const v of vars) if (!this.fsm.read(v, false)) ok = false;
    this.set("storeResult", ok);
    if (ok) this.event(this.ev("sendEvent"));
  }
});

registerAction("BoolFlip", class extends Action {
  onEnter() {
    this.set("boolVariable", !this.get<boolean>("boolVariable"));
    this.finish();
  }
});

// GameManager / journal / achievements: nothing to do in a practice arena
/** CallMethodProper: a method of a component the object has in this port (GO.messages); others don't exist here. */
registerAction("CallMethodProper", class extends Action {
  onEnter() {
    const args = (this.params.parameters as FsmParam[] | undefined) ?? [];
    const go = this.ownerTarget(), name = this.get<string>("methodName") ?? "", f = go?.messages.get(name);
    if (go && !f) unhandled(name, go);
    if (f) this.set("storeResult", f(...args.map((x) => this.fsm.read(x))));
    this.finish();
  }
});

for (const n of ["ShowGodfinderIcon"]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.finish();
    }
  });
}

registerAction("CheckSendEventLimit", class extends Action {
  onEnter() {
    const go = this.goParam("gameObject");
    if (go) {
      // LimitSendEvents on the owner (the Knight's slashes have one; FsmWorld applies it); none here: always true
      this.fsm.eventTo(this.params.target as EventTargetParam, this.ev("trueEvent") ?? "");
    }
    this.finish();
  }
});

registerAction("CheckTargetDirection", class extends Action {
  private self: GO | null = null;
  onEnter() {
    this.self = this.ownerTarget();
    this.check();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    this.check();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  private check() {
    const t = this.goParam("target");
    if (!this.self || !t) return;
    const x = this.self.x, y = this.self.y, tx = t.x, ty = t.y;
    if (x < tx) { this.event(this.ev("rightEvent")); this.set("rightBool", true); } else this.set("rightBool", false);
    if (x > tx) { this.event(this.ev("leftEvent")); this.set("leftBool", true); } else this.set("leftBool", false);
    if (y < ty) { this.event(this.ev("aboveEvent")); this.set("aboveBool", true); } else this.set("aboveBool", false);
    if (y > ty) { this.event(this.ev("belowEvent")); this.set("belowBool", true); } else this.set("belowBool", false);
  }
});

registerAction("Collision2dEvent", class extends Action {
  private h = (c: ContactEvent) => this.contact(c);
  private set_: Set<(c: ContactEvent) => void> | null = null;
  onEnter() {
    const t = this.raw<number>("collision");
    const go = this.owner;
    this.set_ = t === 0 ? go.onCollisionEnter : t === 1 ? go.onCollisionStay : t === 2 ? go.onCollisionExit : null;
    this.set_?.add(this.h);
  }
  onExit() {
    this.set_?.delete(this.h);
  }
  private contact(c: ContactEvent) {
    const other = this.fsm.graph.colliderGO(c.collider);
    const tag = this.isNone("collideTag") ? "" : this.get<string>("collideTag", "");
    if (tag && tag !== "Untagged" && other?.tag !== tag) return;
    this.fsm.collision = c;
    this.set("storeCollider", other);
    this.set("storeForce", 0);
    this.event(this.ev("sendEvent"));
  }
});

registerAction("Collision2dEventLayer", class extends Action {
  private h = (c: ContactEvent) => {
    const other = this.fsm.graph.colliderGO(c.collider);
    const tag = this.isNone("collideTag") ? "" : this.get<string>("collideTag", "");
    if ((tag && other?.tag !== tag) || (!this.isNone("collideLayer") && c.collider.layer !== this.get<number>("collideLayer"))) return;
    this.fsm.collision = c;
    this.set("storeCollider", other);
    this.event(this.ev("sendEvent"));
  };
  private set_: Set<(c: ContactEvent) => void> | null = null;
  onEnter() {
    const t = this.raw<number>("collision"), go = this.owner;
    this.set_ = t === 0 ? go.onCollisionEnter : t === 1 ? go.onCollisionStay : t === 2 ? go.onCollisionExit : null;
    this.set_?.add(this.h);
  }
  onExit() {
    this.set_?.delete(this.h);
  }
});

registerAction("GetCollision2dInfo", class extends Action {
  onEnter() {
    const c = this.fsm.collision;
    if (c) {
      this.set("gameObjectHit", this.fsm.graph.colliderGO(c.collider));
      this.set("contactNormal", { x: c.normal.x, y: c.normal.y, z: 0 });
    }
    this.finish();
  }
});

registerAction("CompareNames", class extends Action {
  onEnter() {
    const name = this.isNone("name") ? "" : this.get<string>("name", "");
    const target = this.params.target as EventTargetParam;
    if (name) {
      for (const s of readArray(this, "strings") as string[]) {
        if (name.includes(s)) {
          this.fsm.eventTo(target, this.ev("trueEvent") ?? "");
          this.finish();
          return;
        }
      }
      this.fsm.eventTo(target, this.ev("falseEvent") ?? "");
    }
    this.finish();
  }
});

registerAction("FlingObjects", class extends Action {
  onEnter() {
    const container = this.goParam("containerObject");
    if (container) {
      const adjust = this.isNone("adjustPosition") ? null : this.get<{ x: number; y: number }>("adjustPosition");
      const randomise = !!this.get<boolean>("randomisePosition", false);
      for (const c of [...container.children]) {
        const speed = rand(this.get("speedMin"), this.get("speedMax"));
        const ang = rand(this.get("angleMin"), this.get("angleMax")) * D2R;
        if (!c.body) continue; // (the pooled rubble rocks are Rigidbody2D debris objects)
        c.setVelocity(speed * Math.cos(ang), speed * Math.sin(ang));
        if (adjust) {
          if (randomise) c.setPosition(c.x + rand(-adjust.x, adjust.x), c.y + rand(-adjust.y, adjust.y));
          else c.setPosition(c.x + adjust.x, c.y + adjust.y);
        }
      }
    }
    this.finish();
  }
});

registerAction("FloatMultiplyV2", class extends Action {
  onEnter() {
    this.set("floatVariable", this.get<number>("floatVariable") * this.get<number>("multiplyBy"));
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    if (!this.raw<boolean>("fixedUpdate")) this.set("floatVariable", this.get<number>("floatVariable") * this.get<number>("multiplyBy"));
  }
  onFixedUpdate() {
    if (this.raw<boolean>("fixedUpdate")) this.set("floatVariable", this.get<number>("floatVariable") * this.get<number>("multiplyBy"));
  }
});

const arith = (op: number, a: number, b: number) =>
  op === 0 ? a + b : op === 1 ? a - b : op === 2 ? a * b : op === 3 ? a / b : op === 4 ? Math.min(a, b) : Math.max(a, b);

registerAction("FloatOperator", class extends EveryFrame {
  tick() {
    this.set("storeResult", arith(this.raw<number>("operation"), this.get<number>("float1"), this.get<number>("float2")));
  }
});

registerAction("IntOperator", class extends EveryFrame {
  tick() {
    const op = this.raw<number>("operation");
    const v = arith(op, this.get<number>("integer1"), this.get<number>("integer2"));
    this.set("storeResult", op === 3 ? Math.trunc(v) : v);
  }
});

registerAction("IntSwitch", class extends EveryFrame {
  tick() {
    if (this.isNone("intVariable")) return;
    const v = this.get<number>("intVariable");
    const cmp = (this.params.compareTo as never[]) ?? [];
    const evs = (this.params.sendEvent as (string | null)[]) ?? [];
    for (let i = 0; i < cmp.length; i++) {
      if (v === this.fsm.read(cmp[i], 0)) {
        this.event(evs[i]);
        break;
      }
    }
  }
});

registerAction("GameObjectIsNull", class extends EveryFrame {
  tick() {
    const go = this.goParam("gameObject");
    const isNull = !go || go.destroyed;
    this.set("storeResult", isNull);
    this.event(isNull ? this.ev("isNull") : this.ev("isNotNull"));
  }
});

registerAction("GetEventSender", class extends Action {
  onEnter() {
    this.set("sentByGameObject", lastEventSender()?.go ?? null);
    this.finish();
  }
});

/** ActionHelpers.GetGameObjectFsm: the named FSM (or the first one). */
const fsmOn = (go: GO, name: string) => (name ? go.fsms.find((f) => f.name === name) : go.fsms[0]) ?? null;

const getFsmVar = (name: string) =>
  registerAction(name, class extends EveryFrame {
    tick() {
      if (this.isNone("storeValue")) return;
      const go = this.ownerTarget();
      if (!go) return;
      const v = fsmOn(go, this.get<string>("fsmName", ""))?.vars.get(this.get<string>("variableName"));
      if (v) return this.set("storeValue", v.value);
      const key = `${this.get<string>("fsmName", "")}/${this.get<string>("variableName")}`;
      if (go.nativeVars.has(key)) this.set("storeValue", go.nativeVars.get(key));
    }
  });
getFsmVar("GetFsmFloat");
getFsmVar("GetFsmInt");
getFsmVar("GetFsmBool");

registerAction("GetHP", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target");
    if (go?.health && !this.isNone("storeValue")) this.set("storeValue", go.health.hp);
    this.finish();
  }
});

registerAction("SetHP", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target");
    if (go?.health && !this.isNone("hp")) go.health.hp = this.get<number>("hp");
    this.finish();
  }
});

registerAction("GetLayer", class extends EveryFrame {
  tick() {
    const go = this.goParam("gameObject");
    if (go) this.set("storeResult", go.layer);
  }
});

registerAction("GetName", class extends EveryFrame {
  tick() {
    const go = this.goParam("gameObject");
    this.set("storeName", go ? go.name : "");
  }
});

registerAction("LerpTk2dSpriteColor", class extends Action {
  private go: GO | null = null;
  private from: [number, number, number, number] = [1, 1, 1, 1];
  onEnter() {
    this.go = this.ownerTarget("Target");
    if (!this.go?.anim) {
      this.finish();
      return;
    }
    this.from = [...this.go.color];
    this.lerp();
  }
  onUpdate() {
    this.lerp();
  }
  private lerp() {
    const k = this.state.stateTime / this.get<number>("LerpTime");
    const c = this.get<{ r: number; g: number; b: number; a: number }>("TargetColor");
    const t = Math.min(1, Math.max(0, k));
    const to = [c.r, c.g, c.b, c.a];
    this.go!.color = this.from.map((f, i) => f + (to[i] - f) * t) as [number, number, number, number];
    if (k >= 1) this.finish();
  }
});

registerAction("PlayerDataBoolTest", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    const pd = host(this).playerData;
    // needs the GameManager component: without it the action never finishes, as in the game
    if (!go || go.name !== "GameManager" || !pd) return;
    this.event(pd.getBool(this.get<string>("boolName")) ? this.ev("isTrue") : this.ev("isFalse"));
    this.finish();
  }
});

registerAction("SetPlayerDataBool", class extends Action {
  onEnter() {
    host(this).playerData?.setBool(this.get<string>("boolName"), !!this.get<boolean>("value"));
    this.finish();
  }
});

registerAction("SetPlayerDataInt", class extends Action {
  onEnter() {
    host(this).playerData?.setInt(this.get<string>("intName"), this.get<number>("value"));
    this.finish();
  }
});

registerAction("RandomInt", class extends Action {
  onEnter() {
    const min = this.get<number>("min"), max = this.get<number>("max");
    this.set("storeResult", this.raw<boolean>("inclusiveMax") ? randInt(min, max + 1) : randInt(min, max));
    this.finish();
  }
});

registerAction("RandomlyFlipFloat", class extends Action {
  onEnter() {
    if (Math.random() >= 0.5) this.set("storeResult", this.get<number>("storeResult") * -1);
    this.finish();
  }
});

registerAction("RayCast2d", class extends Action {
  private from: GO | null = null;
  private repeat = 0;
  onEnter() {
    this.from = this.ownerTarget("fromGameObject");
    this.cast();
    if (this.get<number>("repeatInterval", 1) === 0) this.finish();
  }
  onUpdate() {
    this.repeat--;
    if (this.repeat === 0) this.cast();
  }
  private cast() {
    this.repeat = this.get<number>("repeatInterval", 1);
    const dist = this.get<number>("distance", 100);
    if (Math.abs(dist) < 1.401298e-45) return;
    // fromPosition is an offset added to the object's position (not transformed); Space.Self turns the direction
    const fp = this.isNone("fromPosition") ? { x: 0, y: 0 } : this.get<Vec2>("fromPosition") ?? { x: 0, y: 0 };
    const o = { x: fp.x + (this.from?.x ?? 0), y: fp.y + (this.from?.y ?? 0) };
    let d = this.isNone("direction") ? { x: 0, y: 0 } : this.get<Vec2>("direction") ?? { x: 0, y: 0 };
    if (this.from && this.raw<number>("space") === 1) {
      // Transform.TransformDirection: rotation only (scale ignored)
      const a = this.from.rot * D2R, my = this.from.ry === 180 ? -1 : 1;
      const dx = d.x * my;
      d = { x: dx * Math.cos(a) - d.y * Math.sin(a), y: dx * Math.sin(a) + d.y * Math.cos(a) };
    }
    let mask = 0;
    for (const l of (this.params.layerMask as never[]) ?? []) mask |= 1 << (this.fsm.read(l, 0) as number);
    if (this.get<boolean>("invertMask", false)) mask = ~mask;
    const hit = this.fsm.graph.world.raycast(o, d, dist > 0 ? dist : Infinity, mask);
    this.set("storeDidHit", !!hit);
    if (hit) {
      this.set("storeHitObject", this.fsm.graph.colliderGO(hit.collider));
      this.set("storeHitPoint", { ...hit.point });
      this.set("storeHitNormal", { ...hit.normal });
      this.set("storeHitDistance", hit.distance);
      this.set("storeHitFraction", dist > 0 ? hit.distance / dist : 0);
      this.event(this.ev("hitEvent"));
    }
  }
});

registerAction("RecycleSelf", class extends Action {
  onEnter() {
    this.owner.recycle();
    this.finish();
  }
});

registerAction("Rotate", class extends Action {
  onEnter() {
    if (!this.raw<boolean>("everyFrame") && !this.raw<boolean>("lateUpdate") && !this.raw<boolean>("fixedUpdate")) {
      this.rotate();
      this.finish();
    }
  }
  onUpdate() {
    if (!this.raw<boolean>("lateUpdate") && !this.raw<boolean>("fixedUpdate")) this.rotate();
  }
  onLateUpdate() {
    if (this.raw<boolean>("lateUpdate")) this.rotate();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onFixedUpdate() {
    if (this.raw<boolean>("fixedUpdate")) this.rotate();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  private rotate() {
    const go = this.ownerTarget();
    if (!go) return;
    const v = this.isNone("vector") ? null : this.get<{ z: number }>("vector");
    let z = v ? v.z : 0;
    if (!this.isNone("zAngle")) z = this.get<number>("zAngle");
    go.rot += this.raw<boolean>("perSecond") ? z * Time.deltaTime : z;
  }
});

registerAction("SendHealthManagerDeathEvent", class extends Action {
  onEnter() {
    this.ownerTarget("target")?.health?.SendDeathEvent();
    this.finish();
  }
});

/** SpriteFlash methods reachable by SendMessage (they also flash active child SpriteFlashes: SendToChildren). */
const FLASH_MESSAGES = new Set(["flashInfected", "flashArmoured", "flashDung", "flashDungQuick", "flashSporeQuick", "flashWhiteQuick", "flashInfectedLong", "flashSoulGet", "flashShadeGet", "flashWhiteLong", "flashFocusHeal", "flashFocusGet", "flashHealBlue", "FlashingSuperDash", "FlashingWhiteStay", "FlashingGhostWounded", "FlashingOrange", "FlashGrimmflame", "flashDreamImpact", "flashInfectedLoop"]);
/** Calls with nothing to do here: story records, achievements, an empty call, paint splats, the room's darkness, False Knight's head (nothing on it listens); SetActive for a NonBouncer the object doesn't have. */
const NO_EFFECT = new Set(["StoryRecord_defeated", "AwardAchievement", "SetActive", "", "None", "DoPaint", "SetDarkness", "ColorReturnNeutral"]);
const unhandled = (fn: string, go: GO) => {
  if (NO_EFFECT.has(fn)) return;
  NO_EFFECT.add(fn);
  console.warn(`[fsm] no handler for ${fn} on ${go.name}`);
};

registerAction("SendMessage", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    const call = this.params.functionCall as { FunctionName: string; parameterType: string; parameter?: { value?: unknown } } | undefined;
    if (go && call) {
      const arg = call.parameterType === "None" ? undefined : this.fsm.read(call.parameter as never, call.parameter?.value);
      const fn = call.FunctionName;
      const handler = go.messages.get(fn);
      if (handler) handler(arg);
      else if (FLASH_MESSAGES.has(fn)) go.flash.play(fn);
      else if (fn === "CancelFlash") go.flash.cancel();
      else if (this.raw<number>("delivery") !== 2) unhandled(fn, go);
      // BroadcastMessage also reaches children
      if (this.raw<number>("delivery") === 2) {
        const rec = (g: GO) => {
          for (const c of g.children) {
            if (!c.activeInHierarchy) continue;
            c.messages.get(fn)?.(arg);
            rec(c);
          }
        };
        rec(go);
      }
    }
    this.finish();
  }
});

registerAction("SendRandomEvent", class extends Action {
  private delayed: { sent: boolean } | null = null;
  onEnter() {
    const events = (this.params.events as (string | null)[]) ?? [];
    this.delayed = null;
    if (events.length) {
      const i = weightedIndexOf(this, "weights");
      if (i !== -1) {
        const delay = this.get<number>("delay", 0);
        if (delay < 0.001) {
          this.event(events[i]);
          this.finish();
        } else this.delayed = this.fsm.delayedEvent(null, events[i] ?? "", delay);
        return;
      }
    }
    this.finish();
  }
  onUpdate() {
    if (this.delayed?.sent) this.finish();
  }
});

registerAction("SetDamageHeroAmount", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target");
    if (go?.damageHero && !this.isNone("damageDealt")) go.damageHero.amount = this.get<number>("damageDealt");
    this.finish();
  }
});

registerAction("SetGravity2dScale", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go?.body) go.body.gravityScale = this.get<number>("gravityScale", 1);
    this.finish();
  }
});

registerAction("SetIsKinematic2d", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go?.body) go.body.kinematic = !!this.get<boolean>("isKinematic");
    this.finish();
  }
});

registerAction("SetRandomRotation", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go && this.get<boolean>("z", true)) go.rot = randInt(0, 360);
    this.finish();
  }
});

registerAction("SetRotation", class extends Action {
  onEnter() {
    if (!this.raw<boolean>("everyFrame") && !this.raw<boolean>("lateUpdate")) {
      this.apply();
      this.finish();
    }
  }
  onUpdate() {
    if (!this.raw<boolean>("lateUpdate")) this.apply();
  }
  onLateUpdate() {
    if (this.raw<boolean>("lateUpdate")) this.apply();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  private apply() {
    const go = this.ownerTarget();
    if (!go) return;
    const v = this.isNone("vector") ? null : this.get<{ x: number; y: number; z: number }>("vector");
    let y = v ? v.y : go.ry, z = v ? v.z : go.rot;
    if (!this.isNone("yAngle")) y = this.get<number>("yAngle");
    if (!this.isNone("zAngle")) z = this.get<number>("zAngle");
    // world space (space 0): the parent's rotation is removed (Staff Head on its tumbling Staff)
    go.ry = ((Math.round(y) % 360) + 360) % 360;
    go.rot = this.raw<number>("space") === 0 && go.parent && !go.body ? z - go.parent.worldRot : z;
  }
});

registerAction("SetSpriteRenderer", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go) go.meshVisible = !!this.get<boolean>("active");
    this.finish();
  }
});

const vecSetter = (name: string, varName: string, valueName: string, axes: string[]) =>
  registerAction(name, class extends EveryFrame {
    tick() {
      const cur = (this.get<Record<string, number>>(varName) ?? {}) as Record<string, number>;
      let v: Record<string, number> = { ...cur };
      if (valueName && !this.isNone(valueName)) v = { ...this.get<Record<string, number>>(valueName) };
      for (const a of axes) if (!this.isNone(a)) v[a] = this.get<number>(a);
      this.set(varName, v);
    }
  });
vecSetter("SetVector2XY", "vector2Variable", "vector2Value", ["x", "y"]);
vecSetter("SetVector3XYZ", "vector3Variable", "vector3Value", ["x", "y", "z"]);
vecSetter("SetVector3Value", "vector3Variable", "vector3Value", []);

registerAction("SpawnFromPool", class extends Action {
  onEnter() {
    const pool = this.goParam("pool");
    if (pool) {
      const n = randInt(this.get<number>("spawnMin"), this.get<number>("spawnMax") + 1);
      const adjust = this.isNone("adjustPosition") ? null : this.get<{ x: number; y: number }>("adjustPosition");
      for (let i = 0; i < n; i++) {
        if (!pool.children.length) break;
        const c = pool.children[randInt(0, pool.children.length)];
        c.setActive(true);
        const speed = rand(this.get("speedMin"), this.get("speedMax"));
        const ang = rand(this.get("angleMin"), this.get("angleMax")) * D2R;
        c.setVelocity(speed * Math.cos(ang), speed * Math.sin(ang));
        const x = c.x + (adjust?.x ?? 0), y = c.y + (adjust?.y ?? 0);
        pool.children = pool.children.filter((k) => k !== c);
        c.parent = null;
        c.setPosition(x, y);
      }
    }
    this.finish();
  }
});

registerAction("SpawnObjectFromGlobalPoolOverTimeV2", class extends Action {
  private timer = 0;
  onEnter() {
    this.timer = 0;
  }
  onUpdate() {
    this.timer += Time.deltaTime;
    if (!(this.timer >= this.get<number>("frequency"))) return;
    this.timer = 0;
    const prefab = this.get<{ name?: string } | null>("gameObject", null);
    const name = prefab?.name ?? null;
    if (!name) return;
    const sp = this.goParam("spawnPoint");
    const p = this.isNone("position") ? null : this.get<{ x: number; y: number; z?: number }>("position");
    const r = this.isNone("rotation") ? null : this.get<{ z: number }>("rotation");
    const pos = sp ? { x: sp.x + (p?.x ?? 0), y: sp.y + (p?.y ?? 0) } : { x: p?.x ?? 0, y: p?.y ?? 0 };
    const rot = sp ? (r ? r.z : sp.rot) : r?.z ?? 0;
    const z = sp ? sp.z + (p?.z ?? 0) : p?.z ?? 0;
    const go = host(this).spawn(name, pos, rot, z);
    const s = rand(this.get("scaleMin", 1), this.get("scaleMax", 1));
    if (go && s !== 1) {
      go.sx = go.sy = s;
      go.syncBodyShape();
    }
  }
});

registerAction("SpawnRandomObjectsV2", class extends Action {
  onEnter() {
    const prefab = prefabOf(this);
    const ovx = this.isNone("originVariationX") ? 0 : this.get<number>("originVariationX", 0) ?? 0;
    const ovy = this.isNone("originVariationY") ? 0 : this.get<number>("originVariationY", 0) ?? 0;
    if (prefab) spawnFlung(this, prefab, ovx, ovy);
    this.finish();
  }
});

registerAction("StopParticleEmitter", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    // ParticleSystem.Stop() when playing: emission ends, live particles finish their lives
    go?.particles?.stop?.();
    this.finish();
  }
});

/** HitTaker.Hit: the target and up to two parents' HealthManagers. */
export function hitTaker(target: GO | null, hit: HitInstance) {
  for (let g = target, i = 0; g && i < 3; g = g.parent, i++) g.health?.Hit(hit);
}

registerAction("TakeDamage", class extends Action {
  onEnter() {
    const target = this.goParam("Target");
    hitTaker(target, {
      source: this.owner,
      attackType: this.get<number>("AttackType", 0) as AttackTypes,
      circleDirection: !!this.get<boolean>("CircleDirection", false),
      damageDealt: this.get<number>("DamageDealt", 0),
      direction: this.get<number>("Direction", 0),
      ignoreInvulnerable: !!this.get<boolean>("IgnoreInvulnerable", false),
      magnitudeMultiplier: this.get<number>("MagnitudeMultiplier", 0),
      multiplier: this.isNone("Multiplier") ? 1 : this.get<number>("Multiplier", 1),
    });
    this.finish();
  }
});

registerAction("Tk2dSpriteSetColor", class extends EveryFrame {
  get everyFrame() {
    return !!this.raw<boolean>("everyframe");
  }
  tick() {
    const go = this.ownerTarget();
    if (!go?.anim) return;
    const c = this.get<{ r: number; g: number; b: number; a: number }>("color");
    go.color = [c.r, c.g, c.b, c.a];
  }
});

/** Trigger2dEvent (tag filter only) and Trigger2dEventLayer (tag + layer), via the PlayMakerUnity2DProxy delegates. */
export abstract class TriggerEventBase extends Action {
  private h = (other: GO) => this.fire(other);
  private set_: Set<(o: GO) => void> | null = null;
  abstract matches(other: GO): boolean;
  onEnter() {
    const t = this.raw<number>("trigger");
    this.set_ = t === 0 ? this.owner.onTriggerEnter : t === 1 ? this.owner.onTriggerStay : this.owner.onTriggerExit;
    this.set_.add(this.h);
  }
  onExit() {
    this.set_?.delete(this.h);
  }
  protected tagOk(other: GO, untaggedMatchesAll: boolean) {
    if (this.isNone("collideTag")) return true;
    const tag = this.get<string>("collideTag", "");
    return !tag || other.tag === tag || (untaggedMatchesAll && tag === "Untagged");
  }
  private fire(other: GO) {
    if (!this.matches(other)) return;
    this.set("storeCollider", other);
    this.send();
  }
  protected send() {
    this.event(this.ev("sendEvent"));
  }
}

registerAction("Trigger2dEvent", class extends TriggerEventBase {
  matches(other: GO) {
    return this.tagOk(other, true);
  }
});

registerAction("Trigger2dEventLayer", class extends TriggerEventBase {
  matches(other: GO) {
    return this.tagOk(other, false) && (this.isNone("collideLayer") || other.layer === this.get<number>("collideLayer"));
  }
});

registerAction("WaitRandom", class extends Action {
  private time = 0;
  private timer = 0;
  private start = 0;
  onEnter() {
    this.time = rand(this.get("timeMin"), this.get("timeMax"));
    if (this.time <= 0) {
      this.event(this.ev("finishEvent"));
      this.finish();
    } else {
      this.start = Time.unscaledTime;
      this.timer = 0;
    }
  }
  onUpdate() {
    if (this.raw<boolean>("realTime")) this.timer = Time.unscaledTime - this.start;
    else this.timer += Time.deltaTime;
    if (this.timer >= this.time) {
      this.finish();
      this.event(this.ev("finishEvent"));
    }
  }
});

// ------------------------------------------------------------- native enemy components (walker.ts)

registerAction("GetComponent", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    const p = this.p("storeComponent") as { typeName?: string } | undefined;
    if (!go || this.isNone("storeComponent") || !p?.typeName) return;
    this.set("storeComponent", go.components.get(p.typeName) ?? null);
  }
});

registerAction("FindAlertRange", class extends Action {
  onEnter() {
    this.set("storeResult", AlertRange.find(this.ownerTarget("target"), this.raw<string>("childName") ?? ""));
    this.finish();
  }
});

registerAction("CheckAlertRange", class extends EveryFrame {
  tick() {
    const a = this.get<AlertRange | null>("alertRange", null);
    this.set("storeResult", a instanceof AlertRange ? a.isHeroInRange : false);
  }
});

registerAction("GetCanSeeHero", class extends EveryFrame {
  tick() {
    const l = this.get<LineOfSightDetector | null>("lineOfSightDetector", null);
    this.set("storeResult", l instanceof LineOfSightDetector ? l.canSeeHero : false);
  }
});

/** WalkerAction: the target's Walker; Apply on enter (and every frame when everyFrame). */
abstract class WalkerAction extends Action {
  private walker: Walker | null = null;
  abstract apply(w: Walker): void;
  onEnter() {
    const go = this.ownerTarget("target");
    this.walker = (go?.components.get("Walker") as Walker | undefined) ?? null;
    if (this.walker) this.apply(this.walker);
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    if (this.walker) this.apply(this.walker);
  }
}

registerAction("StartWalker", class extends WalkerAction {
  apply(w: Walker) {
    if (this.isNone("walkRight")) w.startMoving();
    else w.go_(this.get<boolean>("walkRight") ? 1 : -1);
    w.clearTurnCooldown();
  }
});

registerAction("SendEnemyMessage", class extends Action {
  onEnter() {
    const dir = { "GO LEFT": -1, "GO RIGHT": 1 }[this.get<string>("EventString", "" as never)];
    if (dir) (this.goParam("Target")?.components.get("Walker") as Walker | undefined)?.receiveGo(dir);
    this.finish();
  }
});

registerAction("StopWalker", class extends WalkerAction {
  apply(w: Walker) {
    w.stop(StopReasons.Controlled);
  }
});

registerAction("SetWalkerFacing", class extends WalkerAction {
  apply(w: Walker) {
    if (this.get<boolean>("randomStartDir", false)) w.changeFacing(Math.random() < 0.5 ? 1 : -1);
    else if (!this.isNone("walkRight")) w.changeFacing(this.get<boolean>("walkRight") ? 1 : -1);
  }
});

registerAction("FlipScale", class extends Action {
  onEnter() {
    this.flip();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    if (!this.raw<boolean>("lateUpdate")) this.flip();
  }
  onLateUpdate() {
    if (this.raw<boolean>("lateUpdate")) this.flip();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  private flip() {
    const go = this.ownerTarget();
    if (!go) return;
    if (this.raw<boolean>("flipHorizontally")) go.setScaleX(-go.sx);
    if (this.raw<boolean>("flipVertically")) go.setScaleY(-go.sy);
  }
});

registerAction("SetAudioPitch", class extends EveryFrame {
  tick() {
    // AudioSource.pitch: used for the next one-shot / loop started on this source
    const go = this.ownerTarget();
    if (go && !this.isNone("pitch")) go.audioPitch = this.get<number>("pitch", 1);
  }
});

/**
 * ReceivedDamage: OnCollisionEnter2D / OnTriggerEnter2D / OnTriggerStay2D (PlayMakerUnity2DProxy) with an object
 * carrying the named FSM (the Knight's slash "damages_enemy") whose damageDealt > 0 → store it, send the event.
 */
registerAction("ReceivedDamage", class extends Action {
  private onTrig = (o: GO) => this.check(o);
  private onCol = (c: ContactEvent) => {
    const o = this.fsm.graph.colliderGO(c.collider);
    if (o) this.check(o);
  };
  onEnter() {
    this.owner.onCollisionEnter.add(this.onCol);
    this.owner.onTriggerEnter.add(this.onTrig);
    this.owner.onTriggerStay.add(this.onTrig);
  }
  onExit() {
    this.owner.onCollisionEnter.delete(this.onCol);
    this.owner.onTriggerEnter.delete(this.onTrig);
    this.owner.onTriggerStay.delete(this.onTrig);
  }
  private check(o: GO) {
    const tag = this.isNone("collideTag") ? "" : this.get<string>("collideTag", "");
    if (tag && o.tag !== tag) return;
    if (this.get<boolean>("ignoreAcid", false) && o.tag === "Acid") return;
    if (this.get<boolean>("ignoreWater", false) && o.tag === "Water Surface") return;
    this.set("storeGameObject", o);
    const f = o.fsm(this.get<string>("fsmName", ""));
    if (f && ((f.vars.get("damageDealt")?.value as number) ?? 0) > 0) {
      this.set("storeGameObject", o);
      this.event(this.ev("sendEvent"));
    }
  }
});

/** AudioPlayInState: play the AudioSource (unless already playing), stop it when the state exits. */
registerAction("AudioPlayInState", class extends Action {
  private go: GO | null = null;
  onEnter() {
    this.go = this.ownerTarget();
    if (!this.go) return;
    if (!this.isNone("volume")) this.go.audioVolume = this.get<number>("volume", 1);
    if (!this.go.audioHandle) host(this).playSource(this.go);
  }
  onExit() {
    if (this.go) host(this).stopSource(this.go);
  }
});

/** SendEventByScale: positive / negative x (or y) scale, world (lossy) or local. */
registerAction("SendEventByScale", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (!go) return;
    const world = (this.raw<number>("space") ?? 0) === 0;
    const xs = this.raw<boolean>("xScale") !== false;
    const v = xs ? (world ? go.worldScaleX : go.sx) : (world ? go.worldScaleY : go.sy);
    this.fsm.eventTo(this.params.eventTarget as EventTargetParam, (v > 0 ? this.ev("positiveEvent") : this.ev("negativeEvent")) ?? "");
    this.finish();
  }
});

/** SendMessageV2: SendMessage to a MonoBehaviour method (handlers registered in go.messages). */
registerAction("SendMessageV2", class extends Action {
  onEnter() {
    this.send();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onUpdate() {
    this.send();
  }
  private send() {
    const go = this.ownerTarget();
    const call = this.params.functionCall as { FunctionName: string; parameterType: string; parameter?: { value?: unknown } } | undefined;
    if (!go || !call) return;
    const arg = call.parameterType === "None" ? undefined : this.fsm.read(call.parameter as never, call.parameter?.value);
    go.messages.get(call.FunctionName)?.(arg);
  }
});

/** SetAngularVelocity2d (Rigidbody2D.angularVelocity, degrees/s), on enter and in FixedUpdate. */
registerAction("SetAngularVelocity2d", class extends BodyAction {
  apply(go: GO) {
    if (go.body && !this.isNone("angularVelocity")) go.angularVelocity = this.get<number>("angularVelocity");
  }
});

// =============================================================== Hornet, Brooding Mawlek, Mantis Lords batch

registerAction("SetBoxCollider2DSizeVector", class extends Action {
  onEnter() {
    const go = this.ownerTarget("gameObject1");
    if (go?.box) {
      const size = this.isNone("size") ? go.box.size : this.get<Vec2>("size"), offset = this.isNone("offset") ? go.box.offset : this.get<Vec2>("offset");
      go.box = { size: { x: size.x, y: size.y }, offset: { x: offset.x, y: offset.y }, isTrigger: go.box.isTrigger };
      go.syncBodyShape();
    }
    this.finish();
  }
});

/** SetProperty: only colliders' `enabled` is used. The target is the FSM's own object's collider. */
registerAction("SetProperty", class extends Action {
  onEnter() {
    const p = this.params.targetProperty as unknown as { PropertyName: string; TargetTypeName: string; BoolParameter?: FsmParam };
    if (p?.PropertyName === "enabled" && p.TargetTypeName.includes("Collider2D")) this.fsm.go.colliderEnabled = !!this.fsm.read(p.BoolParameter, false);
    else if (p?.PropertyName === "" || (p?.TargetTypeName === "PlayMakerFSM" && p.PropertyName === "enabled" && this.fsm.read(p.BoolParameter, false))) void 0; // nothing to set, or an FSM that already runs
    else console.warn(`[fsm] SetProperty ${p?.TargetTypeName}.${p?.PropertyName} (${this.fsm.go.name})`);
    this.finish();
  }
});

registerAction("SetBoxColliderTrigger", class extends Action {
  onEnter() {
    const go = this.ownerTarget();
    if (go?.box) go.box = { ...go.box, isTrigger: !!this.get<boolean>("trigger") };
    this.finish();
  }
});

registerAction("DecelerateXY", class extends Action {
  onEnter() {
    this.decel();
  }
  onFixedUpdate() {
    this.decel();
  }
  private decel() {
    const b = this.ownerTarget()?.body;
    if (!b) return;
    const k = (v: number, name: string) => {
      const r = v * this.get<number>(name);
      return Math.sign(r) !== Math.sign(v) || Math.abs(r) < 0.001 ? 0 : r;
    };
    if (!this.isNone("decelerationX")) b.vx = k(b.vx, "decelerationX");
    if (!this.isNone("decelerationY")) b.vy = k(b.vy, "decelerationY");
  }
});

registerAction("FloatInRange", class extends EveryFrame {
  tick() {
    if (this.isNone("floatVariable")) return;
    const v = this.get<number>("floatVariable");
    const ok = v <= this.get<number>("upperValue") && v >= this.get<number>("lowerValue");
    this.set("boolVariable", ok);
    this.event(ok ? this.ev("trueEvent") : this.ev("falseEvent"));
  }
});

registerAction("FloatTestToBool", class extends EveryFrame {
  tick() {
    const a = this.get<number>("float1"), b = this.get<number>("float2");
    this.set("equalBool", Math.abs(a - b) <= this.get<number>("tolerance", 0));
    this.set("lessThanBool", a < b);
    this.set("greaterThanBool", a > b);
  }
});

/** FaceAngle / FaceAngleV2: the z rotation follows the velocity (on enter, then in FixedUpdate when everyFrame). */
for (const n of ["FaceAngle", "FaceAngleV2"]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.face();
      if (!this.raw<boolean>("everyFrame")) this.finish();
    }
    onFixedUpdate() {
      this.face();
    }
    private face() {
      const go = this.ownerTarget();
      if (!go?.body) return;
      const world = n === "FaceAngleV2" && this.get<boolean>("worldSpace", false);
      go.ry = 0;
      go.rot = Math.atan2(go.body.vy, go.body.vx) / D2R + this.get<number>("angleOffset", 0) - (world && go.parent ? go.parent.worldRot : 0);
    }
  });
}

registerAction("FireAtTarget", class extends BodyAction {
  apply(go: GO) {
    const t = this.goParam("target");
    if (!t) return;
    const p = this.isNone("position") ? { x: 0, y: 0 } : this.get<Vec2>("position") ?? { x: 0, y: 0 };
    let a = Math.atan2(t.y + p.y - go.y, t.x + p.x - go.x) / D2R;
    const spread = this.isNone("spread") ? 0 : this.get<number>("spread", 0);
    if (spread) a += rand(-spread, spread);
    const s = this.get<number>("speed");
    go.setVelocity(s * Math.cos(a * D2R), s * Math.sin(a * D2R));
  }
});

registerAction("GetRotation", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const z = ((((this.raw<number>("space") ?? 0) === 0 ? go.worldRot : go.rot) % 360) + 360) % 360; // eulerAngles: 0–360
    this.set("vector", { x: 0, y: go.ry, z });
    this.set("xAngle", 0);
    this.set("yAngle", go.ry);
    this.set("zAngle", z);
  }
});

registerAction("Vector3AddXYZ", class extends EveryFrame {
  tick() {
    const v = this.get<{ x: number; y: number; z: number }>("vector3Variable"), k = this.raw<boolean>("perSecond") ? Time.deltaTime : 1;
    this.set("vector3Variable", { x: v.x + this.get<number>("addX", 0) * k, y: v.y + this.get<number>("addY", 0) * k, z: (v.z ?? 0) + this.get<number>("addZ", 0) * k });
  }
});

registerAction("SetRecoilSpeed", class extends Action {
  onEnter() {
    const go = this.ownerTarget("target");
    if (go?.recoil) go.recoil.speedBase = this.get<number>("newRecoilSpeed", 0);
    this.finish();
  }
});

/** SendRandomEventV2 plus "missed" counters: an event passed over missedMax times in a row is sent next. */
registerAction("SendRandomEventV3", class extends Action {
  onEnter() {
    const events = this.params.events as (string | null)[];
    const int = (p: unknown) => this.fsm.read(p as never, 0) as number;
    const hit = this.params.trackingInts as never[], missed = this.params.trackingIntsMissed as never[];
    const max = this.params.eventMax as unknown[], missedMax = this.params.missedMax as unknown[];
    const send = (i: number, n: number) => {
      hit.forEach((t) => this.fsm.write(t, 0));
      missed.forEach((t) => this.fsm.write(t, int(t) + 1));
      this.fsm.write(missed[i], 0);
      this.fsm.write(hit[i], n);
      this.event(events[i]);
    };
    for (let loops = 0; ; loops++) {
      const i = weightedIndexOf(this, "weights");
      if (i !== -1) {
        let due = -1;
        missed.forEach((t, k) => int(t) >= int(missedMax[k]) && (due = k));
        if (due >= 0) {
          send(due, 1);
          break;
        }
        if (int(hit[i]) < int(max[i])) {
          send(i, int(hit[i]) + 1);
          break;
        }
      }
      if (loops >= 100) {
        this.event(events[0]);
        break;
      }
    }
    this.finish();
  }
});

registerAction("GetPlayerDataInt", class extends Action {
  onEnter() {
    this.set("storeValue", host(this).playerData?.getInt?.(this.get<string>("intName")) ?? 0);
    this.finish();
  }
});

registerAction("IntAddV2", class extends Action {
  onEnter() {
    this.add();
    if (!this.raw<boolean>("everyFrame")) this.finish();
  }
  onFixedUpdate() {
    this.add();
  }
  private add() {
    this.set("intVariable", this.get<number>("intVariable") + this.get<number>("add"));
  }
});

registerAction("GetSpeed2d", class extends EveryFrame {
  tick() {
    const b = this.ownerTarget()?.body;
    if (b) this.set("storeResult", Math.hypot(b.vx, b.vy));
  }
});

registerAction("GetTag", class extends EveryFrame {
  tick() {
    const go = this.goParam("gameObject");
    if (go) this.set("storeResult", go.tag);
  }
});

getFsmVar("GetFsmGameObject");
getFsmVar("GetFsmString");

// ---- iTween (iTween.cs: Start fixes the targets on the next Update; each Update applies, then advances)

const EASE: Record<string, (k: number) => number> = {
  linear: (k) => k,
  easeInSine: (k) => 1 - Math.cos((k * Math.PI) / 2),
  easeOutSine: (k) => Math.sin((k * Math.PI) / 2),
  easeInOutSine: (k) => (1 - Math.cos(k * Math.PI)) / 2,
  easeInQuad: (k) => k * k,
  easeOutQuad: (k) => k * (2 - k),
  easeInOutQuad: (k) => (k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) ** 2),
  easeInCubic: (k) => k ** 3,
  easeOutCubic: (k) => 1 - (1 - k) ** 3,
  easeInOutCubic: (k) => (k < 0.5 ? 4 * k ** 3 : 1 - 4 * (1 - k) ** 3),
};

interface V3 { x: number; y: number; z: number }

export abstract class TweenAction extends Action {
  abstract readonly type: string;
  /** Start value, end value and how to apply the eased value. */
  abstract begin(go: GO): { from: V3; to: V3; apply(v: V3): void };
  onEnter() {
    const go = this.ownerTarget();
    if (!go) return;
    const g = this.fsm.graph;
    const label = (this.params.easeType as { label?: string; value?: string } | string) ?? "linear";
    const ease = EASE[typeof label === "string" ? label : label.label ?? String(label.value)] ?? EASE.linear;
    const lt = this.params.loopType as { label?: string } | string | undefined;
    const loop = (typeof lt === "object" ? lt?.label : lt) === "loop";
    const delay = this.isNone("delay") ? 0 : this.get<number>("delay", 0);
    const time = this.isNone("time") ? 1 : this.get<number>("time", 1), speed = this.isNone("speed") ? null : this.get<number>("speed");
    let wait = delay, fresh = true, run = 0, dur = 1;
    let t: ReturnType<TweenAction["begin"]> | null = null;
    g.tweens = g.tweens.filter((x) => x.go !== go || x.type !== this.type); // iTween.ConflictCheck
    g.tweens.push({
      go, type: this.type,
      step: () => {
        if (fresh) return (fresh = false); // the component's Start runs on the frame after it was added
        if (wait > 0 && (wait -= Time.deltaTime) > 0) return false;
        if (!t) {
          t = this.begin(go);
          dur = speed === null ? time : Math.hypot(t.to.x - t.from.x, t.to.y - t.from.y, t.to.z - t.from.z) / speed;
        }
        const k = dur > 0 ? Math.min(1, run / dur) : 1, e = k >= 1 ? 1 : ease(k);
        const { from, to } = t;
        t.apply({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, z: from.z + (to.z - from.z) * e });
        if (k < 1) {
          run += Time.deltaTime;
          return false;
        }
        if (loop) {
          run = 0; // iTween.TweenLoop "loop": from the start again, same targets
          return false;
        }
        if (this.active) {
          this.event(this.ev("finishEvent"));
          this.finish();
        }
        return true;
      },
    });
  }
  onExit() {
    // iTween.Stop(target, type) unless stopOnExit is explicitly false
    const go = this.ownerTarget(), g = this.fsm.graph;
    if (go && (this.isNone("stopOnExit") || this.get<boolean>("stopOnExit"))) g.tweens = g.tweens.filter((x) => x.go !== go || x.type !== this.type);
    this.active = false;
  }
}

export const vec3 = (a: Action, name: string): V3 => ({ x: 0, y: 0, z: 0, ...(a.isNone(name) ? {} : a.get<Partial<V3>>(name)) });

registerAction("iTweenMoveTo", class extends TweenAction {
  readonly type = "move";
  begin(go: GO) {
    const local = this.raw<number>("space") === 1;
    const at = this.goParam("transformPosition"), to = vec3(this, "vectorPosition");
    if (at) {
      to.x += at.x;
      to.y += at.y;
      to.z += at.z;
    }
    const from = { ...(local ? go.localPosition : { x: go.x, y: go.y }), z: local ? go.lz : go.z };
    return {
      from, to,
      apply: (v: V3) => {
        if (local) {
          go.setLocalPosition(v.x, v.y);
          go.lz = v.z;
        } else {
          go.setPosition(v.x, v.y);
          go.lz = v.z - (go.parent ? go.parent.z : 0);
        }
      },
    };
  }
});

registerAction("iTweenMoveBy", class extends TweenAction {
  readonly type = "move";
  begin(go: GO) {
    const amount = vec3(this, "vector"), self = this.raw<number>("space") === 1;
    const prev = { x: 0, y: 0, z: 0 };
    return {
      from: { x: 0, y: 0, z: 0 }, to: amount,
      apply: (v: V3) => {
        // Transform.Translate(step, space)
        let dx = v.x - prev.x, dy = v.y - prev.y;
        if (self) {
          const r = go.worldRot * D2R, mx = dx * (go.ry === 180 ? -1 : 1);
          [dx, dy] = [mx * Math.cos(r) - dy * Math.sin(r), mx * Math.sin(r) + dy * Math.cos(r)];
        }
        go.setPosition(go.x + dx, go.y + dy);
        go.lz += v.z - prev.z;
        Object.assign(prev, v);
      },
    };
  }
});

registerAction("iTweenScaleTo", class extends TweenAction {
  readonly type = "scale";
  begin(go: GO) {
    const ref = this.goParam("transformScale"), to = vec3(this, "vectorScale");
    if (ref) {
      to.x += ref.sx;
      to.y += ref.sy;
    }
    return {
      from: { x: go.sx, y: go.sy, z: 1 }, to,
      apply: (v: V3) => {
        go.sx = v.x;
        go.sy = v.y;
        go.syncBodyShape();
      },
    };
  }
});

registerAction("iTweenScaleBy", class extends TweenAction {
  readonly type = "scale";
  begin(go: GO) {
    const by = vec3(this, "vector");
    return {
      from: { x: go.sx, y: go.sy, z: 1 }, to: { x: go.sx * by.x, y: go.sy * by.y, z: 1 },
      apply: (v: V3) => {
        go.sx = v.x;
        go.sy = v.y;
        go.syncBodyShape();
      },
    };
  }
});

// ---- Brooding Mawlek

/** SetMaterialColor "_Color": multiplies the sprite. */
registerAction("SetMaterialColor", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget(), c = this.get<{ r: number; g: number; b: number; a: number }>("color");
    if (go && c) go.color = [c.r, c.g, c.b, c.a];
  }
});

registerAction("BoolNoneTrue", class extends EveryFrame {
  tick() {
    const vars = (this.params.boolVariables as never[]) ?? [];
    if (!vars.length) return;
    const none = vars.every((v) => !this.fsm.read(v, false));
    if (none) this.event(this.ev("sendEvent"));
    this.set("storeResult", none);
  }
});

registerAction("BoolAnyTrue", class extends EveryFrame {
  tick() {
    const vars = (this.params.boolVariables as never[]) ?? [];
    if (!vars.length) return;
    const any = vars.some((v) => !!this.fsm.read(v, false));
    if (any) this.event(this.ev("sendEvent"));
    this.set("storeResult", any);
  }
});

registerAction("CheckAlertRangeByName", class extends EveryFrame {
  tick() {
    const r = this.owner.find(this.raw<string>("childName"))?.components.get("AlertRange") as AlertRange | undefined;
    this.set("storeResult", !!r?.isHeroInRange);
  }
});

// ---- Mantis Lords

for (const key of ["Up", "Down"] as const) {
  registerAction(`ListenFor${key}`, class extends Action {
    onUpdate() {
      const a = host(this).input?.(key === "Up" ? "up" : "down");
      if (!a) return;
      const target = (this.params.eventTarget as EventTargetParam | undefined) ?? null;
      const send = (p: string) => {
        const ev = this.ev(p);
        if (ev) this.fsm.eventTo(target, ev);
      };
      if (a.wasPressed) send("wasPressed");
      if (a.wasReleased) send("wasReleased");
      send(a.isPressed ? "isPressed" : "isNotPressed");
    }
  });
}

registerAction("RandomBool", class extends Action {
  onEnter() {
    this.set("storeResult", randInt(0, 100) < 50);
    this.finish();
  }
});

registerAction("AddForce2d", class extends BodyAction {
  apply(go: GO) {
    if (!go.body) return;
    const v = this.isNone("vector") ? { x: 0, y: 0 } : this.get<Vec2>("vector");
    // ForceMode2D.Force over the next step (mass 1)
    go.body.vx += (this.isNone("x") ? v.x : this.get<number>("x")) * FIXED_DT;
    go.body.vy += (this.isNone("y") ? v.y : this.get<number>("y")) * FIXED_DT;
  }
});

registerAction("ChaseObjectGround", class extends Action {
  private turning = false;
  onEnter() {
    this.chase();
  }
  onFixedUpdate() {
    this.chase();
  }
  private chase() {
    const go = this.ownerTarget(), t = this.goParam("target"), b = go?.body;
    if (!go || !t || !b) return;
    const r = this.get<number>("turnRange", 0);
    if (!(go.x < t.x - r) && !(go.x > t.x + r)) return;
    const d = go.x < t.x ? 1 : -1, max = this.get<number>("speedMax");
    b.vx += d * this.get<number>("acceleration");
    if (this.raw<boolean>("animateTurnAndRun")) {
      if (b.vx * d < 0 && !this.turning) {
        go.anim?.play(this.get<string>("turnAnimation"));
        this.turning = true;
      }
      if (b.vx * d > 0 && this.turning) {
        go.anim?.play(this.get<string>("runAnimation"));
        this.turning = false;
      }
    }
    b.vx = Math.min(max, Math.max(-max, b.vx));
  }
});

// ---- Massive Moss Charger, Soul Master, Dung Defender

registerAction("GGCheckIfBossSequence", class extends Action {
  onEnter() {
    this.event(this.ev("falseEvent"));
    this.finish();
  }
});

/** (a room without a zone of its own counts as the one that is asked for, unless that is the dream world) */
registerAction("CheckCurrentMapZone", class extends Action {
  onEnter() {
    const ask = this.get<string>("mapZone"), zone = host(this).mapZone;
    this.event(this.ev((zone ? zone === ask : ask !== "DREAM_WORLD") ? "equalEvent" : "notEqualEvent"));
    this.finish();
  }
});

/** WaitForHeroInPosition: he always is. SetTextMeshProColor: no object here has text. */
registerAction("EndGGBossScene", class extends Action {
  onEnter() {
    this.fsm.graph.ended = true;
    this.finish();
  }
});

for (const n of ["WaitForHeroInPosition", "SetTextMeshProColor", "DebugFloat"]) {
  registerAction(n, class extends Action {
    onEnter() {
      this.finish();
    }
  });
}

registerAction("BoundsBoxCollider", class extends EveryFrame {
  tick() {
    const b = this.ownerTarget("gameObject1")?.worldBox();
    if (!b) return;
    this.set("scaleVector2", { x: b.x1 - b.x0, y: b.y1 - b.y0 });
    this.set("scaleX", b.x1 - b.x0);
    this.set("scaleY", b.y1 - b.y0);
  }
});

registerAction("BoxColliderOffset", class extends EveryFrame {
  tick() {
    const o = this.ownerTarget("gameObject1")?.box?.offset;
    if (!o) return;
    this.set("offsetVector2", { x: o.x, y: o.y });
    this.set("offsetX", o.x);
    this.set("offsetY", o.y);
  }
});

registerAction("HasComponent", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget(), name = this.get<string>("component");
    const has = !!go && (name === "BoxCollider2D" ? !!go.box : go.components.has(name));
    this.set("store", has);
    this.event(this.ev(has ? "trueEvent" : "falseEvent"));
  }
});

for (const [n, kind] of [["SetCircleCollider", "circle"], ["SetPolygonCollider", "polygon"]] as const) {
  registerAction(n, class extends Action {
    onEnter() {
      const go = this.ownerTarget()?.colliderPart(kind);
      if (go) go.colliderEnabled = !!this.get<boolean>("active");
      this.finish();
    }
  });
}

/** Once on enter and once per FixedUpdate. */
export abstract class FixedAction extends Action {
  abstract tick(go: GO, b: NonNullable<GO["body"]>): void;
  onEnter() {
    this.onFixedUpdate();
  }
  onFixedUpdate() {
    const go = this.ownerTarget();
    if (go?.body) this.tick(go, go.body);
  }
}

registerAction("Decelerate", class extends FixedAction {
  tick(_go: GO, b: NonNullable<GO["body"]>) {
    const d = this.get<number>("deceleration");
    b.vx = Math.sign(b.vx) * Math.max(0, Math.abs(b.vx) - d);
    b.vy = Math.sign(b.vy) * Math.max(0, Math.abs(b.vy) - d);
  }
});

registerAction("ChaseObjectV2", class extends FixedAction {
  tick(go: GO, b: NonNullable<GO["body"]>) {
    const t = this.goParam("target");
    if (!t) return;
    let dx = t.x + this.get<number>("offsetX", 0) - go.x, dy = t.y + this.get<number>("offsetY", 0) - go.y;
    const l = Math.max(1, Math.hypot(dx, dy)), f = this.get<number>("accelerationForce"), max = this.get<number>("speedMax");
    dx = (dx / l) * f;
    dy = (dy / l) * f;
    // the clamp sees the velocity before this step's force, which the solver adds afterwards (mass 1)
    const v = Math.hypot(b.vx, b.vy), k = v > max ? max / v : 1;
    b.vx = b.vx * k + dx * FIXED_DT;
    b.vy = b.vy * k + dy * FIXED_DT;
  }
});

registerAction("AccelerateVelocity", class extends Action {
  onFixedUpdate() {
    const b = this.ownerTarget()?.body;
    if (!b) return;
    const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
    if (!this.isNone("xAccel")) b.vx = clamp(b.vx + this.get<number>("xAccel"), this.get<number>("xMaxSpeed"));
    if (!this.isNone("yAccel")) b.vy = clamp(b.vy + this.get<number>("yAccel"), this.get<number>("yMaxSpeed"));
  }
});

registerAction("SetPositionToObject", class extends Action {
  onEnter() {
    const go = this.ownerTarget(), t = this.goParam("targetObject");
    if (go && t) {
      go.setPosition(t.x + (this.isNone("xOffset") ? 0 : this.get<number>("xOffset")), t.y + (this.isNone("yOffset") ? 0 : this.get<number>("yOffset")));
      go.lz = t.z + (this.isNone("zOffset") ? 0 : this.get<number>("zOffset")) - (go.parent?.z ?? 0);
    }
    this.finish();
  }
});

registerAction("DestroyAllChildren", class extends Action {
  onEnter() {
    for (const c of [...(this.goParam("gameObject") ?? this.ownerTarget())?.children ?? []]) c.destroy();
    this.finish();
  }
});

registerAction("DetachChildren", class extends Action {
  onEnter() {
    for (const c of [...(this.ownerTarget()?.children ?? [])]) c.setParent(null);
    this.finish();
  }
});

registerAction("SetColorValue", class extends EveryFrame {
  tick() {
    this.set("colorVariable", this.get("color"));
  }
});

registerAction("GetColorRGBA", class extends EveryFrame {
  tick() {
    const c = this.get<Rgba>("color");
    this.set("storeRed", c.r);
    this.set("storeGreen", c.g);
    this.set("storeBlue", c.b);
    this.set("storeAlpha", c.a);
  }
});

registerAction("GetMaterialColor", class extends Action {
  onEnter() {
    const c = this.ownerTarget()?.color;
    if (c) this.set("color", { r: c[0], g: c[1], b: c[2], a: c[3] });
    this.finish();
  }
});

registerAction("GetVector3XYZ", class extends EveryFrame {
  tick() {
    const v = vec3(this, "vector3Variable");
    this.set("storeX", v.x);
    this.set("storeY", v.y);
    this.set("storeZ", v.z);
  }
});

registerAction("Vector3Lerp", class extends EveryFrame {
  tick() {
    const a = vec3(this, "fromVector"), b = vec3(this, "toVector"), k = Math.max(0, Math.min(1, this.get<number>("amount")));
    this.set("storeResult", { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
  }
});

registerAction("GetAngleBetweenPoints", class extends EveryFrame {
  tick() {
    const a = vec3(this, "point1"), b = vec3(this, "point2"), d = Math.atan2(a.y - b.y, a.x - b.x) / D2R;
    this.set("storeAngle", d < 0 ? d + 360 : d);
  }
});

registerAction("DistanceBetweenPoints", class extends EveryFrame {
  tick() {
    const a = vec3(this, "point1"), b = vec3(this, "point2");
    // (without ignoreZ the second point still loses its z: it goes through a Vector2)
    this.set("distanceResult", this.raw<boolean>("ignoreZ") ? Math.hypot(a.x - b.x, a.y - b.y) : Math.hypot(a.x - b.x, a.y - b.y, a.z));
  }
});

registerAction("RandomFloatEither", class extends Action {
  onEnter() {
    this.set("storeResult", this.get(randInt(0, 100) < 50 ? "value1" : "value2"));
    this.finish();
  }
});

registerAction("FloatAddV2", class extends EveryFrame {
  tick() {
    if (!this.isNone("activeBool") && !this.get<boolean>("activeBool")) return;
    this.set("floatVariable", this.get<number>("floatVariable") + this.get<number>("add") * (this.raw<boolean>("perSecond") ? Time.deltaTime : 1));
  }
});

for (const [n, pick] of [["SetFloatToHighest", Math.max], ["SetFloatToSmallest", Math.min]] as const) {
  registerAction(n, class extends EveryFrame {
    tick() {
      this.set("floatVariable", pick(this.get<number>("value1"), this.get<number>("value2")));
    }
  });
}

registerAction("FadeAudio", class extends Action {
  private volume(v: number) {
    const go = this.ownerTarget();
    if (!go) return;
    go.audioVolume = v;
    if (go.audioHandle?.gain) go.audioHandle.gain.value = v;
  }
  onEnter() {
    this.volume(this.get<number>("startVolume"));
  }
  onExit() {
    this.volume(this.get<number>("endVolume"));
  }
  onUpdate() {
    const go = this.ownerTarget(), a = this.get<number>("startVolume"), b = this.get<number>("endVolume");
    if (!go) return;
    const v = go.audioVolume + (b - a) * (Time.deltaTime / this.get<number>("time")), done = a > b ? v <= b : v >= b;
    this.volume(done ? b : v);
    if (done) this.finish();
  }
});
