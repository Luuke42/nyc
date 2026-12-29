import * as THREE from 'three';
import type { LightingState, TimeOfDayPreset } from '../types.ts';
import { MANHATTAN_GRID_ANGLE_RAD } from '../world/worldCoords.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SKY_DOME_RADIUS = 26000;
const PMREM_SPHERE_RADIUS = 50;
const DEFAULT_SHADOW_MAP_SIZE = 2048;
const DEFAULT_SHADOW_FRUSTUM_EXTENT = 260;
const MIN_SHADOW_MAP_SIZE = 256;
const MAX_SHADOW_MAP_SIZE = 4096;
const MIN_SHADOW_FRUSTUM_EXTENT = 30;
const MAX_SHADOW_FRUSTUM_EXTENT = 800;
const SHADOW_LIGHT_DISTANCE = 760;
const SHADOW_CAMERA_NEAR = 20;
const SHADOW_CAMERA_FAR = 1650;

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
    // Iconic Insomniac Spider-Man late-afternoon Manhattanhenge sunlight slicing down cross-streets
    sunDirection: makeManhattanCrossStreetDir(true, 11.0),
    sunColor: 0xffae57,
    sunIntensity: 3.35,
    ambientColor: 0x736b8e,
    hemiSkyColor: 0x6d84cc,
    hemiGroundColor: 0x4f3829,
    hemiIntensity: 0.78,
    cityBounceDir: [0.76, 0.28, 0.58],
    cityBounceColor: 0xff934a,
    cityBounceIntensity: 0.42,
    fogColor: 0xd49164,
    fogDensity: 0.000092,
    wetness: 0.18,
    nightEmissive: 0.35,
    environmentIntensity: 1.05,

    zenithColor: 0x1a2a64,
    midSkyColor: 0x4b6ba8,
    horizonColor: 0xd49164,
    antiSolarColor: 0x8f5f7e,
    sunScatterColor: 0xff9d47,
    sunDiskColor: 0xfff0d0,
    groundBounceColor: 0x3b2c25,
    urbanGlowColor: 0xeb8d3f,
    urbanGlowAccentColor: 0xd96b43,
    urbanGlowStrength: 0.44,
    urbanGlowFalloff: 10.5,
    rayleighStrength: 1.15,
    mieStrength: 1.35,
    mieG: 0.79,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.08,

    cloudCoverage: 0.46,
    cloudSoftness: 0.18,
    cloudLitColor: 0xffad58,
    cloudShadowColor: 0x4d4368,
    cloudUnderGlowColor: 0xff8038,
    cloudUnderGlowStrength: 0.55,
    cloudCirrusStrength: 0.42,
    cloudWindSpeed: [0.0085, 0.0038],
  },

  midday: {
    // Crisp bright NYC summer blue sky, crisp sun shadows, bright reflective glass
    sunDirection: [-0.33, 0.85, 0.41],
    sunColor: 0xfff8eb,
    sunIntensity: 3.85,
    ambientColor: 0x90b6dc,
    hemiSkyColor: 0x84b9f4,
    hemiGroundColor: 0x5c5e64,
    hemiIntensity: 0.96,
    cityBounceDir: [0.62, 0.42, -0.66],
    cityBounceColor: 0xb8d4f0,
    cityBounceIntensity: 0.35,
    fogColor: 0xb5cfe8,
    fogDensity: 0.000062,
    wetness: 0.05,
    nightEmissive: 0.05,
    environmentIntensity: 1.2,

    zenithColor: 0x1856ba,
    midSkyColor: 0x4e96e6,
    horizonColor: 0xb5cfe8,
    antiSolarColor: 0x8bb6e2,
    sunScatterColor: 0xfff5de,
    sunDiskColor: 0xffffff,
    groundBounceColor: 0x4c545e,
    urbanGlowColor: 0xdbe6f0,
    urbanGlowAccentColor: 0xc9daeb,
    urbanGlowStrength: 0.14,
    urbanGlowFalloff: 14.0,
    rayleighStrength: 0.85,
    mieStrength: 0.65,
    mieG: 0.84,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.0,

    cloudCoverage: 0.36,
    cloudSoftness: 0.17,
    cloudLitColor: 0xffffff,
    cloudShadowColor: 0x8ba3c0,
    cloudUnderGlowColor: 0xd4e2f0,
    cloudUnderGlowStrength: 0.12,
    cloudCirrusStrength: 0.32,
    cloudWindSpeed: [0.007, 0.0025],
  },

  'neon-rain-night': {
    // Dramatic wet-mirror rain-soaked midnight Manhattan: deep indigo storm sky, crisp moonlight rim, restrained amber-cyan NYC glow
    sunDirection: [0.52, 0.55, 0.65],
    sunColor: 0x7aa4e8,
    sunIntensity: 0.65,
    ambientColor: 0x141d30,
    hemiSkyColor: 0x141d30,
    hemiGroundColor: 0x181c28,
    hemiIntensity: 0.34,
    cityBounceDir: [-0.72, 0.16, -0.68],
    cityBounceColor: 0x3b608c,
    cityBounceIntensity: 0.18,
    fogColor: 0x0b1222,
    fogDensity: 0.00055,
    wetness: 0.92,
    nightEmissive: 1.0,
    environmentIntensity: 0.55,

    zenithColor: 0x040814,
    midSkyColor: 0x0a1326,
    horizonColor: 0x131e36,
    antiSolarColor: 0x091122,
    sunScatterColor: 0x2a4678,
    sunDiskColor: 0xcce0ff,
    groundBounceColor: 0x0b1120,
    urbanGlowColor: 0x5c4a26,
    urbanGlowAccentColor: 0x1b6d82,
    urbanGlowStrength: 0.28,
    urbanGlowFalloff: 11.0,
    rayleighStrength: 0.24,
    mieStrength: 0.18,
    mieG: 0.78,
    sunDiskStrength: 0.0,
    moonStrength: 1.0,
    starIntensity: 0.92,

    cloudCoverage: 0.54,
    cloudSoftness: 0.22,
    cloudLitColor: 0x1e3459,
    cloudShadowColor: 0x060b18,
    cloudUnderGlowColor: 0x2b303a,
    cloudUnderGlowStrength: 0.22,
    cloudCirrusStrength: 0.1,
    cloudWindSpeed: [0.0135, 0.006],
  },

  dawn: {
    // Pastel peach/rose Hudson sunrise over cool misty blue skyline
    sunDirection: makeManhattanCrossStreetDir(false, 8.8),
    sunColor: 0xffba94,
    sunIntensity: 2.5,
    ambientColor: 0x7886a8,
    hemiSkyColor: 0x7e99cc,
    hemiGroundColor: 0x5c4a54,
    hemiIntensity: 0.78,
    cityBounceDir: [-0.8, 0.26, -0.54],
    cityBounceColor: 0xe89ca8,
    cityBounceIntensity: 0.36,
    fogColor: 0x9ca7c4,
    fogDensity: 0.000118,
    wetness: 0.35,
    nightEmissive: 0.55,
    environmentIntensity: 0.96,

    zenithColor: 0x213562,
    midSkyColor: 0x627cb2,
    horizonColor: 0x9ca7c4,
    antiSolarColor: 0x6c7fa8,
    sunScatterColor: 0xff9f8c,
    sunDiskColor: 0xfff3e6,
    groundBounceColor: 0x3b3542,
    urbanGlowColor: 0xe3967b,
    urbanGlowAccentColor: 0xd47d96,
    urbanGlowStrength: 0.34,
    urbanGlowFalloff: 10.0,
    rayleighStrength: 1.08,
    mieStrength: 1.18,
    mieG: 0.76,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.18,

    cloudCoverage: 0.5,
    cloudSoftness: 0.19,
    cloudLitColor: 0xffae9d,
    cloudShadowColor: 0x5a688c,
    cloudUnderGlowColor: 0xff8b82,
    cloudUnderGlowStrength: 0.58,
    cloudCirrusStrength: 0.48,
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
  float r = 1.0 / scaleHeightRatio;
  float rMu = r * mu;
  // Rationalized form prevents catastrophic float cancellation at zenith
  float num = 2.0 * r + 1.0;
  return num / (sqrt(rMu * rMu + num) + rMu);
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
    float mag = (rnd.x - densityThreshold) / (1.0 - densityThreshold);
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

  // Atmospheric misty moonlit halo + faint 22-degree ice ring
  float posCos = max(cosTheta, 0.0);
  float innerGlow = pow(posCos, 38.0) * 0.42;
  float midGlow = pow(posCos, 6.0) * 0.12;
  float haloDelta = (acos(clamp(cosTheta, -1.0, 1.0)) - 0.16) * 26.0;
  float haloRing = exp(-(haloDelta * haloDelta)) * 0.035;
  vec3 col = uSunDiskColor * (innerGlow + midGlow + haloRing);

  if (cosTheta > cosEdge - 0.002) {
    // Tangent frame on lunar disk
    vec3 refUp = abs(moonDir.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 moonRight = normalize(cross(refUp, moonDir));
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
      float limb = 0.72 + 0.28 * pow(max(sphereZ, 0.0), 0.45);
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

  // Smooth artistic + physical zenith -> mid-sky -> horizon profile (guarded against FP32 >1.0 overshoot NaN)
  float oneMinusElev = max(0.0, 1.0 - clamp(elev, 0.0, 1.0));
  float horizonFactor = pow(oneMinusElev, 3.2);
  float midFactor = pow(oneMinusElev, 1.35);

  vec3 baseSky = mix(uZenithColor, uMidSkyColor, smoothstep(0.0, 0.78, midFactor));
  baseSky = mix(baseSky, uHorizonColor, smoothstep(0.12, 1.0, horizonFactor));

  // Physical Rayleigh angular modulation (subtle brightness boost along sun meridian & horizon)
  float phaseR = 0.75 * (1.0 + cosTheta * cosTheta);
  float zenithScatterMask = smoothstep(0.0, 0.55, elev);
  baseSky += baseSky * rayleighInscatter * (phaseR - 0.85) * 0.24 * zenithScatterMask;

  // Belt of Venus / anti-solar twilight hue band at low sun elevations
  float antiSolarMask = (1.0 - smoothstep(-0.85, 0.15, cosTheta)) * exp(-abs(dir.y - 0.06) * 9.5);
  baseSky = mix(baseSky, uAntiSolarColor, antiSolarMask * 0.42 * smoothstep(0.0, 0.22, elev + 0.04));

  // Mie forward-scattering golden aureole & sun-side horizon glow
  float phaseM = henyeyGreenstein(cosTheta, uMieG);
  float wideSunHalo = pow(max(cosTheta, 0.0), 4.0);
  float horizonMieBoost = mix(1.0, 2.35, exp(-elev * 6.5));
  float mieOptical = 1.0 - exp(-min(airmassM, 18.0) * 0.055);
  vec3 mieScatter = uSunScatterColor * mix(vec3(1.0), sunTransmittance * 1.45, 0.35)
    * (phaseM * 0.58 + wideSunHalo * 0.26 * mieOptical)
    * horizonMieBoost * uMieStrength;

  // Fade Mie glow softly below horizon so lower hemisphere stays grounded
  float aboveHorizonMask = smoothstep(-0.08, 0.04, dir.y);
  vec3 skyCol = baseSky + mieScatter * aboveHorizonMask;

  // 2. Glowing Sun Disk & Golden Corona (or Moon at Night)
  if (uSunDiskStrength > 0.001) {
    float sunVisibility = smoothstep(-0.045, 0.015, dir.y);
    // Crisp limb-darkened solar disk
    float diskCore = smoothstep(0.99945, 0.99988, cosTheta);
    float innerCorona = pow(max(cosTheta, 0.0), 480.0) * 2.2;
    float outerCorona = pow(max(cosTheta, 0.0), 48.0) * 0.48;
    float sunRadiance = (diskCore * 14.0 + innerCorona + outerCorona) * uSunDiskStrength * sunVisibility;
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
    float shellDistKm = cloudTerm / (sqrt(rY * rY + cloudTerm) + rY);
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

    // Beer-Powder volumetric scattering approximation
    float transmittance = exp(-opticalDepthSun * 1.35);
    float powder = 1.0 - exp(-density * 2.4);
    float directLight = transmittance * mix(1.0, powder * 1.45, 0.52);

    // Forward-scattering silver lining near sun/moon
    float cloudPhase = mix(
      henyeyGreenstein(cosTheta, 0.62),
      henyeyGreenstein(cosTheta, -0.25),
      0.22
    );
    float silverLining = clamp(cloudPhase * 0.85, 0.0, 2.2) * (1.0 - density * 0.55) * transmittance;

    // Under-lit belly color (fiery Manhattanhenge sunset underneath, or warm NYC city glow at night!)
    float underLitMask = smoothstep(0.02, 0.52, max(0.0, 1.0 - dir.y)) * (0.45 + 0.55 * density);
    vec3 cloudColor = mix(uCloudShadowColor, uCloudLitColor, clamp(directLight * 1.15, 0.0, 1.0));
    cloudColor += uCloudLitColor * silverLining * 0.85;
    cloudColor += uCloudUnderGlowColor * uCloudUnderGlowStrength * underLitMask * (0.35 + 0.65 * (1.0 - directLight));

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
      vec3 cirrusCol = mix(uCloudLitColor, uSunScatterColor, 0.42) * (0.95 + 0.55 * pow(max(cosTheta, 0.0), 6.0));
      float cirrusVis = cirrus * (1.0 - cloudAlpha);
      skyCol = mix(skyCol, cirrusCol, clamp(cirrusVis * 0.72, 0.0, 0.75));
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

  // Pre-allocated scratch vectors for zero-allocation per-frame texel-snapped shadow updates
  private readonly _lightDir = new THREE.Vector3(0, 1, 0);
  private readonly _lightRight = new THREE.Vector3(1, 0, 0);
  private readonly _lightUp = new THREE.Vector3(0, 0, 1);
  private readonly _worldUp = new THREE.Vector3(0, 1, 0);
  private readonly _altUp = new THREE.Vector3(0, 0, 1);
  private readonly _snappedTarget = new THREE.Vector3();
  private readonly _lastPlayerPos = new THREE.Vector3();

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
      uZenithColor: { value: new THREE.Color(0x1a2a64) },
      uMidSkyColor: { value: new THREE.Color(0x4b6ba8) },
      uHorizonColor: { value: new THREE.Color(0xd49164) },
      uAntiSolarColor: { value: new THREE.Color(0x8f5f7e) },
      uSunScatterColor: { value: new THREE.Color(0xff9d47) },
      uSunDiskColor: { value: new THREE.Color(0xfff0d0) },
      uGroundBounceColor: { value: new THREE.Color(0x3b2c25) },
      uUrbanGlowColor: { value: new THREE.Color(0xeb8d3f) },
      uUrbanGlowAccentColor: { value: new THREE.Color(0xd96b43) },
      uUrbanGlowStrength: { value: 0.44 },
      uUrbanGlowFalloff: { value: 10.5 },
      uRayleighStrength: { value: 1.15 },
      uMieStrength: { value: 1.35 },
      uMieG: { value: 0.79 },
      uSunDiskStrength: { value: 1.0 },
      uMoonStrength: { value: 0.0 },
      uStarIntensity: { value: 0.08 },
      uCloudCoverage: { value: 0.46 },
      uCloudSoftness: { value: 0.24 },
      uCloudLitColor: { value: new THREE.Color(0xffad58) },
      uCloudShadowColor: { value: new THREE.Color(0x4d4368) },
      uCloudUnderGlowColor: { value: new THREE.Color(0xff8038) },
      uCloudUnderGlowStrength: { value: 0.55 },
      uCloudCirrusStrength: { value: 0.42 },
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
    this.sunLight = new THREE.DirectionalLight(0xffae57, 3.35);
    this.sunLight.name = 'ManhattanSunMoonLight';
    this.sunLight.castShadow = this.shadowsEnabled;
    this.sunLight.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
    this.sunLight.shadow.camera.left = -this.shadowFrustumExtent;
    this.sunLight.shadow.camera.right = this.shadowFrustumExtent;
    this.sunLight.shadow.camera.top = this.shadowFrustumExtent;
    this.sunLight.shadow.camera.bottom = -this.shadowFrustumExtent;
    this.sunLight.shadow.camera.near = SHADOW_CAMERA_NEAR;
    this.sunLight.shadow.camera.far = SHADOW_CAMERA_FAR;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.16;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Hemisphere Sky / Urban Canyon Bounce Light
    this.hemiLight = new THREE.HemisphereLight(0x6d84cc, 0x4f3829, 0.78);
    this.hemiLight.name = 'ManhattanHemisphereLight';
    this.scene.add(this.hemiLight);

    // Subtle Warm Midtown City Bounce Fill Light (shadowless 3-point architectural modeling)
    this.cityBounceLight = new THREE.DirectionalLight(0xff934a, 0.42);
    this.cityBounceLight.name = 'MidtownCityBounceLight';
    this.cityBounceLight.castShadow = false;
    this.cityBounceLight.position.set(76, 28, 58);
    this.scene.add(this.cityBounceLight);

    // Aerial Perspective Exponential Fog (tuned for 15km Manhattan skyline)
    this.fog = new THREE.FogExp2(0xd49164, 0.000092);
    this.scene.fog = this.fog;

    // Reusable LightingState object (mutated in-place on preset changes)
    this.lightingState = {
      preset: 'golden-hour',
      sunDirection: new THREE.Vector3(),
      sunColor: new THREE.Color(),
      sunIntensity: 3.35,
      ambientColor: new THREE.Color(),
      fogColor: new THREE.Color(),
      fogDensity: 0.000092,
      wetness: 0.18,
      nightEmissive: 0.35,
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
      // Keep normalBias scaled with world-space shadow texel size to prevent acne/peter-panning
      this.sunLight.shadow.normalBias = Math.max(
        0.1,
        Math.min(0.32, this.shadowTexelWorldSize * 0.63)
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
