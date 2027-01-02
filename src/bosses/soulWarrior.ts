import type { FsmWorld } from "../fsm/fsmWorld";

/** His teleport to the Knight's side, as in "Tele L" and "Tele R". */
const SIDE = 11;
/** Cancels in a row before the guard steps in: the coin tosses in "Side Tele Aim" alone hardly ever get there. */
const TRIES = 10;

/**
 * Not in the game's files. The ranges that tell him which side of the Knight is blocked are his children, so while he
 * faces right they are mirrored and answer for each other. With the Knight in the right-hand corner he then picks the
 * right for ever: that is past "Tele X Max", the stomp is blocked as well, and "Cancel Frame" starts over every frame
 * until the Knight leaves. After TRIES of those he takes the side that is inside his limits.
 */
export function freeSoulWarrior(w: FsmWorld) {
  let tries = 0;
  w.graph.create("Soul Warrior Guard").onUpdate = () => {
    const fsm = w.graph.objects.find((o) => o.name === "Mage Knight" && o.activeInHierarchy)?.fsm("Mage Knight");
    tries = fsm?.stateName === "Cancel Frame" ? tries + 1 : 0;
    if (!fsm || tries < TRIES) return;
    const num = (n: string) => Number(fsm.vars.get(n)!.value);
    const x = [w.heroGO.x - SIDE, w.heroGO.x + SIDE].find((v) => v >= num("Tele X Min") && v <= num("Tele X Max"));
    if (x === undefined) return;
    tries = 0;
    fsm.vars.get("Target X")!.value = x;
    fsm.setState("Side Tele");
  };
}
