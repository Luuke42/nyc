import * as THREE from 'three';
import type { LightingState, TimeOfDayPreset, WeatherPreset } from '../types.ts';
import { MANHATTAN_GRID_ANGLE_RAD } from '../world/worldCoords.ts';
import {
  CLOUD_DEFAULT_STEPS_PC,
  CLOUD_DEFAULT_STEPS_VR,
  VOLUMETRIC_CLOUDS_GLSL_FUNCTIONS,
  createVolumetricCloudUniforms,
  resolveCloudParams,
  sampleCpuCloudSunOcclusion,
  type VolumetricCloudUniforms,
} from './volumetricClouds.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SKY_DOME_RADIUS = 26000;
const PMREM_SPHERE_RADIUS = 50;
const PMREM_CLOUD_STEPS = 5.0;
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

/** Smooth cinematic lighting & weather transition duration in seconds. */
const TRANSITION_DURATION_SEC = 1.3;
/** Minimum interval between automatic PMREM environment re-bakes to guarantee zero frame stalls. */
const MIN_ENV_BAKE_INTERVAL_SEC = 0.25;
/** Peak electric directional intensity blasted onto Manhattan facades during a thunderstorm strike. */
const MAX_LIGHTNING_LIGHT_INTENSITY = 8.5;

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) <= 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Manhattanhenge Cross-Street Solar Geometry
// ---------------------------------------------------------------------------

// Cross-streets run perpendicular to Avenues (29 deg east of true north -> WNW = (-cos29, -sin29)).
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

function getDefaultWeatherForPreset(preset: TimeOfDayPreset): WeatherPreset {
  return preset === 'neon-rain-night' ? 'rain' : 'partly-cloudy';
}

// ---------------------------------------------------------------------------
// Unified Time-of-Day x Weather Lighting & Atmosphere Matrix (4 x 7 = 28)
// ---------------------------------------------------------------------------

interface TimeBaseConfig {
  sunDirection: [number, number, number];
  cityBounceDir: [number, number, number];
  cityBounceColor: number;
  cityBounceIntensity: number;
  antiSolarColor: number;
  sunScatterColor: number;
  sunDiskColor: number;
  groundBounceColor: number;
  urbanGlowColor: number;
  urbanGlowAccentColor: number;
  urbanGlowStrength: number;
  urbanGlowFalloff: number;
  rayleighStrength: number;
  ozoneStrength: number;
  mieStrength: number;
  mieG: number;
  baseSunDiskStrength: number;
  baseMoonStrength: number;
  baseStarIntensity: number;
  baseWetness: number;
  baseFogHeightDensity: number;
}

interface WeatherPhysicalProfile {
  fogHeightDensity: number;
  wetnessOverride: number; // < 0 means blend from time-of-day baseWetness
  wetnessScale: number;
  snowCover: number;
  rainIntensity: number;
  snowIntensity: number;
  windBaseSpeed: number; // synoptic horizontal wind speed (m/s)
  sunDiskMul: number;
  moonMul: number;
  starMul: number;
  rayleighMul: number;
  ozoneMul: number;
  mieMul: number;
  mieGOverride: number; // <= 0 keeps time-of-day mieG
  overcastLum: number; // subtle silver-slate atmospheric floor for overcast/fog/snow
  cityBounceMul: number;
  urbanGlowMul: number;
  antiSolarMul: number;
}

interface TimeWeatherPalette {
  sunColor: number;
  sunIntensity: number;
  ambientColor: number;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  fogDensity: number;
  nightEmissive: number;
  exposure: number;
  environmentIntensity: number;
  zenithColor: number;
  midSkyColor: number;
  horizonColor: number; // shared 1:1 with scene FogExp2 color for seamless horizon melt
  groundBounceColor?: number;
}

const TIME_BASE_CONFIGS: Record<TimeOfDayPreset, TimeBaseConfig> = {
  'golden-hour': {
    sunDirection: makeManhattanCrossStreetDir(true, 11.0),
    cityBounceDir: [0.76, 0.28, 0.58],
    cityBounceColor: 0xe87a34,
    cityBounceIntensity: 0.26,
    antiSolarColor: 0x86507d,
    sunScatterColor: 0xff8e36,
    sunDiskColor: 0xfff4d6,
    groundBounceColor: 0x221a1f,
    urbanGlowColor: 0xf08834,
    urbanGlowAccentColor: 0xd45b42,
    urbanGlowStrength: 0.48,
    urbanGlowFalloff: 11.5,
    rayleighStrength: 1.32,
    ozoneStrength: 0.94,
    mieStrength: 1.58,
    mieG: 0.81,
    baseSunDiskStrength: 1.0,
    baseMoonStrength: 0.0,
    baseStarIntensity: 0.1,
    baseWetness: 0.18,
    baseFogHeightDensity: 0.08,
  },
  midday: {
    sunDirection: [-0.36, 0.81, 0.46],
    cityBounceDir: [0.62, 0.42, -0.66],
    cityBounceColor: 0x8ab8eb,
    cityBounceIntensity: 0.22,
    antiSolarColor: 0x7caee0,
    sunScatterColor: 0xfff3d8,
    sunDiskColor: 0xffffff,
    groundBounceColor: 0x2d3542,
    urbanGlowColor: 0xcfe0f2,
    urbanGlowAccentColor: 0xbad2eb,
    urbanGlowStrength: 0.12,
    urbanGlowFalloff: 14.5,
    rayleighStrength: 1.06,
    ozoneStrength: 0.54,
    mieStrength: 0.78,
    mieG: 0.85,
    baseSunDiskStrength: 1.0,
    baseMoonStrength: 0.0,
    baseStarIntensity: 0.0,
    baseWetness: 0.05,
    baseFogHeightDensity: 0.04,
  },
  'neon-rain-night': {
    sunDirection: [0.52, 0.55, 0.65],
    cityBounceDir: [-0.72, 0.16, -0.68],
    cityBounceColor: 0x2b4b7a,
    cityBounceIntensity: 0.14,
    antiSolarColor: 0x050b1a,
    sunScatterColor: 0x2c4c86,
    sunDiskColor: 0xd8e8ff,
    groundBounceColor: 0x040812,
    urbanGlowColor: 0x785426,
    urbanGlowAccentColor: 0x16688a,
    urbanGlowStrength: 0.34,
    urbanGlowFalloff: 11.2,
    rayleighStrength: 0.2,
    ozoneStrength: 0.18,
    mieStrength: 0.22,
    mieG: 0.8,
    baseSunDiskStrength: 0.0,
    baseMoonStrength: 1.0,
    baseStarIntensity: 0.96,
    baseWetness: 0.32,
    baseFogHeightDensity: 0.12,
  },
  dawn: {
    sunDirection: makeManhattanCrossStreetDir(false, 8.8),
    cityBounceDir: [-0.8, 0.26, -0.54],
    cityBounceColor: 0xd97d8e,
    cityBounceIntensity: 0.24,
    antiSolarColor: 0x5c6ea3,
    sunScatterColor: 0xff8f78,
    sunDiskColor: 0xfff1e0,
    groundBounceColor: 0x222230,
    urbanGlowColor: 0xe88a72,
    urbanGlowAccentColor: 0xc96c8e,
    urbanGlowStrength: 0.38,
    urbanGlowFalloff: 10.5,
    rayleighStrength: 1.2,
    ozoneStrength: 0.9,
    mieStrength: 1.38,
    mieG: 0.79,
    baseSunDiskStrength: 1.0,
    baseMoonStrength: 0.0,
    baseStarIntensity: 0.2,
    baseWetness: 0.36,
    baseFogHeightDensity: 0.22,
  },
};

const WEATHER_PHYSICAL_PROFILES: Record<WeatherPreset, WeatherPhysicalProfile> = {
  clear: {
    fogHeightDensity: 0.04,
    wetnessOverride: -1,
    wetnessScale: 0.45,
    snowCover: 0.0,
    rainIntensity: 0.0,
    snowIntensity: 0.0,
    windBaseSpeed: 2.2,
    sunDiskMul: 1.0,
    moonMul: 1.12,
    starMul: 1.18,
    rayleighMul: 1.08,
    ozoneMul: 1.08,
    mieMul: 0.92,
    mieGOverride: 0.0,
    overcastLum: 0.0,
    cityBounceMul: 1.08,
    urbanGlowMul: 0.92,
    antiSolarMul: 1.12,
  },
  'partly-cloudy': {
    fogHeightDensity: 0.08,
    wetnessOverride: -1,
    wetnessScale: 1.0,
    snowCover: 0.0,
    rainIntensity: 0.0,
    snowIntensity: 0.0,
    windBaseSpeed: 3.5,
    sunDiskMul: 1.0,
    moonMul: 1.0,
    starMul: 1.0,
    rayleighMul: 1.0,
    ozoneMul: 1.0,
    mieMul: 1.0,
    mieGOverride: 0.0,
    overcastLum: 0.04,
    cityBounceMul: 1.0,
    urbanGlowMul: 1.0,
    antiSolarMul: 1.0,
  },
  overcast: {
    fogHeightDensity: 0.24,
    wetnessOverride: 0.44,
    wetnessScale: 1.0,
    snowCover: 0.0,
    rainIntensity: 0.0,
    snowIntensity: 0.0,
    windBaseSpeed: 4.8,
    sunDiskMul: 0.16,
    moonMul: 0.18,
    starMul: 0.04,
    rayleighMul: 0.32,
    ozoneMul: 0.12,
    mieMul: 0.28,
    mieGOverride: 0.62,
    overcastLum: 0.24,
    cityBounceMul: 0.68,
    urbanGlowMul: 1.12,
    antiSolarMul: 0.18,
  },
  rain: {
    fogHeightDensity: 0.4,
    wetnessOverride: 0.94,
    wetnessScale: 1.0,
    snowCover: 0.0,
    rainIntensity: 0.85,
    snowIntensity: 0.0,
    windBaseSpeed: 6.8,
    sunDiskMul: 0.05,
    moonMul: 0.82,
    starMul: 0.02,
    rayleighMul: 0.22,
    ozoneMul: 0.08,
    mieMul: 0.2,
    mieGOverride: 0.58,
    overcastLum: 0.18,
    cityBounceMul: 0.72,
    urbanGlowMul: 1.18,
    antiSolarMul: 0.1,
  },
  thunderstorm: {
    fogHeightDensity: 0.54,
    wetnessOverride: 1.0,
    wetnessScale: 1.0,
    snowCover: 0.0,
    rainIntensity: 1.0,
    snowIntensity: 0.0,
    windBaseSpeed: 10.6,
    sunDiskMul: 0.015,
    moonMul: 0.14,
    starMul: 0.0,
    rayleighMul: 0.14,
    ozoneMul: 0.06,
    mieMul: 0.12,
    mieGOverride: 0.54,
    overcastLum: 0.14,
    cityBounceMul: 0.55,
    urbanGlowMul: 1.08,
    antiSolarMul: 0.05,
  },
  fog: {
    fogHeightDensity: 0.94,
    wetnessOverride: 0.6,
    wetnessScale: 1.0,
    snowCover: 0.0,
    rainIntensity: 0.0,
    snowIntensity: 0.0,
    windBaseSpeed: 1.6,
    sunDiskMul: 0.14,
    moonMul: 0.26,
    starMul: 0.03,
    rayleighMul: 0.24,
    ozoneMul: 0.1,
    mieMul: 0.42,
    mieGOverride: 0.56,
    overcastLum: 0.3,
    cityBounceMul: 0.62,
    urbanGlowMul: 1.24,
    antiSolarMul: 0.15,
  },
  snow: {
    fogHeightDensity: 0.46,
    wetnessOverride: 0.34,
    wetnessScale: 1.0,
    snowCover: 0.88,
    rainIntensity: 0.0,
    snowIntensity: 0.86,
    windBaseSpeed: 5.0,
    sunDiskMul: 0.14,
    moonMul: 0.24,
    starMul: 0.03,
    rayleighMul: 0.28,
    ozoneMul: 0.12,
    mieMul: 0.26,
    mieGOverride: 0.6,
    overcastLum: 0.34,
    cityBounceMul: 0.78,
    urbanGlowMul: 1.28,
    antiSolarMul: 0.14,
  },
};

const TIME_WEATHER_PALETTES: Record<TimeOfDayPreset, Record<WeatherPreset, TimeWeatherPalette>> = {
  'golden-hour': {
    clear: {
      sunColor: 0xffa046,
      sunIntensity: 4.65,
      ambientColor: 0x435c90,
      hemiSkyColor: 0x3766ad,
      hemiGroundColor: 0x17141d,
      hemiIntensity: 0.59,
      fogDensity: 0.000062,
      nightEmissive: 0.34,
      exposure: 1.06,
      environmentIntensity: 0.96,
      zenithColor: 0x0d1546,
      midSkyColor: 0x2b4b92,
      horizonColor: 0xe29452,
    },
    'partly-cloudy': {
      // Iconic PS5 Insomniac Manhattanhenge default
      sunColor: 0xff9d42,
      sunIntensity: 4.4,
      ambientColor: 0x465c8c,
      hemiSkyColor: 0x3b67a8,
      hemiGroundColor: 0x16141c,
      hemiIntensity: 0.62,
      fogDensity: 0.000086,
      nightEmissive: 0.38,
      exposure: 1.08,
      environmentIntensity: 0.94,
      zenithColor: 0x10184a,
      midSkyColor: 0x325094,
      horizonColor: 0xde9355,
    },
    overcast: {
      sunColor: 0xe5a87a,
      sunIntensity: 1.48,
      ambientColor: 0x5c5b72,
      hemiSkyColor: 0x6f6c82,
      hemiGroundColor: 0x26222a,
      hemiIntensity: 0.86,
      fogDensity: 0.00019,
      nightEmissive: 0.5,
      exposure: 1.13,
      environmentIntensity: 0.78,
      zenithColor: 0x3b3f5a,
      midSkyColor: 0x6b6574,
      horizonColor: 0xb68b72,
      groundBounceColor: 0x2a242c,
    },
    rain: {
      sunColor: 0xc99474,
      sunIntensity: 0.96,
      ambientColor: 0x44475e,
      hemiSkyColor: 0x54576e,
      hemiGroundColor: 0x1d1b24,
      hemiIntensity: 0.78,
      fogDensity: 0.00032,
      nightEmissive: 0.62,
      exposure: 1.15,
      environmentIntensity: 0.68,
      zenithColor: 0x252a40,
      midSkyColor: 0x47495c,
      horizonColor: 0x876a5e,
      groundBounceColor: 0x211e26,
    },
    thunderstorm: {
      sunColor: 0x9b8280,
      sunIntensity: 0.68,
      ambientColor: 0x2d3247,
      hemiSkyColor: 0x3b425c,
      hemiGroundColor: 0x14151e,
      hemiIntensity: 0.68,
      fogDensity: 0.00042,
      nightEmissive: 0.74,
      exposure: 1.18,
      environmentIntensity: 0.56,
      zenithColor: 0x14182b,
      midSkyColor: 0x2a3047,
      horizonColor: 0x5c4c4d,
      groundBounceColor: 0x181720,
    },
    fog: {
      sunColor: 0xf2b580,
      sunIntensity: 1.28,
      ambientColor: 0x7a707e,
      hemiSkyColor: 0x9c8885,
      hemiGroundColor: 0x382f33,
      hemiIntensity: 0.9,
      fogDensity: 0.00088,
      nightEmissive: 0.46,
      exposure: 1.17,
      environmentIntensity: 0.8,
      zenithColor: 0x5c5c76,
      midSkyColor: 0x9c857e,
      horizonColor: 0xd4a482,
      groundBounceColor: 0x3a3034,
    },
    snow: {
      sunColor: 0xe8b599,
      sunIntensity: 1.38,
      ambientColor: 0x6f6e86,
      hemiSkyColor: 0x868299,
      hemiGroundColor: 0x47495e,
      hemiIntensity: 0.98,
      fogDensity: 0.00044,
      nightEmissive: 0.58,
      exposure: 1.11,
      environmentIntensity: 0.86,
      zenithColor: 0x3e4564,
      midSkyColor: 0x747086,
      horizonColor: 0xc29e8e,
      groundBounceColor: 0x4b4b60,
    },
  },

  midday: {
    clear: {
      sunColor: 0xfff6e3,
      sunIntensity: 4.25,
      ambientColor: 0x598cc9,
      hemiSkyColor: 0x5692dc,
      hemiGroundColor: 0x282d38,
      hemiIntensity: 0.65,
      fogDensity: 0.000044,
      nightEmissive: 0.02,
      exposure: 1.04,
      environmentIntensity: 1.04,
      zenithColor: 0x0a399e,
      midSkyColor: 0x2f7cdd,
      horizonColor: 0xa6c9ec,
    },
    'partly-cloudy': {
      sunColor: 0xfff4df,
      sunIntensity: 4.0,
      ambientColor: 0x5e8ec9,
      hemiSkyColor: 0x5c94d8,
      hemiGroundColor: 0x292d38,
      hemiIntensity: 0.68,
      fogDensity: 0.000058,
      nightEmissive: 0.04,
      exposure: 1.06,
      environmentIntensity: 1.02,
      zenithColor: 0x0d3fa6,
      midSkyColor: 0x3682df,
      horizonColor: 0xa8c8e8,
    },
    overcast: {
      sunColor: 0xd8e2ee,
      sunIntensity: 1.48,
      ambientColor: 0x7b8ca0,
      hemiSkyColor: 0x97a6b8,
      hemiGroundColor: 0x383e48,
      hemiIntensity: 0.94,
      fogDensity: 0.00016,
      nightEmissive: 0.16,
      exposure: 1.12,
      environmentIntensity: 0.86,
      zenithColor: 0x62738a,
      midSkyColor: 0x8493a6,
      horizonColor: 0xa9b5c4,
      groundBounceColor: 0x3c434d,
    },
    rain: {
      sunColor: 0xb2c2d4,
      sunIntensity: 0.94,
      ambientColor: 0x56677a,
      hemiSkyColor: 0x6f8094,
      hemiGroundColor: 0x29303a,
      hemiIntensity: 0.86,
      fogDensity: 0.00028,
      nightEmissive: 0.3,
      exposure: 1.15,
      environmentIntensity: 0.74,
      zenithColor: 0x3d4b5e,
      midSkyColor: 0x5c6b7d,
      horizonColor: 0x7d8b9c,
      groundBounceColor: 0x2c343e,
    },
    thunderstorm: {
      sunColor: 0x8ea0b8,
      sunIntensity: 0.66,
      ambientColor: 0x384558,
      hemiSkyColor: 0x4b5a72,
      hemiGroundColor: 0x1b202b,
      hemiIntensity: 0.74,
      fogDensity: 0.00038,
      nightEmissive: 0.48,
      exposure: 1.18,
      environmentIntensity: 0.6,
      zenithColor: 0x1b2333,
      midSkyColor: 0x313c4f,
      horizonColor: 0x515d70,
      groundBounceColor: 0x1f2530,
    },
    fog: {
      sunColor: 0xe6edf5,
      sunIntensity: 1.22,
      ambientColor: 0x9aa9ba,
      hemiSkyColor: 0xb9c6d4,
      hemiGroundColor: 0x4d5560,
      hemiIntensity: 0.98,
      fogDensity: 0.00084,
      nightEmissive: 0.18,
      exposure: 1.16,
      environmentIntensity: 0.88,
      zenithColor: 0x8e9eb2,
      midSkyColor: 0xb2c0d0,
      horizonColor: 0xcbd5e0,
      groundBounceColor: 0x525a66,
    },
    snow: {
      sunColor: 0xe4ecf5,
      sunIntensity: 1.38,
      ambientColor: 0x8d9cb0,
      hemiSkyColor: 0xadb9c9,
      hemiGroundColor: 0x5e6878,
      hemiIntensity: 1.08,
      fogDensity: 0.00042,
      nightEmissive: 0.3,
      exposure: 1.08,
      environmentIntensity: 0.92,
      zenithColor: 0x768599,
      midSkyColor: 0x9ba8b8,
      horizonColor: 0xc4ced9,
      groundBounceColor: 0x626c7c,
    },
  },

  'neon-rain-night': {
    clear: {
      sunColor: 0xa6c8ff,
      sunIntensity: 1.14,
      ambientColor: 0x0e1830,
      hemiSkyColor: 0x132242,
      hemiGroundColor: 0x080c16,
      hemiIntensity: 0.26,
      fogDensity: 0.00024,
      nightEmissive: 1.0,
      exposure: 1.1,
      environmentIntensity: 0.44,
      zenithColor: 0x01040b,
      midSkyColor: 0x040917,
      horizonColor: 0x070f20,
    },
    'partly-cloudy': {
      sunColor: 0xa0c4ff,
      sunIntensity: 1.04,
      ambientColor: 0x0d162c,
      hemiSkyColor: 0x12203c,
      hemiGroundColor: 0x080b14,
      hemiIntensity: 0.27,
      fogDensity: 0.0003,
      nightEmissive: 1.0,
      exposure: 1.11,
      environmentIntensity: 0.43,
      zenithColor: 0x02050d,
      midSkyColor: 0x050a18,
      horizonColor: 0x070f20,
    },
    overcast: {
      sunColor: 0x7d9ed4,
      sunIntensity: 0.72,
      ambientColor: 0x141e33,
      hemiSkyColor: 0x1d2942,
      hemiGroundColor: 0x0d1019,
      hemiIntensity: 0.34,
      fogDensity: 0.00038,
      nightEmissive: 1.0,
      exposure: 1.14,
      environmentIntensity: 0.46,
      zenithColor: 0x050a16,
      midSkyColor: 0x0b1222,
      horizonColor: 0x131b2c,
      groundBounceColor: 0x0a0e18,
    },
    rain: {
      // Iconic Neon Rain Night default (exact mood & readability)
      sunColor: 0x9bc0ff,
      sunIntensity: 0.95,
      ambientColor: 0x0c1528,
      hemiSkyColor: 0x111e38,
      hemiGroundColor: 0x080b14,
      hemiIntensity: 0.28,
      fogDensity: 0.00046,
      nightEmissive: 1.0,
      exposure: 1.12,
      environmentIntensity: 0.44,
      zenithColor: 0x02050d,
      midSkyColor: 0x040917,
      horizonColor: 0x030711,
    },
    thunderstorm: {
      sunColor: 0x7d9fd6,
      sunIntensity: 0.62,
      ambientColor: 0x0e1526,
      hemiSkyColor: 0x17233d,
      hemiGroundColor: 0x070a12,
      hemiIntensity: 0.31,
      fogDensity: 0.00056,
      nightEmissive: 1.0,
      exposure: 1.18,
      environmentIntensity: 0.42,
      zenithColor: 0x01030a,
      midSkyColor: 0x040814,
      horizonColor: 0x080e1c,
      groundBounceColor: 0x060912,
    },
    fog: {
      sunColor: 0x8ca9d6,
      sunIntensity: 0.68,
      ambientColor: 0x182338,
      hemiSkyColor: 0x24324d,
      hemiGroundColor: 0x111622,
      hemiIntensity: 0.37,
      fogDensity: 0.00095,
      nightEmissive: 1.0,
      exposure: 1.18,
      environmentIntensity: 0.48,
      zenithColor: 0x070d1c,
      midSkyColor: 0x10182b,
      horizonColor: 0x1a2438,
      groundBounceColor: 0x0f1522,
    },
    snow: {
      sunColor: 0xb2c9eb,
      sunIntensity: 0.82,
      ambientColor: 0x24304a,
      hemiSkyColor: 0x334260,
      hemiGroundColor: 0x1f283b,
      hemiIntensity: 0.44,
      fogDensity: 0.00054,
      nightEmissive: 1.0,
      exposure: 1.14,
      environmentIntensity: 0.54,
      zenithColor: 0x0d1526,
      midSkyColor: 0x192338,
      horizonColor: 0x2a344a,
      groundBounceColor: 0x1c2436,
    },
  },

  dawn: {
    clear: {
      sunColor: 0xffb088,
      sunIntensity: 3.65,
      ambientColor: 0x476298,
      hemiSkyColor: 0x4871b8,
      hemiGroundColor: 0x1b1a27,
      hemiIntensity: 0.56,
      fogDensity: 0.000082,
      nightEmissive: 0.48,
      exposure: 1.08,
      environmentIntensity: 0.9,
      zenithColor: 0x0f1d4a,
      midSkyColor: 0x3b5c9b,
      horizonColor: 0x94a3c7,
    },
    'partly-cloudy': {
      sunColor: 0xffab84,
      sunIntensity: 3.4,
      ambientColor: 0x4b6496,
      hemiSkyColor: 0x4e74b5,
      hemiGroundColor: 0x1b1a26,
      hemiIntensity: 0.58,
      fogDensity: 0.000112,
      nightEmissive: 0.52,
      exposure: 1.1,
      environmentIntensity: 0.88,
      zenithColor: 0x13224d,
      midSkyColor: 0x44639e,
      horizonColor: 0x8c9ec4,
    },
    overcast: {
      sunColor: 0xd8b4bc,
      sunIntensity: 1.28,
      ambientColor: 0x5c6680,
      hemiSkyColor: 0x707b96,
      hemiGroundColor: 0x282936,
      hemiIntensity: 0.82,
      fogDensity: 0.00021,
      nightEmissive: 0.6,
      exposure: 1.14,
      environmentIntensity: 0.76,
      zenithColor: 0x3a4663,
      midSkyColor: 0x626d87,
      horizonColor: 0x9299ad,
      groundBounceColor: 0x2b2d3b,
    },
    rain: {
      sunColor: 0xb298a8,
      sunIntensity: 0.84,
      ambientColor: 0x414c63,
      hemiSkyColor: 0x53607a,
      hemiGroundColor: 0x1e212e,
      hemiIntensity: 0.74,
      fogDensity: 0.00034,
      nightEmissive: 0.68,
      exposure: 1.16,
      environmentIntensity: 0.66,
      zenithColor: 0x253048,
      midSkyColor: 0x434f68,
      horizonColor: 0x6c758a,
      groundBounceColor: 0x202432,
    },
    thunderstorm: {
      sunColor: 0x8f88a2,
      sunIntensity: 0.6,
      ambientColor: 0x2b334a,
      hemiSkyColor: 0x3a4460,
      hemiGroundColor: 0x151724,
      hemiIntensity: 0.65,
      fogDensity: 0.00044,
      nightEmissive: 0.78,
      exposure: 1.18,
      environmentIntensity: 0.56,
      zenithColor: 0x141a2e,
      midSkyColor: 0x272f47,
      horizonColor: 0x484f66,
      groundBounceColor: 0x171a28,
    },
    fog: {
      sunColor: 0xe8c4cb,
      sunIntensity: 1.12,
      ambientColor: 0x7b8399,
      hemiSkyColor: 0x989fb5,
      hemiGroundColor: 0x3a3c4a,
      hemiIntensity: 0.88,
      fogDensity: 0.00092,
      nightEmissive: 0.56,
      exposure: 1.18,
      environmentIntensity: 0.8,
      zenithColor: 0x5c6884,
      midSkyColor: 0x8d95ab,
      horizonColor: 0xbcc0cf,
      groundBounceColor: 0x3c3f4e,
    },
    snow: {
      sunColor: 0xebd0d6,
      sunIntensity: 1.24,
      ambientColor: 0x6e758f,
      hemiSkyColor: 0x888fa8,
      hemiGroundColor: 0x4f566b,
      hemiIntensity: 0.96,
      fogDensity: 0.00048,
      nightEmissive: 0.64,
      exposure: 1.12,
      environmentIntensity: 0.86,
      zenithColor: 0x434d69,
      midSkyColor: 0x767c94,
      horizonColor: 0xb8b5c2,
      groundBounceColor: 0x52576b,
    },
  },
};

// ---------------------------------------------------------------------------
// Preallocated Mutable Atmosphere Snapshot (Zero-Allocation 1.3s Transitions)
// ---------------------------------------------------------------------------

interface ResolvedAtmosphereState {
  sunDirection: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  ambientColor: THREE.Color;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  cityBounceDir: THREE.Vector3;
  cityBounceColor: THREE.Color;
  cityBounceIntensity: number;

  fogColor: THREE.Color;
  fogDensity: number;
  fogHeightDensity: number;
  wetness: number;
  snowCover: number;
  rainIntensity: number;
  snowIntensity: number;
  windBaseSpeed: number;
  nightEmissive: number;
  exposure: number;
  environmentIntensity: number;
  sunDiskVisibility: number;

  zenithColor: THREE.Color;
  midSkyColor: THREE.Color;
  horizonColor: THREE.Color;
  antiSolarColor: THREE.Color;
  sunScatterColor: THREE.Color;
  sunDiskColor: THREE.Color;
  groundBounceColor: THREE.Color;
  urbanGlowColor: THREE.Color;
  urbanGlowAccentColor: THREE.Color;
  urbanGlowStrength: number;
  urbanGlowFalloff: number;
  rayleighStrength: number;
  ozoneStrength: number;
  mieStrength: number;
  mieG: number;
  sunDiskStrength: number;
  moonStrength: number;
  starIntensity: number;
  overcastLum: number;

  cloudCoverage: number;
  cloudDensity: number;
  cloudAnvil: number;
  cloudBaseKm: number;
  cloudTopKm: number;
  cloudCirrusStrength: number;
  cloudDetailErosion: number;
  cloudSilverLining: number;
  cloudShadowStrength: number;
  cloudWindSpeed: THREE.Vector2;
  cloudLitColor: THREE.Color;
  cloudShadowColor: THREE.Color;
  cloudUnderGlowColor: THREE.Color;
  cloudUnderGlowStrength: number;
}

function createEmptyAtmosphereState(): ResolvedAtmosphereState {
  return {
    sunDirection: new THREE.Vector3(-0.85, 0.2, -0.48).normalize(),
    sunColor: new THREE.Color(0xff9d42),
    sunIntensity: 4.4,
    ambientColor: new THREE.Color(0x465c8c),
    hemiSkyColor: new THREE.Color(0x3b67a8),
    hemiGroundColor: new THREE.Color(0x16141c),
    hemiIntensity: 0.62,
    cityBounceDir: new THREE.Vector3(0.76, 0.28, 0.58).normalize(),
    cityBounceColor: new THREE.Color(0xe87a34),
    cityBounceIntensity: 0.26,

    fogColor: new THREE.Color(0xde9355),
    fogDensity: 0.000086,
    fogHeightDensity: 0.08,
    wetness: 0.18,
    snowCover: 0.0,
    rainIntensity: 0.0,
    snowIntensity: 0.0,
    windBaseSpeed: 3.5,
    nightEmissive: 0.38,
    exposure: 1.08,
    environmentIntensity: 0.94,
    sunDiskVisibility: 1.0,

    zenithColor: new THREE.Color(0x10184a),
    midSkyColor: new THREE.Color(0x325094),
    horizonColor: new THREE.Color(0xde9355),
    antiSolarColor: new THREE.Color(0x86507d),
    sunScatterColor: new THREE.Color(0xff8e36),
    sunDiskColor: new THREE.Color(0xfff4d6),
    groundBounceColor: new THREE.Color(0x221a1f),
    urbanGlowColor: new THREE.Color(0xf08834),
    urbanGlowAccentColor: new THREE.Color(0xd45b42),
    urbanGlowStrength: 0.48,
    urbanGlowFalloff: 11.5,
    rayleighStrength: 1.32,
    ozoneStrength: 0.94,
    mieStrength: 1.58,
    mieG: 0.81,
    sunDiskStrength: 1.0,
    moonStrength: 0.0,
    starIntensity: 0.1,
    overcastLum: 0.04,

    cloudCoverage: 0.45,
    cloudDensity: 0.88,
    cloudAnvil: 0.14,
    cloudBaseKm: 1.85,
    cloudTopKm: 3.95,
    cloudCirrusStrength: 0.62,
    cloudDetailErosion: 0.68,
    cloudSilverLining: 1.2,
    cloudShadowStrength: 0.68,
    cloudWindSpeed: new THREE.Vector2(0.0088, 0.0038),
    cloudLitColor: new THREE.Color(0xffb45c),
    cloudShadowColor: new THREE.Color(0x2a2748),
    cloudUnderGlowColor: new THREE.Color(0xff6b28),
    cloudUnderGlowStrength: 0.72,
  };
}

function copyAtmosphereState(src: ResolvedAtmosphereState, dst: ResolvedAtmosphereState): void {
  dst.sunDirection.copy(src.sunDirection);
  dst.sunColor.copy(src.sunColor);
  dst.sunIntensity = src.sunIntensity;
  dst.ambientColor.copy(src.ambientColor);
  dst.hemiSkyColor.copy(src.hemiSkyColor);
  dst.hemiGroundColor.copy(src.hemiGroundColor);
  dst.hemiIntensity = src.hemiIntensity;
  dst.cityBounceDir.copy(src.cityBounceDir);
  dst.cityBounceColor.copy(src.cityBounceColor);
  dst.cityBounceIntensity = src.cityBounceIntensity;

  dst.fogColor.copy(src.fogColor);
  dst.fogDensity = src.fogDensity;
  dst.fogHeightDensity = src.fogHeightDensity;
  dst.wetness = src.wetness;
  dst.snowCover = src.snowCover;
  dst.rainIntensity = src.rainIntensity;
  dst.snowIntensity = src.snowIntensity;
  dst.windBaseSpeed = src.windBaseSpeed;
  dst.nightEmissive = src.nightEmissive;
  dst.exposure = src.exposure;
  dst.environmentIntensity = src.environmentIntensity;
  dst.sunDiskVisibility = src.sunDiskVisibility;

  dst.zenithColor.copy(src.zenithColor);
  dst.midSkyColor.copy(src.midSkyColor);
  dst.horizonColor.copy(src.horizonColor);
  dst.antiSolarColor.copy(src.antiSolarColor);
  dst.sunScatterColor.copy(src.sunScatterColor);
  dst.sunDiskColor.copy(src.sunDiskColor);
  dst.groundBounceColor.copy(src.groundBounceColor);
  dst.urbanGlowColor.copy(src.urbanGlowColor);
  dst.urbanGlowAccentColor.copy(src.urbanGlowAccentColor);
  dst.urbanGlowStrength = src.urbanGlowStrength;
  dst.urbanGlowFalloff = src.urbanGlowFalloff;
  dst.rayleighStrength = src.rayleighStrength;
  dst.ozoneStrength = src.ozoneStrength;
  dst.mieStrength = src.mieStrength;
  dst.mieG = src.mieG;
  dst.sunDiskStrength = src.sunDiskStrength;
  dst.moonStrength = src.moonStrength;
  dst.starIntensity = src.starIntensity;
  dst.overcastLum = src.overcastLum;

  dst.cloudCoverage = src.cloudCoverage;
  dst.cloudDensity = src.cloudDensity;
  dst.cloudAnvil = src.cloudAnvil;
  dst.cloudBaseKm = src.cloudBaseKm;
  dst.cloudTopKm = src.cloudTopKm;
  dst.cloudCirrusStrength = src.cloudCirrusStrength;
  dst.cloudDetailErosion = src.cloudDetailErosion;
  dst.cloudSilverLining = src.cloudSilverLining;
  dst.cloudShadowStrength = src.cloudShadowStrength;
  dst.cloudWindSpeed.copy(src.cloudWindSpeed);
  dst.cloudLitColor.copy(src.cloudLitColor);
  dst.cloudShadowColor.copy(src.cloudShadowColor);
  dst.cloudUnderGlowColor.copy(src.cloudUnderGlowColor);
  dst.cloudUnderGlowStrength = src.cloudUnderGlowStrength;
}

// ---------------------------------------------------------------------------
// Custom Photorealistic PS5 Triple-A Manhattan Sky Dome GLSL Shaders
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
uniform float uCamAltKm;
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
uniform float uOzoneStrength;
uniform float uMieStrength;
uniform float uMieG;
uniform float uSunDiskStrength;
uniform float uMoonStrength;
uniform float uStarIntensity;
uniform float uOvercastLum;

${VOLUMETRIC_CLOUDS_GLSL_FUNCTIONS}

varying vec3 vWorldDir;

// ---------------------------------------------------------------------------
// Artifact-Free Arithmetic Hashes (trig-free, consistent across all GPUs)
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

const mat2 SKY_NOISE_ROT = mat2(0.80, -0.60, 0.60, 0.80);

float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.585;
  for (int i = 0; i < 3; i++) {
    v += amp * valueNoise(p);
    p = SKY_NOISE_ROT * p * 2.05 + vec2(11.37, 23.89);
    amp *= 0.48;
  }
  return v;
}

// ---------------------------------------------------------------------------
// Physical Rayleigh + Chappuis Ozone + Mie Atmospheric Optical Path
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
  float denom15 = denom * sqrt(max(denom, 1e-6));
  return (1.0 - g2) / max(4.0 * PI * denom15, 1e-5);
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

    float mag = (rnd.x - densityThreshold) / max(1.0 - densityThreshold, 1e-4);
    float size = mix(0.045, 0.115, mag * mag);
    float core = 1.0 - smoothstep(0.0, size, dist);
    float brightness = core * core * mix(0.25, 2.2, mag * mag * mag);

    float twinklePhase = timeSec * (1.8 + rnd.y * 3.4) + rnd.z * 62.83;
    float twinkle = 0.78 + 0.22 * sin(twinklePhase);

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
  float moonAngularRadius = 0.024;
  float cosEdge = cos(moonAngularRadius);

  float posCos = max(cosTheta, 0.0);
  float posCos2 = posCos * posCos;
  float innerGlow = (posCos > 0.001 ? pow(max(posCos, 1e-5), 38.0) : 0.0) * 0.42;
  float midGlow = (posCos2 * posCos2 * posCos2) * 0.12;
  float haloDelta = (acos(clamp(cosTheta, -0.999999, 0.999999)) - 0.16) * 26.0;
  float haloRing = exp(-(haloDelta * haloDelta)) * 0.035;
  vec3 col = uSunDiskColor * (innerGlow + midGlow + haloRing);

  if (cosTheta > cosEdge - 0.002) {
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
// Main Physically-Based Multi-Scattering Sky & 3D Volumetric Cloud Evaluation
// ---------------------------------------------------------------------------

void main() {
  float dirLen = length(vWorldDir);
  vec3 dir = dirLen > 1e-5 ? (vWorldDir / dirLen) : vec3(0.0, 1.0, 0.0);
  float sunLen = length(uSunDir);
  vec3 sunDir = sunLen > 1e-5 ? (uSunDir / sunLen) : vec3(0.0, 1.0, 0.0);

  float elev = clamp(dir.y, 0.0, 1.0);
  float cosTheta = clamp(dot(dir, sunDir), -1.0, 1.0);

  // 1. Physical Rayleigh + Chappuis Ozone + Multi-Scattering + Mie Gradient
  const vec3 BETA_R = vec3(5.8e-3, 13.5e-3, 33.1e-3);
  const vec3 BETA_OZONE = vec3(0.042, 0.072, 0.005);
  float airmassR = sphericalAirmass(elev, 8.4 / 6371.0);
  float airmassM = sphericalAirmass(elev, 1.25 / 6371.0);
  float airmassO3 = sphericalAirmass(elev, 25.0 / 6371.0);
  float sunAirmass = sphericalAirmass(max(sunDir.y, 0.02), 8.4 / 6371.0);

  vec3 sunTransmittance = exp(-BETA_R * sunAirmass * (1.2 + uRayleighStrength * 0.55));
  vec3 rayleighInscatter = 1.0 - exp(-BETA_R * min(airmassR, 28.0) * uRayleighStrength);

  float oneMinusElev = max(0.0, 1.0 - elev);
  float safeOneMinus = max(oneMinusElev, 1e-5);
  float horizonFactor = pow(safeOneMinus, 3.35);
  float midFactor = pow(safeOneMinus, 1.32);

  vec3 baseSky = mix(uZenithColor, uMidSkyColor, smoothstep(0.0, 0.78, midFactor));
  baseSky = mix(baseSky, uHorizonColor, smoothstep(0.12, 1.0, horizonFactor));

  // Chappuis Ozone stratospheric absorption band (eliminates muddy mid-sky grey at golden hour & dawn,
  // deepening upper zenith into authentic sapphire-cobalt against burning amber-rose horizons)
  float ozoneMask = smoothstep(0.05, 0.46, elev) * (1.0 - smoothstep(0.76, 1.0, elev) * 0.2);
  float lowSunTwilight = 1.0 - smoothstep(0.04, 0.48, max(sunDir.y, 0.0));
  vec3 ozoneTrans = exp(
    -BETA_OZONE * min(airmassO3, 6.2) * uOzoneStrength * (0.65 + 0.35 * lowSunTwilight)
  );
  baseSky *= mix(vec3(1.0), ozoneTrans, ozoneMask * 0.78);

  float chappuisMidBand = smoothstep(0.08, 0.36, elev) * (1.0 - smoothstep(0.48, 0.94, elev));
  vec3 sapphireLift = vec3(0.91, 0.96, 1.13);
  baseSky *= mix(vec3(1.0), sapphireLift, chappuisMidBand * uOzoneStrength * 0.42);

  // Subtle multi-scattering overcast silver-slate atmospheric dome luminance
  if (uOvercastLum > 0.005) {
    float domeGrad = 0.55 + 0.45 * smoothstep(0.0, 0.72, elev);
    vec3 slateScatter = mix(uHorizonColor, uMidSkyColor * 1.12, domeGrad);
    baseSky = mix(baseSky, slateScatter, clamp(uOvercastLum * 0.42, 0.0, 0.35) * smoothstep(0.02, 0.32, elev));
  }

  // Crisp atmospheric golden/sun-side horizon haze band contrasting against deep cobalt zenith
  float posCos = max(cosTheta, 0.0);
  float posCos2 = posCos * posCos;
  float wideSunHalo = posCos2 * posCos2;
  float sunAzimuthWarmth = smoothstep(-0.35, 0.85, cosTheta);
  float horizonHazeBand = exp(-elev * 12.5) * smoothstep(-0.04, 0.025, dir.y);
  vec3 hazeTint = mix(uHorizonColor, uSunScatterColor, sunAzimuthWarmth * 0.44 * uSunDiskStrength);
  baseSky = mix(baseSky, hazeTint, horizonHazeBand * (0.26 + 0.24 * sunAzimuthWarmth * uSunDiskStrength));

  // Physical Rayleigh angular modulation
  float phaseR = 0.75 * (1.0 + cosTheta * cosTheta);
  float zenithScatterMask = smoothstep(0.0, 0.55, elev);
  baseSky += baseSky * rayleighInscatter * (phaseR - 0.85) * 0.24 * zenithScatterMask;

  // Belt of Venus rosy-violet anti-solar twilight arch & subtle Earth's shadow band
  float antiSolarAzim = 1.0 - smoothstep(-0.88, 0.18, cosTheta);
  float beltOfVenus = antiSolarAzim * exp(-abs(dir.y - 0.075) * 10.2) * smoothstep(0.0, 0.2, elev + 0.03);
  baseSky = mix(baseSky, uAntiSolarColor, beltOfVenus * 0.48);
  float earthShadow = antiSolarAzim
    * (1.0 - smoothstep(-0.01, 0.055, dir.y))
    * smoothstep(-0.06, 0.01, dir.y)
    * uOzoneStrength;
  baseSky *= mix(vec3(1.0), vec3(0.76, 0.82, 0.94), earthShadow * 0.34);

  // Mie forward-scattering golden aureole & sun-side horizon glow
  float phaseM = henyeyGreenstein(cosTheta, uMieG);
  float horizonMieBoost = mix(1.0, 2.55, exp(-elev * 6.8));
  float mieOptical = 1.0 - exp(-min(airmassM, 18.0) * 0.058);
  vec3 mieScatter = uSunScatterColor * mix(vec3(1.0), sunTransmittance * 1.48, 0.35)
    * (phaseM * 0.62 + wideSunHalo * 0.28 * mieOptical)
    * horizonMieBoost * uMieStrength;

  float aboveHorizonMask = smoothstep(-0.08, 0.04, dir.y);
  vec3 skyCol = baseSky + mieScatter * aboveHorizonMask;

  // Sheet-Lightning Upper Atmospheric Scatter Flash around uLightningDir
  float lLen = length(uLightningDir);
  vec3 lightningDir = lLen > 1e-5 ? (uLightningDir / lLen) : vec3(0.0, 0.5, -0.866);
  float lCos = clamp(dot(dir, lightningDir), -1.0, 1.0);
  if (uLightningFlash > 0.001) {
    float lHalf = max(lCos * 0.5 + 0.5, 0.0);
    float lHalf2 = lHalf * lHalf;
    float domeWide = lHalf2 * lHalf2;
    float domeCore = lCos > 0.0 ? pow(max(lCos, 1e-5), 18.0) : 0.0;
    float domeAbove = smoothstep(-0.06, 0.16, dir.y);
    float envFlashScale = mix(1.0, 0.35, uIsEnvPass);
    vec3 sheetTint = mix(vec3(0.42, 0.58, 1.0), vec3(0.88, 0.95, 1.0), domeCore);
    skyCol += sheetTint * uLightningFlash * (0.24 + 0.68 * domeWide + 1.45 * domeCore) * domeAbove * envFlashScale;
  }

  // 2. Glowing Sun Disk & Golden Corona (or Moon at Night)
  if (uSunDiskStrength > 0.001) {
    float sunVis = smoothstep(-0.045, 0.015, dir.y);
    float diskCore = smoothstep(0.99945, 0.99988, cosTheta);
    float innerCorona = (posCos > 0.001 ? pow(max(posCos, 1e-5), 420.0) : 0.0) * 2.5;
    float outerCorona = (posCos > 0.001 ? pow(max(posCos, 1e-5), 42.0) : 0.0) * 0.56;
    float sunRadiance = (diskCore * 14.5 + innerCorona + outerCorona) * uSunDiskStrength * sunVis;
    float peakLimit = mix(18.0, 4.2, uIsEnvPass);
    skyCol += min(uSunDiskColor * sunRadiance, vec3(peakLimit));
  }

  if (uMoonStrength > 0.001) {
    float moonVis = smoothstep(-0.03, 0.04, dir.y);
    skyCol += renderMoon(dir, sunDir, cosTheta) * uMoonStrength * moonVis;
  }

  // 3. Dusk & Night Starfield (upper sky, naturally occluded by NYC horizon glow & 3D clouds)
  vec3 starAccum = vec3(0.0);
  if (uStarIntensity > 0.005 && dir.y > 0.04) {
    float starHorizonFade = smoothstep(0.05, 0.38, dir.y);
    float glareSuppress = 1.0 - smoothstep(0.94, 0.995, cosTheta) * 0.85;
    starAccum += sampleStarLayer(dir, 145.0, 0.905, uTime);
    starAccum += sampleStarLayer(dir, 265.0, 0.935, uTime * 1.17 + 4.2) * 0.58;
    starAccum *= uStarIntensity * starHorizonFade * glareSuppress;
  }

  // 4. True 3D Volumetric Raymarched Multi-Layer Clouds + 9.5km Ice-Crystal Cirrus
  float camAltKm = mix(max(uCamAltKm, 0.0), 0.06, uIsEnvPass);
  vec4 clouds = evaluateVolumetricClouds(
    dir,
    sunDir,
    uPlayerXZ,
    camAltKm,
    uTime,
    uZenithColor,
    uHorizonColor,
    uSunScatterColor,
    mieScatter,
    uSunDiskStrength,
    uIsEnvPass,
    gl_FragCoord.xy
  );
  skyCol += starAccum * (1.0 - clouds.a * 0.94);
  skyCol = mix(skyCol, clouds.rgb, clouds.a);

  // Subtle post-cloud forward-scattered sheet-lightning bloom pulse through heavy storm decks
  if (uLightningFlash > 0.001 && dir.y > 0.0) {
    float pulseGlow = lCos > 0.0 ? pow(max(lCos, 1e-5), 10.0) : 0.0;
    float stormScatterMask = smoothstep(0.0, 0.14, dir.y) * (0.28 + 0.72 * clouds.a);
    float envFlashScale = mix(1.0, 0.30, uIsEnvPass);
    skyCol += vec3(0.58, 0.74, 1.0) * (uLightningFlash * (0.14 + 0.62 * pulseGlow) * stormScatterMask * envFlashScale);
  }

  // 5. Warm Golden-Amber & Neon NYC Urban Skyglow Dome on the Horizon
  float dirHorizLen = length(dir.xz);
  float azim = dirHorizLen > 1e-5 ? atan(dir.x, dirHorizLen > 1e-5 ? -dir.z : 1.0) : 0.0;
  float skylineWave = 0.78
    + 0.14 * sin(azim * 3.0 + 0.6)
    + 0.08 * cos(azim * 7.0 - 1.2);
  float glowBand = exp(-abs(dir.y - 0.032) * uUrbanGlowFalloff) * smoothstep(-0.10, 0.018, dir.y);
  float accentMix = 0.5 + 0.5 * sin(azim * 2.0 + 1.1);
  vec3 urbanCol = mix(uUrbanGlowColor, uUrbanGlowAccentColor, accentMix * 0.35);
  skyCol += urbanCol * glowBand * skylineWave * uUrbanGlowStrength;

  // 6. Seamless Fog-Horizon Anchor & Below-Horizon City Bounce (critical for PMREM reflections!)
  if (dir.y < 0.02) {
    float belowT = 1.0 - smoothstep(-0.34, 0.02, dir.y);
    vec3 lowerBounce = mix(uHorizonColor, uGroundBounceColor, belowT);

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
  uCamAltKm: { value: number };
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
  uOzoneStrength: { value: number };
  uMieStrength: { value: number };
  uMieG: { value: number };
  uSunDiskStrength: { value: number };
  uMoonStrength: { value: number };
  uStarIntensity: { value: number };
  uOvercastLum: { value: number };
}

// ---------------------------------------------------------------------------
// SkyAndAtmosphere Controller
// ---------------------------------------------------------------------------

export class SkyAndAtmosphere {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;

  private readonly sharedUniforms: SkySharedUniforms;
  private readonly cloudUniforms: VolumetricCloudUniforms;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly skyDome: THREE.Mesh;

  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly pmremScene: THREE.Scene;
  private readonly pmremSkyMaterial: THREE.ShaderMaterial;
  private readonly pmremSkyMesh: THREE.Mesh;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  // 4-Light Architectural Lighting Rig (Sun/Moon + Hemisphere + City Bounce + Storm Lightning)
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly cityBounceLight: THREE.DirectionalLight;
  private readonly lightningLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;

  // Pre-allocated mutable LightingState sub-objects (zero per-frame heap allocations)
  private readonly _stateHemiGroundColor = new THREE.Color(0x16141c);
  private readonly _stateCloudWindOffset = new THREE.Vector2(0, 0);
  private readonly _stateWindVelocity = new THREE.Vector3(3.2, 0, 1.4);
  private readonly _stateLightningDir = new THREE.Vector3(0.35, 0.42, -0.84).normalize();
  private readonly lightingState: LightingState;

  // Pre-allocated Time-of-Day x Weather smooth transition states (zero allocations)
  private readonly fromState: ResolvedAtmosphereState = createEmptyAtmosphereState();
  private readonly toState: ResolvedAtmosphereState = createEmptyAtmosphereState();
  private readonly curState: ResolvedAtmosphereState = createEmptyAtmosphereState();

  private currentPreset: TimeOfDayPreset = 'golden-hour';
  private currentWeather: WeatherPreset = 'partly-cloudy';
  private hasExplicitWeather = false;
  private transitionActive = false;
  private transitionElapsed = 0;
  private pendingEnvBake = false;
  private lastEnvBakeTime = -1;
  private hasUpdatedOnce = false;

  // Live storm lightning flash state & smoothed CPU cloud-sun occlusion
  private lightningFlash = 0;
  private readonly _lightningDir = new THREE.Vector3(0.35, 0.42, -0.84).normalize();
  private smoothedCloudOcclusion = 0;

  // Pre-allocated scratch math objects (zero allocations in update(), transitions, or projection)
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
  private readonly _slerpMid = new THREE.Vector3();
  private readonly _slerpA = new THREE.Vector3();
  private readonly _slerpB = new THREE.Vector3();
  private readonly _tmpColor = new THREE.Color();
  private readonly _lightningSkyTint = new THREE.Color(0xb8d4ff);
  private readonly _lightningBaseColor = new THREE.Color(0x8ab8ff);
  private readonly _lightningCoreColor = new THREE.Color(0xe6f2ff);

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

    // 0. Initialize Shared Sky & True 3D Volumetric Cloud Uniforms
    this.cloudUniforms = createVolumetricCloudUniforms(
      'golden-hour',
      'partly-cloudy',
      CLOUD_DEFAULT_STEPS_PC
    );

    this.sharedUniforms = {
      uSunDir: { value: new THREE.Vector3(-0.85, 0.2, -0.48).normalize() },
      uTime: { value: 0 },
      uPlayerXZ: { value: new THREE.Vector2(0, 0) },
      uCamAltKm: { value: 0.05 },
      uZenithColor: { value: new THREE.Color(0x10184a) },
      uMidSkyColor: { value: new THREE.Color(0x325094) },
      uHorizonColor: { value: new THREE.Color(0xde9355) },
      uAntiSolarColor: { value: new THREE.Color(0x86507d) },
      uSunScatterColor: { value: new THREE.Color(0xff8e36) },
      uSunDiskColor: { value: new THREE.Color(0xfff4d6) },
      uGroundBounceColor: { value: new THREE.Color(0x221a1f) },
      uUrbanGlowColor: { value: new THREE.Color(0xf08834) },
      uUrbanGlowAccentColor: { value: new THREE.Color(0xd45b42) },
      uUrbanGlowStrength: { value: 0.48 },
      uUrbanGlowFalloff: { value: 11.5 },
      uRayleighStrength: { value: 1.32 },
      uOzoneStrength: { value: 0.94 },
      uMieStrength: { value: 1.58 },
      uMieG: { value: 0.81 },
      uSunDiskStrength: { value: 1.0 },
      uMoonStrength: { value: 0.0 },
      uStarIntensity: { value: 0.1 },
      uOvercastLum: { value: 0.04 },
    };

    // 1. Main Atmospheric Sky Dome (26000m BackSide sphere following player XZ)
    const skyGeo = new THREE.SphereGeometry(SKY_DOME_RADIUS, 64, 36);
    this.skyMaterial = new THREE.ShaderMaterial({
      name: 'ManhattanSkyDomeMaterial',
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: {
        ...this.sharedUniforms,
        ...this.cloudUniforms,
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

    // 2. Real-Time PMREM Cubemap Baking Pipeline (locked to fast 6-step volumetric pass < 2ms)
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
        ...this.cloudUniforms,
        uCloudSteps: { value: PMREM_CLOUD_STEPS },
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

    // 3. 4-Light Architectural Rig
    // 3A. Directional Sun / Moon Key Light with Texel-Snapped Shadows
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

    // 3B. Hemisphere Sky / Urban Canyon Bounce Fill Light
    this.hemiLight = new THREE.HemisphereLight(0x3b67a8, 0x16141c, 0.62);
    this.hemiLight.name = 'ManhattanHemisphereLight';
    this.scene.add(this.hemiLight);

    // 3C. Opposite-Facade City Bounce Fill Light (shadowless 3-point architectural modeling)
    this.cityBounceLight = new THREE.DirectionalLight(0xe87a34, 0.26);
    this.cityBounceLight.name = 'MidtownCityBounceLight';
    this.cityBounceLight.castShadow = false;
    this.cityBounceLight.position.set(76, 28, 58);
    this.scene.add(this.cityBounceLight);

    // 3D. Dynamic Thunderstorm Bolt Directional Flash Light (kept visible=true to prevent shader recompile stalls!)
    this.lightningLight = new THREE.DirectionalLight(0xc4dcff, 0.0);
    this.lightningLight.name = 'ManhattanStormLightningLight';
    this.lightningLight.castShadow = false;
    this.lightningLight.position.set(112, 134, -268);
    this.scene.add(this.lightningLight);
    this.scene.add(this.lightningLight.target);

    // 4. Aerial Perspective Exponential Fog (tuned for 15km Manhattan skyline & weather states)
    this.fog = new THREE.FogExp2(0xde9355, 0.000086);
    this.scene.fog = this.fog;

    // 5. Complete Reusable LightingState (mutated strictly in-place, zero GC pressure)
    this.lightingState = {
      preset: 'golden-hour',
      weather: 'partly-cloudy',
      sunDirection: new THREE.Vector3(),
      sunColor: new THREE.Color(),
      sunIntensity: 4.4,
      ambientColor: new THREE.Color(),
      hemiGroundColor: this._stateHemiGroundColor,
      fogColor: new THREE.Color(),
      fogDensity: 0.000086,
      fogHeightDensity: 0.08,
      wetness: 0.18,
      snowCover: 0.0,
      rainIntensity: 0.0,
      snowIntensity: 0.0,
      cloudCoverage: 0.45,
      cloudDensity: 0.88,
      cloudShadowStrength: 0.68,
      cloudWindOffset: this._stateCloudWindOffset,
      windVelocity: this._stateWindVelocity,
      lightningFlash: 0.0,
      lightningDirection: this._stateLightningDir,
      exposure: 1.08,
      sunVisibility: 1.0,
      nightEmissive: 0.38,
    };

    // Initialize iconic Manhattanhenge Golden Hour + Partly Cloudy volumetric clouds immediately
    this.applyPresetAndWeather('golden-hour', 'partly-cloudy', true);
  }

  // -------------------------------------------------------------------------
  // Public API: Time-of-Day, Weather, Cloud Quality, Lightning & Shadow Budget
  // -------------------------------------------------------------------------

  public setPreset(preset: TimeOfDayPreset, instant?: boolean): LightingState {
    const safePreset: TimeOfDayPreset =
      preset in TIME_BASE_CONFIGS ? preset : 'golden-hour';
    const nextWeather: WeatherPreset = this.hasExplicitWeather
      ? this.currentWeather
      : getDefaultWeatherForPreset(safePreset);

    return this.applyPresetAndWeather(safePreset, nextWeather, Boolean(instant));
  }

  public setWeather(weather: WeatherPreset, instant?: boolean): LightingState {
    const safeWeather: WeatherPreset =
      weather in WEATHER_PHYSICAL_PROFILES ? weather : 'partly-cloudy';
    this.hasExplicitWeather = true;
    return this.applyPresetAndWeather(this.currentPreset, safeWeather, Boolean(instant));
  }

  public getWeather(): WeatherPreset {
    return this.currentWeather;
  }

  public getPreset(): TimeOfDayPreset {
    return this.currentPreset;
  }

  /**
   * Adjusts primary sky dome volumetric cloud raymarch step budget:
   * 16 steps on PC desktop (GTX 1650 / PS5-AAA) vs 8 steps on Meta Quest 3S Mobile VR.
   * PMREM environment cubemap baking stays locked at fast 6 steps (< 2ms).
   */
  public setCloudQuality(highQuality: boolean): void {
    this.cloudUniforms.uCloudSteps.value = highQuality
      ? CLOUD_DEFAULT_STEPS_PC
      : CLOUD_DEFAULT_STEPS_VR;
  }

  /**
   * Drives the 4th directional storm lightning light, hemisphere sky flash boost,
   * upper atmospheric dome scatter flash, and internal volumetric cloud illumination
   * in exact lockstep with WeatherAndVfxSystem's procedural 3D lightning bolt.
   */
  public setLightningFlash(intensity: number, direction?: THREE.Vector3): void {
    const safeFlash = Number.isFinite(intensity) ? clamp01(intensity) : 0;
    this.lightningFlash = safeFlash;

    if (
      direction &&
      Number.isFinite(direction.x) &&
      Number.isFinite(direction.y) &&
      Number.isFinite(direction.z)
    ) {
      const lenSq = direction.lengthSq();
      if (lenSq > 1e-6) {
        this._lightningDir.copy(direction).divideScalar(Math.sqrt(lenSq));
      }
    }

    this.cloudUniforms.uLightningFlash.value = safeFlash;
    this.cloudUniforms.uLightningDir.value.copy(this._lightningDir);
    this.lightingState.lightningFlash = safeFlash;
    this._stateLightningDir.copy(this._lightningDir);

    this.applyLightningToRig();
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
   * with smooth visibility falloff scaled by live cloud/weather `sunVisibility` (0..1)
   * for real-time Volumetric Manhattanhenge God-Rays. Zero per-frame allocations.
   */
  public projectSunToScreen(
    camera: THREE.Camera,
    out: { x: number; y: number; visible: number }
  ): void {
    const sunDiskStrength = this.sharedUniforms.uSunDiskStrength.value;
    const sunVis = this.lightingState.sunVisibility ?? sunDiskStrength;
    if (sunDiskStrength <= 0.001 || sunVis <= 0.001) {
      out.x = 0.5;
      out.y = 0.5;
      out.visible = 0;
      return;
    }

    camera.updateWorldMatrix(true, false);
    this._projViewMatrix.copy(camera.matrixWorld).invert();
    this._projViewDir.copy(this._lightDir).transformDirection(this._projViewMatrix);

    const forwardDot = -this._projViewDir.z;
    if (!Number.isFinite(forwardDot) || forwardDot <= 0.02) {
      out.x = 0.5;
      out.y = 0.5;
      out.visible = 0;
      return;
    }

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

    const facingFade = smoothstep(0.08, 0.38, forwardDot);
    const offX = u < 0 ? -u : u > 1 ? u - 1 : 0;
    const offY = v < 0 ? -v : v > 1 ? v - 1 : 0;
    const offDist = Math.hypot(offX, offY);
    const edgeFade = 1 - smoothstep(0.0, 0.55, offDist);
    const elevFade = smoothstep(-0.02, 0.06, this._lightDir.y);

    out.x = Math.max(-1.0, Math.min(2.0, u));
    out.y = Math.max(-1.0, Math.min(2.0, v));
    out.visible = clamp01(facingFade * edgeFade * elevFade * sunVis);
  }

  public update(playerPos: THREE.Vector3, dt: number): void {
    // Guard against huge dt spikes (e.g., background tab resume)
    const safeDt = dt > 0 ? (dt < 0.1 ? dt : 0.1) : 0;
    this.elapsedTime += safeDt;
    this.hasUpdatedOnce = true;
    this._lastPlayerPos.copy(playerPos);

    // 1. Advance Silky-Smooth 1.3s Time-of-Day / Weather Transition
    if (this.transitionActive) {
      this.transitionElapsed += safeDt;
      const rawT = clamp01(this.transitionElapsed / TRANSITION_DURATION_SEC);
      const easedT = rawT * rawT * (3 - 2 * rawT);

      if (rawT >= 1.0) {
        copyAtmosphereState(this.toState, this.curState);
        this.transitionActive = false;
      } else {
        this.interpolateAtmosphereStates(this.fromState, this.toState, easedT, this.curState);
      }

      this.applyAtmosphereStateToScene(this.curState);
    }

    // 2. Throttled Zero-Stall PMREM Environment Re-Bake after Transition Completes
    if (
      !this.transitionActive &&
      this.pendingEnvBake &&
      (this.lastEnvBakeTime < 0 ||
        this.elapsedTime - this.lastEnvBakeTime >= MIN_ENV_BAKE_INTERVAL_SEC)
    ) {
      this.bakeEnvironmentMap(this.curState.environmentIntensity);
      this.pendingEnvBake = false;
      this.lastEnvBakeTime = this.elapsedTime;
    }

    // 3. Incrementally Integrate Synchronized World Cloud Drift (C1-smooth across weather changes)
    const windSpeedUV = this.curState.cloudWindSpeed;
    const cloudOffset = this.cloudUniforms.uCloudWindOffset.value;
    cloudOffset.x += windSpeedUV.x * safeDt;
    cloudOffset.y += windSpeedUV.y * safeDt;
    this._stateCloudWindOffset.copy(cloudOffset);

    // 4. Update Live 3D NYC Synoptic Wind Gust Vector Aligned with Overhead Cloud Drift
    this.updateLiveWindVelocity(this.curState);

    // 5. Animate Sky Uniforms, Altitude & Keep 26000m Sky Dome Centered on Player XZ
    this.sharedUniforms.uTime.value = this.elapsedTime;
    this.sharedUniforms.uPlayerXZ.value.set(playerPos.x, playerPos.z);
    this.sharedUniforms.uCamAltKm.value = Math.max(0.0, playerPos.y * 0.001);
    this.skyDome.position.set(playerPos.x, 0, playerPos.z);

    // 6. Live CPU Cloud-Sun Occlusion Breathing & Dynamic God-Ray Visibility
    const rawCloudOcc = sampleCpuCloudSunOcclusion(
      playerPos.x,
      playerPos.z,
      this._lightDir,
      cloudOffset,
      this.curState.cloudCoverage,
      this.curState.cloudDensity
    );
    const occDamp = 1.0 - Math.exp(-safeDt * 2.2);
    this.smoothedCloudOcclusion += (rawCloudOcc - this.smoothedCloudOcclusion) * occDamp;
    this.updateLiveSunBreathing();

    // 7. Re-Apply Active Lightning Rig Modulation (zero lag regardless of update ordering)
    this.applyLightningToRig();

    // 8. Snap Orthographic Shadow Camera in Light-Space Texel Increments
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
    this.scene.remove(this.lightningLight);
    this.scene.remove(this.lightningLight.target);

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
  // Internal State Resolution, Smooth Interpolation & Zero-Allocation Helpers
  // -------------------------------------------------------------------------

  private applyPresetAndWeather(
    preset: TimeOfDayPreset,
    weather: WeatherPreset,
    instant: boolean
  ): LightingState {
    const unchanged =
      preset === this.currentPreset &&
      weather === this.currentWeather &&
      !this.transitionActive;

    // Avoid redundant double PMREM bake when bootstrap immediately re-calls setPreset('golden-hour')
    if (unchanged && !instant && !this.hasUpdatedOnce) {
      return this.lightingState;
    }

    this.currentPreset = preset;
    this.currentWeather = weather;
    this.lightingState.preset = preset;
    this.lightingState.weather = weather;

    this.resolveAtmosphereInto(preset, weather, this.toState);

    // On instant switch OR explicit same-state refresh after context recovery, snap & bake immediately
    if (instant || unchanged) {
      copyAtmosphereState(this.toState, this.fromState);
      copyAtmosphereState(this.toState, this.curState);
      this.transitionActive = false;
      this.transitionElapsed = TRANSITION_DURATION_SEC;
      this.pendingEnvBake = false;

      // Initialize smoothed cloud occlusion immediately at current position so there is no startup pop
      this.smoothedCloudOcclusion = sampleCpuCloudSunOcclusion(
        this._lastPlayerPos.x,
        this._lastPlayerPos.z,
        this.curState.sunDirection,
        this.cloudUniforms.uCloudWindOffset.value,
        this.curState.cloudCoverage,
        this.curState.cloudDensity
      );

      this.applyAtmosphereStateToScene(this.curState);
      this.updateLiveSunBreathing();
      this.applyLightningToRig();
      this.updateShadowFrustum(this._lastPlayerPos);
      this.bakeEnvironmentMap(this.curState.environmentIntensity);
      this.lastEnvBakeTime = this.elapsedTime;
      return this.lightingState;
    }

    // Begin smooth 1.3s animated lighting & weather transition from live interpolated snapshot
    copyAtmosphereState(this.curState, this.fromState);
    this.transitionElapsed = 0;
    this.transitionActive = true;
    this.pendingEnvBake = true;

    return this.lightingState;
  }

  private resolveAtmosphereInto(
    preset: TimeOfDayPreset,
    weather: WeatherPreset,
    out: ResolvedAtmosphereState
  ): void {
    const timeCfg = TIME_BASE_CONFIGS[preset];
    const weatherCfg = WEATHER_PHYSICAL_PROFILES[weather];
    const pal = TIME_WEATHER_PALETTES[preset][weather];
    const cloud = resolveCloudParams(preset, weather);

    out.sunDirection
      .set(timeCfg.sunDirection[0], timeCfg.sunDirection[1], timeCfg.sunDirection[2])
      .normalize();
    out.sunColor.setHex(pal.sunColor);
    out.sunIntensity = pal.sunIntensity;
    out.ambientColor.setHex(pal.ambientColor);
    out.hemiSkyColor.setHex(pal.hemiSkyColor);
    out.hemiGroundColor.setHex(pal.hemiGroundColor);
    out.hemiIntensity = pal.hemiIntensity;

    out.cityBounceDir
      .set(timeCfg.cityBounceDir[0], timeCfg.cityBounceDir[1], timeCfg.cityBounceDir[2])
      .normalize();
    out.cityBounceColor.setHex(timeCfg.cityBounceColor);
    if (weather === 'overcast' || weather === 'rain' || weather === 'thunderstorm' || weather === 'fog' || weather === 'snow') {
      // Blend opposite-facade bounce gently toward ambient sky hue during heavy weather
      out.cityBounceColor.lerp(out.hemiSkyColor, weather === 'snow' ? 0.58 : 0.45);
    }
    out.cityBounceIntensity = timeCfg.cityBounceIntensity * weatherCfg.cityBounceMul;

    out.fogColor.setHex(pal.horizonColor);
    out.fogDensity = pal.fogDensity;
    out.fogHeightDensity =
      weather === 'clear' || weather === 'partly-cloudy'
        ? Math.max(weatherCfg.fogHeightDensity, timeCfg.baseFogHeightDensity * (weather === 'clear' ? 0.65 : 1.0))
        : weatherCfg.fogHeightDensity;

    out.wetness =
      weatherCfg.wetnessOverride >= 0
        ? weather === 'rain' && preset === 'neon-rain-night'
          ? 0.95
          : weatherCfg.wetnessOverride
        : clamp01(timeCfg.baseWetness * weatherCfg.wetnessScale);
    out.snowCover = weatherCfg.snowCover;
    out.rainIntensity =
      weather === 'rain' && preset === 'neon-rain-night'
        ? 0.88
        : weatherCfg.rainIntensity;
    out.snowIntensity = weatherCfg.snowIntensity;
    out.windBaseSpeed = weatherCfg.windBaseSpeed;
    out.nightEmissive = pal.nightEmissive;
    out.exposure = pal.exposure;
    out.environmentIntensity = pal.environmentIntensity;

    const sunDiskStrength = clamp01(timeCfg.baseSunDiskStrength * weatherCfg.sunDiskMul);
    out.sunDiskStrength = sunDiskStrength;
    out.sunDiskVisibility = sunDiskStrength;
    out.moonStrength = clamp01(timeCfg.baseMoonStrength * weatherCfg.moonMul);
    out.starIntensity = clamp01(timeCfg.baseStarIntensity * weatherCfg.starMul);

    out.zenithColor.setHex(pal.zenithColor);
    out.midSkyColor.setHex(pal.midSkyColor);
    out.horizonColor.setHex(pal.horizonColor);
    out.antiSolarColor.setHex(timeCfg.antiSolarColor);
    if (weatherCfg.antiSolarMul < 0.99) {
      out.antiSolarColor.lerp(out.horizonColor, 1.0 - weatherCfg.antiSolarMul);
    }
    out.sunScatterColor.setHex(timeCfg.sunScatterColor);
    if (weather === 'overcast' || weather === 'rain' || weather === 'thunderstorm' || weather === 'fog' || weather === 'snow') {
      out.sunScatterColor.lerp(out.horizonColor, 0.55);
    }
    out.sunDiskColor.setHex(timeCfg.sunDiskColor);
    out.groundBounceColor.setHex(pal.groundBounceColor ?? timeCfg.groundBounceColor);
    out.urbanGlowColor.setHex(timeCfg.urbanGlowColor);
    out.urbanGlowAccentColor.setHex(timeCfg.urbanGlowAccentColor);
    out.urbanGlowStrength = timeCfg.urbanGlowStrength * weatherCfg.urbanGlowMul;
    out.urbanGlowFalloff = timeCfg.urbanGlowFalloff;
    out.rayleighStrength = timeCfg.rayleighStrength * weatherCfg.rayleighMul;
    out.ozoneStrength = timeCfg.ozoneStrength * weatherCfg.ozoneMul;
    out.mieStrength = timeCfg.mieStrength * weatherCfg.mieMul;
    out.mieG = weatherCfg.mieGOverride > 0 ? weatherCfg.mieGOverride : timeCfg.mieG;
    out.overcastLum = weatherCfg.overcastLum;

    out.cloudCoverage = cloud.coverage;
    out.cloudDensity = cloud.density;
    out.cloudAnvil = cloud.anvilFactor;
    out.cloudBaseKm = cloud.baseAltitudeKm;
    out.cloudTopKm = cloud.topAltitudeKm;
    out.cloudCirrusStrength = cloud.cirrusStrength;
    out.cloudDetailErosion = cloud.detailErosion;
    out.cloudSilverLining = cloud.silverLiningStrength;
    out.cloudShadowStrength = cloud.cloudShadowStrength;
    out.cloudWindSpeed.set(cloud.windSpeed[0], cloud.windSpeed[1]);
    out.cloudLitColor.setHex(cloud.litColor);
    out.cloudShadowColor.setHex(cloud.shadowColor);
    out.cloudUnderGlowColor.setHex(cloud.underGlowColor);
    out.cloudUnderGlowStrength = cloud.underGlowStrength;
  }

  private slerpSkyDirection(
    a: THREE.Vector3,
    b: THREE.Vector3,
    t: number,
    out: THREE.Vector3
  ): void {
    const dot = Math.max(-1, Math.min(1, a.dot(b)));
    if (dot > 0.9995) {
      out.copy(a).lerp(b, t).normalize();
      return;
    }

    // Opposite-horizon transitions (e.g. Golden Hour west <-> Dawn east): arc gracefully through upper sky
    if (dot < -0.82) {
      this._slerpMid.copy(a).add(b);
      this._slerpMid.y = Math.max(this._slerpMid.y, 0) + 0.92;
      if (this._slerpMid.lengthSq() < 1e-6) {
        this._slerpMid.set(0, 1, 0);
      } else {
        this._slerpMid.normalize();
      }
      this._slerpA.copy(a).lerp(this._slerpMid, t).normalize();
      this._slerpB.copy(this._slerpMid).lerp(b, t).normalize();
      out.copy(this._slerpA).lerp(this._slerpB, t);
      if (out.lengthSq() > 1e-6) {
        out.normalize();
      } else {
        out.set(0, 1, 0);
      }
      return;
    }

    const omega = Math.acos(dot);
    const sinOmega = Math.sin(omega);
    if (sinOmega <= 1e-5) {
      out.copy(a).lerp(b, t).normalize();
      return;
    }
    const wA = Math.sin((1 - t) * omega) / sinOmega;
    const wB = Math.sin(t * omega) / sinOmega;
    out
      .set(a.x * wA + b.x * wB, a.y * wA + b.y * wB, a.z * wA + b.z * wB)
      .normalize();
  }

  private interpolateAtmosphereStates(
    a: ResolvedAtmosphereState,
    b: ResolvedAtmosphereState,
    t: number,
    out: ResolvedAtmosphereState
  ): void {
    this.slerpSkyDirection(a.sunDirection, b.sunDirection, t, out.sunDirection);
    out.sunColor.copy(a.sunColor).lerp(b.sunColor, t);
    out.sunIntensity = lerpNum(a.sunIntensity, b.sunIntensity, t);
    out.ambientColor.copy(a.ambientColor).lerp(b.ambientColor, t);
    out.hemiSkyColor.copy(a.hemiSkyColor).lerp(b.hemiSkyColor, t);
    out.hemiGroundColor.copy(a.hemiGroundColor).lerp(b.hemiGroundColor, t);
    out.hemiIntensity = lerpNum(a.hemiIntensity, b.hemiIntensity, t);

    this.slerpSkyDirection(a.cityBounceDir, b.cityBounceDir, t, out.cityBounceDir);
    out.cityBounceColor.copy(a.cityBounceColor).lerp(b.cityBounceColor, t);
    out.cityBounceIntensity = lerpNum(a.cityBounceIntensity, b.cityBounceIntensity, t);

    out.fogColor.copy(a.fogColor).lerp(b.fogColor, t);
    out.fogDensity = lerpNum(a.fogDensity, b.fogDensity, t);
    out.fogHeightDensity = lerpNum(a.fogHeightDensity, b.fogHeightDensity, t);
    out.wetness = lerpNum(a.wetness, b.wetness, t);
    out.snowCover = lerpNum(a.snowCover, b.snowCover, t);
    out.rainIntensity = lerpNum(a.rainIntensity, b.rainIntensity, t);
    out.snowIntensity = lerpNum(a.snowIntensity, b.snowIntensity, t);
    out.windBaseSpeed = lerpNum(a.windBaseSpeed, b.windBaseSpeed, t);
    out.nightEmissive = lerpNum(a.nightEmissive, b.nightEmissive, t);
    out.exposure = lerpNum(a.exposure, b.exposure, t);
    out.environmentIntensity = lerpNum(a.environmentIntensity, b.environmentIntensity, t);
    out.sunDiskVisibility = lerpNum(a.sunDiskVisibility, b.sunDiskVisibility, t);

    out.zenithColor.copy(a.zenithColor).lerp(b.zenithColor, t);
    out.midSkyColor.copy(a.midSkyColor).lerp(b.midSkyColor, t);
    out.horizonColor.copy(a.horizonColor).lerp(b.horizonColor, t);
    out.antiSolarColor.copy(a.antiSolarColor).lerp(b.antiSolarColor, t);
    out.sunScatterColor.copy(a.sunScatterColor).lerp(b.sunScatterColor, t);
    out.sunDiskColor.copy(a.sunDiskColor).lerp(b.sunDiskColor, t);
    out.groundBounceColor.copy(a.groundBounceColor).lerp(b.groundBounceColor, t);
    out.urbanGlowColor.copy(a.urbanGlowColor).lerp(b.urbanGlowColor, t);
    out.urbanGlowAccentColor.copy(a.urbanGlowAccentColor).lerp(b.urbanGlowAccentColor, t);
    out.urbanGlowStrength = lerpNum(a.urbanGlowStrength, b.urbanGlowStrength, t);
    out.urbanGlowFalloff = lerpNum(a.urbanGlowFalloff, b.urbanGlowFalloff, t);
    out.rayleighStrength = lerpNum(a.rayleighStrength, b.rayleighStrength, t);
    out.ozoneStrength = lerpNum(a.ozoneStrength, b.ozoneStrength, t);
    out.mieStrength = lerpNum(a.mieStrength, b.mieStrength, t);
    out.mieG = lerpNum(a.mieG, b.mieG, t);
    out.sunDiskStrength = lerpNum(a.sunDiskStrength, b.sunDiskStrength, t);
    out.moonStrength = lerpNum(a.moonStrength, b.moonStrength, t);
    out.starIntensity = lerpNum(a.starIntensity, b.starIntensity, t);
    out.overcastLum = lerpNum(a.overcastLum, b.overcastLum, t);

    out.cloudCoverage = lerpNum(a.cloudCoverage, b.cloudCoverage, t);
    out.cloudDensity = lerpNum(a.cloudDensity, b.cloudDensity, t);
    out.cloudAnvil = lerpNum(a.cloudAnvil, b.cloudAnvil, t);
    out.cloudBaseKm = lerpNum(a.cloudBaseKm, b.cloudBaseKm, t);
    out.cloudTopKm = lerpNum(a.cloudTopKm, b.cloudTopKm, t);
    out.cloudCirrusStrength = lerpNum(a.cloudCirrusStrength, b.cloudCirrusStrength, t);
    out.cloudDetailErosion = lerpNum(a.cloudDetailErosion, b.cloudDetailErosion, t);
    out.cloudSilverLining = lerpNum(a.cloudSilverLining, b.cloudSilverLining, t);
    out.cloudShadowStrength = lerpNum(a.cloudShadowStrength, b.cloudShadowStrength, t);
    out.cloudWindSpeed.set(
      lerpNum(a.cloudWindSpeed.x, b.cloudWindSpeed.x, t),
      lerpNum(a.cloudWindSpeed.y, b.cloudWindSpeed.y, t)
    );
    out.cloudLitColor.copy(a.cloudLitColor).lerp(b.cloudLitColor, t);
    out.cloudShadowColor.copy(a.cloudShadowColor).lerp(b.cloudShadowColor, t);
    out.cloudUnderGlowColor.copy(a.cloudUnderGlowColor).lerp(b.cloudUnderGlowColor, t);
    out.cloudUnderGlowStrength = lerpNum(a.cloudUnderGlowStrength, b.cloudUnderGlowStrength, t);
  }

  private applyAtmosphereStateToScene(state: ResolvedAtmosphereState): void {
    // 1. Update Sun / Moon Direction & Orthonormal Light-Space Basis for Texel Snapping
    this._lightDir.copy(state.sunDirection);
    if (this._lightDir.lengthSq() > 1e-6) {
      this._lightDir.normalize();
    } else {
      this._lightDir.set(0, 1, 0);
    }
    this.rebuildLightBasis();

    // 2. Populate EVERY Field of LightingState In-Place (Zero Allocations)
    this.lightingState.preset = this.currentPreset;
    this.lightingState.weather = this.currentWeather;
    this.lightingState.sunDirection.copy(this._lightDir);
    this.lightingState.sunColor.copy(state.sunColor);
    this.lightingState.sunIntensity = state.sunIntensity;
    this.lightingState.ambientColor.copy(state.ambientColor);
    this._stateHemiGroundColor.copy(state.hemiGroundColor);
    this.lightingState.fogColor.copy(state.fogColor);
    this.lightingState.fogDensity = state.fogDensity;
    this.lightingState.fogHeightDensity = state.fogHeightDensity;
    this.lightingState.wetness = state.wetness;
    this.lightingState.snowCover = state.snowCover;
    this.lightingState.rainIntensity = state.rainIntensity;
    this.lightingState.snowIntensity = state.snowIntensity;
    this.lightingState.cloudCoverage = state.cloudCoverage;
    this.lightingState.cloudDensity = state.cloudDensity;
    this.lightingState.cloudShadowStrength = state.cloudShadowStrength;
    this._stateCloudWindOffset.copy(this.cloudUniforms.uCloudWindOffset.value);
    this.lightingState.lightningFlash = this.lightningFlash;
    this._stateLightningDir.copy(this._lightningDir);
    this.lightingState.exposure = state.exposure;
    this.lightingState.nightEmissive = state.nightEmissive;
    this.updateLiveWindVelocity(state);

    // 3. Update Three.js Lights, Fog, Exposure & Continuous Environment Intensity
    this.sunLight.color.copy(state.sunColor);
    this.sunLight.intensity = state.sunIntensity;

    this.hemiLight.color.copy(state.hemiSkyColor);
    this.hemiLight.groundColor.copy(state.hemiGroundColor);
    this.hemiLight.intensity = state.hemiIntensity;

    this.cityBounceLight.color.copy(state.cityBounceColor);
    this.cityBounceLight.intensity = state.cityBounceIntensity;
    this.cityBounceLight.position.copy(state.cityBounceDir).multiplyScalar(120);

    this.fog.color.copy(state.fogColor);
    this.fog.density = state.fogDensity;
    this.scene.fog = this.fog;

    this.scene.environmentIntensity = state.environmentIntensity;
    this.renderer.toneMappingExposure = state.exposure;

    // 4. Update Atmospheric Sky Dome Uniforms
    const u = this.sharedUniforms;
    u.uSunDir.value.copy(this._lightDir);
    u.uZenithColor.value.copy(state.zenithColor);
    u.uMidSkyColor.value.copy(state.midSkyColor);
    u.uHorizonColor.value.copy(state.horizonColor);
    u.uAntiSolarColor.value.copy(state.antiSolarColor);
    u.uSunScatterColor.value.copy(state.sunScatterColor);
    u.uSunDiskColor.value.copy(state.sunDiskColor);
    u.uGroundBounceColor.value.copy(state.groundBounceColor);
    u.uUrbanGlowColor.value.copy(state.urbanGlowColor);
    u.uUrbanGlowAccentColor.value.copy(state.urbanGlowAccentColor);
    u.uUrbanGlowStrength.value = state.urbanGlowStrength;
    u.uUrbanGlowFalloff.value = state.urbanGlowFalloff;
    u.uRayleighStrength.value = state.rayleighStrength;
    u.uOzoneStrength.value = state.ozoneStrength;
    u.uMieStrength.value = state.mieStrength;
    u.uMieG.value = state.mieG;
    u.uSunDiskStrength.value = state.sunDiskStrength;
    u.uMoonStrength.value = state.moonStrength;
    u.uStarIntensity.value = state.starIntensity;
    u.uOvercastLum.value = state.overcastLum;

    // 5. Update True 3D Volumetric Cloud Uniforms In-Place
    const cu = this.cloudUniforms;
    cu.uCloudCoverage.value = state.cloudCoverage;
    cu.uCloudDensity.value = state.cloudDensity;
    cu.uCloudAnvil.value = state.cloudAnvil;
    cu.uCloudBaseKm.value = state.cloudBaseKm;
    cu.uCloudTopKm.value = state.cloudTopKm;
    cu.uCloudCirrusStrength.value = state.cloudCirrusStrength;
    cu.uCloudDetailErosion.value = state.cloudDetailErosion;
    cu.uCloudSilverLining.value = state.cloudSilverLining;
    cu.uCloudShadowStrength.value = state.cloudShadowStrength;
    cu.uCloudWindSpeed.value.copy(state.cloudWindSpeed);
    cu.uCloudLitColor.value.copy(state.cloudLitColor);
    cu.uCloudShadowColor.value.copy(state.cloudShadowColor);
    cu.uCloudUnderGlowColor.value.copy(state.cloudUnderGlowColor);
    cu.uCloudUnderGlowStrength.value = state.cloudUnderGlowStrength;
  }

  private updateLiveWindVelocity(state: ResolvedAtmosphereState): void {
    const windSpeedUV = state.cloudWindSpeed;
    const wsLen = Math.hypot(windSpeedUV.x, windSpeedUV.y);
    const windDirX = wsLen > 1e-6 ? windSpeedUV.x / wsLen : 0.92;
    const windDirZ = wsLen > 1e-6 ? windSpeedUV.y / wsLen : 0.39;
    const gustWave =
      1.0 +
      Math.sin(this.elapsedTime * 0.48) * 0.12 +
      Math.cos(this.elapsedTime * 0.21 + 1.4) * 0.08;
    const liveWindSpd = state.windBaseSpeed * gustWave;
    const crossGust = Math.sin(this.elapsedTime * 0.31 + 0.7) * liveWindSpd * 0.14;
    this._stateWindVelocity.set(
      windDirX * liveWindSpd - windDirZ * crossGust,
      0.0,
      windDirZ * liveWindSpd + windDirX * crossGust
    );
  }

  private updateLiveSunBreathing(): void {
    const state = this.curState;
    const occ = clamp01(this.smoothedCloudOcclusion);

    // Gentle cloud-occlusion sun breathing strictly within [0.78..1.05]
    const rawBreath = 1.05 - occ * 0.27;
    const breathWeight = clamp01(state.cloudShadowStrength * 1.35 + 0.22);
    const sunBreathMul = lerpNum(1.0, rawBreath, breathWeight);
    const liveSunIntensity = state.sunIntensity * sunBreathMul;

    this.sunLight.intensity = liveSunIntensity;
    this.lightingState.sunIntensity = liveSunIntensity;

    // Live sun disk visibility scales god-rays: blazing through gaps, dimmed under overcast/fog
    this.lightingState.sunVisibility = clamp01(state.sunDiskVisibility * (1.0 - occ * 0.62));
  }

  private applyLightningToRig(): void {
    const flash = this.lightningFlash;
    if (flash > 0.001) {
      // Electric blue-white bolt directional blast across Manhattan facades & wet street puddles
      this._tmpColor
        .copy(this._lightningBaseColor)
        .lerp(this._lightningCoreColor, clamp01(flash * 1.15));
      this.lightningLight.color.copy(this._tmpColor);
      this.lightningLight.intensity = flash * MAX_LIGHTNING_LIGHT_INTENSITY;

      const boltY = Math.max(this._lightningDir.y, 0.24);
      this.lightningLight.position.set(
        this._lightningDir.x * 320,
        boltY * 320,
        this._lightningDir.z * 320
      );
      this.lightningLight.target.position.set(0, 0, 0);
      this.lightningLight.updateMatrixWorld();

      // Brief immersive atmospheric hemisphere sky flash boost during strike
      this.hemiLight.color
        .copy(this.curState.hemiSkyColor)
        .lerp(this._lightningSkyTint, clamp01(flash * 0.68));
      this.hemiLight.intensity =
        this.curState.hemiIntensity + flash * (1.2 + this.curState.nightEmissive * 0.65);
    } else {
      this.lightningLight.intensity = 0;
      this.hemiLight.color.copy(this.curState.hemiSkyColor);
      this.hemiLight.intensity = this.curState.hemiIntensity;
    }
  }

  private rebuildLightBasis(): void {
    // Match Three.js DirectionalLight shadow camera lookAt basis:
    // +Z_light = sunDir (target -> light), +X_light = cross(up, +Z_light), +Y_light = cross(+Z_light, +X_light)
    const upRef = Math.abs(this._lightDir.y) > 0.985 ? this._altUp : this._worldUp;
    this._lightRight.crossVectors(upRef, this._lightDir).normalize();
    this._lightUp.crossVectors(this._lightDir, this._lightRight).normalize();
  }

  private updateShadowFrustum(focusPos: THREE.Vector3): void {
    if (!this.shadowsEnabled) {
      this.sunLight.target.position.set(0, 0, 0);
      this.sunLight.position.copy(this._lightDir).multiplyScalar(SHADOW_LIGHT_DISTANCE);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.updateMatrixWorld();
      return;
    }

    const texel = this.shadowTexelWorldSize;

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

    // Never permanently bake a transient thunderstorm flash into static PMREM reflections
    const savedFlash = this.cloudUniforms.uLightningFlash.value;
    this.cloudUniforms.uLightningFlash.value = 0;

    const nextTarget = this.pmremGenerator.fromScene(
      this.pmremScene,
      0.012,
      0.1,
      PMREM_SPHERE_RADIUS * 2,
      { size: 256 }
    );

    this.cloudUniforms.uLightningFlash.value = savedFlash;

    this.envRenderTarget = nextTarget;
    this.scene.environment = nextTarget.texture;
    this.scene.environmentIntensity = environmentIntensity;

    if (prevTarget) {
      prevTarget.dispose();
    }
  }
}
