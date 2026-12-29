import * as THREE from 'three';
import type { LightingState, TimeOfDayPreset } from '../types';

const WATER_PLANE_SIZE = 48000;
const WATER_PLANE_SEGMENTS = 96;
const WATER_NORMAL_MAP_SIZE = 512;
const WATER_NORMAL_MAP_BITS = 9; // 2^9 = 512
const WATER_NORMAL_MAP_MASK = WATER_NORMAL_MAP_SIZE - 1;
const WATER_TARGET_RMS_SLOPE = 0.27; // Cox-Munk calibrated per-axis RMS slope at mip 0

// ---------------------------------------------------------------------------
// Seamless 512x512 Multi-Octave Turbulent FBM + Choppy Wave Normal-Map Synth
// ---------------------------------------------------------------------------

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v | 0;
}

/** Precomputes bit-reversal and positive-angle IFFT twiddle tables for radix-2 512-pt FFT. */
function buildFftTables(): {
  bitRev: Uint16Array;
  cosTab: Float32Array;
  sinTab: Float32Array;
} {
  const n = WATER_NORMAL_MAP_SIZE;
  const bits = WATER_NORMAL_MAP_BITS;
  const bitRev = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>>= 1;
    }
    bitRev[i] = rev;
  }

  const half = n >> 1;
  const cosTab = new Float32Array(half);
  const sinTab = new Float32Array(half);
  const twoPiOverN = (Math.PI * 2) / n;
  for (let k = 0; k < half; k++) {
    const angle = twoPiOverN * k; // Positive exponent for Inverse FFT
    cosTab[k] = Math.cos(angle);
    sinTab[k] = Math.sin(angle);
  }
  return { bitRev, cosTab, sinTab };
}

/** Contiguous in-place 1D radix-2 Cooley-Tukey IFFT on slice [offset .. offset + 511]. */
function ifft1dContiguous(
  re: Float32Array,
  im: Float32Array,
  offset: number,
  bitRev: Uint16Array,
  cosTab: Float32Array,
  sinTab: Float32Array
): void {
  const n = WATER_NORMAL_MAP_SIZE;

  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const idxI = offset + i;
      const idxJ = offset + j;
      const tr = re[idxI];
      const ti = im[idxI];
      re[idxI] = re[idxJ];
      im[idxI] = im[idxJ];
      re[idxJ] = tr;
      im[idxJ] = ti;
    }
  }

  for (let len = 2, stage = 1; len <= n; len <<= 1, stage++) {
    const halfLen = len >> 1;
    const step = n >> stage;
    for (let start = 0; start < n; start += len) {
      const base = offset + start;
      for (let j = 0; j < halfLen; j++) {
        const twIdx = j * step;
        const wr = cosTab[twIdx];
        const wi = sinTab[twIdx];

        const idxA = base + j;
        const idxB = idxA + halfLen;
        const br = re[idxB];
        const bi = im[idxB];

        const tr = wr * br - wi * bi;
        const ti = wr * bi + wi * br;

        const ar = re[idxA];
        const ai = im[idxA];
        re[idxA] = ar + tr;
        im[idxA] = ai + ti;
        re[idxB] = ar - tr;
        im[idxB] = ai - ti;
      }
    }
  }
}

/** Fast L1-cache-friendly 2D in-place IFFT (rows contiguous, columns via 2KB scratch buffer). */
function ifft2dInPlace(
  re: Float32Array,
  im: Float32Array,
  colRe: Float32Array,
  colIm: Float32Array,
  bitRev: Uint16Array,
  cosTab: Float32Array,
  sinTab: Float32Array
): void {
  const n = WATER_NORMAL_MAP_SIZE;

  for (let y = 0; y < n; y++) {
    ifft1dContiguous(re, im, y * n, bitRev, cosTab, sinTab);
  }

  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      const idx = y * n + x;
      colRe[y] = re[idx];
      colIm[y] = im[idx];
    }
    ifft1dContiguous(colRe, colIm, 0, bitRev, cosTab, sinTab);
    for (let y = 0; y < n; y++) {
      const idx = y * n + x;
      re[idx] = colRe[y];
      im[idx] = colIm[y];
    }
  }
}

/** Periodic bilinear lookup with exact bitmask wrap across 512x512 tile boundaries. */
function sampleBilinearWrap(field: Float32Array, x: number, y: number): number {
  const n = WATER_NORMAL_MAP_SIZE;
  const mask = WATER_NORMAL_MAP_MASK;
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;

  const x0 = fx & mask;
  const x1 = (x0 + 1) & mask;
  const y0 = (fy & mask) * n;
  const y1 = ((fy + 1) & mask) * n;

  const a = field[y0 + x0];
  const b = field[y0 + x1];
  const c = field[y1 + x0];
  const d = field[y1 + x1];

  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * ty;
}

/**
 * Synthesizes a 100% seamlessly tileable 512x512 multi-octave turbulent FBM + Tessendorf
 * choppy-wave heightfield and encodes its isotropic 3x3 Scharr tangent-space normals (RGB)
 * plus normalized crest height (A) into a hardware-mipmapped RGBA DataTexture.
 *
 * Zero directional wave striping: tens of thousands of isotropic 2D spectral modes with
 * independent random phases replace periodic 1D plane-wave sums; hardware anisotropic
 * trilinear mipmapping eliminates grazing-angle aliasing and feeds Toksvig roughness variance.
 */
function createSeamlessWaterNormalMap(): THREE.DataTexture {
  const n = WATER_NORMAL_MAP_SIZE;
  const half = n >> 1;
  const mask = WATER_NORMAL_MAP_MASK;
  const count = n * n;

  const { bitRev, cosTab, sinTab } = buildFftTables();

  // Precompute 1D radial spectrum tables (0.25-wavenumber resolution, < 0.1ms) to eliminate
  // transcendental pow/exp calls inside the 2D spectral synthesis loop.
  const maxK = 220;
  const maxK2 = maxK * maxK;
  const lutLen = maxK * 4 + 4;
  const ampHLut = new Float32Array(lutLen);
  const ampTLut = new Float32Array(lutLen);
  const chopInvKLut = new Float32Array(lutLen);
  for (let i = 1; i < lutLen; i++) {
    const k = i * 0.25;
    if (k >= 1.8 && k <= maxK) {
      // 1) Primary multi-octave 100% isotropic Phillips/FBM wave cascade (zero directional stripes)
      const hpH = smoothstep01(1.8, 4.8, k);
      const lpH = Math.exp(-((k / 152.0) * (k / 152.0)));
      ampHLut[i] = (hpH * lpH) / Math.pow(k, 1.9);

      // 2) Secondary independent 100% isotropic turbulent FBM micro-chop spectrum
      const hpT = smoothstep01(5.2, 13.5, k);
      const lpT = Math.exp(-((k / 186.0) * (k / 186.0)));
      ampTLut[i] = (hpT * lpT) / Math.pow(k, 1.72);

      // 3) Band-limited Tessendorf horizontal chop factor (sharpens crests cleanly without folding)
      const chopBand = smoothstep01(2.0, 5.2, k) * Math.exp(-((k / 42.0) * (k / 42.0)));
      chopInvKLut[i] = chopBand > 1e-4 ? chopBand / k : 0;
    }
  }

  // Pack two real fields per complex 2D IFFT via Hermitian conjugate linearity:
  //   IFFT #1: Re = primary Phillips/FBM wave field H, Im = secondary turbulent micro-chop T
  //   IFFT #2: Re = Tessendorf chop displacement Dx,   Im = Tessendorf chop displacement Dy
  const re1 = new Float32Array(count);
  const im1 = new Float32Array(count);
  const re2 = new Float32Array(count);
  const im2 = new Float32Array(count);

  // Fast inline Mulberry32 + unit-variance 3-uniform Irwin-Hall variate (zero trig/log overhead;
  // by CLT across ~76,000 independent 2D modes, the resulting IFFT wave field is exact Gaussian)
  let rng = 0x5a73c91d >>> 0;
  const inv2p32 = 1 / 4294967296;
  const nextUnitRand = (): number => {
    rng = (rng + 0x6d2b79f5) >>> 0;
    let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) * inv2p32;
  };
  const nextGaussApprox = (): number => (nextUnitRand() + nextUnitRand() + nextUnitRand() - 1.5) * 2.0;

  for (let v = 0; v < n; v++) {
    const vConj = (n - v) & mask;
    const ky = v <= half ? v : v - n;
    const ky2 = ky * ky;
    const rowOff = v * n;
    const rowConjOff = vConj * n;

    for (let u = 0; u < n; u++) {
      const uConj = (n - u) & mask;
      // Visit every conjugate pair {(u,v), (uConj,vConj)} strictly once (skip self-conjugates)
      if (u > uConj || (u === uConj && v >= vConj)) {
        continue;
      }

      const kx = u <= half ? u : u - n;
      const k2 = kx * kx + ky2;
      if (k2 < 3.24 || k2 > maxK2) {
        // Skip k < 1.8 (eliminates 1-cycle tile-repeat macro blobs) and k > 220 (clean Nyquist margin)
        continue;
      }

      const lutIdx = (Math.sqrt(k2) * 4.0 + 0.5) | 0;
      const ampH = ampHLut[lutIdx];
      const ampT = ampTLut[lutIdx];

      const ar = nextGaussApprox() * ampH;
      const ai = nextGaussApprox() * ampH;
      const br = nextGaussApprox() * ampT;
      const bi = nextGaussApprox() * ampT;

      const idx = rowOff + u;
      const conjIdx = rowConjOff + uConj;

      // C1_hat = H_hat + i * T_hat (both Hermitian -> IFFT yields H + i*T)
      re1[idx] = ar - bi;
      im1[idx] = ai + br;
      re1[conjIdx] = ar + bi;
      im1[conjIdx] = -ai + br;

      // Tessendorf horizontal chop displacement spectra Dx_hat, Dy_hat = (-i * k_vec / |k|) * H_hat
      const invK = chopInvKLut[lutIdx];
      if (invK > 0) {
        const dxr = kx * invK * ai;
        const dxi = -kx * invK * ar;
        const dyr = ky * invK * ai;
        const dyi = -ky * invK * ar;

        re2[idx] = dxr - dyi;
        im2[idx] = dxi + dyr;
        re2[conjIdx] = dxr + dyi;
        im2[conjIdx] = -dxi + dyr;
      }
    }
  }

  const colRe = new Float32Array(n);
  const colIm = new Float32Array(n);
  ifft2dInPlace(re1, im1, colRe, colIm, bitRev, cosTab, sinTab);
  ifft2dInPlace(re2, im2, colRe, colIm, bitRev, cosTab, sinTab);

  // Normalize H (re1), T (im1), and isotropic chop displacement (re2, im2) to unit RMS
  let sumH2 = 0;
  let sumT2 = 0;
  let sumD2 = 0;
  for (let i = 0; i < count; i++) {
    const h = re1[i];
    const t = im1[i];
    const dx = re2[i];
    const dy = im2[i];
    sumH2 += h * h;
    sumT2 += t * t;
    sumD2 += dx * dx + dy * dy;
  }
  const invRmsH = 1.0 / Math.max(Math.sqrt(sumH2 / count), 1e-6);
  const invRmsT = 1.0 / Math.max(Math.sqrt(sumT2 / count), 1e-6);
  const invRmsD = 1.0 / Math.max(Math.sqrt(sumD2 / (2 * count)), 1e-6);

  for (let i = 0; i < count; i++) {
    re1[i] *= invRmsH;
    im1[i] *= invRmsT;
    re2[i] *= invRmsD;
    im2[i] *= invRmsD;
  }

  // Apply fold-free Eulerian choppy crest advection + ridged turbulent micro-facets
  const height = new Float32Array(count);
  const chopPixels = 3.0;
  let meanH = 0;

  for (let y = 0; y < n; y++) {
    const rowOff = y * n;
    for (let x = 0; x < n; x++) {
      const idx = rowOff + x;
      const dx = re2[idx];
      const dy = im2[idx];

      const hWarped = sampleBilinearWrap(re1, x + chopPixels * dx, y + chopPixels * dy);
      const tWarped = sampleBilinearWrap(
        im1,
        x + chopPixels * 0.62 * dx,
        y + chopPixels * 0.62 * dy
      );

      // Gentle trochoidal peak sharpening (wider smooth troughs, crisper faceted crests)
      const hShaped = hWarped + 0.075 * (hWarped * hWarped - 1.0);
      const tRidged = tWarped * 0.72 + (0.78 - Math.abs(tWarped)) * 0.28;
      const combined = hShaped * 0.78 + tRidged * 0.22;

      height[idx] = combined;
      meanH += combined;
    }
  }

  meanH /= count;
  let varH = 0;
  for (let i = 0; i < count; i++) {
    const d = height[i] - meanH;
    height[i] = d;
    varH += d * d;
  }
  const invStdH = 1.0 / Math.max(Math.sqrt(varH / count), 1e-6);
  for (let i = 0; i < count; i++) {
    height[i] *= invStdH;
  }

  // Compute rotationally isotropic 3x3 Scharr derivatives with exact periodic wrapping
  const gradX = new Float32Array(count);
  const gradY = new Float32Array(count);
  let sumGrad2 = 0;

  for (let y = 0; y < n; y++) {
    const ym = ((y - 1) & mask) * n;
    const y0 = y * n;
    const yp = ((y + 1) & mask) * n;

    for (let x = 0; x < n; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;

      const hTL = height[ym + xm];
      const hTC = height[ym + x];
      const hTR = height[ym + xp];
      const hML = height[y0 + xm];
      const hMR = height[y0 + xp];
      const hBL = height[yp + xm];
      const hBC = height[yp + x];
      const hBR = height[yp + xp];

      const gx = (3.0 * (hTR - hTL) + 10.0 * (hMR - hML) + 3.0 * (hBR - hBL)) * 0.03125;
      const gy = (3.0 * (hBL - hTL) + 10.0 * (hBC - hTC) + 3.0 * (hBR - hTR)) * 0.03125;

      const idx = y0 + x;
      gradX[idx] = gx;
      gradY[idx] = gy;
      sumGrad2 += gx * gx + gy * gy;
    }
  }

  const rmsGrad = Math.max(Math.sqrt(sumGrad2 / (2 * count)), 1e-6);
  const slopeScale = WATER_TARGET_RMS_SLOPE / rmsGrad;

  // Encode tangent-space normal (RGB using zero-bias 128/127 mapping) + crest height (A)
  const rgba = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const sx = -gradX[i] * slopeScale;
    const sy = -gradY[i] * slopeScale;
    const invLen = 1.0 / Math.sqrt(sx * sx + sy * sy + 1.0);
    const nx = sx * invLen;
    const ny = sy * invLen;
    const nz = invLen;

    const p = i * 4;
    rgba[p] = clampByte(Math.round(nx * 127.0 + 128.0));
    rgba[p + 1] = clampByte(Math.round(ny * 127.0 + 128.0));
    rgba[p + 2] = clampByte(Math.round(nz * 127.0 + 128.0));
    rgba[p + 3] = clampByte(Math.round((0.5 + 0.165 * height[i]) * 255.0));
  }

  const texture = new THREE.DataTexture(
    rgba,
    n,
    n,
    THREE.RGBAFormat,
    THREE.UnsignedByteType
  );
  texture.name = 'nyc_water_seamless_normal_512';
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.flipY = false;
  texture.needsUpdate = true;

  return texture;
}

// ---------------------------------------------------------------------------
// Preset-Synchronized Atmospheric Reflection Palettes (Zero Per-Frame Allocs)
// ---------------------------------------------------------------------------

interface WaterSkyPalette {
  zenith: THREE.Color;
  midSky: THREE.Color;
  antiSolar: THREE.Color;
  sunScatter: THREE.Color;
  cloudLit: THREE.Color;
  cloudShadow: THREE.Color;
  cloudUnderGlow: THREE.Color;
  urbanGlow: THREE.Color;
  mieStrength: number;
  cloudCoverage: number;
  cloudUnderGlowStrength: number;
  urbanGlowStrength: number;
  windBase: number;
}

const PRESET_SKY_PALETTES: Record<TimeOfDayPreset, WaterSkyPalette> = {
  'golden-hour': {
    zenith: new THREE.Color(0x1a2a64),
    midSky: new THREE.Color(0x4b6ba8),
    antiSolar: new THREE.Color(0x8f5f7e),
    sunScatter: new THREE.Color(0xff9d47),
    cloudLit: new THREE.Color(0xffad58),
    cloudShadow: new THREE.Color(0x4d4368),
    cloudUnderGlow: new THREE.Color(0xff8038),
    urbanGlow: new THREE.Color(0xeb8d3f),
    mieStrength: 1.35,
    cloudCoverage: 0.46,
    cloudUnderGlowStrength: 0.55,
    urbanGlowStrength: 0.44,
    windBase: 0.94,
  },
  midday: {
    zenith: new THREE.Color(0x1856ba),
    midSky: new THREE.Color(0x4e96e6),
    antiSolar: new THREE.Color(0x8bb6e2),
    sunScatter: new THREE.Color(0xfff5de),
    cloudLit: new THREE.Color(0xffffff),
    cloudShadow: new THREE.Color(0x8ba3c0),
    cloudUnderGlow: new THREE.Color(0xd4e2f0),
    urbanGlow: new THREE.Color(0xdbe6f0),
    mieStrength: 0.65,
    cloudCoverage: 0.36,
    cloudUnderGlowStrength: 0.12,
    urbanGlowStrength: 0.14,
    windBase: 1.04,
  },
  dawn: {
    zenith: new THREE.Color(0x213562),
    midSky: new THREE.Color(0x627cb2),
    antiSolar: new THREE.Color(0x6c7fa8),
    sunScatter: new THREE.Color(0xff9f8c),
    cloudLit: new THREE.Color(0xffae9d),
    cloudShadow: new THREE.Color(0x5a688c),
    cloudUnderGlow: new THREE.Color(0xff8b82),
    urbanGlow: new THREE.Color(0xe3967b),
    mieStrength: 1.18,
    cloudCoverage: 0.5,
    cloudUnderGlowStrength: 0.58,
    urbanGlowStrength: 0.34,
    windBase: 0.78,
  },
  'neon-rain-night': {
    zenith: new THREE.Color(0x040814),
    midSky: new THREE.Color(0x0a1326),
    antiSolar: new THREE.Color(0x091122),
    sunScatter: new THREE.Color(0x2a4678),
    cloudLit: new THREE.Color(0x1e3459),
    cloudShadow: new THREE.Color(0x060b18),
    cloudUnderGlow: new THREE.Color(0x2b303a),
    urbanGlow: new THREE.Color(0x5c4a26),
    mieStrength: 0.18,
    cloudCoverage: 0.54,
    cloudUnderGlowStrength: 0.22,
    urbanGlowStrength: 0.28,
    windBase: 1.12,
  },
};

// ---------------------------------------------------------------------------
// Water Shader Uniforms & GLSL (Adreno 740 / GLSL ES 3.00 / Zero HLSL X4000)
// ---------------------------------------------------------------------------

interface WaterUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uNormalMap: THREE.IUniform<THREE.DataTexture>;
  uTime: THREE.IUniform<number>;
  uCameraPos: THREE.IUniform<THREE.Vector3>;
  uSunDirection: THREE.IUniform<THREE.Vector3>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uSunIntensity: THREE.IUniform<number>;
  uAmbientColor: THREE.IUniform<THREE.Color>;
  uFogColor: THREE.IUniform<THREE.Color>;
  uFogDensity: THREE.IUniform<number>;
  uWetness: THREE.IUniform<number>;
  uNightEmissive: THREE.IUniform<number>;
  uWindStrength: THREE.IUniform<number>;
  uDeepColor: THREE.IUniform<THREE.Color>;
  uShallowColor: THREE.IUniform<THREE.Color>;
  uSkyZenith: THREE.IUniform<THREE.Color>;
  uSkyMid: THREE.IUniform<THREE.Color>;
  uSkyHorizon: THREE.IUniform<THREE.Color>;
  uSkyAntiSolar: THREE.IUniform<THREE.Color>;
  uSunScatterColor: THREE.IUniform<THREE.Color>;
  uCloudLitColor: THREE.IUniform<THREE.Color>;
  uCloudShadowColor: THREE.IUniform<THREE.Color>;
  uCloudUnderGlowColor: THREE.IUniform<THREE.Color>;
  uUrbanGlowColor: THREE.IUniform<THREE.Color>;
  uSkyParams: THREE.IUniform<THREE.Vector4>;
}

const WATER_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vWorldPos;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;

  #include <logdepthbuf_vertex>
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uNormalMap;
uniform float uTime;
uniform vec3 uCameraPos;
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uWetness;
uniform float uNightEmissive;
uniform float uWindStrength;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyAntiSolar;
uniform vec3 uSunScatterColor;
uniform vec3 uCloudLitColor;
uniform vec3 uCloudShadowColor;
uniform vec3 uCloudUnderGlowColor;
uniform vec3 uUrbanGlowColor;
uniform vec4 uSkyParams; // (mieStrength, cloudCoverage, cloudUnderGlowStrength, urbanGlowStrength)

varying vec3 vWorldPos;

// Non-harmonic layer rotation matrices (column-major): +37 deg and -58 deg plus exact transposes
const mat2 ROT_37 = mat2(0.7986355, 0.6018150, -0.6018150, 0.7986355);
const mat2 ROT_37_T = mat2(0.7986355, -0.6018150, 0.6018150, 0.7986355);
const mat2 ROT_N58 = mat2(0.5299193, -0.8480481, 0.8480481, 0.5299193);
const mat2 ROT_N58_T = mat2(0.5299193, 0.8480481, -0.8480481, 0.5299193);

// Precision-safe hashes across +/- 24km world coordinates (Dave Hoskins polynomial hash)
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Zero-bias 8-bit tangent-space normal decode (byte 128 -> exact 0.0, byte 255 -> +1.0)
vec3 decodeNormal(vec3 texRgb) {
  return (texRgb * 255.0 - 128.0) * (1.0 / 127.0);
}

// Reoriented Normal Mapping (Barre-Brisebois & Hill): wraps detail normal cleanly onto base swell
vec3 blendRNM(vec3 n1, vec3 n2) {
  vec3 t = n1 + vec3(0.0, 0.0, 1.0);
  vec3 u = n2 * vec3(-1.0, -1.0, 1.0);
  float denom = max(t.z, 0.001);
  vec3 r = t * (dot(t, u) / denom) - u;
  float lenR = max(length(r), 1e-5);
  return r / lenR;
}

// Concentric raindrop impact rings visible near the water during rain / high wetness
vec2 evaluateRainRipples(vec2 worldXZ, float t, float fade) {
  vec2 grad = vec2(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float scale = layer == 0 ? 0.62 : 0.96;
    vec2 p = worldXZ * scale + vec2(float(layer) * 13.7, float(layer) * 29.3);
    vec2 cell = floor(p);
    vec2 local = fract(p);
    vec2 rnd = hash22(cell + float(layer) * 71.0);
    vec2 center = 0.22 + 0.56 * rnd;
    float cycleSpeed = 0.85 + 0.45 * hash11(rnd.x * 19.3 + rnd.y * 7.1);
    float age = fract(t * cycleSpeed + rnd.x * 6.2831 + rnd.y * 3.17);
    vec2 diff = local - center;
    float dist = length(diff);
    const float maxRadius = 0.22;
    float radialDelta = dist - age * maxRadius;
    float packet = exp(-radialDelta * radialDelta * 420.0) * (1.0 - age) * smoothstep(0.0, 0.08, age);
    float ringSlope = cos(radialDelta * 68.0) * packet * smoothstep(maxRadius, 0.04, dist);
    grad += (diff / max(dist, 0.002)) * ringSlope * (layer == 0 ? 0.14 : 0.10);
  }
  return grad * fade;
}

// GGX (Trowbridge-Reitz) Normal Distribution Function
float D_GGX(float NdotH, float alpha) {
  float a2 = alpha * alpha;
  float denom = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
  return a2 / (PI * denom * denom + 1e-6);
}

// Height-correlated Smith-GGX Visibility Term (strictly non-negative sqrt guards)
float V_SmithGGX(float NdotV, float NdotL, float alpha) {
  float a2 = alpha * alpha;
  float ggxV = NdotL * sqrt(max(NdotV * NdotV * (1.0 - a2) + a2, 1e-6));
  float ggxL = NdotV * sqrt(max(NdotL * NdotL * (1.0 - a2) + a2, 1e-6));
  return 0.5 / max(ggxV + ggxL, 1e-5);
}

// Geographically anchored Manhattan & NY Harbor skyline reflection & warm golden facade bounce.
// Coordinates: Origin (0,0) = Empire State Building, +X = East, -Z = North, Manhattan axis = 29 deg E of N.
vec3 applyManhattanSkylineReflection(
  vec2 worldXZ,
  vec3 R,
  vec3 skyCol,
  float fresnel,
  float roughness,
  float nightEmissive,
  float dayLit,
  vec3 sunColor,
  vec3 ambientColor,
  vec3 urbanGlowColor,
  float t
) {
  // Smooth grazing fade prevents razor-sharp vertical barcode ticks right on the flat mip horizon
  float horizonClear = smoothstep(0.005, 0.052, R.y);
  if (horizonClear <= 0.001 || R.y > 0.64) {
    return skyCol;
  }

  vec2 rXZ = R.xz;
  float rHorizLen = length(rXZ);
  if (rHorizLen < 1e-4) {
    return skyCol;
  }
  vec2 rDir = rXZ / rHorizLen;
  float tanElev = R.y / rHorizLen;

  const vec2 axisAlong = vec2(0.48481, -0.87462);
  const vec2 axisCross = vec2(0.87462, 0.48481);

  float u0 = dot(worldXZ, axisCross);
  float v0 = dot(worldXZ, axisAlong);
  float du = dot(rDir, axisCross);
  float dv = dot(rDir, axisAlong);

  float bestMask = 0.0;
  float bestAlong = 0.0;
  float bestDist = 8000.0;
  float bestHeightFrac = 0.0;
  float neonBias = 0.0;

  // 1) Hudson River & East River views reflecting Manhattan's spine (FiDi, Midtown, UWS/UES)
  float targetU = u0 < 0.0 ? -860.0 : 860.0;
  bool towardManhattan = (u0 < -860.0 && du > 0.04) || (u0 > 860.0 && du < -0.04);
  if (towardManhattan) {
    float tHit = (targetU - u0) / du;
    if (tHit > 40.0 && tHit < 9000.0) {
      float vHit = v0 + dv * tHit;
      float islandSpan = smoothstep(-5150.0, -4550.0, vHit) * (1.0 - smoothstep(11500.0, 14000.0, vHit));
      if (islandSpan > 0.01) {
        float dFidi = (vHit + 4250.0) / 780.0;
        float dMid = (vHit - 350.0) / 1450.0;
        float fidiPeak = exp(-(dFidi * dFidi)) * 410.0;
        float midtownPeak = exp(-(dMid * dMid)) * 425.0;
        float uptownBand = smoothstep(1800.0, 2800.0, vHit) * (1.0 - smoothstep(7500.0, 10500.0, vHit)) * 120.0;
        float envelope = 74.0 * islandSpan + fidiPeak + midtownPeak + uptownBand;

        // Smooth value-noise roofline avoids hard quantized tower steps
        float roofVar = valueNoise(vec2(vHit * 0.012, 3.7)) * 0.65
          + valueNoise(vec2(vHit * 0.031, 11.4)) * 0.35;
        float towerProfile = envelope * (0.46 + 0.54 * roofVar);

        float rayHeight = tanElev * tHit;
        float belowRoof = 1.0 - smoothstep(towerProfile * 0.62, towerProfile * 1.10, rayHeight);
        float distFade = exp(-tHit * 0.00028) * smoothstep(40.0, 220.0, tHit);

        bestMask = belowRoof * islandSpan * distFade;
        bestAlong = vHit;
        bestDist = tHit;
        bestHeightFrac = clamp(rayHeight / max(towerProfile, 1.0), 0.0, 1.0);
        float dNeon = (vHit - 950.0) / 900.0;
        neonBias = exp(-(dNeon * dNeon));
      }
    }
  }

  // 2) Upper New York Harbor views (Statue of Liberty looking North toward Battery Park & One WTC)
  if (v0 < -4400.0 && dv > 0.04) {
    float tHit = (-4450.0 - v0) / dv;
    if (tHit > 60.0 && tHit < 11000.0) {
      float uHit = u0 + du * tHit;
      float dTip = uHit / 1350.0;
      float tipSpan = exp(-(dTip * dTip));
      if (tipSpan > 0.02) {
        float roofVar = valueNoise(vec2(uHit * 0.014, 7.1)) * 0.65
          + valueNoise(vec2(uHit * 0.035, 19.3)) * 0.35;
        float towerProfile = (115.0 + 375.0 * tipSpan) * (0.48 + 0.52 * roofVar);

        float rayHeight = tanElev * tHit;
        float belowRoof = 1.0 - smoothstep(towerProfile * 0.62, towerProfile * 1.10, rayHeight);
        float distFade = exp(-tHit * 0.00022) * smoothstep(60.0, 280.0, tHit);
        float harborMask = belowRoof * tipSpan * distFade;

        if (harborMask > bestMask) {
          bestMask = harborMask;
          bestAlong = uHit;
          bestDist = tHit;
          bestHeightFrac = clamp(rayHeight / max(towerProfile, 1.0), 0.0, 1.0);
          neonBias = 0.25;
        }
      }
    }
  }

  // 3) Soft opposite-shore waterfront bounce (Jersey City / Hoboken / Brooklyn DUMBO / LIC)
  float safeAtanX = (abs(rDir.x) < 1e-5 && abs(rDir.y) < 1e-5) ? 1.0 : rDir.x;
  float shoreAzim = atan(rDir.y, safeAtanX);
  float shoreBldg = valueNoise(vec2(shoreAzim * 32.0, 5.2));
  float shoreElevMax = 0.022 + 0.044 * shoreBldg;
  float shoreInRange = 1.0 - smoothstep(4200.0, 13000.0, length(worldXZ - vec2(-600.0, 1200.0)));
  float shoreMask = (1.0 - smoothstep(shoreElevMax * 0.55, shoreElevMax * 1.15, tanElev))
    * shoreInRange * 0.26 * smoothstep(0.012, 0.055, R.y);

  float combinedMask = max(bestMask, shoreMask) * horizonClear;
  if (combinedMask < 0.002) {
    return skyCol;
  }

  // Architectural silhouette grounding against bright horizon sky
  float dayOcclusion = combinedMask * dayLit * (1.0 - nightEmissive * 0.62) * 0.26;
  vec3 result = skyCol * (1.0 - dayOcclusion);

  // Roughness & distance blur dissolves crisp building columns into soft shimmering liquid ribbons
  float blurFactor = clamp(roughness * 2.8 + bestDist / 5200.0, 0.0, 1.0);
  float colCoord = bestMask >= shoreMask ? bestAlong * 0.026 : shoreAzim * 48.0;
  float colNoiseA = valueNoise(vec2(colCoord, 2.3));
  float colNoiseB = valueNoise(vec2(colCoord * 2.4 + 13.7, bestHeightFrac * 5.0));
  float floorShimmer = 0.62 + 0.38 * sin(bestHeightFrac * mix(32.0, 10.0, blurFactor) + colNoiseA * 14.0);
  float softRibbon = mix(smoothstep(0.22, 0.78, colNoiseA * 0.6 + colNoiseB * 0.4), 0.52, blurFactor * 0.65);
  float twinkle = 0.90 + 0.10 * sin(t * (1.0 + colNoiseA * 1.5) + colCoord * 2.3);

  // Restrict cool cyan/neon skyscraper reflections strictly to true night; golden hour stays warm amber-gold
  float trueNight = smoothstep(0.58, 0.95, nightEmissive);
  vec3 warmOffice = vec3(1.0, 0.50, 0.14);
  vec3 coolGlass = vec3(0.26, 0.62, 1.0);
  vec3 neonAccent = mix(vec3(1.0, 0.10, 0.34), vec3(0.10, 0.80, 1.0), smoothstep(0.35, 0.65, colNoiseB));

  vec3 nightColor = mix(warmOffice, coolGlass, smoothstep(0.58, 0.86, colNoiseA) * trueNight);
  nightColor = mix(nightColor, neonAccent, neonBias * smoothstep(0.68, 0.92, colNoiseB) * 0.55 * trueNight);

  // Warm golden Manhattan skyline bounce (sunlit limestone, bronze glass & sunset curtain-wall glint)
  vec3 goldenBounceCol = mix(ambientColor * 0.48, sunColor * 0.68 + urbanGlowColor * 0.38, 0.68);
  float facadeGlint = 0.52 + 0.48 * floorShimmer * softRibbon;
  float dayBounce = dayLit * (0.11 + 0.12 * colNoiseA) * facadeGlint * (1.0 - trueNight * 0.75);

  float litWindows = smoothstep(0.30, 0.82, colNoiseA * 0.62 + colNoiseB * 0.38);
  float nightStrength = trueNight * (0.28 + 1.05 * litWindows) * floorShimmer * softRibbon * twinkle;
  float duskWarm = smoothstep(0.15, 0.55, nightEmissive) * (1.0 - trueNight * 0.5) * litWindows * softRibbon * 0.24;

  vec3 shimmer = goldenBounceCol * dayBounce + warmOffice * duskWarm + nightColor * nightStrength;
  result += shimmer * combinedMask * (0.28 + 0.72 * fresnel);
  return result;
}

void main() {
  vec2 worldXZ = vWorldPos.xz;

  // Per-eye exact view ray using Three.js cameraPosition (stereo-accurate in WebXR VR)
  vec3 toCam = cameraPosition - vWorldPos;
  float viewDist = length(toCam);
  vec3 V = toCam / max(viewDist, 1e-4);

  // Stable mono distance from rig/cameraPos for eye-consistent near-field fades
  float monoDist = length(vWorldPos - uCameraPos);

  // Geometric flat-water viewing elevation cosine (0 at grazing horizon, 1 straight down)
  float geomNdotV = clamp(abs(V.y), 0.0, 1.0);
  float viewHorizLen = length(V.xz);
  vec2 viewHoriz = viewHorizLen > 1e-4 ? (V.xz / viewHorizLen) : vec2(1.0, 0.0);

  // --- 1. Sample 512x512 Hardware-Mipmapped Seamless Normal Map Across 3 Rotated Layers ---
  // Unconditional fetches guarantee hardware anisotropic trilinear filtering with zero HLSL X4000 warnings!
  // Layer 1: 68m macro harbor swell | Layer 2: 23m @ +37 deg | Layer 3: 6.5m @ -58 deg
  vec2 scroll1 = fract(vec2(0.0115, 0.0185) * uTime);
  vec2 scroll2 = fract(vec2(-0.0265, 0.0195) * uTime);
  vec2 scroll3 = fract(vec2(0.0490, -0.0640) * uTime);

  vec2 uv1 = worldXZ * (1.0 / 68.0) + scroll1;
  vec2 uv2 = (ROT_37 * worldXZ) * (1.0 / 23.0) + scroll2;
  vec2 uv3 = (ROT_N58 * worldXZ) * (1.0 / 6.5) + scroll3;

  vec4 s1 = texture2D(uNormalMap, uv1);
  vec4 s2 = texture2D(uNormalMap, uv2);
  vec4 s3 = texture2D(uNormalMap, uv3);

  // --- 2. Drifting Wind-Rippled Dark Patches ("Cat's Paws") Along Manhattan Channel ---
  vec2 channelDrift = vec2(0.48481, -0.87462) * (uTime * 1.45);
  float gustMacro = valueNoise((worldXZ - channelDrift) * 0.0046);
  float gustDetail = valueNoise((ROT_37 * worldXZ) * 0.0135 + vec2(uTime * 0.06, -uTime * 0.09));
  float catsPaw = clamp(gustMacro * 0.64 + gustDetail * 0.36, 0.0, 1.0);
  float gustPatch = smoothstep(0.24, 0.82, catsPaw);

  // Decode mipmapped normals and extract Toksvig sub-pixel slope variance from hardware mip shortening
  vec3 raw1 = decodeNormal(s1.rgb);
  vec3 raw2 = decodeNormal(s2.rgb);
  vec3 raw3 = decodeNormal(s3.rgb);

  float len1 = clamp(length(raw1), 0.20, 1.0);
  float len2 = clamp(length(raw2), 0.20, 1.0);
  float len3 = clamp(length(raw3), 0.20, 1.0);

  // Calibrated multi-scale layer weights modulated by wind & cat's-paw wind gusts
  float w1 = 0.44 * uWindStrength;
  float w2 = 0.58 * uWindStrength * mix(0.80, 1.18, gustPatch);
  float w3 = 0.74 * uWindStrength * mix(0.48, 1.42, gustPatch);

  // Toksvig variance (with 8-bit quantization deadzone at mip 0 so close-up facets stay razor sharp)
  float tv1 = max(0.0, 0.996 - len1) / len1 * (w1 * w1);
  float tv2 = max(0.0, 0.996 - len2) / len2 * (w2 * w2);
  float tv3 = max(0.0, 0.996 - len3) / len3 * (w3 * w3);
  float toksvigVar = (tv1 + tv2 + tv3) * 1.18;

  // Rotate tangent normals from rotated UV space back into world XZ via exact transpose R^T
  vec2 worldXY1 = raw1.xy * w1;
  vec2 worldXY2 = (ROT_37_T * raw2.xy) * w2;
  vec2 worldXY3 = (ROT_N58_T * raw3.xy) * w3;

  vec3 n1 = normalize(vec3(worldXY1, max(raw1.z, 0.15)));
  vec3 n2 = normalize(vec3(worldXY2, max(raw2.z, 0.15)));
  vec3 n3 = normalize(vec3(worldXY3, max(raw3.z, 0.15)));

  // Reoriented Normal Mapping (RNM) compositing across all 3 non-harmonic layers
  vec3 n12 = blendRNM(n1, n2);
  vec3 nTS = blendRNM(n12, n3);

  // Convert RNM tangent-space normal into world-space height gradient (dH/dx, dH/dz)
  vec2 grad = -nTS.xy / max(nTS.z, 0.15);

  // Subtle concentric raindrop impact rings during neon-rain-night / wet weather (close range only)
  float grazingDamp = smoothstep(0.015, 0.30, geomNdotV);
  if (uWetness > 0.25 && monoDist < 115.0) {
    float rainFade = smoothstep(115.0, 18.0, monoDist)
      * smoothstep(0.25, 0.78, uWetness)
      * mix(0.45, 1.0, grazingDamp);
    grad += evaluateRainRipples(worldXZ, uTime, rainFade);
  }

  // Soft grazing along-view slope bound prevents self-occluded backfaces from clipping R.y at horizon
  // while preserving 100% of cross-view slopes for organic vertical sun-glitter shimmer
  float gradAlongView = dot(grad, viewHoriz);
  vec2 gradPerpView = grad - viewHoriz * gradAlongView;
  float maxAlongSlope = geomNdotV * 0.80 + 0.014;
  float alongRatio = gradAlongView / maxAlongSlope;
  float clampedAlong = gradAlongView * inversesqrt(max(1.0 + alongRatio * alongRatio, 1.0));
  float clippedSlope = gradAlongView - clampedAlong;
  toksvigVar += clippedSlope * clippedSlope * 0.45;
  grad = gradPerpView + viewHoriz * clampedAlong;

  vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
  if (!gl_FrontFacing) {
    N = -N;
  }

  float NdotV = max(dot(N, V), 0.002);

  // Combined hardware-mipmapped crest height from alpha channel of all 3 layers
  float waveHeight = (s1.a - 0.5) * 0.50 + (s2.a - 0.5) * 0.32 + (s3.a - 0.5) * 0.18;
  float crestMask = smoothstep(0.015, 0.23, waveHeight);

  // Effective microfacet roughness combining cat's-paw wind slickness + hardware Toksvig AA variance
  float baseRoughness = mix(0.019, 0.064, gustPatch) + uWetness * 0.014;
  float roughness = sqrt(clamp(baseRoughness * baseRoughness + toksvigVar * 1.40, 0.0004, 0.46));
  float skyRoughBlur = clamp(roughness * 1.25, 0.0, 1.0) * (1.0 - grazingDamp * 0.72) * 0.48;

  // Primary celestial light (sun in golden-hour/midday/dawn, or moon at night)
  vec3 L = uSunDirection;
  float sunHorizonFade = smoothstep(-0.04, 0.08, L.y);
  vec3 specLightColor = uSunColor * uSunIntensity * sunHorizonFade;

  if (sunHorizonFade < 0.15 && uNightEmissive > 0.25) {
    vec3 moonDir = normalize(vec3(-0.42, 0.44, -0.79));
    float moonBlend = (1.0 - sunHorizonFade) * uNightEmissive;
    vec3 mixL = mix(L, moonDir, moonBlend);
    L = mixL / max(length(mixL), 1e-4);
    specLightColor = mix(specLightColor, vec3(0.46, 0.60, 0.88) * 0.48, moonBlend);
    sunHorizonFade = max(sunHorizonFade, moonBlend * 0.85);
  }

  // --- 3. Physical Schlick Fresnel (IOR 1.333 -> F0 = 0.02, integer-multiply power) ---
  float fresnelNdotV = mix(NdotV, max(geomNdotV, 0.002), skyRoughBlur * 0.58);
  float oneMinusNV = max(0.0, 1.0 - fresnelNdotV);
  float oneMinusNV2 = oneMinusNV * oneMinusNV;
  float fresnel = 0.02 + 0.98 * (oneMinusNV2 * oneMinusNV2 * oneMinusNV);
  fresnel = clamp(fresnel * mix(1.0, 0.90, clamp(roughness * 1.25, 0.0, 1.0)), 0.02, 0.985);

  // --- 4. Deep Dark Atlantic Estuary Absorption (#06141e -> #0f2a38) & Backlit Crest SSS ---
  float estuaryDepthVar = valueNoise(worldXZ * 0.00082 + vec2(3.1, -1.7));
  float shallowMix = clamp(
    0.16 + 0.34 * estuaryDepthVar + 0.30 * (1.0 - fresnelNdotV) + crestMask * 0.44,
    0.0,
    1.0
  );
  vec3 waterAlbedo = mix(uDeepColor, uShallowColor, shallowMix);

  float dayLit = clamp(1.0 - uNightEmissive * 0.88, 0.0, 1.0);
  vec3 waterIrradiance =
    uAmbientColor * 0.82 +
    uSkyZenith * 0.52 +
    uSunColor * (uSunIntensity * (0.06 + 0.34 * max(L.y, 0.0)) * sunHorizonFade);
  vec3 waterBody = waterAlbedo * waterIrradiance;

  // Backlit Atlantic emerald-teal subsurface scattering through choppy wave crests
  vec3 sssRaw = -L + N * 0.45;
  vec3 sssDir = sssRaw / max(length(sssRaw), 1e-4);
  float sssView = pow(max(0.0, dot(V, sssDir)), 3.2);
  float sssGrazing = (1.0 - NdotV) * (1.0 - NdotV);
  float sssMask = crestMask * (0.32 + 0.68 * sssGrazing) * dayLit;
  vec3 sssTint = mix(uShallowColor * 2.75, vec3(0.015, 0.088, 0.098), 0.50);
  waterBody += sssTint * (uSunColor * uSunIntensity * sunHorizonFade) * (sssView * sssMask * 0.62);

  // --- 5. Exact Sunset/Sky Gradient, Volumetric Clouds & Manhattan Skyline Reflection ---
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.002);
  R = R / max(length(R), 1e-4);

  vec3 R_flatRaw = vec3(-V.x, max(geomNdotV, 0.002), -V.z);
  vec3 R_flat = R_flatRaw / max(length(R_flatRaw), 1e-4);
  vec3 R_skyRaw = mix(R, R_flat, skyRoughBlur);
  vec3 R_sky = R_skyRaw / max(length(R_skyRaw), 1e-4);

  float elev = clamp(R_sky.y, 0.0, 1.0);
  float oneMinusElev = max(0.0, 1.0 - elev);
  float horizonFactor = pow(oneMinusElev, 3.2);
  float midFactor = pow(oneMinusElev, 1.35);

  vec3 skyCol = mix(uSkyZenith, uSkyMid, smoothstep(0.0, 0.78, midFactor));
  skyCol = mix(skyCol, uSkyHorizon, smoothstep(0.12, 1.0, horizonFactor));

  // Anti-solar Belt of Venus twilight hue band
  float cosTheta = clamp(dot(R_sky, L), -1.0, 1.0);
  float antiSolarMask = (1.0 - smoothstep(-0.85, 0.15, cosTheta)) * exp(-abs(elev - 0.06) * 9.5);
  skyCol = mix(skyCol, uSkyAntiSolar, antiSolarMask * 0.40 * smoothstep(0.0, 0.22, elev + 0.04));

  // Solar / lunar Mie forward-scattering golden aureole & azimuthal sunset band
  float sunAlign = max(cosTheta, 0.0);
  float sa2 = sunAlign * sunAlign;
  float sa4 = sa2 * sa2;
  float sa8 = sa4 * sa4;
  float mieGlow = sa4 * 0.22 + sa8 * 0.26 + pow(max(0.0, sunAlign), 48.0) * 0.56;
  float horizonMieBoost = mix(1.0, 2.25, exp(-elev * 6.5));
  skyCol += uSunScatterColor * (mieGlow * horizonMieBoost * uSkyParams.x * 0.25 * sunHorizonFade);

  float rHorizLen = length(R_sky.xz);
  float lHorizLen = length(L.xz);
  vec2 rHorizDir = rHorizLen > 1e-4 ? (R_sky.xz / rHorizLen) : vec2(1.0, 0.0);
  vec2 lHorizDir = lHorizLen > 1e-4 ? (L.xz / lHorizLen) : vec2(1.0, 0.0);
  float azimAlign = max(dot(rHorizDir, lHorizDir), 0.0);
  float oE2 = oneMinusElev * oneMinusElev;
  float oE6 = oE2 * oE2 * oE2;
  float lowSunBoost = mix(1.45, 0.45, clamp(L.y * 2.2, 0.0, 1.0));
  float goldenBand = oE6 * pow(max(0.0, azimAlign), 2.4) * lowSunBoost * dayLit;
  skyCol += uSunScatterColor * (goldenBand * 0.14);

  // Reflected volumetric sunset / midday cloud deck matching skyAndAtmosphere.ts
  vec2 cloudUV = (R_sky.xz / (elev + 0.19)) * 0.38 + vec2(uTime * 0.0042, -uTime * 0.0020);
  float cloudN = valueNoise(cloudUV * 1.9) * 0.62
    + valueNoise((ROT_37 * cloudUV) * 4.3 + vec2(7.3, 4.1)) * 0.38;
  float cloudThresh = 1.0 - uSkyParams.y;
  float cloudDensity = smoothstep(cloudThresh - 0.18, cloudThresh + 0.18, cloudN);
  float cloudMask = cloudDensity * smoothstep(0.025, 0.22, elev) * (1.0 - elev * 0.45);
  vec3 cloudCol = mix(uCloudShadowColor, uCloudLitColor, clamp(0.30 + 0.70 * sa2, 0.0, 1.0));
  cloudCol += uCloudUnderGlowColor * (uSkyParams.z * oneMinusElev * 0.55);
  skyCol = mix(skyCol, cloudCol, cloudMask * mix(0.44, 0.20, uNightEmissive));

  // Warm golden NYC horizon urban skyglow band
  float urbanBand = exp(-abs(elev - 0.035) * 10.5) * smoothstep(0.0, 0.03, elev);
  skyCol += uUrbanGlowColor * (urbanBand * uSkyParams.w * 0.42);

  // Manhattan & NY Harbor skyline reflection + warm golden architectural bounce
  vec3 reflectedEnv = applyManhattanSkylineReflection(
    worldXZ, R, skyCol, fresnel, roughness, uNightEmissive, dayLit, uSunColor, uAmbientColor, uUrbanGlowColor, uTime
  );

  // Subtle cat's-paw wind-rippled darkening (choppy wind patches contrast softly against calm lanes)
  float catsPawShade = mix(1.03, 0.82, gustPatch * smoothstep(0.03, 0.42, geomNdotV));
  reflectedEnv *= catsPawShade;

  vec3 color = mix(waterBody, reflectedEnv, fresnel);

  // --- 6. Razor-Sharp Dual-Lobe GGX Sun / Moon Glitter Path (Organic Facet Sparkles) ---
  float NdotL = max(dot(N, L), 0.0);
  if (NdotL > 0.0) {
    vec3 halfSum = L + V;
    vec3 H = halfSum / max(length(halfSum), 1e-4);
    float NdotH = max(dot(N, H), 0.0);
    float VdotH = max(dot(V, H), 0.0);
    float oneMinusVH = max(0.0, 1.0 - VdotH);
    float oneMinusVH2 = oneMinusVH * oneMinusVH;
    float F_spec = 0.02 + 0.98 * (oneMinusVH2 * oneMinusVH2 * oneMinusVH);

    // Core razor-sharp choppy facet diamond glints (auto-widened smoothly by hardware Toksvig AA)
    float alphaCore = max(roughness * roughness, 0.0008);
    float D_core = D_GGX(NdotH, alphaCore);
    float Vis_core = V_SmithGGX(NdotV, NdotL, alphaCore);

    // Secondary broader capillary shimmer path across the East River, Hudson & NY Harbor
    float alphaTrail = clamp(roughness * 2.40, 0.075, 0.44);
    float D_trail = D_GGX(NdotH, alphaTrail);
    float Vis_trail = V_SmithGGX(NdotV, NdotL, alphaTrail);

    float specEnergy = (D_core * Vis_core * 0.92 + D_trail * Vis_trail * 0.25) * F_spec * NdotL;
    specEnergy = min(specEnergy, 13.0);
    color += specLightColor * specEnergy;
  }

  // --- 7. Restrained Steep-Chop Micro-Foam Flecks (Close Range Only) ---
  float chopSlope = length(grad);
  float foamFade = 1.0 - smoothstep(140.0, 960.0, monoDist);
  float foamNoise = valueNoise(worldXZ * 0.44 + channelDrift * 0.22);
  float foamThresh = mix(0.42, 0.31, clamp(uWetness * 0.65 + (uWindStrength - 0.8) * 0.45, 0.0, 1.0));
  float foamMask = smoothstep(foamThresh, foamThresh + 0.18, chopSlope + crestMask * 0.26)
    * smoothstep(0.46, 0.80, foamNoise)
    * foamFade
    * (0.12 + 0.22 * uWetness);
  vec3 foamColor = (uAmbientColor * 0.72 + uSunColor * uSunIntensity * sunHorizonFade * 0.34 + uSkyHorizon * 0.28) * 0.65;
  color = mix(color, foamColor, clamp(foamMask, 0.0, 1.0));

  // --- 8. Seamless Exponential Horizon Fog Matching lighting.fogColor & lighting.fogDensity ---
  float fogTerm = uFogDensity * viewDist;
  float expFog = 1.0 - exp(-(fogTerm * fogTerm));
  float outerCoord = max(abs(worldXZ.x), abs(worldXZ.y));
  float edgeFade = smoothstep(18500.0, 23700.0, outerCoord);
  float fogFactor = 1.0 - (1.0 - clamp(expFog, 0.0, 1.0)) * (1.0 - edgeFade);
  color = mix(color, uFogColor, fogFactor);

  gl_FragColor = vec4(max(color, vec3(0.0)), 1.0);

  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class WaterSystem {
  private readonly scene: THREE.Scene;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly normalMap: THREE.DataTexture;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly uniforms: WaterUniforms;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // 48000m x 48000m plane at y = 0.0 covering Hudson River, East River, Harlem River & NY Harbor
    this.geometry = new THREE.PlaneGeometry(
      WATER_PLANE_SIZE,
      WATER_PLANE_SIZE,
      WATER_PLANE_SEGMENTS,
      WATER_PLANE_SEGMENTS
    );
    this.geometry.rotateX(-Math.PI / 2);

    // Synthesize 512x512 seamlessly tileable hardware-mipmapped multi-octave normal map once at startup
    this.normalMap = createSeamlessWaterNormalMap();

    const defaultPalette = PRESET_SKY_PALETTES['golden-hour'];
    this.uniforms = {
      uNormalMap: { value: this.normalMap },
      uTime: { value: 0 },
      uCameraPos: { value: new THREE.Vector3(0, 120, 0) },
      uSunDirection: { value: new THREE.Vector3(-0.858, 0.191, -0.476).normalize() },
      uSunColor: { value: new THREE.Color(0xffae57) },
      uSunIntensity: { value: 3.35 },
      uAmbientColor: { value: new THREE.Color(0x736b8e) },
      uFogColor: { value: new THREE.Color(0xd49164) },
      uFogDensity: { value: 0.000092 },
      uWetness: { value: 0.18 },
      uNightEmissive: { value: 0.35 },
      uWindStrength: { value: defaultPalette.windBase },
      uDeepColor: { value: new THREE.Color(0x06141e) },
      uShallowColor: { value: new THREE.Color(0x0f2a38) },
      uSkyZenith: { value: defaultPalette.zenith.clone() },
      uSkyMid: { value: defaultPalette.midSky.clone() },
      uSkyHorizon: { value: new THREE.Color(0xd49164) },
      uSkyAntiSolar: { value: defaultPalette.antiSolar.clone() },
      uSunScatterColor: { value: defaultPalette.sunScatter.clone() },
      uCloudLitColor: { value: defaultPalette.cloudLit.clone() },
      uCloudShadowColor: { value: defaultPalette.cloudShadow.clone() },
      uCloudUnderGlowColor: { value: defaultPalette.cloudUnderGlow.clone() },
      uUrbanGlowColor: { value: defaultPalette.urbanGlow.clone() },
      uSkyParams: {
        value: new THREE.Vector4(
          defaultPalette.mieStrength,
          defaultPalette.cloudCoverage,
          defaultPalette.cloudUnderGlowStrength,
          defaultPalette.urbanGlowStrength
        ),
      },
    };

    this.material = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      fog: false,
      toneMapped: true,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'nyc_harbor_water';
    this.mesh.position.set(0, 0, 0);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;

    this.scene.add(this.mesh);
  }

  update(time: number, lighting: LightingState, cameraPos: THREE.Vector3): void {
    if (this.disposed) {
      return;
    }

    const u = this.uniforms;
    u.uTime.value = time;
    u.uCameraPos.value.copy(cameraPos);

    if (lighting.sunDirection.lengthSq() > 1e-6) {
      u.uSunDirection.value.copy(lighting.sunDirection).normalize();
    }
    u.uSunColor.value.copy(lighting.sunColor);
    u.uSunIntensity.value = Math.max(0, lighting.sunIntensity);
    u.uAmbientColor.value.copy(lighting.ambientColor);
    u.uFogColor.value.copy(lighting.fogColor);
    u.uFogDensity.value = Math.max(0, lighting.fogDensity);

    const wetness = Math.min(1, Math.max(0, lighting.wetness));
    const nightEmissive = Math.min(1, Math.max(0, lighting.nightEmissive));
    u.uWetness.value = wetness;
    u.uNightEmissive.value = nightEmissive;

    const palette = PRESET_SKY_PALETTES[lighting.preset] ?? PRESET_SKY_PALETTES.midday;
    u.uWindStrength.value = palette.windBase + wetness * 0.24;

    // Synchronize reflected sky & clouds with active atmospheric preset; anchor horizon to lighting.fogColor
    u.uSkyZenith.value.copy(palette.zenith);
    u.uSkyMid.value.copy(palette.midSky);
    u.uSkyHorizon.value.copy(lighting.fogColor);
    u.uSkyAntiSolar.value.copy(palette.antiSolar);
    u.uSunScatterColor.value.copy(palette.sunScatter);
    u.uCloudLitColor.value.copy(palette.cloudLit);
    u.uCloudShadowColor.value.copy(palette.cloudShadow);
    u.uCloudUnderGlowColor.value.copy(palette.cloudUnderGlow);
    u.uUrbanGlowColor.value.copy(palette.urbanGlow);
    u.uSkyParams.value.set(
      palette.mieStrength,
      palette.cloudCoverage,
      palette.cloudUnderGlowStrength,
      palette.urbanGlowStrength
    );
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.normalMap.dispose();
  }
}
