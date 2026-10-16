// PlayMaker / Hollow Knight FSM actions, ported from reference/decompiled/actions/*.cs.
// Only what the implemented fights use; unknown actions log once and finish immediately.
import type { ContactEvent, Vec2 } from "../engine/physics";
import { Time } from "../engine/time";
import type { GO } from "./gameObject";
import { Action, registerAction } from "./runtime";
import type { EventTargetParam, ObjRef } from "./types";

const D2R = Math.PI / 180;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const host = (a: Action) => a.fsm.graph.host;

/** Base for actions with an optional everyFrame flag. */
abstract class EveryFrame extends Action {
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
    this.set("variable", this.goParam("gameObject"));
  }
});

registerAction("EaseFloat", class extends Action {
  private t = 0;
  onEnter() {
    this.t = 0;
    this.set("floatVariable", this.get("fromValue"));
  }
  onUpdate() {
    const dur = this.get<number>("time");
    this.t += this.raw<boolean>("realTime") ? Time.unscaledDeltaTime : Time.deltaTime;
    const k = Math.min(1, this.t / dur);
    const from = this.get<number>("fromValue"), to = this.get<number>("toValue");
    const e = this.raw<boolean>("reverse") ? 1 - k : k; // easeType 21 = linear (only one used so far)
    this.set("floatVariable", from + (to - from) * e);
    if (k >= 1) {
      this.finish();
      this.event(this.ev("finishEvent"));
    }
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
    this.event(host(this).isBossScene ? this.ev("bossSceneEvent") : this.ev("regularSceneEvent"));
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
    if (go && !parent && go.parent) {
      const x = go.x, y = go.y, sx = go.worldScaleX, sy = go.worldScaleY;
      go.parent.children = go.parent.children.filter((c) => c !== go);
      go.parent = null;
      go.lx = x;
      go.ly = y;
      go.sx = sx;
      go.sy = sy;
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
      const rec = (g: GO) => { g.activeSelf = v; g.children.forEach(rec); };
      rec(go);
    } else go.activeSelf = v;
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

const setFsmVar = (name: string) =>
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
    this.set("vector", { x: go.x, y: go.y, z: go.z });
    this.set("x", go.x);
    this.set("y", go.y);
    this.set("z", go.z);
  }
});

registerAction("SetPosition", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    const v = this.isNone("vector") ? { x: go.x, y: go.y } : (this.get<Vec2>("vector") ?? { x: go.x, y: go.y });
    const x = this.isNone("x") ? v.x : this.get<number>("x");
    const y = this.isNone("y") ? v.y : this.get<number>("y");
    go.setPosition(x, y);
  }
});

registerAction("GetScale", class extends EveryFrame {
  tick() {
    const go = this.ownerTarget();
    if (!go) return;
    this.set("xScale", go.sx);
    this.set("yScale", go.sy);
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
abstract class BodyAction extends Action {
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
    if (!go.body) return;
    let vx = go.body.vx, vy = go.body.vy;
    if (!this.isNone("vector")) {
      const v = this.get<Vec2>("vector");
      vx = v.x;
      vy = v.y;
    }
    if (!this.isNone("x")) vx = this.get<number>("x");
    if (!this.isNone("y")) vy = this.get<number>("y");
    go.setVelocity(vx, vy);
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
    const go = this.ownerTarget();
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

/** CheckCollisionSide(+Enter): raycasts 0.08 out of each side of the collider bounds. */
abstract class CollisionSideBase extends Action {
  private handler = (c: ContactEvent) => this.onContact(c);
  abstract readonly enter: boolean;
  onEnter() {
    (this.enter ? this.owner.onCollisionEnter : this.owner.onCollisionStay).add(this.handler);
  }
  onExit() {
    (this.enter ? this.owner.onCollisionEnter : this.owner.onCollisionStay).delete(this.handler);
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
  }
});

registerAction("Tk2dWatchAnimationEvents", class extends Action {
  onEnter() {
    const anim = this.ownerTarget()?.anim;
    const done = this.ev("animationCompleteEvent");
    if (anim && done) anim.onComplete = () => this.fsm.event(done);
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
      go.health.invincibleFromDirection = this.get<number>("InvincibleFromDirection", 0);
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
      if (one?.name) host(this).playClip(one.name, this.get<number>("volume", 1), 1, { x: go.x, y: go.y });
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
    host(this).playClip(clip.name, vol, rand(this.get("pitchMin", 1), this.get("pitchMax", 1)), { x: at.x, y: at.y });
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

function spawnPos(a: Action): { pos: Vec2; rot: number; z: number } {
  const sp = a.goParam("spawnPoint");
  const p = a.isNone("position") ? null : a.get<{ x: number; y: number; z?: number }>("position");
  const r = a.isNone("rotation") ? null : a.get<{ x: number; y: number; z: number }>("rotation");
  if (sp) return { pos: { x: sp.x + (p?.x ?? 0), y: sp.y + (p?.y ?? 0) }, rot: r ? r.z : sp.rot, z: sp.z + (p?.z ?? 0) };
  return { pos: { x: p?.x ?? 0, y: p?.y ?? 0 }, rot: r?.z ?? 0, z: p?.z ?? 0 };
}

const spawnAction = (name: string) =>
  registerAction(name, class extends Action {
    onEnter() {
      const prefab = this.raw<ObjRef | null>("gameObject");
      if (prefab?.name) {
        const { pos, rot, z } = spawnPos(this);
        const go = host(this).spawn(prefab.name, pos, rot, z);
        this.set("storeObject", go);
      }
      this.finish();
    }
  });
spawnAction("CreateObject");
spawnAction("SpawnObjectFromGlobalPool");

registerAction("SpawnRandomObjects", class extends Action {
  onEnter() {
    const prefab = this.raw<ObjRef | null>("gameObject");
    const { pos } = spawnPos(this);
    const n = Math.round(rand(this.get("spawnMin"), this.get("spawnMax")));
    host(this).spawnParticles(prefab?.name ?? "", pos, n, this.get("speedMin"), this.get("speedMax"), this.get("angleMin"), this.get("angleMax"), this.get("originVariation", 0));
    this.finish();
  }
});

registerAction("FlingObjectsFromGlobalPool", class extends Action {
  onEnter() {
    const prefab = this.raw<ObjRef | null>("gameObject");
    const { pos } = spawnPos(this);
    const n = Math.round(rand(this.get("spawnMin"), this.get("spawnMax")));
    host(this).spawnParticles(prefab?.name ?? "Geo", pos, n, this.get("speedMin"), this.get("speedMax"), this.get("angleMin"), this.get("angleMax"), this.get("originVariationX", 0));
    this.finish();
  }
});

registerAction("SpawnBlood", class extends Action {
  onEnter() {
    const { pos } = spawnPos(this);
    const n = Math.round(rand(this.get("spawnMin"), this.get("spawnMax")));
    host(this).spawnParticles("Blood", pos, n, this.get("speedMin"), this.get("speedMax"), this.get("angleMin"), this.get("angleMax"));
    this.finish();
  }
});

registerAction("SpawnBloodTime", class extends Action {
  private t = 0;
  onEnter() {
    this.t = 0;
  }
  onUpdate() {
    this.t += Time.deltaTime;
    if (this.t >= this.get<number>("delay", 0.1)) {
      this.t = 0;
      const { pos } = spawnPos(this);
      const n = Math.round(rand(this.get("spawnMin"), this.get("spawnMax")));
      host(this).spawnParticles("Blood", pos, n, this.get("speedMin"), this.get("speedMax"), this.get("angleMin"), this.get("angleMax"));
    }
  }
});

// Particle-system controls: visual only (handled by the effects layer when a GO has particles)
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
