// Shapes of the FSM JSON written by tools/dump_fsm.py (see reference/fsm/README.md).

export interface ObjRef { file?: string; pathID?: number; type?: string; name?: string; path?: string; script?: string }

/** FsmFloat / FsmInt / FsmBool / FsmString / FsmGameObject … */
export interface FsmParam<T = unknown> {
  value?: T;
  useVariable?: boolean;
  name?: string;
  isNone?: boolean;
  enum?: string;
  label?: string;
}

export interface OwnerDefault { ownerOption: "UseOwner" | "SpecifyGameObject"; gameObject?: FsmParam<ObjRef | null> }

export interface EventTargetParam {
  target: "Self" | "GameObject" | "GameObjectFSM" | "FSMComponent" | "BroadcastAll" | "HostFSM" | "SubFSMs";
  excludeSelf?: FsmParam<boolean>;
  gameObject?: OwnerDefault;
  fsmName?: FsmParam<string>;
  sendToChildren?: FsmParam<boolean>;
}

export interface ActionData { type: string; enabled?: boolean; customName?: string; params: Record<string, unknown> }
export interface TransitionData { event: string; toState: string }
export interface StateData { name: string; transitions: TransitionData[]; actions: ActionData[] }

export interface FsmData {
  gameObject: string;
  name: string;
  startState: string;
  /** Only when false: disabling and enabling the object leaves the FSM where it was. */
  restartOnEnable?: boolean;
  events: { name: string; isGlobal?: boolean; isSystemEvent?: boolean }[];
  globalTransitions: TransitionData[];
  variables: Record<string, Record<string, unknown>>;
  states: StateData[];
}
