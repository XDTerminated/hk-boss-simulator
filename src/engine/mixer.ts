// Unity AudioMixers of the game (data: public/extracted/audio/mixer/mixer.json, tools/export_mixer.py), as pure logic
// so it can be tested headless. audio.ts turns the results into WebAudio nodes.

interface MixerData {
  out: [string, string] | null;
  unscaled: boolean;
  start: string;
  groups: Record<string, { parent: string | null; volume: number; pitch: number }>;
  effects: { type: number; group: string; params: number[] }[];
  snapshots: Record<string, { values: number[]; curves: Record<string, number> }>;
}
export interface MixerFile { mixers: Record<string, MixerData> }

/** Until mixer.json is read (or without it): every group at 0 dB, no effects. */
export const MIXER_FALLBACK: MixerFile = { mixers: {} };

/** FMOD DSP types used by the mixers' effects. */
export const FX = { ATTENUATION: -2, HIGHPASS: 5, NORMALIZE: 9, COMPRESSOR: 16, SFXREVERB: 17, LOWPASS_SIMPLE: 18 } as const;

/** ParameterTransitionType: how a value moves from the current one to the target snapshot's. */
export function transitionCurve(type: number, t: number): number {
  switch (type) {
    case 1: return t * t * (3 - 2 * t); // Smoothstep
    case 2: return t * t; // Squared
    case 3: return Math.sqrt(t); // SquareRoot
    case 4: return t > 0 ? 1 : 0; // BrickwallStart
    case 5: return t >= 1 ? 1 : 0; // BrickwallEnd
    default: return t; // Lerp
  }
}

/** Unity treats -80 dB as silence. */
export const dbToGain = (db: number) => (db <= -80 ? 0 : 10 ** (db / 20));

/** One AudioMixer: its parameters glide between snapshots (volumes in dB, frequencies in Hz). */
class Mixer {
  readonly values: number[];
  private tr: { from: number[]; to: string; t: number; duration: number } | null = null;

  constructor(readonly data: MixerData) {
    this.values = [...data.snapshots[data.start].values];
  }

  /** AudioMixerSnapshot.TransitionTo */
  transitionTo(snapshot: string, duration: number) {
    const s = this.data.snapshots[snapshot];
    if (!s) return;
    if (duration <= 0) {
      this.tr = null;
      s.values.forEach((v, i) => (this.values[i] = v));
    } else this.tr = { from: [...this.values], to: snapshot, t: 0, duration };
  }

  update(dt: number) {
    const tr = this.tr;
    if (!tr) return;
    tr.t += dt;
    const s = this.data.snapshots[tr.to];
    const u = Math.min(1, tr.t / tr.duration);
    for (let i = 0; i < this.values.length; i++) {
      this.values[i] = u >= 1 ? s.values[i] : tr.from[i] + (s.values[i] - tr.from[i]) * transitionCurve(s.curves[i] ?? 0, u);
    }
    if (u >= 1) this.tr = null;
  }
}

export class MixerState {
  private readonly mixers = new Map<string, Mixer>();
  /** AudioManager "Hero Damaged Effects" FSM: seconds left of its Wait, or null when idle. */
  private duckWait: number | null = null;

  constructor(readonly file: MixerFile) {
    this.reset();
  }

  /** Every mixer back in its start snapshot. */
  reset() {
    this.mixers.clear();
    for (const [n, d] of Object.entries(this.file.mixers)) this.mixers.set(n, new Mixer(d));
    this.duckWait = null;
  }

  transition(mixer: string, snapshot: string, duration: number) {
    this.mixers.get(mixer)?.transitionTo(snapshot, duration);
  }

  /** `scaled`: game time; `unscaled`: real time (each mixer's Update Mode picks one). */
  update(scaled: number, unscaled: number) {
    if (this.duckWait !== null) {
      this.duckWait -= scaled;
      if (this.duckWait <= 0) {
        this.duckWait = null;
        this.transition("DamageEffects", "Normal", 2);
      }
    }
    for (const m of this.mixers.values()) m.update(m.data.unscaled ? unscaled : scaled);
  }

  /** Gain of one group including its parents inside the same mixer. */
  gain(mixer: string, group: string): number {
    const m = this.mixers.get(mixer);
    if (!m) return 1;
    let g = 1;
    for (let n: string | null = group; n; n = m.data.groups[n]?.parent ?? null) {
      const gr = m.data.groups[n];
      if (gr) g *= dbToGain(m.values[gr.volume]);
    }
    return g;
  }

  /** Parameters of a group's effect, or null. */
  effect(mixer: string, group: string, type: number): number[] | null {
    const m = this.mixers.get(mixer);
    const e = m?.data.effects.find((x) => x.type === type && x.group === group);
    return e ? e.params.map((i) => m!.values[i]) : null;
  }

  // ---- what the game does with them

  /** AudioManager "Hero Damaged Effects" on DAMAGE LOWPASS: Damaged over 0.1 s, Wait 0.75, Normal over 2 s. */
  heroDamaged() {
    this.transition("DamageEffects", "Damaged", 0.1);
    this.duckWait = 0.75;
  }

  /** "Hero Death Anim" [Start]: music Silent over 1 s, DamageEffects Normal over 0.5 s. */
  heroDied() {
    this.duckWait = null;
    this.transition("Music", "Silent", 1);
    this.transition("DamageEffects", "Normal", 0.5);
  }

  /** GameManager.PauseGameToggle */
  setPaused(paused: boolean) {
    this.transition("Actors", paused ? "Off" : "On", 0);
    this.transition("DamageEffects", paused ? "Paused" : "Normal", 0.2);
  }
}

// ------------------------------------------------------------------------------------------------ cues

/** MusicChannels (the Music mixer's groups). */
export const MUSIC_CHANNELS = ["Main", "Main Alt", "Action", "Sub", "Tension", "Extra"] as const;
export type MusicChannel = (typeof MUSIC_CHANNELS)[number];

/** MusicCue assets: the clip each channel loops. */
export const MUSIC_CUES: Record<string, Partial<Record<MusicChannel, string>>> = {
  // sharedassets19 #86
  Crossroads: { Main: "S19 Crossroads Bass", Action: "S19 Action", Sub: "S19 Crossroads Main", Tension: "S19 Optional Drone" },
  EnemyBattle: { Main: "S18 Enemy Battle-02 LOOP" }, // sharedassets40 #28
  Boss1: { Main: "Boss Battle 1" }, // sharedassets48 #42
};

/** AtmosCue assets: snapshot of the Atmos mixer and the channels that play. */
export const ATMOS_CUES: Record<string, { snapshot: string; channels: Record<string, string> }> = {
  Cave: { snapshot: "at Cave", channels: { "Cave Wind": "cave_wind_loop", "Cave Noises": "cave_noises" } }, // sharedassets6 #1054
};

// ------------------------------------------------------------------------------------------------ master effects

export interface MasterParams {
  /** FMOD Compressor: threshold (dB), attack (ms), release (ms), makeup (dB). */
  compressor: number[];
  /** FMOD Normalize: fade time (ms), lowest volume, maximum amplification. */
  normalize: number[];
}

/**
 * FMOD Ex 4.44's Compressor followed by its Normalize, per sample frame over linked channels. Checked against the
 * game's own FMOD: 1e-5 and 1e-7 from its output. Self-contained: its source text is also the AudioWorklet's.
 */
export function masterDsp(rate: number, p: MasterParams) {
  const [thr, attack, release, makeup] = p.compressor;
  const [fade, lowest, maxAmp] = p.normalize;
  const threshold = 10 ** (thr / 20), gain = 10 ** (makeup / 20);
  const a = Math.exp(-1000 / (rate * attack)), r = Math.exp(-1000 / (rate * release));
  const fall = 10 / rate, fadeStep = 1000 / (fade * rate);
  let peak = 0, env = 0, level = 0;
  return (chans: Float32Array[], n: number) => {
    for (let i = 0; i < n; i++) {
      peak -= fall;
      for (let c = 0; c < chans.length; c++) peak = Math.max(peak, Math.abs(chans[c][i]));
      const e = peak / threshold;
      env = e + (env - e) * (e > 1 ? a : r);
      const g = env > 1 ? gain / env : gain;
      level = Math.max(level - fadeStep, lowest);
      for (let c = 0; c < chans.length; c++) level = Math.max(level, Math.abs(chans[c][i] * g));
      const k = g * Math.min(1 / level, maxAmp);
      for (let c = 0; c < chans.length; c++) chans[c][i] *= k;
    }
  };
}

export const MASTER_WORKLET = `
const masterDsp = ${masterDsp.toString()};
registerProcessor("hk-master", class extends AudioWorkletProcessor {
  constructor(o) { super(); this.dsp = masterDsp(sampleRate, o.processorOptions); }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    for (let c = 0; c < out.length; c++) { if (inp[c]) out[c].set(inp[c]); else if (inp[0]) out[c].set(inp[0]); else out[c].fill(0); }
    this.dsp(out, out[0].length);
    return true;
  }
});`;
