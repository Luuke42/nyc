import type { HandSide, HeroPhysicsState, LightingState, TraversalState } from '../types';

interface WindowWithWebkitAudio extends Window {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

const MASTER_VOLUME = 0.85;
const MUSIC_BUS_VOLUME = 0.42;
const MUSIC_CALM_URL = './audio/blood_cultures_calm.mp3';
const MUSIC_SWING_URL = './audio/blood_cultures_swing.mp3';
const MUSIC_ATTACK_TAU_S = 1.1;
const MUSIC_RELEASE_TAU_S = 3.8;
const MUSIC_START_OFFSET_S = 0.05;
const MUSIC_FADE_IN_S = 0.8;

const WIND_MIN_FREQ = 180;
const WIND_MAX_FREQ = 1400;
const DIVE_ROAR_BASE_FREQ = 60;

const FOOTSTEP_MIN_GAP_S = 0.055;
const LANDING_MIN_GAP_S = 0.09;
const WEB_SHOOT_MIN_GAP_S = 0.04;
const DIVE_PULLOUT_COOLDOWN_S = 0.85;
const PUNCH_IMPACT_MIN_GAP_S = 0.022;
const WEB_SHOT_IMPACT_MIN_GAP_S = 0.028;
const WEB_COCOON_MIN_GAP_S = 0.06;
const SPIDER_SENSE_COOLDOWN_S = 0.58;
const PERFECT_DODGE_MIN_GAP_S = 0.11;
const ENEMY_BLASTER_MIN_GAP_S = 0.03;
const ENCOUNTER_CLEARED_MIN_GAP_S = 0.6;

const SPIDER_SENSE_PARTIALS: readonly (readonly [number, number])[] = [
  [987.77, 0.058],  // B5 warm anchor
  [1318.51, 0.054], // E6 crystalline shimmer
  [1326.8, 0.036],  // +8.3 Hz detuned twin -> neural tingle pulse
];

const PERFECT_DODGE_PINGS: readonly (readonly [number, number, number, number])[] = [
  [1318.51, 0.014, 0.31, 0.095], // E6 primary ping
  [1975.53, 0.034, 0.33, 0.066], // B6 luminous fifth
  [2637.02, 0.042, 0.18, 0.024], // E7 brief crystalline sparkle
];

const ENCOUNTER_CLEARED_VOICES: readonly (readonly [number, OscillatorType, number, number, number])[] = [
  [329.63, 'triangle', 0.0, 1.48, 0.082],   // E4 warm root
  [493.88, 'sine', 0.055, 1.42, 0.074],     // B4 heroic fifth
  [659.25, 'sine', 0.11, 1.38, 0.068],      // E5 bell core
  [830.61, 'sine', 0.175, 1.35, 0.058],     // G#5 luminous major third
  [987.77, 'sine', 0.24, 1.28, 0.046],      // B5 shimmering crown
  [1318.51, 'sine', 0.26, 0.85, 0.022],     // E6 delicate bell overtone
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function safeSetTarget(
  param: AudioParam,
  value: number,
  startTime: number,
  timeConstant: number
): void {
  if (!Number.isFinite(value) || !Number.isFinite(startTime)) return;
  param.setTargetAtTime(value, startTime, Math.max(0.002, timeConstant));
}

/**
 * Equal-power crossfade over the tail into the head of a mono noise array
 * so looping AudioBufferSourceNodes never click at wraparound.
 */
function makeSeamlessLoop(data: Float32Array): void {
  const len = data.length;
  const fadeLen = Math.min(Math.floor(len * 0.06), 4096);
  if (fadeLen < 16) return;
  for (let i = 0; i < fadeLen; i++) {
    const t = i / fadeLen;
    const fadeIn = Math.sin(t * Math.PI * 0.5);
    const fadeOut = Math.cos(t * Math.PI * 0.5);
    const tailIdx = len - fadeLen + i;
    data[i] = data[i] * fadeIn + data[tailIdx] * fadeOut;
  }
  // Smooth final samples into sample 0
  const tailFade = Math.min(256, fadeLen);
  for (let i = 0; i < tailFade; i++) {
    const t = i / tailFade;
    const idx = len - tailFade + i;
    data[idx] = lerp(data[idx], data[i], t);
  }
}

/** Deterministic fast PRNG (Mulberry32) for consistent, rich noise buffers without Math.random overhead. */
function createSeededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createWhiteNoiseBuffer(ctx: AudioContext, durationSec: number, seed: number): AudioBuffer {
  const length = Math.max(256, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const rand = createSeededRandom(seed);
  for (let i = 0; i < length; i++) {
    data[i] = rand() * 2 - 1;
  }
  makeSeamlessLoop(data);
  return buffer;
}

/** Paul Kellet 7-pole pink noise approximation (-3 dB/octave), normalized and seamlessly looped. */
function createPinkNoiseBuffer(ctx: AudioContext, durationSec: number, seed: number): AudioBuffer {
  const length = Math.max(256, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const rand = createSeededRandom(seed);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  let peak = 0.001;

  for (let i = 0; i < length; i++) {
    const white = rand() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const sample = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    data[i] = sample;
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
  }

  const invPeak = 0.88 / peak;
  for (let i = 0; i < length; i++) {
    data[i] *= invPeak;
  }
  makeSeamlessLoop(data);
  return buffer;
}

/** Leaky-integrated brown noise (-6 dB/octave) for warm traffic rumble & sub-bass dive roar. */
function createBrownNoiseBuffer(ctx: AudioContext, durationSec: number, seed: number): AudioBuffer {
  const length = Math.max(256, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const rand = createSeededRandom(seed);

  let last = 0;
  let peak = 0.001;
  for (let i = 0; i < length; i++) {
    const white = rand() * 2 - 1;
    last = (last + 0.028 * white) * 0.985;
    data[i] = last;
    const abs = Math.abs(last);
    if (abs > peak) peak = abs;
  }

  const invPeak = 0.9 / peak;
  for (let i = 0; i < length; i++) {
    data[i] *= invPeak;
  }
  makeSeamlessLoop(data);
  return buffer;
}

function createStereoOutput(
  ctx: AudioContext,
  pan: number,
  destination: AudioNode
): { input: AudioNode; panner: StereoPannerNode | null } {
  if (typeof ctx.createStereoPanner === 'function') {
    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    panner.connect(destination);
    return { input: panner, panner };
  }
  const fallback = ctx.createGain();
  fallback.connect(destination);
  return { input: fallback, panner: null };
}

/**
 * Hybrid Web Audio API Soundscape, Adaptive Vertical Soundtrack & SFX Engine
 * for Super Hero New York.
 *
 * Combines 100% procedural stereo wind rush, sub-bass dive aerodynamics, Manhattan
 * altitude-attenuated city ambience with distant taxi honks & NYPD sirens,
 * wet-night rain bed, iconic wrist web-shooter THWIPs, high-G silk tension
 * shimmer, dive pullout whooshes, web-zip snaps, point-launch catapults,
 * 3-point superhero landings, and distinct ground/wall-run footsteps with a
 * beat-locked dual-layer adaptive Blood Cultures-inspired instrumental soundtrack
 * (Calm <-> Swing equal-power vertical crossfade).
 *
 * Graceful silent fallback if offline/headless and zero per-frame allocations in `update()`.
 */
export class SoundEngine {
  muted: boolean = false;
  musicEnabled: boolean = true;

  private ctx: AudioContext | null = null;
  private disposed: boolean = false;
  private initialized: boolean = false;
  private appliedMuted: boolean = false;
  private appliedMusicEnabled: boolean = true;

  // Master & Sub-buses
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private sfxBus: GainNode | null = null;

  // Adaptive Vertical Soundtrack nodes (beat-locked Calm <-> Swing layers)
  private musicBusGain: GainNode | null = null;
  private musicCalmGain: GainNode | null = null;
  private musicSwingGain: GainNode | null = null;
  private musicCalmSrc: AudioBufferSourceNode | null = null;
  private musicSwingSrc: AudioBufferSourceNode | null = null;
  private musicLoadStarted: boolean = false;
  private musicStarted: boolean = false;
  private musicAbortController: AbortController | null = null;
  private musicIntensity: number = 0;

  // Pre-baked procedural noise buffers (created once on unlock)
  private whiteNoiseBuf: AudioBuffer | null = null;
  private pinkNoiseBufL: AudioBuffer | null = null;
  private pinkNoiseBufR: AudioBuffer | null = null;
  private brownNoiseBuf: AudioBuffer | null = null;

  // Continuous nodes — Dynamic Stereo Wind Rush
  private windSrcL: AudioBufferSourceNode | null = null;
  private windSrcR: AudioBufferSourceNode | null = null;
  private windBpL: BiquadFilterNode | null = null;
  private windBpR: BiquadFilterNode | null = null;
  private windGainL: GainNode | null = null;
  private windGainR: GainNode | null = null;
  private windPanL: StereoPannerNode | null = null;
  private windPanR: StereoPannerNode | null = null;

  // Continuous nodes — Sub-Bass Dive Roar (60Hz LP)
  private diveSrc: AudioBufferSourceNode | null = null;
  private diveLp: BiquadFilterNode | null = null;
  private diveGain: GainNode | null = null;

  // Continuous nodes — Silk Cable Tension Shimmer
  private silkNoiseSrc: AudioBufferSourceNode | null = null;
  private silkBp1: BiquadFilterNode | null = null;
  private silkBp2: BiquadFilterNode | null = null;
  private silkOsc: OscillatorNode | null = null;
  private silkOscGain: GainNode | null = null;
  private silkNoiseGain: GainNode | null = null;
  private silkMasterGain: GainNode | null = null;
  private silkPanner: StereoPannerNode | null = null;

  // Continuous nodes — Manhattan City Ambience Bed
  private citySrc: AudioBufferSourceNode | null = null;
  private cityLp: BiquadFilterNode | null = null;
  private cityWarmth: BiquadFilterNode | null = null;
  private cityGain: GainNode | null = null;

  // Continuous nodes — Rain / Wet Avenue Shimmer Bed
  private rainSrc: AudioBufferSourceNode | null = null;
  private rainBp: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  // Scalar runtime trackers (zero heap allocations in update)
  private elapsedTime: number = 0;
  private prevState: TraversalState = 'grounded';
  private peakDiveEnergy: number = 0;
  private divePulloutCooldown: number = 0;
  private honkTimer: number = 7.5;
  private sirenTimer: number = 19.0;
  private stepParity: number = 1;

  // Rate-limit timestamps (AudioContext seconds)
  private lastFootstepTime: number = -10;
  private lastLandingTime: number = -10;
  private lastWebShootTime: number = -10;
  private lastPunchImpactTime: number = -10;
  private lastWebShotImpactTime: number = -10;
  private lastWebCocoonTime: number = -10;
  private lastSpiderSenseTime: number = -10;
  private lastPerfectDodgeTime: number = -10;
  private lastEnemyBlasterTime: number = -10;
  private lastEncounterClearedTime: number = -10;

  constructor() {
    this.muted = false;
  }

  /**
   * Lazily initializes and resumes the Web Audio graph on the first user interaction.
   * Safe no-op in headless environments or browsers lacking Web Audio hardware.
   */
  unlock(): void {
    if (this.disposed) return;
    if (typeof window === 'undefined') return;

    if (!this.ctx) {
      this.initAudio();
    }

    if (this.ctx) {
      const state = this.ctx.state as AudioContextState | 'interrupted';
      if (state === 'suspended' || state === 'interrupted') {
        try {
          const res = this.ctx.resume();
          if (res && typeof res.catch === 'function') {
            res.catch(() => {
              // Ignore autoplay restriction rejection until next user gesture
            });
          }
        } catch {
          // Ignore resume failure in headless environments
        }
      }

      if (this.initialized && !this.musicLoadStarted) {
        this.musicLoadStarted = true;
        void this.loadAndStartAdaptiveMusic(this.ctx);
      }
    }
  }

  private initAudio(): void {
    const win = window as WindowWithWebkitAudio;
    const AudioCtxCtor =
      (typeof AudioContext !== 'undefined' ? AudioContext : undefined) ??
      win.AudioContext ??
      win.webkitAudioContext;
    if (typeof AudioCtxCtor !== 'function') return;

    let createdCtx: AudioContext;
    try {
      createdCtx = new AudioCtxCtor({ latencyHint: 'interactive' });
    } catch {
      this.ctx = null;
      return;
    }

    this.ctx = createdCtx;
    try {
      this.buildAudioGraph(createdCtx);
      this.initialized = true;
    } catch {
      this.teardownGraph();
      this.ctx = null;
      this.initialized = false;
      if (createdCtx.state !== 'closed' && typeof createdCtx.close === 'function') {
        try {
          const closeRes = createdCtx.close();
          if (closeRes && typeof closeRes.catch === 'function') {
            closeRes.catch(() => {
              // Ignore close rejection during failed graph init rollback
            });
          }
        } catch {
          // Ignore synchronous close error during rollback
        }
      }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    this.applyMuteState();
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = Boolean(enabled);
    this.applyMusicEnableState();
  }

  getMusicIntensity(): number {
    return this.musicIntensity;
  }

  /**
   * Iconic wrist web-shooter THWIP!
   * Crisp 90ms high-passed pneumatic burst + pitch-swept resonant zip + wrist trigger click.
   */
  playWebShoot(side: HandSide): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    if (now - this.lastWebShootTime < WEB_SHOOT_MIN_GAP_S) return;
    this.lastWebShootTime = now;

    const pan = side === 'left' ? -0.45 : 0.45;
    const pitchJitter = 0.96 + Math.random() * 0.08;
    const voiceOut = createStereoOutput(ctx, pan, this.sfxBus).input;

    // Layer 1: Crisp 90ms high-passed pressurized nozzle burst ("THW-")
    const burstSrc = ctx.createBufferSource();
    burstSrc.buffer = this.whiteNoiseBuf;
    const burstHp = ctx.createBiquadFilter();
    burstHp.type = 'highpass';
    burstHp.Q.value = 1.4;
    burstHp.frequency.setValueAtTime(1650 * pitchJitter, now);
    burstHp.frequency.exponentialRampToValueAtTime(4400 * pitchJitter, now + 0.09);

    const burstGain = ctx.createGain();
    burstGain.gain.setValueAtTime(0.0001, now);
    burstGain.gain.linearRampToValueAtTime(0.36, now + 0.004);
    burstGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.09);
    burstGain.gain.linearRampToValueAtTime(0, now + 0.096);

    burstSrc.connect(burstHp);
    burstHp.connect(burstGain);
    burstGain.connect(voiceOut);
    const burstOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - 0.15);
    burstSrc.start(now, burstOffset, 0.1);
    burstSrc.onended = () => {
      burstHp.disconnect();
      burstGain.disconnect();
    };

    // Layer 2: Pitch-swept resonant silk-whip zip ("-WIP!")
    const zipSrc = ctx.createBufferSource();
    zipSrc.buffer = this.whiteNoiseBuf;
    const zipBp = ctx.createBiquadFilter();
    zipBp.type = 'bandpass';
    zipBp.Q.value = 7.2;
    zipBp.frequency.setValueAtTime(520 * pitchJitter, now);
    zipBp.frequency.exponentialRampToValueAtTime(3250 * pitchJitter, now + 0.055);
    zipBp.frequency.exponentialRampToValueAtTime(1950 * pitchJitter, now + 0.115);

    const zipGain = ctx.createGain();
    zipGain.gain.setValueAtTime(0.0001, now);
    zipGain.gain.linearRampToValueAtTime(0.46, now + 0.008);
    zipGain.gain.exponentialRampToValueAtTime(0.001, now + 0.115);
    zipGain.gain.linearRampToValueAtTime(0, now + 0.125);

    zipSrc.connect(zipBp);
    zipBp.connect(zipGain);
    zipGain.connect(voiceOut);
    const zipOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - 0.18);
    zipSrc.start(now, zipOffset, 0.13);
    zipSrc.onended = () => {
      zipBp.disconnect();
      zipGain.disconnect();
      voiceOut.disconnect();
    };

    // Layer 3: Tight resonant whip core harmonic
    const whipOsc = ctx.createOscillator();
    whipOsc.type = 'triangle';
    whipOsc.frequency.setValueAtTime(240 * pitchJitter, now);
    whipOsc.frequency.exponentialRampToValueAtTime(1420 * pitchJitter, now + 0.042);
    whipOsc.frequency.exponentialRampToValueAtTime(640 * pitchJitter, now + 0.09);

    const whipGain = ctx.createGain();
    whipGain.gain.setValueAtTime(0.0001, now);
    whipGain.gain.linearRampToValueAtTime(0.16, now + 0.005);
    whipGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.088);
    whipGain.gain.linearRampToValueAtTime(0, now + 0.095);

    whipOsc.connect(whipGain);
    whipGain.connect(voiceOut);
    whipOsc.start(now);
    whipOsc.stop(now + 0.1);
    whipOsc.onended = () => {
      whipGain.disconnect();
    };

    // Layer 4: Crisp mechanical wrist-valve micro-click
    const clickOsc = ctx.createOscillator();
    clickOsc.type = 'square';
    clickOsc.frequency.setValueAtTime(3600 * pitchJitter, now);
    clickOsc.frequency.exponentialRampToValueAtTime(1100 * pitchJitter, now + 0.012);

    const clickBp = ctx.createBiquadFilter();
    clickBp.type = 'bandpass';
    clickBp.frequency.value = 2800 * pitchJitter;
    clickBp.Q.value = 3.0;

    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.11, now);
    clickGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.014);
    clickGain.gain.linearRampToValueAtTime(0, now + 0.018);

    clickOsc.connect(clickBp);
    clickBp.connect(clickGain);
    clickGain.connect(voiceOut);
    clickOsc.start(now);
    clickOsc.stop(now + 0.02);
    clickOsc.onended = () => {
      clickBp.disconnect();
      clickGain.disconnect();
    };
  }

  /**
   * Elastic silk release snap + upward momentum air crest whoosh.
   * Accepts normalized `0..1` boost or raw speed boost (`> 1.5`) gracefully.
   */
  playWebRelease(boost: number): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufL) return;

    const now = ctx.currentTime;
    const boostNorm =
      boost > 1.5 ? clamp(boost / 18, 0, 1) : clamp(boost, 0, 1);

    // Elastic uncoupling twang
    const snapOsc = ctx.createOscillator();
    snapOsc.type = 'sine';
    snapOsc.frequency.setValueAtTime(720 + boostNorm * 320, now);
    snapOsc.frequency.exponentialRampToValueAtTime(210, now + 0.075);

    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.linearRampToValueAtTime(0.075 + boostNorm * 0.075, now + 0.006);
    snapGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.08);
    snapGain.gain.linearRampToValueAtTime(0, now + 0.088);

    snapOsc.connect(snapGain);
    snapGain.connect(this.sfxBus);
    snapOsc.start(now);
    snapOsc.stop(now + 0.092);
    snapOsc.onended = () => {
      snapGain.disconnect();
    };

    // Momentum release air-crest whoosh
    const dur = 0.19 + boostNorm * 0.15;
    const whooshSrc = ctx.createBufferSource();
    whooshSrc.buffer = this.pinkNoiseBufL;

    const whooshBp = ctx.createBiquadFilter();
    whooshBp.type = 'bandpass';
    whooshBp.Q.value = 1.6 + boostNorm * 0.8;
    whooshBp.frequency.setValueAtTime(310 + boostNorm * 120, now);
    whooshBp.frequency.exponentialRampToValueAtTime(1150 + boostNorm * 780, now + dur * 0.45);
    whooshBp.frequency.exponentialRampToValueAtTime(420, now + dur);

    const whooshGain = ctx.createGain();
    const peakGain = 0.07 + boostNorm * 0.19;
    whooshGain.gain.setValueAtTime(0.0001, now);
    whooshGain.gain.linearRampToValueAtTime(peakGain, now + dur * 0.28);
    whooshGain.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    whooshGain.gain.linearRampToValueAtTime(0, now + dur + 0.015);

    whooshSrc.connect(whooshBp);
    whooshBp.connect(whooshGain);
    whooshGain.connect(this.sfxBus);
    const offset = Math.random() * Math.max(0.01, this.pinkNoiseBufL.duration - dur - 0.05);
    whooshSrc.start(now, offset, dur + 0.02);
    whooshSrc.onended = () => {
      whooshGain.disconnect();
    };
  }

  /**
   * High-tension Web-Zip snap: rapid dual-strand THWIP + elastic kinetic slingshot air-rip.
   */
  playWebZip(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf || !this.pinkNoiseBufR) return;

    const now = ctx.currentTime;
    const jitter = 0.96 + Math.random() * 0.08;

    // Stage 1: Crisp pressurized dual-strand snap
    const snapSrc = ctx.createBufferSource();
    snapSrc.buffer = this.whiteNoiseBuf;
    const snapHp = ctx.createBiquadFilter();
    snapHp.type = 'highpass';
    snapHp.frequency.setValueAtTime(1900 * jitter, now);
    snapHp.frequency.exponentialRampToValueAtTime(4600 * jitter, now + 0.06);

    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.linearRampToValueAtTime(0.32, now + 0.004);
    snapGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.065);
    snapGain.gain.linearRampToValueAtTime(0, now + 0.072);

    snapSrc.connect(snapHp);
    snapHp.connect(snapGain);
    snapGain.connect(this.sfxBus);
    snapSrc.start(now, Math.random() * 0.5, 0.08);
    snapSrc.onended = () => {
      snapGain.disconnect();
    };

    // Stage 2: Elastic recoil pull & low-mid kinetic tug
    const tugStart = now + 0.024;
    const tugOsc = ctx.createOscillator();
    tugOsc.type = 'triangle';
    tugOsc.frequency.setValueAtTime(160 * jitter, tugStart);
    tugOsc.frequency.exponentialRampToValueAtTime(880 * jitter, tugStart + 0.045);
    tugOsc.frequency.exponentialRampToValueAtTime(115 * jitter, tugStart + 0.14);

    const tugGain = ctx.createGain();
    tugGain.gain.setValueAtTime(0.0001, tugStart);
    tugGain.gain.linearRampToValueAtTime(0.24, tugStart + 0.014);
    tugGain.gain.exponentialRampToValueAtTime(0.0008, tugStart + 0.145);
    tugGain.gain.linearRampToValueAtTime(0, tugStart + 0.155);

    tugOsc.connect(tugGain);
    tugGain.connect(this.sfxBus);
    tugOsc.start(tugStart);
    tugOsc.stop(tugStart + 0.16);
    tugOsc.onended = () => {
      tugGain.disconnect();
    };

    // Stage 3: Forward zip air-rip whoosh
    const ripSrc = ctx.createBufferSource();
    ripSrc.buffer = this.pinkNoiseBufR;
    const ripBp = ctx.createBiquadFilter();
    ripBp.type = 'bandpass';
    ripBp.Q.value = 2.4;
    ripBp.frequency.setValueAtTime(340, tugStart);
    ripBp.frequency.exponentialRampToValueAtTime(1750, tugStart + 0.085);
    ripBp.frequency.exponentialRampToValueAtTime(520, tugStart + 0.21);

    const ripGain = ctx.createGain();
    ripGain.gain.setValueAtTime(0.0001, tugStart);
    ripGain.gain.linearRampToValueAtTime(0.28, tugStart + 0.035);
    ripGain.gain.exponentialRampToValueAtTime(0.0008, tugStart + 0.215);
    ripGain.gain.linearRampToValueAtTime(0, tugStart + 0.23);

    ripSrc.connect(ripBp);
    ripBp.connect(ripGain);
    ripGain.connect(this.sfxBus);
    ripSrc.start(tugStart, Math.random() * 1.5, 0.24);
    ripSrc.onended = () => {
      ripGain.disconnect();
    };
  }

  /**
   * Rooftop / spire Point-Launch catapult: twin-strand tension surge, punchy spring-off
   * thump, and soaring upward wind burst.
   */
  playPointLaunch(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufL || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;

    // 1. Twin-web tension rise
    const whipOsc = ctx.createOscillator();
    whipOsc.type = 'sawtooth';
    whipOsc.frequency.setValueAtTime(380, now);
    whipOsc.frequency.exponentialRampToValueAtTime(1650, now + 0.085);

    const whipBp = ctx.createBiquadFilter();
    whipBp.type = 'bandpass';
    whipBp.frequency.setValueAtTime(900, now);
    whipBp.frequency.exponentialRampToValueAtTime(2600, now + 0.085);
    whipBp.Q.value = 3.2;

    const whipGain = ctx.createGain();
    whipGain.gain.setValueAtTime(0.0001, now);
    whipGain.gain.linearRampToValueAtTime(0.16, now + 0.015);
    whipGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.095);
    whipGain.gain.linearRampToValueAtTime(0, now + 0.105);

    whipOsc.connect(whipBp);
    whipBp.connect(whipGain);
    whipGain.connect(this.sfxBus);
    whipOsc.start(now);
    whipOsc.stop(now + 0.11);
    whipOsc.onended = () => {
      whipGain.disconnect();
    };

    // 2. Superhuman catapult impulse thump
    const popStart = now + 0.045;
    const thumpOsc = ctx.createOscillator();
    thumpOsc.type = 'sine';
    thumpOsc.frequency.setValueAtTime(175, popStart);
    thumpOsc.frequency.exponentialRampToValueAtTime(52, popStart + 0.13);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, popStart);
    thumpGain.gain.linearRampToValueAtTime(0.36, popStart + 0.008);
    thumpGain.gain.exponentialRampToValueAtTime(0.0008, popStart + 0.14);
    thumpGain.gain.linearRampToValueAtTime(0, popStart + 0.155);

    thumpOsc.connect(thumpGain);
    thumpGain.connect(this.sfxBus);
    thumpOsc.start(popStart);
    thumpOsc.stop(popStart + 0.16);
    thumpOsc.onended = () => {
      thumpGain.disconnect();
    };

    // 3. Crisp elastic snap transient
    const snapSrc = ctx.createBufferSource();
    snapSrc.buffer = this.whiteNoiseBuf;
    const snapBp = ctx.createBiquadFilter();
    snapBp.type = 'bandpass';
    snapBp.frequency.value = 2500;
    snapBp.Q.value = 2.6;

    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, popStart);
    snapGain.gain.linearRampToValueAtTime(0.24, popStart + 0.004);
    snapGain.gain.exponentialRampToValueAtTime(0.0008, popStart + 0.048);
    snapGain.gain.linearRampToValueAtTime(0, popStart + 0.055);

    snapSrc.connect(snapBp);
    snapBp.connect(snapGain);
    snapGain.connect(this.sfxBus);
    snapSrc.start(popStart, Math.random() * 0.6, 0.06);
    snapSrc.onended = () => {
      snapGain.disconnect();
    };

    // 4. Soaring upward air burst
    const airSrc = ctx.createBufferSource();
    airSrc.buffer = this.pinkNoiseBufL;
    const airBp = ctx.createBiquadFilter();
    airBp.type = 'bandpass';
    airBp.Q.value = 1.9;
    airBp.frequency.setValueAtTime(280, popStart);
    airBp.frequency.exponentialRampToValueAtTime(1920, popStart + 0.14);
    airBp.frequency.exponentialRampToValueAtTime(640, popStart + 0.34);

    const airGain = ctx.createGain();
    airGain.gain.setValueAtTime(0.0001, popStart);
    airGain.gain.linearRampToValueAtTime(0.32, popStart + 0.05);
    airGain.gain.exponentialRampToValueAtTime(0.0008, popStart + 0.34);
    airGain.gain.linearRampToValueAtTime(0, popStart + 0.36);

    airSrc.connect(airBp);
    airBp.connect(airGain);
    airGain.connect(this.sfxBus);
    airSrc.start(popStart, Math.random() * 1.8, 0.37);
    airSrc.onended = () => {
      airGain.disconnect();
    };
  }

  /**
   * Superhero 3-point landing sub-thud + concrete/asphalt impact weight,
   * dynamically scaled by `impactSpeed` (m/s).
   */
  playLanding(impactSpeed: number): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.brownNoiseBuf || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    if (now - this.lastLandingTime < LANDING_MIN_GAP_S) return;
    this.lastLandingTime = now;

    const speed = Math.max(0, Number.isFinite(impactSpeed) ? impactSpeed : 0);
    const intensity = clamp((speed - 1.5) / 26, 0.12, 1.0);
    const isHeavySlam = speed >= 13.0;

    // 1. Sub-bass chest thud
    const subDur = 0.11 + intensity * 0.18;
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(112 + intensity * 24, now);
    subOsc.frequency.exponentialRampToValueAtTime(34 + (1 - intensity) * 14, now + subDur);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.16 + intensity * 0.48, now + 0.006);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + subDur);
    subGain.gain.linearRampToValueAtTime(0, now + subDur + 0.015);

    subOsc.connect(subGain);
    subGain.connect(this.sfxBus);
    subOsc.start(now);
    subOsc.stop(now + subDur + 0.02);
    subOsc.onended = () => {
      subGain.disconnect();
    };

    // 2. Low-mid concrete body punch
    const bodyDur = 0.08 + intensity * 0.11;
    const bodySrc = ctx.createBufferSource();
    bodySrc.buffer = this.brownNoiseBuf;
    const bodyLp = ctx.createBiquadFilter();
    bodyLp.type = 'lowpass';
    bodyLp.frequency.setValueAtTime(320 + intensity * 380, now);
    bodyLp.frequency.exponentialRampToValueAtTime(95, now + bodyDur);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.0001, now);
    bodyGain.gain.linearRampToValueAtTime(0.15 + intensity * 0.34, now + 0.005);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + bodyDur);
    bodyGain.gain.linearRampToValueAtTime(0, now + bodyDur + 0.012);

    bodySrc.connect(bodyLp);
    bodyLp.connect(bodyGain);
    bodyGain.connect(this.sfxBus);
    bodySrc.start(now, Math.random() * 1.4, bodyDur + 0.02);
    bodySrc.onended = () => {
      bodyGain.disconnect();
    };

    // 3. Asphalt / masonry grit & scuff transient
    const gritDur = 0.06 + intensity * 0.11;
    const gritSrc = ctx.createBufferSource();
    gritSrc.buffer = this.whiteNoiseBuf;
    const gritBp = ctx.createBiquadFilter();
    gritBp.type = 'bandpass';
    gritBp.frequency.setValueAtTime(1450 - intensity * 420, now);
    gritBp.Q.value = 1.2;

    const gritGain = ctx.createGain();
    gritGain.gain.setValueAtTime(0.0001, now);
    gritGain.gain.linearRampToValueAtTime(0.08 + intensity * 0.2, now + 0.004);
    gritGain.gain.exponentialRampToValueAtTime(0.0008, now + gritDur);
    gritGain.gain.linearRampToValueAtTime(0, now + gritDur + 0.01);

    gritSrc.connect(gritBp);
    gritBp.connect(gritGain);
    gritGain.connect(this.sfxBus);
    gritSrc.start(now, Math.random() * 0.8, gritDur + 0.015);
    gritSrc.onended = () => {
      gritGain.disconnect();
    };

    // 4. Heavy 3-point superhero slam shockwave tail & palm-down crack
    if (isHeavySlam) {
      const slamScale = clamp((speed - 13) / 22, 0.25, 1.0);
      const tailOsc = ctx.createOscillator();
      tailOsc.type = 'triangle';
      tailOsc.frequency.setValueAtTime(68, now + 0.01);
      tailOsc.frequency.exponentialRampToValueAtTime(28, now + 0.34);

      const tailLp = ctx.createBiquadFilter();
      tailLp.type = 'lowpass';
      tailLp.frequency.value = 120;

      const tailGain = ctx.createGain();
      tailGain.gain.setValueAtTime(0.0001, now + 0.01);
      tailGain.gain.linearRampToValueAtTime(0.28 * slamScale, now + 0.025);
      tailGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.34);
      tailGain.gain.linearRampToValueAtTime(0, now + 0.36);

      tailOsc.connect(tailLp);
      tailLp.connect(tailGain);
      tailGain.connect(this.sfxBus);
      tailOsc.start(now + 0.01);
      tailOsc.stop(now + 0.37);
      tailOsc.onended = () => {
        tailGain.disconnect();
      };
    }
  }

  /**
   * Agile ground footsteps (asphalt/rooftop tap) or wall-run footsteps
   * (crisp facade glass/stone grip slap with adhesive tack).
   */
  playFootstep(isWall: boolean): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    if (now - this.lastFootstepTime < FOOTSTEP_MIN_GAP_S) return;
    this.lastFootstepTime = now;

    this.stepParity = -this.stepParity;
    const jitter = 0.91 + Math.random() * 0.18;
    const pan = this.stepParity * (isWall ? 0.22 : 0.12);
    const voiceOut = createStereoOutput(ctx, pan, this.sfxBus).input;

    if (isWall) {
      // Wall-run: hollow architectural glass/facade tap + crisp grip snap
      const tapOsc = ctx.createOscillator();
      tapOsc.type = 'triangle';
      tapOsc.frequency.setValueAtTime(265 * jitter, now);
      tapOsc.frequency.exponentialRampToValueAtTime(145 * jitter, now + 0.036);

      const tapGain = ctx.createGain();
      tapGain.gain.setValueAtTime(0.0001, now);
      tapGain.gain.linearRampToValueAtTime(0.11, now + 0.003);
      tapGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.038);
      tapGain.gain.linearRampToValueAtTime(0, now + 0.044);

      tapOsc.connect(tapGain);
      tapGain.connect(voiceOut);
      tapOsc.start(now);
      tapOsc.stop(now + 0.048);
      tapOsc.onended = () => {
        tapGain.disconnect();
        voiceOut.disconnect();
      };

      // High-mid adhesive grip scuff
      const gripSrc = ctx.createBufferSource();
      gripSrc.buffer = this.whiteNoiseBuf;
      const gripBp = ctx.createBiquadFilter();
      gripBp.type = 'bandpass';
      gripBp.frequency.setValueAtTime(2350 * jitter, now);
      gripBp.frequency.exponentialRampToValueAtTime(3400 * jitter, now + 0.025);
      gripBp.Q.value = 2.8;

      const gripGain = ctx.createGain();
      gripGain.gain.setValueAtTime(0.0001, now);
      gripGain.gain.linearRampToValueAtTime(0.115, now + 0.002);
      gripGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.028);
      gripGain.gain.linearRampToValueAtTime(0, now + 0.034);

      gripSrc.connect(gripBp);
      gripBp.connect(gripGain);
      gripGain.connect(voiceOut);
      gripSrc.start(now, Math.random() * 0.9, 0.038);
      gripSrc.onended = () => {
        gripBp.disconnect();
        gripGain.disconnect();
      };
    } else {
      // Ground / rooftop sprint: crisp sneaker-on-asphalt heel thump + grit scuff
      const heelOsc = ctx.createOscillator();
      heelOsc.type = 'sine';
      heelOsc.frequency.setValueAtTime(132 * jitter, now);
      heelOsc.frequency.exponentialRampToValueAtTime(58 * jitter, now + 0.044);

      const heelGain = ctx.createGain();
      heelGain.gain.setValueAtTime(0.0001, now);
      heelGain.gain.linearRampToValueAtTime(0.145, now + 0.004);
      heelGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.046);
      heelGain.gain.linearRampToValueAtTime(0, now + 0.052);

      heelOsc.connect(heelGain);
      heelGain.connect(voiceOut);
      heelOsc.start(now);
      heelOsc.stop(now + 0.055);
      heelOsc.onended = () => {
        heelGain.disconnect();
        voiceOut.disconnect();
      };

      const scuffSrc = ctx.createBufferSource();
      scuffSrc.buffer = this.whiteNoiseBuf;
      const scuffBp = ctx.createBiquadFilter();
      scuffBp.type = 'bandpass';
      scuffBp.frequency.value = 1480 * jitter;
      scuffBp.Q.value = 1.6;

      const scuffGain = ctx.createGain();
      scuffGain.gain.setValueAtTime(0.0001, now);
      scuffGain.gain.linearRampToValueAtTime(0.075, now + 0.004);
      scuffGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.038);
      scuffGain.gain.linearRampToValueAtTime(0, now + 0.044);

      scuffSrc.connect(scuffBp);
      scuffBp.connect(scuffGain);
      scuffGain.connect(voiceOut);
      scuffSrc.start(now, Math.random() * 0.9, 0.048);
      scuffSrc.onended = () => {
        scuffBp.disconnect();
        scuffGain.disconnect();
      };
    }
  }

  /**
   * Tactile boot-plant impact + adhesive grip resonance when catching a skyscraper
   * facade into a high-speed wall-run.
   */
  playWallAttach(speed: number): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    const energy = clamp((speed - 4) / 22, 0.25, 1.0);
    const jitter = 0.94 + Math.random() * 0.12;

    // 1. Hollow architectural facade contact thump
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime((175 + energy * 55) * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(72 * jitter, now + 0.068);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.linearRampToValueAtTime(0.14 + energy * 0.14, now + 0.005);
    thumpGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.072);
    thumpGain.gain.linearRampToValueAtTime(0, now + 0.08);

    osc.connect(thumpGain);
    thumpGain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.085);
    osc.onended = () => {
      thumpGain.disconnect();
    };

    // 2. Crisp glass/masonry micro-scuff grip bite
    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1900 * jitter, now);
    bp.frequency.exponentialRampToValueAtTime(3200 * jitter, now + 0.055);
    bp.Q.value = 2.2;

    const scuffGain = ctx.createGain();
    scuffGain.gain.setValueAtTime(0.0001, now);
    scuffGain.gain.linearRampToValueAtTime(0.09 + energy * 0.09, now + 0.004);
    scuffGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.06);
    scuffGain.gain.linearRampToValueAtTime(0, now + 0.068);

    src.connect(bp);
    bp.connect(scuffGain);
    scuffGain.connect(this.sfxBus);
    src.start(now, Math.random() * 0.8, 0.072);
    src.onended = () => {
      bp.disconnect();
      scuffGain.disconnect();
    };
  }

  /**
   * Fluid rooftop parapet ledge-vault push-off + upward air slice.
   */
  playWallVault(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufL) return;

    const now = ctx.currentTime;

    // Parapet hand-push spring pop
    const popOsc = ctx.createOscillator();
    popOsc.type = 'sine';
    popOsc.frequency.setValueAtTime(145, now);
    popOsc.frequency.exponentialRampToValueAtTime(64, now + 0.09);

    const popGain = ctx.createGain();
    popGain.gain.setValueAtTime(0.0001, now);
    popGain.gain.linearRampToValueAtTime(0.18, now + 0.006);
    popGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.095);
    popGain.gain.linearRampToValueAtTime(0, now + 0.105);

    popOsc.connect(popGain);
    popGain.connect(this.sfxBus);
    popOsc.start(now);
    popOsc.stop(now + 0.11);
    popOsc.onended = () => {
      popGain.disconnect();
    };

    // Crisp acrobatic flip whoosh
    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBufL;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.8;
    bp.frequency.setValueAtTime(340, now);
    bp.frequency.exponentialRampToValueAtTime(1320, now + 0.12);
    bp.frequency.exponentialRampToValueAtTime(480, now + 0.25);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.25);
    gain.gain.linearRampToValueAtTime(0, now + 0.27);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.sfxBus);
    src.start(now, Math.random() * 1.4, 0.28);
    src.onended = () => {
      bp.disconnect();
      gain.disconnect();
    };
  }

  /**
   * Explosive Spider-Man wall kick-off impulse when jumping away from a facade.
   */
  playWallKick(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufR) return;

    const now = ctx.currentTime;

    const kickOsc = ctx.createOscillator();
    kickOsc.type = 'sine';
    kickOsc.frequency.setValueAtTime(180, now);
    kickOsc.frequency.exponentialRampToValueAtTime(52, now + 0.12);

    const kickGain = ctx.createGain();
    kickGain.gain.setValueAtTime(0.0001, now);
    kickGain.gain.linearRampToValueAtTime(0.28, now + 0.006);
    kickGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.125);
    kickGain.gain.linearRampToValueAtTime(0, now + 0.135);

    kickOsc.connect(kickGain);
    kickGain.connect(this.sfxBus);
    kickOsc.start(now);
    kickOsc.stop(now + 0.14);
    kickOsc.onended = () => {
      kickGain.disconnect();
    };

    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBufR;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(420, now);
    bp.frequency.exponentialRampToValueAtTime(1480, now + 0.1);
    bp.frequency.exponentialRampToValueAtTime(540, now + 0.22);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
    gain.gain.linearRampToValueAtTime(0, now + 0.24);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.sfxBus);
    src.start(now, Math.random() * 1.4, 0.25);
    src.onended = () => {
      bp.disconnect();
      gain.disconnect();
    };
  }

  /**
   * Procedural speed-of-sound delayed rolling Manhattan canyon thunderclap.
   * Schedules crack + sub-bass shockwave + skyscraper echo directly on Web Audio clock.
   */
  playThunder(distanceM: number, intensity = 1.0): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.brownNoiseBuf || !this.pinkNoiseBufL) return;

    const safeDist = clamp(Number.isFinite(distanceM) ? distanceM : 550, 80, 2200);
    const power = clamp(intensity, 0.25, 1.25);
    const proximity = clamp(1.0 - (safeDist - 120) / 1400, 0.22, 1.0);
    const delayS = clamp(safeDist / 343.0, 0.12, 2.4);
    const start = ctx.currentTime + delayS;
    const pan = (Math.random() * 2 - 1) * 0.55;
    const voiceOut = createStereoOutput(ctx, pan, this.sfxBus).input;

    // 1. Sharp close-range lightning thunder-crack (strongest < 650m)
    if (proximity > 0.42) {
      const crackDur = 0.22 + proximity * 0.25;
      const crackSrc = ctx.createBufferSource();
      crackSrc.buffer = this.pinkNoiseBufL;
      crackSrc.loop = true;

      const crackBp = ctx.createBiquadFilter();
      crackBp.type = 'bandpass';
      crackBp.frequency.setValueAtTime(1100 + proximity * 900, start);
      crackBp.frequency.exponentialRampToValueAtTime(220, start + crackDur);
      crackBp.Q.value = 0.85;

      const crackGain = ctx.createGain();
      crackGain.gain.setValueAtTime(0.0001, start);
      crackGain.gain.linearRampToValueAtTime(0.32 * proximity * power, start + 0.012);
      crackGain.gain.exponentialRampToValueAtTime(0.0008, start + crackDur);
      crackGain.gain.linearRampToValueAtTime(0, start + crackDur + 0.02);

      crackSrc.connect(crackBp);
      crackBp.connect(crackGain);
      crackGain.connect(voiceOut);
      crackSrc.start(start, Math.random() * 1.5, crackDur + 0.03);
      crackSrc.onended = () => {
        crackBp.disconnect();
        crackGain.disconnect();
      };
    }

    // 2. Deep rolling sub-bass thunder rumble echoing down Manhattan avenues
    const rumbleDur = 3.2 + (1.0 - proximity) * 1.9;
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = this.brownNoiseBuf;
    rumbleSrc.loop = true;

    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.setValueAtTime(210 + proximity * 240, start);
    rumbleLp.frequency.exponentialRampToValueAtTime(75, start + rumbleDur * 0.55);
    rumbleLp.frequency.exponentialRampToValueAtTime(42, start + rumbleDur);
    rumbleLp.Q.value = 1.1;

    const rumbleGain = ctx.createGain();
    const peakRumble = clamp((0.28 + proximity * 0.34) * power, 0.14, 0.62);
    rumbleGain.gain.setValueAtTime(0.0001, start);
    rumbleGain.gain.linearRampToValueAtTime(peakRumble, start + 0.09);
    // Secondary canyon reflection swell mid-roll
    rumbleGain.gain.linearRampToValueAtTime(peakRumble * 0.58, start + rumbleDur * 0.28);
    rumbleGain.gain.linearRampToValueAtTime(peakRumble * 0.74, start + rumbleDur * 0.42);
    rumbleGain.gain.exponentialRampToValueAtTime(0.0008, start + rumbleDur);
    rumbleGain.gain.linearRampToValueAtTime(0, start + rumbleDur + 0.04);

    rumbleSrc.connect(rumbleLp);
    rumbleLp.connect(rumbleGain);
    rumbleGain.connect(voiceOut);
    rumbleSrc.start(start, Math.random() * 1.8, rumbleDur + 0.06);
    rumbleSrc.onended = () => {
      rumbleLp.disconnect();
      rumbleGain.disconnect();
      voiceOut.disconnect();
    };
  }

  /**
   * Visceral melee strike impact: punchy low-mid body thud (145 Hz -> 42 Hz),
   * crisp kinetic leather/armor crack, and subtle high harmonic ring on heavy
   * or combo-finisher hits. Pitch escalates subtly with `comboStep` (0, 1, 2).
   */
  playPunchImpact(heavy: boolean, comboStep = 0): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf || !this.pinkNoiseBufL) return;

    const now = ctx.currentTime;
    if (now - this.lastPunchImpactTime < PUNCH_IMPACT_MIN_GAP_S) return;
    this.lastPunchImpactTime = now;

    const step = clamp(Math.floor(Number.isFinite(comboStep) ? comboStep : 0), 0, 3);
    const stepPitch = 1.0 + step * 0.075;
    const jitter = 0.96 + Math.random() * 0.08;
    const isFinisher = heavy || step >= 2;

    this.stepParity = -this.stepParity;
    const pan = heavy ? 0 : this.stepParity * 0.14;
    const voiceOut = createStereoOutput(ctx, pan, this.sfxBus).input;

    let activeLayers = 3 + (isFinisher ? 1 : 0) + (heavy ? 2 : 0);
    const finishVoice = (): void => {
      activeLayers--;
      if (activeLayers <= 0) {
        voiceOut.disconnect();
      }
    };

    // Layer 1A: Punchy low-mid body thud core (145 Hz -> 42 Hz sine drop)
    const thudDur = heavy ? 0.16 : 0.105;
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime((heavy ? 150 : 145) * stepPitch * jitter, now);
    thudOsc.frequency.exponentialRampToValueAtTime((heavy ? 38 : 42) * jitter, now + thudDur);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(heavy ? 0.44 : 0.30, now + 0.004);
    thudGain.gain.exponentialRampToValueAtTime(0.0008, now + thudDur);
    thudGain.gain.linearRampToValueAtTime(0, now + thudDur + 0.012);

    thudOsc.connect(thudGain);
    thudGain.connect(voiceOut);
    thudOsc.start(now);
    thudOsc.stop(now + thudDur + 0.016);
    thudOsc.onended = () => {
      thudGain.disconnect();
      finishVoice();
    };

    // Layer 1B: Low-mid triangle chest-impact punch harmonic (warm meaty transient)
    const meatDur = heavy ? 0.115 : 0.078;
    const meatOsc = ctx.createOscillator();
    meatOsc.type = 'triangle';
    meatOsc.frequency.setValueAtTime(145 * stepPitch * jitter, now);
    meatOsc.frequency.exponentialRampToValueAtTime(44 * jitter, now + meatDur);

    const meatLp = ctx.createBiquadFilter();
    meatLp.type = 'lowpass';
    meatLp.frequency.setValueAtTime((heavy ? 540 : 440) * stepPitch, now);
    meatLp.frequency.exponentialRampToValueAtTime(140, now + meatDur);

    const meatGain = ctx.createGain();
    meatGain.gain.setValueAtTime(0.0001, now);
    meatGain.gain.linearRampToValueAtTime(heavy ? 0.24 : 0.15, now + 0.003);
    meatGain.gain.exponentialRampToValueAtTime(0.0008, now + meatDur);
    meatGain.gain.linearRampToValueAtTime(0, now + meatDur + 0.01);

    meatOsc.connect(meatLp);
    meatLp.connect(meatGain);
    meatGain.connect(voiceOut);
    meatOsc.start(now);
    meatOsc.stop(now + meatDur + 0.014);
    meatOsc.onended = () => {
      meatLp.disconnect();
      meatGain.disconnect();
      finishVoice();
    };

    // Layer 2: Crisp kinetic leather/armor crack (bandpass white noise burst)
    const crackDur = heavy ? 0.092 : 0.058;
    const crackSrc = ctx.createBufferSource();
    crackSrc.buffer = this.whiteNoiseBuf;

    const crackBp = ctx.createBiquadFilter();
    crackBp.type = 'bandpass';
    crackBp.Q.value = heavy ? 1.75 : 2.2;
    crackBp.frequency.setValueAtTime((heavy ? 2650 : 2250) * stepPitch * jitter, now);
    crackBp.frequency.exponentialRampToValueAtTime((heavy ? 760 : 980) * jitter, now + crackDur);

    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.0001, now);
    crackGain.gain.linearRampToValueAtTime(heavy ? 0.42 : 0.29, now + 0.0025);
    crackGain.gain.exponentialRampToValueAtTime(0.0008, now + crackDur);
    crackGain.gain.linearRampToValueAtTime(0, now + crackDur + 0.01);

    crackSrc.connect(crackBp);
    crackBp.connect(crackGain);
    crackGain.connect(voiceOut);
    const crackOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - crackDur - 0.04);
    crackSrc.start(now, crackOffset, crackDur + 0.014);
    crackSrc.onended = () => {
      crackBp.disconnect();
      crackGain.disconnect();
      finishVoice();
    };

    // Layer 3: Subtle high harmonic kinetic ring on heavy or finisher strikes
    if (isFinisher) {
      const ringDur = heavy ? 0.27 : 0.16;
      const ringOsc = ctx.createOscillator();
      ringOsc.type = 'sine';
      const ringBase = (heavy ? 1318.51 : 1174.66) * (0.985 + Math.random() * 0.03);
      ringOsc.frequency.setValueAtTime(ringBase, now);
      ringOsc.frequency.exponentialRampToValueAtTime(ringBase * 0.965, now + ringDur);

      const ringGain = ctx.createGain();
      ringGain.gain.setValueAtTime(0.0001, now);
      ringGain.gain.linearRampToValueAtTime(heavy ? 0.095 : 0.048, now + 0.006);
      ringGain.gain.exponentialRampToValueAtTime(0.0006, now + ringDur);
      ringGain.gain.linearRampToValueAtTime(0, now + ringDur + 0.015);

      ringOsc.connect(ringGain);
      ringGain.connect(voiceOut);
      ringOsc.start(now);
      ringOsc.stop(now + ringDur + 0.02);
      ringOsc.onended = () => {
        ringGain.disconnect();
        finishVoice();
      };
    }

    // Layer 4: Heavy hit upper bell overtone + air concussion punch
    if (heavy) {
      const overtoneDur = 0.21;
      const overtoneOsc = ctx.createOscillator();
      overtoneOsc.type = 'sine';
      overtoneOsc.frequency.setValueAtTime(1975.53 * (0.99 + Math.random() * 0.02), now + 0.004);
      overtoneOsc.frequency.exponentialRampToValueAtTime(1910, now + overtoneDur);

      const overtoneGain = ctx.createGain();
      overtoneGain.gain.setValueAtTime(0.0001, now + 0.004);
      overtoneGain.gain.linearRampToValueAtTime(0.044, now + 0.012);
      overtoneGain.gain.exponentialRampToValueAtTime(0.0005, now + overtoneDur);
      overtoneGain.gain.linearRampToValueAtTime(0, now + overtoneDur + 0.014);

      overtoneOsc.connect(overtoneGain);
      overtoneGain.connect(voiceOut);
      overtoneOsc.start(now + 0.004);
      overtoneOsc.stop(now + overtoneDur + 0.018);
      overtoneOsc.onended = () => {
        overtoneGain.disconnect();
        finishVoice();
      };

      const airDur = 0.165;
      const airSrc = ctx.createBufferSource();
      airSrc.buffer = this.pinkNoiseBufL;

      const airBp = ctx.createBiquadFilter();
      airBp.type = 'bandpass';
      airBp.Q.value = 1.3;
      airBp.frequency.setValueAtTime(620 * jitter, now);
      airBp.frequency.exponentialRampToValueAtTime(185, now + airDur);

      const airGain = ctx.createGain();
      airGain.gain.setValueAtTime(0.0001, now);
      airGain.gain.linearRampToValueAtTime(0.24, now + 0.008);
      airGain.gain.exponentialRampToValueAtTime(0.0008, now + airDur);
      airGain.gain.linearRampToValueAtTime(0, now + airDur + 0.015);

      airSrc.connect(airBp);
      airBp.connect(airGain);
      airGain.connect(voiceOut);
      const airOffset = Math.random() * Math.max(0.01, this.pinkNoiseBufL.duration - airDur - 0.04);
      airSrc.start(now, airOffset, airDur + 0.02);
      airSrc.onended = () => {
        airBp.disconnect();
        airGain.disconnect();
        finishVoice();
      };
    }
  }

  /**
   * Snappy pressurized THWIP! web-glob impact splat + tight silk tension zip.
   */
  playWebShotImpact(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    if (now - this.lastWebShotImpactTime < WEB_SHOT_IMPACT_MIN_GAP_S) return;
    this.lastWebShotImpactTime = now;

    const jitter = 0.95 + Math.random() * 0.10;

    // Layer 1: Pressurized adhesive web splat burst
    const splatDur = 0.082;
    const splatSrc = ctx.createBufferSource();
    splatSrc.buffer = this.whiteNoiseBuf;

    const splatBp = ctx.createBiquadFilter();
    splatBp.type = 'bandpass';
    splatBp.Q.value = 2.6;
    splatBp.frequency.setValueAtTime(780 * jitter, now);
    splatBp.frequency.exponentialRampToValueAtTime(2850 * jitter, now + 0.018);
    splatBp.frequency.exponentialRampToValueAtTime(1120 * jitter, now + splatDur);

    const splatGain = ctx.createGain();
    splatGain.gain.setValueAtTime(0.0001, now);
    splatGain.gain.linearRampToValueAtTime(0.36, now + 0.003);
    splatGain.gain.exponentialRampToValueAtTime(0.0008, now + splatDur);
    splatGain.gain.linearRampToValueAtTime(0, now + splatDur + 0.008);

    splatSrc.connect(splatBp);
    splatBp.connect(splatGain);
    splatGain.connect(this.sfxBus);
    const splatOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - splatDur - 0.04);
    splatSrc.start(now, splatOffset, splatDur + 0.012);
    splatSrc.onended = () => {
      splatBp.disconnect();
      splatGain.disconnect();
    };

    // Layer 2: Viscous sticky fluid-silk slap thump
    const wetOsc = ctx.createOscillator();
    wetOsc.type = 'sine';
    wetOsc.frequency.setValueAtTime(310 * jitter, now);
    wetOsc.frequency.exponentialRampToValueAtTime(92 * jitter, now + 0.056);

    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.0001, now);
    wetGain.gain.linearRampToValueAtTime(0.22, now + 0.003);
    wetGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.058);
    wetGain.gain.linearRampToValueAtTime(0, now + 0.064);

    wetOsc.connect(wetGain);
    wetGain.connect(this.sfxBus);
    wetOsc.start(now);
    wetOsc.stop(now + 0.068);
    wetOsc.onended = () => {
      wetGain.disconnect();
    };

    // Layer 3: Tight silk tension zip harmonic
    const zipOsc = ctx.createOscillator();
    zipOsc.type = 'triangle';
    zipOsc.frequency.setValueAtTime(540 * jitter, now + 0.008);
    zipOsc.frequency.exponentialRampToValueAtTime(1920 * jitter, now + 0.052);
    zipOsc.frequency.exponentialRampToValueAtTime(1240 * jitter, now + 0.102);

    const zipGain = ctx.createGain();
    zipGain.gain.setValueAtTime(0.0001, now + 0.008);
    zipGain.gain.linearRampToValueAtTime(0.135, now + 0.016);
    zipGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.104);
    zipGain.gain.linearRampToValueAtTime(0, now + 0.112);

    zipOsc.connect(zipGain);
    zipGain.connect(this.sfxBus);
    zipOsc.start(now + 0.008);
    zipOsc.stop(now + 0.116);
    zipOsc.onended = () => {
      zipGain.disconnect();
    };

    // Layer 4: High-frequency fibrous silk hiss snap
    const silkDur = 0.075;
    const silkSrc = ctx.createBufferSource();
    silkSrc.buffer = this.whiteNoiseBuf;

    const silkBp = ctx.createBiquadFilter();
    silkBp.type = 'bandpass';
    silkBp.Q.value = 5.5;
    silkBp.frequency.setValueAtTime(2400 * jitter, now + 0.006);
    silkBp.frequency.exponentialRampToValueAtTime(4200 * jitter, now + 0.006 + silkDur);

    const silkGain = ctx.createGain();
    silkGain.gain.setValueAtTime(0.0001, now + 0.006);
    silkGain.gain.linearRampToValueAtTime(0.17, now + 0.014);
    silkGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.006 + silkDur);
    silkGain.gain.linearRampToValueAtTime(0, now + 0.006 + silkDur + 0.008);

    silkSrc.connect(silkBp);
    silkBp.connect(silkGain);
    silkGain.connect(this.sfxBus);
    const silkOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - silkDur - 0.04);
    silkSrc.start(now + 0.006, silkOffset, silkDur + 0.012);
    silkSrc.onended = () => {
      silkBp.disconnect();
      silkGain.disconnect();
    };
  }

  /**
   * Satisfying multi-strand rapid silk cinch & lock when an enemy is fully
   * cocooned and neutralized.
   */
  playWebCocoonWrap(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    if (now - this.lastWebCocoonTime < WEB_COCOON_MIN_GAP_S) return;
    this.lastWebCocoonTime = now;

    const jitter = 0.96 + Math.random() * 0.08;

    // Layer 1: Three rapid staggered ascending silk-strand wrap lashes
    for (let i = 0; i < 3; i++) {
      const tStart = now + i * 0.055;
      const strandDur = 0.092;
      const pitchScale = (1.0 + i * 0.16) * jitter;

      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuf;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 5.8;
      bp.frequency.setValueAtTime(680 * pitchScale, tStart);
      bp.frequency.exponentialRampToValueAtTime(3150 * pitchScale, tStart + 0.052);
      bp.frequency.exponentialRampToValueAtTime(2050 * pitchScale, tStart + strandDur);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, tStart);
      gain.gain.linearRampToValueAtTime(0.22 + i * 0.045, tStart + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0008, tStart + strandDur);
      gain.gain.linearRampToValueAtTime(0, tStart + strandDur + 0.008);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(this.sfxBus);
      const offset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - strandDur - 0.04);
      src.start(tStart, offset, strandDur + 0.012);
      src.onended = () => {
        bp.disconnect();
        gain.disconnect();
      };
    }

    // Layer 2: Rising elastic silk tension cinch resonance
    const cinchStart = now + 0.02;
    const cinchOsc = ctx.createOscillator();
    cinchOsc.type = 'triangle';
    cinchOsc.frequency.setValueAtTime(280 * jitter, cinchStart);
    cinchOsc.frequency.exponentialRampToValueAtTime(740 * jitter, now + 0.15);
    cinchOsc.frequency.exponentialRampToValueAtTime(1120 * jitter, now + 0.21);
    cinchOsc.frequency.exponentialRampToValueAtTime(860 * jitter, now + 0.29);

    const cinchBp = ctx.createBiquadFilter();
    cinchBp.type = 'bandpass';
    cinchBp.frequency.value = 1250;
    cinchBp.Q.value = 1.9;

    const cinchGain = ctx.createGain();
    cinchGain.gain.setValueAtTime(0.0001, cinchStart);
    cinchGain.gain.linearRampToValueAtTime(0.16, now + 0.165);
    cinchGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.295);
    cinchGain.gain.linearRampToValueAtTime(0, now + 0.308);

    cinchOsc.connect(cinchBp);
    cinchBp.connect(cinchGain);
    cinchGain.connect(this.sfxBus);
    cinchOsc.start(cinchStart);
    cinchOsc.stop(now + 0.312);
    cinchOsc.onended = () => {
      cinchBp.disconnect();
      cinchGain.disconnect();
    };

    // Layer 3: Final taut cocoon-lock thud + crisp adhesive seal snap
    const lockStart = now + 0.17;
    const lockOsc = ctx.createOscillator();
    lockOsc.type = 'sine';
    lockOsc.frequency.setValueAtTime(168 * jitter, lockStart);
    lockOsc.frequency.exponentialRampToValueAtTime(56 * jitter, lockStart + 0.095);

    const lockGain = ctx.createGain();
    lockGain.gain.setValueAtTime(0.0001, lockStart);
    lockGain.gain.linearRampToValueAtTime(0.25, lockStart + 0.005);
    lockGain.gain.exponentialRampToValueAtTime(0.0008, lockStart + 0.098);
    lockGain.gain.linearRampToValueAtTime(0, lockStart + 0.108);

    lockOsc.connect(lockGain);
    lockGain.connect(this.sfxBus);
    lockOsc.start(lockStart);
    lockOsc.stop(lockStart + 0.112);
    lockOsc.onended = () => {
      lockGain.disconnect();
    };

    const sealDur = 0.058;
    const sealSrc = ctx.createBufferSource();
    sealSrc.buffer = this.whiteNoiseBuf;

    const sealHp = ctx.createBiquadFilter();
    sealHp.type = 'highpass';
    sealHp.frequency.setValueAtTime(2200 * jitter, lockStart);
    sealHp.frequency.exponentialRampToValueAtTime(4400 * jitter, lockStart + sealDur);

    const sealGain = ctx.createGain();
    sealGain.gain.setValueAtTime(0.0001, lockStart);
    sealGain.gain.linearRampToValueAtTime(0.22, lockStart + 0.004);
    sealGain.gain.exponentialRampToValueAtTime(0.0008, lockStart + sealDur);
    sealGain.gain.linearRampToValueAtTime(0, lockStart + sealDur + 0.008);

    sealSrc.connect(sealHp);
    sealHp.connect(sealGain);
    sealGain.connect(this.sfxBus);
    const sealOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - sealDur - 0.04);
    sealSrc.start(lockStart, sealOffset, sealDur + 0.012);
    sealSrc.onended = () => {
      sealHp.disconnect();
      sealGain.disconnect();
    };
  }

  /**
   * Iconic crisp, subtle, unmistakable high-tech Spider-Sense tingle pulse:
   * warm shimmering harmonic chime + subtle synaptic breath sweep.
   * Strictly rate-limited (>= 0.55 s cooldown) so it never spams.
   */
  playSpiderSenseWarn(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufL) return;

    const now = ctx.currentTime;
    if (now - this.lastSpiderSenseTime < SPIDER_SENSE_COOLDOWN_S) return;
    this.lastSpiderSenseTime = now;

    // Layer 1: Warm shimmering harmonic chime (B5 + gently detuned E6 twin for iconic 8 Hz tingle)
    const chimeDur = 0.34;
    const chimeBus = ctx.createGain();
    chimeBus.gain.setValueAtTime(0.0001, now);
    chimeBus.gain.linearRampToValueAtTime(1.0, now + 0.018);
    chimeBus.gain.linearRampToValueAtTime(0.42, now + 0.075);
    chimeBus.gain.linearRampToValueAtTime(0.76, now + 0.115);
    chimeBus.gain.exponentialRampToValueAtTime(0.0008, now + chimeDur);
    chimeBus.gain.linearRampToValueAtTime(0, now + chimeDur + 0.018);
    chimeBus.connect(this.sfxBus);

    let activeChimes = SPIDER_SENSE_PARTIALS.length;
    for (let i = 0; i < SPIDER_SENSE_PARTIALS.length; i++) {
      const [freq, level] = SPIDER_SENSE_PARTIALS[i];
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * 0.992, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.006, now + 0.11);
      osc.frequency.exponentialRampToValueAtTime(freq, now + chimeDur);

      const pGain = ctx.createGain();
      pGain.gain.value = level;

      osc.connect(pGain);
      pGain.connect(chimeBus);
      osc.start(now);
      osc.stop(now + chimeDur + 0.022);
      osc.onended = () => {
        pGain.disconnect();
        activeChimes--;
        if (activeChimes <= 0) {
          chimeBus.disconnect();
        }
      };
    }

    // Layer 2: Subtle rising synaptic breath sweep
    const breathDur = 0.28;
    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = this.pinkNoiseBufL;

    const breathBp = ctx.createBiquadFilter();
    breathBp.type = 'bandpass';
    breathBp.Q.value = 4.2;
    breathBp.frequency.setValueAtTime(720, now);
    breathBp.frequency.exponentialRampToValueAtTime(2950, now + 0.135);
    breathBp.frequency.exponentialRampToValueAtTime(1820, now + breathDur);

    const breathGain = ctx.createGain();
    breathGain.gain.setValueAtTime(0.0001, now);
    breathGain.gain.linearRampToValueAtTime(0.088, now + 0.05);
    breathGain.gain.exponentialRampToValueAtTime(0.0008, now + breathDur);
    breathGain.gain.linearRampToValueAtTime(0, now + breathDur + 0.015);

    breathSrc.connect(breathBp);
    breathBp.connect(breathGain);
    breathGain.connect(this.sfxBus);
    const breathOffset = Math.random() * Math.max(0.01, this.pinkNoiseBufL.duration - breathDur - 0.04);
    breathSrc.start(now, breathOffset, breathDur + 0.02);
    breathSrc.onended = () => {
      breathBp.disconnect();
      breathGain.disconnect();
    };

    // Layer 3: Crisp micro reflex sparkle (B6 -> E7)
    const sparkOsc = ctx.createOscillator();
    sparkOsc.type = 'triangle';
    sparkOsc.frequency.setValueAtTime(1975.53, now);
    sparkOsc.frequency.exponentialRampToValueAtTime(2637.02, now + 0.085);

    const sparkGain = ctx.createGain();
    sparkGain.gain.setValueAtTime(0.0001, now);
    sparkGain.gain.linearRampToValueAtTime(0.028, now + 0.012);
    sparkGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.095);
    sparkGain.gain.linearRampToValueAtTime(0, now + 0.105);

    sparkOsc.connect(sparkGain);
    sparkGain.connect(this.sfxBus);
    sparkOsc.start(now);
    sparkOsc.stop(now + 0.11);
    sparkOsc.onended = () => {
      sparkGain.disconnect();
    };
  }

  /**
   * Sleek aerodynamic zip-whoosh + brief shimmering harmonic ping when executing
   * a well-timed Spider-Sense perfect dodge.
   */
  playPerfectDodge(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufR) return;

    const now = ctx.currentTime;
    if (now - this.lastPerfectDodgeTime < PERFECT_DODGE_MIN_GAP_S) return;
    this.lastPerfectDodgeTime = now;

    this.stepParity = -this.stepParity;
    const startPan = -0.34 * this.stepParity;
    const endPan = 0.34 * this.stepParity;

    // Layer 1: Sleek stereo-swept aerodynamic zip-whoosh
    const whooshDur = 0.26;
    const whooshOut = createStereoOutput(ctx, startPan, this.sfxBus);
    if (whooshOut.panner) {
      whooshOut.panner.pan.linearRampToValueAtTime(endPan, now + whooshDur);
    }

    const whooshSrc = ctx.createBufferSource();
    whooshSrc.buffer = this.pinkNoiseBufR;

    const whooshBp = ctx.createBiquadFilter();
    whooshBp.type = 'bandpass';
    whooshBp.Q.value = 2.6;
    whooshBp.frequency.setValueAtTime(320, now);
    whooshBp.frequency.exponentialRampToValueAtTime(2480, now + 0.088);
    whooshBp.frequency.exponentialRampToValueAtTime(620, now + whooshDur);

    const whooshGain = ctx.createGain();
    whooshGain.gain.setValueAtTime(0.0001, now);
    whooshGain.gain.linearRampToValueAtTime(0.30, now + 0.036);
    whooshGain.gain.exponentialRampToValueAtTime(0.0008, now + whooshDur);
    whooshGain.gain.linearRampToValueAtTime(0, now + whooshDur + 0.015);

    whooshSrc.connect(whooshBp);
    whooshBp.connect(whooshGain);
    whooshGain.connect(whooshOut.input);
    const whooshOffset = Math.random() * Math.max(0.01, this.pinkNoiseBufR.duration - whooshDur - 0.04);
    whooshSrc.start(now, whooshOffset, whooshDur + 0.02);
    whooshSrc.onended = () => {
      whooshBp.disconnect();
      whooshGain.disconnect();
      whooshOut.input.disconnect();
    };

    // Layer 2: Acrobatic slip-momentum body core
    const slipOsc = ctx.createOscillator();
    slipOsc.type = 'triangle';
    slipOsc.frequency.setValueAtTime(215, now);
    slipOsc.frequency.exponentialRampToValueAtTime(660, now + 0.055);
    slipOsc.frequency.exponentialRampToValueAtTime(175, now + 0.145);

    const slipGain = ctx.createGain();
    slipGain.gain.setValueAtTime(0.0001, now);
    slipGain.gain.linearRampToValueAtTime(0.13, now + 0.014);
    slipGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.15);
    slipGain.gain.linearRampToValueAtTime(0, now + 0.16);

    slipOsc.connect(slipGain);
    slipGain.connect(this.sfxBus);
    slipOsc.start(now);
    slipOsc.stop(now + 0.165);
    slipOsc.onended = () => {
      slipGain.disconnect();
    };

    // Layer 3: Brief shimmering harmonic ping (E6 + B6 + delicate E7 air sparkle)
    for (let i = 0; i < PERFECT_DODGE_PINGS.length; i++) {
      const [freq, delay, dur, level] = PERFECT_DODGE_PINGS[i];
      const t0 = now + delay;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(level, t0 + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0006, t0 + dur);
      gain.gain.linearRampToValueAtTime(0, t0 + dur + 0.014);

      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(t0);
      osc.stop(t0 + dur + 0.018);
      osc.onended = () => {
        gain.disconnect();
      };
    }
  }

  /**
   * Sharp sci-fi tactical pulse rifle crack (1600 -> 280 Hz swept saw/triangle
   * core + tight high-energy snap).
   */
  playEnemyBlasterShot(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.whiteNoiseBuf) return;

    const now = ctx.currentTime;
    if (now - this.lastEnemyBlasterTime < ENEMY_BLASTER_MIN_GAP_S) return;
    this.lastEnemyBlasterTime = now;

    const jitter = 0.94 + Math.random() * 0.12;
    const pan = (Math.random() * 2 - 1) * 0.28;
    const voiceOut = createStereoOutput(ctx, pan, this.sfxBus).input;

    let activeLayers = 3;
    const finishVoice = (): void => {
      activeLayers--;
      if (activeLayers <= 0) {
        voiceOut.disconnect();
      }
    };

    // Layer 1: Swept tactical sawtooth pulse core (1600 -> 280 Hz)
    const pulseDur = 0.118;
    const sawOsc = ctx.createOscillator();
    sawOsc.type = 'sawtooth';
    sawOsc.frequency.setValueAtTime(1600 * jitter, now);
    sawOsc.frequency.exponentialRampToValueAtTime(280 * jitter, now + pulseDur);

    const sawLp = ctx.createBiquadFilter();
    sawLp.type = 'lowpass';
    sawLp.Q.value = 3.1;
    sawLp.frequency.setValueAtTime(4800 * jitter, now);
    sawLp.frequency.exponentialRampToValueAtTime(640 * jitter, now + pulseDur);

    const sawGain = ctx.createGain();
    sawGain.gain.setValueAtTime(0.0001, now);
    sawGain.gain.linearRampToValueAtTime(0.21, now + 0.003);
    sawGain.gain.exponentialRampToValueAtTime(0.0008, now + pulseDur);
    sawGain.gain.linearRampToValueAtTime(0, now + pulseDur + 0.01);

    sawOsc.connect(sawLp);
    sawLp.connect(sawGain);
    sawGain.connect(voiceOut);
    sawOsc.start(now);
    sawOsc.stop(now + pulseDur + 0.014);
    sawOsc.onended = () => {
      sawLp.disconnect();
      sawGain.disconnect();
      finishVoice();
    };

    // Layer 2: Focused triangle plasma weight harmonic (1600 -> 280 Hz + punchy sub octave)
    const triDur = 0.126;
    const triOsc = ctx.createOscillator();
    triOsc.type = 'triangle';
    triOsc.frequency.setValueAtTime(800 * jitter, now);
    triOsc.frequency.exponentialRampToValueAtTime(140 * jitter, now + triDur);

    const triGain = ctx.createGain();
    triGain.gain.setValueAtTime(0.0001, now);
    triGain.gain.linearRampToValueAtTime(0.175, now + 0.004);
    triGain.gain.exponentialRampToValueAtTime(0.0008, now + triDur);
    triGain.gain.linearRampToValueAtTime(0, now + triDur + 0.01);

    triOsc.connect(triGain);
    triGain.connect(voiceOut);
    triOsc.start(now);
    triOsc.stop(now + triDur + 0.014);
    triOsc.onended = () => {
      triGain.disconnect();
      finishVoice();
    };

    // Layer 3: Tight tactical rifle muzzle crack snap
    const snapDur = 0.044;
    const snapSrc = ctx.createBufferSource();
    snapSrc.buffer = this.whiteNoiseBuf;

    const snapHp = ctx.createBiquadFilter();
    snapHp.type = 'highpass';
    snapHp.frequency.value = 1450 * jitter;
    snapHp.Q.value = 1.6;

    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.linearRampToValueAtTime(0.30, now + 0.002);
    snapGain.gain.exponentialRampToValueAtTime(0.0008, now + snapDur);
    snapGain.gain.linearRampToValueAtTime(0, now + snapDur + 0.007);

    snapSrc.connect(snapHp);
    snapHp.connect(snapGain);
    snapGain.connect(voiceOut);
    const snapOffset = Math.random() * Math.max(0.01, this.whiteNoiseBuf.duration - snapDur - 0.04);
    snapSrc.start(now, snapOffset, snapDur + 0.01);
    snapSrc.onended = () => {
      snapHp.disconnect();
      snapGain.disconnect();
      finishVoice();
    };
  }

  /**
   * Warm, subtle heroic E-major synth-bell resolve chord harmonizing cleanly
   * with the E-Major Blood Cultures soundtrack when a street or rooftop
   * encounter is cleared.
   */
  playEncounterCleared(): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufL) return;

    const now = ctx.currentTime;
    if (now - this.lastEncounterClearedTime < ENCOUNTER_CLEARED_MIN_GAP_S) return;
    this.lastEncounterClearedTime = now;

    // Warm shared tone-shaping filter bus so the chord blooms & dissolves dreamily
    const chordLp = ctx.createBiquadFilter();
    chordLp.type = 'lowpass';
    chordLp.Q.value = 0.75;
    chordLp.frequency.setValueAtTime(3200, now);
    chordLp.frequency.exponentialRampToValueAtTime(1150, now + 1.55);

    const chordGain = ctx.createGain();
    chordGain.gain.value = 1.0;

    chordLp.connect(chordGain);
    chordGain.connect(this.sfxBus);

    // E-Major heroic synth-bell arpeggiated bloom (E4, B4, E5, G#5, B5, E6)
    let activeVoices = ENCOUNTER_CLEARED_VOICES.length;
    for (let i = 0; i < ENCOUNTER_CLEARED_VOICES.length; i++) {
      const [freq, type, delay, dur, peak] = ENCOUNTER_CLEARED_VOICES[i];
      const t0 = now + delay;

      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peak, t0 + 0.028);
      env.gain.exponentialRampToValueAtTime(peak * 0.42, t0 + 0.26);
      env.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
      env.gain.linearRampToValueAtTime(0, t0 + dur + 0.025);

      osc.connect(env);
      env.connect(chordLp);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
      osc.onended = () => {
        env.disconnect();
        activeVoices--;
        if (activeVoices <= 0) {
          chordLp.disconnect();
          chordGain.disconnect();
        }
      };
    }

    // Subtle warm shimmer air swell beneath the resolve chord
    const airDur = 0.68;
    const airSrc = ctx.createBufferSource();
    airSrc.buffer = this.pinkNoiseBufL;

    const airBp = ctx.createBiquadFilter();
    airBp.type = 'bandpass';
    airBp.Q.value = 2.4;
    airBp.frequency.setValueAtTime(1250, now);
    airBp.frequency.exponentialRampToValueAtTime(2450, now + 0.32);
    airBp.frequency.exponentialRampToValueAtTime(1500, now + airDur);

    const airGain = ctx.createGain();
    airGain.gain.setValueAtTime(0.0001, now);
    airGain.gain.linearRampToValueAtTime(0.034, now + 0.14);
    airGain.gain.exponentialRampToValueAtTime(0.0005, now + airDur);
    airGain.gain.linearRampToValueAtTime(0, now + airDur + 0.02);

    airSrc.connect(airBp);
    airBp.connect(airGain);
    airGain.connect(this.sfxBus);
    const airOffset = Math.random() * Math.max(0.01, this.pinkNoiseBufL.duration - airDur - 0.04);
    airSrc.start(now, airOffset, airDur + 0.025);
    airSrc.onended = () => {
      airBp.disconnect();
      airGain.disconnect();
    };
  }

  /**
   * Per-frame continuous soundscape modulation (zero allocations).
   * Updates stereo wind rush, dive aerodynamic sub-bass roar, silk cable tension
   * shimmer, dive pullout whoosh triggers, Manhattan city ambience, wet rain bed,
   * and rare procedural distant NYC taxi double-honks / NYPD siren wails.
   */
  update(dt: number, state: HeroPhysicsState, lighting: LightingState): void {
    if (this.disposed) return;

    const safeDt = clamp(dt, 0, 0.1);
    this.elapsedTime += safeDt;
    if (this.divePulloutCooldown > 0) {
      this.divePulloutCooldown = Math.max(0, this.divePulloutCooldown - safeDt);
    }

    // Track dive energy even before audio unlocks so state transitions stay coherent
    if (state.state === 'diving') {
      const e = clamp(state.diveEnergy, 0, 1);
      if (e > this.peakDiveEnergy) this.peakDiveEnergy = e;
    }

    if (!this.ctx || !this.initialized) {
      this.prevState = state.state;
      return;
    }

    // Sync direct mutations to `this.muted` / `this.musicEnabled` even while suspended/interrupted
    if (this.muted !== this.appliedMuted) {
      this.applyMuteState();
    }
    if (this.musicEnabled !== this.appliedMusicEnabled) {
      this.applyMusicEnableState();
    }

    if (this.ctx.state !== 'running') {
      this.prevState = state.state;
      return;
    }

    const now = this.ctx.currentTime;
    const speed = Math.max(0, Number.isFinite(state.speed) ? state.speed : 0);
    const altitudeAGL = Math.max(0, Number.isFinite(state.altitudeAGL) ? state.altitudeAGL : 0);
    const isDiving = state.state === 'diving';
    const isGliding = state.state === 'gliding';
    const wingsOpen = clamp(state.webWingsOpen, 0, 1);

    // -------------------------------------------------------------------------
    // 1. Dynamic Stereo Wind Rush (180Hz -> 1400Hz tracking state.speed)
    // -------------------------------------------------------------------------
    const speedNorm = clamp((speed - 2.5) / 60, 0, 1);
    const windCurve = Math.pow(speedNorm, 1.12);
    const baseWindFreq = lerp(WIND_MIN_FREQ, WIND_MAX_FREQ, windCurve);

    // Organic skyscraper high-altitude breeze + live weather storm wind gusts
    const altBreeze = clamp((altitudeAGL - 45) / 280, 0, 1);
    const weatherWindSpd = lighting.windVelocity
      ? Math.hypot(lighting.windVelocity.x, lighting.windVelocity.z)
      : 0;
    const weatherWindNorm = clamp((weatherWindSpd - 3.5) / 14.0, 0, 1);
    const gustMod =
      0.86 +
      0.14 * Math.sin(this.elapsedTime * 0.53) * Math.cos(this.elapsedTime * 0.27);
    const altWindGain = (altBreeze * 0.055 + weatherWindNorm * 0.075) * gustMod;
    const windFreqL = clamp(
      baseWindFreq * (0.97 + 0.04 * gustMod) + (isGliding ? 95 * wingsOpen : 0),
      WIND_MIN_FREQ,
      WIND_MAX_FREQ
    );
    const windFreqR = clamp(
      baseWindFreq * 1.11 * (0.98 + 0.03 * Math.cos(this.elapsedTime * 0.41)),
      WIND_MIN_FREQ,
      WIND_MAX_FREQ * 1.08
    );

    const windQ = lerp(1.15, 2.55, windCurve) + wingsOpen * 0.35;
    const glideGainBoost = wingsOpen * speedNorm * 0.07;
    const totalWindGain = clamp(
      altWindGain + Math.pow(speedNorm, 1.28) * 0.36 + glideGainBoost,
      0,
      0.44
    );

    // Scalar dot product of velocity with cameraRight for subtle directional air shear
    const lateralVel =
      state.velocity.x * state.cameraRight.x +
      state.velocity.y * state.cameraRight.y +
      state.velocity.z * state.cameraRight.z;
    const panBias = clamp(lateralVel / 48, -0.22, 0.22);

    if (this.windBpL && this.windBpR && this.windGainL && this.windGainR) {
      safeSetTarget(this.windBpL.frequency, windFreqL, now, 0.055);
      safeSetTarget(this.windBpR.frequency, windFreqR, now, 0.055);
      safeSetTarget(this.windBpL.Q, windQ, now, 0.08);
      safeSetTarget(this.windBpR.Q, windQ * 0.94, now, 0.08);
      safeSetTarget(this.windGainL.gain, totalWindGain * (1 - panBias * 0.25), now, 0.06);
      safeSetTarget(this.windGainR.gain, totalWindGain * (1 + panBias * 0.25), now, 0.06);
    }
    if (this.windPanL && this.windPanR) {
      safeSetTarget(this.windPanL.pan, clamp(-0.66 + panBias * 0.35, -0.92, -0.25), now, 0.08);
      safeSetTarget(this.windPanR.pan, clamp(0.66 + panBias * 0.35, 0.25, 0.92), now, 0.08);
    }

    // -------------------------------------------------------------------------
    // 2. Sub-Bass Aerodynamic Dive Roar (60Hz LP when diving) + Pullout Whoosh
    // -------------------------------------------------------------------------
    const diveEnergy = clamp(state.diveEnergy, 0, 1);
    const downwardSpeed = Math.max(0, -state.velocity.y);
    const diveIntensity = isDiving
      ? clamp(0.32 + diveEnergy * 0.5 + clamp(downwardSpeed / 55, 0, 0.35), 0, 1)
      : clamp(downwardSpeed > 26 && !state.grounded ? ((downwardSpeed - 26) / 36) * 0.28 : 0, 0, 0.28);

    if (this.diveLp && this.diveGain) {
      const diveCutoff = DIVE_ROAR_BASE_FREQ + diveIntensity * 22;
      safeSetTarget(this.diveLp.frequency, diveCutoff, now, 0.06);
      safeSetTarget(this.diveGain.gain, diveIntensity * 0.46, now, isDiving ? 0.09 : 0.14);
    }

    // Trigger Dive Pullout Whoosh when converting a dive into a swing/glide/launch
    const exitedDive = this.prevState === 'diving' && !isDiving;
    const highGDiveSwingPullout =
      state.state === 'swinging' && state.gForce > 2.15 && this.peakDiveEnergy > 0.3;

    if ((exitedDive || highGDiveSwingPullout) && this.divePulloutCooldown <= 0) {
      const pulloutStrength = clamp(
        Math.max(this.peakDiveEnergy, clamp((speed - 22) / 35, 0, 1)),
        0,
        1
      );
      if (pulloutStrength > 0.22 && !state.grounded) {
        this.playDivePulloutWhoosh(pulloutStrength);
        this.divePulloutCooldown = DIVE_PULLOUT_COOLDOWN_S;
        this.peakDiveEnergy = 0;
      }
    }
    if (!isDiving && this.peakDiveEnergy > 0) {
      this.peakDiveEnergy = Math.max(0, this.peakDiveEnergy - safeDt * 0.85);
    }

    // -------------------------------------------------------------------------
    // 3. Silk Cable Tension Shimmer (high gForce & active web tension)
    // -------------------------------------------------------------------------
    const leftActive = state.leftWeb.active;
    const rightActive = state.rightWeb.active;
    const leftTension = leftActive ? clamp(state.leftWeb.tension, 0, 1.5) : 0;
    const rightTension = rightActive ? clamp(state.rightWeb.tension, 0, 1.5) : 0;
    const maxTension = Math.max(leftTension, rightTension);
    const gExcess = clamp((state.gForce - 1.15) / 2.6, 0, 1);

    const silkDrive =
      leftActive || rightActive
        ? clamp(maxTension * 0.55 + gExcess * 0.65, 0, 1) * (0.35 + speedNorm * 0.65)
        : 0;

    if (
      this.silkBp1 &&
      this.silkBp2 &&
      this.silkOsc &&
      this.silkMasterGain &&
      this.silkOscGain &&
      this.silkNoiseGain
    ) {
      const shimmerFreq1 = lerp(860, 1980, silkDrive);
      const shimmerFreq2 = lerp(1520, 3150, silkDrive);
      const harmonicFreq = lerp(290, 610, silkDrive);

      safeSetTarget(this.silkBp1.frequency, shimmerFreq1, now, 0.045);
      safeSetTarget(this.silkBp2.frequency, shimmerFreq2, now, 0.045);
      safeSetTarget(this.silkOsc.frequency, harmonicFreq, now, 0.045);
      safeSetTarget(this.silkNoiseGain.gain, silkDrive * 0.11, now, 0.05);
      safeSetTarget(this.silkOscGain.gain, Math.pow(silkDrive, 1.6) * 0.032, now, 0.05);
      safeSetTarget(this.silkMasterGain.gain, silkDrive > 0.04 ? 1.0 : 0.0, now, 0.045);
    }
    if (this.silkPanner) {
      const silkPan =
        leftActive && !rightActive ? -0.36 : rightActive && !leftActive ? 0.36 : 0;
      safeSetTarget(this.silkPanner.pan, silkPan, now, 0.06);
    }

    // -------------------------------------------------------------------------
    // 4. Manhattan City Ambience Bed (inverse altitude fade + time-of-day tone)
    // -------------------------------------------------------------------------
    const altFactor = 1 / (1 + altitudeAGL / 75);
    let presetEnergy = 1.0;
    if (lighting.preset === 'neon-rain-night') {
      presetEnergy = 0.78;
    } else if (lighting.preset === 'dawn') {
      presetEnergy = 0.72;
    } else if (lighting.preset === 'golden-hour') {
      presetEnergy = 0.96;
    }

    const cityLevel = clamp(0.115 * altFactor * presetEnergy, 0.012, 0.13);
    const cityCutoff = lerp(240, 740, altFactor);
    if (this.cityLp && this.cityGain) {
      safeSetTarget(this.cityLp.frequency, cityCutoff, now, 0.16);
      safeSetTarget(this.cityGain.gain, cityLevel, now, 0.16);
    }

    // Wet avenue / rain downpour shimmer bed from live rainIntensity + surface wetness
    const wetness = clamp(lighting.wetness, 0, 1);
    const rainRate = clamp(lighting.rainIntensity ?? (wetness > 0.5 ? (wetness - 0.5) * 2.0 : 0), 0, 1);
    const rainDrive = Math.max(rainRate, wetness * 0.36);
    const rainBedLevel =
      rainDrive > 0.03
        ? clamp(
            (rainRate * 0.135 + wetness * 0.038) * (0.48 + 0.52 * altFactor),
            0,
            0.165
          )
        : 0;
    if (this.rainBp && this.rainGain) {
      safeSetTarget(this.rainBp.frequency, lerp(1450, 3400, altFactor * 0.65 + rainRate * 0.35), now, 0.2);
      safeSetTarget(this.rainGain.gain, rainBedLevel, now, 0.22);
    }

    // -------------------------------------------------------------------------
    // 5. Rare Atmospheric NYC Taxi Double-Honks & Faraway NYPD Siren Wails
    // -------------------------------------------------------------------------
    if (this.ctx.state === 'running' && !this.muted) {
      this.honkTimer -= safeDt;
      if (this.honkTimer <= 0) {
        const isNight = lighting.preset === 'neon-rain-night';
        this.honkTimer = (isNight ? 16 : 11) + Math.random() * 14;
        if (altitudeAGL < 340) {
          this.playDistantTaxiHonk(altFactor);
        }
      }

      this.sirenTimer -= safeDt;
      if (this.sirenTimer <= 0) {
        const isNight = lighting.preset === 'neon-rain-night';
        this.sirenTimer = (isNight ? 22 : 28) + Math.random() * 24;
        if (altitudeAGL < 420) {
          this.playDistantNypdSiren(altFactor);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 6. Adaptive Vertical Soundtrack Crossfade (Blood Cultures Calm <-> Swing)
    // -------------------------------------------------------------------------
    const stName = state.state;
    let targetIntensity = 0.0;
    if (
      stName === 'swinging' ||
      stName === 'diving' ||
      stName === 'web-zipping' ||
      stName === 'point-launching' ||
      stName === 'wall-running' ||
      stName === 'gliding' ||
      speed > 14.0
    ) {
      targetIntensity = 1.0;
    } else if (!state.grounded && stName !== 'perching' && speed > 9.0) {
      targetIntensity = clamp((speed - 6.0) / 14.0, 0.0, 1.0);
    }

    // Asymmetric musical smoothing: brisk attack on leap/swing, graceful wind-down on landing
    const musicTau =
      targetIntensity > this.musicIntensity ? MUSIC_ATTACK_TAU_S : MUSIC_RELEASE_TAU_S;
    const smoothAlpha = 1 - Math.exp(-safeDt / musicTau);
    this.musicIntensity = clamp(
      this.musicIntensity + (targetIntensity - this.musicIntensity) * smoothAlpha,
      0,
      1
    );

    if (this.musicCalmGain && this.musicSwingGain) {
      // Phase-locked additive crossfade: Swing embeds Calm's exact E-piano & lo-fi drums,
      // so (1 - t) + t = 1.0 keeps shared elements at unity gain with zero midpoint swell!
      const t = this.musicIntensity;
      const calmGain = t >= 0.9999 ? 0 : 1 - t;
      const swingGain = t <= 0.0001 ? 0 : t;
      safeSetTarget(this.musicCalmGain.gain, calmGain, now, 0.045);
      safeSetTarget(this.musicSwingGain.gain, swingGain, now, 0.045);
    }

    this.prevState = state.state;
  }

  /**
   * Cleanly stops all continuous audio generators, disconnects graph nodes,
   * and closes the AudioContext.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.initialized = false;

    this.teardownGraph();

    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') {
      try {
        const res = ctx.close();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            // Ignore close rejection
          });
        }
      } catch {
        // Ignore close error
      }
    }
  }

  // ===========================================================================
  // Internal Graph Construction & Procedural Events
  // ===========================================================================

  private buildAudioGraph(ctx: AudioContext): void {
    // Pre-bake seamless noise buffers once
    this.whiteNoiseBuf = createWhiteNoiseBuffer(ctx, 2.0, 0x1a2b3c4d);
    this.pinkNoiseBufL = createPinkNoiseBuffer(ctx, 3.7, 0x51a7f213);
    this.pinkNoiseBufR = createPinkNoiseBuffer(ctx, 4.1, 0x9e3779b9);
    this.brownNoiseBuf = createBrownNoiseBuffer(ctx, 3.9, 0x2468ace1);

    // Master limiter + master gain
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 12;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.14;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : MASTER_VOLUME;
    this.appliedMuted = this.muted;

    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    const sfxBus = ctx.createGain();
    sfxBus.gain.value = 1.0;
    sfxBus.connect(compressor);

    // Adaptive Vertical Soundtrack Bus -> masterGain (global Mute immediately silences music too)
    const musicBusGain = ctx.createGain();
    musicBusGain.gain.value = 0; // Ramps cleanly up to MUSIC_BUS_VOLUME once both layers start
    musicBusGain.connect(masterGain);

    const tInit = this.musicIntensity;
    const musicCalmGain = ctx.createGain();
    musicCalmGain.gain.value = 1 - tInit;
    musicCalmGain.connect(musicBusGain);

    const musicSwingGain = ctx.createGain();
    musicSwingGain.gain.value = tInit;
    musicSwingGain.connect(musicBusGain);

    this.compressor = compressor;
    this.masterGain = masterGain;
    this.sfxBus = sfxBus;
    this.musicBusGain = musicBusGain;
    this.musicCalmGain = musicCalmGain;
    this.musicSwingGain = musicSwingGain;
    this.appliedMusicEnabled = this.musicEnabled;

    // --- Continuous 1: Dual Stereo Bandpass Wind Rush ---
    const windSrcL = ctx.createBufferSource();
    windSrcL.buffer = this.pinkNoiseBufL;
    windSrcL.loop = true;

    const windBpL = ctx.createBiquadFilter();
    windBpL.type = 'bandpass';
    windBpL.frequency.value = WIND_MIN_FREQ;
    windBpL.Q.value = 1.25;

    const windGainL = ctx.createGain();
    windGainL.gain.value = 0;

    const windOutL = createStereoOutput(ctx, -0.66, compressor);
    windSrcL.connect(windBpL);
    windBpL.connect(windGainL);
    windGainL.connect(windOutL.input);
    windSrcL.start();

    const windSrcR = ctx.createBufferSource();
    windSrcR.buffer = this.pinkNoiseBufR;
    windSrcR.loop = true;

    const windBpR = ctx.createBiquadFilter();
    windBpR.type = 'bandpass';
    windBpR.frequency.value = WIND_MIN_FREQ * 1.11;
    windBpR.Q.value = 1.2;

    const windGainR = ctx.createGain();
    windGainR.gain.value = 0;

    const windOutR = createStereoOutput(ctx, 0.66, compressor);
    windSrcR.connect(windBpR);
    windBpR.connect(windGainR);
    windGainR.connect(windOutR.input);
    windSrcR.start();

    this.windSrcL = windSrcL;
    this.windSrcR = windSrcR;
    this.windBpL = windBpL;
    this.windBpR = windBpR;
    this.windGainL = windGainL;
    this.windGainR = windGainR;
    this.windPanL = windOutL.panner;
    this.windPanR = windOutR.panner;

    // --- Continuous 2: Deep Sub-Bass Dive Roar (60Hz LP) ---
    const diveSrc = ctx.createBufferSource();
    diveSrc.buffer = this.brownNoiseBuf;
    diveSrc.loop = true;

    const diveLp = ctx.createBiquadFilter();
    diveLp.type = 'lowpass';
    diveLp.frequency.value = DIVE_ROAR_BASE_FREQ;
    diveLp.Q.value = 1.45;

    const diveGain = ctx.createGain();
    diveGain.gain.value = 0;

    diveSrc.connect(diveLp);
    diveLp.connect(diveGain);
    diveGain.connect(compressor);
    diveSrc.start();

    this.diveSrc = diveSrc;
    this.diveLp = diveLp;
    this.diveGain = diveGain;

    // --- Continuous 3: High-G Silk Cable Tension Shimmer ---
    const silkMasterGain = ctx.createGain();
    silkMasterGain.gain.value = 0;
    const silkOut = createStereoOutput(ctx, 0, compressor);
    silkMasterGain.connect(silkOut.input);

    const silkNoiseSrc = ctx.createBufferSource();
    silkNoiseSrc.buffer = this.pinkNoiseBufL;
    silkNoiseSrc.loop = true;

    const silkBp1 = ctx.createBiquadFilter();
    silkBp1.type = 'bandpass';
    silkBp1.frequency.value = 960;
    silkBp1.Q.value = 9.5;

    const silkBp2 = ctx.createBiquadFilter();
    silkBp2.type = 'bandpass';
    silkBp2.frequency.value = 1720;
    silkBp2.Q.value = 11.0;

    const silkNoiseGain = ctx.createGain();
    silkNoiseGain.gain.value = 0;

    silkNoiseSrc.connect(silkBp1);
    silkNoiseSrc.connect(silkBp2);
    silkBp1.connect(silkNoiseGain);
    silkBp2.connect(silkNoiseGain);
    silkNoiseGain.connect(silkMasterGain);
    silkNoiseSrc.start();

    const silkOsc = ctx.createOscillator();
    silkOsc.type = 'triangle';
    silkOsc.frequency.value = 320;

    const silkOscGain = ctx.createGain();
    silkOscGain.gain.value = 0;
    silkOsc.connect(silkOscGain);
    silkOscGain.connect(silkMasterGain);
    silkOsc.start();

    this.silkNoiseSrc = silkNoiseSrc;
    this.silkBp1 = silkBp1;
    this.silkBp2 = silkBp2;
    this.silkOsc = silkOsc;
    this.silkOscGain = silkOscGain;
    this.silkNoiseGain = silkNoiseGain;
    this.silkMasterGain = silkMasterGain;
    this.silkPanner = silkOut.panner;

    // --- Continuous 4: Manhattan Warm Avenue Traffic Ambience ---
    const citySrc = ctx.createBufferSource();
    citySrc.buffer = this.brownNoiseBuf;
    citySrc.loop = true;

    const cityLp = ctx.createBiquadFilter();
    cityLp.type = 'lowpass';
    cityLp.frequency.value = 520;
    cityLp.Q.value = 0.7;

    const cityWarmth = ctx.createBiquadFilter();
    cityWarmth.type = 'peaking';
    cityWarmth.frequency.value = 185;
    cityWarmth.Q.value = 0.9;
    cityWarmth.gain.value = 4.5;

    const cityGain = ctx.createGain();
    cityGain.gain.value = 0;

    citySrc.connect(cityLp);
    cityLp.connect(cityWarmth);
    cityWarmth.connect(cityGain);
    cityGain.connect(compressor);
    citySrc.start(0, 1.3);

    this.citySrc = citySrc;
    this.cityLp = cityLp;
    this.cityWarmth = cityWarmth;
    this.cityGain = cityGain;

    // --- Continuous 5: Wet Avenue / Rain Shimmer Bed ---
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = this.pinkNoiseBufR;
    rainSrc.loop = true;

    const rainBp = ctx.createBiquadFilter();
    rainBp.type = 'bandpass';
    rainBp.frequency.value = 2400;
    rainBp.Q.value = 0.65;

    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;

    rainSrc.connect(rainBp);
    rainBp.connect(rainGain);
    rainGain.connect(compressor);
    rainSrc.start(0, 0.7);

    this.rainSrc = rainSrc;
    this.rainBp = rainBp;
    this.rainGain = rainGain;
  }

  private getPlayableContext(): AudioContext | null {
    if (this.disposed || this.muted || !this.ctx || !this.initialized) return null;
    if (this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  private applyMuteState(): void {
    this.appliedMuted = this.muted;
    if (!this.ctx || !this.masterGain || this.ctx.state === 'closed') return;

    const now = this.ctx.currentTime;
    const gainParam = this.masterGain.gain;

    if (this.muted) {
      // Immediately zero master gain even while suspended/interrupted so zero audio bleeds on resume
      if (Number.isFinite(now)) {
        gainParam.cancelScheduledValues(now);
        gainParam.setValueAtTime(0, now);
      }
      gainParam.value = 0;
    } else {
      if (Number.isFinite(now)) {
        gainParam.cancelScheduledValues(now);
      }
      if (this.ctx.state === 'running') {
        safeSetTarget(gainParam, MASTER_VOLUME, now, 0.025);
      } else {
        if (Number.isFinite(now)) {
          gainParam.setValueAtTime(MASTER_VOLUME, now);
        }
        gainParam.value = MASTER_VOLUME;
      }
    }
  }

  private applyMusicEnableState(): void {
    this.appliedMusicEnabled = this.musicEnabled;
    if (!this.ctx || !this.musicBusGain || this.ctx.state === 'closed') return;

    const now = this.ctx.currentTime;
    const gainParam = this.musicBusGain.gain;

    if (!this.musicEnabled) {
      if (this.ctx.state === 'running' && Number.isFinite(now)) {
        const current = clamp(gainParam.value, 0, 1);
        gainParam.cancelScheduledValues(now);
        gainParam.setValueAtTime(current, now);
        safeSetTarget(gainParam, 0, now, 0.045);
      } else {
        if (Number.isFinite(now)) {
          gainParam.cancelScheduledValues(now);
          gainParam.setValueAtTime(0, now);
        }
        gainParam.value = 0;
      }
    } else if (this.musicStarted) {
      if (this.ctx.state === 'running' && Number.isFinite(now)) {
        const current = clamp(gainParam.value, 0, 1);
        gainParam.cancelScheduledValues(now);
        gainParam.setValueAtTime(current, now);
        safeSetTarget(gainParam, MUSIC_BUS_VOLUME, now, 0.08);
      } else {
        if (Number.isFinite(now)) {
          gainParam.cancelScheduledValues(now);
          gainParam.setValueAtTime(MUSIC_BUS_VOLUME, now);
        }
        gainParam.value = MUSIC_BUS_VOLUME;
      }
    }
  }

  private async fetchAndDecodeAudio(
    ctx: AudioContext,
    url: string,
    signal?: AbortSignal
  ): Promise<AudioBuffer | null> {
    if (typeof fetch !== 'function') return null;

    const response = await fetch(url, signal ? { signal } : undefined);
    if (!response.ok) return null;

    const arrayBuffer = await response.arrayBuffer();
    if (this.disposed || this.ctx !== ctx || ctx.state === 'closed') return null;
    if (arrayBuffer.byteLength === 0) return null;

    return await new Promise<AudioBuffer | null>((resolve) => {
      try {
        const maybePromise = ctx.decodeAudioData(
          arrayBuffer,
          (decoded) => resolve(decoded),
          () => resolve(null)
        );
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (decoded) => resolve(decoded),
            () => resolve(null)
          );
        }
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * Fetches and decodes both adaptive soundtrack stems in parallel, then launches
   * both looping AudioBufferSourceNodes at the exact same future hardware clock
   * timestamp (`ctx.currentTime + 0.05`) so they remain 100% beat-locked forever.
   * Silently falls back if offline, headless, or audio assets are unavailable.
   */
  private async loadAndStartAdaptiveMusic(ctx: AudioContext): Promise<void> {
    let abortCtrl: AbortController | null = null;
    if (typeof AbortController !== 'undefined') {
      abortCtrl = new AbortController();
      this.musicAbortController = abortCtrl;
    }

    try {
      const [calmBuf, swingBuf] = await Promise.all([
        this.fetchAndDecodeAudio(ctx, MUSIC_CALM_URL, abortCtrl?.signal),
        this.fetchAndDecodeAudio(ctx, MUSIC_SWING_URL, abortCtrl?.signal),
      ]);

      if (this.musicAbortController === abortCtrl) {
        this.musicAbortController = null;
      }

      if (
        this.disposed ||
        !this.initialized ||
        this.ctx !== ctx ||
        ctx.state === 'closed' ||
        !this.musicBusGain ||
        !this.musicCalmGain ||
        !this.musicSwingGain
      ) {
        return;
      }

      if (!calmBuf || !swingBuf || calmBuf.duration <= 0 || swingBuf.duration <= 0) {
        return;
      }

      const loopDuration = Math.min(calmBuf.duration, swingBuf.duration);

      const calmSrc = ctx.createBufferSource();
      calmSrc.buffer = calmBuf;
      calmSrc.loop = true;
      calmSrc.loopStart = 0;
      calmSrc.loopEnd = loopDuration;
      calmSrc.connect(this.musicCalmGain);

      const swingSrc = ctx.createBufferSource();
      swingSrc.buffer = swingBuf;
      swingSrc.loop = true;
      swingSrc.loopStart = 0;
      swingSrc.loopEnd = loopDuration;
      swingSrc.connect(this.musicSwingGain);

      const now = ctx.currentTime;
      const t0 = now + MUSIC_START_OFFSET_S;

      const tStart = this.musicIntensity;
      const initCalm = tStart >= 0.9999 ? 0 : 1 - tStart;
      const initSwing = tStart <= 0.0001 ? 0 : tStart;

      this.musicCalmGain.gain.cancelScheduledValues(now);
      this.musicCalmGain.gain.setValueAtTime(initCalm, now);
      this.musicSwingGain.gain.cancelScheduledValues(now);
      this.musicSwingGain.gain.setValueAtTime(initSwing, now);

      this.musicBusGain.gain.cancelScheduledValues(now);
      this.musicBusGain.gain.setValueAtTime(0, now);
      if (this.musicEnabled) {
        this.musicBusGain.gain.setValueAtTime(0.0001, t0);
        this.musicBusGain.gain.linearRampToValueAtTime(MUSIC_BUS_VOLUME, t0 + MUSIC_FADE_IN_S);
      }

      // Start BOTH stems on the exact same sample clock timestamp (100% beat-locked & phase-aligned)
      calmSrc.start(t0);
      swingSrc.start(t0);

      this.musicCalmSrc = calmSrc;
      this.musicSwingSrc = swingSrc;
      this.musicStarted = true;
    } catch {
      if (this.musicAbortController === abortCtrl) {
        this.musicAbortController = null;
      }
      // Graceful silent fallback when offline/headless or soundtrack assets cannot be decoded
    }
  }

  /**
   * Cinematic Dive Pullout Whoosh when slingshotting out of a high-speed dive.
   */
  private playDivePulloutWhoosh(intensity: number): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBufL) return;

    const now = ctx.currentTime;
    const level = clamp(intensity, 0.2, 1.0);
    const dur = 0.36 + level * 0.16;

    // Sweeping pressurized air-compression rush
    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBufL;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.75;
    bp.frequency.setValueAtTime(145, now);
    bp.frequency.exponentialRampToValueAtTime(980 + level * 420, now + dur * 0.42);
    bp.frequency.exponentialRampToValueAtTime(290, now + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22 + level * 0.24, now + dur * 0.3);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    gain.gain.linearRampToValueAtTime(0, now + dur + 0.02);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.sfxBus);
    src.start(now, Math.random() * 1.5, dur + 0.03);
    src.onended = () => {
      gain.disconnect();
    };

    // Sub-bass G-force gravity swell
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92 + level * 20, now);
    sub.frequency.exponentialRampToValueAtTime(40, now + dur * 0.72);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.14 + level * 0.16, now + 0.045);
    subGain.gain.exponentialRampToValueAtTime(0.0008, now + dur * 0.78);
    subGain.gain.linearRampToValueAtTime(0, now + dur * 0.82);

    sub.connect(subGain);
    subGain.connect(this.sfxBus);
    sub.start(now);
    sub.stop(now + dur * 0.85);
    sub.onended = () => {
      subGain.disconnect();
    };
  }

  /**
   * Subtle, atmospheric distant NYC yellow cab dual-tone double-honk with street-canyon echo.
   */
  private playDistantTaxiHonk(altFactor: number): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus) return;

    const now = ctx.currentTime;
    const volume = clamp((0.016 + Math.random() * 0.016) * (0.25 + 0.75 * altFactor), 0.004, 0.034);
    const pan = (Math.random() * 2 - 1) * 0.78;
    const baseFreq = 325 + Math.random() * 55; // F4/E4 classic horn fundamental
    const upperFreq = baseFreq * (1.24 + Math.random() * 0.03); // Major third dual-horn

    const out = createStereoOutput(ctx, pan, this.sfxBus).input;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = lerp(620, 1080, altFactor);
    filter.Q.value = 1.65;
    filter.connect(out);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);

    // Classic Manhattan double-tap "beep-beep!"
    const tap1Len = 0.085 + Math.random() * 0.035;
    const gap = 0.065 + Math.random() * 0.035;
    const tap2Start = now + tap1Len + gap;
    const tap2Len = 0.12 + Math.random() * 0.06;

    // First tap
    env.gain.linearRampToValueAtTime(volume, now + 0.012);
    env.gain.setValueAtTime(volume * 0.92, now + tap1Len - 0.012);
    env.gain.linearRampToValueAtTime(0.0001, now + tap1Len);

    // Second tap
    env.gain.setValueAtTime(0.0001, tap2Start);
    env.gain.linearRampToValueAtTime(volume * 0.95, tap2Start + 0.014);
    env.gain.setValueAtTime(volume * 0.85, tap2Start + tap2Len - 0.016);
    env.gain.linearRampToValueAtTime(0.0001, tap2Start + tap2Len);

    // Faint canyon reflection tail (always strictly after tap 2 ends)
    const echoStart = tap2Start + tap2Len + 0.075;
    env.gain.setValueAtTime(0.0001, echoStart);
    env.gain.linearRampToValueAtTime(volume * 0.24, echoStart + 0.025);
    env.gain.exponentialRampToValueAtTime(0.0001, echoStart + 0.15);
    env.gain.linearRampToValueAtTime(0, echoStart + 0.16);

    env.connect(filter);

    const totalEnd = echoStart + 0.18;
    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(baseFreq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(upperFreq, now);

    osc1.connect(env);
    osc2.connect(env);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(totalEnd);
    osc2.stop(totalEnd);
    osc2.onended = () => {
      env.disconnect();
      filter.disconnect();
      out.disconnect();
    };
  }

  /**
   * Soft, faraway NYPD siren wail echoing through Manhattan avenues.
   * Heavily distance-filtered and gently faded so it stays atmospheric, never piercing.
   */
  private playDistantNypdSiren(altFactor: number): void {
    const ctx = this.getPlayableContext();
    if (!ctx || !this.sfxBus) return;

    const now = ctx.currentTime;
    const duration = 3.2 + Math.random() * 1.6;
    const peakGain = clamp(
      (0.011 + Math.random() * 0.011) * (0.3 + 0.7 * altFactor),
      0.003,
      0.024
    );

    const startPan = (Math.random() * 2 - 1) * 0.75;
    const endPan = clamp(startPan + (Math.random() > 0.5 ? 0.35 : -0.35), -0.88, 0.88);
    const out = createStereoOutput(ctx, startPan, this.sfxBus);
    if (out.panner) {
      out.panner.pan.linearRampToValueAtTime(endPan, now + duration);
    }

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = lerp(680, 1020, altFactor);
    filter.Q.value = 1.9;
    filter.connect(out.input);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peakGain, now + duration * 0.28);
    env.gain.setValueAtTime(peakGain * 0.88, now + duration * 0.65);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    env.gain.linearRampToValueAtTime(0, now + duration + 0.02);
    env.connect(filter);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    const lowHz = 610 + Math.random() * 55;
    const highHz = 1140 + Math.random() * 130;

    // Gentle dual-cycle wail with slight Doppler drop
    osc.frequency.setValueAtTime(lowHz, now);
    osc.frequency.exponentialRampToValueAtTime(highHz, now + duration * 0.26);
    osc.frequency.exponentialRampToValueAtTime(lowHz * 0.98, now + duration * 0.54);
    osc.frequency.exponentialRampToValueAtTime(highHz * 0.96, now + duration * 0.78);
    osc.frequency.exponentialRampToValueAtTime(lowHz * 0.94, now + duration);

    osc.connect(env);
    osc.start(now);
    osc.stop(now + duration + 0.04);
    osc.onended = () => {
      env.disconnect();
      filter.disconnect();
      out.input.disconnect();
    };
  }

  private teardownGraph(): void {
    const stopSource = (node: AudioScheduledSourceNode | null): void => {
      if (!node) return;
      try {
        node.stop();
      } catch {
        // Already stopped
      }
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    };

    const disconnectNode = (node: AudioNode | null): void => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    };

    if (this.musicAbortController) {
      try {
        this.musicAbortController.abort();
      } catch {
        // Ignore abort failure
      }
      this.musicAbortController = null;
    }

    stopSource(this.musicCalmSrc);
    stopSource(this.musicSwingSrc);
    stopSource(this.windSrcL);
    stopSource(this.windSrcR);
    stopSource(this.diveSrc);
    stopSource(this.silkNoiseSrc);
    stopSource(this.silkOsc);
    stopSource(this.citySrc);
    stopSource(this.rainSrc);

    disconnectNode(this.musicCalmGain);
    disconnectNode(this.musicSwingGain);
    disconnectNode(this.musicBusGain);
    disconnectNode(this.windBpL);
    disconnectNode(this.windBpR);
    disconnectNode(this.windGainL);
    disconnectNode(this.windGainR);
    disconnectNode(this.windPanL);
    disconnectNode(this.windPanR);
    disconnectNode(this.diveLp);
    disconnectNode(this.diveGain);
    disconnectNode(this.silkBp1);
    disconnectNode(this.silkBp2);
    disconnectNode(this.silkOscGain);
    disconnectNode(this.silkNoiseGain);
    disconnectNode(this.silkMasterGain);
    disconnectNode(this.silkPanner);
    disconnectNode(this.cityLp);
    disconnectNode(this.cityWarmth);
    disconnectNode(this.cityGain);
    disconnectNode(this.rainBp);
    disconnectNode(this.rainGain);
    disconnectNode(this.sfxBus);
    disconnectNode(this.compressor);
    disconnectNode(this.masterGain);

    this.musicCalmSrc = null;
    this.musicSwingSrc = null;
    this.musicCalmGain = null;
    this.musicSwingGain = null;
    this.musicBusGain = null;
    this.musicLoadStarted = false;
    this.musicStarted = false;
    this.windSrcL = null;
    this.windSrcR = null;
    this.windBpL = null;
    this.windBpR = null;
    this.windGainL = null;
    this.windGainR = null;
    this.windPanL = null;
    this.windPanR = null;
    this.diveSrc = null;
    this.diveLp = null;
    this.diveGain = null;
    this.silkNoiseSrc = null;
    this.silkBp1 = null;
    this.silkBp2 = null;
    this.silkOsc = null;
    this.silkOscGain = null;
    this.silkNoiseGain = null;
    this.silkMasterGain = null;
    this.silkPanner = null;
    this.citySrc = null;
    this.cityLp = null;
    this.cityWarmth = null;
    this.cityGain = null;
    this.rainSrc = null;
    this.rainBp = null;
    this.rainGain = null;
    this.sfxBus = null;
    this.compressor = null;
    this.masterGain = null;

    this.whiteNoiseBuf = null;
    this.pinkNoiseBufL = null;
    this.pinkNoiseBufR = null;
    this.brownNoiseBuf = null;
  }
}
