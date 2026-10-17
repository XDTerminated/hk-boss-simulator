// WebAudio playback for extracted clips (public/extracted/audio/<bank>/manifest.json).
import { type AudioSourceSpec, curveConstant, dopplerFactor, DOPPLER_FACTOR, type SpatialResult, spatialize, type Vec3 } from "./spatial";
import { LISTENER_Z } from "./audioSources";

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

/** All gameplay sounds of one fight, routed through one gain node so they can be silenced together. */
interface Session {
  bus: GainNode;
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

export class AudioSystem {
  readonly ctx: AudioContext;
  private master: GainNode;
  readonly sfxBus: GainNode;
  readonly musicBus: GainNode;
  private banks: AudioBank[] = [];
  private music: { src: AudioBufferSourceNode; gain: GainNode; name: string } | null = null;
  private session: Session | null = null;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.sfxBus = this.ctx.createGain();
    this.musicBus = this.ctx.createGain();
    this.sfxBus.connect(this.master);
    this.musicBus.connect(this.master);
    this.setVolumes(loadVolumes());
  }

  setVolumes(v: Volumes) {
    this.master.gain.value = v.master;
    this.sfxBus.gain.value = v.sfx;
    this.musicBus.gain.value = v.music;
    saveVolumes(v);
  }

  /** Browsers start AudioContexts suspended until a user gesture. */
  resume() {
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  private loading = new Map<string, Promise<AudioBank>>();
  private pendingMusic: { clip: string; volume: number; fadeIn: number } | null = null;

  /** Load a bank in the background; resolves when decoded. Never blocks gameplay. */
  /** `priority`: banks with a higher value download first (menu sounds before gameplay sounds). */
  loadBank(base: string, name: string, priority = 0): Promise<AudioBank> {
    let p = this.loading.get(name);
    if (!p) {
      p = AudioBank.load(this.ctx, base, name, (bank) => {
        this.banks.push(bank);
        // music asked for before its clip arrived starts as soon as it decodes
        bank.onClip = (clip) => {
          const pm = this.pendingMusic;
          if (pm && pm.clip === clip) this.playMusic(pm.clip, pm.volume, pm.fadeIn);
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
    const out = session ? session.bus : this.sfxBus;
    src.connect(g);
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
      // 3D: FMOD collapses a spread-0 source to one point: mono downmix, then constant-power pan
      const g3 = ctx.createGain();
      g3.channelCount = 1;
      g3.channelCountMode = "explicit";
      g3.channelInterpretation = "speakers";
      const pan = ctx.createStereoPanner();
      g.connect(g3).connect(pan).connect(out);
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
    return { stop: () => { try { src.stop(); } catch { /* already stopped */ } }, gain: g.gain };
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
    const bus = this.ctx.createGain();
    bus.connect(this.sfxBus);
    this.session = { bus, sources: new Map() };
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

  /** Pause menu: silence the fight's sounds without stopping them (menu sounds and music keep playing). */
  setSessionMuted(muted: boolean) {
    const s = this.session;
    if (!s) return;
    const t = this.ctx.currentTime;
    s.bus.gain.cancelScheduledValues(t);
    s.bus.gain.setValueAtTime(s.bus.gain.value, t);
    s.bus.gain.linearRampToValueAtTime(muted ? 0 : 1, t + 0.05);
  }

  /** Fade out and stop every sound of the current fight. */
  endSession(fadeOut = 0.25) {
    const s = this.session;
    if (!s) return;
    this.session = null;
    const t = this.ctx.currentTime;
    s.bus.gain.cancelScheduledValues(t);
    s.bus.gain.setValueAtTime(s.bus.gain.value, t);
    s.bus.gain.linearRampToValueAtTime(0, t + fadeOut);
    for (const src of s.sources.keys()) {
      try { src.stop(t + fadeOut + 0.02); } catch { /* already stopped */ }
    }
    s.sources.clear();
    setTimeout(() => s.bus.disconnect(), (fadeOut + 0.1) * 1000);
  }

  playMusic(clip: string, volume = 1, fadeIn = 0.5) {
    if (this.music?.name === clip) return;
    this.stopMusic(0.5);
    const buf = this.find(clip);
    if (!buf) {
      this.pendingMusic = { clip, volume, fadeIn };
      AudioBank.prioritize(clip);
      return;
    }
    this.pendingMusic = null;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = this.ctx.createGain();
    const t = this.ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(volume, t + fadeIn);
    src.connect(g).connect(this.musicBus);
    src.start();
    this.music = { src, gain: g, name: clip };
  }

  stopMusic(fadeOut = 0.5) {
    this.pendingMusic = null;
    const m = this.music;
    if (!m) return;
    this.music = null;
    const t = this.ctx.currentTime;
    m.gain.gain.cancelScheduledValues(t);
    m.gain.gain.setValueAtTime(m.gain.gain.value, t);
    m.gain.gain.linearRampToValueAtTime(0, t + fadeOut);
    m.src.stop(t + fadeOut + 0.05);
  }
}

export interface Volumes { master: number; sfx: number; music: number }

function loadVolumes(): Volumes {
  try {
    const raw = localStorage.getItem("hkbt.volume.v1");
    if (raw) {
      const v = JSON.parse(raw) as Record<string, unknown>;
      const num = (x: unknown, def: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : def);
      return { master: num(v?.master, 1), sfx: num(v?.sfx, 1), music: num(v?.music, 0.8) };
    }
  } catch {
    /* storage unavailable */
  }
  return { master: 1, sfx: 1, music: 0.8 };
}

function saveVolumes(v: Volumes) {
  try {
    localStorage.setItem("hkbt.volume.v1", JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}
