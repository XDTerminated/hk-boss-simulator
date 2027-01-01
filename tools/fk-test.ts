// Headless False Knight fight driven by the game's FSMs. Needs `npm run dev` (assets over HTTP).
// usage: npx tsx tools/fk-test.ts            (npm run test:fk)
// Walks into the arena, lets FK drop in and attack, breaks the armour three times (head phases, rages with
// barrels, floor crack/break), kills him in the lower room and checks Battle Control reaches "End" (victory).
(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost:5173";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";
import { SpriteLibrary } from "../src/engine/tk2d";
import { falseKnightEntry } from "../src/bosses/falseKnight";
import { Fight } from "../src/game/fight";
import { defaultLoadout } from "../src/game/loadout";
import type { FsmWorld } from "../src/fsm/fsmWorld";
import type { GO } from "../src/fsm/gameObject";
import { AttackTypes } from "../src/enemy/healthManager";

class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  moveX = 0; moveY = 0; enabled = true; held = new Set<ActionName>();
  bindings = {} as never;
  constructor() { for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(a.name === "up" || a.name === "down" ? 0.5 : 0.3); }
  update() {
    for (const a of ACTIONS) this.actions[a.name].commit(this.held.has(a.name) ? 1 : 0);
    this.moveX = (this.held.has("right") ? 1 : 0) - (this.held.has("left") ? 1 : 0);
    this.moveY = (this.held.has("up") ? 1 : 0) - (this.held.has("down") ? 1 : 0);
  }
}

let t = 0;
const warnings: string[] = [];
const origWarn = console.warn;
console.warn = (...a: unknown[]) => { warnings.push(a.join(" ")); origWarn(...a); };

/** Records what the fight asks of the AudioSystem (music cues, one-shots). */
const audioLog: string[] = [];
const sfx = new Map<string, number>();
const fakeAudio = {
  loadBank: () => Promise.resolve(null),
  play: (clip: string) => { sfx.set(clip, (sfx.get(clip) ?? 0) + 1); if (clip === "Boss Defeat") audioLog.push(`${t.toFixed(2)} sting ${clip}`); return { stop() {} }; },
  applyMusicCue: (cue: string) => audioLog.push(`${t.toFixed(2)} cue ${cue}`),
  musicSnapshot: (name: string, time: number) => audioLog.push(`${t.toFixed(2)} ${name} (${time}s)`),
  applyAtmosCue: () => {},
  heroDamaged: () => {},
  heroDied: () => {},
  setListener: () => {},
};
const knight = await SpriteLibrary.load("/extracted/knight");
const arena = await falseKnightEntry.build({ audio: fakeAudio as never, knight });
const input = new FakeInput();
const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;
const fight = new Fight(ctx, arena, input as never, knight, fakeAudio as never, defaultLoadout());
let outcome = "";
let outcomeT = -1;
fight.onEnd = (o) => { outcome = o.result; outcomeT = t; };
const fw = fight.enemies[0] as FsmWorld;
const g = fw.graph;
const find = (n: string) => g.findByName(n);
const st = (go: string, fsm: string) => find(go)?.fsm(fsm)?.stateName ?? "-";
const fk = find("False Knight New")!;
const head = find("Head")!;
const hero = fight.hero;

const log: string[] = [];
const watch = new Map<string, string>();
const WATCH: [string, string][] = [
  ["False Knight New", "FalseyControl"], ["False Knight New", "Check Health"], ["Head", "Health Check"],
  ["Battle Scene", "Battle Control"], ["Battle Gate", "BG Control"], ["Battle Gate 2", "BG Control"],
  ["FK Floor", "Floor Control"], ["FK Barrel Summon", "summon"], ["FK Saver", "Control"],
];
const counters = { barrels: 0, waves: 0, spurts: 0, maxSpurts: 0, barrelBreaks: 0, heroHits: 0 };
const seen = new Set<GO>();
let keepAlive = true;
/** The Staff from [Blow] on: start rotation, peak spin, lowest point (tunnelling check). */
const staffTrack = { rot0: NaN, maxSpin: 0, minY: Infinity };
const step = (frames: number, held: ActionName[] = []) => {
  input.held = new Set(held);
  for (let i = 0; i < frames; i++) {
    fight.advance(1);
    t += 1 / 60;
    const sg = g.findByName("Staff");
    if (sg?.activeInHierarchy && sg.body) {
      if (Number.isNaN(staffTrack.rot0)) staffTrack.rot0 = sg.rot;
      staffTrack.maxSpin = Math.max(staffTrack.maxSpin, Math.abs(sg.angularVelocity));
      staffTrack.minY = Math.min(staffTrack.minY, sg.body.bounds.y0);
    }
    if (keepAlive && hero.playerData.health < 3) {
      counters.heroHits++;
      hero.playerData.health = 5;
    }
    for (const [go, fsm] of WATCH) {
      const s = st(go, fsm);
      const k = `${go}/${fsm}`;
      if (watch.get(k) !== s) {
        watch.set(k, s);
        log.push(`${t.toFixed(2).padStart(7)}s  ${k.padEnd(34)} -> ${s}`);
      }
    }
    let spurts = 0;
    for (const o of g.objects) {
      if (o.name.startsWith("Shockwave Spurt")) spurts++;
      if (seen.has(o)) continue;
      seen.add(o);
      if (o.name === "Falling Barrel") counters.barrels++;
      if (o.name === "Shockwave Wave") counters.waves++;
      if (o.name.startsWith("Shockwave Spurt")) counters.spurts++;
    }
    counters.maxSpurts = Math.max(counters.maxSpurts, spurts);
  }
};
const fkState = () => st("False Knight New", "FalseyControl");
const waitFor = (pred: () => boolean, maxSec: number, held: ActionName[] = []) => {
  for (let i = 0; i < maxSec * 60 && !pred(); i++) step(1, held);
  return pred();
};
const nail = (target: GO, dmg = 13) => target.health!.Hit({
  source: { x: target.x - 2, y: target.y }, attackType: AttackTypes.Nail, circleDirection: false, damageDealt: dmg,
  direction: 0, ignoreInvulnerable: false, magnitudeMultiplier: 1, multiplier: 1,
});
const results: [string, boolean, string][] = [];
const canAttack = () => (hero as unknown as { CanAttack(): boolean }).CanAttack() && !hero.cState.recoiling;
/** Wait until the Knight can swing (cooldown, recoil, hurt), holding `hold` in place meanwhile. */
const readyToSwing = (hold: () => void) => {
  for (let i = 0; i < 120 && !canAttack(); i++) { hold(); step(1); }
  hold();
};
const check = (name: string, ok: boolean, info = "") => results.push([name, ok, info]);

// ---- 1. enter: walk west from the corridor to the Battle Scene trigger
step(30);
check("spawn in the east corridor", Math.abs(hero.body.x - 62) < 0.5 && hero.cState.onGround, `hero (${hero.body.x.toFixed(2)}, ${hero.body.y.toFixed(2)})`);
check("camera: B2 lock (y 31.37)", Math.abs(fight.camera.y - 31.37) < 0.01, `cam (${fight.camera.x.toFixed(2)}, ${fight.camera.y.toFixed(2)})`);
const husks = ["Zombie Barger", "Zombie Hornhead", "Zombie Runner"];
const huskX0 = husks.map((n) => find(n)!.x);
step(90);
const walked = husks.filter((n, i) => Math.abs(find(n)!.x - huskX0[i]) > 0.5).length;
check("pre-battle husks patrol (Walker + Zombie Swipe)", walked >= 2, husks.map((n) => `${n.split(" ")[1]} ${st(n, "Zombie Swipe")} ${find(n)!.anim?.currentClip?.name}`).join(", "));
hero.cState.invulnerable = true; // the husks lunge at the Knight on his way in
const started = waitFor(() => st("Battle Scene", "Battle Control") === "Start", 12, ["left"]);
hero.cState.invulnerable = false;
check("Battle Scene trigger → Start", started, `hero x ${hero.body.x.toFixed(2)} at ${t.toFixed(2)}s`);
const landed = waitFor(() => fkState() === "First Idle", 5);
check("FK drops in and lands", landed && Math.abs(fk.y - 31.64) < 0.05, `fk (${fk.x.toFixed(2)}, ${fk.y.toFixed(3)})`);
check("husks killed when FK lands (KILL ALL ENEMIES → corpses)", husks.every((n) => !find(n)) && g.objects.filter((o) => o.name.startsWith("Corpse Zombie")).length === 3);
check("gates closed", ["Battle Gate", "Battle Gate 1", "Battle Gate 2", "Battle Gate 2 (1)", "Battle Gate 3"].every((n) => find(n)!.terrainCollider?.enabled === true));
step(30);
check("camera: lock B (x 21.6–33.83, y 31.37)", fight.camera.y > 31.3 && fight.camera.y < 31.45 && fight.camera.x >= 21.59 && fight.camera.x <= 33.84, `cam (${fight.camera.x.toFixed(2)}, ${fight.camera.y.toFixed(2)})`);

// ---- 2. a few attack cycles (hero stands near the west wall)
hero.body.x = hero.body.prevX = 20;
const attacks = new Set<string>();
const t0 = t;
// (his moves are random: go on past 25 s until a smash has sent out its wave and the wave its spurts)
while (t - t0 < 25 || (t - t0 < 120 && counters.spurts <= 10)) {
  step(1);
  const s = fkState();
  if (["JA Rise", "S Attack Antic", "Rise", "Run"].includes(s)) attacks.add(s);
}
check("attack cycles (jump / jump attack / smash)", attacks.size >= 2, [...attacks].join(", "));
check("shockwave + spurts", counters.waves >= 1 && counters.spurts > 10, `waves ${counters.waves}, spurts ${counters.spurts}, max alive ${counters.maxSpurts}`);

// ---- 2b. the real nail: slash the armour (flash, armour sound, no soul), pogo off it
waitFor(() => fkState() === "Idle" && Math.abs(fk.body!.vx) < 0.01, 15);
const hp0 = fk.health!.hp, mp0 = hero.playerData.MPCharge;
const fb = fk.worldBox()!;
readyToSwing(() => {
  hero.body.x = hero.body.prevX = fb.x0 - 1.0;
  hero.body.y = hero.body.prevY = 27.45;
  hero.body.vx = hero.body.vy = 0;
  if (!hero.cState.facingRight) hero.FaceRight();
});
step(3, ["attack"]);
step(10);
check("nail slash damages the armour", fk.health!.hp === hp0 - hero.playerData.nailDamage, `hp ${hp0} → ${fk.health!.hp}, flash ${fk.flash.current.toFixed(2)}, soul ${mp0} → ${hero.playerData.MPCharge}`);
check("armour hit gives no soul (enemyType 6)", hero.playerData.MPCharge === mp0);
// pogo: from above, down-slash onto the armour (up to three tries: he may jump away from under the swing)
let bounced = false;
for (let n = 0; n < 3 && !bounced; n++) {
  waitFor(() => fkState() === "Idle" && Math.abs(fk.body!.vx) < 0.01, 15);
  readyToSwing(() => {
    const fb2 = fk.worldBox()!;
    hero.body.x = hero.body.prevX = (fb2.x0 + fb2.x1) / 2;
    hero.body.y = hero.body.prevY = fb2.y1 + 1.6;
    hero.body.vy = 0;
  });
  input.held = new Set(["attack", "down"] as ActionName[]);
  for (let i = 0; i < 20 && !bounced; i++) { step(1, ["attack", "down"]); if (hero.body.vy > 5) bounced = true; }
  step(2);
}
check("down-slash pogo off the armour", bounced, `vy ${hero.body.vy.toFixed(2)}`);
hero.body.x = hero.body.prevX = 20;
step(30);

// ---- 3. stuns and head phases
const breakArmour = () => {
  for (let i = 0; i < 30 && !["Check Direction", "Stun Start", "Stun In Air", "Stun Land", "Roll End"].includes(fkState()); i++) {
    nail(fk);
    step(14);
  }
};
const killHead = (phase: string) => {
  const opened = waitFor(() => fkState() === phase, 6);
  let hits = 0;
  while (opened && st("Head", "Health Check") === "Check 1" && hits < 10 && [phase, "Hit", "Hit 2"].includes(fkState())) {
    nail(head);
    hits++;
    step(14);
  }
  return { opened, hits };
};

for (let n = 1; n <= 3; n++) {
  waitFor(() => fkState() === "Idle", 15);
  const tStun = t;
  breakArmour();
  const stunned = waitFor(() => fkState() === "Roll End" || fkState() === "Pause Long" || fkState() === "Pause Short", 4);
  check(`stun ${n}: armour broken`, stunned, `t ${tStun.toFixed(2)} → ${fkState()} hp ${fk.health!.hp} invincible ${fk.health!.invincible}`);
  const pause = fkState();
  const { opened, hits } = killHead("Opened");
  check(`stun ${n}: head opened (${pause}) and killed`, opened && hits === 4, `${hits} hits`);
  const raged = waitFor(() => fkState() === "Rage", 6);
  check(`rage ${n}`, raged);
  const b0 = counters.barrels;
  if (n === 1) {
    // nail a falling barrel back: Fall Barrel Control NAIL HIT → speed 45 along the slash, damages_enemy 10
    // a barrel well clear of FK and the gates; the Knight is made invulnerable meanwhile (stray barrels, the mace)
    const fkb = fk.worldBox()!;
    const clear = (o: GO) => (o.x > fkb.x1 + 4 || o.x < fkb.x0 - 4) && o.x > 14 && o.x < 43;
    const barrel = (() => { let b: GO | undefined; waitFor(() => !!(b = g.objects.find((o) => o.name === "Falling Barrel" && !o.destroyed && o.y < 33 && clear(o) && o.fsm("Fall Barrel Control")?.stateName === "Idle")), 6); return b; })();
    hero.cState.invulnerable = true;
    if (barrel) {
      barrel.body!.gravityScale = 0;
      const bx = barrel.x;
      readyToSwing(() => {
        barrel.setVelocity(0, 0);
        barrel.setPosition(bx, 28.2);
        hero.body.x = hero.body.prevX = bx - 1.6;
        hero.body.y = hero.body.prevY = 27.45;
        hero.body.vx = hero.body.vy = 0;
        if (!hero.cState.facingRight) hero.FaceRight();
      });
      const ready = canAttack();
      let swung = "", v = { x: 0, y: 0 };
      // the slash's collider is enabled from its second physics step: watch a few frames for the redirect
      for (let i = 0; i < 12 && Math.hypot(v.x, v.y) < 1; i++) {
        step(1, i < 3 ? ["attack"] : []);
        for (const sl of Object.values(hero.slashes)) if (sl.polyEnabled) swung = sl.def.name;
        v = barrel.velocity;
      }
      check("barrel nailed back (speed 45, damage 10)", Math.abs(Math.hypot(v.x, v.y) - 45) < 1 && barrel.fsm("damages_enemy")?.vars.get("damageDealt")?.value === 10,
        `v (${v.x.toFixed(1)}, ${v.y.toFixed(1)}) state ${barrel.fsm("Fall Barrel Control")?.stateName} barrel (${barrel.x.toFixed(2)}, ${barrel.y.toFixed(2)}) hero (${hero.body.x.toFixed(2)}, ${hero.body.y.toFixed(2)}) ready ${ready} swung ${swung} box ${JSON.stringify(barrel.worldBox())}`);
    } else check("barrel nailed back (speed 45, damage 10)", false, "no barrel");
    hero.cState.invulnerable = false;
    hero.body.x = hero.body.prevX = 20;
  }
  const ended = waitFor(() => ["Rage End", "JA Antic 2"].includes(fkState()), 12);
  waitFor(() => counters.barrels - b0 >= 8 || fkState() === "Idle", 3);
  check(`rage ${n}: 8 slams, 8 barrels`, ended && counters.barrels - b0 === 8, `barrels ${counters.barrels - b0}, now ${fkState()}, floor ${st("FK Floor", "Floor Control")}`);
  if (n === 2) check("floor cracked after rage 2", st("FK Floor", "Floor Control") === "Crack");
}

// ---- 4. floor break, lower room, final head phase
const fell = waitFor(() => fkState() === "Death Land", 8);
check("floor breaks, FK falls to the lower room", fell && st("FK Floor", "Floor Control") === "Break", `fk y ${fk.y.toFixed(2)}`);
check("Break Floor colliders off", (find("Break Floor")!.worldColliders).every((c) => c.enabled === false));
hero.body.x = hero.body.prevX = 30;
hero.body.y = hero.body.prevY = 24;
step(60);
check("hero in the lower room, camera unlocked", hero.body.y < 10, `hero (${hero.body.x.toFixed(2)}, ${hero.body.y.toFixed(2)}) cam (${fight.camera.x.toFixed(2)}, ${fight.camera.y.toFixed(2)})`);
const final = killHead("Opened 2");
check("final phase: head opened and killed", final.opened && final.hits === 4, `${final.hits} hits`);
const dead = waitFor(() => fkState() === "Cough", 12);
check("death sequence (Death Anim Start → Steam → Blow → Cough)", dead);
const won = waitFor(() => outcome !== "", 6);
check("victory via Battle Control End", won && outcome === "victory" && st("Battle Scene", "Battle Control") === "End", `${outcome} at ${outcomeT.toFixed(2)}s`);
check("gates reopen", ["Battle Gate", "Battle Gate 2", "Battle Gate 3"].every((n) => st(n, "BG Control") === "Open"));

// ---- 4b. after the win the room keeps simulating (the results screen freezes the real app's fight; the headless
// fight runs on): the Staff and Death Head tumble and come to rest, and 20 s after [Blow] the Mace Head Bug emerges
{
  const blowLine = log.find((l) => l.includes("False Knight New/FalseyControl") && l.endsWith("-> Blow"));
  const tBlow = blowLine ? parseFloat(blowLine) : NaN;
  const staff = find("Staff")!, dh = find("Death Head")!, staffHead = find("Staff Head");
  const floorAt = (x: number, y: number) => fight.world.raycast({ x, y }, { x: 0, y: -1 }, 30, 1 << 8)?.point.y ?? NaN;
  // let everything settle (well before the bug appears)
  while (t < tBlow + 15) step(1);
  const { rot0, maxSpin, minY: staffMinY } = staffTrack;
  const sb = staff.body!, db = dh.body!;
  const sFloor = floorAt(sb.rigid!.worldCenter(sb).x, sb.bounds.y1 + 1), dFloor = floorAt(dh.x, db.bounds.y1 + 1);
  const tilt = ((((staff.rot % 180) + 180) % 180) - 90);
  check("staff tumbles (contact torque) and settles on the floor", !!sb.rigid && !sb.rigid.awake && Math.abs(staff.rot - rot0) > 30 && maxSpin > 30
    && Math.abs(sb.bounds.y0 - sFloor) < 0.03 && staffMinY > sFloor - 0.1 && Math.abs(tilt) > 2 && Math.abs(tilt) < 20,
    `rot ${rot0.toFixed(1)} → ${staff.rot.toFixed(1)} (tilt ${tilt.toFixed(1)}° from flat: resting on the mace), max spin ${maxSpin.toFixed(0)}°/s, bottom ${sb.bounds.y0.toFixed(3)} floor ${sFloor.toFixed(3)} min ${staffMinY.toFixed(3)}, asleep ${!sb.rigid?.awake}`);
  check("death head lands and rests flat", !!db.rigid && !db.rigid.awake && Math.abs(db.bounds.y0 - dFloor) < 0.03 && Math.abs(((dh.rot % 90) + 135) % 90 - 45) < 1,
    `head (${dh.x.toFixed(2)}, ${dh.y.toFixed(2)}) rot ${dh.rot.toFixed(2)} bottom ${db.bounds.y0.toFixed(3)} floor ${dFloor.toFixed(3)}`);
  const bits = ["Floor Bit 1", "Floor Bit 2", "Floor Bit 3"].map((n) => find(n)!);
  check("floor bits fell to the lower room and settled", bits.every((b) => b.body!.rigid && !b.body!.rigid.awake && b.y < 20 && b.y > 0),
    bits.map((b) => `(${b.x.toFixed(1)}, ${b.y.toFixed(1)}) ${b.rot.toFixed(0)}°`).join(" "));
  check("staff head waits on the staff (Mace Control: 20 s)", !!staffHead && st("Staff Head", "Mace Control") === "State 1" && !find("Mace Head Bug"));
  const head0 = staffHead ? { x: staffHead.x, y: staffHead.y } : { x: 0, y: 0 };
  const bugOut = waitFor(() => !!find("Mace Head Bug"), 7);
  const bug = find("Mace Head Bug");
  const tBug = t;
  step(2); // the staff rebuilds its shapes (and mass) on its next physics step (not every 60 Hz frame has one)
  check("Mace Head Bug crawls out ~20.5 s after [Blow] (Shake 0.5 s)", bugOut && !!bug && Math.abs(tBug - tBlow - 20.5) < 0.2 && !find("Staff Head")
    && Math.abs(bug.x - head0.x) < 0.2 && Math.abs(bug.y - head0.y - 0.33) < 0.2 && staff.body!.rigid!.shapes.length === 1,
    `at +${(tBug - tBlow).toFixed(2)}s, bug (${bug?.x.toFixed(2)}, ${bug?.y.toFixed(2)}) head was (${head0.x.toFixed(2)}, ${head0.y.toFixed(2)}), staff shapes ${staff.body!.rigid!.shapes.length}`);
  const left = waitFor(() => st("Mace Head Bug", "Mace Control") === "Leave R", 3);
  const bx0 = bug!.x;
  step(30);
  check("bug: Emerge → Leave R, crawling right at 5 u/s (Mace Leave)", left && Math.abs((bug!.x - bx0) / 0.5 - 5) < 0.2 && bug!.anim?.currentClip?.name === "Mace Leave",
    `${st("Mace Head Bug", "Mace Control")} vx ${bug!.velocity.x.toFixed(2)} clip ${bug!.anim?.currentClip?.name}`);
  // the nail: the slash's damages_enemy (damageDealt > 0) triggers ReceivedDamage → Check Direction → Hit R (40)
  readyToSwing(() => {
    hero.body.x = hero.body.prevX = bug!.x - 1.7;
    hero.body.vx = hero.body.vy = 0;
    if (!hero.cState.facingRight) hero.FaceRight();
  });
  let seenHit = "";
  for (let i = 0; i < 15 && !seenHit; i++) {
    step(1, i < 3 ? ["attack"] : []);
    const s = st("Mace Head Bug", "Mace Control");
    if (s === "Rolling" || s === "Hit R" || s === "Hit L") seenHit = s;
  }
  const vRoll = bug!.velocity.x;
  check("bug: nailed from the left → knocked right at 40, rolls (Mace Roll)", seenHit !== "" && vRoll > 30 && bug!.sx === -1,
    `state ${seenHit || st("Mace Head Bug", "Mace Control")} vx ${vRoll.toFixed(1)} sx ${bug!.sx} clip ${bug!.anim?.currentClip?.name}`);
  const stopped = waitFor(() => st("Mace Head Bug", "Mace Control") === "Stop", 2);
  const backOut = waitFor(() => st("Mace Head Bug", "Mace Control") === "Leave L" || st("Mace Head Bug", "Mace Control") === "Leave R", 3);
  check("bug: decelerates (DecelerateV2 0.885), stops, flips and emerges again", stopped && backOut, `${st("Mace Head Bug", "Mace Control")} sx ${bug!.sx} vx ${bug!.velocity.x.toFixed(2)}`);
  check("victory outcome unchanged by the bug", outcome === "victory" && outcomeT < tBlow + 20);

  // a spinning Falling Barrel's trigger is its rotated box: at 45° its corner reaches the floor its upright box
  // clears (Trigger2dEventLayer collideLayer 8 → BREAK)
  const host = fw.graph.host;
  const barrelAt = (rot: number) => {
    const fx0 = 18, fy = floorAt(fx0, 9);
    const b = host.spawn("Falling Barrel", { x: fx0, y: fy + 4 }, 0, 0)!;
    step(2);
    b.body!.gravityScale = 0;
    b.setVelocity(0, 0);
    const s = b.sx; // RandomScale 0.8–1
    b.fsm("Fall Barrel Control")!.vars.get("Spin Dir")!.value = 0; // hold the angle (a frame may have no physics step)
    b.setPosition(fx0, fy + 0.66 * s); // upright half height 0.555·s; at 45° the corner reaches 0.81·s
    b.rot = rot;
    step(2);
    const res = b.fsm("Fall Barrel Control")!.stateName;
    b.destroy();
    return res;
  };
  {
    const b = host.spawn("Falling Barrel", { x: 18, y: floorAt(18, 9) + 8 }, 0, 0)!;
    step(2);
    const before = b.fsm("Fall Barrel Control")!.stateName;
    b.sendEvent("ORBIT SHIELD");
    step(1);
    const after = b.fsm("Fall Barrel Control")!.stateName;
    check("the Dreamshield breaks a barrel", before === "Idle" && after !== "Idle", `${before} → ${after}`);
    b.destroy();
  }
  const upright = barrelAt(0), tilted = barrelAt(45);
  check("barrel trigger uses its rotated box (45° corner breaks on the floor, upright doesn't)", upright === "Idle" && (tilted === "Pause" || tilted === "Break"), `upright ${upright}, 45° ${tilted}`);
}
const music = audioLog.map((l) => l.replace(/^[\d.]+ /, ""));
check("music: tension drone → Boss Battle 1 → silent at the floor break → Boss Defeat sting",
  music.join(" | ") === "cue Crossroads | Silent (6s) | Tension Only (2s) | cue Boss1 | Normal (0s) | Silent (2s) | sting Boss Defeat", audioLog.join(" | "));
check("FK sounds (land, swing, armour, roll, death)", ["false_knight_land", "false_knight_swing", "false_knight_damage_armour", "false_knight_roll", "FKnight_death", "boss_final_hit"].every((c) => sfx.has(c)),
  ["false_knight_land", "false_knight_swing", "false_knight_damage_armour", "false_knight_roll", "FKnight_death", "boss_final_hit"].filter((c) => !sfx.has(c)).join(","));
check("no unimplemented actions in the fight", !warnings.some((w) => w.includes("not implemented")), warnings.filter((w) => w.includes("not implemented")).join(" | "));

check("west wall repaired (the Knight owns spells: hasSpell)", st("Fk Break Wall", "Control") === "Repaired" && find("Repaired")!.activeInHierarchy);

// ---- 5. the escape: no spells → the west wall breaks after the first rage; FK gives up once the Knight leaves
{
  const lo = defaultLoadout();
  lo.spells = { fireball: 0, quake: 0, scream: 0 };
  const f2 = new Fight(ctx, await falseKnightEntry.build({ audio: null, knight }), input as never, knight, null, lo);
  const g2 = (f2.enemies[0] as FsmWorld).graph;
  const h2 = f2.hero;
  const st2 = (go: string, fsm: string) => g2.findByName(go)?.fsm(fsm)?.stateName ?? "-";
  const fk2 = g2.findByName("False Knight New")!;
  const run = (n: number, held: ActionName[] = []) => {
    input.held = new Set(held);
    for (let i = 0; i < n; i++) {
      f2.advance(1);
      if (h2.playerData.health < 3) h2.playerData.health = 5;
    }
  };
  const until = (p: () => boolean, sec: number) => {
    for (let i = 0; i < sec * 60 && !p(); i++) run(1);
    return p();
  };
  h2.body.x = h2.body.prevX = 14;
  h2.body.y = h2.body.prevY = 27.45;
  until(() => st2("False Knight New", "FalseyControl") === "Idle", 12);
  for (let i = 0; i < 6 && st2("False Knight New", "FalseyControl") !== "Check Direction"; i++) {
    nail(fk2);
    run(14);
  }
  until(() => st2("False Knight New", "FalseyControl") === "Opened", 6);
  for (let i = 0; i < 4; i++) {
    nail(g2.findByName("Head")!);
    run(14);
  }
  until(() => st2("Fk Break Wall", "Control") === "Breakable", 15);
  const breakable = st2("Fk Break Wall", "Control") === "Breakable";
  let swings = 0;
  for (let i = 0; i < 12 && st2("Breakable", "Break") !== "Break"; i++) {
    for (let k = 0; k < 120 && !(h2 as unknown as { CanAttack(): boolean }).CanAttack(); k++) run(1);
    h2.body.x = h2.body.prevX = 12.2;
    h2.body.y = h2.body.prevY = 31.6;
    h2.body.vy = 0;
    if (h2.cState.facingRight) h2.FaceLeft();
    run(1, ["attack"]);
    run(2, ["attack"]);
    run(10);
    swings++;
  }
  const broke = st2("Breakable", "Break") === "Break";
  const gate1 = g2.findByName("Battle Gate 1")!;
  check("no spells: west wall breakable after rage 1, breaks in 4 nail hits", breakable && broke && swings === 4 && !gate1.activeInHierarchy,
    `breakable ${breakable}, swings ${swings}, gate 1 active ${gate1.activeInHierarchy}`);
  h2.body.x = h2.body.prevX = 5;
  h2.body.y = h2.body.prevY = 24.5;
  run(2);
  const escaped = fk2.fsm("FalseyControl")!.vars.get("Hero Escaped")!.value === true;
  until(() => st2("False Knight New", "FalseyControl") === "Escaped Idle", 20);
  check("escape: Hero Escaped → FK jumps to x 43.8 and idles", escaped && st2("False Knight New", "FalseyControl") === "Escaped Idle",
    `fk x ${fk2.x.toFixed(2)} ${st2("False Knight New", "FalseyControl")}`);
}

// ---- 6. nail arts are tagged "Nail Attack": they hit the west wall too
{
  const lo = defaultLoadout();
  lo.spells = { fireball: 0, quake: 0, scream: 0 };
  lo.nailArts = { cyclone: false, greatSlash: true, dashSlash: false };
  const f3 = new Fight(ctx, await falseKnightEntry.build({ audio: null, knight }), input as never, knight, null, lo, await SpriteLibrary.load("/extracted/spells"));
  const g3 = (f3.enemies[0] as FsmWorld).graph;
  const h3 = f3.hero;
  const control = g3.findByName("Fk Break Wall")!.fsm("Control")!;
  const hp = () => JSON.stringify([...g3.findByName("Breakable")!.fsm("Break")!.vars.entries()].filter(([k]) => /hit|hp|health/i.test(k)).map(([k, v]) => [k, v.value]));
  const state = () => g3.findByName("Breakable")?.fsm("Break")?.stateName ?? "-";
  const hold = () => { h3.body.x = h3.body.prevX = 12.6; h3.body.y = h3.body.prevY = 31.6; h3.body.vy = 0; h3.playerData.health = 5; };
  input.held = new Set();
  f3.advance(30);
  control.setState("Breakable");
  let arts = 0;
  const before = hp();
  for (let n = 0; n < 6 && state() !== "Break"; n++) {
    // charge out of reach of the wall, so that only the nail art lands on it
    input.held = new Set(["attack"]);
    for (let i = 0; i < 200 && !h3.nailArts.chargedEffect; i++) { h3.body.x = h3.body.prevX = 22; h3.body.y = h3.body.prevY = 31.6; h3.body.vy = 0; h3.playerData.health = 5; f3.advance(1); }
    hold();
    if (h3.cState.facingRight) h3.FaceLeft();
    input.held = new Set();
    for (let i = 0; i < 40; i++) { hold(); f3.advance(1); }
    arts++;
  }
  check("no spells: Great Slash breaks the west wall", state() === "Break", `${arts} nail arts, wall ${state()}, ${before} → ${hp()}`);
}

// ---- 7. the broken wall's roof cancels a jump; geo is picked up, and carried to the Knight by Gathering Swarm
{
  const lo = defaultLoadout();
  lo.spells = { fireball: 0, quake: 0, scream: 0 };
  const scene = async (charms: number[]) => {
    lo.charms = charms;
    const world = await falseKnightEntry.build({ audio: null, knight });
    const f = new Fight(ctx, world, input as never, knight, null, lo);
    input.held = new Set();
    f.advance(30);
    return f;
  };
  const f4 = await scene([]);
  const h4 = f4.hero;
  const g4 = (f4.enemies[0] as FsmWorld).graph;
  g4.findByName("Fk Break Wall")!.fsm("Control")!.setState("Breakable");
  f4.advance(2);
  g4.findByName("Breakable")!.fsm("Break")!.setState("Break");
  f4.advance(10);
  const roof = g4.findByName("Roof Collider")!;
  // jump up under the roof box (x 8.97–10.99, bottom y 33.62)
  h4.body.x = h4.body.prevX = 9.9;
  h4.body.y = h4.body.prevY = 31.6;
  h4.body.vy = 0;
  let cancelled = false, jumped = false, top = 0;
  input.held = new Set(["jump"]);
  for (let i = 0; i < 90 && !cancelled; i++) {
    f4.advance(1);
    if (h4.cState.jumping) { jumped = true; top = h4.body.bounds.y1; }
    else if (jumped) cancelled = h4.body.vy <= 0;
  }
  input.held = new Set();
  check("broken wall: the roof cancels a jump", roof.activeInHierarchy && jumped && cancelled && top > 33.3 && top < 33.75, `active ${roof.activeInHierarchy}, jumped ${jumped}, head at ${top.toFixed(2)}`);

  for (const charms of [[], [1]]) {
    const f = await scene(charms);
    const h = f.hero, y = h.body.y;
    const w = f.enemies[0] as FsmWorld;
    const names = ["Geo Small", "Geo Med", "Geo Large"];
    for (const n of names) w.graph.host.spawnParticles(n, { x: h.body.x - 7, y: y + 2 }, 1, 0, 0, 0, 0);
    const coins = names.map((n) => w.graph.findByName(n));
    f.advance(60 * 5);
    const far = h.playerData.geo;
    if (charms.length) check("Gathering Swarm carries geo to the Knight", coins.every(Boolean) && far === 31, `${far} geo`);
    else {
      h.body.x = h.body.prevX = coins[0]!.x;
      f.advance(5);
      for (const c of coins) if (!c!.destroyed) { h.body.x = h.body.prevX = c!.x; f.advance(5); }
      check("geo: 1 + 5 + 25, only when touched", far === 0 && h.playerData.geo === 31, `${far} geo from afar, ${h.playerData.geo} after walking over`);
    }
  }
}

console.log(log.join("\n"));
console.log(`\nbarrels ${counters.barrels} | shockwaves ${counters.waves} | spurts ${counters.spurts} (max ${counters.maxSpurts} alive) | hero top-ups ${counters.heroHits}`);
let fails = 0;
for (const [name, ok, info] of results) {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(52)} ${info}`);
}
console.log(`\n${results.length - fails}/${results.length} passed`);
process.exit(fails ? 1 : 0);
