import * as THREE from 'three';
import type { LightingState, TimeOfDayPreset } from '../types.ts';
import { MANHATTAN_GRID_ANGLE_RAD } from '../world/worldCoords.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SKY_DOME_RADIUS = 26000;
const PMREM_SPHERE_RADIUS = 50;
const DEFAULT_SHADOW_MAP_SIZE = 2048;
const DEFAULT_SHADOW_FRUSTUM_EXTENT = 175;
const DEFAULT_SHADOW_BIAS = -0.0003;
const DEFAULT_SHADOW_NORMAL_BIAS = 0.045;
const SHADOW_NORMAL_BIAS_PER_TEXEL =
  DEFAULT_SHADOW_NORMAL_BIAS / ((DEFAULT_SHADOW_FRUSTUM_EXTENT * 2) / DEFAULT_SHADOW_MAP_SIZE);
const MIN_SHADOW_MAP_SIZE = 256;
const MAX_SHADOW_MAP_SIZE = 4096;
const MIN_SHADOW_FRUSTUM_EXTENT = 30;
const MAX_SHADOW_FRUSTUM_EXTENT = 800;
const SHADOW_LIGHT_DISTANCE = 760;
const SHADOW_CAMERA_NEAR = 20;
const SHADOW_CAMERA_FAR = 1650;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) <= 1e-6) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / denom));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Preset Definitions
// ---------------------------------------------------------------------------

interface SkyPresetConfig {
  sunDirection: [number, number, number];
  sunColor: number;
  sunIntensity: number;
  ambientColor: number;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  cityBounceDir: [number, number, number];
  cityBounceColor: number;
  cityBounceIntensity: number;
  fogColor: number;
  fogDensity: number;
  wetness: number;
  nightEmissive: number;
  environmentIntensity: number;

  // Atmospheric Sky Shader Parameters
  zenithColor: number;
  midSkyColor: number;
  horizonColor: number;
  antiSolarColor: number;
  sunScatterColor: number;
  sunDiskColor: number;
  groundBounceColor: number;
  urbanGlowColor: number;
  urbanGlowAccentColor: number;
  urbanGlowStrength: number;
  urbanGlowFalloff: number;
  rayleighStrength: number;
  mieStrength: number;
  mieG: number;
  sunDiskStrength: number;
  moonStrength: number;
  starIntensity: number;

  // Volumetric Cloud Layer Parameters
  cloudCoverage: number;
  cloudSoftness: number;
  cloudLitColor: number;
  cloudShadowColor: number;
  cloudUnderGlowColor: number;
  cloudUnderGlowStrength: number;
  cloudCirrusStrength: number;
  cloudWindSpeed: [number, number];
}

// Compute exact Manhattanhenge cross-street sunset & reverse-Manhattanhenge sunrise vectors.
// Cross-streets run perpendicular to Avenues (29° east of true north -> WNW = (-cos29, -sin29)).
const COS_GRID = Math.cos(MANHATTAN_GRID_ANGLE_RAD);
const SIN_GRID = Math.sin(MANHATTAN_GRID_ANGLE_RAD);

function makeManhattanCrossStreetDir(
  westward: boolean,
  elevationDeg: number
): [number, number, number] {
  const elevRad = (elevationDeg * Math.PI) / 180;
  const cosE = Math.cos(elevRad);
  const sinE = Math.sin(elevRad);
  const sign = westward ? -1 : 1;
  return [sign * COS_GRID * cosE, sinE, sign * SIN_GRID * cosE];
}

const PRESET_CONFIGS: Record<TimeOfDayPreset, SkyPresetConfig> = {
  'golden-hour': {
    // PS5 Insomniac Spider-Man 2 Manhattanhenge: blazing amber-gold key vs deep cool-cobalt shadow fill
    sunDirection: makeManhattanCrossStreetDir(true, 11.0),
    sunColor: 0xff9d42,
    sunIntensity: 4.4,
    ambientColor: 0x465c8c,
    hemiSkyColor: 0x3b67a8,
    hemiGroundColor: 0x16141c,
    hemiIntensity: 0.62,
    cityBounceDir: [0.76, 0.28, 0.58],
    cityBounceColor: 0xe87a34,
    cityBounceIntensity: 0.26,
    fogColor: 0xde9355,
    fogDensity: 0.000086,
    wetness: 0.18,
    nightEmissive: 0.38,
    environmentIntensity: 0.94,

    zenithColor: 0x12194a,
    midSkyColor: 0x345294,
    horizonColor: 0xde9355,
    antiSolarColor: 0x7d4c78,
    sunScatterColor: 0xff8e36,
    sunDiskColor: 0xfff4d6,
    groundBounceColor: 0x221a1f,
    urbanGlowColor: 0xf08834,
    urbanGlowAccentColor: 0xd45b42,
    urbanGlowStrength: 0.48,
    urbanGlowFalloff: 11.5,
    rayleighStrength: 1.28,
    mieStrength: 1.58,
    mieG: 0.81,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.1,

    cloudCoverage: 0.48,
    cloudSoftness: 0.16,
    cloudLitColor: 0xffb45c,
    cloudShadowColor: 0x2a2748,
    cloudUnderGlowColor: 0xff6e2b,
    cloudUnderGlowStrength: 0.68,
    cloudCirrusStrength: 0.48,
    cloudWindSpeed: [0.0085, 0.0038],
  },

  midday: {
    // High-contrast sunlit NYC summer: brilliant white-gold key vs deep cool azure canyon shadows
    sunDirection: [-0.36, 0.81, 0.46],
    sunColor: 0xfff4df,
    sunIntensity: 4.0,
    ambientColor: 0x5e8ec9,
    hemiSkyColor: 0x5c94d8,
    hemiGroundColor: 0x292d38,
    hemiIntensity: 0.68,
    cityBounceDir: [0.62, 0.42, -0.66],
    cityBounceColor: 0x8ab8eb,
    cityBounceIntensity: 0.22,
    fogColor: 0xa8c8e8,
    fogDensity: 0.000058,
    wetness: 0.05,
    nightEmissive: 0.04,
    environmentIntensity: 1.02,

    zenithColor: 0x0d3fa6,
    midSkyColor: 0x3682df,
    horizonColor: 0xa8c8e8,
    antiSolarColor: 0x7caee0,
    sunScatterColor: 0xfff3d8,
    sunDiskColor: 0xffffff,
    groundBounceColor: 0x2d3542,
    urbanGlowColor: 0xcfe0f2,
    urbanGlowAccentColor: 0xbad2eb,
    urbanGlowStrength: 0.12,
    urbanGlowFalloff: 14.5,
    rayleighStrength: 1.05,
    mieStrength: 0.78,
    mieG: 0.85,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.0,

    cloudCoverage: 0.38,
    cloudSoftness: 0.15,
    cloudLitColor: 0xfffcf5,
    cloudShadowColor: 0x5a779e,
    cloudUnderGlowColor: 0xbcd0e8,
    cloudUnderGlowStrength: 0.14,
    cloudCirrusStrength: 0.35,
    cloudWindSpeed: [0.007, 0.0025],
  },

  'neon-rain-night': {
    // Moody cinematic midnight navy (#030711), crisp silver-blue moonlight key, subtle deep indigo fill for blazing NYC neon & warm office interiors
    sunDirection: [0.52, 0.55, 0.65],
    sunColor: 0x9bc0ff,
    sunIntensity: 0.95,
    ambientColor: 0x0c1528,
    hemiSkyColor: 0x111e38,
    hemiGroundColor: 0x080b14,
    hemiIntensity: 0.26,
    cityBounceDir: [-0.72, 0.16, -0.68],
    cityBounceColor: 0x2b4b7a,
    cityBounceIntensity: 0.14,
    fogColor: 0x030711,
    fogDensity: 0.00046,
    wetness: 0.95,
    nightEmissive: 1.0,
    environmentIntensity: 0.42,

    zenithColor: 0x02050d,
    midSkyColor: 0x040917,
    horizonColor: 0x030711,
    antiSolarColor: 0x050b1a,
    sunScatterColor: 0x2c4c86,
    sunDiskColor: 0xd8e8ff,
    groundBounceColor: 0x040812,
    urbanGlowColor: 0x755224,
    urbanGlowAccentColor: 0x16688a,
    urbanGlowStrength: 0.3,
    urbanGlowFalloff: 11.5,
    rayleighStrength: 0.2,
    mieStrength: 0.22,
    mieG: 0.8,
    sunDiskStrength: 0.0,
    moonStrength: 1.0,
    starIntensity: 0.96,

    cloudCoverage: 0.56,
    cloudSoftness: 0.2,
    cloudLitColor: 0x223b68,
    cloudShadowColor: 0x03060f,
    cloudUnderGlowColor: 0x3a2e28,
    cloudUnderGlowStrength: 0.26,
    cloudCirrusStrength: 0.12,
    cloudWindSpeed: [0.0135, 0.006],
  },

  dawn: {
    // Crisp rose-gold reverse-Manhattanhenge sunrise slicing across cool misty blue Hudson canyons
    sunDirection: makeManhattanCrossStreetDir(false, 8.8),
    sunColor: 0xffab84,
    sunIntensity: 3.4,
    ambientColor: 0x4b6496,
    hemiSkyColor: 0x4e74b5,
    hemiGroundColor: 0x1b1a26,
    hemiIntensity: 0.58,
    cityBounceDir: [-0.8, 0.26, -0.54],
    cityBounceColor: 0xd97d8e,
    cityBounceIntensity: 0.24,
    fogColor: 0x8c9ec4,
    fogDensity: 0.000112,
    wetness: 0.36,
    nightEmissive: 0.52,
    environmentIntensity: 0.88,

    zenithColor: 0x13224d,
    midSkyColor: 0x44639e,
    horizonColor: 0x8c9ec4,
    antiSolarColor: 0x536b9c,
    sunScatterColor: 0xff8f78,
    sunDiskColor: 0xfff1e0,
    groundBounceColor: 0x222230,
    urbanGlowColor: 0xe88a72,
    urbanGlowAccentColor: 0xc96c8e,
    urbanGlowStrength: 0.38,
    urbanGlowFalloff: 10.5,
    rayleighStrength: 1.18,
    mieStrength: 1.38,
    mieG: 0.79,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.2,

    cloudCoverage: 0.5,
    cloudSoftness: 0.17,
    cloudLitColor: 0xffa694,
    cloudShadowColor: 0x34436b,
    cloudUnderGlowColor: 0xff7d78,
    cloudUnderGlowStrength: 0.64,
    cloudCirrusStrength: 0.52,
    cloudWindSpeed: [0.0065, 0.003],
  },
};

// ---------------------------------------------------------------------------
// Custom Photorealistic Manhattan Sky Dome GLSL Shaders
// ---------------------------------------------------------------------------

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldDir = worldPos.xyz - cameraPosition;
  vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  // Keep sky safely inside far clip plane regardless of camera.far (desktop, WebXR, PMREM)
  gl_Position = vec4(clipPos.xy, clipPos.w * 0.999, clipPos.w);
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
#ifndef PI
#define PI 3.14159265359
#endif

uniform vec3 uSunDir;
uniform float uTime;
uniform vec2 uPlayerXZ;
uniform float uIsEnvPass;

uniform vec3 uZenithColor;
uniform vec3 uMidSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uAntiSolarColor;
uniform vec3 uSunScatterColor;
uniform vec3 uSunDiskColor;
uniform vec3 uGroundBounceColor;
uniform vec3 uUrbanGlowColor;
uniform vec3 uUrbanGlowAccentColor;

uniform float uUrbanGlowStrength;
uniform float uUrbanGlowFalloff;
uniform float uRayleighStrength;
uniform float uMieStrength;
uniform float uMieG;
uniform float uSunDiskStrength;
uniform float uMoonStrength;
uniform float uStarIntensity;

uniform float uCloudCoverage;
uniform float uCloudSoftness;
uniform vec3 uCloudLitColor;
uniform vec3 uCloudShadowColor;
uniform vec3 uCloudUnderGlowColor;
uniform float uCloudUnderGlowStrength;
uniform float uCloudCirrusStrength;
uniform vec2 uCloudWindSpeed;

varying vec3 vWorldDir;

// ---------------------------------------------------------------------------
// Artifact-free arithmetic hashes (trig-free, consistent across all GPUs)
// ---------------------------------------------------------------------------

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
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

// Rotated octave matrix to eliminate axis-aligned grid artifacts in clouds
const mat2 CLOUD_ROT = mat2(0.80, -0.60, 0.60, 0.80);

float fbm5(vec2 p) {
  float v = 0.0;
  float amp = 0.525;
  for (int i = 0; i < 5; i++) {
    v += amp * valueNoise(p);
    p = CLOUD_ROT * p * 2.04 + vec2(17.13, 31.71);
    amp *= 0.49;
  }
  return v;
}

float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.585;
  for (int i = 0; i < 3; i++) {
    v += amp * valueNoise(p);
    p = CLOUD_ROT * p * 2.05 + vec2(11.37, 23.89);
    amp *= 0.48;
  }
  return v;
}

// ---------------------------------------------------------------------------
// Physical Rayleigh + Mie Atmospheric Optical Path
// ---------------------------------------------------------------------------

float sphericalAirmass(float cosZenith, float scaleHeightRatio) {
  float mu = max(cosZenith, 0.0);
  float r = 1.0 / max(scaleHeightRatio, 1e-6);
  float rMu = r * mu;
  // Rationalized form prevents catastrophic float cancellation at zenith
  float num = 2.0 * r + 1.0;
  float denom = max(sqrt(max(rMu * rMu + num, 0.0)) + rMu, 1e-5);
  return num / denom;
}

float henyeyGreenstein(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.0004);
  return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
}

// ---------------------------------------------------------------------------
// Volumetric Cloud Layer Density & Directional Lighting
// ---------------------------------------------------------------------------

float sampleCumulusDensity(vec2 uv, float coverage, float softness, float timeShift) {
  // Subtle organic domain warp so cloud puffs curl like real Atlantic stratocumulus
  vec2 warp = vec2(
    valueNoise(uv * 0.65 + vec2(timeShift, -timeShift * 0.4)),
    valueNoise(uv * 0.65 + vec2(-timeShift * 0.5 + 9.2, timeShift * 0.6 + 4.7))
  ) - 0.5;
  float base = fbm5(uv + warp * 0.55);
  float billow = 1.0 - abs(valueNoise(uv * 2.35 - warp * 0.4) * 2.0 - 1.0);
  float shaped = base * 0.82 + billow * 0.18;
  float threshold = 1.0 - coverage;
  return smoothstep(threshold - softness, threshold + softness, shaped);
}

float sampleCumulusCoarse(vec2 uv, float coverage, float softness) {
  float base = fbm3(uv);
  float threshold = 1.0 - coverage;
  return smoothstep(threshold - softness * 1.1, threshold + softness * 1.1, base);
}

// ---------------------------------------------------------------------------
// Procedural Spherical 3D-Cell Starfield (zero pole pinching)
// ---------------------------------------------------------------------------

vec3 sampleStarLayer(vec3 dir, float gridScale, float densityThreshold, float timeSec) {
  vec3 result = vec3(0.0);
  vec3 p = dir * gridScale;
  vec3 cell = floor(p);
  vec3 f = fract(p);

  vec3 rnd = hash33(cell);
  if (rnd.x >= densityThreshold) {
    vec3 starPos = vec3(0.18) + rnd * 0.64;
    float dist = length(f - starPos);

    // Sharp pinpoint falloff
    float mag = (rnd.x - densityThreshold) / max(1.0 - densityThreshold, 1e-4);
    float size = mix(0.045, 0.115, mag * mag);
    float core = 1.0 - smoothstep(0.0, size, dist);
    float brightness = core * core * mix(0.25, 2.2, mag * mag * mag);

    // Subtle atmospheric scintillation (twinkling)
    float twinklePhase = timeSec * (1.8 + rnd.y * 3.4) + rnd.z * 62.83;
    float twinkle = 0.78 + 0.22 * sin(twinklePhase);

    // Blackbody star chromaticity: blue-white O/B -> white A/F -> warm gold G/K -> amber M
    vec3 tint = vec3(1.0, 0.86, 0.68);
    if (rnd.y < 0.28) {
      tint = vec3(0.74, 0.86, 1.0);
    } else if (rnd.y < 0.72) {
      tint = vec3(0.97, 0.98, 1.0);
    }

    result = tint * brightness * twinkle;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Procedural Full Moon with Lunar Maria & Ice-Crystal Halo
// ---------------------------------------------------------------------------

vec3 renderMoon(vec3 dir, vec3 moonDir, float cosTheta) {
  float moonAngularRadius = 0.024; // Slight cinematic scale over NYC skyline
  float cosEdge = cos(moonAngularRadius);

  // Atmospheric misty moonlit halo + faint 22-degree ice ring (Adreno 740 safe pow/acos guards)
  float posCos = max(cosTheta, 0.0);
  float posCos2 = posCos * posCos;
  float innerGlow = (posCos > 0.001 ? pow(max(posCos, 1e-5), 38.0) : 0.0) * 0.42;
  float midGlow = (posCos2 * posCos2 * posCos2) * 0.12;
  float haloDelta = (acos(clamp(cosTheta, -0.999999, 0.999999)) - 0.16) * 26.0;
  float haloRing = exp(-(haloDelta * haloDelta)) * 0.035;
  vec3 col = uSunDiskColor * (innerGlow + midGlow + haloRing);

  if (cosTheta > cosEdge - 0.002) {
    // Tangent frame on lunar disk
    vec3 refUp = abs(moonDir.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 rawRight = cross(refUp, moonDir);
    float rightLen = length(rawRight);
    vec3 moonRight = rightLen > 1e-5 ? (rawRight / rightLen) : vec3(1.0, 0.0, 0.0);
    vec3 moonUp = cross(moonDir, moonRight);
    vec2 lunarUV = vec2(dot(dir, moonRight), dot(dir, moonUp)) / moonAngularRadius;
    float r2 = dot(lunarUV, lunarUV);

    if (r2 < 1.0) {
      float edgeAA = 1.0 - smoothstep(0.88, 1.0, r2);
      float sphereZ = sqrt(max(1.0 - r2, 0.0));
      // Subtle lunar maria pattern + soft limb shading
      float maria = fbm3(lunarUV * 2.8 + vec2(3.1, 1.7));
      float craters = valueNoise(lunarUV * 9.5 + vec2(7.4, 2.2));
      float albedo = mix(0.64, 1.0, smoothstep(0.32, 0.68, maria)) * (0.92 + 0.08 * craters);
      float limb = 0.72 + 0.28 * (sphereZ > 1e-5 ? pow(max(sphereZ, 1e-5), 0.45) : 0.0);
      col += uSunDiskColor * albedo * limb * edgeAA * 2.85;
    }
  }

  return col;
}

// ---------------------------------------------------------------------------
// Main Sky Evaluation
// ---------------------------------------------------------------------------

void main() {
  float dirLen = length(vWorldDir);
  vec3 dir = dirLen > 1e-5 ? (vWorldDir / dirLen) : vec3(0.0, 1.0, 0.0);
  float sunLen = length(uSunDir);
  vec3 sunDir = sunLen > 1e-5 ? (uSunDir / sunLen) : vec3(0.0, 1.0, 0.0);

  float elev = clamp(dir.y, 0.0, 1.0);
  float cosTheta = clamp(dot(dir, sunDir), -1.0, 1.0);

  // 1. Physical Rayleigh + Mie Atmospheric Scattering Gradient
  const vec3 BETA_R = vec3(5.8e-3, 13.5e-3, 33.1e-3);
  float airmassR = sphericalAirmass(elev, 8.4 / 6371.0);
  float airmassM = sphericalAirmass(elev, 1.25 / 6371.0);
  float sunAirmass = sphericalAirmass(max(sunDir.y, 0.02), 8.4 / 6371.0);

  vec3 sunTransmittance = exp(-BETA_R * sunAirmass * (1.2 + uRayleighStrength * 0.55));
  vec3 rayleighInscatter = (1.0 - exp(-BETA_R * min(airmassR, 28.0) * uRayleighStrength));

  // Smooth artistic + physical zenith -> mid-sky -> horizon profile (strictly positive pow base for Adreno 740)
  float oneMinusElev = max(0.0, 1.0 - clamp(elev, 0.0, 1.0));
  float safeOneMinus = max(oneMinusElev, 1e-5);
  float horizonFactor = pow(safeOneMinus, 3.35);
  float midFactor = pow(safeOneMinus, 1.32);

  vec3 baseSky = mix(uZenithColor, uMidSkyColor, smoothstep(0.0, 0.78, midFactor));
  baseSky = mix(baseSky, uHorizonColor, smoothstep(0.12, 1.0, horizonFactor));

  // Crisp atmospheric golden/sun-side horizon haze band contrasting against deep dramatic zenith
  float posCos = max(cosTheta, 0.0);
  float posCos2 = posCos * posCos;
  float wideSunHalo = posCos2 * posCos2;
  float posCos6 = wideSunHalo * posCos2;
  float sunAzimuthWarmth = smoothstep(-0.35, 0.85, cosTheta);
  float horizonHazeBand = exp(-elev * 12.5) * smoothstep(-0.04, 0.025, dir.y);
  vec3 hazeTint = mix(uHorizonColor, uSunScatterColor, sunAzimuthWarmth * 0.42 * uSunDiskStrength);
  baseSky = mix(baseSky, hazeTint, horizonHazeBand * (0.26 + 0.24 * sunAzimuthWarmth * uSunDiskStrength));

  // Physical Rayleigh angular modulation (subtle brightness boost along sun meridian & horizon)
  float phaseR = 0.75 * (1.0 + cosTheta * cosTheta);
  float zenithScatterMask = smoothstep(0.0, 0.55, elev);
  baseSky += baseSky * rayleighInscatter * (phaseR - 0.85) * 0.24 * zenithScatterMask;

  // Belt of Venus / anti-solar twilight hue band at low sun elevations
  float antiSolarMask = (1.0 - smoothstep(-0.85, 0.15, cosTheta)) * exp(-abs(dir.y - 0.06) * 9.5);
  baseSky = mix(baseSky, uAntiSolarColor, antiSolarMask * 0.44 * smoothstep(0.0, 0.22, elev + 0.04));

  // Mie forward-scattering golden aureole & sun-side horizon glow
  float phaseM = henyeyGreenstein(cosTheta, uMieG);
  float horizonMieBoost = mix(1.0, 2.55, exp(-elev * 6.8));
  float mieOptical = 1.0 - exp(-min(airmassM, 18.0) * 0.058);
  vec3 mieScatter = uSunScatterColor * mix(vec3(1.0), sunTransmittance * 1.48, 0.35)
    * (phaseM * 0.62 + wideSunHalo * 0.28 * mieOptical)
    * horizonMieBoost * uMieStrength;

  // Fade Mie glow softly below horizon so lower hemisphere stays grounded
  float aboveHorizonMask = smoothstep(-0.08, 0.04, dir.y);
  vec3 skyCol = baseSky + mieScatter * aboveHorizonMask;

  // 2. Glowing Sun Disk & Golden Corona (or Moon at Night)
  if (uSunDiskStrength > 0.001) {
    float sunVisibility = smoothstep(-0.045, 0.015, dir.y);
    // Crisp limb-darkened solar disk + blazing golden corona (Adreno-safe pow guard)
    float diskCore = smoothstep(0.99945, 0.99988, cosTheta);
    float innerCorona = (posCos > 0.001 ? pow(max(posCos, 1e-5), 420.0) : 0.0) * 2.5;
    float outerCorona = (posCos > 0.001 ? pow(max(posCos, 1e-5), 42.0) : 0.0) * 0.56;
    float sunRadiance = (diskCore * 14.5 + innerCorona + outerCorona) * uSunDiskStrength * sunVisibility;
    // Clamp extreme HDR spike in PMREM pass to keep glass/wet-street reflections crisp without fireflies
    float peakLimit = mix(18.0, 4.2, uIsEnvPass);
    skyCol += min(uSunDiskColor * sunRadiance, vec3(peakLimit));
  }

  if (uMoonStrength > 0.001) {
    float moonVisibility = smoothstep(-0.03, 0.04, dir.y);
    skyCol += renderMoon(dir, sunDir, cosTheta) * uMoonStrength * moonVisibility;
  }

  // 3. Dusk & Night Starfield (upper sky, naturally occluded by NYC horizon glow & clouds)
  vec3 starAccum = vec3(0.0);
  if (uStarIntensity > 0.005 && dir.y > 0.04) {
    float starHorizonFade = smoothstep(0.05, 0.38, dir.y);
    // Keep stars away from bright moon/sun glare
    float glareSuppress = 1.0 - smoothstep(0.94, 0.995, cosTheta) * 0.85;
    starAccum += sampleStarLayer(dir, 145.0, 0.905, uTime);
    starAccum += sampleStarLayer(dir, 265.0, 0.935, uTime * 1.17 + 4.2) * 0.58;
    starAccum *= uStarIntensity * starHorizonFade * glareSuppress;
  }

  // 4. Animated Multi-Octave FBM Volumetric Cloud Deck (curved atmospheric shell)
  float cloudAlpha = 0.0;
  if (dir.y > 0.012 && (uCloudCoverage > 0.01 || uCloudCirrusStrength > 0.01)) {
    // Rationalized curved Earth-concentric shell intersection in km (full FP32 precision at zenith)
    const float R_EARTH_KM = 6371.0;
    const float CLOUD_ALT_KM = 2.4;
    float rY = R_EARTH_KM * dir.y;
    float cloudTerm = 2.0 * R_EARTH_KM * CLOUD_ALT_KM + CLOUD_ALT_KM * CLOUD_ALT_KM;
    float shellDistKm = cloudTerm / max(sqrt(max(rY * rY + cloudTerm, 0.0)) + rY, 1e-5);
    vec2 cloudWorldKm = dir.xz * shellDistKm;

    vec2 playerParallax = uPlayerXZ * 0.000014;
    vec2 windShift = uCloudWindSpeed * uTime;
    vec2 cloudUV = cloudWorldKm * 0.155 + windShift + playerParallax;

    float horizonCloudFade = smoothstep(0.012, 0.19, dir.y);
    float density = sampleCumulusDensity(cloudUV, uCloudCoverage, uCloudSoftness, uTime * 0.006);

    // Directional self-shadowing: march 2 coarse samples toward the sun/moon along cloud plane
    float sunHorizLen = length(sunDir.xz);
    vec2 sunHorizDir = sunHorizLen > 1e-5 ? (sunDir.xz / sunHorizLen) : vec2(1.0, 0.0);
    float sunLowFactor = mix(1.85, 0.55, clamp(sunDir.y, 0.0, 1.0));
    vec2 sunStep = sunHorizDir * (0.14 * sunLowFactor);

    float dSunNear = sampleCumulusCoarse(cloudUV + sunStep * 0.65, uCloudCoverage, uCloudSoftness);
    float dSunFar = sampleCumulusCoarse(cloudUV + sunStep * 1.85, uCloudCoverage, uCloudSoftness);
    float opticalDepthSun = dSunNear * 1.45 + dSunFar * 1.15;

    // Dual-octave Beer-Lambert multi-scattering + powder sugar volumetric shading
    float primaryTrans = exp(-opticalDepthSun * 1.55);
    float multiScatter = exp(-opticalDepthSun * 0.42) * 0.34;
    float transmittance = max(primaryTrans, multiScatter);
    float powder = 1.0 - exp(-density * 2.65);
    float directLight = clamp(transmittance * mix(1.0, powder * 1.55, 0.58), 0.0, 1.0);

    // Dual-lobe forward scattering + fiery golden backlit cloud rims around sun
    float cloudPhase = mix(
      henyeyGreenstein(cosTheta, 0.72),
      henyeyGreenstein(cosTheta, -0.25),
      0.18
    );
    float edgeThinness = smoothstep(0.02, 0.38, density) * (1.0 - smoothstep(0.42, 0.96, density) * 0.72);
    float silverLining = clamp(cloudPhase * 0.95, 0.0, 2.8) * edgeThinness * (0.28 + 0.72 * primaryTrans);
    float backlitRim = posCos6 * edgeThinness * (0.35 + 0.65 * transmittance);

    // Sculptural shadow-to-lit contrast + backlit golden rims + sunset/NYC under-lit belly glow
    float underLitMask = smoothstep(0.02, 0.52, oneMinusElev) * (0.45 + 0.55 * density);
    float litContrast = smoothstep(0.06, 0.92, directLight * 1.18);
    vec3 rimColor = mix(uCloudLitColor, uSunScatterColor, 0.55);
    vec3 cloudColor = mix(uCloudShadowColor, uCloudLitColor, litContrast);
    cloudColor += rimColor * (silverLining * 0.92 + backlitRim * 0.52 * uSunDiskStrength);
    cloudColor += uCloudUnderGlowColor * uCloudUnderGlowStrength * underLitMask * (0.32 + 0.68 * (1.0 - litContrast));

    // Blend distant clouds softly into atmospheric horizon haze
    float aerialMix = 1.0 - smoothstep(0.025, 0.24, dir.y);
    cloudColor = mix(cloudColor, uHorizonColor + mieScatter * 0.35, aerialMix * 0.72);

    cloudAlpha = density * horizonCloudFade * 0.92;

    // High-altitude wispy cirrus layer catching sunlit peach/gold rays above cumulus deck
    if (uCloudCirrusStrength > 0.01 && cloudAlpha < 0.88) {
      vec2 cirrusUV = cloudWorldKm * 0.095 + windShift * 1.65 + playerParallax * 0.6;
      // Anisotropic stretch along prevailing high-altitude jet stream
      vec2 stretchedUV = vec2(cirrusUV.x * 1.85, cirrusUV.y * 0.62);
      float cNoise = fbm3(stretchedUV + vec2(fbm3(stretchedUV * 1.6) * 0.45));
      float cirrus = smoothstep(0.56, 0.84, cNoise) * uCloudCirrusStrength * horizonCloudFade;
      vec3 cirrusCol = mix(uCloudLitColor, uSunScatterColor, 0.48) * (0.95 + 0.68 * posCos6);
      float cirrusVis = cirrus * (1.0 - cloudAlpha);
      skyCol = mix(skyCol, cirrusCol, clamp(cirrusVis * 0.74, 0.0, 0.78));
      cloudAlpha = clamp(cloudAlpha + cirrusVis * 0.45, 0.0, 1.0);
    }

    // Apply stars behind clouds, then composite volumetric cumulus
    skyCol += starAccum * (1.0 - cloudAlpha * 0.94);
    skyCol = mix(skyCol, cloudColor, cloudAlpha);
  } else {
    skyCol += starAccum;
  }

  // 5. Warm Golden-Amber NYC Urban Skyglow Dome on the Horizon
  // Guard atan(0.0, 0.0) at zenith/nadir poles (PMREM +Y/-Y faces) against Adreno 740 NaN
  float dirHorizLen = length(dir.xz);
  float azim = dirHorizLen > 1e-5 ? atan(dir.x, dirHorizLen > 1e-5 ? -dir.z : 1.0) : 0.0;
  // Subtle organic skyline density pockets (Midtown / Times Square / Lower Manhattan glow)
  float skylineWave = 0.78
    + 0.14 * sin(azim * 3.0 + 0.6)
    + 0.08 * cos(azim * 7.0 - 1.2);
  float glowBand = exp(-abs(dir.y - 0.032) * uUrbanGlowFalloff) * smoothstep(-0.10, 0.018, dir.y);
  // Subtle warm-amber to magenta-violet urban neon variation along azimuth (strongest at night)
  float accentMix = 0.5 + 0.5 * sin(azim * 2.0 + 1.1);
  vec3 urbanCol = mix(uUrbanGlowColor, uUrbanGlowAccentColor, accentMix * 0.35);
  skyCol += urbanCol * glowBand * skylineWave * uUrbanGlowStrength;

  // 6. Seamless Fog-Horizon Anchor & Below-Horizon City Bounce (critical for PMREM glass/water reflections!)
  if (dir.y < 0.02) {
    float belowT = 1.0 - smoothstep(-0.34, 0.02, dir.y);
    vec3 lowerBounce = mix(uHorizonColor, uGroundBounceColor, belowT);

    // During PMREM environment baking, inject subtle Manhattan skyline window/street reflection bands
    // below the horizon so glass skyscrapers & wet asphalt reflect authentic urban cityscape radiance
    if (uIsEnvPass > 0.5) {
      float cityBand = smoothstep(-0.28, -0.04, dir.y) * (1.0 - smoothstep(-0.02, 0.01, dir.y));
      float windowMod = 0.55 + 0.45 * valueNoise(vec2(azim * 14.0, dir.y * 42.0));
      lowerBounce += urbanCol * cityBand * windowMod * (0.28 + uUrbanGlowStrength * 0.65);
    }

    float horizonSeamBlend = 1.0 - smoothstep(-0.06, 0.02, dir.y);
    skyCol = mix(skyCol, lowerBounce, horizonSeamBlend);
  }

  gl_FragColor = vec4(max(skyCol, vec3(0.0)), 1.0);

  #include <tonemapping_fragment>
  #include <colorspace_fragment>

  // Subtle 8-bit anti-banding triangular dither on screen pass (skipped in half-float PMREM pass)
  if (uIsEnvPass < 0.5) {
    float dither = hash12(gl_FragCoord.xy) + hash12(gl_FragCoord.xy + vec2(37.0, 17.0)) - 1.0;
    gl_FragColor.rgb += dither * (0.45 / 255.0);
  }
}
`;

// ---------------------------------------------------------------------------
// Uniform Container Typing
// ---------------------------------------------------------------------------

interface SkySharedUniforms {
  uSunDir: { value: THREE.Vector3 };
  uTime: { value: number };
  uPlayerXZ: { value: THREE.Vector2 };
  uZenithColor: { value: THREE.Color };
  uMidSkyColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uAntiSolarColor: { value: THREE.Color };
  uSunScatterColor: { value: THREE.Color };
  uSunDiskColor: { value: THREE.Color };
  uGroundBounceColor: { value: THREE.Color };
  uUrbanGlowColor: { value: THREE.Color };
  uUrbanGlowAccentColor: { value: THREE.Color };
  uUrbanGlowStrength: { value: number };
  uUrbanGlowFalloff: { value: number };
  uRayleighStrength: { value: number };
  uMieStrength: { value: number };
  uMieG: { value: number };
  uSunDiskStrength: { value: number };
  uMoonStrength: { value: number };
  uStarIntensity: { value: number };
  uCloudCoverage: { value: number };
  uCloudSoftness: { value: number };
  uCloudLitColor: { value: THREE.Color };
  uCloudShadowColor: { value: THREE.Color };
  uCloudUnderGlowColor: { value: THREE.Color };
  uCloudUnderGlowStrength: { value: number };
  uCloudCirrusStrength: { value: number };
  uCloudWindSpeed: { value: THREE.Vector2 };
}

// ---------------------------------------------------------------------------
// SkyAndAtmosphere Controller
// ---------------------------------------------------------------------------

export class SkyAndAtmosphere {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;

  private readonly sharedUniforms: SkySharedUniforms;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly skyDome: THREE.Mesh;

  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly pmremScene: THREE.Scene;
  private readonly pmremSkyMaterial: THREE.ShaderMaterial;
  private readonly pmremSkyMesh: THREE.Mesh;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly cityBounceLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;

  private readonly lightingState: LightingState;

  // Pre-allocated scratch math objects for zero-allocation per-frame shadow snapping & sun projection
  private readonly _lightDir = new THREE.Vector3(0, 1, 0);
  private readonly _lightRight = new THREE.Vector3(1, 0, 0);
  private readonly _lightUp = new THREE.Vector3(0, 0, 1);
  private readonly _worldUp = new THREE.Vector3(0, 1, 0);
  private readonly _altUp = new THREE.Vector3(0, 0, 1);
  private readonly _snappedTarget = new THREE.Vector3();
  private readonly _lastPlayerPos = new THREE.Vector3();
  private readonly _projViewMatrix = new THREE.Matrix4();
  private readonly _projViewDir = new THREE.Vector3();
  private readonly _projClipPos = new THREE.Vector4();

  private elapsedTime = 0;

  // Dynamic shadow budget state (adjustable at runtime for Quest 3S Mobile VR / PC tiers)
  private shadowsEnabled = true;
  private shadowMapSize = DEFAULT_SHADOW_MAP_SIZE;
  private shadowFrustumExtent = DEFAULT_SHADOW_FRUSTUM_EXTENT;
  private shadowTexelWorldSize = (DEFAULT_SHADOW_FRUSTUM_EXTENT * 2) / DEFAULT_SHADOW_MAP_SIZE;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    // Configure crisp PCFSoftShadowMap on renderer
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // Shared uniform blocks (referenced by both main sky dome & PMREM cubemap baking sphere)
    this.sharedUniforms = {
      uSunDir: { value: new THREE.Vector3(-0.85, 0.2, -0.48).normalize() },
      uTime: { value: 0 },
      uPlayerXZ: { value: new THREE.Vector2(0, 0) },
      uZenithColor: { value: new THREE.Color(0x12194a) },
      uMidSkyColor: { value: new THREE.Color(0x345294) },
      uHorizonColor: { value: new THREE.Color(0xde9355) },
      uAntiSolarColor: { value: new THREE.Color(0x7d4c78) },
      uSunScatterColor: { value: new THREE.Color(0xff8e36) },
      uSunDiskColor: { value: new THREE.Color(0xfff4d6) },
      uGroundBounceColor: { value: new THREE.Color(0x221a1f) },
      uUrbanGlowColor: { value: new THREE.Color(0xf08834) },
      uUrbanGlowAccentColor: { value: new THREE.Color(0xd45b42) },
      uUrbanGlowStrength: { value: 0.48 },
      uUrbanGlowFalloff: { value: 11.5 },
      uRayleighStrength: { value: 1.28 },
      uMieStrength: { value: 1.58 },
      uMieG: { value: 0.81 },
      uSunDiskStrength: { value: 1.0 },
      uMoonStrength: { value: 0.0 },
      uStarIntensity: { value: 0.1 },
      uCloudCoverage: { value: 0.48 },
      uCloudSoftness: { value: 0.16 },
      uCloudLitColor: { value: new THREE.Color(0xffb45c) },
      uCloudShadowColor: { value: new THREE.Color(0x2a2748) },
      uCloudUnderGlowColor: { value: new THREE.Color(0xff6e2b) },
      uCloudUnderGlowStrength: { value: 0.68 },
      uCloudCirrusStrength: { value: 0.48 },
      uCloudWindSpeed: { value: new THREE.Vector2(0.0085, 0.0038) },
    };

    // 1. Main Atmospheric Sky Dome (26000m BackSide sphere following player XZ)
    const skyGeo = new THREE.SphereGeometry(SKY_DOME_RADIUS, 64, 36);
    this.skyMaterial = new THREE.ShaderMaterial({
      name: 'ManhattanSkyDomeMaterial',
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: {
        ...this.sharedUniforms,
        uIsEnvPass: { value: 0.0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: true,
    });

    this.skyDome = new THREE.Mesh(skyGeo, this.skyMaterial);
    this.skyDome.name = 'ManhattanSkyDome';
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -10000;
    this.skyDome.matrixAutoUpdate = true;
    this.scene.add(this.skyDome);

    // 2. Real-time PMREM Cubemap Baking Pipeline
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileCubemapShader();

    this.pmremScene = new THREE.Scene();
    const pmremGeo = new THREE.SphereGeometry(PMREM_SPHERE_RADIUS, 48, 28);
    this.pmremSkyMaterial = new THREE.ShaderMaterial({
      name: 'ManhattanPMREMSkyMaterial',
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: {
        ...this.sharedUniforms,
        uIsEnvPass: { value: 1.0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: false,
    });
    this.pmremSkyMesh = new THREE.Mesh(pmremGeo, this.pmremSkyMaterial);
    this.pmremSkyMesh.frustumCulled = false;
    this.pmremScene.add(this.pmremSkyMesh);

    // 3. Directional Sun / Moon Light with Texel-Snapped Shadows (dynamically resizable via setShadowBudget)
    this.sunLight = new THREE.DirectionalLight(0xff9d42, 4.4);
    this.sunLight.name = 'ManhattanSunMoonLight';
    this.sunLight.castShadow = this.shadowsEnabled;
    this.sunLight.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
    this.sunLight.shadow.camera.left = -this.shadowFrustumExtent;
    this.sunLight.shadow.camera.right = this.shadowFrustumExtent;
    this.sunLight.shadow.camera.top = this.shadowFrustumExtent;
    this.sunLight.shadow.camera.bottom = -this.shadowFrustumExtent;
    this.sunLight.shadow.camera.near = SHADOW_CAMERA_NEAR;
    this.sunLight.shadow.camera.far = SHADOW_CAMERA_FAR;
    this.sunLight.shadow.bias = DEFAULT_SHADOW_BIAS;
    this.sunLight.shadow.normalBias = DEFAULT_SHADOW_NORMAL_BIAS;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Hemisphere Sky / Urban Canyon Bounce Light (high-contrast Insomniac cool shadow fill)
    this.hemiLight = new THREE.HemisphereLight(0x3b67a8, 0x16141c, 0.62);
    this.hemiLight.name = 'ManhattanHemisphereLight';
    this.scene.add(this.hemiLight);

    // Subtle Warm Midtown City Bounce Fill Light (shadowless 3-point architectural modeling)
    this.cityBounceLight = new THREE.DirectionalLight(0xe87a34, 0.26);
    this.cityBounceLight.name = 'MidtownCityBounceLight';
    this.cityBounceLight.castShadow = false;
    this.cityBounceLight.position.set(76, 28, 58);
    this.scene.add(this.cityBounceLight);

    // Aerial Perspective Exponential Fog (tuned for 15km Manhattan skyline)
    this.fog = new THREE.FogExp2(0xde9355, 0.000086);
    this.scene.fog = this.fog;

    // Reusable LightingState object (mutated in-place on preset changes)
    this.lightingState = {
      preset: 'golden-hour',
      sunDirection: new THREE.Vector3(),
      sunColor: new THREE.Color(),
      sunIntensity: 4.4,
      ambientColor: new THREE.Color(),
      fogColor: new THREE.Color(),
      fogDensity: 0.000086,
      wetness: 0.18,
      nightEmissive: 0.38,
    };

    // Initialize default iconic Manhattanhenge Golden Hour preset & bake initial PMREM
    this.setPreset('golden-hour');
  }

  public setPreset(preset: TimeOfDayPreset): LightingState {
    const cfg = PRESET_CONFIGS[preset];

    // 1. Update Sun / Moon Direction & Orthonormal Light-Space Basis for Texel Snapping
    this._lightDir
      .set(cfg.sunDirection[0], cfg.sunDirection[1], cfg.sunDirection[2])
      .normalize();
    this.rebuildLightBasis();

    // 2. Update Shared LightingState (in-place to prevent allocations for polling callers)
    this.lightingState.preset = preset;
    this.lightingState.sunDirection.copy(this._lightDir);
    this.lightingState.sunColor.setHex(cfg.sunColor);
    this.lightingState.sunIntensity = cfg.sunIntensity;
    this.lightingState.ambientColor.setHex(cfg.ambientColor);
    this.lightingState.fogColor.setHex(cfg.fogColor);
    this.lightingState.fogDensity = cfg.fogDensity;
    this.lightingState.wetness = cfg.wetness;
    this.lightingState.nightEmissive = cfg.nightEmissive;

    // 3. Update Three.js Lights & Fog
    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;

    this.hemiLight.color.setHex(cfg.hemiSkyColor);
    this.hemiLight.groundColor.setHex(cfg.hemiGroundColor);
    this.hemiLight.intensity = cfg.hemiIntensity;

    this.cityBounceLight.color.setHex(cfg.cityBounceColor);
    this.cityBounceLight.intensity = cfg.cityBounceIntensity;
    this.cityBounceLight.position
      .set(cfg.cityBounceDir[0], cfg.cityBounceDir[1], cfg.cityBounceDir[2])
      .normalize()
      .multiplyScalar(120);

    this.fog.color.setHex(cfg.fogColor);
    this.fog.density = cfg.fogDensity;
    this.scene.fog = this.fog;

    // 4. Update Atmospheric Sky Dome Uniforms
    const u = this.sharedUniforms;
    u.uSunDir.value.copy(this._lightDir);
    u.uZenithColor.value.setHex(cfg.zenithColor);
    u.uMidSkyColor.value.setHex(cfg.midSkyColor);
    u.uHorizonColor.value.setHex(cfg.horizonColor);
    u.uAntiSolarColor.value.setHex(cfg.antiSolarColor);
    u.uSunScatterColor.value.setHex(cfg.sunScatterColor);
    u.uSunDiskColor.value.setHex(cfg.sunDiskColor);
    u.uGroundBounceColor.value.setHex(cfg.groundBounceColor);
    u.uUrbanGlowColor.value.setHex(cfg.urbanGlowColor);
    u.uUrbanGlowAccentColor.value.setHex(cfg.urbanGlowAccentColor);
    u.uUrbanGlowStrength.value = cfg.urbanGlowStrength;
    u.uUrbanGlowFalloff.value = cfg.urbanGlowFalloff;
    u.uRayleighStrength.value = cfg.rayleighStrength;
    u.uMieStrength.value = cfg.mieStrength;
    u.uMieG.value = cfg.mieG;
    u.uSunDiskStrength.value = cfg.sunDiskStrength;
    u.uMoonStrength.value = cfg.moonStrength;
    u.uStarIntensity.value = cfg.starIntensity;
    u.uCloudCoverage.value = cfg.cloudCoverage;
    u.uCloudSoftness.value = cfg.cloudSoftness;
    u.uCloudLitColor.value.setHex(cfg.cloudLitColor);
    u.uCloudShadowColor.value.setHex(cfg.cloudShadowColor);
    u.uCloudUnderGlowColor.value.setHex(cfg.cloudUnderGlowColor);
    u.uCloudUnderGlowStrength.value = cfg.cloudUnderGlowStrength;
    u.uCloudCirrusStrength.value = cfg.cloudCirrusStrength;
    u.uCloudWindSpeed.value.set(cfg.cloudWindSpeed[0], cfg.cloudWindSpeed[1]);

    // 5. Re-snap Directional Shadow Frustum to Last Known Player Position
    this.updateShadowFrustum(this._lastPlayerPos);

    // 6. Bake Real-Time PMREM Environment Cubemap & Assign to scene.environment
    this.bakeEnvironmentMap(cfg.environmentIntensity);

    return this.lightingState;
  }

  public setShadowBudget(enabled: boolean, mapSize: number, extent: number): void {
    const nextEnabled = Boolean(enabled);
    const nextMapSize =
      Number.isFinite(mapSize) && mapSize > 0
        ? Math.max(MIN_SHADOW_MAP_SIZE, Math.min(MAX_SHADOW_MAP_SIZE, Math.round(mapSize)))
        : this.shadowMapSize;
    const nextExtent =
      Number.isFinite(extent) && extent > 0
        ? Math.max(MIN_SHADOW_FRUSTUM_EXTENT, Math.min(MAX_SHADOW_FRUSTUM_EXTENT, extent))
        : this.shadowFrustumExtent;

    const mapSizeChanged = nextMapSize !== this.shadowMapSize;
    const extentChanged = nextExtent !== this.shadowFrustumExtent;
    const enabledChanged = nextEnabled !== this.shadowsEnabled;

    this.shadowsEnabled = nextEnabled;
    this.shadowMapSize = nextMapSize;
    this.shadowFrustumExtent = nextExtent;
    this.shadowTexelWorldSize = (this.shadowFrustumExtent * 2) / this.shadowMapSize;

    // Toggle sunLight.castShadow cleanly WITHOUT toggling renderer.shadowMap.enabled
    // (mutating renderer.shadowMap.enabled flips #define USE_SHADOWMAP across every material
    // and triggers a ~20s global shader recompilation stall on quality switch).
    this.sunLight.castShadow = nextEnabled;

    const existingMap = this.sunLight.shadow.map;
    const mapResolutionMismatch =
      existingMap !== null &&
      (existingMap.width !== this.shadowMapSize || existingMap.height !== this.shadowMapSize);

    if (!nextEnabled || mapSizeChanged || mapResolutionMismatch) {
      // Release old GPU shadow render target (immediately frees VRAM on Quest 3S when disabled,
      // or forces WebGLShadowMap to reallocate cleanly at the new resolution when enabled)
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      if (this.sunLight.shadow.mapPass) {
        this.sunLight.shadow.mapPass.dispose();
        this.sunLight.shadow.mapPass = null;
      }
    }

    if (mapSizeChanged) {
      this.sunLight.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
    }

    if (extentChanged) {
      const cam = this.sunLight.shadow.camera;
      cam.left = -this.shadowFrustumExtent;
      cam.right = this.shadowFrustumExtent;
      cam.top = this.shadowFrustumExtent;
      cam.bottom = -this.shadowFrustumExtent;
      cam.updateProjectionMatrix();
    }

    if (mapSizeChanged || extentChanged) {
      // Keep shadow biases razor-crisp and proportional to world-space shadow texel size
      // (calibrated to bias=-0.0003, normalBias=0.045 at 2048px / 175m extent -> zero acne, zero peter-panning)
      this.sunLight.shadow.bias = DEFAULT_SHADOW_BIAS;
      this.sunLight.shadow.normalBias = Math.max(
        0.032,
        Math.min(0.11, this.shadowTexelWorldSize * SHADOW_NORMAL_BIAS_PER_TEXEL)
      );
    }

    if (nextEnabled && (enabledChanged || mapSizeChanged || extentChanged || mapResolutionMismatch)) {
      this.sunLight.shadow.needsUpdate = true;
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (enabledChanged || mapSizeChanged || extentChanged) {
      this.updateShadowFrustum(this._lastPlayerPos);
    }
  }

  public getLightingState(): LightingState {
    return this.lightingState;
  }

  /**
   * Projects the infinite directional sun vector into screen-space UV [0..1] coordinates
   * with smooth visibility falloff (0..1) for real-time Volumetric Manhattanhenge God-Rays.
   * Zero per-frame allocations; safe for perspective, orthographic, and off-axis WebXR cameras.
   */
  public projectSunToScreen(
    camera: THREE.Camera,
    out: { x: number; y: number; visible: number }
  ): void {
    const sunDiskStrength = this.sharedUniforms.uSunDiskStrength.value;
    if (sunDiskStrength <= 0.001) {
      out.x = 0.5;
      out.y = 0.5;
      out.visible = 0;
      return;
    }

    camera.updateWorldMatrix(true, false);
    this._projViewMatrix.copy(camera.matrixWorld).invert();
    // Transform infinite sun direction into camera view space (camera looks down -Z)
    this._projViewDir.copy(this._lightDir).transformDirection(this._projViewMatrix);

    const forwardDot = -this._projViewDir.z;
    if (!Number.isFinite(forwardDot) || forwardDot <= 0.02) {
      out.x = 0.5;
      out.y = 0.5;
      out.visible = 0;
      return;
    }

    // Project distant point along view-space sun ray (exact infinite UV for Perspective & safe for Ortho)
    this._projClipPos
      .set(
        this._projViewDir.x * 1000,
        this._projViewDir.y * 1000,
        this._projViewDir.z * 1000,
        1
      )
      .applyMatrix4(camera.projectionMatrix);

    const cw = this._projClipPos.w;
    if (!Number.isFinite(cw) || cw <= 1e-5) {
      out.x = 0.5;
      out.y = 0.5;
      out.visible = 0;
      return;
    }

    const u = (this._projClipPos.x / cw) * 0.5 + 0.5;
    const v = (this._projClipPos.y / cw) * 0.5 + 0.5;
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      out.x = 0.5;
      out.y = 0.5;
      out.visible = 0;
      return;
    }

    // Smoothly fade rays before sun leaves forward hemisphere or moves far outside screen border
    const facingFade = smoothstep(0.08, 0.38, forwardDot);
    const offX = u < 0 ? -u : u > 1 ? u - 1 : 0;
    const offY = v < 0 ? -v : v > 1 ? v - 1 : 0;
    const offDist = Math.hypot(offX, offY);
    const edgeFade = 1 - smoothstep(0.0, 0.55, offDist);
    const elevFade = smoothstep(-0.02, 0.06, this._lightDir.y);

    out.x = Math.max(-1.0, Math.min(2.0, u));
    out.y = Math.max(-1.0, Math.min(2.0, v));
    out.visible = Math.max(0, Math.min(1, facingFade * edgeFade * elevFade * sunDiskStrength));
  }

  public update(playerPos: THREE.Vector3, dt: number): void {
    // Guard against huge dt spikes (e.g., background tab resume)
    const safeDt = dt > 0 ? (dt < 0.1 ? dt : 0.1) : 0;
    this.elapsedTime += safeDt;
    this._lastPlayerPos.copy(playerPos);

    // Animate volumetric cloud drift, twinkling stars, and subtle horizontal cloud parallax
    this.sharedUniforms.uTime.value = this.elapsedTime;
    this.sharedUniforms.uPlayerXZ.value.set(playerPos.x, playerPos.z);

    // Keep 26000m sky dome centered horizontally on player XZ
    this.skyDome.position.set(playerPos.x, 0, playerPos.z);

    // Snap orthographic shadow camera in light-space texel increments (skip when shadows disabled)
    if (this.shadowsEnabled) {
      this.updateShadowFrustum(playerPos);
    }
  }

  public dispose(): void {
    this.scene.remove(this.skyDome);
    this.scene.remove(this.sunLight);
    this.scene.remove(this.sunLight.target);
    this.scene.remove(this.hemiLight);
    this.scene.remove(this.cityBounceLight);

    if (this.scene.fog === this.fog) {
      this.scene.fog = null;
    }

    if (this.envRenderTarget) {
      if (this.scene.environment === this.envRenderTarget.texture) {
        this.scene.environment = null;
      }
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }

    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    if (this.sunLight.shadow.mapPass) {
      this.sunLight.shadow.mapPass.dispose();
      this.sunLight.shadow.mapPass = null;
    }

    this.skyDome.geometry.dispose();
    this.skyMaterial.dispose();
    this.pmremSkyMesh.geometry.dispose();
    this.pmremSkyMaterial.dispose();
    this.pmremGenerator.dispose();
  }

  // -------------------------------------------------------------------------
  // Internal Helpers (Zero Per-Frame Allocations)
  // -------------------------------------------------------------------------

  private rebuildLightBasis(): void {
    // Match Three.js DirectionalLight shadow camera lookAt basis:
    // +Z_light = sunDir (target -> light), +X_light = cross(up, +Z_light), +Y_light = cross(+Z_light, +X_light)
    const upRef = Math.abs(this._lightDir.y) > 0.985 ? this._altUp : this._worldUp;
    this._lightRight.crossVectors(upRef, this._lightDir).normalize();
    this._lightUp.crossVectors(this._lightDir, this._lightRight).normalize();
  }

  private updateShadowFrustum(focusPos: THREE.Vector3): void {
    if (!this.shadowsEnabled) {
      // Keep directional light direction aligned along _lightDir with zero frustum snapping overhead
      this.sunLight.target.position.set(0, 0, 0);
      this.sunLight.position.copy(this._lightDir).multiplyScalar(SHADOW_LIGHT_DISTANCE);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.updateMatrixWorld();
      return;
    }

    const texel = this.shadowTexelWorldSize;

    // Project focus position into light-space orthonormal coordinates and snap to exact texel grid
    const projX = focusPos.dot(this._lightRight);
    const projY = focusPos.dot(this._lightUp);
    const projZ = focusPos.dot(this._lightDir);

    const snappedX = Math.round(projX / texel) * texel;
    const snappedY = Math.round(projY / texel) * texel;
    const snappedZ = Math.round(projZ / texel) * texel;

    this._snappedTarget
      .set(0, 0, 0)
      .addScaledVector(this._lightRight, snappedX)
      .addScaledVector(this._lightUp, snappedY)
      .addScaledVector(this._lightDir, snappedZ);

    this.sunLight.target.position.copy(this._snappedTarget);
    this.sunLight.position
      .copy(this._snappedTarget)
      .addScaledVector(this._lightDir, SHADOW_LIGHT_DISTANCE);

    this.sunLight.target.updateMatrixWorld();
    this.sunLight.updateMatrixWorld();
  }

  private bakeEnvironmentMap(environmentIntensity: number): void {
    const prevTarget = this.envRenderTarget;
    const nextTarget = this.pmremGenerator.fromScene(
      this.pmremScene,
      0.012,
      0.1,
      PMREM_SPHERE_RADIUS * 2,
      { size: 256 }
    );

    this.envRenderTarget = nextTarget;
    this.scene.environment = nextTarget.texture;
    this.scene.environmentIntensity = environmentIntensity;

    if (prevTarget) {
      prevTarget.dispose();
    }
  }
}
