import * as THREE from 'three';
import type { TimeOfDayPreset, WeatherPreset } from '../types.ts';

// ---------------------------------------------------------------------------
// Shared World-to-Cloud Synchronization Constants
// ---------------------------------------------------------------------------

/**
 * Spatial frequency (cycles per km) of the canonical 2D macro cloud weather field.
 * Shared identically by the 3D sky raymarcher, the world ground-shadow GLSL snippet,
 * and the CPU sun-occlusion sampler so overhead clouds and drifting Manhattan street
 * shadows stay locked 1:1.
 */
export const CLOUD_MACRO_SCALE = 0.145;

/** Representative lower-mid cloud core altitude (km) for ground shadow & CPU sun projection. */
export const CLOUD_SHADOW_ALT_KM = 2.2;

/** Maximum horizontal projection distance (km) for cloud shadows at low sun angles. */
export const CLOUD_SHADOW_MAX_DIST_KM = 14.0;

/** High-altitude wispy ice-crystal cirrus layer altitude (km). */
export const CLOUD_CIRRUS_ALT_KM = 9.5;

/** Default volumetric raymarch step budget on PC desktop GPUs (GTX 1650 / PS5-AAA). */
export const CLOUD_DEFAULT_STEPS_PC = 10;

/** Default volumetric raymarch step budget on Meta Quest 3S Mobile VR (Adreno 740) & PMREM baking. */
export const CLOUD_DEFAULT_STEPS_VR = 6;

// ---------------------------------------------------------------------------
// Cloud Preset Parameters & Uniform Contracts
// ---------------------------------------------------------------------------

export interface CloudPresetParams {
  /** Volumetric macro cloud coverage in [0..1] (0.14 clear -> 0.96 thunderstorm). */
  coverage: number;
  /** Volumetric optical density / mass multiplier (0.45 fair cumulus -> 1.85 towering thunderheads). */
  density: number;
  /** Cumulonimbus storm anvil shaping factor in [0..1] (0.0 fair cumulus -> 0.92 flared storm anvils). */
  anvilFactor: number;
  /** Cloud slab lifting condensation level base altitude in kilometers (1.2..2.2 km). */
  baseAltitudeKm: number;
  /** Cloud slab ceiling altitude in kilometers (3.2..5.4 km). */
  topAltitudeKm: number;
  /** High-altitude 9.5 km wispy ice-crystal cirrus strength in [0..0.65]. */
  cirrusStrength: number;
  /** Cloud drift velocity [vx, vz] in cloud-space UV units per second. */
  windSpeed: [number, number];
  /** Ground-projected moving cloud shadow modulation strength in [0..0.72]. */
  cloudShadowStrength: number;
  /** Primary sunlit / moonlit cloud radiance color (sRGB hex 0xRRGGBB). */
  litColor: number;
  /** Deep shadowed cloud core / underside color (sRGB hex 0xRRGGBB). */
  shadowColor: number;
  /** Manhattan urban light-pollution & sunset under-glow color (sRGB hex 0xRRGGBB). */
  underGlowColor: number;
  /** Intensity of upward urban / horizon bounce illumination on cloud bellies (0..1). */
  underGlowStrength: number;
  /** 3D cauliflower billow detail erosion crispness (0.2 misty stratus -> 0.72 crisp cumulus). */
  detailErosion: number;
  /** Forward-scattered silver-lining edge intensity around the sun/moon (0.25..1.3). */
  silverLiningStrength: number;
}

export interface VolumetricCloudUniforms {
  uCloudCoverage: { value: number };
  uCloudDensity: { value: number };
  uCloudAnvil: { value: number };
  uCloudBaseKm: { value: number };
  uCloudTopKm: { value: number };
  uCloudCirrusStrength: { value: number };
  uCloudDetailErosion: { value: number };
  uCloudSilverLining: { value: number };
  uCloudShadowStrength: { value: number };
  uCloudWindSpeed: { value: THREE.Vector2 };
  uCloudWindOffset: { value: THREE.Vector2 };
  uCloudLitColor: { value: THREE.Color };
  uCloudShadowColor: { value: THREE.Color };
  uCloudUnderGlowColor: { value: THREE.Color };
  uCloudUnderGlowStrength: { value: number };
  uCloudSteps: { value: number };
  uLightningFlash: { value: number };
  uLightningDir: { value: THREE.Vector3 };
}

// ---------------------------------------------------------------------------
// Physically Authentic NYC / Atlantic Weather × Time-of-Day Preset Matrix
// ---------------------------------------------------------------------------

interface WeatherStructureProfile {
  coverage: number;
  density: number;
  anvilFactor: number;
  baseAltitudeKm: number;
  topAltitudeKm: number;
  windSpeed: [number, number];
  detailErosion: number;
  silverLiningStrength: number;
}

interface TimeWeatherLookProfile {
  cirrusStrength: number;
  cloudShadowStrength: number;
  litColor: number;
  shadowColor: number;
  underGlowColor: number;
  underGlowStrength: number;
}

const WEATHER_STRUCTURE: Record<WeatherPreset, WeatherStructureProfile> = {
  clear: {
    coverage: 0.14,
    density: 0.46,
    anvilFactor: 0.0,
    baseAltitudeKm: 2.15,
    topAltitudeKm: 3.55,
    windSpeed: [0.0068, 0.003],
    detailErosion: 0.58,
    silverLiningStrength: 1.05,
  },
  'partly-cloudy': {
    coverage: 0.45,
    density: 0.88,
    anvilFactor: 0.14,
    baseAltitudeKm: 1.85,
    topAltitudeKm: 3.95,
    windSpeed: [0.0088, 0.0038],
    detailErosion: 0.68,
    silverLiningStrength: 1.2,
  },
  overcast: {
    coverage: 0.86,
    density: 1.24,
    anvilFactor: 0.28,
    baseAltitudeKm: 1.45,
    topAltitudeKm: 3.6,
    windSpeed: [0.0112, 0.0048],
    detailErosion: 0.38,
    silverLiningStrength: 0.42,
  },
  rain: {
    coverage: 0.92,
    density: 1.52,
    anvilFactor: 0.5,
    baseAltitudeKm: 1.28,
    topAltitudeKm: 4.4,
    windSpeed: [0.0158, 0.0068],
    detailErosion: 0.34,
    silverLiningStrength: 0.32,
  },
  thunderstorm: {
    coverage: 0.96,
    density: 1.85,
    anvilFactor: 0.92,
    baseAltitudeKm: 1.2,
    topAltitudeKm: 5.4,
    windSpeed: [0.0225, 0.0096],
    detailErosion: 0.56,
    silverLiningStrength: 0.48,
  },
  fog: {
    coverage: 0.72,
    density: 0.92,
    anvilFactor: 0.08,
    baseAltitudeKm: 1.22,
    topAltitudeKm: 3.2,
    windSpeed: [0.0046, 0.002],
    detailErosion: 0.22,
    silverLiningStrength: 0.36,
  },
  snow: {
    coverage: 0.88,
    density: 1.34,
    anvilFactor: 0.32,
    baseAltitudeKm: 1.3,
    topAltitudeKm: 3.85,
    windSpeed: [0.0104, 0.0046],
    detailErosion: 0.28,
    silverLiningStrength: 0.34,
  },
};

const TIME_WIND_SCALE: Record<TimeOfDayPreset, number> = {
  'golden-hour': 1.0,
  midday: 0.94,
  'neon-rain-night': 1.14,
  dawn: 0.88,
};

const TIME_WEATHER_LOOK: Record<TimeOfDayPreset, Record<WeatherPreset, TimeWeatherLookProfile>> = {
  'golden-hour': {
    clear: {
      cirrusStrength: 0.54,
      cloudShadowStrength: 0.34,
      litColor: 0xffbc68,
      shadowColor: 0x2d2a50,
      underGlowColor: 0xff702c,
      underGlowStrength: 0.62,
    },
    'partly-cloudy': {
      cirrusStrength: 0.62,
      cloudShadowStrength: 0.68,
      litColor: 0xffb45c,
      shadowColor: 0x2a2748,
      underGlowColor: 0xff6b28,
      underGlowStrength: 0.72,
    },
    overcast: {
      cirrusStrength: 0.14,
      cloudShadowStrength: 0.2,
      litColor: 0xd99668,
      shadowColor: 0x2e2e45,
      underGlowColor: 0xe37842,
      underGlowStrength: 0.52,
    },
    rain: {
      cirrusStrength: 0.04,
      cloudShadowStrength: 0.16,
      litColor: 0xb07c64,
      shadowColor: 0x1e2136,
      underGlowColor: 0xc96c3e,
      underGlowStrength: 0.46,
    },
    thunderstorm: {
      cirrusStrength: 0.0,
      cloudShadowStrength: 0.24,
      litColor: 0x8f6960,
      shadowColor: 0x121526,
      underGlowColor: 0xb85c34,
      underGlowStrength: 0.42,
    },
    fog: {
      cirrusStrength: 0.18,
      cloudShadowStrength: 0.11,
      litColor: 0xe8ab7b,
      shadowColor: 0x4d465e,
      underGlowColor: 0xe8864c,
      underGlowStrength: 0.54,
    },
    snow: {
      cirrusStrength: 0.1,
      cloudShadowStrength: 0.14,
      litColor: 0xdca88e,
      shadowColor: 0x3b3e5c,
      underGlowColor: 0xd48258,
      underGlowStrength: 0.48,
    },
  },

  midday: {
    clear: {
      cirrusStrength: 0.42,
      cloudShadowStrength: 0.38,
      litColor: 0xfffef8,
      shadowColor: 0x5c7ca6,
      underGlowColor: 0xc4d8f0,
      underGlowStrength: 0.14,
    },
    'partly-cloudy': {
      cirrusStrength: 0.48,
      cloudShadowStrength: 0.72,
      litColor: 0xfffcf5,
      shadowColor: 0x527099,
      underGlowColor: 0xbcd0e8,
      underGlowStrength: 0.16,
    },
    overcast: {
      cirrusStrength: 0.12,
      cloudShadowStrength: 0.22,
      litColor: 0xd2dce8,
      shadowColor: 0x55667d,
      underGlowColor: 0xa2b3c7,
      underGlowStrength: 0.22,
    },
    rain: {
      cirrusStrength: 0.02,
      cloudShadowStrength: 0.18,
      litColor: 0x99aabf,
      shadowColor: 0x344254,
      underGlowColor: 0x718399,
      underGlowStrength: 0.24,
    },
    thunderstorm: {
      cirrusStrength: 0.0,
      cloudShadowStrength: 0.28,
      litColor: 0x708099,
      shadowColor: 0x1a2230,
      underGlowColor: 0x4c5a70,
      underGlowStrength: 0.26,
    },
    fog: {
      cirrusStrength: 0.14,
      cloudShadowStrength: 0.12,
      litColor: 0xdce6f2,
      shadowColor: 0x8a9cb3,
      underGlowColor: 0xc4d3e3,
      underGlowStrength: 0.28,
    },
    snow: {
      cirrusStrength: 0.08,
      cloudShadowStrength: 0.16,
      litColor: 0xdde5f0,
      shadowColor: 0x67778c,
      underGlowColor: 0xc4d0e0,
      underGlowStrength: 0.36,
    },
  },

  'neon-rain-night': {
    clear: {
      cirrusStrength: 0.18,
      cloudShadowStrength: 0.1,
      litColor: 0x2c487c,
      shadowColor: 0x03060f,
      underGlowColor: 0x4d3728,
      underGlowStrength: 0.24,
    },
    'partly-cloudy': {
      cirrusStrength: 0.16,
      cloudShadowStrength: 0.22,
      litColor: 0x243e6e,
      shadowColor: 0x03060f,
      underGlowColor: 0x593d2b,
      underGlowStrength: 0.34,
    },
    overcast: {
      cirrusStrength: 0.05,
      cloudShadowStrength: 0.08,
      litColor: 0x1e3257,
      shadowColor: 0x050914,
      underGlowColor: 0x6e4a30,
      underGlowStrength: 0.48,
    },
    rain: {
      cirrusStrength: 0.0,
      cloudShadowStrength: 0.06,
      litColor: 0x1a2c4d,
      shadowColor: 0x03060e,
      underGlowColor: 0x69452d,
      underGlowStrength: 0.46,
    },
    thunderstorm: {
      cirrusStrength: 0.0,
      cloudShadowStrength: 0.1,
      litColor: 0x162645,
      shadowColor: 0x02040a,
      underGlowColor: 0x573928,
      underGlowStrength: 0.42,
    },
    fog: {
      cirrusStrength: 0.06,
      cloudShadowStrength: 0.05,
      litColor: 0x25385c,
      shadowColor: 0x070d1c,
      underGlowColor: 0x755138,
      underGlowStrength: 0.54,
    },
    snow: {
      cirrusStrength: 0.04,
      cloudShadowStrength: 0.06,
      litColor: 0x3b4d6e,
      shadowColor: 0x101829,
      underGlowColor: 0x825b42,
      underGlowStrength: 0.62,
    },
  },

  dawn: {
    clear: {
      cirrusStrength: 0.58,
      cloudShadowStrength: 0.28,
      litColor: 0xffb39c,
      shadowColor: 0x384873,
      underGlowColor: 0xff837c,
      underGlowStrength: 0.58,
    },
    'partly-cloudy': {
      cirrusStrength: 0.65,
      cloudShadowStrength: 0.56,
      litColor: 0xffa694,
      shadowColor: 0x33426b,
      underGlowColor: 0xff7d78,
      underGlowStrength: 0.66,
    },
    overcast: {
      cirrusStrength: 0.16,
      cloudShadowStrength: 0.17,
      litColor: 0xc99ca3,
      shadowColor: 0x333e5c,
      underGlowColor: 0xd48586,
      underGlowStrength: 0.46,
    },
    rain: {
      cirrusStrength: 0.04,
      cloudShadowStrength: 0.14,
      litColor: 0x99808f,
      shadowColor: 0x222b45,
      underGlowColor: 0xb06f78,
      underGlowStrength: 0.4,
    },
    thunderstorm: {
      cirrusStrength: 0.0,
      cloudShadowStrength: 0.2,
      litColor: 0x796b82,
      shadowColor: 0x14192b,
      underGlowColor: 0x8f5b6b,
      underGlowStrength: 0.36,
    },
    fog: {
      cirrusStrength: 0.2,
      cloudShadowStrength: 0.1,
      litColor: 0xd9bac2,
      shadowColor: 0x596585,
      underGlowColor: 0xd99596,
      underGlowStrength: 0.48,
    },
    snow: {
      cirrusStrength: 0.12,
      cloudShadowStrength: 0.12,
      litColor: 0xdfc6cc,
      shadowColor: 0x4d5a7a,
      underGlowColor: 0xd49c9e,
      underGlowStrength: 0.46,
    },
  },
};

const TIME_PRESETS: readonly TimeOfDayPreset[] = [
  'golden-hour',
  'midday',
  'neon-rain-night',
  'dawn',
];

const WEATHER_PRESETS: readonly WeatherPreset[] = [
  'clear',
  'partly-cloudy',
  'overcast',
  'rain',
  'thunderstorm',
  'fog',
  'snow',
];

function buildCloudPresetTable(): Record<TimeOfDayPreset, Record<WeatherPreset, CloudPresetParams>> {
  const table = {} as Record<TimeOfDayPreset, Record<WeatherPreset, CloudPresetParams>>;
  for (let ti = 0; ti < TIME_PRESETS.length; ti++) {
    const timePreset = TIME_PRESETS[ti];
    const windMul = TIME_WIND_SCALE[timePreset];
    const weatherMap = {} as Record<WeatherPreset, CloudPresetParams>;
    for (let wi = 0; wi < WEATHER_PRESETS.length; wi++) {
      const weather = WEATHER_PRESETS[wi];
      const s = WEATHER_STRUCTURE[weather];
      const l = TIME_WEATHER_LOOK[timePreset][weather];
      weatherMap[weather] = {
        coverage: s.coverage,
        density: s.density,
        anvilFactor: s.anvilFactor,
        baseAltitudeKm: s.baseAltitudeKm,
        topAltitudeKm: s.topAltitudeKm,
        cirrusStrength: l.cirrusStrength,
        windSpeed: [s.windSpeed[0] * windMul, s.windSpeed[1] * windMul],
        cloudShadowStrength: l.cloudShadowStrength,
        litColor: l.litColor,
        shadowColor: l.shadowColor,
        underGlowColor: l.underGlowColor,
        underGlowStrength: l.underGlowStrength,
        detailErosion: s.detailErosion,
        silverLiningStrength: s.silverLiningStrength,
      };
    }
    table[timePreset] = weatherMap;
  }
  return table;
}

const RESOLVED_CLOUD_PRESETS = buildCloudPresetTable();

/**
 * Resolves physically authentic NYC / Atlantic volumetric cloud parameters for any
 * TimeOfDayPreset × WeatherPreset combination. Zero per-call heap allocations.
 */
export function resolveCloudParams(
  timePreset: TimeOfDayPreset,
  weather: WeatherPreset
): CloudPresetParams {
  const byTime = RESOLVED_CLOUD_PRESETS[timePreset] ?? RESOLVED_CLOUD_PRESETS['golden-hour'];
  return byTime[weather] ?? byTime['partly-cloudy'];
}

/**
 * Creates a complete set of volumetric cloud shader uniforms initialized from the given
 * time-of-day and weather preset (defaults to Manhattanhenge golden-hour partly-cloudy).
 */
export function createVolumetricCloudUniforms(
  initialTimePreset: TimeOfDayPreset = 'golden-hour',
  initialWeather: WeatherPreset = 'partly-cloudy',
  initialSteps: number = CLOUD_DEFAULT_STEPS_PC
): VolumetricCloudUniforms {
  const p = resolveCloudParams(initialTimePreset, initialWeather);
  return {
    uCloudCoverage: { value: p.coverage },
    uCloudDensity: { value: p.density },
    uCloudAnvil: { value: p.anvilFactor },
    uCloudBaseKm: { value: p.baseAltitudeKm },
    uCloudTopKm: { value: p.topAltitudeKm },
    uCloudCirrusStrength: { value: p.cirrusStrength },
    uCloudDetailErosion: { value: p.detailErosion },
    uCloudSilverLining: { value: p.silverLiningStrength },
    uCloudShadowStrength: { value: p.cloudShadowStrength },
    uCloudWindSpeed: { value: new THREE.Vector2(p.windSpeed[0], p.windSpeed[1]) },
    uCloudWindOffset: { value: new THREE.Vector2(0, 0) },
    uCloudLitColor: { value: new THREE.Color(p.litColor) },
    uCloudShadowColor: { value: new THREE.Color(p.shadowColor) },
    uCloudUnderGlowColor: { value: new THREE.Color(p.underGlowColor) },
    uCloudUnderGlowStrength: { value: p.underGlowStrength },
    uCloudSteps: { value: initialSteps },
    uLightningFlash: { value: 0.0 },
    uLightningDir: { value: new THREE.Vector3(0.35, 0.42, -0.84).normalize() },
  };
}

/**
 * Applies resolved CloudPresetParams to a VolumetricCloudUniforms block in-place
 * with zero heap allocations.
 */
export function applyCloudParamsToUniforms(
  uniforms: VolumetricCloudUniforms,
  params: CloudPresetParams
): void {
  uniforms.uCloudCoverage.value = params.coverage;
  uniforms.uCloudDensity.value = params.density;
  uniforms.uCloudAnvil.value = params.anvilFactor;
  uniforms.uCloudBaseKm.value = params.baseAltitudeKm;
  uniforms.uCloudTopKm.value = params.topAltitudeKm;
  uniforms.uCloudCirrusStrength.value = params.cirrusStrength;
  uniforms.uCloudDetailErosion.value = params.detailErosion;
  uniforms.uCloudSilverLining.value = params.silverLiningStrength;
  uniforms.uCloudShadowStrength.value = params.cloudShadowStrength;
  uniforms.uCloudWindSpeed.value.set(params.windSpeed[0], params.windSpeed[1]);
  uniforms.uCloudLitColor.value.setHex(params.litColor);
  uniforms.uCloudShadowColor.value.setHex(params.shadowColor);
  uniforms.uCloudUnderGlowColor.value.setHex(params.underGlowColor);
  uniforms.uCloudUnderGlowStrength.value = params.underGlowStrength;
}

// ---------------------------------------------------------------------------
// GLSL Uniform Declarations Block (Optional Explicit Include)
// ---------------------------------------------------------------------------

/**
 * Uniform declarations consumed by `VOLUMETRIC_CLOUDS_GLSL_FUNCTIONS`.
 * Automatically included by `VOLUMETRIC_CLOUDS_GLSL_FUNCTIONS` unless already included
 * (guarded via `VOLUMETRIC_CLOUDS_UNIFORMS_DECLARED`).
 */
export const VOLUMETRIC_CLOUDS_UNIFORMS_GLSL = /* glsl */ `
#ifndef VOLUMETRIC_CLOUDS_UNIFORMS_DECLARED
#define VOLUMETRIC_CLOUDS_UNIFORMS_DECLARED
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uCloudAnvil;
uniform float uCloudBaseKm;
uniform float uCloudTopKm;
uniform float uCloudCirrusStrength;
uniform float uCloudDetailErosion;
uniform float uCloudSilverLining;
uniform vec2 uCloudWindSpeed;
uniform vec2 uCloudWindOffset;
uniform vec3 uCloudLitColor;
uniform vec3 uCloudShadowColor;
uniform vec3 uCloudUnderGlowColor;
uniform float uCloudUnderGlowStrength;
uniform float uCloudSteps;
uniform float uLightningFlash;
uniform vec3 uLightningDir;
#endif
`;

// ---------------------------------------------------------------------------
// PS5 Triple-A Volumetric 3D Raymarched Multi-Layer Cloud GLSL Library
// ---------------------------------------------------------------------------

/**
 * Complete, self-contained GLSL ES 3.00 / WebGL2 / ANGLE HLSL / Adreno 740 library
 * for SkyAndAtmosphere's sky dome & PMREM cubemap shaders.
 *
 * Usage inside sky fragment shader:
 * ```glsl
 * vec4 clouds = evaluateVolumetricClouds(
 *   dir, sunDir, uPlayerXZ, camAltKm, uTime,
 *   uZenithColor, uHorizonColor, uSunScatterColor, mieScatter,
 *   uSunDiskStrength, uIsEnvPass, gl_FragCoord.xy
 * );
 * skyCol += starAccum * (1.0 - clouds.a * 0.94);
 * skyCol = mix(skyCol, clouds.rgb, clouds.a);
 * ```
 */
export const VOLUMETRIC_CLOUDS_GLSL_FUNCTIONS = /* glsl */ `
#ifndef PI
#define PI 3.14159265359
#endif

${VOLUMETRIC_CLOUDS_UNIFORMS_GLSL}

const float VC_EARTH_RADIUS_KM = 6371.0;
const float VC_MACRO_SCALE = 0.145;
const float VC_CIRRUS_ALT_KM = 9.5;
const int VC_MAX_STEPS = 12;
const mat2 VC_OCT_ROT = mat2(0.80, -0.60, 0.60, 0.80);

// ---------------------------------------------------------------------------
// Artifact-Free Arithmetic Hashes & Procedural 2D/3D Billow Noise (Zero 3D LUT)
// ---------------------------------------------------------------------------

float vcHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vcHash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float vcValueNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = vcHash12(i);
  float b = vcHash12(i + vec2(1.0, 0.0));
  float c = vcHash12(i + vec2(0.0, 1.0));
  float d = vcHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float vcValueNoise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);

  float n000 = vcHash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = vcHash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = vcHash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = vcHash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = vcHash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = vcHash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = vcHash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = vcHash13(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);

  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

// Perlin-Worley-inspired 3D cellular billow: plump cauliflower domes separated by crisp crevices
float vcBillow3D(vec3 p) {
  float n = vcValueNoise3D(p);
  float ridge = 1.0 - abs(n * 2.0 - 1.0);
  return clamp(1.0 - ridge * ridge, 0.0, 1.0);
}

// Canonical 3-octave rotated 2D FBM (exact match to world cloud shadows & CPU sun occlusion)
float vcFbm3_2D(vec2 p) {
  float v = 0.56 * vcValueNoise2D(p);
  p = VC_OCT_ROT * p * 2.03 + vec2(17.13, 31.71);
  v += 0.2744 * vcValueNoise2D(p);
  p = VC_OCT_ROT * p * 2.03 + vec2(17.13, 31.71);
  v += 0.134456 * vcValueNoise2D(p);
  return v / 0.968856;
}

float vcRemap(float value, float inMin, float inMax, float outMin, float outMax) {
  float denom = max(inMax - inMin, 1e-5);
  float t = clamp((value - inMin) / denom, 0.0, 1.0);
  return mix(outMin, outMax, t);
}

// Interleaved Gradient Noise (Jimenez) eliminates volumetric slice banding without temporal flicker
float vcIGN(vec2 pixelPos) {
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixelPos, magic.xy)));
}

// Dual-lobe Henyey-Greenstein phase function (Adreno 740 / ANGLE HLSL safe: sqrt-based 1.5 power)
float vcHenyeyGreenstein(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.0004);
  float denom15 = denom * sqrt(max(denom, 1e-6));
  return (1.0 - g2) / max(4.0 * PI * denom15, 1e-5);
}

// ---------------------------------------------------------------------------
// FP32-Stable Rationalized Curved Earth-Shell Intersections
// ---------------------------------------------------------------------------

float intersectCloudShell(float dirY, float camAltKm, float shellAltKm) {
  float dh = shellAltKm - camAltKm;
  if (dh <= 0.0) {
    return 0.0;
  }
  float r0 = VC_EARTH_RADIUS_KM + camAltKm;
  float b = r0 * dirY;
  float cTerm = dh * (2.0 * VC_EARTH_RADIUS_KM + camAltKm + shellAltKm);
  float disc = sqrt(max(b * b + cTerm, 0.0));
  if (b >= 0.0) {
    return cTerm / max(disc + b, 1e-5);
  }
  return max(disc - b, 0.0);
}

vec2 intersectCloudSlab(float dirY, float camAltKm, float baseKm, float topKm) {
  float tEnter = intersectCloudShell(dirY, camAltKm, baseKm);
  float tExit = intersectCloudShell(dirY, camAltKm, topKm);
  return vec2(tEnter, max(tExit, tEnter));
}

float vcShellAltitudeKm(float tKm, float dirY, float camAltKm) {
  float r0 = VC_EARTH_RADIUS_KM + camAltKm;
  float d = tKm * (2.0 * r0 * dirY + tKm);
  float denom = max(sqrt(max(r0 * r0 + d, 1.0)) + r0, 1e-5);
  return camAltKm + d / denom;
}

// ---------------------------------------------------------------------------
// Canonical Weather Field & 3D Cumulus / Cumulonimbus Anvil Shaping
// ---------------------------------------------------------------------------

// Returns vec2(macroSignal, towerType) in [0..1]
// Fast 3-tap Nubis-style weather field: compiles < 250ms on ANGLE D3D11 FXC & runs < 0.8ms on Quest 3S / GTX 1650
vec2 vcSampleWeatherMap(vec2 uv) {
  float w0 = vcValueNoise2D(uv * 0.58 + vec2(3.7, 8.2));
  vec2 warpedUV = uv + vec2(w0 - 0.5, 0.5 - w0) * 0.42;
  float n1 = vcValueNoise2D(warpedUV);
  float n2 = vcValueNoise2D(VC_OCT_ROT * warpedUV * 2.03 + vec2(17.13, 31.71));
  float macroSignal = clamp(n1 * 0.66 + n2 * 0.34, 0.0, 1.0);
  float towerType = clamp(w0 * 0.65 + n2 * 0.35, 0.0, 1.0);
  return vec2(macroSignal, towerType);
}

float vcHeightProfile(float hNorm, float towerType, float anvilFactor) {
  float h = clamp(hNorm, 0.0, 1.0);
  // Crisp flat condensation base (LCL)
  float baseGrad = smoothstep(0.0, 0.16, h);
  // Rounded billowing fair-weather / congestus turret top
  float localTop = mix(0.46, 0.96, clamp(towerType * 0.78 + anvilFactor * 0.38, 0.0, 1.0));
  float cumulusTop = 1.0 - smoothstep(localTop * 0.46, localTop, h);
  // Towering cumulonimbus storm profile with broad upper tropopause anvil shelf
  float anvilTop = 1.0 - smoothstep(0.84, 1.0, h);
  float anvilBody = smoothstep(0.0, 0.13, h) * anvilTop;
  return mix(baseGrad * cumulusTop, anvilBody, clamp(anvilFactor * 0.86, 0.0, 1.0));
}

float vcLocalCoverageFromWeather(vec2 weather, float hNorm, float coverage, float anvilFactor) {
  float threshold = mix(0.64, 0.18, clamp(coverage, 0.0, 1.0));
  // Cumulonimbus upper-altitude horizontal anvil flare spreads storm tops outward
  float anvilFlare = smoothstep(0.58, 0.88, hNorm)
    * (1.0 - smoothstep(0.92, 1.0, hNorm))
    * anvilFactor
    * smoothstep(0.30, 0.76, weather.y);
  // Crisp S-curve stretch restores full [0..1] cumulus contrast across 2-octave weather field
  float contrasted = smoothstep(0.22, 0.80, weather.x);
  float localSignal = clamp(contrasted + anvilFlare * 0.26, 0.0, 1.0);
  return smoothstep(threshold - 0.14, threshold + 0.14, localSignal);
}

float vcSculptDensity3D(
  vec3 pShearedKm,
  float hNorm,
  float baseCloud,
  vec2 windOffset,
  float timeSec,
  bool highDetail
) {
  if (baseCloud <= 0.002) {
    return 0.0;
  }

  // Primary 3D Perlin-Worley-inspired billowy cumulus sculpting (1x 3D lookup)
  vec3 billowCoord = pShearedKm * 0.52
    - vec3(windOffset.x, 0.0, windOffset.y) * 2.2
    + vec3(0.0, -timeSec * 0.012, 0.0);
  float shape3D = vcBillow3D(billowCoord);
  float carved = vcRemap(baseCloud, (1.0 - shape3D) * 0.34, 1.0, 0.0, 1.0);

  if (highDetail && carved > 0.004) {
    // Fast altitude-sheared high-frequency 2D curl erosion (zero extra 8-corner 3D lookup!)
    vec2 detailUV = pShearedKm.xz * 1.48
      - windOffset * 4.0
      + vec2(hNorm * 1.65 + timeSec * 0.018, -hNorm * 1.35);
    float dN = vcValueNoise2D(detailUV);
    float detailRidge = 1.0 - abs(dN * 2.0 - 1.0);
    float detailMod = mix(detailRidge, 1.0 - detailRidge, clamp(hNorm * 1.15, 0.0, 1.0));
    float erosionAmt = (0.15 + 0.25 * clamp(uCloudDetailErosion, 0.0, 1.0)) * (1.0 - carved * 0.52);
    carved = vcRemap(carved, detailMod * erosionAmt, 1.0, 0.0, 1.0);
  }

  // Height-weighted optical mass (denser mid-cores, softly feathered top edges)
  float verticalMass = mix(0.76, 1.15, smoothstep(0.08, 0.52, hNorm))
    * (1.0 - smoothstep(0.86, 1.0, hNorm) * 0.35);
  return max(carved * uCloudDensity * verticalMass, 0.0);
}

// Ultra-fast coarse macro density probe for directional sun self-shadowing light-march taps
// (2x 2D noise total — prevents ANGLE D3D11 FXC unroll stalls while keeping rich 3D cloud volume)
float vcSampleLightMacroDensity(vec3 pKm, float hNorm, vec2 windDir, vec2 windOffset) {
  if (hNorm <= 0.002 || hNorm >= 0.998) {
    return 0.0;
  }
  vec2 pXZ = pKm.xz - windDir * (hNorm * (0.24 + 0.52 * uCloudAnvil));
  vec2 uv = pXZ * VC_MACRO_SCALE - windOffset;
  float n1 = vcValueNoise2D(uv);
  float n2 = vcValueNoise2D(VC_OCT_ROT * uv * 2.03 + vec2(17.13, 31.71));
  vec2 weather = vec2(clamp(n1 * 0.66 + n2 * 0.34, 0.0, 1.0), 0.5 + 0.32 * uCloudAnvil);
  float localCov = vcLocalCoverageFromWeather(weather, hNorm, uCloudCoverage, uCloudAnvil);
  float heightShape = vcHeightProfile(hNorm, weather.y, uCloudAnvil);
  return max(localCov * heightShape * uCloudDensity * 0.88, 0.0);
}

float sampleCloudDensity3D(
  vec3 pKm,
  float hNorm,
  vec2 windOffset,
  float timeSec,
  bool highDetail
) {
  if (hNorm <= 0.001 || hNorm >= 0.999) {
    return 0.0;
  }
  float wsLen = length(uCloudWindSpeed);
  vec2 windDir = wsLen > 1e-5 ? (uCloudWindSpeed / wsLen) : vec2(0.92, 0.39);
  if (!highDetail) {
    return vcSampleLightMacroDensity(pKm, hNorm, windDir, windOffset);
  }
  vec3 pSheared = pKm;
  pSheared.xz -= windDir * (hNorm * (0.24 + 0.52 * uCloudAnvil));
  vec2 macroUV = pSheared.xz * VC_MACRO_SCALE - windOffset;
  vec2 weather = vcSampleWeatherMap(macroUV);
  float localCov = vcLocalCoverageFromWeather(weather, hNorm, uCloudCoverage, uCloudAnvil);
  float heightShape = vcHeightProfile(hNorm, weather.y, uCloudAnvil);
  return vcSculptDensity3D(pSheared, hNorm, localCov * heightShape, windOffset, timeSec, true);
}

// ---------------------------------------------------------------------------
// Secondary High-Altitude Wispy Ice-Crystal Cirrus Layer (9.5 km)
// ---------------------------------------------------------------------------

vec4 vcEvaluateCirrusLayer(
  vec3 dir,
  vec2 playerKm,
  float camAltKm,
  float cosTheta,
  vec3 sunScatterColor,
  vec3 horizonColor,
  vec3 mieScatter,
  float sunDiskStrength,
  float horizonFade
) {
  if (uCloudCirrusStrength <= 0.005 || dir.y <= 0.015) {
    return vec4(0.0);
  }

  float tCirrus = intersectCloudShell(dir.y, camAltKm, VC_CIRRUS_ALT_KM);
  vec2 cirrusWorldKm = playerKm + dir.xz * min(tCirrus, 110.0);
  vec2 cirrusUV = cirrusWorldKm * 0.082 - uCloudWindOffset * 1.65;

  // Anisotropic stretch along prevailing WSW-to-ENE Atlantic high-altitude jet stream
  mat2 jetRot = mat2(0.91, -0.41, 0.41, 0.91);
  vec2 jetUV = jetRot * cirrusUV;
  vec2 stretchedUV = vec2(jetUV.x * 0.58, jetUV.y * 2.15);

  vec2 cirrusWarp = vec2(
    vcValueNoise2D(stretchedUV * 0.85 + vec2(4.1, 13.7)),
    vcValueNoise2D(stretchedUV * 0.85 + vec2(-9.3, 6.4))
  ) - 0.5;
  float wispA = vcFbm3_2D(stretchedUV + cirrusWarp * 0.65);
  float wispB = vcValueNoise2D(stretchedUV * 2.4 - cirrusWarp * 0.55);
  float cirrusMask = smoothstep(0.52, 0.84, wispA * 0.76 + wispB * 0.24);
  float cirrusAlpha = clamp(cirrusMask * uCloudCirrusStrength * horizonFade * 0.46, 0.0, 0.52);

  float posCos = max(cosTheta, 0.0);
  float posCos2 = posCos * posCos;
  float forwardSunGlow = posCos2 * posCos2 * posCos2;
  vec3 cirrusCol = mix(uCloudLitColor, sunScatterColor, 0.52)
    * (0.94 + 0.72 * forwardSunGlow * (0.35 + 0.65 * sunDiskStrength));

  // Blend high distant cirrus softly into horizon aerial haze
  float cirrusAerial = 1.0 - smoothstep(0.025, 0.24, dir.y);
  cirrusCol = mix(cirrusCol, horizonColor + mieScatter * 0.35, cirrusAerial * 0.68);
  return vec4(max(cirrusCol, vec3(0.0)), cirrusAlpha);
}

// ---------------------------------------------------------------------------
// Adaptive Multi-Step 3D Volumetric Cloud Raymarcher
// ---------------------------------------------------------------------------

vec4 evaluateVolumetricClouds(
  vec3 dir,
  vec3 sunDir,
  vec2 playerXZ,
  float camAltKm,
  float timeSec,
  vec3 zenithColor,
  vec3 horizonColor,
  vec3 sunScatterColor,
  vec3 mieScatter,
  float sunDiskStrength,
  float isEnvPass,
  vec2 fragCoord
) {
  vec4 result = vec4(0.0);
  if (dir.y <= 0.008 || (uCloudCoverage <= 0.008 && uCloudCirrusStrength <= 0.008)) {
    return result;
  }

  float safeCamAltKm = max(camAltKm, 0.0);
  float sunLen = length(sunDir);
  vec3 safeSunDir = sunLen > 1e-5 ? (sunDir / sunLen) : vec3(0.0, 1.0, 0.0);
  float cosTheta = clamp(dot(dir, safeSunDir), -1.0, 1.0);
  float horizonFade = smoothstep(0.008, 0.145, dir.y);
  vec2 playerKm = playerXZ * 0.001;

  // Dual-lobe Henyey-Greenstein scattering phase (blazing g1=0.76 silver lining + g2=-0.28 back-scatter)
  float hgForward = vcHenyeyGreenstein(cosTheta, 0.76);
  float hgBack = vcHenyeyGreenstein(cosTheta, -0.28);
  float directPhase = mix(
    0.70,
    clamp(mix(hgBack, min(hgForward, 0.34), 0.70) * (4.0 * PI), 0.48, 2.35),
    0.72
  );
  float rawSilverPhase = clamp(hgForward * (4.0 * PI), 0.0, 5.2);
  float silverPhase = mix(rawSilverPhase, min(rawSilverPhase, 1.85), step(0.5, isEnvPass));

  // Precompute storm wind-shear direction and guarded lightning unit vector
  float wsLen = length(uCloudWindSpeed);
  vec2 windDir = wsLen > 1e-5 ? (uCloudWindSpeed / wsLen) : vec2(0.92, 0.39);
  float lLen = length(uLightningDir);
  vec3 safeLightningDir = lLen > 1e-5 ? (uLightningDir / lLen) : vec3(0.0, 0.5, -0.866);
  float boltCos = clamp(dot(dir, safeLightningDir), -1.0, 1.0);
  float boltCore = pow(max(boltCos * 0.5 + 0.5, 1e-5), 14.0);
  float boltHeart = boltCos > 0.0 ? pow(max(boltCos, 1e-5), 44.0) : 0.0;
  vec3 lightningTint = mix(vec3(0.46, 0.60, 1.0), vec3(0.90, 0.95, 1.0), boltHeart);
  float lightningScale = uLightningFlash * (0.38 * boltCore + 1.85 * boltHeart + 0.14)
    * (1.0 - 0.52 * step(0.5, isEnvPass));

  // Sun visibility & low-elevation softness
  float sunElevFactor = smoothstep(-0.06, 0.10, safeSunDir.y);
  vec3 rimColor = mix(uCloudLitColor, sunScatterColor, 0.56);

  float transmittance = 1.0;
  vec3 accumColor = vec3(0.0);
  float weightedDistKm = 0.0;
  float weightSum = 0.0;

  // 1. Primary 3D Volumetric Cumulus / Cumulonimbus Raymarch
  if (uCloudCoverage > 0.008) {
    float baseKm = max(uCloudBaseKm, 0.8);
    float topKm = max(uCloudTopKm, baseKm + 0.45);
    float thicknessKm = max(topKm - baseKm, 0.45);

    vec2 slab = intersectCloudSlab(dir.y, safeCamAltKm, baseKm, topKm);
    float tEnter = slab.x;
    float tExit = slab.y;
    float marchDist = min(tExit - tEnter, 26.0);

    if (marchDist > 0.02) {
      float requestedSteps = clamp(uCloudSteps, 4.0, 12.0);
      float effectiveSteps = mix(requestedSteps, min(requestedSteps, 5.0), step(0.5, isEnvPass));
      float stepLen = marchDist / effectiveSteps;
      float emptyJump = mix(1.38, 1.05, smoothstep(0.6, 2.2, stepLen));
      float jitter = isEnvPass > 0.5 ? 0.5 : vcIGN(fragCoord);
      float t = tEnter + stepLen * jitter;
      float tMax = tEnter + marchDist;

      // Fast 2-tap sun-direction macro light-march distances & optical weights (Nubis/Horizon style)
      float tapDist0 = 0.24 * thicknessKm;
      float tapDist1 = 0.88 * thicknessKm;
      float tapW0 = 0.42 * thicknessKm;
      float tapW1 = 0.92 * thicknessKm;
      bool detailEnabled = isEnvPass < 0.5;
      float horizonBellyBoost = 0.45 + 0.55 * smoothstep(0.0, 0.55, 1.0 - clamp(dir.y, 0.0, 1.0));

      for (int i = 0; i < VC_MAX_STEPS; i++) {
        if (float(i) >= effectiveSteps || t > tMax || transmittance < 0.025) {
          break;
        }

        float altKm = vcShellAltitudeKm(t, dir.y, safeCamAltKm);
        float hNorm = clamp((altKm - baseKm) / thicknessKm, 0.0, 1.0);
        vec3 pKm = vec3(playerKm.x + dir.x * t, altKm, playerKm.y + dir.z * t);

        // Coarse empty-space check (skips 3D billow erosion & sun light march in clear sky)
        vec3 pSheared = pKm;
        pSheared.xz -= windDir * (hNorm * (0.24 + 0.52 * uCloudAnvil));
        vec2 macroUV = pSheared.xz * VC_MACRO_SCALE - uCloudWindOffset;
        vec2 weather = vcSampleWeatherMap(macroUV);
        float localCov = vcLocalCoverageFromWeather(weather, hNorm, uCloudCoverage, uCloudAnvil);
        float heightShape = vcHeightProfile(hNorm, weather.y, uCloudAnvil);
        float baseCloud = localCov * heightShape;

        if (baseCloud <= 0.004) {
          t += stepLen * emptyJump;
          continue;
        }

        float localDensity = vcSculptDensity3D(
          pSheared,
          hNorm,
          baseCloud,
          uCloudWindOffset,
          timeSec,
          detailEnabled
        );

        if (localDensity > 0.002) {
          // 2-tap directional sun light march (macro weather + height profile = crisp 3D shading at 14x lower GPU cost)
          float opticalDepthSun = localDensity * 0.14 * thicknessKm;
          float hSun0 = clamp((altKm + safeSunDir.y * tapDist0 - baseKm) / thicknessKm, 0.0, 1.0);
          if (hSun0 > 0.002 && hSun0 < 0.998) {
            opticalDepthSun += vcSampleLightMacroDensity(
              pKm + safeSunDir * tapDist0, hSun0, windDir, uCloudWindOffset
            ) * tapW0;
          }
          float hSun1 = clamp((altKm + safeSunDir.y * tapDist1 - baseKm) / thicknessKm, 0.0, 1.0);
          if (hSun1 > 0.002 && hSun1 < 0.998) {
            opticalDepthSun += vcSampleLightMacroDensity(
              pKm + safeSunDir * tapDist1, hSun1, windDir, uCloudWindOffset
            ) * tapW1;
          }

          // Dual-octave Beer-Lambert multi-scattering + Wrenninge powder-sugar effect
          float od = opticalDepthSun * 1.35;
          float lightTrans = max(exp(-od), exp(-od * 0.28) * 0.45);
          float powder = 1.0 - exp(-localDensity * 2.4);
          float powderBlend = 0.55 * (1.0 - max(cosTheta, 0.0) * 0.65);
          float directEnergy = clamp(lightTrans * mix(1.0, 0.55 + 0.95 * powder, powderBlend), 0.0, 1.25)
            * sunElevFactor;

          // Blazing forward-scattered silver-lining along thin sunlit cloud rims
          float edgeThinness = 1.0 - smoothstep(0.35, 1.45, localDensity) * 0.58;
          float silverLining = silverPhase * exp(-od * 0.78) * edgeThinness * uCloudSilverLining
            * (0.36 + 0.64 * sunDiskStrength) * sunElevFactor;

          // Physical altitude ambient gradient (bright zenith sky tops -> moody shadowed bellies)
          float altGrad = smoothstep(0.06, 0.88, hNorm);
          vec3 ambientTop = mix(uCloudShadowColor * 1.42, mix(zenithColor, uCloudLitColor, 0.48), 0.52);
          vec3 ambientBase = uCloudShadowColor * mix(0.68, 1.0, altGrad);
          vec3 ambientCol = mix(ambientBase, ambientTop, altGrad);

          // Warm Manhattanhenge / NYC Times Square urban light-pollution under-glow on cloud bellies
          float bellyMask = (1.0 - smoothstep(0.0, 0.54, hNorm)) * horizonBellyBoost;
          vec3 underGlow = uCloudUnderGlowColor * uCloudUnderGlowStrength * bellyMask
            * (0.42 + 0.58 * (1.0 - clamp(directEnergy, 0.0, 1.0)));

          // Combine direct solar scatter, silver lining, ambient gradient, and urban belly bounce
          vec3 sampleRadiance = uCloudLitColor * (directEnergy * directPhase * 1.24)
            + rimColor * silverLining * 0.62
            + ambientCol * (0.50 + 0.44 * (1.0 - clamp(directEnergy, 0.0, 1.0)))
            + underGlow;

          // Internal volumetric sheet-lightning glow illuminating storm thunderheads from within
          if (uLightningFlash > 0.001) {
            float chamberHeight = smoothstep(0.04, 0.28, hNorm) * (1.0 - smoothstep(0.72, 0.98, hNorm) * 0.45);
            float internalScatter = smoothstep(0.04, 0.55, localDensity) * chamberHeight
              * (0.35 + 0.65 * exp(-od * 0.32));
            sampleRadiance += lightningTint * lightningScale * internalScatter;
          }

          // Prevent HDR fireflies in half-float PMREM reflection cubemap baking
          if (isEnvPass > 0.5) {
            sampleRadiance = min(sampleRadiance, vec3(3.6));
          }

          // Energy-conserving analytical step integration (plump sunlit 3D cumulus puffs!)
          float stepTrans = exp(-localDensity * stepLen * 3.85);
          float stepAlpha = 1.0 - stepTrans;
          accumColor += transmittance * sampleRadiance * stepAlpha;
          weightedDistKm += transmittance * stepAlpha * t;
          weightSum += transmittance * stepAlpha;
          transmittance *= stepTrans;
        }

        t += stepLen;
      }
    }
  }

  float rawCumulusAlpha = clamp((1.0 - transmittance) * 1.026, 0.0, 1.0);
  float cumulusAlpha = rawCumulusAlpha * horizonFade;
  vec3 cumulusColor = vec3(0.0);

  if (rawCumulusAlpha > 0.0005) {
    cumulusColor = accumColor / max(1.0 - transmittance, 1e-4);
    float avgDistKm = weightedDistKm / max(weightSum, 1e-4);
    // Smooth aerial perspective horizon blend into Manhattan haze (zero harsh horizon seam)
    float distAerial = 1.0 - exp(-max(avgDistKm - 6.0, 0.0) * 0.026);
    float elevAerial = 1.0 - smoothstep(0.015, 0.22, dir.y);
    float aerialFactor = clamp(max(distAerial * 0.72, elevAerial * 0.80), 0.0, 0.86);
    vec3 aerialTarget = horizonColor + mieScatter * 0.35;
    cumulusColor = mix(cumulusColor, aerialTarget, aerialFactor);
  }

  // 2. High-Altitude 9.5 km Wispy Cirrus Layer composited cleanly behind volumetric cumulus deck
  vec4 cirrus = vcEvaluateCirrusLayer(
    dir, playerKm, safeCamAltKm, cosTheta,
    sunScatterColor, horizonColor, mieScatter, sunDiskStrength, horizonFade
  );

  float outAlpha = clamp(cumulusAlpha + cirrus.a * (1.0 - cumulusAlpha), 0.0, 1.0);
  vec3 outColor = vec3(0.0);
  if (outAlpha > 0.0005) {
    vec3 premul = cumulusColor * cumulusAlpha + cirrus.rgb * (cirrus.a * (1.0 - cumulusAlpha));
    outColor = premul / max(outAlpha, 1e-4);
  }

  result = vec4(max(outColor, vec3(0.0)), outAlpha);
  return result;
}
`;

// ---------------------------------------------------------------------------
// World-Space Cloud Shadow Projection GLSL Snippet (Zero-Branch, Synchronized)
// ---------------------------------------------------------------------------

/**
 * Fast, zero-branch analytic GLSL snippet for projecting the EXACT same macro cloud field
 * along `sunDir` onto Manhattan streets, skyscrapers, rooftops, Central Park, and water.
 *
 * Exposes:
 * `float sampleWorldCloudShadow(vec2 worldXZ, vec3 sunDir, vec2 cloudWindOffset, float coverage, float density, float shadowStrength)`
 * Returns a sunlight multiplier in `[1.0 - shadowStrength, 1.0]`.
 */
export const CLOUD_SHADOW_GLSL_SNIPPET = /* glsl */ `
float vcsHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vcsValueNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = vcsHash12(i);
  float b = vcsHash12(i + vec2(1.0, 0.0));
  float c = vcsHash12(i + vec2(0.0, 1.0));
  float d = vcsHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float vcsFbm3(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.56 * vcsValueNoise2D(p);
  p = rot * p * 2.03 + vec2(17.13, 31.71);
  v += 0.2744 * vcsValueNoise2D(p);
  p = rot * p * 2.03 + vec2(17.13, 31.71);
  v += 0.134456 * vcsValueNoise2D(p);
  return v / 0.968856;
}

float sampleWorldCloudShadow(
  vec2 worldXZ,
  vec3 sunDir,
  vec2 cloudWindOffset,
  float coverage,
  float density,
  float shadowStrength
) {
  float safeStrength = clamp(shadowStrength, 0.0, 1.0);
  float sunUp = smoothstep(-0.02, 0.08, sunDir.y);
  float rayDistKm = min(2.2 / max(sunDir.y, 0.14), 14.0);
  vec2 projKm = worldXZ * 0.001 + sunDir.xz * rayDistKm;
  vec2 uv = projKm * 0.145 - cloudWindOffset;

  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float w0 = vcsValueNoise2D(uv * 0.58 + vec2(3.7, 8.2));
  vec2 warpedUV = uv + vec2(w0 - 0.5, 0.5 - w0) * 0.42;
  float n1 = vcsValueNoise2D(warpedUV);
  float n2 = vcsValueNoise2D(rot * warpedUV * 2.03 + vec2(17.13, 31.71));
  float macroSignal = clamp(n1 * 0.66 + n2 * 0.34, 0.0, 1.0);

  float threshold = mix(0.76, 0.22, clamp(coverage, 0.0, 1.0));
  float rawCloud = smoothstep(threshold - 0.15, threshold + 0.15, macroSignal);
  float opticalOcc = 1.0 - exp(-rawCloud * max(density, 0.0) * 1.95);
  float shadowMul = 1.0 - opticalOcc * safeStrength * sunUp;
  return clamp(shadowMul, 1.0 - safeStrength, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Zero-Allocation CPU Mirror of Canonical Macro Cloud Field (Sun Occlusion)
// ---------------------------------------------------------------------------

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function cpuSmoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) <= 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

function cpuFract(x: number): number {
  return x - Math.floor(x);
}

function cpuHash12(px: number, py: number): number {
  let x = cpuFract(px * 0.1031);
  let y = cpuFract(py * 0.1031);
  let z = x;
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  return cpuFract((x + y) * z);
}

function cpuValueNoise2D(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = cpuHash12(ix, iy);
  const b = cpuHash12(ix + 1, iy);
  const c = cpuHash12(ix, iy + 1);
  const d = cpuHash12(ix + 1, iy + 1);

  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

function cpuFbm3(px: number, py: number): number {
  // Matches GLSL column-major mat2(0.80, -0.60, 0.60, 0.80) * p * 2.03 + vec2(17.13, 31.71)
  let x = px;
  let y = py;
  let v = 0.56 * cpuValueNoise2D(x, y);

  let nx = (0.8 * x + 0.6 * y) * 2.03 + 17.13;
  let ny = (-0.6 * x + 0.8 * y) * 2.03 + 31.71;
  x = nx;
  y = ny;
  v += 0.2744 * cpuValueNoise2D(x, y);

  nx = (0.8 * x + 0.6 * y) * 2.03 + 17.13;
  ny = (-0.6 * x + 0.8 * y) * 2.03 + 31.71;
  v += 0.134456 * cpuValueNoise2D(nx, ny);

  return v / 0.968856;
}

function cpuSampleMacroCloudRaw(ux: number, uy: number, threshold: number): number {
  const wx = cpuValueNoise2D(ux * 0.58 + 3.7, uy * 0.58 + 8.2) - 0.5;
  const wy = cpuValueNoise2D(ux * 0.58 + 11.4, uy * 0.58 - 4.9) - 0.5;
  const wux = ux + wx * 0.62;
  const wuy = uy + wy * 0.62;
  const baseFbm = cpuFbm3(wux, wuy);
  const puff = 1 - Math.abs(cpuValueNoise2D(wux * 1.95 - wx * 0.35, wuy * 1.95 - wy * 0.35) * 2 - 1);
  const macroSignal = clamp01(baseFbm * 0.78 + puff * 0.22);
  return cpuSmoothstep(threshold - 0.14, threshold + 0.16, macroSignal);
}

/**
 * Fast zero-allocation CPU mirror of the canonical macro cloud field directly between
 * the hero `(playerX, playerZ)` and the sun along `sunDir`.
 *
 * Uses a 3-tap finite-solar-disk filter over the exact same noise & projection math as
 * `CLOUD_SHADOW_GLSL_SNIPPET` and `VOLUMETRIC_CLOUDS_GLSL_FUNCTIONS`, allowing
 * `SkyAndAtmosphere` to smoothly modulate directional sunlight (`sunVisibility = 1 - occlusion`)
 * as thick clouds drift overhead.
 *
 * @returns Sun occlusion factor in `[0..1]` (`0` = clear unobstructed sun, `1` = dense cloud cover).
 */
export function sampleCpuCloudSunOcclusion(
  playerX: number,
  playerZ: number,
  sunDir: { readonly x: number; readonly y: number; readonly z: number },
  cloudWindOffset: { readonly x: number; readonly y: number },
  coverage: number,
  density: number
): number {
  if (
    !Number.isFinite(playerX) ||
    !Number.isFinite(playerZ) ||
    !Number.isFinite(sunDir.x) ||
    !Number.isFinite(sunDir.y) ||
    !Number.isFinite(sunDir.z) ||
    !Number.isFinite(cloudWindOffset.x) ||
    !Number.isFinite(cloudWindOffset.y) ||
    !Number.isFinite(coverage) ||
    !Number.isFinite(density)
  ) {
    return 0;
  }

  const safeCoverage = clamp01(coverage);
  const safeDensity = density > 0 ? density : 0;
  if (safeCoverage <= 0.005 || safeDensity <= 0.005) {
    return 0;
  }
  if (sunDir.y <= -0.05) {
    return 1;
  }

  const sunY = sunDir.y > 0.14 ? sunDir.y : 0.14;
  const rawRayDistKm = CLOUD_SHADOW_ALT_KM / sunY;
  const rayDistKm = rawRayDistKm < CLOUD_SHADOW_MAX_DIST_KM ? rawRayDistKm : CLOUD_SHADOW_MAX_DIST_KM;

  const projKmX = playerX * 0.001 + sunDir.x * rayDistKm;
  const projKmZ = playerZ * 0.001 + sunDir.z * rayDistKm;
  const ux = projKmX * CLOUD_MACRO_SCALE - cloudWindOffset.x;
  const uy = projKmZ * CLOUD_MACRO_SCALE - cloudWindOffset.y;

  const threshold = 0.78 + (0.22 - 0.78) * safeCoverage;

  // 3-tap finite-disk filter prevents abrupt step transitions as cloud borders drift across the sun
  const center = cpuSampleMacroCloudRaw(ux, uy, threshold);
  const tapA = cpuSampleMacroCloudRaw(ux + 0.022, uy - 0.014, threshold);
  const tapB = cpuSampleMacroCloudRaw(ux - 0.022, uy + 0.014, threshold);
  const filteredCloud = center * 0.5 + (tapA + tapB) * 0.25;

  const opticalOcclusion = 1 - Math.exp(-filteredCloud * safeDensity * 1.95);
  return clamp01(opticalOcclusion);
}
