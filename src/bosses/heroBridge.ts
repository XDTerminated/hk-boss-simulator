// What boss FSMs do to the Knight: HeroController calls (CallMethodProper / SendMessage), his animator and his own
// "Roar Lock" FSM (reference/fsm/knight/Knight__Roar Lock.json).
import { heroSoundSource } from "../engine/audioSources";
import type { SpriteAnimator } from "../engine/tk2d";
import type { GO } from "../fsm/gameObject";
import type { FsmWorld } from "../fsm/fsmWorld";
import type { Fight } from "../game/fight";

/** Push Strength Air: a Knight caught in the air drifts away from the roar. (On the ground x is held at 0.) */
const PUSH_AIR = 5;

export function bridgeHero(fight: Fight, w: FsmWorld) {
  const go = w.heroGO, h = fight.hero, ac = h.animCtrl;
  const calls: Record<string, (arg?: unknown) => unknown> = {
    RecoilRight: () => h.recoilRight(),
    RecoilLeft: () => h.recoilLeft(),
    RecoilDown: () => h.recoilDown(),
    Bounce: () => h.bounce(),
    NailParry: () => h.NailParry(),
    NailParryRecover: () => h.NailParryRecover(),
    RelinquishControl: () => h.RelinquishControl(),
    RegainControl: () => h.RegainControl(),
    StopAnimationControl: () => void (ac.override ??= ac.animator.currentClip?.name ?? "Idle"),
    StartAnimationControl: () => ac.releaseOverride(),
    FaceLeft: () => h.FaceLeft(),
    FaceRight: () => h.FaceRight(),
    FlipSprite: () => h.FlipSprite(),
    CanInput: () => h.acceptingInput && !h.cState.dead,
    GetState: (name) => !!(h.cState as unknown as Record<string, boolean>)[String(name)],
  };
  go.audioSpec = heroSoundSource("hero_wings").spec; // the AudioSource on the Knight himself
  for (const [n, f] of Object.entries(calls)) go.messages.set(n, f);

  // Tk2dPlayAnimation & co. on the Knight drive his real animator, with his own animation control off
  let done: SpriteAnimator["onComplete"] = null;
  const own = ac.animator.onComplete;
  ac.animator.onComplete = (clip) => {
    own?.(clip);
    const f = done;
    done = null;
    f?.(clip);
  };
  go.anim = {
    play: (name: string) => ac.playOverride(name),
    playFromFrame: (name: string) => ac.playOverride(name),
    update() {},
    get playing() { return ac.animator.playing; },
    get currentClip() { return ac.animator.currentClip; },
    get spriteFrame() { return ac.animator.spriteFrame; },
    get onComplete() { return done; },
    set onComplete(f) { done = f; },
  } as unknown as SpriteAnimator;

  roarLock(fight, go);
}

function roarLock(fight: Fight, go: GO) {
  const h = fight.hero;
  let source: GO | null = null, state: "Detect" | "Lock Grounded" | "Lock Air" = "Detect", push = 0;
  const lock = () => {
    const grounded = h.cState.onGround, next = grounded ? "Lock Grounded" : "Lock Air";
    if (next !== state) h.animCtrl.playOverride(grounded ? "Roar Lock" : "Fall");
    state = next;
    h.body.vx = grounded ? 0 : push;
  };
  go.nativeVarSetters.push((fsm, v, val) => {
    if (fsm === "Roar Lock" && v === "Roar Object") source = val as GO | null;
  });
  go.nativeEvents.push((ev) => {
    if (ev === "ROAR ENTER" && state === "Detect" && !h.cState.dead) {
      // FSM CANCEL: whatever he was casting or charging stops
      h.spells?.onHeroDamaged();
      h.nailArts.cancelAll();
      h.superDash?.cancel();
      h.dreamNail?.cancel();
      h.RelinquishControl();
      h.AffectedByGravityPublic(true);
      if (source && !source.destroyed && source.x < go.x === h.cState.facingRight) h.FlipSprite(); // he faces the roar
      push = h.cState.facingRight ? -PUSH_AIR : PUSH_AIR;
      h.body.vy = 0;
      lock();
    } else if (ev === "ROAR EXIT" && state !== "Detect") {
      state = "Detect";
      h.RegainControl();
      h.animCtrl.releaseOverride();
    }
  });
  const prev = go.onUpdate;
  go.onUpdate = (dt) => {
    prev?.(dt);
    if (state === "Detect") return;
    if (!h.controlReqlinquished || h.cState.dead) state = "Detect"; // HERO DAMAGED gave control back
    else lock();
  };
}
