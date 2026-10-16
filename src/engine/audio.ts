// WebAudio playback for extracted clips (public/extracted/audio/<bank>/manifest.json).

interface ManifestEntry { file: string; length?: number }

export class AudioBank {
  private buffers = new Map<string, AudioBuffer>();
  constructor(readonly name: string) {}

  static async load(ctx: AudioContext, base: string, name: string): Promise<AudioBank> {
    const bank = new AudioBank(name);
    let manifest: Record<string, ManifestEntry> = {};
    try {
      const res = await fetch(`${base}/manifest.json`);
      if (res.ok) manifest = await res.json();
    } catch {
      /* bank missing: silent */
    }
    await Promise.all(
      Object.entries(manifest).map(async ([clip, e]) => {
        try {
          const data = await (await fetch(`${base}/${e.file}`)).arrayBuffer();
          bank.buffers.set(clip, await ctx.decodeAudioData(data));
        } catch {
          /* undecodable clip: skip */
        }
      }),
    );
    return bank;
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
}

export class AudioSystem {
  readonly ctx: AudioContext;
  private master: GainNode;
  readonly sfxBus: GainNode;
  readonly musicBus: GainNode;
  private banks: AudioBank[] = [];
  private music: { src: AudioBufferSourceNode; gain: GainNode; name: string } | null = null;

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
      p = AudioBank.load(this.ctx, base, name).then((bank) => {
        this.banks.push(bank);
        const pm = this.pendingMusic;
        if (pm && bank.has(pm.clip)) this.playMusic(pm.clip, pm.volume, pm.fadeIn);
        return bank;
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
    src.connect(g).connect(this.sfxBus);
    src.start();
    return { stop: () => { try { src.stop(); } catch { /* already stopped */ } } };
  }

  playMusic(clip: string, volume = 1, fadeIn = 0.5) {
    if (this.music?.name === clip) return;
    this.stopMusic(0.5);
    const buf = this.find(clip);
    if (!buf) {
      this.pendingMusic = { clip, volume, fadeIn };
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
