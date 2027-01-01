// Headless checks of the AudioMixer model (src/engine/mixer.ts) with the game's own mixer data.
// usage: npx tsx tools/mixer-test.ts
import { readFileSync } from "node:fs";
import { FX, masterDsp, type MixerFile, MixerState, transitionCurve } from "../src/engine/mixer";

let pass = 0, fail = 0;
const near = (name: string, got: number, want: number, eps = 1e-4) => {
  const ok = Math.abs(got - want) <= eps;
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${got.toFixed(5)} (want ${want.toFixed(5)})`);
};
const db = (x: number) => 20 * Math.log10(x);
const file = JSON.parse(readFileSync("public/extracted/audio/mixer/mixer.json", "utf8")) as MixerFile;
const m = new MixerState(file);

near("actors on", m.gain("Actors", "Actors"), 1);
near("music starts silent", db(m.gain("Music", "Main")), -60, 0.01);
m.transition("Music", "Sub Area", 6);
m.update(1.5, 1.5);
near("Sub channel a quarter into Sub Area", db(m.gain("Music", "Sub")), -60 + 60.0256 * transitionCurve(file.mixers.Music.snapshots["Sub Area"].curves["8"] ?? 0, 0.25), 0.01);
m.update(4.6, 4.6);
near("Sub channel at the end", db(m.gain("Music", "Sub")), 0.0256, 0.001);
near("Main stays out", db(m.gain("Music", "Main")), -59.607, 0.01);

// hero damaged: 0.1 s down, hold until 0.75 s, 2 s back
const env = () => db(m.gain("DamageEffects", "Environment"));
const lp = () => m.effect("DamageEffects", "Environment", FX.LOWPASS_SIMPLE)![0];
m.heroDamaged();
m.update(0.05, 0.05);
near("duck halfway down", env(), -5.323071 / 2, 0.001);
m.update(0.05, 0.05);
near("duck reached", env(), -5.323071, 0.001);
near("lowpass reached", lp(), 558, 0.1);
near("music ducks by its own amount", db(m.gain("DamageEffects", "Music")), -4.560346, 0.001);
m.update(0.6, 0.6);
near("holds", env(), -5.323071, 0.001);
m.update(0.05, 0); // the Wait ends
m.update(0, 1); // DamageEffects runs on unscaled time
near("halfway back", env(), -5.323071 / 2, 0.001);
m.update(0, 1);
near("recovered", lp(), 22000, 0.1);

// pause
m.setPaused(true);
near("actors cut at once", m.gain("Actors", "Actors"), 0);
m.update(0, 0.2);
near("music ducked while paused", db(m.gain("DamageEffects", "Music")), -8.841784, 0.001);
m.setPaused(false);
m.update(0, 0.2);
near("unpaused", m.gain("Actors", "Actors") * m.gain("DamageEffects", "Music"), 1);

// death
m.heroDamaged();
m.heroDied();
m.update(1, 1);
near("death silences the music", db(m.gain("Music", "Sub")), -60, 0.01);
near("death cancels the duck", env(), 0, 0.001);

// master: a quiet sine only gets the makeup gain, a loud one is compressed
const params = { compressor: m.effect("Master", "Master", FX.COMPRESSOR)!, normalize: m.effect("Master", "Master", FX.NORMALIZE)! };
const peakOf = (amp: number) => {
  const dsp = masterDsp(48000, params);
  const x = Float32Array.from({ length: 96000 }, (_, i) => amp * Math.sin((i * 2 * Math.PI * 440) / 48000));
  dsp([x], x.length);
  return Math.max(...x.subarray(48000));
};
near("quiet passage: +3.2 dB makeup, normalize at 1 / 0.85", peakOf(0.1), (0.1 * 10 ** (3.2 / 20)) / 0.85, 1e-3);
near("never above full scale", Math.min(1, peakOf(2)), peakOf(2));

console.log(`\n${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
