// WebAudio playback for extracted clips (public/extracted/audio/<bank>/manifest.json).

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
  static async load(ctx: AudioContext, base: string, name: string, onCreate?: (bank: AudioBank) => void): Promise<AudioBank> {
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
    for (const [clip, e] of entries) queue.push({ bank, clip, url: `${base}/${e.file}`, length: e.length ?? 1, priority: wanted.has(clip) ? 1 : 0 });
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

export interface PlayOptions {
  volume?: number;
  pitch?: number;
  loop?: boolean;
  /** Menu sound: bypasses the current fight's session so it isn't cut when the fight is torn down. */
  ui?: boolean;
}

/** All gameplay sounds of one fight, routed through one gain node so they can be silenced together. */
interface Session {
  bus: GainNode;
  sources: Map<AudioBufferSourceNode, { loop: boolean }>;
}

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
  loadBank(base: string, name: string): Promise<AudioBank> {
    let p = this.loading.get(name);
    if (!p) {
      p = AudioBank.load(this.ctx, base, name, (bank) => {
        this.banks.push(bank);
        // music asked for before its clip arrived starts as soon as it decodes
        bank.onClip = (clip) => {
          const pm = this.pendingMusic;
          if (pm && pm.clip === clip) this.playMusic(pm.clip, pm.volume, pm.fadeIn);
        };
      });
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

  /** AudioSource.PlayOneShot */
  play(clip: string, opts: PlayOptions = {}) {
    const buf = this.find(clip);
    if (!buf) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.pitch ?? 1;
    src.loop = !!opts.loop;
    const g = this.ctx.createGain();
    g.gain.value = opts.volume ?? 1;
    const session = opts.ui ? null : this.session;
    src.connect(g).connect(session ? session.bus : this.sfxBus);
    if (session) {
      session.sources.set(src, { loop: src.loop });
      src.onended = () => session.sources.delete(src);
    }
    src.start();
    return { stop: () => { try { src.stop(); } catch { /* already stopped */ } } };
  }

  /** Start routing gameplay sounds into a fresh session (a new fight); any previous one is silenced. */
  beginSession() {
    this.endSession(0.05);
    const bus = this.ctx.createGain();
    bus.connect(this.sfxBus);
    this.session = { bus, sources: new Map() };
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
    if (raw) return { master: 1, sfx: 1, music: 0.8, ...JSON.parse(raw) };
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
