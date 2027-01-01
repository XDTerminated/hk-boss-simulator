// WebAudio playback for extracted clips (public/extracted/audio/<bank>/manifest.json).
import { type AudioSourceSpec, curveConstant, dopplerFactor, DOPPLER_FACTOR, type SpatialResult, spatialize, type Vec3 } from "./spatial";
import { LISTENER_Z } from "./audioSources";
import { ATMOS_CUES, FX, MASTER_WORKLET, MIXER_FALLBACK, MixerState, MUSIC_CHANNELS, MUSIC_CUES, type MixerFile } from "./mixer";

interface ManifestEntry { file: string; length?: number }

/**
 * Clip downloads are queued and run a few at a time, shortest clips first, so a bank of a hundred files doesn't
 * occupy every HTTP connection while the fight's art and data are loading. Clips become playable one by one.
 */
const MAX_PARALLEL = 3;
interface Job { bank: AudioBank; clip: string; url: string; length: number; priority: number }
const queue: Job[] = [];
let running = 0;
/** Clips asked for before their bank's manifest was read. */
const wanted = new Set<string>();

function pump(ctx: AudioContext) {
  while (running < MAX_PARALLEL && queue.length) {
    // highest priority first, then shortest clip
    let bi = 0;
    for (let i = 1; i < queue.length; i++) {
      const a = queue[i], b = queue[bi];
      if (a.priority > b.priority || (a.priority === b.priority && a.length < b.length)) bi = i;
    }
    const job = queue.splice(bi, 1)[0];
    running++;
    void (async () => {
      try {
        const data = await (await fetch(job.url)).arrayBuffer();
        job.bank.add(job.clip, await ctx.decodeAudioData(data));
      } catch {
        /* undecodable / missing clip: skip */
      } finally {
        running--;
        job.bank.pending--;
        if (job.bank.pending === 0) job.bank.resolveDone();
        pump(ctx);
      }
    })();
  }
}

export class AudioBank {
  private buffers = new Map<string, AudioBuffer>();
  pending = 0;
  /** Called whenever a clip finishes decoding. */
  onClip: ((clip: string) => void) | null = null;
  resolveDone: () => void = () => {};
  /** Resolves once every clip in the manifest has been tried. */
  readonly done: Promise<void>;

  constructor(readonly name: string) {
    this.done = new Promise((r) => (this.resolveDone = r));
  }

  add(clip: string, buf: AudioBuffer) {
    this.buffers.set(clip, buf);
    this.onClip?.(clip);
  }

  /** Read the manifest and queue every clip; the bank is usable immediately and fills in as clips decode. */
  static async load(ctx: AudioContext, base: string, name: string, onCreate?: (bank: AudioBank) => void, priority = 0): Promise<AudioBank> {
    const bank = new AudioBank(name);
    onCreate?.(bank);
    let manifest: Record<string, ManifestEntry> = {};
    try {
      const res = await fetch(`${base}/manifest.json`);
      if (res.ok) manifest = await res.json();
    } catch {
      /* bank missing: silent */
    }
    const entries = Object.entries(manifest);
    bank.pending = entries.length;
    if (!entries.length) bank.resolveDone();
    for (const [clip, e] of entries) queue.push({ bank, clip, url: `${base}/${e.file}`, length: e.length ?? 1, priority: wanted.has(clip) ? Math.max(1, priority) : priority });
    pump(ctx);
    return bank;
  }

  /** Move a clip (e.g. requested music) to the front of the download queue. */
  static prioritize(clip: string) {
    wanted.add(clip);
    for (const j of queue) if (j.clip === clip) j.priority = 1;
  }

  get(clip: string) {
    return this.buffers.get(clip);
  }

  has(clip: string) {
    return this.buffers.has(clip);
  }

  names() {
    return [...this.buffers.keys()];
  }
}

/** A world position, read every frame for a playing source (pass a GameObject to follow it, a copy to stay put). */
export interface AudioPos {
  readonly x: number;
  readonly y: number;
  readonly z?: number;
}

export interface PlayOptions {
  volume?: number;
  /** AudioSource.pitch; defaults to the source's own pitch. */
  pitch?: number;
  loop?: boolean;
  /** Menu sound: bypasses the current fight's session so it isn't cut when the fight is torn down. */
  ui?: boolean;
  /** The AudioSource the clip plays on (its spatial settings). Absent = plain 2D playback. */
  source?: AudioSourceSpec;
  /** Where that AudioSource is (needed when its spatialBlend is above 0). */
  at?: AudioPos;
}

/** All gameplay sounds of one fight, routed through gain nodes so they can be silenced together. */
interface Session {
  /** Into the Actors mixer. */
  bus: GainNode;
  /** Sources without a mixer group: straight to the output. */
  direct: GainNode;
  /** Sources on "Music/Master" and "UI/Master". */
  music: GainNode;
  ui: GainNode;
  sources: Map<AudioBufferSourceNode, { loop: boolean }>;
}

/** A playing source with spatialBlend > 0: its gains/pan/pitch follow the source and the listener every frame. */
interface Voice {
  clip: string;
  src: AudioBufferSourceNode;
  spec: AudioSourceSpec;
  pos: AudioPos;
  pitch: number;
  /** 2D path gain (null when spatialBlend is always 1). */
  g2: GainNode | null;
  /** 3D path: mono downmix gain → constant-power panner. */
  g3: GainNode;
  pan: StereoPannerNode;
  res: SpatialResult;
  prev: Vec3;
  vel: Vec3;
  fresh: boolean;
  rate: number;
  /** Last targets set on [g2, g3, pan]. */
  last: [number, number, number];
}

/** Smoothing of per-frame parameter changes (FMOD ramps 3D volume changes over a mix block). */
const PARAM_TC = 0.008;

/** A loop on one channel of the Music or Atmos mixer. */
interface Channel {
  gain: GainNode;
  clip: string | null;
  src: AudioBufferSourceNode | null;
}

/**
 * The game's mixer chain:
 *
 *   Actors ─┐
 *   Atmos ──┴ EnviroEffects (room reverb) ─ sound slider ─ DamageEffects/Environment (volume, lowpass) ─┐
 *   Music channels ─ Music/Master ─ music slider ──────── DamageEffects/Music (volume, lowpass) ────────┤
 *   UI (sound slider) ──────────────────────────────────────────────────────────────────────────────────┴ Master
 *   Master: master slider ─ compressor ─ normalize ─ output
 */
export class AudioSystem {
  readonly ctx: AudioContext;
  private readonly master: GainNode;
  /** Actors mixer. */
  private readonly actors: GainNode;
  private readonly enviro: GainNode;
  private readonly soundSlider: GainNode;
  private readonly musicSlider: GainNode;
  private readonly uiBus: GainNode;
  /** Sources outside the mixers; the game's sliders don't reach them, the trainer's do. */
  private readonly directBus: GainNode;
  private readonly musicMaster: GainNode;
  private readonly duck: Record<"Environment" | "Music", { gain: GainNode; lp: BiquadFilterNode }>;
  private readonly musicChannels = new Map<string, Channel>();
  private readonly atmosChannels = new Map<string, Channel>();
  private banks: AudioBank[] = [];
  private session: Session | null = null;
  private mixer = new MixerState(MIXER_FALLBACK);

  constructor() {
    const ctx = (this.ctx = new AudioContext());
    const gain = (to?: AudioNode, stereo = false) => {
      const g = ctx.createGain();
      if (stereo) {
        // a mono input becomes L = R here, so a later downmix gets the right level
        g.channelCount = 2;
        g.channelCountMode = "explicit";
      }
      if (to) g.connect(to);
      return g;
    };
    this.master = gain(ctx.destination, true); // (the compressor and normalizer come in once their worklet is loaded)
    this.directBus = gain(ctx.destination);
    const duck = () => {
      // FMOD "Lowpass Simple": two RC poles = a Butterworth-free biquad with Q 0.5
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = ctx.sampleRate / 2;
      lp.Q.value = 20 * Math.log10(0.5);
      lp.connect(this.master);
      return { gain: gain(lp), lp };
    };
    this.duck = { Environment: duck(), Music: duck() };
    this.soundSlider = gain(this.duck.Environment.gain);
    this.musicSlider = gain(this.duck.Music.gain);
    this.uiBus = gain(this.master);
    this.enviro = gain(this.soundSlider, true);
    this.actors = gain(this.enviro);
    this.musicMaster = gain(this.musicSlider);
    this.setVolumes(loadVolumes());
    void this.loadMixer("/extracted/audio/mixer");
  }

  private async loadMixer(base: string) {
    const ctx = this.ctx;
    try {
      const res = await fetch(`${base}/mixer.json`);
      if (!res.ok) return;
      this.mixer = new MixerState((await res.json()) as MixerFile);
    } catch {
      return; // assets from before the mixer export
    }
    const mx = this.mixer;
    const hp = mx.effect("Music", "Master", FX.HIGHPASS);
    try {
      const compressor = mx.effect("Master", "Master", FX.COMPRESSOR), normalize = mx.effect("Master", "Master", FX.NORMALIZE);
      if (compressor && normalize) {
        const url = URL.createObjectURL(new Blob([MASTER_WORKLET], { type: "text/javascript" }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        const node = new AudioWorkletNode(ctx, "hk-master", { outputChannelCount: [2], processorOptions: { compressor, normalize } });
        this.master.disconnect();
        this.master.connect(node).connect(ctx.destination);
      }
      // the room reverb: FMOD's SFX Reverb takes the sum of its channels and adds a stereo tail
      const res = await fetch(`${base}/${(mx.file.mixers.EnviroEffects?.start ?? "").replace(/ /g, "_")}.wav`);
      if (res.ok) {
        const ir = await ctx.decodeAudioData(await res.arrayBuffer());
        const sum = ctx.createGain();
        sum.channelCount = 1;
        sum.channelCountMode = "explicit";
        // the browser's downmix is (L + R) / 2; a response resampled to the context's rate has to be scaled with it
        sum.gain.value = (2 * 48000) / ctx.sampleRate;
        const conv = ctx.createConvolver();
        conv.normalize = false;
        conv.buffer = ir;
        this.enviro.connect(sum).connect(conv).connect(this.soundSlider);
      }
    } catch (e) {
      console.warn("audio: mixer effects unavailable", e);
    }
    if (hp && hp[0] > 10) console.warn("audio: the Music mixer's highpass is not modelled above 10 Hz");
  }

  /** Once per frame: mixer transitions and the hero-damaged duck. `scaled`: game time (0 while paused). */
  update(scaled: number, unscaled: number) {
    const mx = this.mixer;
    mx.update(scaled, unscaled);
    const t = this.ctx.currentTime;
    const set = (p: AudioParam, v: number) => {
      if (this.lastSet.get(p) === v) return;
      this.lastSet.set(p, v);
      p.setTargetAtTime(v, t, PARAM_TC);
    };
    set(this.actors.gain, mx.gain("Actors", "Actors"));
    for (const [n, c] of this.musicChannels) set(c.gain.gain, mx.gain("Music", n));
    for (const [n, c] of this.atmosChannels) set(c.gain.gain, mx.gain("Atmos", n));
    for (const g of ["Environment", "Music"] as const) {
      set(this.duck[g].gain.gain, mx.gain("DamageEffects", g));
      const f = mx.effect("DamageEffects", g, FX.LOWPASS_SIMPLE)?.[0] ?? 22000;
      set(this.duck[g].lp.frequency, f >= 22000 ? this.ctx.sampleRate / 2 : f);
    }
  }
  private readonly lastSet = new Map<AudioParam, number>();

  /** MenuAudioSlider: slider 0–10 → 0–1, used as linear gain; the sound slider also drives the UI mixer. */
  setVolumes(v: Volumes) {
    this.master.gain.value = v.master;
    this.soundSlider.gain.value = this.uiBus.gain.value = v.sfx;
    this.directBus.gain.value = v.master * v.sfx;
    this.musicSlider.gain.value = v.music;
  }

  /** Browsers start AudioContexts suspended until a user gesture. */
  resume() {
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  private loading = new Map<string, Promise<AudioBank>>();

  /** Load a bank in the background; resolves when decoded. Never blocks gameplay. */
  /** `priority`: banks with a higher value download first (menu sounds before gameplay sounds). */
  loadBank(base: string, name: string, priority = 0): Promise<AudioBank> {
    let p = this.loading.get(name);
    if (!p) {
      p = AudioBank.load(this.ctx, base, name, (bank) => {
        this.banks.push(bank);
        // a loop asked for before its clip arrived starts as soon as it decodes
        bank.onClip = (clip) => {
          for (const c of [...this.musicChannels.values(), ...this.atmosChannels.values()]) if (c.clip === clip && !c.src) this.startLoop(c);
        };
      }, priority);
      this.loading.set(name, p);
    }
    return p;
  }

  private find(clip: string) {
    for (const b of this.banks) {
      const buf = b.get(clip);
      if (buf) return buf;
    }
    return undefined;
  }

  has(clip: string) {
    return !!this.find(clip);
  }

  /** AudioSource.Play / PlayOneShot on a source with `opts.source` settings at `opts.at`. */
  play(clip: string, opts: PlayOptions = {}) {
    const buf = this.find(clip);
    if (!buf) return null;
    const ctx = this.ctx;
    const spec = opts.ui ? undefined : opts.source;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const pitch = opts.pitch ?? spec?.pitch ?? 1;
    src.playbackRate.value = pitch;
    src.loop = !!opts.loop;
    const g = ctx.createGain();
    g.gain.value = opts.volume ?? 1;
    const session = opts.ui ? null : this.session;
    const group = spec ? spec.group : "Actors";
    const out = !session ? this.uiBus : group === null ? session.direct : group.startsWith("Music/") ? session.music : group.startsWith("UI/") ? session.ui : session.bus;
    // FMOD plays a mono clip at 0.7071 in both channels, a stereo clip's channels at 1
    const mono = buf.numberOfChannels === 1;
    if (mono) {
      const m = ctx.createGain();
      m.gain.value = Math.SQRT1_2;
      src.connect(m).connect(g);
    } else src.connect(g);
    const blend = spec ? curveConstant(spec.spatialBlend) : 0;
    let voice: Voice | null = null;
    if (!spec || blend === 0 || !opts.at) {
      // 2D: the clip as is (Pan2D is 0 on every HK source used here; StereoPanner approximates FMOD's pan otherwise)
      if (spec && spec.panStereo !== 0) {
        const p = ctx.createStereoPanner();
        p.pan.value = spec.panStereo;
        g.connect(p).connect(out);
      } else g.connect(out);
    } else {
      let g2: GainNode | null = null;
      if (blend !== 1) {
        g2 = ctx.createGain();
        g.connect(g2).connect(out);
      }
      // 3D: FMOD pans every channel of a spread-0 source to the same point: their sum, then the pan
      const sum = ctx.createGain();
      sum.channelCount = 1;
      sum.channelCountMode = "explicit";
      sum.gain.value = mono ? Math.SQRT2 : 2; // undo the 2D level; the browser's stereo downmix is (L + R) / 2
      const g3 = ctx.createGain();
      const pan = ctx.createStereoPanner();
      g.connect(sum).connect(g3).connect(pan).connect(out);
      const p = opts.at;
      const pos = { x: p.x, y: p.y, z: p.z ?? 0 };
      voice = {
        clip, src, spec, pos: p, pitch, g2, g3, pan, prev: pos, vel: { x: 0, y: 0, z: 0 }, fresh: true, rate: pitch,
        last: [0, 0, 0], res: { distance: 0, blend: 0, attenuation: 1, gain2D: 1, gainL: 0, gainR: 0, gain3D: 0, pan3D: 0 },
      };
      this.voices.add(voice);
      this.updateVoice(voice, true);
    }
    if (session) session.sources.set(src, { loop: src.loop });
    if (session || voice) {
      src.onended = () => {
        session?.sources.delete(src);
        if (voice) this.voices.delete(voice);
      };
    }
    src.start();
    return { stop: () => { try { src.stop(); } catch { /* already stopped */ } }, gain: g.gain, rate: src.playbackRate };
  }

  // ---- 3D: the AudioListener (main camera) and the sources with spatialBlend > 0

  private readonly voices = new Set<Voice>();
  private readonly listener: Vec3 = { x: 0, y: 0, z: LISTENER_Z };
  private readonly listenerVel: Vec3 = { x: 0, y: 0, z: 0 };
  private listenerFresh = true;

  /**
   * Move the AudioListener (call once per frame after the camera moved, with Time.deltaTime) and update every
   * playing 3D source. Velocities for the doppler shift come from the position change, as Unity derives them.
   */
  setListener(x: number, y: number, z: number, dt: number) {
    const l = this.listener, v = this.listenerVel;
    if (this.listenerFresh) {
      this.listenerFresh = false;
      v.x = v.y = v.z = 0;
    } else if (dt > 0) {
      v.x = (x - l.x) / dt;
      v.y = (y - l.y) / dt;
      v.z = (z - l.z) / dt;
    }
    l.x = x;
    l.y = y;
    l.z = z;
    for (const voice of this.voices) this.updateVoice(voice, false, dt);
  }

  private updateVoice(vo: Voice, initial: boolean, dt = 0) {
    const p = vo.pos;
    const x = p.x, y = p.y, z = p.z ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (vo.fresh) vo.fresh = false;
    else if (dt > 0) {
      vo.vel.x = (x - vo.prev.x) / dt;
      vo.vel.y = (y - vo.prev.y) / dt;
      vo.vel.z = (z - vo.prev.z) / dt;
    }
    vo.prev.x = x;
    vo.prev.y = y;
    vo.prev.z = z;
    const r = spatialize(vo.spec, vo.prev, this.listener, vo.res);
    const t = this.ctx.currentTime;
    const last = vo.last;
    const set = (param: AudioParam, i: number, value: number) => {
      if (initial) param.value = value;
      else if (Math.abs(value - last[i]) > 1e-4) param.setTargetAtTime(value, t, PARAM_TC);
      else return;
      last[i] = value;
    };
    if (vo.g2) set(vo.g2.gain, 0, r.gain2D);
    set(vo.g3.gain, 1, r.gain3D);
    set(vo.pan.pan, 2, r.pan3D);
    const dl = vo.spec.dopplerLevel * DOPPLER_FACTOR * r.blend;
    if (dl > 0) {
      const rate = vo.pitch * dopplerFactor(dl, vo.prev, vo.vel, this.listener, this.listenerVel);
      if (Math.abs(rate - vo.rate) > 1e-4) {
        if (initial) vo.src.playbackRate.value = rate;
        else vo.src.playbackRate.setTargetAtTime(rate, t, PARAM_TC);
        vo.rate = rate;
      }
    }
  }

  /** Diagnostics: the current 3D sources and their computed gains. */
  debugVoices() {
    return [...this.voices].map((v) => ({
      clip: v.clip, source: v.spec.name, x: v.prev.x, y: v.prev.y, z: v.prev.z, distance: v.res.distance,
      blend: v.res.blend, attenuation: v.res.attenuation, gain2D: v.res.gain2D, gainL: v.res.gainL, gainR: v.res.gainR,
      pan: v.res.pan3D, rate: v.rate,
    }));
  }

  /** Diagnostics: the listener position. */
  debugListener() {
    return { ...this.listener };
  }

  /** Start routing gameplay sounds into a fresh session (a new fight); any previous one is silenced. */
  beginSession() {
    this.endSession(0.05);
    const to = (n: AudioNode) => {
      const g = this.ctx.createGain();
      g.connect(n);
      return g;
    };
    this.session = { bus: to(this.actors), direct: to(this.directBus), music: to(this.musicMaster), ui: to(this.uiBus), sources: new Map() };
    this.mixer.reset();
    this.listenerFresh = true;
  }

  /** Stop the session's looping sources (a fight that is over but still on screen), letting one-shots finish. */
  stopSessionLoops(fadeOut = 0.3) {
    const s = this.session;
    if (!s) return;
    const t = this.ctx.currentTime;
    for (const [src, info] of s.sources) {
      if (!info.loop) continue;
      try { src.stop(t + fadeOut); } catch { /* already stopped */ }
      s.sources.delete(src);
    }
  }

  /** Pause menu: actors off, music and atmosphere duck (they keep playing). */
  setPaused(paused: boolean) {
    this.mixer.setPaused(paused);
  }

  heroDamaged() {
    this.mixer.heroDamaged();
  }

  heroDied() {
    this.mixer.heroDied();
  }

  /** Fade out and stop every sound of the current fight. */
  endSession(fadeOut = 0.25) {
    const s = this.session;
    if (!s) return;
    this.session = null;
    const t = this.ctx.currentTime;
    const buses = [s.bus, s.direct, s.music, s.ui];
    for (const b of buses) {
      b.gain.setValueAtTime(b.gain.value, t);
      b.gain.linearRampToValueAtTime(0, t + fadeOut);
    }
    for (const src of s.sources.keys()) {
      try { src.stop(t + fadeOut + 0.02); } catch { /* already stopped */ }
    }
    s.sources.clear();
    setTimeout(() => buses.forEach((b) => b.disconnect()), (fadeOut + 0.1) * 1000);
  }

  // ---- music and atmosphere (AudioManager)

  private cue: string | null = null;

  private channel(map: Map<string, Channel>, name: string, mixer: string, to: AudioNode): Channel {
    let c = map.get(name);
    if (!c) {
      const gain = this.ctx.createGain();
      gain.gain.value = this.mixer.gain(mixer, name);
      gain.connect(to);
      map.set(name, (c = { gain, clip: null, src: null }));
    }
    return c;
  }

  private startLoop(c: Channel) {
    const buf = c.clip ? this.find(c.clip) : undefined;
    if (!buf) {
      if (c.clip) AudioBank.prioritize(c.clip);
      return;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    if (buf.numberOfChannels === 1) {
      const m = this.ctx.createGain();
      m.gain.value = Math.SQRT1_2;
      src.connect(m).connect(c.gain);
    } else src.connect(c.gain);
    src.start();
    c.src = src;
  }

  private stopLoop(c: Channel) {
    c.src?.stop();
    c.src = null;
    c.clip = null;
  }

  /** AudioManager.ApplyMusicCue: every channel switches to the cue's clip at once; the same cue again does nothing. */
  applyMusicCue(name: string) {
    const cue = MUSIC_CUES[name];
    if (!cue || this.cue === name) return;
    this.cue = name;
    for (const n of MUSIC_CHANNELS) {
      const c = this.channel(this.musicChannels, n, "Music", this.musicMaster);
      this.stopLoop(c);
      c.clip = cue[n] ?? null;
      if (c.clip) this.startLoop(c);
    }
  }

  /** TransitionTo on a snapshot of the Music mixer. */
  musicSnapshot(name: string, time: number) {
    this.mixer.transition("Music", name, time);
  }

  applyAtmosCue(name: string, time: number) {
    const cue = ATMOS_CUES[name];
    if (!cue) return;
    this.mixer.transition("Atmos", cue.snapshot, time);
    for (const [n, clip] of Object.entries(cue.channels)) {
      const c = this.channel(this.atmosChannels, n, "Atmos", this.enviro);
      if (c.clip) continue;
      c.clip = clip;
      this.startLoop(c);
    }
  }

  /** Back to the menus: fade everything that loops and stop it. */
  stopMusic(fadeOut = 0.5) {
    this.cue = null;
    const t = this.ctx.currentTime;
    for (const map of [this.musicChannels, this.atmosChannels]) {
      for (const c of map.values()) {
        c.gain.gain.cancelScheduledValues(t);
        c.gain.gain.setValueAtTime(c.gain.gain.value, t);
        c.gain.gain.linearRampToValueAtTime(0, t + fadeOut);
        c.src?.stop(t + fadeOut + 0.05);
        this.lastSet.delete(c.gain.gain);
        setTimeout(() => c.gain.disconnect(), (fadeOut + 0.1) * 1000);
      }
      map.clear();
    }
  }

  /** Diagnostics: what loops on which channel and how loud its mixer group is. */
  debugMusic() {
    return [...this.musicChannels, ...this.atmosChannels].filter(([, c]) => c.clip).map(([n, c]) => ({ channel: n, clip: c.clip, playing: !!c.src, gain: c.gain.gain.value }));
  }
}

export interface Volumes { master: number; sfx: number; music: number }

/** GameSettings defaults: every slider at 10 of 10. */
export function loadVolumes(): Volumes {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 1);
  try {
    const raw = localStorage.getItem("hkbt.volume.v2");
    if (raw) {
      const v = JSON.parse(raw) as Record<string, unknown>;
      return { master: num(v?.master), sfx: num(v?.sfx), music: num(v?.music) };
    }
    // v1 stored its defaults (music 0.8, not the game's) on every start: only keep values someone chose
    const old = JSON.parse(localStorage.getItem("hkbt.volume.v1") ?? "null") as Record<string, unknown> | null;
    if (old && !(old.master === 1 && old.sfx === 1 && old.music === 0.8)) return { master: num(old.master), sfx: num(old.sfx), music: num(old.music) };
  } catch {
    /* storage unavailable */
  }
  return { master: 1, sfx: 1, music: 1 };
}

export function saveVolumes(v: Volumes) {
  try {
    localStorage.setItem("hkbt.volume.v2", JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}
