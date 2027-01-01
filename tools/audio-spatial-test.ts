// Headless checks of the Unity AudioSource 3D math (src/engine/spatial.ts) against hand-computed values.
// usage: npx tsx tools/audio-spatial-test.ts
import { AUDIO_PLAYER_ACTOR, AUDIO_PLAYER_ACTOR_2D, GIANT_FLY, KNIGHT, KNIGHT_SOUNDS_2D, LISTENER_Z, ZOMBIE } from "../src/engine/audioSources";
import { dopplerFactor, evalCurve, rolloffGain, spatialize } from "../src/engine/spatial";

let pass = 0, fail = 0;
function near(name: string, got: number, want: number, eps = 1e-5) {
  const ok = Math.abs(got - want) <= eps;
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${got.toFixed(6)} (want ${want.toFixed(6)})`);
}

const L = { x: 0, y: 0, z: LISTENER_Z };
const at = (x: number, y = 0, z = 0) => ({ x, y, z });

// Audio Player Actor: custom curve (0.78 → 1, 0.941 → 0) over distance / 50
near("actor, straight ahead (d 38.1 → x 0.762, before the first key)", spatialize(AUDIO_PLAYER_ACTOR, at(0), L).attenuation, 1);
near("actor, 10 right (d 39.3905, Hermite)", spatialize(AUDIO_PLAYER_ACTOR, at(10), L).attenuation, 0.9644977588);
near("actor, 20 right (d 43.0303)", spatialize(AUDIO_PLAYER_ACTOR, at(20), L).attenuation, 0.6016476960);
near("actor, 25 up (d 45.5698)", spatialize(AUDIO_PLAYER_ACTOR, at(0, 25), L).attenuation, 0.2593336572);
near("actor, 30 right (past 0.941 × 50)", spatialize(AUDIO_PLAYER_ACTOR, at(30), L).attenuation, 0);
// pan: sin α = 10 / 39.3905 / √2 → α = 10.3417°; L = cos(45° + α), R = sin(45° + α) (as measured in the game's FMOD)
const r10 = spatialize(AUDIO_PLAYER_ACTOR, at(10), L);
near("actor, 10 right: left gain", r10.gainL, 0.9644977588 * 0.5686842);
near("actor, 10 right: right gain", r10.gainR, 0.9644977588 * 0.8225556);
near("actor, 10 right: no 2D share", r10.gain2D, 0);
const rc = spatialize(AUDIO_PLAYER_ACTOR, at(0, 5), L);
near("actor, above centre: L = R = 0.7071", rc.gainL, Math.SQRT1_2);
near("actor, above centre: pan 0", rc.pan3D, 0);
const rl = spatialize(AUDIO_PLAYER_ACTOR, at(-10), L);
near("actor, 10 left mirrors 10 right", rl.gainL, r10.gainR);
// StereoPannerNode equivalent reproduces the gains: L = g cos((p+1)π/4), R = g sin((p+1)π/4)
near("panner form, left", r10.gain3D * Math.cos(((r10.pan3D + 1) * Math.PI) / 4), r10.gainL);
near("panner form, right", r10.gain3D * Math.sin(((r10.pan3D + 1) * Math.PI) / 4), r10.gainR);
// 2D sources ignore distance
const r2 = spatialize(AUDIO_PLAYER_ACTOR_2D, at(30), L);
near("actor 2D far away: 2D gain 1", r2.gain2D, 1);
near("actor 2D: no 3D path", r2.gain3D, 0);
// Knight's own source: linear 39 → 50
near("knight, 20 right (linear, d 43.0303)", spatialize(KNIGHT, at(20, 0, 0.004), L).attenuation, (50 - Math.hypot(20, 38.104)) / 11);
near("knight, centred (d 38.104 < 39)", spatialize(KNIGHT, at(0, 0, 0.004), L).attenuation, 1);
// Gruz Mother: first key (0.8035, 0.23) clamps everything closer
near("giant fly, centred = 0.23", spatialize(GIANT_FLY, at(0), L).attenuation, 0.22999991476535797);
// husks: max distance 500
near("zombie, 5 right (d 38.4267 → x 0.07685)", spatialize(ZOMBIE, at(5), L).attenuation, 0.4771149676);
// logarithmic: minDistance / distance, clamped at maxDistance
near("log 1 → 500 at 38.1", rolloffGain(KNIGHT_SOUNDS_2D, 38.1), 1 / 38.1);
near("log at 1000 (stops at max 500)", rolloffGain(KNIGHT_SOUNDS_2D, 1000), 1 / 500);
// AnimationCurve clamping
near("curve clamps after the last key", evalCurve([[0, 1, 0, 0], [1, 0, 0, 0]], 2), 0);
near("curve midpoint with flat tangents", evalCurve([[0, 1, 0, 0], [1, 0, 0, 0]], 0.5), 0.5);
// doppler: listener moving at 34 u/s straight at the source → (340 + 34) / 340
near("doppler, listener approaching", dopplerFactor(1, at(0), at(0), L, { x: 0, y: 0, z: 34 }), 374 / 340);
near("doppler, source receding at 34", dopplerFactor(1, at(0), { x: 0, y: 0, z: 34 }, L, at(0)), 340 / 374);
near("doppler level 0 = no shift", dopplerFactor(0, at(0), { x: 0, y: 0, z: 34 }, L, at(0)), 1);

console.log(`\n${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
