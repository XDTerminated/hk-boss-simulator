// PlayMaker runtime: a port of HutongGames.PlayMaker.Fsm / FsmState execution semantics
// (reference/decompiled/playmaker/HutongGames.PlayMaker/Fsm.cs, FsmState.cs).
import type { ContactEvent } from "../engine/physics";
import { Time } from "../engine/time";
import type { GO, SceneGraph } from "./gameObject";
import type { ActionData, EventTargetParam, FsmData, FsmParam, ObjRef, OwnerDefault, StateData } from "./types";

// ------------------------------------------------------------------ variables

type VarType = "Float" | "Int" | "Bool" | "String" | "Vector2" | "Vector3" | "Color" | "GameObject" | "Object" | "Array" | "Enum" | string;

export class FsmVar {
  constructor(public type: VarType, public value: unknown) {}
}

/** PlayMaker global variables (Hero, CameraParent, …) shared by every FSM in a fight. */
export class GlobalVars {
  vars = new Map<string, FsmVar>();
  get(name: string) {
    let v = this.vars.get(name);
    if (!v) this.vars.set(name, (v = new FsmVar("Object", null)));
    return v;
  }
}

// ------------------------------------------------------------------ execution stack

const execStack: Fsm[] = [];
const executingFsm = () => execStack[execStack.length - 1] ?? null;
/** FsmEventData.SentByFsm (static in PlayMaker). */
let sentByFsm: Fsm | null = null;
/** Fsm.EventData.SentByFsm as an action sees it (stays set after the event, like PlayMaker's static EventData). */
let eventDataSentBy: Fsm | null = null;
export const lastEventSender = () => eventDataSentBy;

// ------------------------------------------------------------------ actions

export abstract class Action {
  fsm!: Fsm;
  state!: FsmStateRt;
  params!: Record<string, any>;
  enabled = true;
  active = false;
  finished = false;
  entered = false;

  get owner(): GO {
    return this.fsm.go;
  }

  init(fsm: Fsm, state: FsmStateRt, data: ActionData) {
    this.fsm = fsm;
    this.state = state;
    this.params = data.params;
    this.enabled = data.enabled !== false;
  }

  finish() {
    this.active = false;
    this.finished = true;
    this.state.finishAction(this);
  }

  onEnter(): void {}
  onUpdate(): void {}
  onFixedUpdate(): void {}
  onLateUpdate(): void {}
  onExit(): void {}
  /** Return true to consume the event. */
  onEvent(_name: string): boolean {
    return false;
  }

  // ---- param helpers (FsmXxx resolution)

  p(name: string): FsmParam | undefined {
    return this.params[name] as FsmParam | undefined;
  }
  isNone(name: string) {
    const p = this.p(name);
    return !p || !!p.isNone;
  }
  get<T = number>(name: string, fallback?: T): T {
    return this.fsm.read(this.p(name), fallback) as T;
  }
  set(name: string, value: unknown) {
    this.fsm.write(this.p(name), value);
  }
  /** FsmEvent param (event name or null). */
  ev(name: string): string | null {
    const v = this.params[name];
    return typeof v === "string" ? v : null;
  }
  raw<T = unknown>(name: string): T {
    const v = this.params[name] as any;
    return (v && typeof v === "object" && "value" in v ? v.value : v) as T;
  }
  /** FsmOwnerDefault → GameObject */
  ownerTarget(name = "gameObject"): GO | null {
    return this.fsm.ownerDefault(this.params[name] as OwnerDefault | undefined);
  }
  goParam(name: string): GO | null {
    const v = this.fsm.read(this.p(name), null);
    return this.fsm.resolveGO(v);
  }
  event(name: string | null) {
    if (name) this.fsm.event(name);
  }
}

type ActionCtor = new () => Action;
export const ACTIONS = new Map<string, ActionCtor>();
export function registerAction(name: string, ctor: ActionCtor) {
  ACTIONS.set(name, ctor);
}
const warned = new Set<string>();

class MissingAction extends Action {
  onEnter() {
    this.finish();
  }
}

// ------------------------------------------------------------------ state

export class FsmStateRt {
  readonly actions: Action[] = [];
  activeActions: Action[] = [];
  private finishedActions: Action[] = [];
  active = false;
  finished = false;
  stateTime = 0;
  loopCount = 0;

  constructor(readonly fsm: Fsm, readonly data: StateData) {
    for (const a of data.actions) {
      const short = a.type.split(".").pop()!;
      const Ctor = ACTIONS.get(short);
      if (!Ctor && a.enabled !== false && !warned.has(short)) {
        warned.add(short);
        console.warn(`[fsm] action not implemented: ${short} (${fsm.go.name}/${fsm.name}/${data.name})`);
      }
      const act = Ctor ? new Ctor() : new MissingAction();
      act.init(fsm, this, a);
      this.actions.push(act);
    }
  }

  get name() {
    return this.data.name;
  }

  onEnter() {
    this.loopCount++;
    this.active = true;
    this.finished = false;
    this.finishedActions = [];
    this.stateTime = 0;
    this.activeActions = [];
    if (this.activateActions(0)) this.checkAllActionsFinished();
  }

  private activateActions(start: number) {
    for (let i = start; i < this.actions.length; i++) {
      const a = this.actions[i];
      if (!a.enabled) {
        a.finished = true;
        continue;
      }
      a.active = true;
      a.finished = false;
      a.entered = true;
      a.onEnter();
      if (!a.finished) this.activeActions.push(a);
      if (this.fsm.isSwitchingState) return false;
    }
    return true;
  }

  onEvent(name: string) {
    let flag = false;
    for (const a of this.activeActions) flag = a.onEvent(name);
    return this.fsm.isSwitchingState || flag;
  }

  onFixedUpdate() {
    for (const a of this.activeActions) a.onFixedUpdate();
    this.checkAllActionsFinished();
  }

  onUpdate() {
    if (this.finished) return;
    this.stateTime += Time.deltaTime;
    for (const a of this.activeActions) a.onUpdate();
    this.checkAllActionsFinished();
  }

  onLateUpdate() {
    for (const a of this.activeActions) a.onLateUpdate();
    this.checkAllActionsFinished();
  }

  finishAction(a: Action) {
    this.finishedActions.push(a);
  }

  private removeFinishedActions() {
    if (!this.finishedActions.length) return;
    const done = new Set(this.finishedActions);
    this.activeActions = this.activeActions.filter((a) => !done.has(a));
    this.finishedActions = [];
  }

  checkAllActionsFinished() {
    if (!this.finished && this.active && !this.fsm.isSwitchingState) {
      this.removeFinishedActions();
      if (this.activeActions.length === 0) {
        this.finished = true;
        this.fsm.event("FINISHED");
      }
    }
  }

  onExit() {
    this.active = false;
    this.finished = false;
    for (const a of this.actions) {
      if (a.entered) {
        a.onExit();
        a.entered = false;
      }
    }
  }
}

// ------------------------------------------------------------------ fsm

interface DelayedEvent { target: EventTargetParam | null; event: string; timer: number; sent: boolean; handle: object }

export class Fsm {
  readonly name: string;
  readonly states = new Map<string, FsmStateRt>();
  readonly vars = new Map<string, FsmVar>();
  activeState: FsmStateRt | null = null;
  /** Fsm.PreviousActiveState */
  previousState: FsmStateRt | null = null;
  private activeStateEntered = false;
  private switchToState: FsmStateRt | null = null;
  started = false;
  enabled = true;
  /** PlayMakerFixedUpdate proxy present. */
  handleFixedUpdate = true;
  private delayed: DelayedEvent[] = [];
  /** Fsm.Collision2DInfo */
  collision: ContactEvent | null = null;

  constructor(readonly go: GO, readonly data: FsmData, readonly graph: SceneGraph, readonly globals: GlobalVars, overrides?: Record<string, unknown>) {
    this.name = data.name;
    for (const [type, vars] of Object.entries(data.variables ?? {})) {
      for (const [n, v] of Object.entries(vars)) this.vars.set(n, new FsmVar(type, cloneVal(v)));
    }
    if (overrides) for (const [n, v] of Object.entries(overrides)) {
      const fv = this.vars.get(n);
      if (fv) fv.value = v;
    }
    for (const s of data.states) this.states.set(s.name, new FsmStateRt(this, s));
    go.fsms.push(this);
  }

  get active() {
    return this.enabled && this.go.activeInHierarchy;
  }

  get isSwitchingState() {
    return this.switchToState !== null;
  }

  get stateName() {
    return this.activeState?.name ?? "";
  }

  // ---- variables

  variable(name: string): FsmVar {
    const v = this.vars.get(name);
    if (v) return v;
    return this.globals.get(name);
  }

  read(p: FsmParam | undefined, fallback?: unknown): unknown {
    if (!p || typeof p !== "object") return p ?? fallback;
    if (p.useVariable && p.name) return this.variable(p.name).value;
    if (p.isNone) return fallback;
    return "value" in p ? p.value : fallback;
  }

  write(p: FsmParam | undefined, value: unknown) {
    if (!p || !p.useVariable || !p.name) return;
    this.variable(p.name).value = value;
  }

  // ---- GameObject resolution

  resolveGO(v: unknown): GO | null {
    if (!v) return null;
    if (typeof v === "object" && "id" in (v as object) && "fsms" in (v as object)) return v as GO;
    const ref = v as ObjRef;
    if (ref.path) return this.graph.findByPath(ref.path);
    if (ref.name) return this.graph.findByName(ref.name);
    return null;
  }

  ownerDefault(od: OwnerDefault | undefined): GO | null {
    if (!od || od.ownerOption === "UseOwner") return this.go;
    return this.resolveGO(this.read(od.gameObject, null));
  }

  // ---- lifecycle

  start() {
    this.started = true;
    execStack.push(this);
    if (!this.activeState) {
      this.activeState = this.states.get(this.data.startState) ?? null;
      this.activeStateEntered = false;
    }
    this.switchToState = this.activeState;
    this.updateStateChanges();
    execStack.pop();
  }

  /** PlayMakerFSM.Start, for one that hasn't run yet. */
  startNew() {
    if (this.active && !this.started) this.start();
  }

  update() {
    if (!this.active || !this.started) return;
    execStack.push(this);
    this.updateDelayedEvents();
    if (this.activeState && this.activeStateEntered) {
      this.activeState.onUpdate();
      this.updateStateChanges();
    }
    execStack.pop();
  }

  fixedUpdate() {
    if (!this.active || !this.started || !this.handleFixedUpdate) return;
    execStack.push(this);
    if (this.activeState && this.activeStateEntered) {
      this.activeState.onFixedUpdate();
      this.updateStateChanges();
    }
    execStack.pop();
  }

  lateUpdate() {
    if (!this.active || !this.started) return;
    execStack.push(this);
    if (this.activeState && this.activeStateEntered) {
      this.activeState.onLateUpdate();
      this.updateStateChanges();
    }
    execStack.pop();
  }

  private updateDelayedEvents() {
    for (const d of [...this.delayed]) {
      d.timer -= Time.deltaTime;
      if (d.timer <= 0 && !d.sent) {
        d.sent = true;
        this.eventTo(d.target, d.event);
        this.updateStateChanges();
      }
    }
    this.delayed = this.delayed.filter((d) => !d.sent);
  }

  delayedEvent(target: EventTargetParam | null, event: string, delay: number) {
    const d: DelayedEvent = { target, event, timer: delay, sent: false, handle: {} };
    this.delayed.push(d);
    return d;
  }

  // ---- events

  /** Fsm.Event(fsmEvent) — target Self. */
  event(name: string) {
    this.eventTo(null, name);
  }

  /** Fsm.Event(eventTarget, fsmEvent) */
  eventTo(target: EventTargetParam | null, name: string) {
    if (!name) return;
    const prevSent = sentByFsm;
    sentByFsm = this;
    const t = target?.target ?? "Self";
    switch (t) {
      case "Self":
        this.processEvent(name);
        break;
      case "GameObject": {
        const go = this.ownerDefault(target!.gameObject);
        if (go) this.broadcastToGameObject(go, name, !!this.read(target!.sendToChildren, false), !!this.read(target!.excludeSelf, false));
        break;
      }
      case "GameObjectFSM": {
        const go = this.ownerDefault(target!.gameObject);
        if (go) {
          const fsmName = this.read(target!.fsmName, "") as string;
          for (const h of go.nativeEvents) h(name);
          for (const f of [...go.fsms]) {
            if (!fsmName || f.name === fsmName) {
              f.processEvent(name);
              if (fsmName) break;
            }
          }
        }
        break;
      }
      case "BroadcastAll": {
        const excl = !!this.read(target!.excludeSelf, false);
        for (const go of [...this.graph.objects]) for (const h of go.nativeEvents) h(name);
        for (const f of this.graph.allFsms()) if (!excl || f !== this) f.processEvent(name);
        break;
      }
      default:
        this.processEvent(name);
    }
    sentByFsm = prevSent;
    if (executingFsm() !== this) {
      execStack.push(this);
      this.updateStateChanges();
      execStack.pop();
    }
  }

  private broadcastToGameObject(go: GO, name: string, children: boolean, excludeSelf: boolean) {
    for (const h of go.nativeEvents) h(name);
    for (const f of [...go.fsms]) if (!excludeSelf || f !== this) f.processEvent(name);
    if (children) for (const c of [...go.children]) this.broadcastToGameObject(c, name, true, excludeSelf);
  }

  /** Event delivered from outside any FSM (C# components, collisions…). */
  processEventFrom(name: string, sender: Fsm | null) {
    const prev = sentByFsm;
    sentByFsm = sender;
    this.processEvent(name);
    sentByFsm = prev;
  }

  processEvent(name: string) {
    if (!this.active || !name) return;
    if (!this.started) this.start();
    if (!this.active || !this.activeState) return;
    eventDataSentBy = sentByFsm;
    execStack.push(this);
    try {
      if (this.activeState.onEvent(name)) return;
      for (const t of this.data.globalTransitions) {
        if (t.event === name && this.doTransition(t.toState)) return;
      }
      for (const t of this.activeState.data.transitions) {
        if (t.event === name && this.doTransition(t.toState)) return;
      }
    } finally {
      execStack.pop();
    }
  }

  private doTransition(toState: string) {
    const s = this.states.get(toState);
    if (!s) return false;
    this.switchToState = s;
    if (sentByFsm !== this) this.updateStateChanges();
    return true;
  }

  updateStateChanges() {
    let guard = 0;
    while (this.switchToState && guard++ < 1000) this.switchState(this.switchToState);
    for (const s of this.states.values()) s.loopCount = 0;
  }

  /** Fsm.SetState */
  setState(name: string) {
    const s = this.states.get(name);
    if (s) this.switchState(s);
  }

  /** Fsm.GotoPreviousState */
  gotoPreviousState() {
    if (this.previousState) this.switchState(this.previousState);
  }

  /** Fsm.Stop: with RestartOnEnable the state is left; it runs nothing until it is enabled again. */
  stop() {
    if (this.data.restartOnEnable === false) return;
    execStack.push(this);
    if (this.activeState && this.activeStateEntered) this.exitState(this.activeState);
    this.activeState = null;
    this.activeStateEntered = false;
    execStack.pop();
  }

  /** PlayMakerFSM.enabled */
  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    if (!on) this.onDisable();
    this.enabled = on;
    if (on && this.go.activeInHierarchy) this.onEnable();
  }

  private switchState(to: FsmStateRt) {
    if (this.activeState && this.activeStateEntered) this.exitState(this.activeState);
    this.activeState = to;
    this.enterState(to);
  }

  private enterState(s: FsmStateRt) {
    this.activeStateEntered = true;
    this.switchToState = null;
    if (s.loopCount >= 1000) {
      console.error(`[fsm] loop count exceeded in ${this.go.name}/${this.name}/${s.name}`);
      this.enabled = false;
      return;
    }
    s.onEnter();
  }

  private exitState(s: FsmStateRt) {
    this.previousState = s;
    s.onExit();
    this.delayed = [];
  }

  /** PlayMakerFSM.OnDisable: DISABLE, then (RestartOnEnable) the state is left and forgotten. */
  onDisable() {
    if (!this.enabled || !this.started) return;
    this.processEventFrom("DISABLE", executingFsm());
    if (this.data.restartOnEnable === false) return;
    execStack.push(this);
    if (this.activeState && this.activeStateEntered) this.exitState(this.activeState);
    this.activeState = null;
    this.activeStateEntered = false;
    execStack.pop();
  }

  /** PlayMakerFSM.OnEnable: an FSM that has run before starts over at once; a new one starts with its first update. */
  onEnable() {
    if (this.enabled && this.started && !this.activeState) this.start();
  }
}

function cloneVal(v: unknown): unknown {
  if (v && typeof v === "object") {
    if ("pathID" in (v as object) || "path" in (v as object) || "fsms" in (v as object)) return v; // object reference
    return Array.isArray(v) ? [...v] : { ...(v as object) };
  }
  return v;
}
