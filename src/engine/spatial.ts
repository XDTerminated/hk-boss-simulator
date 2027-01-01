// Unity AudioSource 3D spatialisation (FMOD under Unity 6), as pure math so it can be tested headless.
// The pan law was measured by running the game's own FMOD offline.

/** AnimationCurve key: [time, value, inSlope, outSlope] (non-weighted; no HK audio curve uses weights). */
export type CurveKey = readonly [number, number, number, number];
export type Curve = readonly CurveKey[];

export enum Rolloff {
  Logarithmic = 0,
  Linear = 1,
  Custom = 2,
}

/** The serialized AudioSource fields that shape 3D playback (plus its default volume/pitch). */
export interface AudioSourceSpec {
  /** Where the values come from (prefab / scene path). */
  readonly name: string;
  readonly volume: number;
  readonly pitch: number;
  /** panLevelCustomCurve: spatialBlend over distance / maxDistance (one key = constant). */
  readonly spatialBlend: Curve;
  readonly rolloffMode: Rolloff;
  readonly minDistance: number;
  readonly maxDistance: number;
  /** rolloffCustomCurve, evaluated at distance / maxDistance (Custom mode only). */
  readonly rolloff: Curve;
  /** spreadCustomCurve (degrees). */
  readonly spread: Curve;
  readonly dopplerLevel: number;
  /** Pan2D (panStereo). */
  readonly panStereo: number;
  /** OutputAudioMixerGroup (null: straight to the output, past every mixer). */
  readonly group: string | null;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** AudioManager (globalgamemanagers): Doppler Factor 1, Rolloff Scale 1. FMOD's speed of sound is 340 units/s. */
export const DOPPLER_FACTOR = 1;
export const SPEED_OF_SOUND = 340;

/** Unity AnimationCurve.Evaluate: cubic Hermite between keys, clamped outside (m_Pre/PostInfinity = 2, clamp). */
export function evalCurve(c: Curve, t: number): number {
  const n = c.length;
  if (n === 0) return 0;
  if (n === 1 || t <= c[0][0]) return c[0][1];
  const last = c[n - 1];
  if (t >= last[0]) return last[1];
  let i = 0;
  while (i < n - 2 && t >= c[i + 1][0]) i++;
  const k0 = c[i], k1 = c[i + 1];
  const dx = k1[0] - k0[0];
  if (!(dx > 0)) return k0[1];
  if (!Number.isFinite(k0[3]) || !Number.isFinite(k1[2])) return k0[1]; // stepped tangent
  const u = (t - k0[0]) / dx;
  const u2 = u * u, u3 = u2 * u;
  const m0 = k0[3] * dx, m1 = k1[2] * dx;
  return (2 * u3 - 3 * u2 + 1) * k0[1] + (u3 - 2 * u2 + u) * m0 + (u3 - u2) * m1 + (-2 * u3 + 3 * u2) * k1[1];
}

/** True when the curve is a single constant. */
export function curveConstant(c: Curve): number | null {
  if (c.length === 0) return 0;
  return c.every((k) => k[1] === c[0][1]) ? c[0][1] : null;
}

/**
 * Distance attenuation (0..1). Unity: the distance stops counting at maxDistance; Logarithmic is
 * minDistance / distance past minDistance (Rolloff Scale 1), Linear falls from 1 at minDistance to 0 at maxDistance,
 * Custom evaluates the rolloff curve at distance / maxDistance.
 */
export function rolloffGain(s: AudioSourceSpec, distance: number): number {
  const max = s.maxDistance, min = s.minDistance;
  const d = Math.min(distance, max);
  let g = 1;
  switch (s.rolloffMode) {
    case Rolloff.Logarithmic:
      g = d > min && min > 0 ? min / d : 1;
      break;
    case Rolloff.Linear:
      g = max > min ? (max - d) / (max - min) : 1;
      break;
    case Rolloff.Custom:
      g = max > 0 ? evalCurve(s.rolloff, d / max) : 1;
      break;
  }
  return g < 0 ? 0 : g > 1 ? 1 : g;
}

/**
 * FMOD's stereo pan (measured with the game's own FMOD): sin α = (dx / distance) / √2 with the full 3D distance, and
 * L = cos(45° + α), R = sin(45° + α). Centred = 0.7071 per channel, the level a mono clip has on its 2D path.
 */
export function panGains(dx: number, distance: number): [number, number] {
  const a = Math.PI / 4 + (distance > 0 ? Math.asin(dx / distance / Math.SQRT2) : 0);
  return [Math.cos(a), Math.sin(a)];
}

export interface SpatialResult {
  distance: number;
  blend: number;
  /** Rolloff gain before the spatialBlend mix. */
  attenuation: number;
  /** Gain of the untouched (2D) signal path. */
  gain2D: number;
  /** Left / right gains of the 3D path, per clip channel (FMOD sums a stereo clip's channels). */
  gainL: number;
  gainR: number;
  /** Equivalent StereoPannerNode settings for the 3D path: overall gain and pan (-1..1, constant power). */
  gain3D: number;
  pan3D: number;
}

/**
 * Gains for one source/listener pair. The listener is the main camera (tk2dCamera, rotation identity: x right, y up,
 * looking down +z). spatialBlend b mixes the 2D and 3D paths and scales the attenuation the way FMOD's 3D level does:
 * total = lerp(1, rolloff, b), 2D share (1 - b), 3D share b.
 */
export function spatialize(s: AudioSourceSpec, src: Vec3, listener: Vec3, out?: SpatialResult): SpatialResult {
  const r = out ?? { distance: 0, blend: 0, attenuation: 1, gain2D: 1, gainL: 0, gainR: 0, gain3D: 0, pan3D: 0 };
  const dx = src.x - listener.x, dy = src.y - listener.y, dz = src.z - listener.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const t = s.maxDistance > 0 ? Math.min(d, s.maxDistance) / s.maxDistance : 0;
  let b = evalCurve(s.spatialBlend, t);
  b = b < 0 ? 0 : b > 1 ? 1 : b;
  const att = rolloffGain(s, d);
  const total = 1 + (att - 1) * b;
  r.distance = d;
  r.blend = b;
  r.attenuation = att;
  r.gain2D = total * (1 - b);
  // (every AudioSource used here has spread 0)
  const [gl, gr] = panGains(dx, d);
  const g3 = total * b;
  r.gainL = g3 * gl;
  r.gainR = g3 * gr;
  // StereoPannerNode (mono input): L = g cos(x π/2), R = g sin(x π/2), x = (pan + 1) / 2
  const p = Math.hypot(r.gainL, r.gainR);
  r.gain3D = p;
  r.pan3D = p > 0 ? (Math.atan2(r.gainR, r.gainL) / (Math.PI / 2)) * 2 - 1 : 0;
  return r;
}

/**
 * Doppler pitch factor (FMOD): (c + v_listener·u) / (c + v_source·u) with u the unit vector listener → source and
 * velocities scaled by dopplerLevel × Doppler Factor × spatialBlend. Clamped to [0.5, 2].
 */
export function dopplerFactor(level: number, src: Vec3, srcVel: Vec3, listener: Vec3, listenerVel: Vec3): number {
  if (!(level > 0)) return 1;
  const dx = src.x - listener.x, dy = src.y - listener.y, dz = src.z - listener.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d < 1e-6) return 1;
  const k = level / d;
  const vl = (listenerVel.x * dx + listenerVel.y * dy + listenerVel.z * dz) * k;
  const vs = (srcVel.x * dx + srcVel.y * dy + srcVel.z * dz) * k;
  const f = (SPEED_OF_SOUND + vl) / Math.max(1e-3, SPEED_OF_SOUND + vs);
  return f < 0.5 ? 0.5 : f > 2 ? 2 : f;
}
