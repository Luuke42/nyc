import * as THREE from 'three';
import type { LightingState } from '../types';
import { latLonToXZ } from '../world/worldCoords';

// ---------------------------------------------------------------------------
// Constants & Capacities
// ---------------------------------------------------------------------------

const ACTIVE_STEAM_COLUMNS = 24;
const PUFFS_PER_STEAM_COLUMN = 18;
const TOTAL_STEAM_PUFFS = ACTIVE_STEAM_COLUMNS * PUFFS_PER_STEAM_COLUMN;

const RAIN_PARTICLE_COUNT = 2500;
const RAIN_BOX_SIZE = 58.0;
const RAIN_CURTAIN_COUNT = 32;
const RAIN_CURTAIN_BOX_XZ = 170.0;
const RAIN_CURTAIN_BOX_Y = 110.0;
const RAIN_SPLASH_RING_COUNT = 48;

const MAX_LIGHTNING_SEGMENTS = 144;

const SNOW_PARTICLE_COUNT = 2200;
const SNOW_BOX_SIZE = 52.0;

const MIST_SHEET_COUNT = 48;
const MIST_BOX_XZ = 320.0;

const WIND_RIBBON_COUNT = 64;
const DIVE_CONE_COUNT = 6;
const WIND_SPEED_THRESHOLD = 26.0;

const PUFF_POOL_SIZE = 320;
const STREAK_POOL_SIZE = 224;

const PIGEON_COUNT = 60;
const PIGEON_FLOCK_COUNT = 5;
const PIGEONS_PER_FLOCK = PIGEON_COUNT / PIGEON_FLOCK_COUNT;
const PIGEON_SCATTER_RADIUS = 25.0;
const PIGEON_SCATTER_RADIUS_SQ = PIGEON_SCATTER_RADIUS * PIGEON_SCATTER_RADIUS;

// ---------------------------------------------------------------------------
// Authentic Manhattan Con Edison Street Steam Intersection Catalog
// ---------------------------------------------------------------------------

interface SteamIntersectionDef {
  readonly lat: number;
  readonly lon: number;
  readonly baseY: number;
  readonly heightM: number;
  readonly intensity: number;
  readonly neonR: number;
  readonly neonG: number;
  readonly neonB: number;
}

/**
 * Curated real Manhattan Midtown, Theater District, Hudson Yards, Flatiron,
 * SoHo, Civic Center, Financial District & Central Park South steam vents.
 * Projected to exact 1:1 tangent-plane coordinates via latLonToXZ().
 */
const MANHATTAN_STEAM_CATALOG: readonly SteamIntersectionDef[] = [
  // Times Square & Theater District (vivid neon night bounce)
  { lat: 40.7559, lon: -73.9869, baseY: 11.5, heightM: 25.0, intensity: 1.15, neonR: 1.0, neonG: 0.38, neonB: 0.78 },
  { lat: 40.7578, lon: -73.9857, baseY: 12.0, heightM: 26.5, intensity: 1.2, neonR: 0.28, neonG: 0.88, neonB: 1.0 },
  { lat: 40.7591, lon: -73.9849, baseY: 12.5, heightM: 24.0, intensity: 1.1, neonR: 1.0, neonG: 0.72, neonB: 0.22 },
  { lat: 40.7584, lon: -73.9892, baseY: 11.5, heightM: 22.0, intensity: 1.0, neonR: 0.95, neonG: 0.34, neonB: 0.56 },
  { lat: 40.7554, lon: -73.9835, baseY: 12.5, heightM: 23.5, intensity: 1.05, neonR: 0.36, neonG: 0.78, neonB: 1.0 },
  { lat: 40.7562, lon: -73.987, baseY: 11.8, heightM: 25.5, intensity: 1.15, neonR: 1.0, neonG: 0.48, neonB: 0.22 },

  // Midtown Core — Empire State, Herald Square, 5th Ave, Bryant Park, Grand Central, Chrysler
  { lat: 40.7484, lon: -73.9846, baseY: 11.5, heightM: 27.0, intensity: 1.15, neonR: 1.0, neonG: 0.68, neonB: 0.32 },
  { lat: 40.7498, lon: -73.9878, baseY: 11.2, heightM: 24.5, intensity: 1.1, neonR: 1.0, neonG: 0.58, neonB: 0.28 },
  { lat: 40.7509, lon: -73.9828, baseY: 12.2, heightM: 23.0, intensity: 1.0, neonR: 1.0, neonG: 0.72, neonB: 0.36 },
  { lat: 40.7536, lon: -73.9808, baseY: 13.0, heightM: 26.0, intensity: 1.1, neonR: 1.0, neonG: 0.76, neonB: 0.42 },
  { lat: 40.7521, lon: -73.9776, baseY: 13.0, heightM: 28.0, intensity: 1.2, neonR: 1.0, neonG: 0.74, neonB: 0.38 },
  { lat: 40.7513, lon: -73.9756, baseY: 12.2, heightM: 25.0, intensity: 1.1, neonR: 0.96, neonG: 0.72, neonB: 0.4 },
  { lat: 40.7547, lon: -73.9776, baseY: 13.5, heightM: 24.0, intensity: 1.0, neonR: 1.0, neonG: 0.7, neonB: 0.35 },
  { lat: 40.7547, lon: -73.9757, baseY: 13.5, heightM: 26.0, intensity: 1.1, neonR: 0.85, neonG: 0.78, neonB: 0.58 },
  { lat: 40.758, lon: -73.9776, baseY: 14.0, heightM: 25.5, intensity: 1.12, neonR: 1.0, neonG: 0.78, neonB: 0.44 },
  { lat: 40.7599, lon: -73.9802, baseY: 14.0, heightM: 24.5, intensity: 1.1, neonR: 1.0, neonG: 0.44, neonB: 0.36 },
  { lat: 40.7579, lon: -73.9734, baseY: 13.5, heightM: 23.0, intensity: 0.98, neonR: 1.0, neonG: 0.72, neonB: 0.38 },
  { lat: 40.7604, lon: -73.9758, baseY: 14.5, heightM: 24.0, intensity: 1.02, neonR: 0.95, neonG: 0.74, neonB: 0.45 },
  { lat: 40.7625, lon: -73.9784, baseY: 14.5, heightM: 23.0, intensity: 0.95, neonR: 0.72, neonG: 0.82, neonB: 1.0 },
  { lat: 40.763, lon: -73.9739, baseY: 15.0, heightM: 25.0, intensity: 1.05, neonR: 1.0, neonG: 0.76, neonB: 0.44 },
  { lat: 40.7623, lon: -73.9722, baseY: 14.5, heightM: 22.5, intensity: 0.95, neonR: 1.0, neonG: 0.72, neonB: 0.4 },
  { lat: 40.7654, lon: -73.9799, baseY: 15.0, heightM: 23.5, intensity: 1.0, neonR: 1.0, neonG: 0.68, neonB: 0.36 },
  { lat: 40.7583, lon: -73.9702, baseY: 12.5, heightM: 22.0, intensity: 0.95, neonR: 1.0, neonG: 0.68, neonB: 0.34 },
  { lat: 40.7506, lon: -73.9739, baseY: 11.5, heightM: 23.5, intensity: 1.0, neonR: 1.0, neonG: 0.64, neonB: 0.3 },

  // Hudson Yards & Midtown West
  { lat: 40.754, lon: -74.0001, baseY: 7.0, heightM: 24.0, intensity: 1.05, neonR: 0.56, neonG: 0.82, neonB: 1.0 },
  { lat: 40.7558, lon: -74.0022, baseY: 5.5, heightM: 22.0, intensity: 0.95, neonR: 0.62, neonG: 0.8, neonB: 1.0 },
  { lat: 40.7535, lon: -73.9964, baseY: 8.5, heightM: 23.0, intensity: 1.0, neonR: 1.0, neonG: 0.66, neonB: 0.32 },
  { lat: 40.7522, lon: -73.9934, baseY: 10.0, heightM: 26.0, intensity: 1.15, neonR: 1.0, neonG: 0.62, neonB: 0.3 },
  { lat: 40.7583, lon: -73.9927, baseY: 10.2, heightM: 22.5, intensity: 0.98, neonR: 1.0, neonG: 0.54, neonB: 0.42 },
  { lat: 40.7595, lon: -73.9961, baseY: 8.0, heightM: 21.5, intensity: 0.92, neonR: 0.95, neonG: 0.68, neonB: 0.38 },

  // Flatiron, Chelsea, Gramercy & Union Square
  { lat: 40.7416, lon: -73.9896, baseY: 10.5, heightM: 26.0, intensity: 1.15, neonR: 1.0, neonG: 0.68, neonB: 0.32 },
  { lat: 40.7418, lon: -73.989, baseY: 10.5, heightM: 23.0, intensity: 1.0, neonR: 1.0, neonG: 0.72, neonB: 0.38 },
  { lat: 40.74, lon: -73.9862, baseY: 10.0, heightM: 22.0, intensity: 0.96, neonR: 1.0, neonG: 0.66, neonB: 0.34 },
  { lat: 40.7429, lon: -73.9928, baseY: 10.0, heightM: 23.5, intensity: 1.0, neonR: 1.0, neonG: 0.64, neonB: 0.32 },
  { lat: 40.7473, lon: -73.9935, baseY: 10.5, heightM: 22.5, intensity: 0.98, neonR: 1.0, neonG: 0.66, neonB: 0.34 },
  { lat: 40.7446, lon: -73.9873, baseY: 11.0, heightM: 24.0, intensity: 1.05, neonR: 1.0, neonG: 0.7, neonB: 0.35 },
  { lat: 40.7351, lon: -73.9906, baseY: 9.5, heightM: 24.5, intensity: 1.08, neonR: 1.0, neonG: 0.6, neonB: 0.32 },
  { lat: 40.7359, lon: -73.9936, baseY: 9.5, heightM: 21.5, intensity: 0.94, neonR: 1.0, neonG: 0.68, neonB: 0.36 },

  // SoHo, Tribeca, Chinatown & Civic Center
  { lat: 40.7254, lon: -73.9965, baseY: 9.0, heightM: 22.5, intensity: 1.0, neonR: 1.0, neonG: 0.62, neonB: 0.32 },
  { lat: 40.7191, lon: -74.0017, baseY: 6.5, heightM: 23.0, intensity: 1.05, neonR: 1.0, neonG: 0.42, neonB: 0.32 },
  { lat: 40.7224, lon: -74.0029, baseY: 6.2, heightM: 21.0, intensity: 0.92, neonR: 1.0, neonG: 0.66, neonB: 0.36 },
  { lat: 40.7135, lon: -74.0044, baseY: 8.0, heightM: 23.0, intensity: 1.0, neonR: 0.95, neonG: 0.72, neonB: 0.42 },
  { lat: 40.7126, lon: -74.0079, baseY: 8.5, heightM: 25.0, intensity: 1.08, neonR: 1.0, neonG: 0.72, neonB: 0.4 },
  { lat: 40.7155, lon: -74.0027, baseY: 8.0, heightM: 22.0, intensity: 0.95, neonR: 1.0, neonG: 0.56, neonB: 0.34 },

  // Financial District — One WTC, Wall Street, Broad St, Fulton, Bowling Green
  { lat: 40.7109, lon: -74.0102, baseY: 7.2, heightM: 26.5, intensity: 1.15, neonR: 0.58, neonG: 0.84, neonB: 1.0 },
  { lat: 40.7138, lon: -74.0142, baseY: 4.5, heightM: 25.5, intensity: 1.12, neonR: 0.52, neonG: 0.82, neonB: 1.0 },
  { lat: 40.7095, lon: -74.0108, baseY: 8.0, heightM: 24.5, intensity: 1.08, neonR: 1.0, neonG: 0.7, neonB: 0.38 },
  { lat: 40.7078, lon: -74.0117, baseY: 8.0, heightM: 26.0, intensity: 1.15, neonR: 1.0, neonG: 0.68, neonB: 0.34 },
  { lat: 40.7069, lon: -74.011, baseY: 7.2, heightM: 27.5, intensity: 1.2, neonR: 1.0, neonG: 0.72, neonB: 0.38 },
  { lat: 40.7052, lon: -74.0072, baseY: 3.5, heightM: 23.0, intensity: 1.02, neonR: 0.72, neonG: 0.82, neonB: 0.96 },
  { lat: 40.7073, lon: -74.0042, baseY: 3.5, heightM: 22.5, intensity: 1.0, neonR: 1.0, neonG: 0.68, neonB: 0.36 },
  { lat: 40.7049, lon: -74.0135, baseY: 4.2, heightM: 24.0, intensity: 1.05, neonR: 1.0, neonG: 0.7, neonB: 0.38 },
  { lat: 40.7062, lon: -74.008, baseY: 4.8, heightM: 23.5, intensity: 1.04, neonR: 1.0, neonG: 0.66, neonB: 0.34 },
  { lat: 40.7031, lon: -74.0128, baseY: 3.5, heightM: 22.0, intensity: 0.96, neonR: 0.78, neonG: 0.8, neonB: 0.92 },

  // Central Park South & Uptown
  { lat: 40.7644, lon: -73.973, baseY: 15.5, heightM: 24.0, intensity: 1.02, neonR: 1.0, neonG: 0.74, neonB: 0.42 },
  { lat: 40.7655, lon: -73.9762, baseY: 16.5, heightM: 23.0, intensity: 0.98, neonR: 1.0, neonG: 0.72, neonB: 0.4 },
  { lat: 40.7681, lon: -73.9819, baseY: 19.5, heightM: 25.0, intensity: 1.08, neonR: 0.62, neonG: 0.84, neonB: 1.0 },
  { lat: 40.7785, lon: -73.982, baseY: 20.5, heightM: 22.0, intensity: 0.94, neonR: 1.0, neonG: 0.7, neonB: 0.36 },
  { lat: 40.7704, lon: -73.9621, baseY: 16.0, heightM: 21.5, intensity: 0.92, neonR: 1.0, neonG: 0.72, neonB: 0.4 },
];

// ---------------------------------------------------------------------------
// Shared GLSL Noise & Fog Snippets
// ---------------------------------------------------------------------------

const GLSL_NOISE_FBM = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.48;
  }
  return v;
}
`;

// ---------------------------------------------------------------------------
// 1. Manhattan Street Steam Plumes Shaders
// ---------------------------------------------------------------------------

const STEAM_VERTEX_SHADER = /* glsl */ `
attribute vec4 aColumnOrigin; // xyz = world base, w = column height
attribute vec4 aColumnStyle;  // rgb = night neon bounce color, a = intensity
attribute vec4 aPuffParams;   // x = phaseOffset, y = riseSpeed, z = seed, w = swirlRadius

uniform float uTime;
uniform vec2 uWindDir;
uniform float uSteamBoost;

varying vec2 vUv;
varying float vLife;
varying float vSeed;
varying float vAlpha;
varying vec3 vNeonColor;
varying vec3 vWorldPos;
varying float vCamDist;

void main() {
  float life = fract(uTime * aPuffParams.y + aPuffParams.x);
  float seed = aPuffParams.z;

  // Non-linear buoyant jet rising from street vent and billowing aloft
  float h = pow(max(life, 1e-5), 0.86) * aColumnOrigin.w;
  vec2 windDrift = uWindDir * (life * life * 9.5 + life * 2.2);

  float swirlPhase = life * 5.4 + seed + uTime * 0.45;
  vec2 swirl = vec2(cos(swirlPhase), sin(swirlPhase * 0.89 + 1.3))
             * (0.28 + life * 1.95) * aPuffParams.w;

  // Ground skirt starts 2.4m below baseY so steam emerges seamlessly from street asphalt
  vec3 centerWorld = vec3(
    aColumnOrigin.x + windDrift.x + swirl.x,
    aColumnOrigin.y - 2.4 + h,
    aColumnOrigin.z + windDrift.y + swirl.y
  );

  float size = mix(1.35, 7.2, pow(max(life, 1e-5), 0.74));

  // Gentle turbulent billboard spin
  float spinDir = mod(seed, 2.0) > 1.0 ? 1.0 : -1.0;
  float angle = (uTime * 0.24 + seed * 1.7) * spinDir;
  float ca = cos(angle);
  float sa = sin(angle);
  vec2 rotPos = vec2(
    position.x * ca - position.y * sa,
    position.x * sa + position.y * ca
  ) * size;

  // Stereo-safe WebXR camera billboard basis from viewMatrix
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

  vec3 worldPos = centerWorld + camRight * rotPos.x + camUp * rotPos.y;
  float camDist = length(cameraPosition - centerWorld);

  float lifeFade = smoothstep(0.0, 0.14, life) * (1.0 - smoothstep(0.56, 1.0, life));
  float nearFade = smoothstep(1.6, 5.5, camDist);
  float farFade  = 1.0 - smoothstep(320.0, 520.0, camDist);

  vUv = uv;
  vLife = life;
  vSeed = seed;
  vAlpha = lifeFade * nearFade * farFade * aColumnStyle.a * uSteamBoost;
  vNeonColor = aColumnStyle.rgb;
  vWorldPos = worldPos;
  vCamDist = camDist;

  // Early vertex cull for faded/out-of-range steam billboards (saves mobile VR fragment fillrate)
  if (vAlpha < 0.003) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const STEAM_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying float vLife;
varying float vSeed;
varying float vAlpha;
varying vec3 vNeonColor;
varying vec3 vWorldPos;
varying float vCamDist;

${GLSL_NOISE_FBM}

void main() {
  if (vAlpha < 0.003) discard;

  vec2 centered = vUv * 2.0 - 1.0;
  float r2 = dot(centered, centered);
  if (r2 > 1.0) discard;

  // Swirling volumetric FBM cloud density
  vec2 noiseUv = vUv * 2.6 + vec2(vSeed * 3.17, -uTime * 0.22 - vLife * 1.4);
  float n0 = fbm3(noiseUv);
  float n1 = fbm3(noiseUv + vec2(0.14, 0.0));
  float n2 = fbm3(noiseUv + vec2(0.0, 0.14));

  float radialMask = pow(max(1.0 - r2, 1e-5), 1.55);
  float wisp = smoothstep(0.18, 0.78, n0 * 0.82 + radialMask * 0.58);
  float density = radialMask * wisp;
  float alpha = density * vAlpha * 0.34;
  if (alpha < 0.004) discard;

  // Pseudo-3D billowing normal in world space
  vec3 toFrag = vWorldPos - cameraPosition;
  float toFragLen = length(toFrag);
  vec3 viewDir = toFragLen > 1e-4 ? toFrag / toFragLen : vec3(0.0, 0.0, -1.0);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 camFwdRaw = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float camFwdLen = length(camFwdRaw);
  vec3 camFwd = camFwdLen > 1e-4 ? camFwdRaw / camFwdLen : vec3(0.0, 0.0, -1.0);

  vec2 grad = vec2(n0 - n1, n0 - n2) * 3.2;
  vec3 rawPseudoN =
    camRight * (centered.x * 0.55 + grad.x) +
    camUp    * (centered.y * 0.55 + grad.y + 0.18) -
    camFwd   * 0.82;
  float pseudoNLen = length(rawPseudoN);
  vec3 pseudoN = pseudoNLen > 1e-4 ? rawPseudoN / pseudoNLen : vec3(0.0, 1.0, 0.0);

  // Soft wrap-diffuse sunlight + Mie forward scattering golden sunset rim
  float sunDot = dot(pseudoN, uSunDir) * 0.5 + 0.5;
  float sunAlign = max(dot(viewDir, uSunDir), 0.0);
  float mieRim = (pow(max(sunAlign, 1e-5), 5.5) * 1.45 + pow(max(sunAlign, 1e-5), 1.8) * 0.35) * (1.15 - density * 0.5);

  vec3 baseSteam = vec3(0.84, 0.86, 0.90);
  vec3 litColor = baseSteam * (
    uAmbientColor * (0.55 + 0.45 * (centered.y * 0.5 + 0.5)) +
    uSunColor * (uSunIntensity * (0.38 * sunDot + 0.42 * mieRim)) +
    vec3(0.76, 0.88, 1.25) * (uLightningFlash * 0.95)
  );

  // Nighttime NYC streetlamp sodium-vapor & Times Square neon up-lighting
  float lowGlow = exp(-vLife * 2.85) * (0.55 + 0.45 * max(0.0, -centered.y));
  vec3 streetSodium = vec3(1.0, 0.64, 0.28) * 0.45;
  vec3 nightGlow = (vNeonColor * 0.72 + streetSodium) * lowGlow * uNightEmissive * 1.15;
  litColor += nightGlow;

  // Scene exponential squared fog
  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  litColor = mix(litColor, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(litColor, clamp(alpha, 0.0, 0.65));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 2. GPU-Animated Falling Rain Streaks Shaders (58m Wrapping Box)
// ---------------------------------------------------------------------------

const RAIN_VERTEX_SHADER = /* glsl */ `
attribute vec3 aSeedPos;   // shuffled stratified [0..58]^3 seed position
attribute vec4 aDropProps; // x = fallSpeed, y = length, z = width, w = sparkleSeed

uniform float uTime;
uniform vec3 uBoxCenter;
uniform vec3 uPlayerVel;
uniform vec3 uWindVel;
uniform vec2 uWindOffset;
uniform float uRainIntensity;

varying vec2 vUv;
varying float vAlpha;
varying float vSparkle;
varying float vCamDist;
varying float vWorldY;

void main() {
  const float BOX = ${RAIN_BOX_SIZE.toFixed(1)};
  const float HALF_BOX = ${(RAIN_BOX_SIZE * 0.5).toFixed(1)};

  vec3 dropVel = vec3(uWindVel.x, -aDropProps.x, uWindVel.z);
  vec3 drifted = aSeedPos + vec3(uWindOffset.x, mod(-aDropProps.x * uTime, BOX), uWindOffset.y);
  vec3 rel = mod(drifted - uBoxCenter + HALF_BOX, BOX) - HALF_BOX;
  vec3 centerWorld = uBoxCenter + rel;

  // Apparent velocity blends real rain fall with hero swing/dive velocity for sleek diagonal slant
  // Gently clamped so high-speed 1st-person/VR dives stay readable without horizontal blinding streaks
  vec3 clampedHeroVel = clamp(uPlayerVel * 0.34, vec3(-22.0), vec3(22.0));
  vec3 relVel = dropVel - clampedHeroVel;
  float relSpeed = max(length(relVel), 1.0);
  vec3 streakDir = relVel / relSpeed;

  vec3 toCam = cameraPosition - centerWorld;
  float camDist = length(toCam);
  vec3 viewDir = toCam / max(camDist, 0.001);

  vec3 sideDir = cross(viewDir, streakDir);
  float sideLen = length(sideDir);
  if (sideLen > 0.001) {
    sideDir /= sideLen;
  } else {
    sideDir = vec3(1.0, 0.0, 0.0);
  }

  // Sleek needle-fine raindrop streaks with gentle distance compensation to prevent aliasing shimmer
  float streakLen = aDropProps.y * clamp(relSpeed / 24.0, 0.72, 1.85);
  float streakWidth = max(aDropProps.z, camDist * 0.00175);

  vec3 worldPos = centerWorld
    + sideDir * (position.x * streakWidth)
    + streakDir * (position.y * streakLen);

  float maxAbsRel = max(abs(rel.x), max(abs(rel.y), abs(rel.z)));
  float boxFade = 1.0 - smoothstep(HALF_BOX - 7.5, HALF_BOX - 0.5, maxAbsRel);
  // Generous eye-clearance bubble keeps 1st-person & stereo VR near-field completely unobstructed
  float nearFade = smoothstep(2.4, 5.6, camDist);
  // Soft atmospheric distance fade so distant skyline silhouettes stay razor-crisp
  float distFade = 1.0 - smoothstep(17.0, HALF_BOX - 1.0, camDist);
  float waterFade = smoothstep(-1.5, 1.5, centerWorld.y);
  // Attenuate edge-on drops looking straight down the streak axis
  float angleFade = smoothstep(0.08, 0.28, sideLen);

  // Subtle foveal sightline clearance for close drops directly along camera gaze (1st-person & VR comfort)
  vec3 camFwdRaw = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float camFwdLen = length(camFwdRaw);
  vec3 camFwd = camFwdLen > 1e-4 ? camFwdRaw / camFwdLen : vec3(0.0, 0.0, -1.0);
  float centerAlign = max(dot(-viewDir, camFwd), 0.0);
  float closeFactor = 1.0 - smoothstep(3.5, 11.5, camDist);
  float gazeClearance = 1.0 - smoothstep(0.86, 0.992, centerAlign) * closeFactor * 0.62;

  vUv = uv;
  vAlpha = boxFade * nearFade * distFade * waterFade * angleFade * gazeClearance * uRainIntensity;
  vSparkle = aDropProps.w;
  vCamDist = camDist;
  vWorldY = centerWorld.y;

  // Early vertex cull drops inside the eye bubble or outside volume (saves mobile VR rasterization)
  if (vAlpha < 0.005) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const RAIN_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying float vAlpha;
varying float vSparkle;
varying float vCamDist;
varying float vWorldY;

void main() {
  if (vAlpha < 0.005) discard;

  // Crisp sleek Gaussian filament core with smooth anti-aliased edge
  float dx = (vUv.x - 0.5) * 2.0;
  float across = exp(-dx * dx * 9.5);

  // Silky tapered raindrop profile: delicate trailing tail (vUv.y -> 0) to crisp leading droplet head (vUv.y ~ 0.89)
  float uy = clamp(vUv.y, 0.0, 1.0);
  float along = uy * sqrt(max(uy, 0.0)) * (1.0 - smoothstep(0.86, 1.0, uy));
  float headGlint = smoothstep(0.70, 0.90, uy) * (1.0 - smoothstep(0.91, 1.0, uy));

  float shape = across * (along * 0.62 + headGlint * 0.68);
  float alpha = shape * vAlpha * 0.48;
  if (alpha < 0.004) discard;

  // Delicate high-frequency specular shimmer as drops pass through Manhattan light shafts
  float glint = 0.78 + 0.22 * sin(uTime * 13.0 + vSparkle * 62.83);

  // Time-of-day aware rain scattering: sunlit golden/silver sunshowers, overcast downpour, or moonlit night rain
  float sunFactor = clamp(uSunIntensity * 0.35, 0.0, 1.25);
  vec3 daySheen = uSunColor * (0.28 + 0.52 * sunFactor * (0.45 + 0.55 * max(uSunDir.y, 0.0)));
  vec3 baseRain = mix(
    uAmbientColor * 0.92 + vec3(0.32, 0.40, 0.52),
    daySheen + vec3(0.38, 0.44, 0.54),
    clamp(0.32 + sunFactor * 0.42, 0.0, 0.82)
  );

  // Altitude-aware Manhattan neon-rain-night glints: richer cool cyan, rose-neon & sodium streetlamp bounce
  // in lower street canyons, transitioning to sleek silver moonlit rain high among skyscraper spires
  float streetBounce = mix(0.28, 1.0, exp(-max(vWorldY - 10.0, 0.0) * 0.013));
  vec3 neonPalette = vSparkle < 0.42
    ? vec3(0.38, 0.84, 1.0)
    : (vSparkle < 0.72 ? vec3(0.96, 0.46, 0.80) : vec3(1.0, 0.76, 0.42));

  float neonCatch = uNightEmissive * streetBounce * (0.14 + 0.58 * headGlint);
  vec3 lightningGlint = vec3(0.88, 0.96, 1.35) * (uLightningFlash * (0.95 + 0.85 * headGlint));
  vec3 color = baseRain * (0.86 * glint) + neonPalette * neonCatch + lightningGlint;

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  color = mix(color, uFogColor + vec3(0.14, 0.18, 0.26), clamp(fogFactor * 0.45, 0.0, 1.0));

  gl_FragColor = vec4(color, clamp(alpha * (1.0 + uLightningFlash * 0.35), 0.0, 0.58));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 2B. GPU Instanced Volumetric Rain Curtain Sheets (Mid/Far Canyon Downpour)
// ---------------------------------------------------------------------------

const RAIN_CURTAIN_VERTEX_SHADER = /* glsl */ `
attribute vec3 aCurtainSeed;  // stratified [0..BOX_XZ] x [0..BOX_Y] x [0..BOX_XZ]
attribute vec4 aCurtainProps; // x = width, y = height, z = seed, w = speedMult

uniform float uTime;
uniform vec3 uBoxCenter;
uniform vec3 uWindVel;
uniform vec2 uWindOffset;
uniform float uRainIntensity;

varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vSpeed;
varying float vCamDist;
varying vec3 vWorldPos;

void main() {
  const float BOX_XZ = ${RAIN_CURTAIN_BOX_XZ.toFixed(1)};
  const float HALF_XZ = ${(RAIN_CURTAIN_BOX_XZ * 0.5).toFixed(1)};
  const float BOX_Y = ${RAIN_CURTAIN_BOX_Y.toFixed(1)};
  const float HALF_Y = ${(RAIN_CURTAIN_BOX_Y * 0.5).toFixed(1)};

  vec3 moved = aCurtainSeed + vec3(
    uWindOffset.x,
    mod(-3.2 * aCurtainProps.w * uTime, BOX_Y),
    uWindOffset.y
  );

  vec3 rel = vec3(
    mod(moved.x - uBoxCenter.x + HALF_XZ, BOX_XZ) - HALF_XZ,
    mod(moved.y - uBoxCenter.y + HALF_Y, BOX_Y) - HALF_Y,
    mod(moved.z - uBoxCenter.z + HALF_XZ, BOX_XZ) - HALF_XZ
  );
  vec3 centerWorld = uBoxCenter + rel;

  // Slant curtain cleanly along Manhattan cross-avenue rain velocity
  vec3 rawAxis = vec3(uWindVel.x, -23.0, uWindVel.z);
  float axisLen = length(rawAxis);
  vec3 rainAxis = axisLen > 1e-4 ? rawAxis / axisLen : vec3(0.0, -1.0, 0.0);

  vec3 toCam = cameraPosition - centerWorld;
  float camDist = length(toCam);
  vec3 viewDir = camDist > 1e-4 ? toCam / camDist : vec3(0.0, 0.0, 1.0);

  vec3 sideDir = cross(viewDir, rainAxis);
  float sideLen = length(sideDir);
  if (sideLen > 1e-4) {
    sideDir /= sideLen;
  } else {
    sideDir = vec3(1.0, 0.0, 0.0);
  }

  vec3 worldPos = centerWorld
    + sideDir * (position.x * aCurtainProps.x)
    + rainAxis * (position.y * aCurtainProps.y);

  float horizDist = length(rel.xz);
  float xzFade = 1.0 - smoothstep(HALF_XZ - 24.0, HALF_XZ - 2.0, horizDist);
  float yFade = 1.0 - smoothstep(HALF_Y - 14.0, HALF_Y - 1.0, abs(rel.y));
  float nearFade = smoothstep(16.0, 38.0, camDist);
  float waterFade = smoothstep(-2.0, 8.0, centerWorld.y);
  float angleFade = smoothstep(0.12, 0.35, sideLen);

  vUv = uv;
  vAlpha = xzFade * yFade * nearFade * waterFade * angleFade * uRainIntensity;
  vSeed = aCurtainProps.z;
  vSpeed = aCurtainProps.w;
  vCamDist = camDist;
  vWorldPos = worldPos;

  if (vAlpha < 0.004) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const RAIN_CURTAIN_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vSpeed;
varying float vCamDist;
varying vec3 vWorldPos;

${GLSL_NOISE_FBM}

void main() {
  if (vAlpha < 0.004) discard;

  vec2 centered = vUv * 2.0 - 1.0;
  float edgeX = clamp(1.0 - centered.x * centered.x, 0.0, 1.0);
  float edgeY = clamp(1.0 - centered.y * centered.y, 0.0, 1.0);
  float envMask = pow(max(edgeX, 1e-5), 2.3) * pow(max(edgeY, 1e-5), 2.5);

  // Dual-layer sweeping squall curtain + fine fast falling rainfall striations
  float fallT = uTime * (6.2 * vSpeed);
  float streaksA = vnoise(vec2(vUv.x * 26.0 + vSeed * 19.0, vUv.y * 2.8 - fallT));
  float streaksB = vnoise(vec2(vUv.x * 48.0 - vSeed * 11.0, vUv.y * 4.4 - fallT * 1.38));
  float gustVeil = fbm3(vec2(vUv.x * 3.1 + vSeed * 7.3, vUv.y * 1.4 - uTime * 1.55));

  float pattern = (streaksA * 0.55 + streaksB * 0.45) * (0.38 + 0.62 * smoothstep(0.22, 0.80, gustVeil));
  float alpha = envMask * pattern * vAlpha * 0.135;
  if (alpha < 0.003) discard;

  vec3 toFrag = vWorldPos - cameraPosition;
  float toFragLen = length(toFrag);
  vec3 viewDir = toFragLen > 1e-4 ? toFrag / toFragLen : vec3(0.0, 0.0, -1.0);
  float sunAlign = max(dot(viewDir, uSunDir), 0.0);
  float mie = pow(max(sunAlign, 1e-5), 4.0) * 0.95 + pow(max(sunAlign, 1e-5), 1.5) * 0.25;

  vec3 baseCol = uAmbientColor * 0.78 + vec3(0.24, 0.30, 0.39)
               + uSunColor * (uSunIntensity * (0.16 + 0.38 * mie));

  // Night canyon sodium & neon under-glow on rain sheets drifting between skyscrapers
  float canyonGlow = exp(-max(vWorldPos.y - 12.0, 0.0) * 0.014) * uNightEmissive;
  vec3 nightTint = mix(vec3(0.32, 0.68, 0.92), vec3(0.95, 0.64, 0.36), fract(vSeed * 3.7));
  baseCol += nightTint * (canyonGlow * 0.36);

  // Volumetric lightning strike flash illuminates entire rain curtain sheet
  baseCol += vec3(0.74, 0.88, 1.32) * (uLightningFlash * 1.15);

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  baseCol = mix(baseCol, uFogColor, clamp(fogFactor * 0.65, 0.0, 1.0));

  gl_FragColor = vec4(baseCol, clamp(alpha * (1.0 + uLightningFlash * 0.45), 0.0, 0.32));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 2C. GPU Instanced 3D Wet-Surface Rain Splash Ripple Rings
// ---------------------------------------------------------------------------

const RAIN_SPLASH_RING_VERTEX_SHADER = /* glsl */ `
attribute vec4 aRippleSeed; // x = offsetX (-1..1), y = offsetZ (-1..1), z = phase (0..1), w = speed

uniform float uTime;
uniform vec3 uSurfaceCenter; // xz = hero XZ, y = locked ground/rooftop Y
uniform float uSpreadRadius;
uniform float uSplashAlpha;

varying vec2 vUv;
varying float vLife;
varying float vAlpha;
varying float vCamDist;

float rippleHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  float life = fract(uTime * aRippleSeed.w + aRippleSeed.z);
  float cycleId = floor(uTime * aRippleSeed.w + aRippleSeed.z);

  // Mobile-GPU precision-safe deterministic per-cycle XZ jitter
  float jx = rippleHash(vec2(cycleId, aRippleSeed.z * 97.3)) * 2.0 - 1.0;
  float jz = rippleHash(vec2(cycleId + 17.1, aRippleSeed.w * 61.7)) * 2.0 - 1.0;

  vec2 rawOff = vec2(aRippleSeed.x + jx * 0.25, aRippleSeed.y + jz * 0.25);
  float offLen = length(rawOff);
  if (offLen > 1.0) {
    rawOff /= offLen;
  }
  vec2 worldOff = rawOff * uSpreadRadius;

  float radius = mix(0.04, 0.26, pow(max(life, 1e-5), 0.72));
  vec3 worldPos = vec3(
    uSurfaceCenter.x + worldOff.x + position.x * radius,
    uSurfaceCenter.y,
    uSurfaceCenter.z + worldOff.y + position.z * radius
  );

  float camDist = length(cameraPosition - worldPos);
  float lifeFade = smoothstep(0.0, 0.12, life) * (1.0 - smoothstep(0.45, 1.0, life));
  float distFade = 1.0 - smoothstep(uSpreadRadius * 0.65, uSpreadRadius * 1.05, length(worldOff));

  vUv = uv;
  vLife = life;
  vAlpha = lifeFade * distFade * uSplashAlpha;
  vCamDist = camDist;

  if (vAlpha < 0.005) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const RAIN_SPLASH_RING_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunColor;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying float vLife;
varying float vAlpha;
varying float vCamDist;

void main() {
  if (vAlpha < 0.005) discard;

  vec2 c = vUv * 2.0 - 1.0;
  float r = length(c);
  if (r > 1.0) discard;

  // Expanding concentric primary + secondary water ripple crest
  float d1 = (r - 0.78) * 9.5;
  float d2 = (r - 0.44) * 11.0;
  float ring1 = exp(-d1 * d1);
  float ring2 = exp(-d2 * d2) * 0.52 * (1.0 - vLife * 0.6);
  float crownDot = exp(-r * r * 26.0) * (1.0 - smoothstep(0.0, 0.28, vLife));

  float shape = ring1 + ring2 + crownDot;
  float alpha = shape * vAlpha * 0.24;
  if (alpha < 0.005) discard;

  vec3 col = mix(uAmbientColor + vec3(0.32, 0.36, 0.44), uSunColor + vec3(0.34, 0.38, 0.46), 0.35);
  col += vec3(0.22, 0.36, 0.50) * (uNightEmissive * 0.22);
  col += vec3(0.85, 0.95, 1.35) * (uLightningFlash * 0.95);

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  col = mix(col, uFogColor, clamp(fogFactor * 0.5, 0.0, 1.0));

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.32));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 2D. 3D Procedural Branching Volumetric Lightning Bolt Shaders
// ---------------------------------------------------------------------------

const LIGHTNING_VERTEX_SHADER = /* glsl */ `
attribute vec3 aSegDir;
attribute vec4 aSegParams; // x = sideSign (-1/+1), y = halfWidth, z = capExtend (-1/+1), w = branchBright

uniform float uFlashIntensity;

varying vec2 vUv;
varying float vBranchBright;
varying float vCamDist;
varying float vWorldY;

void main() {
  vec3 toCam = cameraPosition - position;
  float camDist = length(toCam);
  vec3 viewDir = camDist > 1e-4 ? toCam / camDist : vec3(0.0, 0.0, 1.0);

  float segLen = length(aSegDir);
  vec3 segDir = segLen > 1e-4 ? aSegDir / segLen : vec3(0.0, -1.0, 0.0);

  vec3 side = cross(viewDir, segDir);
  float sideLen = length(side);
  if (sideLen > 1e-4) {
    side /= sideLen;
  } else {
    vec3 alt = abs(segDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 fb = cross(alt, segDir);
    float fbLen = length(fb);
    side = fbLen > 1e-4 ? fb / fbLen : vec3(1.0, 0.0, 0.0);
  }

  // Distance-compensated volumetric corona width keeps 1km skyline bolts dramatic in both desktop & VR
  float coronaHalfW = max(aSegParams.y, camDist * 0.009 * clamp(aSegParams.w + 0.25, 0.35, 1.15));
  float miterOverlap = min(coronaHalfW * 0.22, 3.2);

  vec3 worldPos = position
    + side * (aSegParams.x * coronaHalfW)
    + segDir * (aSegParams.z * miterOverlap);

  vUv = uv;
  vBranchBright = aSegParams.w;
  vCamDist = camDist;
  vWorldY = worldPos.y;

  if (uFlashIntensity < 0.003) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const LIGHTNING_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uFlashIntensity;
uniform float uBoltPulse;
uniform float uFogDensity;

varying vec2 vUv;
varying float vBranchBright;
varying float vCamDist;
varying float vWorldY;

void main() {
  if (uFlashIntensity < 0.003) discard;

  float dx = (vUv.x - 0.5) * 2.0;
  float d2 = dx * dx;

  // Blinding white-cyan arc plasma core + vivid electric-cyan sheath + violet-indigo volumetric corona
  float core = exp(-d2 * 44.0);
  float sheath = exp(-d2 * 9.5);
  float corona = exp(-d2 * 2.1) * clamp(1.0 - d2, 0.0, 1.0);

  float crackle = 0.88 + 0.12 * sin(vWorldY * 0.18 + uTime * 95.0);
  float cloudBloom = 1.0 + smoothstep(680.0, 1180.0, vWorldY) * 0.65;

  vec3 coreCol   = vec3(3.6, 4.0, 4.8);
  vec3 sheathCol = vec3(0.55, 0.88, 2.4);
  vec3 coronaCol = vec3(0.48, 0.30, 1.55);

  vec3 hdrColor = (coreCol * core + sheathCol * sheath * 0.95 + coronaCol * corona * 0.68)
                * vBranchBright * uBoltPulse * crackle * cloudBloom;

  float hazeAtten = exp(-vCamDist * min(uFogDensity, 0.00085) * 0.45);
  hdrColor *= clamp(hazeAtten, 0.32, 1.0);

  float alpha = clamp((core * 1.15 + sheath * 0.65 + corona * 0.38) * vBranchBright * uFlashIntensity, 0.0, 1.0);
  if (alpha < 0.004) discard;

  gl_FragColor = vec4(hdrColor, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 2E. GPU-Animated 3D Swirling NYC Winter Snowfall Shaders (52m Wrapping Box)
// ---------------------------------------------------------------------------

const SNOW_VERTEX_SHADER = /* glsl */ `
attribute vec3 aSnowSeedPos; // shuffled stratified [0..52]^3 position
attribute vec4 aSnowProps;   // x = fallSpeed, y = radius, z = turbSeed, w = bokehStyleSeed

uniform float uTime;
uniform vec3 uBoxCenter;
uniform vec3 uPlayerVel;
uniform vec2 uWindOffset;
uniform float uSnowIntensity;

varying vec2 vUv;
varying float vAlpha;
varying float vStyle;
varying float vCamDist;
varying float vWorldY;

void main() {
  const float BOX = ${SNOW_BOX_SIZE.toFixed(1)};
  const float HALF_BOX = ${(SNOW_BOX_SIZE * 0.5).toFixed(1)};

  float s = aSnowProps.z * 6.2831853;
  float freq = 0.62 + aSnowProps.z * 0.58;

  // Multi-frequency curl-turbulence drift for authentic fluttering NYC winter snowfall
  vec3 curlDrift = vec3(
    sin(uTime * freq + s) * 1.45 + cos(uTime * 1.37 * freq + s * 2.3) * 0.58,
    sin(uTime * 0.85 * freq + s * 1.7) * 0.34,
    cos(uTime * 0.92 * freq + s * 1.4) * 1.45 + sin(uTime * 1.43 * freq + s * 2.9) * 0.58
  );

  vec3 drifted = aSnowSeedPos + vec3(uWindOffset.x, mod(-aSnowProps.x * uTime, BOX), uWindOffset.y) + curlDrift;
  vec3 rel = mod(drifted - uBoxCenter + HALF_BOX, BOX) - HALF_BOX;
  vec3 centerWorld = uBoxCenter + rel;

  // Aerodynamic slipstream swirl around moving hero without blinding camera sightline
  vec3 toFlake = centerWorld - uBoxCenter;
  float heroDist = length(toFlake);
  float heroSpeed = length(uPlayerVel);
  if (heroDist > 0.25 && heroDist < 10.5 && heroSpeed > 2.5) {
    vec3 velDir = uPlayerVel / heroSpeed;
    vec3 radial = toFlake / heroDist;
    float wakeMask = (1.0 - smoothstep(2.0, 10.5, heroDist)) * clamp((heroSpeed - 2.5) / 24.0, 0.0, 1.0);
    vec3 swirlAxis = cross(velDir, radial);
    float swirlLen = length(swirlAxis);
    vec3 swirlDir = swirlLen > 1e-4 ? swirlAxis / swirlLen : vec3(0.0, 1.0, 0.0);
    centerWorld += (radial * 1.15 + swirlDir * 1.35 - velDir * 0.72) * wakeMask * 1.25;
  }

  vec3 toCam = cameraPosition - centerWorld;
  float camDist = length(toCam);
  vec3 viewDir = camDist > 1e-4 ? toCam / camDist : vec3(0.0, 0.0, 1.0);

  // Stereo-safe WebXR camera billboard with lazy flake tumble spin
  float spin = uTime * (0.9 + aSnowProps.w * 1.4) + s;
  float cs = cos(spin);
  float sn = sin(spin);
  float flakeSize = max(aSnowProps.y * 2.0, camDist * 0.0042);
  vec2 rotPos = vec2(
    position.x * cs - position.y * sn,
    position.x * sn + position.y * cs
  ) * flakeSize;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = centerWorld + camRight * rotPos.x + camUp * rotPos.y;

  float maxAbsRel = max(abs(rel.x), max(abs(rel.y), abs(rel.z)));
  float boxFade = 1.0 - smoothstep(HALF_BOX - 6.5, HALF_BOX - 0.5, maxAbsRel);
  // Generous 1st-person & Quest 3S VR eye-clearance bubble
  float nearFade = smoothstep(2.2, 5.4, camDist);
  float distFade = 1.0 - smoothstep(15.5, HALF_BOX - 0.8, camDist);
  float waterFade = smoothstep(-0.8, 1.6, centerWorld.y);

  vec3 camFwdRaw = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float camFwdLen = length(camFwdRaw);
  vec3 camFwd = camFwdLen > 1e-4 ? camFwdRaw / camFwdLen : vec3(0.0, 0.0, -1.0);
  float centerAlign = max(dot(-viewDir, camFwd), 0.0);
  float closeFactor = 1.0 - smoothstep(3.0, 10.5, camDist);
  float gazeClearance = 1.0 - smoothstep(0.86, 0.992, centerAlign) * closeFactor * 0.58;

  vUv = uv;
  vAlpha = boxFade * nearFade * distFade * waterFade * gazeClearance * uSnowIntensity;
  vStyle = aSnowProps.w;
  vCamDist = camDist;
  vWorldY = centerWorld.y;

  if (vAlpha < 0.005) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const SNOW_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying float vAlpha;
varying float vStyle;
varying float vCamDist;
varying float vWorldY;

void main() {
  if (vAlpha < 0.005) discard;

  vec2 c = vUv * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float r = sqrt(max(r2, 0.0));

  // Soft optical bokeh circular snowflake with subtle crystalline highlight
  float softCore = exp(-r2 * 4.4);
  float bokehDisk = smoothstep(1.0, 0.42, r) * (0.72 + 0.28 * smoothstep(0.35, 0.78, r) * vStyle);
  float shape = mix(softCore, bokehDisk, 0.52);

  float alpha = shape * vAlpha * 0.80;
  if (alpha < 0.005) discard;

  float crystalSparkle = 0.86 + 0.14 * sin(uTime * 7.5 + vStyle * 62.83);

  // Catch golden sunlight, cool winter sky ambient, streetlamp amber & Times Square neon
  vec3 dayLight = uAmbientColor * 0.92 + uSunColor * (uSunIntensity * 0.48) + vec3(0.38, 0.42, 0.48);
  vec3 snowCol = vec3(0.94, 0.96, 1.0) * dayLight * crystalSparkle;

  float streetBounce = mix(0.24, 1.0, exp(-max(vWorldY - 10.0, 0.0) * 0.014));
  vec3 cityGlow = vStyle < 0.45
    ? vec3(1.0, 0.74, 0.38)
    : (vStyle < 0.74 ? vec3(0.42, 0.85, 1.0) : vec3(0.96, 0.48, 0.78));
  snowCol += cityGlow * (uNightEmissive * streetBounce * 0.52);
  snowCol += vec3(0.82, 0.92, 1.30) * (uLightningFlash * 0.85);

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  snowCol = mix(snowCol, uFogColor + vec3(0.18, 0.20, 0.24), clamp(fogFactor * 0.55, 0.0, 1.0));

  gl_FragColor = vec4(snowCol, clamp(alpha, 0.0, 0.82));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 2F. Low-Altitude Volumetric Street-Canyon & Hudson Waterfront Mist Sheets
// ---------------------------------------------------------------------------

const MIST_VERTEX_SHADER = /* glsl */ `
attribute vec3 aMistSeed;  // x = seedX [0..BOX_XZ], y = worldY (10..86m), z = seedZ [0..BOX_XZ]
attribute vec4 aMistProps; // x = width, y = height, z = noiseSeed, w = neonMix

uniform float uTime;
uniform vec2 uPlayerXZ;
uniform vec2 uWindOffset;
uniform float uFogHeightDensity;

varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vNeonMix;
varying float vCamDist;
varying vec3 vWorldPos;

void main() {
  const float BOX_XZ = ${MIST_BOX_XZ.toFixed(1)};
  const float HALF_XZ = ${(MIST_BOX_XZ * 0.5).toFixed(1)};

  vec2 movedXZ = aMistSeed.xz + uWindOffset;
  vec2 relXZ = mod(movedXZ - uPlayerXZ + HALF_XZ, BOX_XZ) - HALF_XZ;

  // Strictly hug street canyons & Hudson waterfront (y = 8m..95m)
  float bobY = sin(uTime * 0.24 + aMistProps.z * 6.283) * 2.4;
  float centerY = clamp(aMistSeed.y + bobY, 10.0, 88.0);
  vec3 centerWorld = vec3(uPlayerXZ.x + relXZ.x, centerY, uPlayerXZ.y + relXZ.y);

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = centerWorld
    + camRight * (position.x * aMistProps.x)
    + camUp    * (position.y * aMistProps.y);

  float camDist = length(cameraPosition - centerWorld);
  float horizDist = length(relXZ);

  // Zero near-camera pop, smooth canyon horizon fade, visible looking down from spires
  float nearFade = smoothstep(22.0, 58.0, camDist);
  float xzFade   = 1.0 - smoothstep(HALF_XZ - 48.0, HALF_XZ - 4.0, horizDist);
  float farFade  = 1.0 - smoothstep(380.0, 620.0, camDist);

  vUv = uv;
  vAlpha = nearFade * xzFade * farFade * uFogHeightDensity;
  vSeed = aMistProps.z;
  vNeonMix = aMistProps.w;
  vCamDist = camDist;
  vWorldPos = worldPos;

  if (vAlpha < 0.004) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const MIST_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vNeonMix;
varying float vCamDist;
varying vec3 vWorldPos;

${GLSL_NOISE_FBM}

void main() {
  if (vAlpha < 0.004) discard;

  vec2 c = vUv * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;

  vec2 nUv = vec2(vUv.x * 2.2 + vSeed * 5.7 + uTime * 0.035, vUv.y * 1.9 - vSeed * 3.1);
  float cloudNoise = fbm3(nUv);

  float radial = pow(max(1.0 - r2, 1e-5), 1.75);
  float wisp = smoothstep(0.18, 0.80, cloudNoise * 0.78 + radial * 0.56);
  float density = radial * wisp;
  float alpha = density * vAlpha * 0.28;
  if (alpha < 0.004) discard;

  vec3 toFrag = vWorldPos - cameraPosition;
  float toFragLen = length(toFrag);
  vec3 viewDir = toFragLen > 1e-4 ? toFrag / toFragLen : vec3(0.0, 0.0, -1.0);

  // Mie forward-scattering golden sun rim + soft sky ambient fill
  float sunAlign = max(dot(viewDir, uSunDir), 0.0);
  float mieRim = (pow(max(sunAlign, 1e-5), 4.6) * 1.25 + pow(max(sunAlign, 1e-5), 1.6) * 0.30) * (1.15 - density * 0.45);
  float topGrad = clamp(c.y * 0.5 + 0.5, 0.0, 1.0);

  vec3 mistBase = mix(uFogColor * 0.88 + vec3(0.08, 0.10, 0.13), vec3(0.84, 0.88, 0.94), 0.35);
  vec3 litCol = mistBase * (
    uAmbientColor * mix(0.58, 1.02, topGrad) +
    uSunColor * (uSunIntensity * (0.24 + 0.48 * mieRim))
  );

  // Nighttime Manhattan streetlamp sodium & Times Square neon up-glow hugging lower canyons
  float lowStreet = exp(-max(vWorldPos.y - 10.0, 0.0) * 0.022) * (0.55 + 0.45 * max(0.0, -c.y));
  vec3 neonTint = vNeonMix < 0.45
    ? vec3(1.0, 0.66, 0.30)
    : (vNeonMix < 0.74 ? vec3(0.32, 0.82, 1.0) : vec3(0.96, 0.40, 0.74));
  litCol += neonTint * (lowStreet * uNightEmissive * 0.62);

  // Volumetric storm lightning flash scatter through street-canyon mist
  litCol += vec3(0.70, 0.85, 1.28) * (uLightningFlash * 0.88);

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  litCol = mix(litCol, uFogColor, clamp(fogFactor * 0.75, 0.0, 1.0));

  gl_FragColor = vec4(litCol, clamp(alpha, 0.0, 0.34));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 3A. High-Speed Superhero Aerodynamic Wind Ribbons Shaders
// ---------------------------------------------------------------------------

const WIND_RIBBON_VERTEX_SHADER = /* glsl */ `
attribute vec4 aRibbonSeed;  // x = theta, y = radius, z = axialPhase, w = length
attribute vec4 aRibbonProps; // x = speedMult, y = width, z = swirlAmp, w = brightness

uniform float uTime;
uniform float uFlowDist;
uniform vec3 uCenter;
uniform vec3 uFlowForward;
uniform vec3 uFlowRight;
uniform vec3 uFlowUp;
uniform float uIntensity;
uniform float uDiveAmount;

varying vec2 vUv;
varying float vAlpha;
varying float vBrightness;

void main() {
  // uv.x runs 0..1 from ribbon head to tail, position.y is -0.5..0.5 across width
  float u = uv.x;
  float side = position.y;

  float cycle = fract(aRibbonSeed.z - uFlowDist * 0.023 * aRibbonProps.x);
  float zHead = mix(-28.0, 18.0, cycle);

  float ribbonLen = aRibbonSeed.w * (1.0 + uDiveAmount * 0.95);
  float zAxial = zHead - u * ribbonLen;

  // Tightens slightly into an aerodynamic dive tunnel when diving
  float radialScale = mix(1.0, 0.66, uDiveAmount);
  float rBase = aRibbonSeed.y * radialScale;
  float theta = aRibbonSeed.x + u * 0.22 * aRibbonProps.z;

  // Subtle slipstream turbulence wave along ribbon length
  float wavePhase = u * 4.4 - uTime * 7.5 + aRibbonSeed.x * 3.0;
  float waveA = sin(wavePhase) * aRibbonProps.z * (0.35 + 0.65 * u);
  float waveB = cos(wavePhase * 0.78 + 1.1) * aRibbonProps.z * 0.6;

  vec3 radialDir = uFlowRight * cos(theta) + uFlowUp * sin(theta);
  vec3 tangDir   = -uFlowRight * sin(theta) + uFlowUp * cos(theta);

  vec3 spinePos = uCenter
    + uFlowForward * zAxial
    + radialDir * (rBase + waveA)
    + tangDir * waveB;

  // Taper width to razor-sharp aerodynamic tips
  float taper = sin(u * 3.14159265);
  float ribbonWidth = aRibbonProps.y * (1.0 + uDiveAmount * 0.55) * (0.25 + 0.75 * taper);

  // View-aligned cross axis perpendicular to flow direction (stereo VR safe)
  vec3 toCam = cameraPosition - spinePos;
  float camDist = length(toCam);
  vec3 viewDir = toCam / max(camDist, 0.001);
  vec3 crossAxis = cross(viewDir, uFlowForward);
  float crossLen = length(crossAxis);
  crossAxis = crossLen > 0.001 ? crossAxis / crossLen : tangDir;

  vec3 worldPos = spinePos + crossAxis * (side * ribbonWidth);

  // Fade cleanly at corridor entry/exit and near camera eyes
  float cycleFade = smoothstep(0.0, 0.16, cycle) * (1.0 - smoothstep(0.80, 1.0, cycle));
  float nearFade = smoothstep(1.3, 3.2, camDist);

  vUv = vec2(u, side + 0.5);
  vAlpha = cycleFade * nearFade * uIntensity;
  vBrightness = aRibbonProps.w;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const WIND_RIBBON_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uDiveAmount;

varying vec2 vUv;
varying float vAlpha;
varying float vBrightness;

void main() {
  if (vAlpha < 0.004) discard;

  float across = 1.0 - abs(vUv.y * 2.0 - 1.0);
  across = pow(max(across, 1e-5), 2.2);

  float along = smoothstep(0.0, 0.28, vUv.x) * (1.0 - smoothstep(0.65, 1.0, vUv.x));
  float alpha = across * along * vAlpha * (0.20 + 0.14 * uDiveAmount);
  if (alpha < 0.003) discard;

  vec3 airTint = mix(vec3(0.86, 0.93, 1.0), uSunColor * 0.45 + vec3(0.62, 0.72, 0.85), 0.35);
  vec3 diveTint = mix(airTint, vec3(0.76, 0.91, 1.0), uDiveAmount * 0.45);
  vec3 color = mix(diveTint, uFogColor + vec3(0.35), 0.18) * vBrightness;

  gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.48));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 3B. Dive-Bomb Compressible Vapor Shock-Cone Arcs Shaders
// ---------------------------------------------------------------------------

const DIVE_CONE_VERTEX_SHADER = /* glsl */ `
attribute vec4 aConePhase; // x = phaseOffset (0..1), y = scaleMult, z = spinSpeed, w = seed

uniform float uTime;
uniform vec3 uCenter;
uniform vec3 uFlowForward;
uniform vec3 uFlowRight;
uniform vec3 uFlowUp;
uniform float uDiveIntensity;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying float vAlpha;
varying float vSeed;

void main() {
  float cycle = fract(uTime * 1.85 + aConePhase.x);
  float expand = mix(0.62, 2.35, pow(max(cycle, 1e-5), 0.78)) * aConePhase.y;
  float axialOffset = mix(0.85, -7.8, cycle);

  float spin = uTime * aConePhase.z + aConePhase.w * 6.283;
  float cs = cos(spin);
  float sn = sin(spin);
  vec3 localPos = vec3(
    (position.x * cs - position.y * sn) * expand,
    (position.x * sn + position.y * cs) * expand,
    position.z * (1.0 + cycle * 0.55) + axialOffset
  );

  vec3 rawLocalNorm = vec3(
    normal.x * cs - normal.y * sn,
    normal.x * sn + normal.y * cs,
    normal.z
  );
  float localNormLen = length(rawLocalNorm);
  vec3 localNorm = localNormLen > 1e-5 ? rawLocalNorm / localNormLen : vec3(0.0, 1.0, 0.0);

  vec3 worldPos = uCenter
    + uFlowRight * localPos.x
    + uFlowUp * localPos.y
    + uFlowForward * localPos.z;

  vec3 rawWorldNorm =
    uFlowRight * localNorm.x +
    uFlowUp * localNorm.y +
    uFlowForward * localNorm.z;
  float worldNormLen = length(rawWorldNorm);
  vec3 worldNorm = worldNormLen > 1e-5 ? rawWorldNorm / worldNormLen : vec3(0.0, 1.0, 0.0);

  float lifeFade = smoothstep(0.0, 0.16, cycle) * (1.0 - smoothstep(0.48, 1.0, cycle));

  vUv = uv;
  vWorldNormal = worldNorm;
  vWorldPos = worldPos;
  vAlpha = lifeFade * uDiveIntensity;
  vSeed = aConePhase.w;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const DIVE_CONE_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunColor;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying float vAlpha;
varying float vSeed;

${GLSL_NOISE_FBM}

void main() {
  if (vAlpha < 0.004) discard;

  vec3 toCam = cameraPosition - vWorldPos;
  float toCamLen = length(toCam);
  vec3 V = toCamLen > 1e-4 ? toCam / toCamLen : vec3(0.0, 0.0, 1.0);
  float wnLen = length(vWorldNormal);
  vec3 N = wnLen > 1e-5 ? vWorldNormal / wnLen : vec3(0.0, 1.0, 0.0);
  float ndv = abs(dot(N, V));

  // Grazing Fresnel vapor shell — gossamer aerodynamic edge condensation only
  float fresnel = pow(max(1.0 - ndv, 1e-5), 1.9);
  float axialMask = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.52, 1.0, vUv.y));

  // Streaky condensation vapor noise around cone circumference
  float streakNoise = fbm3(vec2(vUv.x * 14.0 + vSeed * 11.0, vUv.y * 3.5 - uTime * 3.6));
  float wisps = smoothstep(0.28, 0.82, streakNoise);

  float alpha = fresnel * axialMask * wisps * vAlpha * 0.34;
  if (alpha < 0.004) discard;

  vec3 color = mix(vec3(0.84, 0.93, 1.0), uSunColor * 0.5 + vec3(0.65), 0.25);
  gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.42));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 4A. Pooled Volumetric Puff Shaders (Landing Dust, Silk Mist, Dive Vapor)
// ---------------------------------------------------------------------------

const PUFF_VERTEX_SHADER = /* glsl */ `
attribute vec4 aPosScale;   // xyz = world pos, w = size
attribute vec4 aColorAlpha; // rgb = tint, a = alpha
attribute vec2 aRotSeed;    // x = rotation rad, y = noise seed

varying vec2 vUv;
varying vec4 vColorAlpha;
varying float vSeed;
varying vec3 vWorldPos;
varying float vCamDist;

void main() {
  float ca = cos(aRotSeed.x);
  float sa = sin(aRotSeed.x);
  vec2 rotPos = vec2(
    position.x * ca - position.y * sa,
    position.x * sa + position.y * ca
  ) * aPosScale.w;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

  vec3 worldPos = aPosScale.xyz + camRight * rotPos.x + camUp * rotPos.y;
  float camDist = length(cameraPosition - aPosScale.xyz);
  float nearFade = smoothstep(0.6, 1.8, camDist);

  vUv = uv;
  vColorAlpha = vec4(aColorAlpha.rgb, aColorAlpha.a * nearFade);
  vSeed = aRotSeed.y;
  vWorldPos = worldPos;
  vCamDist = camDist;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const PUFF_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;
uniform float uLightningFlash;

varying vec2 vUv;
varying vec4 vColorAlpha;
varying float vSeed;
varying vec3 vWorldPos;
varying float vCamDist;

${GLSL_NOISE_FBM}

void main() {
  if (vColorAlpha.a < 0.004) discard;

  vec2 c = vUv * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;

  vec2 nUv = vUv * 2.8 + vec2(vSeed * 4.31, vSeed * 2.17);
  float n0 = fbm3(nUv);
  float n1 = fbm3(nUv + vec2(0.15, 0.0));
  float n2 = fbm3(nUv + vec2(0.0, 0.15));

  float radial = pow(max(1.0 - r2, 1e-5), 1.65);
  float cloud = radial * smoothstep(0.16, 0.80, n0 * 0.78 + radial * 0.55);
  float alpha = cloud * vColorAlpha.a;
  if (alpha < 0.004) discard;

  vec3 toFrag = vWorldPos - cameraPosition;
  float toFragLen = length(toFrag);
  vec3 viewDir = toFragLen > 1e-4 ? toFrag / toFragLen : vec3(0.0, 0.0, -1.0);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 camFwdRaw = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float camFwdLen = length(camFwdRaw);
  vec3 camFwd = camFwdLen > 1e-4 ? camFwdRaw / camFwdLen : vec3(0.0, 0.0, -1.0);

  vec2 g = vec2(n0 - n1, n0 - n2) * 2.8;
  vec3 rawN = camRight * (c.x * 0.5 + g.x) + camUp * (c.y * 0.5 + g.y + 0.15) - camFwd * 0.85;
  float rawNLen = length(rawN);
  vec3 N = rawNLen > 1e-4 ? rawN / rawNLen : vec3(0.0, 1.0, 0.0);

  float sunDot = dot(N, uSunDir) * 0.5 + 0.5;
  float forwardScatter = pow(max(dot(viewDir, uSunDir), 1e-5), 4.0) * 0.55;

  vec3 lit = vColorAlpha.rgb * (
    uAmbientColor * 0.68 +
    uSunColor * (uSunIntensity * (0.42 * sunDot + 0.35 * forwardScatter)) +
    vec3(0.28, 0.24, 0.22) * uNightEmissive +
    vec3(0.74, 0.86, 1.24) * (uLightningFlash * 0.85)
  );

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  lit = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(lit, clamp(alpha, 0.0, 0.88));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 4B. Pooled Directional Silk Strands / Spray / Debris Shaders
// ---------------------------------------------------------------------------

const STREAK_VERTEX_SHADER = /* glsl */ `
attribute vec4 aHeadPos;    // xyz = world center, w = width
attribute vec4 aTailDirLen; // xyz = unit streak axis, w = length
attribute vec4 aColorAlpha; // rgb = color, a = alpha

varying vec2 vUv;
varying vec4 vColorAlpha;
varying float vCamDist;

void main() {
  vec3 center = aHeadPos.xyz;
  vec3 axis = aTailDirLen.xyz;

  vec3 toCam = cameraPosition - center;
  float camDist = length(toCam);
  vec3 viewDir = toCam / max(camDist, 0.001);

  vec3 side = cross(viewDir, axis);
  float sideLen = length(side);
  side = sideLen > 0.001 ? side / sideLen : vec3(0.0, 1.0, 0.0);

  // Slightly widen at long distances so web-attach silk bursts stay crisp from 40m away
  float width = max(aHeadPos.w, camDist * 0.0018);
  vec3 worldPos = center
    + side * (position.x * width)
    + axis * (position.y * aTailDirLen.w);

  vUv = uv;
  vColorAlpha = aColorAlpha;
  vCamDist = camDist;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const STREAK_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;

varying vec2 vUv;
varying vec4 vColorAlpha;
varying float vCamDist;

void main() {
  if (vColorAlpha.a < 0.004) discard;

  float dx = (vUv.x - 0.5) * 2.0;
  float across = exp(-dx * dx * 6.0);
  float along = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
  float alpha = across * along * vColorAlpha.a;
  if (alpha < 0.005) discard;

  vec3 lighting = uAmbientColor * 0.72 + uSunColor * (uSunIntensity * 0.58) + vec3(0.32, 0.34, 0.40) * uNightEmissive;
  vec3 color = vColorAlpha.rgb * max(lighting, vec3(0.28));

  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  color = mix(color, uFogColor, clamp(fogFactor * 0.75, 0.0, 1.0));

  gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.95));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// 5. Articulated Sculpted NYC Rock Pigeon Shaders (60 Instanced Birds)
// ---------------------------------------------------------------------------

const PIGEON_VERTEX_SHADER = /* glsl */ `
attribute vec3 aPlumage;    // anatomical vertex plumage color (linear RGB)
attribute vec3 aWingWeight; // x = signed span (-1..+1), y = outer primary bend (0..1), z = neck iridescence mask
attribute vec4 aFlapState;  // x = flapPhase, y = flapAmp, z = wingSweep, w = plumageVar

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vPlumage;
varying float vIridescence;
varying float vWingSpan;
varying float vCamDist;

void main() {
  vec3 pos = position;
  vec3 nrm = normal;

  float signedSpan = aWingWeight.x;
  float absSpan = abs(signedSpan);

  if (absSpan > 0.001) {
    float sideSign = signedSpan >= 0.0 ? 1.0 : -1.0;
    float phase = aFlapState.x;
    float amp = aFlapState.y;
    float sweep = aFlapState.z;

    // Two-joint realistic avian wingbeat: inner humerus + phase-lagged primary feathers
    float innerAngle = sin(phase) * 0.74 * amp + 0.14 * (1.0 - min(amp, 1.0));
    float outerLag = sin(phase - 0.76) * 0.52 * amp * aWingWeight.y;
    float totalAngle = (innerAngle + outerLag) * sideSign;

    // Subtle wingtip pronation/supination twist during downstroke/upstroke
    float chordTwist = cos(phase) * 0.16 * amp * absSpan;

    float shoulderX = 0.05376 * sideSign;
    float shoulderY = 0.01536;
    float rx = pos.x - shoulderX;
    float ry = pos.y - shoulderY;

    float ct = cos(totalAngle);
    float st = sin(totalAngle);
    float rotX = rx * ct - ry * st;
    float rotY = rx * st + ry * ct;

    pos.x = shoulderX + rotX;
    pos.y = shoulderY + rotY + chordTwist * pos.z * 0.5;
    // Aerodynamic wing sweep-back during high-speed banks & glides
    pos.z -= sweep * absSpan * 0.13 + sin(phase) * 0.032 * amp * absSpan;

    // Rotate wing normal smoothly so sunlight flashes across beating feathers
    float nX = nrm.x * ct - nrm.y * st;
    float nY = nrm.x * st + nrm.y * ct;
    vec3 rotN = vec3(nX, nY, nrm.z);
    float rotNLen = length(rotN);
    nrm = rotNLen > 1e-5 ? rotN / rotNLen : vec3(0.0, 1.0, 0.0);
  } else {
    // Subtle flight body heave counter-phase to wingbeat
    pos.y -= sin(aFlapState.x) * 0.014 * aFlapState.y;
  }

  #ifdef USE_INSTANCING
    mat4 instMat = instanceMatrix;
  #else
    mat4 instMat = mat4(1.0);
  #endif

  vec4 worldPos4 = modelMatrix * instMat * vec4(pos, 1.0);
  mat3 worldRot = mat3(modelMatrix) * mat3(instMat);

  #ifdef USE_INSTANCING_COLOR
    vec3 instTint = instanceColor;
  #else
    vec3 instTint = vec3(1.0);
  #endif

  vWorldPos = worldPos4.xyz;
  vec3 rawWorldN = worldRot * nrm;
  float rawWorldNLen = length(rawWorldN);
  vWorldNormal = rawWorldNLen > 1e-5 ? rawWorldN / rawWorldNLen : vec3(0.0, 1.0, 0.0);
  vPlumage = aPlumage * instTint;
  vIridescence = aWingWeight.z;
  vWingSpan = absSpan;
  vCamDist = length(cameraPosition - worldPos4.xyz);

  gl_Position = projectionMatrix * viewMatrix * worldPos4;
}
`;

const PIGEON_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vPlumage;
varying float vIridescence;
varying float vWingSpan;
varying float vCamDist;

void main() {
  float wnLen = length(vWorldNormal);
  vec3 N = wnLen > 1e-5 ? vWorldNormal / wnLen : vec3(0.0, 1.0, 0.0);
  if (!gl_FrontFacing) N = -N;
  vec3 toCam = cameraPosition - vWorldPos;
  float toCamLen = length(toCam);
  vec3 V = toCamLen > 1e-4 ? toCam / toCamLen : vec3(0.0, 0.0, 1.0);
  float sunLen = length(uSunDir);
  vec3 L = sunLen > 1e-5 ? uSunDir / sunLen : vec3(0.0, 1.0, 0.0);

  float ndl = max(dot(N, L), 0.0);
  float wrapDiffuse = max(0.0, (dot(N, L) + 0.25) / 1.25);

  // Subtle feather translucency on thin primary tips when backlit by sun
  float backlit = max(dot(-N, L), 0.0) * pow(max(dot(-V, L), 1e-5), 2.5) * vWingSpan * 0.35;

  // Soft feather specular sheen (Blinn-Phong / GGX-inspired)
  vec3 rawH = L + V;
  float hLen = length(rawH);
  vec3 H = hLen > 1e-5 ? rawH / hLen : N;
  float spec = pow(max(dot(N, H), 1e-5), 22.0) * (0.14 + 0.26 * vIridescence);

  // Rock pigeon iridescent emerald-green / magenta-violet neck sheen
  vec3 albedo = vPlumage;
  if (vIridescence > 0.05) {
    float fresnel = pow(max(1.0 - max(dot(N, V), 0.0), 1e-5), 2.2);
    vec3 irid = mix(vec3(0.06, 0.38, 0.22), vec3(0.36, 0.10, 0.34), fresnel);
    albedo = mix(albedo, irid, vIridescence * (0.45 + 0.45 * fresnel));
  }

  // Hemisphere sky / Manhattan canyon ground bounce
  float hemi = N.y * 0.5 + 0.5;
  vec3 skyBounce = uAmbientColor * mix(0.45, 1.05, hemi);
  // Warm city street under-glow at night so wheeling flocks remain readable in neon rain night
  vec3 cityUpGlow = vec3(0.85, 0.58, 0.35) * (1.0 - hemi) * uNightEmissive * 0.42;

  vec3 color = albedo * (skyBounce + cityUpGlow + uSunColor * (uSunIntensity * (wrapDiffuse * 0.92 + backlit)))
             + uSunColor * (uSunIntensity * spec * ndl);

  // Grazing golden/sky rim highlight on wing silhouette
  float rim = pow(max(1.0 - max(dot(N, V), 0.0), 1e-5), 3.2) * (0.18 + 0.22 * ndl);
  color += (uSunColor * 0.55 + uAmbientColor * 0.45) * rim;

  // Exponential squared Manhattan atmospheric fog
  float fogFactor = 1.0 - exp(-vCamDist * vCamDist * uFogDensity * uFogDensity);
  color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// Procedural Geometry Builders
// ---------------------------------------------------------------------------

function createCenteredQuadBase(): {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
} {
  return {
    positions: new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
    ]),
    uvs: new Float32Array([
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  };
}

function createHorizontalQuadBase(): {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
} {
  return {
    positions: new Float32Array([
      -0.5, 0, -0.5,
       0.5, 0, -0.5,
       0.5, 0,  0.5,
      -0.5, 0,  0.5,
    ]),
    uvs: new Float32Array([
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ]),
    indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
  };
}

function createRibbonBase(segments: number): {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
} {
  const verts = (segments + 1) * 2;
  const positions = new Float32Array(verts * 3);
  const uvs = new Float32Array(verts * 2);
  const indices = new Uint16Array(segments * 6);

  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const vIdx = i * 2;
    // Bottom edge
    positions[vIdx * 3] = u;
    positions[vIdx * 3 + 1] = -0.5;
    positions[vIdx * 3 + 2] = 0;
    uvs[vIdx * 2] = u;
    uvs[vIdx * 2 + 1] = 0;

    // Top edge
    positions[(vIdx + 1) * 3] = u;
    positions[(vIdx + 1) * 3 + 1] = 0.5;
    positions[(vIdx + 1) * 3 + 2] = 0;
    uvs[(vIdx + 1) * 2] = u;
    uvs[(vIdx + 1) * 2 + 1] = 1;
  }

  let idxOff = 0;
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices[idxOff++] = a;
    indices[idxOff++] = c;
    indices[idxOff++] = b;
    indices[idxOff++] = b;
    indices[idxOff++] = c;
    indices[idxOff++] = d;
  }

  return { positions, uvs, indices };
}

function createDiveShockConeBase(radialSegs: number, axialRings: number): {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
} {
  const ringVerts = radialSegs + 1;
  const totalVerts = (axialRings + 1) * ringVerts;
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint16Array(axialRings * radialSegs * 6);

  const coneLen = 3.2;
  for (let r = 0; r <= axialRings; r++) {
    const v = r / axialRings; // 0 = front tip, 1 = wide trailing skirt
    const z = -v * coneLen;
    // Curved ogive/Mach-cone profile
    const radius = 0.72 + Math.pow(v, 0.82) * 2.15;
    const slopeDrDz = (0.82 * Math.pow(Math.max(v, 0.02), -0.18) * 2.15) / coneLen;
    const nz = slopeDrDz;
    const nInv = 1.0 / Math.hypot(1.0, nz);

    for (let s = 0; s <= radialSegs; s++) {
      const u = s / radialSegs;
      const theta = u * Math.PI * 2.0;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);

      const vi = r * ringVerts + s;
      positions[vi * 3] = ct * radius;
      positions[vi * 3 + 1] = st * radius;
      positions[vi * 3 + 2] = z;

      normals[vi * 3] = ct * nInv;
      normals[vi * 3 + 1] = st * nInv;
      normals[vi * 3 + 2] = nz * nInv;

      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  let off = 0;
  for (let r = 0; r < axialRings; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = r * ringVerts + s;
      const b = a + 1;
      const c = (r + 1) * ringVerts + s;
      const d = c + 1;
      indices[off++] = a;
      indices[off++] = c;
      indices[off++] = b;
      indices[off++] = b;
      indices[off++] = c;
      indices[off++] = d;
    }
  }

  return { positions, normals, uvs, indices };
}

/**
 * Builds an anatomically sculpted NYC Rock Pigeon (Columba livia) mesh:
 *  - Multi-station lofted aerodynamic torso, puffed chest, curved neck, head & beak
 *  - Cambered airfoil left & right articulated wings with carpal wrist bend & swept primary tips
 *  - Fanned overlapping tail feathers with terminal band
 *  - Per-vertex rock-pigeon plumage (blue-grey mantle, twin black wing bars, white rump, dark primaries, iridescent neck)
 *  - Custom aWingWeight attribute for smooth 2-joint GPU wingbeat kinematics
 */
function buildSculptedPigeonGeometry(): THREE.BufferGeometry {
  const posArr: number[] = [];
  const plumageArr: number[] = [];
  const wingWeightArr: number[] = [];
  const idxArr: number[] = [];

  const pushVertex = (
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    spanWeight: number,
    outerBend: number,
    iridescence: number
  ): number => {
    const id = posArr.length / 3;
    posArr.push(x, y, z);
    plumageArr.push(r, g, b);
    wingWeightArr.push(spanWeight, outerBend, iridescence);
    return id;
  };

  // --- 1. Lofted Anatomical Fuselage (Beak -> Head -> Neck -> Chest -> Rump -> Tail Root) ---
  // Scaled ~1.28x real pigeon so flocks read crisply across Midtown canyons (body ~0.46m, wingspan ~0.92m)
  const scale = 1.28;
  interface FuselageStation {
    z: number;
    cy: number;
    rx: number;
    ry: number;
    topRGB: [number, number, number];
    botRGB: [number, number, number];
    irid: number;
  }

  const stations: FuselageStation[] = [
    { z: 0.215, cy: 0.036, rx: 0.0025, ry: 0.0022, topRGB: [0.06, 0.06, 0.07], botRGB: [0.05, 0.05, 0.06], irid: 0.0 },
    { z: 0.182, cy: 0.041, rx: 0.009, ry: 0.008, topRGB: [0.52, 0.52, 0.54], botRGB: [0.10, 0.10, 0.11], irid: 0.0 }, // pale cere
    { z: 0.156, cy: 0.049, rx: 0.022, ry: 0.022, topRGB: [0.14, 0.16, 0.20], botRGB: [0.18, 0.20, 0.24], irid: 0.15 }, // crown
    { z: 0.125, cy: 0.045, rx: 0.025, ry: 0.024, topRGB: [0.15, 0.18, 0.22], botRGB: [0.20, 0.22, 0.26], irid: 0.55 }, // head back
    { z: 0.095, cy: 0.030, rx: 0.028, ry: 0.026, topRGB: [0.14, 0.24, 0.21], botRGB: [0.22, 0.16, 0.24], irid: 1.0 },  // iridescent neck
    { z: 0.064, cy: 0.015, rx: 0.042, ry: 0.038, topRGB: [0.24, 0.28, 0.34], botRGB: [0.26, 0.24, 0.30], irid: 0.75 }, // collar
    { z: 0.026, cy: 0.000, rx: 0.056, ry: 0.046, topRGB: [0.26, 0.31, 0.38], botRGB: [0.30, 0.34, 0.40], irid: 0.1 },  // full breast
    { z: -0.020, cy: -0.003, rx: 0.058, ry: 0.044, topRGB: [0.28, 0.33, 0.40], botRGB: [0.34, 0.38, 0.44], irid: 0.0 }, // mantle
    { z: -0.068, cy: -0.001, rx: 0.048, ry: 0.035, topRGB: [0.32, 0.37, 0.44], botRGB: [0.36, 0.40, 0.46], irid: 0.0 },
    { z: -0.112, cy: 0.003, rx: 0.034, ry: 0.024, topRGB: [0.76, 0.78, 0.82], botRGB: [0.30, 0.34, 0.40], irid: 0.0 }, // iconic white rump
    { z: -0.146, cy: 0.006, rx: 0.020, ry: 0.013, topRGB: [0.58, 0.62, 0.68], botRGB: [0.24, 0.28, 0.34], irid: 0.0 },
    { z: -0.168, cy: 0.007, rx: 0.012, ry: 0.007, topRGB: [0.22, 0.26, 0.32], botRGB: [0.20, 0.24, 0.29], irid: 0.0 },
  ];

  const radialSegs = 10;
  const ringStarts: number[] = [];

  for (let s = 0; s < stations.length; s++) {
    const st = stations[s];
    ringStarts.push(posArr.length / 3);
    for (let k = 0; k <= radialSegs; k++) {
      const theta = (k / radialSegs) * Math.PI * 2.0;
      const ct = Math.cos(theta);
      const sn = Math.sin(theta);
      const x = ct * st.rx * scale;
      // Slightly fuller keel underneath chest
      const keel = sn < 0 ? 1.08 : 0.96;
      const y = (st.cy + sn * st.ry * keel) * scale;
      const z = st.z * scale;
      const topMix = sn * 0.5 + 0.5;
      const r = st.botRGB[0] + (st.topRGB[0] - st.botRGB[0]) * topMix;
      const g = st.botRGB[1] + (st.topRGB[1] - st.botRGB[1]) * topMix;
      const b = st.botRGB[2] + (st.topRGB[2] - st.botRGB[2]) * topMix;
      pushVertex(x, y, z, r, g, b, 0, 0, st.irid * (0.45 + 0.55 * Math.abs(ct)));
    }
  }

  for (let s = 0; s < stations.length - 1; s++) {
    const r0 = ringStarts[s];
    const r1 = ringStarts[s + 1];
    for (let k = 0; k < radialSegs; k++) {
      const a = r0 + k;
      const b = r0 + k + 1;
      const c = r1 + k;
      const d = r1 + k + 1;
      // Verified outward CCW winding for z0 > z1
      idxArr.push(a, c, b, b, c, d);
    }
  }

  // Cap beak tip
  const beakTip = pushVertex(0, 0.035 * scale, 0.228 * scale, 0.05, 0.05, 0.06, 0, 0, 0);
  for (let k = 0; k < radialSegs; k++) {
    idxArr.push(beakTip, ringStarts[0] + k, ringStarts[0] + k + 1);
  }

  // --- 2. Sculpted Fanned Tail Feathers (Closed Thin Cambered Fan with Terminal Dark Band) ---
  const tailRings = [
    { z: -0.145, halfW: 0.018, y: 0.007, thick: 0.0055, rgb: [0.24, 0.29, 0.36] as [number, number, number] },
    { z: -0.195, halfW: 0.038, y: 0.008, thick: 0.0045, rgb: [0.25, 0.30, 0.37] as [number, number, number] },
    { z: -0.242, halfW: 0.054, y: 0.006, thick: 0.0035, rgb: [0.20, 0.24, 0.30] as [number, number, number] },
    { z: -0.278, halfW: 0.058, y: 0.004, thick: 0.0025, rgb: [0.04, 0.045, 0.055] as [number, number, number] }, // dark tail band
    { z: -0.292, halfW: 0.042, y: 0.003, thick: 0.0012, rgb: [0.035, 0.04, 0.05] as [number, number, number] },
  ];

  // Closed 8-point cross-section around tail width for crisp top & bottom normals
  const tailProfSegs = 8;
  const tailRingStarts: number[] = [];
  for (let r = 0; r < tailRings.length; r++) {
    const tr = tailRings[r];
    tailRingStarts.push(posArr.length / 3);
    for (let k = 0; k <= tailProfSegs; k++) {
      const ang = (k / tailProfSegs) * Math.PI * 2.0;
      const x = Math.cos(ang) * tr.halfW * scale;
      // Subtle downward arch at fan edges
      const arch = -0.003 * Math.cos(ang) * Math.cos(ang);
      const y = (tr.y + arch + Math.sin(ang) * tr.thick) * scale;
      const z = (tr.z + Math.abs(Math.cos(ang)) * (r >= 3 ? 0.008 : 0.0)) * scale;
      pushVertex(x, y, z, tr.rgb[0], tr.rgb[1], tr.rgb[2], 0, 0, 0);
    }
  }

  for (let r = 0; r < tailRings.length - 1; r++) {
    const r0 = tailRingStarts[r];
    const r1 = tailRingStarts[r + 1];
    for (let k = 0; k < tailProfSegs; k++) {
      const a = r0 + k;
      const b = r0 + k + 1;
      const c = r1 + k;
      const d = r1 + k + 1;
      idxArr.push(a, c, b, b, c, d);
    }
  }

  // --- 3. Sculpted Articulated Cambered Airfoil Wings (Left +X and Right -X) ---
  interface WingStation {
    spanX: number;     // distance from centerline before scale
    leadZ: number;     // leading edge Z
    trailZ: number;    // trailing edge Z
    yOff: number;      // dihedral / cambered arch offset
    thick: number;     // airfoil max thickness
    spanWeight: number; // 0..1
    outerBend: number; // 0..1 (primary wrist flex)
    upperRGB: [number, number, number];
    barRGB: [number, number, number]; // trailing half color (creates twin black wing bars!)
    lowerRGB: [number, number, number];
  }

  const wingStations: WingStation[] = [
    { spanX: 0.042, leadZ: 0.056, trailZ: -0.068, yOff: 0.012, thick: 0.015, spanWeight: 0.0, outerBend: 0.0, upperRGB: [0.28, 0.33, 0.40], barRGB: [0.22, 0.26, 0.32], lowerRGB: [0.52, 0.56, 0.62] },
    { spanX: 0.105, leadZ: 0.074, trailZ: -0.086, yOff: 0.018, thick: 0.013, spanWeight: 0.20, outerBend: 0.0, upperRGB: [0.34, 0.40, 0.48], barRGB: [0.045, 0.05, 0.06], lowerRGB: [0.58, 0.62, 0.68] }, // inner black wing bar
    { spanX: 0.168, leadZ: 0.082, trailZ: -0.090, yOff: 0.022, thick: 0.011, spanWeight: 0.40, outerBend: 0.06, upperRGB: [0.36, 0.42, 0.50], barRGB: [0.04, 0.045, 0.055], lowerRGB: [0.56, 0.60, 0.66] }, // carpal wrist + second bar
    { spanX: 0.232, leadZ: 0.068, trailZ: -0.082, yOff: 0.020, thick: 0.0085, spanWeight: 0.60, outerBend: 0.34, upperRGB: [0.24, 0.29, 0.36], barRGB: [0.06, 0.07, 0.09], lowerRGB: [0.42, 0.46, 0.52] },
    { spanX: 0.295, leadZ: 0.040, trailZ: -0.072, yOff: 0.016, thick: 0.006, spanWeight: 0.80, outerBend: 0.68, upperRGB: [0.08, 0.09, 0.12], barRGB: [0.05, 0.055, 0.07], lowerRGB: [0.22, 0.25, 0.30] }, // dark primary tips
    { spanX: 0.348, leadZ: 0.004, trailZ: -0.056, yOff: 0.014, thick: 0.0035, spanWeight: 0.94, outerBend: 0.92, upperRGB: [0.055, 0.06, 0.075], barRGB: [0.04, 0.045, 0.055], lowerRGB: [0.16, 0.18, 0.22] },
    { spanX: 0.372, leadZ: -0.022, trailZ: -0.042, yOff: 0.015, thick: 0.0016, spanWeight: 1.0, outerBend: 1.0, upperRGB: [0.045, 0.05, 0.065], barRGB: [0.04, 0.045, 0.055], lowerRGB: [0.12, 0.14, 0.18] },
  ];

  // Closed 6-point cambered airfoil loop: Leading(0) -> UpperFront(1) -> UpperRear(2) -> Trailing(3) -> LowerRear(4) -> LowerFront(5) -> Leading(6)
  const airfoilChordU = [0.0, 0.28, 0.68, 1.0, 0.68, 0.28, 0.0];
  const airfoilYMult = [0.0, 1.0, 0.62, 0.0, -0.18, -0.35, 0.0];
  const airfoilIsUpper = [1, 1, 1, 1, 0, 0, 1];
  const airfoilSegs = 6;

  for (let side = 0; side < 2; side++) {
    const sideSign = side === 0 ? 1.0 : -1.0; // 0 = Left (+X), 1 = Right (-X)
    const wingRingStarts: number[] = [];

    for (let s = 0; s < wingStations.length; s++) {
      const ws = wingStations[s];
      wingRingStarts.push(posArr.length / 3);
      for (let k = 0; k <= airfoilSegs; k++) {
        const cu = airfoilChordU[k];
        const z = (ws.leadZ + (ws.trailZ - ws.leadZ) * cu) * scale;
        const y = (ws.yOff + airfoilYMult[k] * ws.thick) * scale;
        const x = ws.spanX * sideSign * scale;

        let rgb: [number, number, number];
        if (airfoilIsUpper[k] === 0) {
          rgb = ws.lowerRGB;
        } else if (cu >= 0.55) {
          rgb = ws.barRGB;
        } else {
          rgb = ws.upperRGB;
        }
        pushVertex(x, y, z, rgb[0], rgb[1], rgb[2], ws.spanWeight * sideSign, ws.outerBend, 0);
      }
    }

    for (let s = 0; s < wingStations.length - 1; s++) {
      const r0 = wingRingStarts[s];
      const r1 = wingRingStarts[s + 1];
      for (let k = 0; k < airfoilSegs; k++) {
        const a = r0 + k;
        const b = r0 + k + 1;
        const c = r1 + k;
        const d = r1 + k + 1;
        if (sideSign > 0) {
          // Verified outward CCW for +X wing
          idxArr.push(a, c, b, b, c, d);
        } else {
          // Mirrored winding for -X wing
          idxArr.push(a, b, c, b, d, c);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  geometry.setAttribute('aPlumage', new THREE.Float32BufferAttribute(plumageArr, 3));
  geometry.setAttribute('aWingWeight', new THREE.Float32BufferAttribute(wingWeightArr, 3));
  geometry.setIndex(idxArr);
  geometry.computeVertexNormals();
  return geometry;
}

// ---------------------------------------------------------------------------
// Main System Class
// ---------------------------------------------------------------------------

export class WeatherAndVfxSystem {
  public onLightningStrike?: (distanceM: number, intensity: number) => void;

  private readonly scene: THREE.Scene;
  private readonly root: THREE.Group;

  // Deterministic fast PRNG state (zero allocations)
  private rngState = 0x51a7f3c9;

  // Scratch math objects (zero per-frame heap allocations)
  private readonly _v0 = new THREE.Vector3();
  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();
  private readonly _v4 = new THREE.Vector3();
  private readonly _sunDir = new THREE.Vector3(0.4, 0.7, 0.5);
  private readonly _windVel = new THREE.Vector3(2.8, 0.0, -2.1);
  private readonly _lastPlayerPos = new THREE.Vector3(0, 95, 0);
  private readonly _lastPlayerVel = new THREE.Vector3(0, 0, 0);
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _up = new THREE.Vector3(0, 1, 0);
  private readonly _fallbackUp = new THREE.Vector3(1, 0, 0);

  // Integrated modular wind advection offsets (C1-smooth under shifting gusts, zero float32 drift)
  private rainWindOffX = 0;
  private rainWindOffZ = 0;
  private curtainWindOffX = 0;
  private curtainWindOffZ = 0;
  private snowWindOffX = 0;
  private snowWindOffZ = 0;
  private mistWindOffX = 0;
  private mistWindOffZ = 0;

  // Cached environmental state & runtime performance budgets (Quest 3S / PC tiers)
  private lastWetness = 0;
  private lastRainIntensity = 0;
  private lastSnowIntensity = 0;
  private lastFogHeightDensity = 0;
  private lastWeather: LightingState['weather'] = undefined;
  private liveLightningFlash = 0;
  private initializedNearPlayer = false;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private maxRainParticles = RAIN_PARTICLE_COUNT;
  private maxRainCurtains = RAIN_CURTAIN_COUNT;
  private maxSplashRings = RAIN_SPLASH_RING_COUNT;
  private maxSnowParticles = SNOW_PARTICLE_COUNT;
  private maxMistSheets = MIST_SHEET_COUNT;
  private maxSteamPlumes = ACTIVE_STEAM_COLUMNS;

  // --- 1. Manhattan Street Steam Plumes ---
  private readonly steamCatalogX: Float32Array;
  private readonly steamCatalogZ: Float32Array;
  private readonly steamCatalogDistSq: Float32Array;
  private readonly steamCatalogSelected: Uint8Array;
  private readonly activeSteamSlots: Int16Array;
  private readonly steamOriginData: Float32Array;
  private readonly steamStyleData: Float32Array;
  private readonly steamOriginAttr: THREE.InstancedBufferAttribute;
  private readonly steamStyleAttr: THREE.InstancedBufferAttribute;
  private readonly steamGeometry: THREE.InstancedBufferGeometry;
  private readonly steamMaterial: THREE.ShaderMaterial;
  private readonly steamMesh: THREE.Mesh;
  private steamRefreshAccum = 99.0;
  private steamLastCheckX = 1e9;
  private steamLastCheckZ = 1e9;

  // --- 2A. GPU-Animated Falling Rain Streaks ---
  private readonly rainGeometry: THREE.InstancedBufferGeometry;
  private readonly rainMaterial: THREE.ShaderMaterial;
  private readonly rainMesh: THREE.Mesh;
  private readonly rainSmoothedVel = new THREE.Vector3();

  // --- 2B. GPU Instanced Volumetric Rain Curtain Sheets ---
  private readonly rainCurtainGeometry: THREE.InstancedBufferGeometry;
  private readonly rainCurtainMaterial: THREE.ShaderMaterial;
  private readonly rainCurtainMesh: THREE.Mesh;

  // --- 2C. 3D Rain Splash Ripple Rings & Pooled Micro-Spray ---
  private readonly splashRingGeometry: THREE.InstancedBufferGeometry;
  private readonly splashRingMaterial: THREE.ShaderMaterial;
  private readonly splashRingMesh: THREE.Mesh;
  private splashSurfaceY = 12.0;
  private splashSurfaceAlpha = 0.0;
  private splashStableTimer = 0.0;
  private prevPlayerY = 95.0;
  private rainSplashAccum = 0.0;

  // --- 2D. 3D Procedural Branching Volumetric Lightning Bolts ---
  private readonly lightningPosData = new Float32Array(MAX_LIGHTNING_SEGMENTS * 4 * 3);
  private readonly lightningDirData = new Float32Array(MAX_LIGHTNING_SEGMENTS * 4 * 3);
  private readonly lightningParamData = new Float32Array(MAX_LIGHTNING_SEGMENTS * 4 * 4);
  private readonly lightningPosAttr: THREE.BufferAttribute;
  private readonly lightningDirAttr: THREE.BufferAttribute;
  private readonly lightningParamAttr: THREE.BufferAttribute;
  private readonly lightningGeometry: THREE.BufferGeometry;
  private readonly lightningMaterial: THREE.ShaderMaterial;
  private readonly lightningMesh: THREE.Mesh;
  private readonly boltPtsX = new Float32Array(64);
  private readonly boltPtsY = new Float32Array(64);
  private readonly boltPtsZ = new Float32Array(64);
  private readonly trunkPtsX = new Float32Array(33);
  private readonly trunkPtsY = new Float32Array(33);
  private readonly trunkPtsZ = new Float32Array(33);
  private lightningSegCount = 0;
  private lightningActive = false;
  private lightningAge = 99.0;
  private lightningStrikeStrength = 1.0;
  private lightningFlashIntensity = 0.0;
  private lightningCooldown = 2.4;
  private readonly lightningDir = new THREE.Vector3(0.0, 1.0, 0.0);

  // --- 2E. GPU-Animated 3D Swirling NYC Winter Snowfall ---
  private readonly snowGeometry: THREE.InstancedBufferGeometry;
  private readonly snowMaterial: THREE.ShaderMaterial;
  private readonly snowMesh: THREE.Mesh;
  private readonly snowSmoothedVel = new THREE.Vector3();

  // --- 2F. Low-Altitude Volumetric Street-Canyon Mist & Fog Sheets ---
  private readonly mistGeometry: THREE.InstancedBufferGeometry;
  private readonly mistMaterial: THREE.ShaderMaterial;
  private readonly mistMesh: THREE.Mesh;

  // --- 3. High-Speed Wind Ribbons & Dive Shock Cones ---
  private readonly windGeometry: THREE.InstancedBufferGeometry;
  private readonly windMaterial: THREE.ShaderMaterial;
  private readonly windMesh: THREE.Mesh;
  private readonly diveConeGeometry: THREE.InstancedBufferGeometry;
  private readonly diveConeMaterial: THREE.ShaderMaterial;
  private readonly diveConeMesh: THREE.Mesh;
  private readonly flowForward = new THREE.Vector3(0, 0, -1);
  private readonly flowRight = new THREE.Vector3(1, 0, 0);
  private readonly flowUp = new THREE.Vector3(0, 1, 0);
  private windFlowDist = 0;
  private diveVaporAccum = 0;
  private diveVaporParity = 1;

  // --- 4A. Pooled Volumetric Puffs (Landing Dust, Silk Mist, Dive Vapor) ---
  private readonly puffPosX = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffPosY = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffPosZ = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffVelX = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffVelY = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffVelZ = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffAge = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffMaxAge = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffStartScale = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffEndScale = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffRot = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffRotSpeed = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffDrag = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffGravity = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffColR = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffColG = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffColB = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffBaseAlpha = new Float32Array(PUFF_POOL_SIZE);
  private readonly puffSeed = new Float32Array(PUFF_POOL_SIZE);
  private puffCursor = 0;
  private puffHasActive = false;
  private activePuffCount = 0;

  private readonly puffGpuPosScale = new Float32Array(PUFF_POOL_SIZE * 4);
  private readonly puffGpuColAlpha = new Float32Array(PUFF_POOL_SIZE * 4);
  private readonly puffGpuRotSeed = new Float32Array(PUFF_POOL_SIZE * 2);
  private readonly puffGpuPosScaleAttr: THREE.InstancedBufferAttribute;
  private readonly puffGpuColAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly puffGpuRotSeedAttr: THREE.InstancedBufferAttribute;
  private readonly puffGeometry: THREE.InstancedBufferGeometry;
  private readonly puffMaterial: THREE.ShaderMaterial;
  private readonly puffMesh: THREE.Mesh;

  // --- 4B. Pooled Directional Streaks (Silk Strands, Wet Spray, Debris) ---
  private readonly streakPosX = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakPosY = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakPosZ = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakVelX = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakVelY = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakVelZ = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakAge = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakMaxAge = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakWidth = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakLenFactor = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakMinLen = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakDrag = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakGravity = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakColR = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakColG = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakColB = new Float32Array(STREAK_POOL_SIZE);
  private readonly streakBaseAlpha = new Float32Array(STREAK_POOL_SIZE);
  private streakCursor = 0;
  private streakHasActive = false;
  private activeStreakCount = 0;

  private readonly streakGpuHead = new Float32Array(STREAK_POOL_SIZE * 4);
  private readonly streakGpuDirLen = new Float32Array(STREAK_POOL_SIZE * 4);
  private readonly streakGpuColAlpha = new Float32Array(STREAK_POOL_SIZE * 4);
  private readonly streakGpuHeadAttr: THREE.InstancedBufferAttribute;
  private readonly streakGpuDirLenAttr: THREE.InstancedBufferAttribute;
  private readonly streakGpuColAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly streakGeometry: THREE.InstancedBufferGeometry;
  private readonly streakMaterial: THREE.ShaderMaterial;
  private readonly streakMesh: THREE.Mesh;

  // --- 5. Manhattan Rooftop Pigeon Flocks (60 Instanced Sculpted Pigeons) ---
  private readonly flockCenterX = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockCenterY = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockCenterZ = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockRadiusX = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockRadiusZ = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockOrbitAngle = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockOrbitSpeed = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockAltAmp = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockTargetX = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockTargetY = new Float32Array(PIGEON_FLOCK_COUNT);
  private readonly flockTargetZ = new Float32Array(PIGEON_FLOCK_COUNT);

  private readonly pPosX = new Float32Array(PIGEON_COUNT);
  private readonly pPosY = new Float32Array(PIGEON_COUNT);
  private readonly pPosZ = new Float32Array(PIGEON_COUNT);
  private readonly pVelX = new Float32Array(PIGEON_COUNT);
  private readonly pVelY = new Float32Array(PIGEON_COUNT);
  private readonly pVelZ = new Float32Array(PIGEON_COUNT);
  private readonly pBank = new Float32Array(PIGEON_COUNT);
  private readonly pFlapPhase = new Float32Array(PIGEON_COUNT);
  private readonly pFlapAmp = new Float32Array(PIGEON_COUNT);
  private readonly pFlapFreq = new Float32Array(PIGEON_COUNT);
  private readonly pGlideTimer = new Float32Array(PIGEON_COUNT);
  private readonly pPanicTimer = new Float32Array(PIGEON_COUNT);
  private readonly pPanicDelay = new Float32Array(PIGEON_COUNT);
  private readonly pScale = new Float32Array(PIGEON_COUNT);
  private readonly pFlockId = new Uint8Array(PIGEON_COUNT);

  private readonly pigeonFlapData = new Float32Array(PIGEON_COUNT * 4);
  private readonly pigeonFlapAttr: THREE.InstancedBufferAttribute;
  private readonly pigeonGeometry: THREE.BufferGeometry;
  private readonly pigeonMaterial: THREE.ShaderMaterial;
  private readonly pigeonMesh: THREE.InstancedMesh;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'WeatherAndVfxRoot';
    this.scene.add(this.root);

    const quadBase = createCenteredQuadBase();

    // =========================================================================
    // 1. Initialize Manhattan Street Steam Plumes (24 columns x 18 puffs)
    // =========================================================================
    const catalogLen = MANHATTAN_STEAM_CATALOG.length;
    this.steamCatalogX = new Float32Array(catalogLen);
    this.steamCatalogZ = new Float32Array(catalogLen);
    this.steamCatalogDistSq = new Float32Array(catalogLen);
    this.steamCatalogSelected = new Uint8Array(catalogLen);
    for (let i = 0; i < catalogLen; i++) {
      const def = MANHATTAN_STEAM_CATALOG[i];
      const [wx, wz] = latLonToXZ(def.lat, def.lon);
      this.steamCatalogX[i] = wx;
      this.steamCatalogZ[i] = wz;
    }

    this.activeSteamSlots = new Int16Array(ACTIVE_STEAM_COLUMNS);
    this.activeSteamSlots.fill(-1);

    this.steamOriginData = new Float32Array(TOTAL_STEAM_PUFFS * 4);
    this.steamStyleData = new Float32Array(TOTAL_STEAM_PUFFS * 4);
    const steamPuffParams = new Float32Array(TOTAL_STEAM_PUFFS * 4);

    for (let col = 0; col < ACTIVE_STEAM_COLUMNS; col++) {
      for (let p = 0; p < PUFFS_PER_STEAM_COLUMN; p++) {
        const idx = col * PUFFS_PER_STEAM_COLUMN + p;
        const off = idx * 4;
        steamPuffParams[off] = (p + this.rand() * 0.45) / PUFFS_PER_STEAM_COLUMN;
        steamPuffParams[off + 1] = 0.14 + this.rand() * 0.08;
        steamPuffParams[off + 2] = this.rand() * 120.0;
        steamPuffParams[off + 3] = 0.55 + this.rand() * 0.85;
      }
    }

    this.steamOriginAttr = new THREE.InstancedBufferAttribute(this.steamOriginData, 4);
    this.steamOriginAttr.setUsage(THREE.DynamicDrawUsage);
    this.steamStyleAttr = new THREE.InstancedBufferAttribute(this.steamStyleData, 4);
    this.steamStyleAttr.setUsage(THREE.DynamicDrawUsage);

    this.steamGeometry = new THREE.InstancedBufferGeometry();
    this.steamGeometry.instanceCount = TOTAL_STEAM_PUFFS;
    this.steamGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.steamGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.steamGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.steamGeometry.setAttribute('aColumnOrigin', this.steamOriginAttr);
    this.steamGeometry.setAttribute('aColumnStyle', this.steamStyleAttr);
    this.steamGeometry.setAttribute('aPuffParams', new THREE.InstancedBufferAttribute(steamPuffParams, 4));

    this.steamMaterial = new THREE.ShaderMaterial({
      vertexShader: STEAM_VERTEX_SHADER,
      fragmentShader: STEAM_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uWindDir: { value: new THREE.Vector2(0.76, -0.65) },
        uSteamBoost: { value: 1.0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x667890) },
        uFogColor: { value: new THREE.Color(0x889bb0) },
        uFogDensity: { value: 0.0005 },
        uNightEmissive: { value: 0.0 },
        uLightningFlash: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.steamMesh = new THREE.Mesh(this.steamGeometry, this.steamMaterial);
    this.steamMesh.name = 'ManhattanSteamPlumes';
    this.steamMesh.frustumCulled = false;
    this.steamMesh.renderOrder = 4;
    this.root.add(this.steamMesh);

    // Seed initial 24 steam plumes around Empire State Building (0, 0)
    this.refreshNearestSteamColumns(0, 0);

    // =========================================================================
    // 2. Initialize GPU-Animated Rain System (up to 2,500 particles in 58m box)
    // =========================================================================
    const rainSeedPos = new Float32Array(RAIN_PARTICLE_COUNT * 3);
    const rainProps = new Float32Array(RAIN_PARTICLE_COUNT * 4);

    // Shuffled stratified 14 x 14 x 13 grid so clamping instanceCount via setBudget()
    // preserves even 3D coverage across the full wrapping volume with zero gaps or slabs
    const gx = 14;
    const gy = 14;
    const gz = 13;
    const totalCells = gx * gy * gz;
    const cellOrder = new Uint16Array(totalCells);
    for (let c = 0; c < totalCells; c++) {
      cellOrder[c] = c;
    }
    for (let c = totalCells - 1; c > 0; c--) {
      const j = Math.floor(this.rand() * (c + 1));
      const tmp = cellOrder[c];
      cellOrder[c] = cellOrder[j];
      cellOrder[j] = tmp;
    }

    const cellX = RAIN_BOX_SIZE / gx;
    const cellY = RAIN_BOX_SIZE / gy;
    const cellZ = RAIN_BOX_SIZE / gz;

    for (let i = 0; i < RAIN_PARTICLE_COUNT; i++) {
      const cell = cellOrder[i];
      const ix = cell % gx;
      const iy = Math.floor(cell / gx) % gy;
      const iz = Math.floor(cell / (gx * gy));

      rainSeedPos[i * 3] = (ix + this.rand()) * cellX;
      rainSeedPos[i * 3 + 1] = (iy + this.rand()) * cellY;
      rainSeedPos[i * 3 + 2] = (iz + this.rand()) * cellZ;

      const off = i * 4;
      rainProps[off] = 21.0 + this.rand() * 8.5;          // fall speed m/s
      rainProps[off + 1] = 0.72 + this.rand() * 0.68;     // sleek streak length m
      rainProps[off + 2] = 0.0085 + this.rand() * 0.0055; // fine filament quad width m
      rainProps[off + 3] = this.rand();                   // sparkle & neon palette seed
    }

    this.rainGeometry = new THREE.InstancedBufferGeometry();
    this.rainGeometry.instanceCount = this.maxRainParticles;
    this.rainGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.rainGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.rainGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.rainGeometry.setAttribute('aSeedPos', new THREE.InstancedBufferAttribute(rainSeedPos, 3));
    this.rainGeometry.setAttribute('aDropProps', new THREE.InstancedBufferAttribute(rainProps, 4));

    this.rainMaterial = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERTEX_SHADER,
      fragmentShader: RAIN_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uBoxCenter: { value: new THREE.Vector3() },
        uPlayerVel: { value: new THREE.Vector3() },
        uWindVel: { value: new THREE.Vector3(2.8, 0.0, -2.1) },
        uWindOffset: { value: new THREE.Vector2() },
        uRainIntensity: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
        uSunColor: { value: new THREE.Color(0xc8d8f0) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x506075) },
        uFogColor: { value: new THREE.Color(0x1a2230) },
        uFogDensity: { value: 0.0006 },
        uNightEmissive: { value: 0 },
        uLightningFlash: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.rainMesh = new THREE.Mesh(this.rainGeometry, this.rainMaterial);
    this.rainMesh.name = 'ManhattanRainSystem';
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 7;
    this.rainMesh.visible = false;
    this.root.add(this.rainMesh);

    // =========================================================================
    // 2B. Initialize Volumetric Rain Curtain Sheets (32 wind-slanted sheets)
    // =========================================================================
    const curtainSeed = new Float32Array(RAIN_CURTAIN_COUNT * 3);
    const curtainProps = new Float32Array(RAIN_CURTAIN_COUNT * 4);
    const cGridX = 6;
    const cGridZ = 6;
    const cCells = cGridX * cGridZ;
    const cOrder = new Uint16Array(cCells);
    for (let c = 0; c < cCells; c++) cOrder[c] = c;
    for (let c = cCells - 1; c > 0; c--) {
      const j = Math.floor(this.rand() * (c + 1));
      const tmp = cOrder[c];
      cOrder[c] = cOrder[j];
      cOrder[j] = tmp;
    }
    for (let i = 0; i < RAIN_CURTAIN_COUNT; i++) {
      const cell = cOrder[i];
      const cx = cell % cGridX;
      const cz = Math.floor(cell / cGridX);
      curtainSeed[i * 3] = ((cx + this.rand()) / cGridX) * RAIN_CURTAIN_BOX_XZ;
      curtainSeed[i * 3 + 1] = this.rand() * RAIN_CURTAIN_BOX_Y;
      curtainSeed[i * 3 + 2] = ((cz + this.rand()) / cGridZ) * RAIN_CURTAIN_BOX_XZ;

      const off = i * 4;
      curtainProps[off] = 24.0 + this.rand() * 20.0;     // sheet width m
      curtainProps[off + 1] = 38.0 + this.rand() * 28.0; // sheet height m
      curtainProps[off + 2] = this.rand();               // pattern seed
      curtainProps[off + 3] = 0.85 + this.rand() * 0.45; // downpour speed multiplier
    }

    this.rainCurtainGeometry = new THREE.InstancedBufferGeometry();
    this.rainCurtainGeometry.instanceCount = this.maxRainCurtains;
    this.rainCurtainGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.rainCurtainGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.rainCurtainGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.rainCurtainGeometry.setAttribute('aCurtainSeed', new THREE.InstancedBufferAttribute(curtainSeed, 3));
    this.rainCurtainGeometry.setAttribute('aCurtainProps', new THREE.InstancedBufferAttribute(curtainProps, 4));

    this.rainCurtainMaterial = new THREE.ShaderMaterial({
      vertexShader: RAIN_CURTAIN_VERTEX_SHADER,
      fragmentShader: RAIN_CURTAIN_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uBoxCenter: { value: new THREE.Vector3() },
        uWindVel: { value: new THREE.Vector3(2.8, 0.0, -2.1) },
        uWindOffset: { value: new THREE.Vector2() },
        uRainIntensity: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
        uSunColor: { value: new THREE.Color(0xc8d8f0) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x506075) },
        uFogColor: { value: new THREE.Color(0x1a2230) },
        uFogDensity: { value: 0.0006 },
        uNightEmissive: { value: 0 },
        uLightningFlash: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.rainCurtainMesh = new THREE.Mesh(this.rainCurtainGeometry, this.rainCurtainMaterial);
    this.rainCurtainMesh.name = 'ManhattanRainCurtains';
    this.rainCurtainMesh.frustumCulled = false;
    this.rainCurtainMesh.renderOrder = 6;
    this.rainCurtainMesh.visible = false;
    this.root.add(this.rainCurtainMesh);

    // =========================================================================
    // 2C. Initialize 3D Wet-Surface Rain Splash Ripple Rings (48 instances)
    // =========================================================================
    const horizQuadBase = createHorizontalQuadBase();
    const rippleSeeds = new Float32Array(RAIN_SPLASH_RING_COUNT * 4);
    for (let i = 0; i < RAIN_SPLASH_RING_COUNT; i++) {
      // Golden-angle Vogel spiral distribution for even circular coverage at any budget clamp
      const frac = (i + 0.5) / RAIN_SPLASH_RING_COUNT;
      const rad = Math.sqrt(frac) * 0.92;
      const theta = i * 2.39996323;
      const off = i * 4;
      rippleSeeds[off] = Math.cos(theta) * rad;
      rippleSeeds[off + 1] = Math.sin(theta) * rad;
      rippleSeeds[off + 2] = this.rand();
      rippleSeeds[off + 3] = 1.45 + this.rand() * 1.15;
    }

    this.splashRingGeometry = new THREE.InstancedBufferGeometry();
    this.splashRingGeometry.instanceCount = this.maxSplashRings;
    this.splashRingGeometry.setAttribute('position', new THREE.BufferAttribute(horizQuadBase.positions, 3));
    this.splashRingGeometry.setAttribute('uv', new THREE.BufferAttribute(horizQuadBase.uvs, 2));
    this.splashRingGeometry.setIndex(new THREE.BufferAttribute(horizQuadBase.indices, 1));
    this.splashRingGeometry.setAttribute('aRippleSeed', new THREE.InstancedBufferAttribute(rippleSeeds, 4));

    this.splashRingMaterial = new THREE.ShaderMaterial({
      vertexShader: RAIN_SPLASH_RING_VERTEX_SHADER,
      fragmentShader: RAIN_SPLASH_RING_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uSurfaceCenter: { value: new THREE.Vector3(0, 12, 0) },
        uSpreadRadius: { value: 11.0 },
        uSplashAlpha: { value: 0 },
        uSunColor: { value: new THREE.Color(0xc8d8f0) },
        uAmbientColor: { value: new THREE.Color(0x506075) },
        uFogColor: { value: new THREE.Color(0x1a2230) },
        uFogDensity: { value: 0.0006 },
        uNightEmissive: { value: 0 },
        uLightningFlash: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: true,
    });

    this.splashRingMesh = new THREE.Mesh(this.splashRingGeometry, this.splashRingMaterial);
    this.splashRingMesh.name = 'ManhattanRainSplashRipples';
    this.splashRingMesh.frustumCulled = false;
    this.splashRingMesh.renderOrder = 4;
    this.splashRingMesh.visible = false;
    this.root.add(this.splashRingMesh);

    // =========================================================================
    // 2D. Initialize 3D Procedural Branching Volumetric Lightning Bolt Mesh
    // =========================================================================
    const lightningUvs = new Float32Array(MAX_LIGHTNING_SEGMENTS * 4 * 2);
    const lightningIndices = new Uint16Array(MAX_LIGHTNING_SEGMENTS * 6);
    for (let s = 0; s < MAX_LIGHTNING_SEGMENTS; s++) {
      const vBase = s * 4;
      const uvOff = vBase * 2;
      lightningUvs[uvOff] = 0;
      lightningUvs[uvOff + 1] = 0;
      lightningUvs[uvOff + 2] = 1;
      lightningUvs[uvOff + 3] = 0;
      lightningUvs[uvOff + 4] = 0;
      lightningUvs[uvOff + 5] = 1;
      lightningUvs[uvOff + 6] = 1;
      lightningUvs[uvOff + 7] = 1;

      const iOff = s * 6;
      lightningIndices[iOff] = vBase;
      lightningIndices[iOff + 1] = vBase + 1;
      lightningIndices[iOff + 2] = vBase + 2;
      lightningIndices[iOff + 3] = vBase + 2;
      lightningIndices[iOff + 4] = vBase + 1;
      lightningIndices[iOff + 5] = vBase + 3;
    }

    this.lightningPosAttr = new THREE.BufferAttribute(this.lightningPosData, 3);
    this.lightningPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.lightningDirAttr = new THREE.BufferAttribute(this.lightningDirData, 3);
    this.lightningDirAttr.setUsage(THREE.DynamicDrawUsage);
    this.lightningParamAttr = new THREE.BufferAttribute(this.lightningParamData, 4);
    this.lightningParamAttr.setUsage(THREE.DynamicDrawUsage);

    this.lightningGeometry = new THREE.BufferGeometry();
    this.lightningGeometry.setAttribute('position', this.lightningPosAttr);
    this.lightningGeometry.setAttribute('aSegDir', this.lightningDirAttr);
    this.lightningGeometry.setAttribute('aSegParams', this.lightningParamAttr);
    this.lightningGeometry.setAttribute('uv', new THREE.BufferAttribute(lightningUvs, 2));
    this.lightningGeometry.setIndex(new THREE.BufferAttribute(lightningIndices, 1));
    this.lightningGeometry.setDrawRange(0, 0);

    this.lightningMaterial = new THREE.ShaderMaterial({
      vertexShader: LIGHTNING_VERTEX_SHADER,
      fragmentShader: LIGHTNING_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uFlashIntensity: { value: 0 },
        uBoltPulse: { value: 0 },
        uFogDensity: { value: 0.0005 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: true,
    });

    this.lightningMesh = new THREE.Mesh(this.lightningGeometry, this.lightningMaterial);
    this.lightningMesh.name = 'ManhattanVolumetricLightning';
    this.lightningMesh.frustumCulled = false;
    this.lightningMesh.renderOrder = 10;
    this.lightningMesh.visible = false;
    this.root.add(this.lightningMesh);

    // =========================================================================
    // 2E. Initialize GPU-Animated 3D Swirling NYC Winter Snowfall (2,200 flakes)
    // =========================================================================
    const snowSeedPos = new Float32Array(SNOW_PARTICLE_COUNT * 3);
    const snowProps = new Float32Array(SNOW_PARTICLE_COUNT * 4);
    // Shuffled stratified 14 x 13 x 13 = 2366 grid -> first 2200 cells preserve uniform 3D snowfall at any budget
    const sgx = 14;
    const sgy = 13;
    const sgz = 13;
    const sTotalCells = sgx * sgy * sgz;
    const sOrder = new Uint16Array(sTotalCells);
    for (let c = 0; c < sTotalCells; c++) sOrder[c] = c;
    for (let c = sTotalCells - 1; c > 0; c--) {
      const j = Math.floor(this.rand() * (c + 1));
      const tmp = sOrder[c];
      sOrder[c] = sOrder[j];
      sOrder[j] = tmp;
    }
    const sCellX = SNOW_BOX_SIZE / sgx;
    const sCellY = SNOW_BOX_SIZE / sgy;
    const sCellZ = SNOW_BOX_SIZE / sgz;

    for (let i = 0; i < SNOW_PARTICLE_COUNT; i++) {
      const cell = sOrder[i];
      const ix = cell % sgx;
      const iy = Math.floor(cell / sgx) % sgy;
      const iz = Math.floor(cell / (sgx * sgy));

      snowSeedPos[i * 3] = (ix + this.rand()) * sCellX;
      snowSeedPos[i * 3 + 1] = (iy + this.rand()) * sCellY;
      snowSeedPos[i * 3 + 2] = (iz + this.rand()) * sCellZ;

      const off = i * 4;
      snowProps[off] = 1.45 + this.rand() * 1.75;       // gentle terminal fall speed m/s
      snowProps[off + 1] = 0.036 + this.rand() * 0.058; // soft snowflake radius m
      snowProps[off + 2] = this.rand();                 // curl turbulence phase/freq seed
      snowProps[off + 3] = this.rand();                 // bokeh rim & neon tint seed
    }

    this.snowGeometry = new THREE.InstancedBufferGeometry();
    this.snowGeometry.instanceCount = this.maxSnowParticles;
    this.snowGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.snowGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.snowGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.snowGeometry.setAttribute('aSnowSeedPos', new THREE.InstancedBufferAttribute(snowSeedPos, 3));
    this.snowGeometry.setAttribute('aSnowProps', new THREE.InstancedBufferAttribute(snowProps, 4));

    this.snowMaterial = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERTEX_SHADER,
      fragmentShader: SNOW_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uBoxCenter: { value: new THREE.Vector3() },
        uPlayerVel: { value: new THREE.Vector3() },
        uWindOffset: { value: new THREE.Vector2() },
        uSnowIntensity: { value: 0 },
        uSunColor: { value: new THREE.Color(0xfff4df) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x7c92ad) },
        uFogColor: { value: new THREE.Color(0xc2d0de) },
        uFogDensity: { value: 0.0005 },
        uNightEmissive: { value: 0 },
        uLightningFlash: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.snowMesh = new THREE.Mesh(this.snowGeometry, this.snowMaterial);
    this.snowMesh.name = 'ManhattanSnowfallVolume';
    this.snowMesh.frustumCulled = false;
    this.snowMesh.renderOrder = 7;
    this.snowMesh.visible = false;
    this.root.add(this.snowMesh);

    // =========================================================================
    // 2F. Initialize Low-Altitude Volumetric Street-Canyon Mist (48 sheets)
    // =========================================================================
    const mistSeed = new Float32Array(MIST_SHEET_COUNT * 3);
    const mistProps = new Float32Array(MIST_SHEET_COUNT * 4);
    const mGridX = 8;
    const mGridZ = 6;
    const mOrder = new Uint16Array(MIST_SHEET_COUNT);
    for (let c = 0; c < MIST_SHEET_COUNT; c++) mOrder[c] = c;
    for (let c = MIST_SHEET_COUNT - 1; c > 0; c--) {
      const j = Math.floor(this.rand() * (c + 1));
      const tmp = mOrder[c];
      mOrder[c] = mOrder[j];
      mOrder[j] = tmp;
    }

    for (let i = 0; i < MIST_SHEET_COUNT; i++) {
      const cell = mOrder[i];
      const mx = cell % mGridX;
      const mz = Math.floor(cell / mGridX);
      mistSeed[i * 3] = ((mx + this.rand()) / mGridX) * MIST_BOX_XZ;
      // Strictly hug street canyons & Hudson waterfront (y = 10m..86m, denser lower down)
      mistSeed[i * 3 + 1] = 11.0 + Math.pow(this.rand(), 1.35) * 74.0;
      mistSeed[i * 3 + 2] = ((mz + this.rand()) / mGridZ) * MIST_BOX_XZ;

      const off = i * 4;
      mistProps[off] = 36.0 + this.rand() * 34.0;     // wide fog bank m
      mistProps[off + 1] = 18.0 + this.rand() * 16.0; // canyon bank height m
      mistProps[off + 2] = this.rand();               // FBM noise seed
      mistProps[off + 3] = this.rand();               // streetlamp vs Times Sq neon tint mix
    }

    this.mistGeometry = new THREE.InstancedBufferGeometry();
    this.mistGeometry.instanceCount = this.maxMistSheets;
    this.mistGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.mistGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.mistGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.mistGeometry.setAttribute('aMistSeed', new THREE.InstancedBufferAttribute(mistSeed, 3));
    this.mistGeometry.setAttribute('aMistProps', new THREE.InstancedBufferAttribute(mistProps, 4));

    this.mistMaterial = new THREE.ShaderMaterial({
      vertexShader: MIST_VERTEX_SHADER,
      fragmentShader: MIST_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uPlayerXZ: { value: new THREE.Vector2() },
        uWindOffset: { value: new THREE.Vector2() },
        uFogHeightDensity: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
        uSunColor: { value: new THREE.Color(0xffd8b0) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x667890) },
        uFogColor: { value: new THREE.Color(0x889bb0) },
        uFogDensity: { value: 0.0005 },
        uNightEmissive: { value: 0 },
        uLightningFlash: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.mistMesh = new THREE.Mesh(this.mistGeometry, this.mistMaterial);
    this.mistMesh.name = 'ManhattanCanyonMist';
    this.mistMesh.frustumCulled = false;
    this.mistMesh.renderOrder = 3;
    this.mistMesh.visible = false;
    this.root.add(this.mistMesh);

    // =========================================================================
    // 3A. Initialize High-Speed Aerodynamic Wind Ribbons (64 curved strips)
    // =========================================================================
    const ribbonBase = createRibbonBase(12);
    const ribbonSeed = new Float32Array(WIND_RIBBON_COUNT * 4);
    const ribbonProps = new Float32Array(WIND_RIBBON_COUNT * 4);

    for (let i = 0; i < WIND_RIBBON_COUNT; i++) {
      const off = i * 4;
      ribbonSeed[off] = ((i + this.rand() * 0.7) / WIND_RIBBON_COUNT) * Math.PI * 2.0;
      // Clear inner 2.4m cylinder around hero/camera so view stays spotless
      ribbonSeed[off + 1] = 2.4 + Math.pow(this.rand(), 0.75) * 11.2;
      ribbonSeed[off + 2] = this.rand();
      ribbonSeed[off + 3] = 5.5 + this.rand() * 8.0;

      ribbonProps[off] = 0.85 + this.rand() * 0.65;
      ribbonProps[off + 1] = 0.032 + this.rand() * 0.048;
      ribbonProps[off + 2] = 0.14 + this.rand() * 0.44;
      ribbonProps[off + 3] = 0.72 + this.rand() * 0.45;
    }

    this.windGeometry = new THREE.InstancedBufferGeometry();
    this.windGeometry.instanceCount = WIND_RIBBON_COUNT;
    this.windGeometry.setAttribute('position', new THREE.BufferAttribute(ribbonBase.positions, 3));
    this.windGeometry.setAttribute('uv', new THREE.BufferAttribute(ribbonBase.uvs, 2));
    this.windGeometry.setIndex(new THREE.BufferAttribute(ribbonBase.indices, 1));
    this.windGeometry.setAttribute('aRibbonSeed', new THREE.InstancedBufferAttribute(ribbonSeed, 4));
    this.windGeometry.setAttribute('aRibbonProps', new THREE.InstancedBufferAttribute(ribbonProps, 4));

    this.windMaterial = new THREE.ShaderMaterial({
      vertexShader: WIND_RIBBON_VERTEX_SHADER,
      fragmentShader: WIND_RIBBON_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uFlowDist: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uFlowForward: { value: new THREE.Vector3(0, 0, -1) },
        uFlowRight: { value: new THREE.Vector3(1, 0, 0) },
        uFlowUp: { value: new THREE.Vector3(0, 1, 0) },
        uIntensity: { value: 0 },
        uDiveAmount: { value: 0 },
        uSunColor: { value: new THREE.Color(0xffffff) },
        uFogColor: { value: new THREE.Color(0x90a4b8) },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: true,
    });

    this.windMesh = new THREE.Mesh(this.windGeometry, this.windMaterial);
    this.windMesh.name = 'SuperheroWindRibbons';
    this.windMesh.frustumCulled = false;
    this.windMesh.renderOrder = 9;
    this.windMesh.visible = false;
    this.root.add(this.windMesh);

    // =========================================================================
    // 3B. Initialize Dive-Bomb Compressible Vapor Shock-Cone Arcs (6 shells)
    // =========================================================================
    const coneBase = createDiveShockConeBase(36, 4);
    const conePhase = new Float32Array(DIVE_CONE_COUNT * 4);
    for (let i = 0; i < DIVE_CONE_COUNT; i++) {
      const off = i * 4;
      conePhase[off] = i / DIVE_CONE_COUNT;
      conePhase[off + 1] = 0.85 + (i % 3) * 0.16;
      conePhase[off + 2] = (i % 2 === 0 ? 1 : -1) * (1.2 + this.rand() * 0.9);
      conePhase[off + 3] = this.rand();
    }

    this.diveConeGeometry = new THREE.InstancedBufferGeometry();
    this.diveConeGeometry.instanceCount = DIVE_CONE_COUNT;
    this.diveConeGeometry.setAttribute('position', new THREE.BufferAttribute(coneBase.positions, 3));
    this.diveConeGeometry.setAttribute('normal', new THREE.BufferAttribute(coneBase.normals, 3));
    this.diveConeGeometry.setAttribute('uv', new THREE.BufferAttribute(coneBase.uvs, 2));
    this.diveConeGeometry.setIndex(new THREE.BufferAttribute(coneBase.indices, 1));
    this.diveConeGeometry.setAttribute('aConePhase', new THREE.InstancedBufferAttribute(conePhase, 4));

    this.diveConeMaterial = new THREE.ShaderMaterial({
      vertexShader: DIVE_CONE_VERTEX_SHADER,
      fragmentShader: DIVE_CONE_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uFlowForward: { value: new THREE.Vector3(0, -1, 0) },
        uFlowRight: { value: new THREE.Vector3(1, 0, 0) },
        uFlowUp: { value: new THREE.Vector3(0, 0, 1) },
        uDiveIntensity: { value: 0 },
        uSunColor: { value: new THREE.Color(0xffffff) },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: true,
    });

    this.diveConeMesh = new THREE.Mesh(this.diveConeGeometry, this.diveConeMaterial);
    this.diveConeMesh.name = 'DiveShockVaporCones';
    this.diveConeMesh.frustumCulled = false;
    this.diveConeMesh.renderOrder = 8;
    this.diveConeMesh.visible = false;
    this.root.add(this.diveConeMesh);

    // =========================================================================
    // 4A. Initialize Pooled Volumetric Puffs (Dust, Silk Mist, Dive Vapor)
    // =========================================================================
    this.puffMaxAge.fill(0);

    this.puffGpuPosScaleAttr = new THREE.InstancedBufferAttribute(this.puffGpuPosScale, 4);
    this.puffGpuPosScaleAttr.setUsage(THREE.DynamicDrawUsage);
    this.puffGpuColAlphaAttr = new THREE.InstancedBufferAttribute(this.puffGpuColAlpha, 4);
    this.puffGpuColAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.puffGpuRotSeedAttr = new THREE.InstancedBufferAttribute(this.puffGpuRotSeed, 2);
    this.puffGpuRotSeedAttr.setUsage(THREE.DynamicDrawUsage);

    this.puffGeometry = new THREE.InstancedBufferGeometry();
    this.puffGeometry.instanceCount = 0;
    this.puffGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.puffGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.puffGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.puffGeometry.setAttribute('aPosScale', this.puffGpuPosScaleAttr);
    this.puffGeometry.setAttribute('aColorAlpha', this.puffGpuColAlphaAttr);
    this.puffGeometry.setAttribute('aRotSeed', this.puffGpuRotSeedAttr);

    this.puffMaterial = new THREE.ShaderMaterial({
      vertexShader: PUFF_VERTEX_SHADER,
      fragmentShader: PUFF_FRAGMENT_SHADER,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x667890) },
        uFogColor: { value: new THREE.Color(0x889bb0) },
        uFogDensity: { value: 0.0005 },
        uNightEmissive: { value: 0.0 },
        uLightningFlash: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.puffMesh = new THREE.Mesh(this.puffGeometry, this.puffMaterial);
    this.puffMesh.name = 'PooledVolumetricPuffs';
    this.puffMesh.frustumCulled = false;
    this.puffMesh.renderOrder = 5;
    this.puffMesh.visible = false;
    this.root.add(this.puffMesh);

    // =========================================================================
    // 4B. Initialize Pooled Directional Streaks (Silk Strands, Spray, Debris)
    // =========================================================================
    this.streakMaxAge.fill(0);

    this.streakGpuHeadAttr = new THREE.InstancedBufferAttribute(this.streakGpuHead, 4);
    this.streakGpuHeadAttr.setUsage(THREE.DynamicDrawUsage);
    this.streakGpuDirLenAttr = new THREE.InstancedBufferAttribute(this.streakGpuDirLen, 4);
    this.streakGpuDirLenAttr.setUsage(THREE.DynamicDrawUsage);
    this.streakGpuColAlphaAttr = new THREE.InstancedBufferAttribute(this.streakGpuColAlpha, 4);
    this.streakGpuColAlphaAttr.setUsage(THREE.DynamicDrawUsage);

    this.streakGeometry = new THREE.InstancedBufferGeometry();
    this.streakGeometry.instanceCount = 0;
    this.streakGeometry.setAttribute('position', new THREE.BufferAttribute(quadBase.positions, 3));
    this.streakGeometry.setAttribute('uv', new THREE.BufferAttribute(quadBase.uvs, 2));
    this.streakGeometry.setIndex(new THREE.BufferAttribute(quadBase.indices, 1));
    this.streakGeometry.setAttribute('aHeadPos', this.streakGpuHeadAttr);
    this.streakGeometry.setAttribute('aTailDirLen', this.streakGpuDirLenAttr);
    this.streakGeometry.setAttribute('aColorAlpha', this.streakGpuColAlphaAttr);

    this.streakMaterial = new THREE.ShaderMaterial({
      vertexShader: STREAK_VERTEX_SHADER,
      fragmentShader: STREAK_FRAGMENT_SHADER,
      uniforms: {
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x667890) },
        uFogColor: { value: new THREE.Color(0x889bb0) },
        uFogDensity: { value: 0.0005 },
        uNightEmissive: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      toneMapped: true,
    });

    this.streakMesh = new THREE.Mesh(this.streakGeometry, this.streakMaterial);
    this.streakMesh.name = 'PooledBurstStreaks';
    this.streakMesh.frustumCulled = false;
    this.streakMesh.renderOrder = 6;
    this.streakMesh.visible = false;
    this.root.add(this.streakMesh);

    // =========================================================================
    // 5. Initialize Manhattan Rooftop Pigeon Flocks (60 Instanced Sculpted Birds)
    // =========================================================================
    this.pigeonGeometry = buildSculptedPigeonGeometry();
    this.pigeonFlapAttr = new THREE.InstancedBufferAttribute(this.pigeonFlapData, 4);
    this.pigeonFlapAttr.setUsage(THREE.DynamicDrawUsage);
    this.pigeonGeometry.setAttribute('aFlapState', this.pigeonFlapAttr);

    this.pigeonMaterial = new THREE.ShaderMaterial({
      vertexShader: PIGEON_VERTEX_SHADER,
      fragmentShader: PIGEON_FRAGMENT_SHADER,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0x667890) },
        uFogColor: { value: new THREE.Color(0x889bb0) },
        uFogDensity: { value: 0.0005 },
        uNightEmissive: { value: 0.0 },
      },
      transparent: false,
      depthWrite: true,
      side: THREE.DoubleSide,
      toneMapped: true,
    });

    this.pigeonMesh = new THREE.InstancedMesh(this.pigeonGeometry, this.pigeonMaterial, PIGEON_COUNT);
    this.pigeonMesh.name = 'ManhattanPigeonFlocks';
    this.pigeonMesh.frustumCulled = false;
    this.root.add(this.pigeonMesh);

    this.initPigeonColors();
    this.positionPigeonFlocks(0, 95, 0);
  }

  // ---------------------------------------------------------------------------
  // Public API: Quest 3S Mobile VR / Performance Tier Budget Control
  // ---------------------------------------------------------------------------

  /**
   * Scales active rain streak particles and Manhattan street steam plumes cleanly
   * across performance tiers (e.g. 'quest3s-mobile', 'pc-balanced', 'pc-ultra')
   * with zero heap reallocations — strictly clamps draw counts and active emitters.
   */
  public setBudget(maxRainParticles: number, maxSteamPlumes: number): void {
    const clampedRain = Number.isFinite(maxRainParticles)
      ? Math.max(0, Math.min(RAIN_PARTICLE_COUNT, Math.floor(maxRainParticles)))
      : RAIN_PARTICLE_COUNT;
    const clampedSteam = Number.isFinite(maxSteamPlumes)
      ? Math.max(0, Math.min(ACTIVE_STEAM_COLUMNS, Math.floor(maxSteamPlumes)))
      : ACTIVE_STEAM_COLUMNS;

    // Scale rain curtains, splash ripples, snowfall, and street-canyon mist proportionally
    // so Quest 3S Mobile VR stays silky 72Hz while PC Ultra gets full volumetric density.
    const rainUltraRatio = Math.min(clampedRain / 2400.0, 1.0);
    const steamRatio = clampedSteam / ACTIVE_STEAM_COLUMNS;

    this.maxRainParticles = clampedRain;
    this.maxRainCurtains =
      clampedRain > 0
        ? Math.max(6, Math.min(RAIN_CURTAIN_COUNT, Math.round(rainUltraRatio * RAIN_CURTAIN_COUNT)))
        : 0;
    this.maxSplashRings =
      clampedRain > 0
        ? Math.max(12, Math.min(RAIN_SPLASH_RING_COUNT, Math.round(rainUltraRatio * RAIN_SPLASH_RING_COUNT)))
        : 0;
    this.maxSnowParticles =
      clampedRain > 0
        ? Math.max(550, Math.min(SNOW_PARTICLE_COUNT, Math.round(rainUltraRatio * SNOW_PARTICLE_COUNT)))
        : 0;
    this.maxMistSheets =
      clampedSteam > 0
        ? Math.max(12, Math.min(MIST_SHEET_COUNT, Math.round(steamRatio * MIST_SHEET_COUNT)))
        : 0;

    this.rainGeometry.instanceCount = clampedRain;
    this.rainCurtainGeometry.instanceCount = this.maxRainCurtains;
    this.splashRingGeometry.instanceCount = this.maxSplashRings;
    this.snowGeometry.instanceCount = this.maxSnowParticles;
    this.mistGeometry.instanceCount = this.maxMistSheets;

    const rainActive = this.lastRainIntensity > 0.01;
    this.rainMesh.visible = clampedRain > 0 && rainActive;
    this.rainCurtainMesh.visible = this.maxRainCurtains > 0 && this.lastRainIntensity > 0.04;
    if (this.maxSplashRings <= 0 || this.lastRainIntensity <= 0.25) {
      this.splashRingMesh.visible = false;
    }
    this.snowMesh.visible = this.maxSnowParticles > 0 && this.lastSnowIntensity >= 0.01;
    this.mistMesh.visible = this.maxMistSheets > 0 && this.lastFogHeightDensity >= 0.05;

    const steamChanged = clampedSteam !== this.maxSteamPlumes;
    this.maxSteamPlumes = clampedSteam;
    const activeSteamCols = Math.min(clampedSteam, MANHATTAN_STEAM_CATALOG.length);
    this.steamGeometry.instanceCount = activeSteamCols * PUFFS_PER_STEAM_COLUMN;
    this.steamMesh.visible = activeSteamCols > 0;

    if (steamChanged) {
      if (activeSteamCols > 0) {
        this.steamRefreshAccum = 0.0;
        this.refreshNearestSteamColumns(this.lastPlayerX, this.lastPlayerZ);
      } else {
        this.activeSteamSlots.fill(-1);
        this.steamRefreshAccum = 99.0;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Public API: Volumetric 3D Thunderstorm Lightning Control & Lockstep Query
  // ---------------------------------------------------------------------------

  /**
   * Registers an optional strike listener (e.g. SoundEngine) notified with the
   * 3D strike distance (meters) and normalized intensity (0..1) for speed-of-sound
   * delayed rolling Manhattan canyon thunder.
   */
  public setLightningCallback(
    cb: ((distanceM: number, intensity: number) => void) | null | undefined
  ): void {
    this.onLightningStrike = cb ?? undefined;
  }

  /**
   * Immediately triggers a procedural 3D branching volumetric lightning strike
   * descending from the Manhattan storm deck (900m..1350m) toward Midtown spires
   * or the Hudson River, biased ahead of the hero's direction of travel.
   */
  public triggerLightning(playerPos?: THREE.Vector3): void {
    const origin = playerPos ?? this._lastPlayerPos;
    this.generateLightningBolt(origin);
    this.lightningActive = true;
    this.lightningAge = 0.0;
    this.lightningStrikeStrength = 0.78 + this.rand() * 0.22;
    this.lightningFlashIntensity = this.lightningStrikeStrength;
    this.lightningMesh.visible = this.lightningSegCount > 0;
    this.lightningMaterial.uniforms.uFlashIntensity.value = this.lightningFlashIntensity;
    this.lightningMaterial.uniforms.uBoltPulse.value = this.lightningStrikeStrength * 1.35;

    // Reset next automatic strike timer cleanly so manual triggers never double-fire immediately
    this.lightningCooldown = 5.5 + this.rand() * 7.5;

    if (this.onLightningStrike) {
      const midIdx = 20; // Lower-mid Manhattan spire altitude for realistic thunder delay
      const dx = this.trunkPtsX[midIdx] - origin.x;
      const dy = this.trunkPtsY[midIdx] - origin.y;
      const dz = this.trunkPtsZ[midIdx] - origin.z;
      const distanceM = Math.hypot(dx, dy, dz);
      this.onLightningStrike(distanceM, this.lightningStrikeStrength);
    }
  }

  /**
   * Returns live volumetric storm flash intensity (0..1) and writes the unit
   * world-space direction vector pointing toward the active lightning bolt into
   * `outDir` so SkyAndAtmosphere flashes clouds, dome & directional light in lockstep.
   */
  public getLightningState(outDir: THREE.Vector3): number {
    outDir.copy(this.lightningDir);
    return this.lightningFlashIntensity;
  }

  // ---------------------------------------------------------------------------
  // Public API: Wall-Run Tactile VFX (Boot Strikes, Facade Attach, Parapet Vault)
  // ---------------------------------------------------------------------------

  /**
   * Emits crisp skyscraper masonry dust / glass-shimmer micro-puffs plus 2–3 sleek
   * tangential slipstream micro-streaks kicking back off each wall-run boot strike.
   */
  public spawnWallRunStepVfx(
    pos: THREE.Vector3,
    wallNormal: THREE.Vector3,
    speed: number
  ): void {
    const n = this._v0.copy(wallNormal);
    if (n.lengthSq() < 1e-6) {
      n.set(0, 1, 0);
    } else {
      n.normalize();
    }

    const ref = Math.abs(n.y) < 0.9 ? this._up : this._fallbackUp;
    const tU = this._v1.crossVectors(ref, n).normalize();
    const tV = this._v2.crossVectors(n, tU).normalize();

    const safeSpeed = Number.isFinite(speed) ? Math.min(Math.max(speed, 4.0), 42.0) : 14.0;
    const k = Math.min(Math.max(safeSpeed / 18.0, 0.48), 1.65);
    const wet = this.lastWetness;

    // Project negative hero velocity onto facade plane so step streaks kick authentically backward
    const kickDir = this._v3.copy(this._lastPlayerVel).multiplyScalar(-1.0);
    const vn = kickDir.dot(n);
    kickDir.addScaledVector(n, -vn);
    if (kickDir.lengthSq() > 0.25) {
      kickDir.normalize();
    } else {
      kickDir.set(tV.x * 0.25, -0.92, tV.z * 0.25).normalize();
    }
    const sideTang = this._v4.crossVectors(n, kickDir);
    if (sideTang.lengthSq() > 1e-5) {
      sideTang.normalize();
    } else {
      sideTang.copy(tU);
    }

    // 1. Crisp masonry dust / glass-shimmer micro-puffs hugging the facade
    const puffCount = safeSpeed > 15.0 ? 4 : 3;
    for (let i = 0; i < puffCount; i++) {
      const lateral = (this.rand() - 0.5) * 1.4;
      const kickSpd = (1.6 + this.rand() * 2.8) * k;
      const outSpd = (0.7 + this.rand() * 1.35) * k;
      const shade = 0.72 + this.rand() * 0.24;
      const r = (0.74 - wet * 0.08) * shade;
      const g = (0.74 - wet * 0.03) * shade;
      const b = (0.72 + wet * 0.14) * shade;

      this.emitPuff(
        pos.x + n.x * 0.09 + sideTang.x * lateral * 0.18,
        pos.y + n.y * 0.09 + sideTang.y * lateral * 0.18,
        pos.z + n.z * 0.09 + sideTang.z * lateral * 0.18,
        kickDir.x * kickSpd + n.x * outSpd + sideTang.x * lateral * 1.1,
        kickDir.y * kickSpd + n.y * outSpd + sideTang.y * lateral * 1.1 + 0.35,
        kickDir.z * kickSpd + n.z * outSpd + sideTang.z * lateral * 1.1,
        0.26 + this.rand() * 0.18,
        0.14 + 0.08 * k,
        0.56 + 0.38 * k + this.rand() * 0.22,
        (this.rand() - 0.5) * 3.8,
        4.6,
        -0.4,
        r,
        g,
        b,
        0.28 + 0.12 * Math.min(k, 1.0)
      );
    }

    // 2. 2–3 sleek tangential slipstream micro-streaks kicking back off boot strike
    const streakCount = safeSpeed > 16.0 ? 3 : 2;
    for (let i = 0; i < streakCount; i++) {
      const fan = (i - (streakCount - 1) * 0.5) * 0.34 + (this.rand() - 0.5) * 0.22;
      const strkSpd = (5.2 + this.rand() * 4.6) * k;
      const normalLift = 0.18 + this.rand() * 0.24;

      const vx = (kickDir.x + sideTang.x * fan + n.x * normalLift) * strkSpd;
      const vy = (kickDir.y + sideTang.y * fan + n.y * normalLift) * strkSpd;
      const vz = (kickDir.z + sideTang.z * fan + n.z * normalLift) * strkSpd;

      const isWetGlint = wet > 0.45 && i === 0;
      this.emitStreak(
        pos.x + n.x * 0.07,
        pos.y + n.y * 0.07,
        pos.z + n.z * 0.07,
        vx,
        vy,
        vz,
        0.16 + this.rand() * 0.14,
        0.014 + this.rand() * 0.01,
        0.052,
        0.18,
        5.8,
        isWetGlint ? -9.5 : -2.2,
        isWetGlint ? 0.80 : 0.90,
        isWetGlint ? 0.90 : 0.94,
        1.0,
        isWetGlint ? 0.80 : 0.72
      );
    }
  }

  /**
   * Emits a crisp radial impact dust / kinetic puff ring plus masonry/glass glints
   * when Spider-Man plants boots onto a skyscraper facade at speed.
   */
  public spawnWallAttachBurst(
    pos: THREE.Vector3,
    wallNormal: THREE.Vector3,
    speed: number
  ): void {
    const n = this._v0.copy(wallNormal);
    if (n.lengthSq() < 1e-6) {
      n.set(0, 1, 0);
    } else {
      n.normalize();
    }

    const ref = Math.abs(n.y) < 0.9 ? this._up : this._fallbackUp;
    const tU = this._v1.crossVectors(ref, n).normalize();
    const tV = this._v2.crossVectors(n, tU).normalize();

    const safeSpeed = Number.isFinite(speed) ? Math.min(Math.max(speed, 4.0), 48.0) : 18.0;
    const k = Math.min(Math.max(safeSpeed / 18.0, 0.45), 1.85);
    const wet = this.lastWetness;

    // 1. Crisp radial facade-plane impact dust & kinetic energy puff ring
    const ringCount = Math.round(10 + 4 * Math.min(k, 1.25));
    for (let i = 0; i < ringCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.42) / ringCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const radSpd = (3.2 + 4.4 * k) * (0.75 + this.rand() * 0.45);
      const outSpd = (0.7 + 1.4 * k) * (0.5 + this.rand() * 0.8);
      const shade = 0.76 + this.rand() * 0.24;

      const dirX = tU.x * ca + tV.x * sa;
      const dirY = tU.y * ca + tV.y * sa;
      const dirZ = tU.z * ca + tV.z * sa;

      this.emitPuff(
        pos.x + n.x * 0.11 + dirX * 0.18,
        pos.y + n.y * 0.11 + dirY * 0.18,
        pos.z + n.z * 0.11 + dirZ * 0.18,
        dirX * radSpd + n.x * outSpd,
        dirY * radSpd + n.y * outSpd,
        dirZ * radSpd + n.z * outSpd,
        0.34 + this.rand() * 0.24,
        0.20 + 0.10 * k,
        0.92 + 0.55 * k + this.rand() * 0.35,
        (this.rand() - 0.5) * 3.4,
        4.4,
        -0.3,
        (0.76 - wet * 0.08) * shade,
        (0.78 - wet * 0.02) * shade,
        (0.80 + wet * 0.14) * shade,
        0.34 + 0.14 * Math.min(k, 1.0)
      );
    }

    // 2. Crisp radiating slipstream / glass-shimmer & masonry micro-streaks
    const streakCount = Math.round(7 + 3 * Math.min(k, 1.2));
    for (let i = 0; i < streakCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.5) / streakCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const spd = (5.0 + 6.5 * k) * (0.68 + this.rand() * 0.55);
      const outKick = 0.25 + this.rand() * 0.35;

      const vx = (tU.x * ca + tV.x * sa + n.x * outKick) * spd;
      const vy = (tU.y * ca + tV.y * sa + n.y * outKick) * spd;
      const vz = (tU.z * ca + tV.z * sa + n.z * outKick) * spd;

      const isSpray = wet > 0.45 && i % 2 === 0;
      this.emitStreak(
        pos.x + n.x * 0.08,
        pos.y + n.y * 0.08,
        pos.z + n.z * 0.08,
        vx,
        vy,
        vz,
        0.22 + this.rand() * 0.20,
        0.018 + this.rand() * 0.014,
        0.052,
        0.18,
        4.2,
        isSpray ? -11.2 : -5.5,
        isSpray ? 0.78 : 0.90,
        isSpray ? 0.89 : 0.93,
        1.0,
        isSpray ? 0.82 : 0.78
      );
    }
  }

  /**
   * Emits an athletic dust & aerodynamic air-slipstream burst when vaulting
   * over a rooftop parapet or wall-kicking off a Manhattan skyscraper facade.
   */
  public spawnWallVaultBurst(pos: THREE.Vector3, wallNormal: THREE.Vector3): void {
    const n = this._v0.copy(wallNormal);
    if (n.lengthSq() < 1e-6) {
      n.set(0, 1, 0);
    } else {
      n.normalize();
    }

    const ref = Math.abs(n.y) < 0.9 ? this._up : this._fallbackUp;
    const tU = this._v1.crossVectors(ref, n).normalize();
    const tV = this._v2.crossVectors(n, tU).normalize();
    const wet = this.lastWetness;

    // 1. Athletic parapet dust & air-cushion puffs bursting off edge
    const puffCount = 8;
    for (let i = 0; i < puffCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.5) / puffCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const tangSpd = 2.0 + this.rand() * 3.2;
      const pushSpd = 2.4 + this.rand() * 3.6;
      const shade = 0.78 + this.rand() * 0.22;

      this.emitPuff(
        pos.x + n.x * 0.14 + tU.x * ca * 0.22,
        pos.y + n.y * 0.14 + 0.12 + this.rand() * 0.18,
        pos.z + n.z * 0.14 + tU.z * ca * 0.22,
        n.x * pushSpd + (tU.x * ca + tV.x * sa) * tangSpd,
        n.y * pushSpd + (tU.y * ca + tV.y * sa) * tangSpd + 1.8 + this.rand() * 1.4,
        n.z * pushSpd + (tU.z * ca + tV.z * sa) * tangSpd,
        0.38 + this.rand() * 0.26,
        0.22 + this.rand() * 0.14,
        1.05 + this.rand() * 0.65,
        (this.rand() - 0.5) * 3.2,
        3.6,
        0.35,
        (0.80 - wet * 0.06) * shade,
        (0.82 - wet * 0.02) * shade,
        (0.86 + wet * 0.10) * shade,
        0.34
      );
    }

    // 2. Sleek upward-arcing aerodynamic vault slipstream streaks
    const streakCount = 6;
    for (let i = 0; i < streakCount; i++) {
      const spread = ((i / (streakCount - 1)) - 0.5) * 1.1 + (this.rand() - 0.5) * 0.25;
      const spd = 6.5 + this.rand() * 6.0;
      const vx = (n.x * 0.72 + tU.x * spread * 0.55) * spd;
      const vy = (n.y * 0.72 + 0.68 + this.rand() * 0.25) * spd;
      const vz = (n.z * 0.72 + tU.z * spread * 0.55) * spd;

      this.emitStreak(
        pos.x + n.x * 0.10,
        pos.y + 0.12,
        pos.z + n.z * 0.10,
        vx,
        vy,
        vz,
        0.22 + this.rand() * 0.18,
        0.018 + this.rand() * 0.014,
        0.062,
        0.24,
        4.8,
        -2.6,
        0.88,
        0.95,
        1.0,
        0.82
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Public API: Web-Attach Silk Burst
  // ---------------------------------------------------------------------------

  public spawnWebAttachBurst(pos: THREE.Vector3, normal: THREE.Vector3): void {
    // Safe normalized facade normal
    const n = this._v0.copy(normal);
    if (n.lengthSq() < 1e-6) {
      n.set(0, 1, 0);
    } else {
      n.normalize();
    }

    // Build orthonormal tangent basis (tU, tV) along the anchor surface
    const ref = Math.abs(n.y) < 0.9 ? this._up : this._fallbackUp;
    const tU = this._v1.crossVectors(ref, n).normalize();
    const tV = this._v2.crossVectors(n, tU).normalize();

    // 1. Radiating pearlescent web-silk rosette filaments along the facade tangent
    const rosetteCount = 12;
    for (let i = 0; i < rosetteCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.55) / rosetteCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const speed = 7.5 + this.rand() * 9.5;
      const normalKick = 0.14 + this.rand() * 0.24;

      const vx = (tU.x * ca + tV.x * sa + n.x * normalKick) * speed;
      const vy = (tU.y * ca + tV.y * sa + n.y * normalKick) * speed;
      const vz = (tU.z * ca + tV.z * sa + n.z * normalKick) * speed;

      this.emitStreak(
        pos.x + n.x * 0.06,
        pos.y + n.y * 0.06,
        pos.z + n.z * 0.06,
        vx,
        vy,
        vz,
        0.26 + this.rand() * 0.22,
        0.022 + this.rand() * 0.02,
        0.068,
        0.24,
        7.8,
        -1.2,
        0.95,
        0.97,
        1.0,
        0.92
      );
    }

    // 2. Fast elastic silk rebound tendrils kicking off along surface normal
    for (let i = 0; i < 4; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const spread = 0.28 + this.rand() * 0.35;
      const ca = Math.cos(ang) * spread;
      const sa = Math.sin(ang) * spread;
      const speed = 5.0 + this.rand() * 6.5;

      this.emitStreak(
        pos.x + n.x * 0.08,
        pos.y + n.y * 0.08,
        pos.z + n.z * 0.08,
        (n.x + tU.x * ca + tV.x * sa) * speed,
        (n.y + tU.y * ca + tV.y * sa) * speed,
        (n.z + tU.z * ca + tV.z * sa) * speed,
        0.24 + this.rand() * 0.2,
        0.018 + this.rand() * 0.014,
        0.075,
        0.22,
        6.2,
        -2.4,
        0.93,
        0.96,
        1.0,
        0.85
      );
    }

    // 3. Tactile micro masonry / limestone facade glints under gravity
    for (let i = 0; i < 5; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const spread = 0.55 + this.rand() * 0.7;
      const speed = 3.2 + this.rand() * 5.0;
      const ca = Math.cos(ang) * spread;
      const sa = Math.sin(ang) * spread;
      const tone = 0.42 + this.rand() * 0.28;

      this.emitStreak(
        pos.x + n.x * 0.05,
        pos.y + n.y * 0.05,
        pos.z + n.z * 0.05,
        (n.x * 0.8 + tU.x * ca + tV.x * sa) * speed,
        (n.y * 0.8 + tU.y * ca + tV.y * sa) * speed + 1.0,
        (n.z * 0.8 + tU.z * ca + tV.z * sa) * speed,
        0.30 + this.rand() * 0.26,
        0.026 + this.rand() * 0.018,
        0.032,
        0.08,
        1.8,
        -9.81,
        tone * 1.04,
        tone * 0.99,
        tone * 0.92,
        0.88
      );
    }

    // 4. Compact pearlescent silk-mist puff cloud at anchor point
    for (let i = 0; i < 8; i++) {
      const ang = ((i + this.rand() * 0.5) / 8) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const speed = 1.6 + this.rand() * 3.0;

      this.emitPuff(
        pos.x + n.x * 0.10,
        pos.y + n.y * 0.10,
        pos.z + n.z * 0.10,
        (tU.x * ca + tV.x * sa + n.x * 0.45) * speed,
        (tU.y * ca + tV.y * sa + n.y * 0.45) * speed,
        (tU.z * ca + tV.z * sa + n.z * 0.45) * speed,
        0.34 + this.rand() * 0.26,
        0.24 + this.rand() * 0.16,
        1.15 + this.rand() * 0.65,
        (this.rand() - 0.5) * 3.2,
        4.8,
        0.4,
        0.92,
        0.95,
        0.98,
        0.46
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Public API: Rooftop / Street Landing Impact Dust & Rain Spray
  // ---------------------------------------------------------------------------

  public spawnLandingDust(pos: THREE.Vector3, intensity: number): void {
    const k = Math.max(0.15, Math.min(Number.isFinite(intensity) ? intensity : 0.65, 2.5));
    const clampedK = Math.min(k, 1.6);
    const wet = this.lastWetness;

    // 1. Cohesive radial shockwave dust torus expanding across rooftop/asphalt
    const ringCount = Math.round(14 + 14 * clampedK);
    const baseDustR = 0.58 - wet * 0.12;
    const baseDustG = 0.55 - wet * 0.08;
    const baseDustB = 0.49 + wet * 0.04;

    for (let i = 0; i < ringCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.48) / ringCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      const radialSpeed = (3.4 + 9.2 * k) * (0.72 + this.rand() * 0.52);
      const liftSpeed = (0.65 + 1.85 * k) * (0.5 + this.rand() * 0.9);
      const startOff = 0.28 + this.rand() * 0.42;
      const shade = 0.84 + this.rand() * 0.30;

      this.emitPuff(
        pos.x + ca * startOff,
        pos.y + 0.22 + this.rand() * 0.24,
        pos.z + sa * startOff,
        ca * radialSpeed,
        liftSpeed,
        sa * radialSpeed,
        0.72 + this.rand() * 0.55 + clampedK * 0.32,
        0.42 + 0.28 * clampedK,
        1.75 + 1.45 * clampedK + this.rand() * 0.75,
        (this.rand() - 0.5) * 2.6,
        3.15,
        0.52,
        baseDustR * shade,
        baseDustG * shade,
        baseDustB * shade,
        0.38 + 0.16 * Math.min(k, 1.0)
      );
    }

    // 2. Inner impact core dust rising directly from landing point
    const coreCount = Math.round(4 + 4 * clampedK);
    for (let i = 0; i < coreCount; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const rad = this.rand() * 0.45;
      const shade = 0.76 + this.rand() * 0.28;

      this.emitPuff(
        pos.x + Math.cos(ang) * rad,
        pos.y + 0.18 + this.rand() * 0.22,
        pos.z + Math.sin(ang) * rad,
        Math.cos(ang) * (1.0 + 2.5 * k),
        1.4 + 3.2 * k * this.rand(),
        Math.sin(ang) * (1.0 + 2.5 * k),
        0.85 + this.rand() * 0.5,
        0.5 + 0.25 * clampedK,
        2.1 + 1.2 * clampedK,
        (this.rand() - 0.5) * 1.9,
        2.6,
        0.65,
        baseDustR * shade,
        baseDustG * shade,
        baseDustB * shade,
        0.32 + 0.14 * Math.min(k, 1.0)
      );
    }

    // 3. Ballistic gravel & concrete chips
    const debrisCount = Math.round(8 + 10 * clampedK);
    for (let i = 0; i < debrisCount; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const horiz = (2.8 + 7.5 * k) * (0.45 + this.rand() * 0.85);
      const up = (2.2 + 5.6 * k) * (0.5 + this.rand() * 0.85);
      const tone = 0.24 + this.rand() * 0.34;

      this.emitStreak(
        pos.x + Math.cos(ang) * 0.25,
        pos.y + 0.12,
        pos.z + Math.sin(ang) * 0.25,
        Math.cos(ang) * horiz,
        up,
        Math.sin(ang) * horiz,
        0.42 + this.rand() * 0.45,
        0.03 + this.rand() * 0.028,
        0.03,
        0.08,
        1.1,
        -11.8,
        tone * 1.03,
        tone,
        tone * 0.94,
        0.86
      );
    }

    // 4. Glistening wet-asphalt / rainy rooftop water spray sheet when wet
    if (wet > 0.45) {
      const sprayIntensity = Math.min((wet - 0.45) / 0.45, 1.0);
      const sprayCount = Math.round((10 + 14 * clampedK) * sprayIntensity);
      for (let i = 0; i < sprayCount; i++) {
        const ang = ((i + (this.rand() - 0.5) * 0.6) / Math.max(sprayCount, 1)) * Math.PI * 2.0;
        const horiz = (4.2 + 9.8 * k) * (0.55 + this.rand() * 0.75);
        const up = (2.6 + 6.4 * k) * (0.45 + this.rand() * 0.85);

        this.emitStreak(
          pos.x + Math.cos(ang) * 0.32,
          pos.y + 0.14,
          pos.z + Math.sin(ang) * 0.32,
          Math.cos(ang) * horiz,
          up,
          Math.sin(ang) * horiz,
          0.38 + this.rand() * 0.38,
          0.02 + this.rand() * 0.018,
          0.055,
          0.16,
          1.4,
          -12.4,
          0.78,
          0.88,
          1.0,
          0.74 * sprayIntensity
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Public API: Pooled 3D Combat Impact, Web Cocoon & Heavy Shockwave VFX
  // (Zero Per-Frame Allocations, Zero Additional Draw Calls)
  // ---------------------------------------------------------------------------

  /**
   * Emits a crisp radial burst of bright golden-amber & electric-cyan kinetic
   * sparks plus a subtle impact shock dust puff on melee combat hits.
   */
  public spawnCombatImpactSparks(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    heavy: boolean
  ): void {
    const n = this._v0.copy(normal);
    if (n.lengthSq() < 1e-6) {
      n.set(0, 1, 0);
    } else {
      n.normalize();
    }

    const ref = Math.abs(n.y) < 0.9 ? this._up : this._fallbackUp;
    const tU = this._v1.crossVectors(ref, n).normalize();
    const tV = this._v2.crossVectors(n, tU).normalize();

    // 1. Crisp radial golden-amber & electric-cyan kinetic spark streaks
    const sparkCount = heavy ? 22 : 13;
    for (let i = 0; i < sparkCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.55) / sparkCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const tangSpread = 0.55 + this.rand() * 0.65;
      const normalLift = 0.25 + this.rand() * 0.72;
      const speed = (heavy ? 8.4 : 6.2) + this.rand() * (heavy ? 12.2 : 8.2);

      const vx = ((tU.x * ca + tV.x * sa) * tangSpread + n.x * normalLift) * speed;
      const vy = ((tU.y * ca + tV.y * sa) * tangSpread + n.y * normalLift) * speed;
      const vz = ((tU.z * ca + tV.z * sa) * tangSpread + n.z * normalLift) * speed;

      const paletteRoll = this.rand();
      let r: number;
      let g: number;
      let b: number;
      if (heavy && paletteRoll < 0.14) {
        // White-hot kinetic impact flash core spark
        r = 3.2;
        g = 2.92;
        b = 2.35;
      } else if (paletteRoll < 0.64) {
        // Bright golden-amber kinetic spark
        const warm = 0.88 + this.rand() * 0.24;
        r = 2.95 * warm;
        g = (1.58 + this.rand() * 0.36) * warm;
        b = 0.34 * warm;
      } else {
        // Crisp electric-cyan Spider-suit / armor kinetic arc spark
        const cool = 0.88 + this.rand() * 0.24;
        r = (0.38 + this.rand() * 0.28) * cool;
        g = (2.15 + this.rand() * 0.42) * cool;
        b = 3.15 * cool;
      }

      this.emitStreak(
        pos.x + n.x * 0.05,
        pos.y + n.y * 0.05,
        pos.z + n.z * 0.05,
        vx,
        vy,
        vz,
        (heavy ? 0.22 : 0.16) + this.rand() * (heavy ? 0.22 : 0.15),
        (heavy ? 0.022 : 0.016) + this.rand() * 0.015,
        heavy ? 0.056 : 0.048,
        heavy ? 0.19 : 0.14,
        3.5,
        -11.2,
        r,
        g,
        b,
        heavy ? 0.96 : 0.90
      );
    }

    // 2. Heavy finisher radial kinetic starburst flare spikes
    if (heavy) {
      const flareCount = 6;
      for (let i = 0; i < flareCount; i++) {
        const ang = ((i + (this.rand() - 0.5) * 0.35) / flareCount) * Math.PI * 2.0;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const speed = 11.5 + this.rand() * 7.0;
        const isCyan = i % 2 === 1;

        this.emitStreak(
          pos.x + n.x * 0.06,
          pos.y + n.y * 0.06,
          pos.z + n.z * 0.06,
          (tU.x * ca + tV.x * sa + n.x * 0.22) * speed,
          (tU.y * ca + tV.y * sa + n.y * 0.22) * speed,
          (tU.z * ca + tV.z * sa + n.z * 0.22) * speed,
          0.11 + this.rand() * 0.07,
          0.030 + this.rand() * 0.016,
          0.068,
          0.26,
          7.2,
          -1.6,
          isCyan ? 0.58 : 3.15,
          isCyan ? 2.48 : 2.05,
          isCyan ? 3.25 : 0.55,
          0.95
        );
      }
    }

    // 3. Tight kinetic flash core puff + subtle impact shock dust ring
    const flashCount = heavy ? 2 : 1;
    for (let i = 0; i < flashCount; i++) {
      this.emitPuff(
        pos.x + n.x * 0.07,
        pos.y + n.y * 0.07,
        pos.z + n.z * 0.07,
        n.x * (0.6 + this.rand() * 0.8),
        n.y * (0.6 + this.rand() * 0.8),
        n.z * (0.6 + this.rand() * 0.8),
        heavy ? 0.19 : 0.14,
        heavy ? 0.26 : 0.18,
        heavy ? 1.05 : 0.68,
        (this.rand() - 0.5) * 4.2,
        5.5,
        0.0,
        1.95,
        1.52,
        0.92,
        heavy ? 0.44 : 0.34
      );
    }

    const dustCount = heavy ? 6 : 3;
    for (let i = 0; i < dustCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.45) / dustCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const radSpd = (heavy ? 3.6 : 2.3) + this.rand() * (heavy ? 2.8 : 1.7);
      const shade = 0.82 + this.rand() * 0.18;

      this.emitPuff(
        pos.x + n.x * 0.08 + (tU.x * ca + tV.x * sa) * 0.12,
        pos.y + n.y * 0.08 + (tU.y * ca + tV.y * sa) * 0.12,
        pos.z + n.z * 0.08 + (tU.z * ca + tV.z * sa) * 0.12,
        (tU.x * ca + tV.x * sa) * radSpd + n.x * 0.85,
        (tU.y * ca + tV.y * sa) * radSpd + n.y * 0.85,
        (tU.z * ca + tV.z * sa) * radSpd + n.z * 0.85,
        (heavy ? 0.32 : 0.24) + this.rand() * 0.15,
        heavy ? 0.22 : 0.16,
        (heavy ? 1.15 : 0.72) + this.rand() * 0.32,
        (this.rand() - 0.5) * 3.6,
        4.8,
        0.35,
        0.86 * shade,
        0.84 * shade,
        0.80 * shade,
        heavy ? 0.34 : 0.24
      );
    }
  }

  /**
   * Emits bright pearlescent white silk strand streaks plus a misty pressurized
   * web-impact splash puff when web-shots hit or cocoon an enemy.
   */
  public spawnWebCocoonBurst(pos: THREE.Vector3, normal: THREE.Vector3): void {
    const n = this._v0.copy(normal);
    if (n.lengthSq() < 1e-6) {
      n.set(0, 1, 0);
    } else {
      n.normalize();
    }

    const ref = Math.abs(n.y) < 0.9 ? this._up : this._fallbackUp;
    const tU = this._v1.crossVectors(ref, n).normalize();
    const tV = this._v2.crossVectors(n, tU).normalize();

    // 1. Radiating pearlescent white cocoon silk strand lashes
    const strandCount = 14;
    for (let i = 0; i < strandCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.52) / strandCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const speed = 6.5 + this.rand() * 8.2;
      const normalLift = 0.18 + this.rand() * 0.36;

      const vx = (tU.x * ca + tV.x * sa + n.x * normalLift) * speed;
      const vy = (tU.y * ca + tV.y * sa + n.y * normalLift) * speed;
      const vz = (tU.z * ca + tV.z * sa + n.z * normalLift) * speed;

      const pearlCool = i % 3 === 0;
      this.emitStreak(
        pos.x + n.x * 0.06,
        pos.y + n.y * 0.06,
        pos.z + n.z * 0.06,
        vx,
        vy,
        vz,
        0.28 + this.rand() * 0.20,
        0.022 + this.rand() * 0.018,
        0.072,
        0.26,
        7.0,
        -1.4,
        pearlCool ? 1.24 : 1.40,
        pearlCool ? 1.38 : 1.45,
        pearlCool ? 1.58 : 1.54,
        0.94
      );
    }

    // 2. Elastic silk rebound tendrils kicking outward along impact normal
    const tendrilCount = 6;
    for (let i = 0; i < tendrilCount; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const spread = 0.25 + this.rand() * 0.42;
      const ca = Math.cos(ang) * spread;
      const sa = Math.sin(ang) * spread;
      const speed = 4.5 + this.rand() * 5.4;

      this.emitStreak(
        pos.x + n.x * 0.08,
        pos.y + n.y * 0.08,
        pos.z + n.z * 0.08,
        (n.x + tU.x * ca + tV.x * sa) * speed,
        (n.y + tU.y * ca + tV.y * sa) * speed,
        (n.z + tU.z * ca + tV.z * sa) * speed,
        0.24 + this.rand() * 0.18,
        0.018 + this.rand() * 0.013,
        0.078,
        0.22,
        5.6,
        -3.0,
        1.42,
        1.46,
        1.55,
        0.90
      );
    }

    // 3. Misty pressurized pearlescent web-impact splash puff cloud
    const mistRingCount = 10;
    for (let i = 0; i < mistRingCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.48) / mistRingCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const speed = 1.8 + this.rand() * 3.1;

      this.emitPuff(
        pos.x + n.x * 0.10 + (tU.x * ca + tV.x * sa) * 0.14,
        pos.y + n.y * 0.10 + (tU.y * ca + tV.y * sa) * 0.14,
        pos.z + n.z * 0.10 + (tU.z * ca + tV.z * sa) * 0.14,
        (tU.x * ca + tV.x * sa + n.x * 0.48) * speed,
        (tU.y * ca + tV.y * sa + n.y * 0.48) * speed,
        (tU.z * ca + tV.z * sa + n.z * 0.48) * speed,
        0.36 + this.rand() * 0.24,
        0.26 + this.rand() * 0.16,
        1.20 + this.rand() * 0.65,
        (this.rand() - 0.5) * 3.4,
        4.2,
        0.45,
        1.02,
        1.06,
        1.12,
        0.46
      );
    }

    // 4. Soft center web-vapor bloom puffs
    for (let i = 0; i < 2; i++) {
      this.emitPuff(
        pos.x + n.x * 0.08,
        pos.y + n.y * 0.08,
        pos.z + n.z * 0.08,
        n.x * (0.9 + this.rand() * 1.1),
        n.y * (0.9 + this.rand() * 1.1) + 0.35,
        n.z * (0.9 + this.rand() * 1.1),
        0.32 + this.rand() * 0.18,
        0.34,
        1.45 + this.rand() * 0.35,
        (this.rand() - 0.5) * 2.6,
        3.8,
        0.5,
        1.06,
        1.09,
        1.15,
        0.40
      );
    }
  }

  /**
   * Emits a radial ground/rooftop dust ring plus a fiery orange-amber spark
   * burst when an Exo-Brute slams the ground or gets launched.
   */
  public spawnHeavyShockwave(pos: THREE.Vector3): void {
    const wet = this.lastWetness;
    const baseDustR = 0.62 - wet * 0.12;
    const baseDustG = 0.56 - wet * 0.08;
    const baseDustB = 0.48 + wet * 0.04;

    // 1. Expanding radial ground/rooftop shockwave dust ring
    const ringCount = 20;
    for (let i = 0; i < ringCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.42) / ringCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const startOff = 0.35 + this.rand() * 0.45;
      const radialSpeed = 6.8 + this.rand() * 6.4;
      const liftSpeed = 0.9 + this.rand() * 1.9;
      const shade = 0.82 + this.rand() * 0.30;

      this.emitPuff(
        pos.x + ca * startOff,
        pos.y + 0.22 + this.rand() * 0.22,
        pos.z + sa * startOff,
        ca * radialSpeed,
        liftSpeed,
        sa * radialSpeed,
        0.72 + this.rand() * 0.50,
        0.48 + this.rand() * 0.24,
        2.15 + this.rand() * 1.15,
        (this.rand() - 0.5) * 2.8,
        3.0,
        0.55,
        baseDustR * shade,
        baseDustG * shade,
        baseDustB * shade,
        0.48
      );
    }

    // 2. Incandescent fiery concussion core flash puffs
    for (let i = 0; i < 3; i++) {
      const ang = (i / 3) * Math.PI * 2.0 + this.rand() * 0.6;
      this.emitPuff(
        pos.x + Math.cos(ang) * 0.25,
        pos.y + 0.24 + this.rand() * 0.16,
        pos.z + Math.sin(ang) * 0.25,
        Math.cos(ang) * 2.2,
        1.6 + this.rand() * 1.6,
        Math.sin(ang) * 2.2,
        0.24 + this.rand() * 0.10,
        0.42,
        1.65 + this.rand() * 0.35,
        (this.rand() - 0.5) * 3.8,
        4.5,
        0.4,
        2.35,
        1.05,
        0.28,
        0.46
      );
    }

    // 3. Rising central masonry/crater dust plume
    for (let i = 0; i < 3; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const rad = this.rand() * 0.45;
      const shade = 0.74 + this.rand() * 0.24;
      this.emitPuff(
        pos.x + Math.cos(ang) * rad,
        pos.y + 0.20,
        pos.z + Math.sin(ang) * rad,
        Math.cos(ang) * 1.8,
        2.2 + this.rand() * 2.4,
        Math.sin(ang) * 1.8,
        0.78 + this.rand() * 0.38,
        0.52,
        2.20 + this.rand() * 0.65,
        (this.rand() - 0.5) * 2.0,
        2.4,
        0.7,
        baseDustR * shade,
        baseDustG * shade,
        baseDustB * shade,
        0.40
      );
    }

    // 4. Fiery orange-amber spark eruption shower
    const sparkCount = 22;
    for (let i = 0; i < sparkCount; i++) {
      const ang = ((i + (this.rand() - 0.5) * 0.55) / sparkCount) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const horiz = 5.5 + this.rand() * 10.5;
      const up = 3.2 + this.rand() * 7.8;

      const heat = this.rand();
      let r: number;
      let g: number;
      let b: number;
      if (heat < 0.28) {
        // Hot golden-yellow core sparks
        r = 3.15;
        g = 2.05;
        b = 0.45;
      } else if (heat < 0.70) {
        // Molten amber sparks
        r = 2.95;
        g = 1.25;
        b = 0.20;
      } else {
        // Deep fiery orange ember streaks
        r = 2.75;
        g = 0.72;
        b = 0.12;
      }

      this.emitStreak(
        pos.x + ca * 0.28,
        pos.y + 0.18,
        pos.z + sa * 0.28,
        ca * horiz,
        up,
        sa * horiz,
        0.30 + this.rand() * 0.36,
        0.024 + this.rand() * 0.024,
        0.052,
        0.18,
        2.6,
        -12.8,
        r,
        g,
        b,
        0.95
      );
    }

    // 5. Fractured asphalt / rooftop concrete ballistic debris chips
    const debrisCount = 8;
    for (let i = 0; i < debrisCount; i++) {
      const ang = this.rand() * Math.PI * 2.0;
      const horiz = 4.0 + this.rand() * 5.5;
      const up = 3.5 + this.rand() * 4.2;
      const tone = 0.28 + this.rand() * 0.24;

      this.emitStreak(
        pos.x + Math.cos(ang) * 0.30,
        pos.y + 0.14,
        pos.z + Math.sin(ang) * 0.30,
        Math.cos(ang) * horiz,
        up,
        Math.sin(ang) * horiz,
        0.42 + this.rand() * 0.36,
        0.032 + this.rand() * 0.024,
        0.032,
        0.09,
        1.1,
        -13.2,
        tone * 1.04,
        tone,
        tone * 0.93,
        0.88
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Public API: Per-Frame Update (Zero Heap Allocations)
  // ---------------------------------------------------------------------------

  public update(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    lighting: LightingState,
    diveAmount: number
  ): void {
    const safeDt = Math.min(Math.max(dt, 0.0), 0.1);
    const safeDive = Math.min(Math.max(diveAmount, 0.0), 1.0);

    // Cache normalized sun direction, live Manhattan cross-avenue wind & weather intensities
    this._sunDir.copy(lighting.sunDirection);
    if (this._sunDir.lengthSq() > 1e-6) {
      this._sunDir.normalize();
    } else {
      this._sunDir.set(0.0, 1.0, 0.0);
    }

    const isStorm = lighting.weather === 'thunderstorm';
    if (lighting.windVelocity) {
      const gustX = Math.sin(time * 0.42 + playerPos.z * 0.004) * (isStorm ? 2.4 : 0.9);
      const gustZ = Math.cos(time * 0.34 + playerPos.x * 0.004) * (isStorm ? 2.0 : 0.75);
      this._windVel.set(
        lighting.windVelocity.x + gustX,
        lighting.windVelocity.y,
        lighting.windVelocity.z + gustZ
      );
    } else {
      const baseWind = isStorm ? 6.5 : 2.8;
      const windAng = -0.68 + Math.sin(time * 0.14) * 0.28;
      this._windVel.set(
        Math.cos(windAng) * baseWind + Math.sin(time * 0.47) * 1.1,
        0.0,
        Math.sin(windAng) * baseWind + Math.cos(time * 0.39) * 0.9
      );
    }

    // Incrementally integrate wrapped horizontal wind offsets for C1-smooth gust advection
    const dwx = this._windVel.x * safeDt;
    const dwz = this._windVel.z * safeDt;
    this.rainWindOffX = ((this.rainWindOffX + dwx) % RAIN_BOX_SIZE + RAIN_BOX_SIZE) % RAIN_BOX_SIZE;
    this.rainWindOffZ = ((this.rainWindOffZ + dwz) % RAIN_BOX_SIZE + RAIN_BOX_SIZE) % RAIN_BOX_SIZE;
    this.curtainWindOffX =
      ((this.curtainWindOffX + dwx * 0.85) % RAIN_CURTAIN_BOX_XZ + RAIN_CURTAIN_BOX_XZ) % RAIN_CURTAIN_BOX_XZ;
    this.curtainWindOffZ =
      ((this.curtainWindOffZ + dwz * 0.85) % RAIN_CURTAIN_BOX_XZ + RAIN_CURTAIN_BOX_XZ) % RAIN_CURTAIN_BOX_XZ;
    this.snowWindOffX =
      ((this.snowWindOffX + dwx * 0.62) % SNOW_BOX_SIZE + SNOW_BOX_SIZE) % SNOW_BOX_SIZE;
    this.snowWindOffZ =
      ((this.snowWindOffZ + dwz * 0.62) % SNOW_BOX_SIZE + SNOW_BOX_SIZE) % SNOW_BOX_SIZE;
    this.mistWindOffX =
      ((this.mistWindOffX + dwx * 0.42) % MIST_BOX_XZ + MIST_BOX_XZ) % MIST_BOX_XZ;
    this.mistWindOffZ =
      ((this.mistWindOffZ + dwz * 0.42) % MIST_BOX_XZ + MIST_BOX_XZ) % MIST_BOX_XZ;

    const rainIntensity = Math.min(
      Math.max(
        lighting.rainIntensity ?? (lighting.wetness > 0.55 ? (lighting.wetness - 0.5) * 2.0 : 0.0),
        0.0
      ),
      1.0
    );
    const snowIntensity = Math.min(Math.max(lighting.snowIntensity ?? 0.0, 0.0), 1.0);
    const fogHeightDensity = Math.min(Math.max(lighting.fogHeightDensity ?? 0.0, 0.0), 1.0);

    this.lastWetness = lighting.wetness;
    this.lastRainIntensity = rainIntensity;
    this.lastSnowIntensity = snowIntensity;
    this.lastFogHeightDensity = fogHeightDensity;
    this.lastPlayerX = playerPos.x;
    this.lastPlayerZ = playerPos.z;
    this._lastPlayerPos.copy(playerPos);
    this._lastPlayerVel.copy(playerVel);

    if (!this.initializedNearPlayer) {
      this.initializedNearPlayer = true;
      this.prevPlayerY = playerPos.y;
      this.splashSurfaceY = playerPos.y + 0.05;
      this.refreshNearestSteamColumns(playerPos.x, playerPos.z);
      this.positionPigeonFlocks(playerPos.x, playerPos.y, playerPos.z);
    }

    const speedSq = playerVel.lengthSq();
    const speed = Math.sqrt(speedSq);

    // 0. Update 3D Branching Volumetric Lightning FIRST so all weather layers illuminate in lockstep
    this.updateLightning(safeDt, time, playerPos, lighting);
    this.liveLightningFlash = Math.min(
      Math.max(this.lightningFlashIntensity, lighting.lightningFlash ?? 0.0),
      1.0
    );

    // 1. Update Manhattan Street Steam Plumes
    this.updateSteamPlumes(safeDt, time, playerPos, lighting);

    // 2. Update Multi-Layered GPU Rain, Rain Curtain Sheets, 3D Splash Ripples & Micro-Spray
    this.updateRain(safeDt, time, playerPos, playerVel, speed, lighting, rainIntensity);

    // 2E. Update GPU-Animated 3D Swirling NYC Winter Snowfall Volume
    this.updateSnowfall(safeDt, time, playerPos, playerVel, lighting, snowIntensity);

    // 2F. Update Low-Altitude Volumetric Street-Canyon Mist & Hudson Waterfront Fog Sheets
    this.updateCanyonMist(time, playerPos, lighting, fogHeightDensity);

    // 3. Update High-Speed Wind Streaks & Dive Shock Trails
    this.updateWindAndDiveVfx(safeDt, time, playerPos, playerVel, speed, lighting, safeDive);

    // 4. Update Pooled Volumetric Puffs & Directional Burst Streaks
    this.updatePuffPool(safeDt, lighting);
    this.updateStreakPool(safeDt, lighting);

    // 5. Update 60 Instanced Flapping Rooftop Pigeons & Dynamic 25m Scatter
    this.updatePigeonFlocks(safeDt, time, playerPos, playerVel, lighting);

    this.prevPlayerY = playerPos.y;
  }

  // ---------------------------------------------------------------------------
  // Public API: Resource Cleanup
  // ---------------------------------------------------------------------------

  public dispose(): void {
    this.scene.remove(this.root);

    this.steamGeometry.dispose();
    this.steamMaterial.dispose();

    this.rainGeometry.dispose();
    this.rainMaterial.dispose();

    this.rainCurtainGeometry.dispose();
    this.rainCurtainMaterial.dispose();

    this.splashRingGeometry.dispose();
    this.splashRingMaterial.dispose();

    this.lightningGeometry.dispose();
    this.lightningMaterial.dispose();

    this.snowGeometry.dispose();
    this.snowMaterial.dispose();

    this.mistGeometry.dispose();
    this.mistMaterial.dispose();

    this.windGeometry.dispose();
    this.windMaterial.dispose();

    this.diveConeGeometry.dispose();
    this.diveConeMaterial.dispose();

    this.puffGeometry.dispose();
    this.puffMaterial.dispose();

    this.streakGeometry.dispose();
    this.streakMaterial.dispose();

    this.pigeonMesh.dispose();
    this.pigeonGeometry.dispose();
    this.pigeonMaterial.dispose();
  }

  // ---------------------------------------------------------------------------
  // System 1 Implementation: Manhattan Street Steam Plumes
  // ---------------------------------------------------------------------------

  private updateSteamPlumes(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    lighting: LightingState
  ): void {
    if (this.maxSteamPlumes <= 0) {
      this.steamMesh.visible = false;
      return;
    }

    this.steamMesh.visible = true;
    this.steamRefreshAccum += dt;
    const dxCheck = playerPos.x - this.steamLastCheckX;
    const dzCheck = playerPos.z - this.steamLastCheckZ;
    if (this.steamRefreshAccum >= 0.45 || dxCheck * dxCheck + dzCheck * dzCheck > 1225.0) {
      this.steamRefreshAccum = 0.0;
      this.refreshNearestSteamColumns(playerPos.x, playerPos.z);
    }

    const u = this.steamMaterial.uniforms;
    u.uTime.value = time;
    // Respond organically to live Manhattan wind gusts (clamped so plumes stay readable)
    const wx = Math.min(Math.max(this._windVel.x * 0.24, -1.8), 1.8);
    const wz = Math.min(Math.max(this._windVel.z * 0.24, -1.8), 1.8);
    (u.uWindDir.value as THREE.Vector2).set(wx, wz);
    // Cool rainy/snowy/night air condenses richer iconic NYC street steam plumes
    const coldBoost = (lighting.snowIntensity ?? 0) * 0.28 + (lighting.fogHeightDensity ?? 0) * 0.12;
    u.uSteamBoost.value = 0.92 + lighting.wetness * 0.26 + lighting.nightEmissive * 0.14 + coldBoost;
    (u.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
    u.uLightningFlash.value = this.liveLightningFlash;
  }

  private refreshNearestSteamColumns(px: number, pz: number): void {
    this.steamLastCheckX = px;
    this.steamLastCheckZ = pz;

    const catalogLen = MANHATTAN_STEAM_CATALOG.length;
    const activeCols = Math.min(this.maxSteamPlumes, catalogLen);
    if (activeCols <= 0) {
      this.activeSteamSlots.fill(-1);
      return;
    }

    for (let i = 0; i < catalogLen; i++) {
      const dx = this.steamCatalogX[i] - px;
      const dz = this.steamCatalogZ[i] - pz;
      this.steamCatalogDistSq[i] = dx * dx + dz * dz;
      this.steamCatalogSelected[i] = 0;
    }

    // Select top `activeCols` closest real Manhattan intersections without allocating
    let selectedCount = 0;
    while (selectedCount < activeCols) {
      let bestIdx = -1;
      let bestDistSq = Infinity;
      for (let i = 0; i < catalogLen; i++) {
        if (this.steamCatalogSelected[i] === 0 && this.steamCatalogDistSq[i] < bestDistSq) {
          bestDistSq = this.steamCatalogDistSq[i];
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      this.steamCatalogSelected[bestIdx] = 1;
      selectedCount++;
    }

    // Clear out-of-budget trailing slots so expanding the budget later never reuses stale entries
    for (let slot = activeCols; slot < ACTIVE_STEAM_COLUMNS; slot++) {
      this.activeSteamSlots[slot] = -1;
    }

    // Preserve already-active slots within budget that remain in the selected set (zero popping!)
    let dirty = false;
    for (let slot = 0; slot < activeCols; slot++) {
      const curIdx = this.activeSteamSlots[slot];
      if (curIdx >= 0 && this.steamCatalogSelected[curIdx] === 1) {
        // Mark as 2 = already placed in a stable slot
        this.steamCatalogSelected[curIdx] = 2;
      } else {
        this.activeSteamSlots[slot] = -1;
      }
    }

    // Fill vacated slots within budget with newly entered closer intersections
    let catCursor = 0;
    for (let slot = 0; slot < activeCols; slot++) {
      if (this.activeSteamSlots[slot] >= 0) continue;
      while (catCursor < catalogLen && this.steamCatalogSelected[catCursor] !== 1) {
        catCursor++;
      }
      if (catCursor >= catalogLen) break;

      const idx = catCursor++;
      this.activeSteamSlots[slot] = idx;
      this.writeSteamSlot(slot, idx);
      dirty = true;
    }

    if (dirty) {
      this.steamOriginAttr.needsUpdate = true;
      this.steamStyleAttr.needsUpdate = true;
    }
  }

  private writeSteamSlot(slot: number, catalogIdx: number): void {
    const def = MANHATTAN_STEAM_CATALOG[catalogIdx];
    const wx = this.steamCatalogX[catalogIdx];
    const wz = this.steamCatalogZ[catalogIdx];
    const basePuff = slot * PUFFS_PER_STEAM_COLUMN;

    for (let p = 0; p < PUFFS_PER_STEAM_COLUMN; p++) {
      const off = (basePuff + p) * 4;
      this.steamOriginData[off] = wx;
      this.steamOriginData[off + 1] = def.baseY;
      this.steamOriginData[off + 2] = wz;
      this.steamOriginData[off + 3] = def.heightM;

      this.steamStyleData[off] = def.neonR;
      this.steamStyleData[off + 1] = def.neonG;
      this.steamStyleData[off + 2] = def.neonB;
      this.steamStyleData[off + 3] = def.intensity;
    }
  }

  // ---------------------------------------------------------------------------
  // System 2 Implementation: Multi-Layered Rain, Curtains, Splashes & Micro-Spray
  // ---------------------------------------------------------------------------

  private updateRain(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    speed: number,
    lighting: LightingState,
    rainIntensity: number
  ): void {
    if (rainIntensity <= 0.01 || this.maxRainParticles <= 0) {
      this.rainMesh.visible = false;
      this.rainCurtainMesh.visible = false;
      this.splashRingMesh.visible = false;
      this.splashSurfaceAlpha = 0.0;
      this.rainSplashAccum = 0.0;
      return;
    }

    // 2A. Near/Mid GPU Falling Rain Streaks
    this.rainGeometry.instanceCount = this.maxRainParticles;
    this.rainMesh.visible = true;

    // Smoothly damp player velocity so rain angle glides organically during sharp web releases
    const damp = 1.0 - Math.exp(-dt * 9.0);
    this.rainSmoothedVel.lerp(playerVel, damp);

    const u = this.rainMaterial.uniforms;
    u.uTime.value = time;
    (u.uBoxCenter.value as THREE.Vector3).copy(playerPos);
    (u.uPlayerVel.value as THREE.Vector3).copy(this.rainSmoothedVel);
    (u.uWindVel.value as THREE.Vector3).copy(this._windVel);
    (u.uWindOffset.value as THREE.Vector2).set(this.rainWindOffX, this.rainWindOffZ);
    u.uRainIntensity.value = rainIntensity;
    (u.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
    u.uLightningFlash.value = this.liveLightningFlash;

    // 2B. Mid/Far Sweeping Volumetric Rain Curtain Sheets
    if (rainIntensity > 0.04 && this.maxRainCurtains > 0) {
      this.rainCurtainGeometry.instanceCount = this.maxRainCurtains;
      this.rainCurtainMesh.visible = true;
      const cu = this.rainCurtainMaterial.uniforms;
      cu.uTime.value = time;
      (cu.uBoxCenter.value as THREE.Vector3).copy(playerPos);
      (cu.uWindVel.value as THREE.Vector3).copy(this._windVel);
      (cu.uWindOffset.value as THREE.Vector2).set(this.curtainWindOffX, this.curtainWindOffZ);
      cu.uRainIntensity.value = rainIntensity;
      (cu.uSunDir.value as THREE.Vector3).copy(this._sunDir);
      (cu.uSunColor.value as THREE.Color).copy(lighting.sunColor);
      cu.uSunIntensity.value = lighting.sunIntensity;
      (cu.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
      (cu.uFogColor.value as THREE.Color).copy(lighting.fogColor);
      cu.uFogDensity.value = lighting.fogDensity;
      cu.uNightEmissive.value = lighting.nightEmissive;
      cu.uLightningFlash.value = this.liveLightningFlash;
    } else {
      this.rainCurtainMesh.visible = false;
    }

    // 2C. 3D Wet-Surface Splash Ripples & Pooled Rain Splash Mist / Rebound Droplets
    this.updateRainSplashes(dt, time, playerPos, playerVel, speed, lighting, rainIntensity);
  }

  private updateRainSplashes(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    speed: number,
    lighting: LightingState,
    rainIntensity: number
  ): void {
    if (rainIntensity <= 0.25) {
      this.splashSurfaceAlpha = 0.0;
      this.splashRingMesh.visible = false;
      this.rainSplashAccum = 0.0;
      return;
    }

    const splashStrength = Math.min((rainIntensity - 0.25) / 0.75, 1.0);
    const dyFrame = Math.abs(playerPos.y - this.prevPlayerY);
    const isLevelSurface = Math.abs(playerVel.y) < 1.15 && dyFrame < 0.14 && speed < 22.0;

    if (isLevelSurface) {
      this.splashStableTimer = Math.min(this.splashStableTimer + dt, 1.0);
      if (this.splashStableTimer > 0.08) {
        this.splashSurfaceY = playerPos.y + 0.05;
      }
      this.splashSurfaceAlpha += (1.0 - this.splashSurfaceAlpha) * (1.0 - Math.exp(-dt * 8.0));
    } else {
      this.splashStableTimer = 0.0;
      this.splashSurfaceAlpha *= Math.exp(-dt * 7.5);
    }

    // GPU Instanced Horizontal Splash Ripple Rings (strictly locked to flat street/plaza surfaces — NEVER float off rooftop edges!)
    const ringAlpha = playerPos.y < 16.5 ? this.splashSurfaceAlpha * splashStrength : 0.0;
    if (ringAlpha > 0.015 && this.maxSplashRings > 0) {
      this.splashRingGeometry.instanceCount = this.maxSplashRings;
      this.splashRingMesh.visible = true;
      const su = this.splashRingMaterial.uniforms;
      su.uTime.value = time;
      (su.uSurfaceCenter.value as THREE.Vector3).set(
        playerPos.x,
        this.splashSurfaceY,
        playerPos.z
      );
      su.uSpreadRadius.value = 12.0;
      su.uSplashAlpha.value = ringAlpha;
      (su.uSunColor.value as THREE.Color).copy(lighting.sunColor);
      (su.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
      (su.uFogColor.value as THREE.Color).copy(lighting.fogColor);
      su.uFogDensity.value = lighting.fogDensity;
      su.uNightEmissive.value = lighting.nightEmissive;
      su.uLightningFlash.value = this.liveLightningFlash;
    } else {
      this.splashRingMesh.visible = false;
    }

    // Pooled 3D Rain Splash Mist & Micro-Spray Droplets (respects pool headroom & mobile VR budget!)
    const nearStreetLow = playerPos.y < 34.0;
    if (!isLevelSurface && !nearStreetLow) {
      this.rainSplashAccum = 0.0;
      return;
    }

    const budgetScale = Math.min(this.maxRainParticles / RAIN_PARTICLE_COUNT, 1.0);
    const emitRate = (8.0 + 18.0 * splashStrength) * (0.30 + 0.70 * budgetScale);
    this.rainSplashAccum += emitRate * dt;
    if (this.rainSplashAccum > 4.0) this.rainSplashAccum = 4.0;

    let emitted = 0;
    while (this.rainSplashAccum >= 1.0 && emitted < 3) {
      this.rainSplashAccum -= 1.0;
      emitted++;

      // Leave generous headroom in puff & streak pools for combat/web/landing/wall-run bursts
      const canEmitPuff = this.activePuffCount < Math.floor(PUFF_POOL_SIZE * 0.56);
      const canEmitStreak = this.activeStreakCount < Math.floor(STREAK_POOL_SIZE * 0.56);
      if (!canEmitPuff && !canEmitStreak) break;

      const ang = this.rand() * Math.PI * 2.0;
      const maxRad = isLevelSurface ? (playerPos.y > 24.0 ? 6.5 : 14.0) : 18.0;
      const rad = 2.0 + Math.sqrt(this.rand()) * (maxRad - 2.0);
      const sx = playerPos.x + Math.cos(ang) * rad;
      const sz = playerPos.z + Math.sin(ang) * rad;
      const sy = isLevelSurface
        ? playerPos.y + 0.08
        : Math.max(0.6, Math.min(playerPos.y - 3.5, 11.8));

      // Subtle rising wet-asphalt / rooftop splash mist puff (every ~2nd splash)
      if (canEmitPuff && this.rand() < 0.48) {
        this.emitPuff(
          sx,
          sy + 0.06,
          sz,
          this._windVel.x * 0.22 + (this.rand() - 0.5) * 0.6,
          0.35 + this.rand() * 0.55,
          this._windVel.z * 0.22 + (this.rand() - 0.5) * 0.6,
          0.42 + this.rand() * 0.36,
          0.26 + this.rand() * 0.18,
          0.95 + this.rand() * 0.62,
          (this.rand() - 0.5) * 1.8,
          2.6,
          0.18,
          0.78,
          0.84,
          0.92,
          (0.11 + 0.08 * splashStrength)
        );
      }

      // Crisp upward micro-rebound raindrop crown droplet
      if (canEmitStreak && isLevelSurface) {
        const kickAng = this.rand() * Math.PI * 2.0;
        const horiz = 0.6 + this.rand() * 1.4;
        const up = 1.6 + this.rand() * 2.1;
        this.emitStreak(
          sx,
          sy,
          sz,
          Math.cos(kickAng) * horiz + this._windVel.x * 0.12,
          up,
          Math.sin(kickAng) * horiz + this._windVel.z * 0.12,
          0.16 + this.rand() * 0.16,
          0.011 + this.rand() * 0.008,
          0.038,
          0.08,
          1.4,
          -12.5,
          0.82,
          0.90,
          1.0,
          0.42 + 0.26 * splashStrength
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // System 2D Implementation: 3D Procedural Branching Volumetric Lightning Bolts
  // ---------------------------------------------------------------------------

  private updateLightning(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    lighting: LightingState
  ): void {
    const isThunderstorm = lighting.weather === 'thunderstorm';

    // When entering thunderstorm preset, deliver an iconic first strike within 1.2–3.0s
    if (isThunderstorm && this.lastWeather !== 'thunderstorm') {
      this.lightningCooldown = 1.2 + this.rand() * 1.8;
    }
    this.lastWeather = lighting.weather;

    if (isThunderstorm) {
      this.lightningCooldown -= dt;
      if (this.lightningCooldown <= 0.0) {
        this.triggerLightning(playerPos);
      }
    }

    if (!this.lightningActive) {
      this.lightningFlashIntensity = 0.0;
      this.lightningMesh.visible = false;
      return;
    }

    this.lightningAge += dt;
    const envelope = this.evaluateLightningEnvelope(this.lightningAge);
    if (envelope <= 0.002) {
      this.lightningActive = false;
      this.lightningFlashIntensity = 0.0;
      this.lightningMesh.visible = false;
      return;
    }

    const strength = this.lightningStrikeStrength;
    this.lightningFlashIntensity = Math.min(envelope * strength, 1.0);
    this.lightningMesh.visible = this.lightningSegCount > 0;

    const u = this.lightningMaterial.uniforms;
    u.uTime.value = time;
    u.uFlashIntensity.value = this.lightningFlashIntensity;
    // Slight overdrive at blazing peak & secondary restrike so HDR core arcs pop against dark storm deck
    u.uBoltPulse.value = envelope * strength * 1.35;
    u.uFogDensity.value = lighting.fogDensity;
  }

  /**
   * Authentic multi-pulse thunderstorm restrike envelope:
   *  - 0.00s..0.015s: blazing initial return-stroke peak (1.0)
   *  - 0.06s: crisp ionization dip (~0.24)
   *  - 0.11s: secondary restrike flash (~0.90)
   *  - 0.15s..0.68s: exponential plasma channel afterglow (~0.38s fade scale)
   */
  private evaluateLightningEnvelope(age: number): number {
    if (age < 0.0 || age > 0.72) return 0.0;
    if (age < 0.015) {
      return 0.68 + 0.32 * (age / 0.015);
    }
    if (age < 0.06) {
      const t = (age - 0.015) / 0.045;
      const s = t * t * (3.0 - 2.0 * t);
      return 1.0 - 0.76 * s;
    }
    if (age < 0.11) {
      const t = (age - 0.06) / 0.05;
      const s = t * t * (3.0 - 2.0 * t);
      return 0.24 + 0.66 * s;
    }
    if (age < 0.155) {
      const t = (age - 0.11) / 0.045;
      return 0.90 - 0.34 * t;
    }
    // Smooth exponential afterglow fade out through 0.38s -> 0.72s
    const after = Math.exp(-(age - 0.155) / 0.135) * 0.56;
    const tailCut = age > 0.58 ? Math.max(0.0, 1.0 - (age - 0.58) / 0.14) : 1.0;
    return after * tailCut;
  }

  private generateLightningBolt(origin: THREE.Vector3): void {
    this.lightningSegCount = 0;

    // Bias strike azimuth ahead of player's current forward travel vector when available
    const fwdX = this.flowForward.x;
    const fwdZ = this.flowForward.z;
    const fwdLen = Math.hypot(fwdX, fwdZ);
    const baseAz = fwdLen > 0.05 ? Math.atan2(fwdZ, fwdX) : -Math.PI * 0.5;
    const azSpread = this.rand() < 0.74 ? (this.rand() - 0.5) * 2.4 : (this.rand() - 0.5) * Math.PI * 2.0;
    const azimuth = baseAz + azSpread;

    const strikeDist = 280.0 + this.rand() * 970.0; // 280m..1250m across Midtown / Hudson River
    const startY = 900.0 + this.rand() * 450.0;     // 900m..1350m storm cloud anvil deck
    const endY = 10.0 + this.rand() * 135.0;        // Midtown spires / Hudson waterfront

    const startX = origin.x + Math.cos(azimuth) * strikeDist;
    const startZ = origin.z + Math.sin(azimuth) * strikeDist;
    const endX = startX + (this.rand() - 0.5) * 210.0;
    const endZ = startZ + (this.rand() - 0.5) * 210.0;

    // 1. Main Trunk via iterative midpoint displacement (32 jagged segments, zero heap allocs)
    const trunkSegs = 32;
    this.displaceBoltPolyline(
      startX,
      startY,
      startZ,
      endX,
      endY,
      endZ,
      trunkSegs,
      82.0 + this.rand() * 38.0
    );

    for (let i = 0; i <= trunkSegs; i++) {
      this.trunkPtsX[i] = this.boltPtsX[i];
      this.trunkPtsY[i] = this.boltPtsY[i];
      this.trunkPtsZ[i] = this.boltPtsZ[i];
    }

    for (let i = 0; i < trunkSegs; i++) {
      const t0 = i / trunkSegs;
      const t1 = (i + 1) / trunkSegs;
      const w0 = 6.2 - t0 * 2.4;
      const w1 = 6.2 - t1 * 2.4;
      this.pushLightningSegment(
        this.trunkPtsX[i],
        this.trunkPtsY[i],
        this.trunkPtsZ[i],
        this.trunkPtsX[i + 1],
        this.trunkPtsY[i + 1],
        this.trunkPtsZ[i + 1],
        w0,
        w1,
        1.0
      );
    }

    // 2. 2–4 Forked Secondary Branches + occasional tertiary twigs
    const branchCount = 2 + Math.floor(this.rand() * 3); // 2, 3, or 4 forks
    for (let b = 0; b < branchCount; b++) {
      const attachIdx = Math.min(
        trunkSegs - 4,
        Math.max(4, Math.floor(4 + ((b + 0.2 + this.rand() * 0.55) / branchCount) * 20))
      );
      const bx0 = this.trunkPtsX[attachIdx];
      const by0 = this.trunkPtsY[attachIdx];
      const bz0 = this.trunkPtsZ[attachIdx];

      const sideSign = b % 2 === 0 ? 1.0 : -1.0;
      const branchAz = azimuth + sideSign * (0.55 + this.rand() * 1.15);
      const reach = 120.0 + this.rand() * 210.0;
      const drop = 160.0 + this.rand() * 280.0;
      const bx1 = bx0 + Math.cos(branchAz) * reach;
      const by1 = Math.max(18.0, by0 - drop);
      const bz1 = bz0 + Math.sin(branchAz) * reach;

      const forkSegs = 8;
      this.displaceBoltPolyline(bx0, by0, bz0, bx1, by1, bz1, forkSegs, 36.0 + this.rand() * 22.0);
      const baseBright = 0.68 + this.rand() * 0.16;

      // Save fork midpoint for optional tertiary twig before next overwrite
      const twigX0 = this.boltPtsX[4];
      const twigY0 = this.boltPtsY[4];
      const twigZ0 = this.boltPtsZ[4];

      for (let i = 0; i < forkSegs; i++) {
        const t0 = i / forkSegs;
        const t1 = (i + 1) / forkSegs;
        const w0 = 3.2 * (1.0 - t0 * 0.65);
        const w1 = 3.2 * (1.0 - t1 * 0.65);
        const bright = baseBright * (1.0 - t0 * 0.62);
        this.pushLightningSegment(
          this.boltPtsX[i],
          this.boltPtsY[i],
          this.boltPtsZ[i],
          this.boltPtsX[i + 1],
          this.boltPtsY[i + 1],
          this.boltPtsZ[i + 1],
          w0,
          w1,
          bright
        );
      }

      // Optional jagged sub-twig off first 2 primary forks
      if (b < 2 && this.rand() < 0.72) {
        const twigAz = branchAz + (this.rand() > 0.5 ? 1.0 : -1.0) * (0.45 + this.rand() * 0.7);
        const twigReach = 55.0 + this.rand() * 95.0;
        const twigDrop = 85.0 + this.rand() * 130.0;
        const twigSegs = 4;
        this.displaceBoltPolyline(
          twigX0,
          twigY0,
          twigZ0,
          twigX0 + Math.cos(twigAz) * twigReach,
          Math.max(15.0, twigY0 - twigDrop),
          twigZ0 + Math.sin(twigAz) * twigReach,
          twigSegs,
          18.0
        );
        for (let i = 0; i < twigSegs; i++) {
          const t0 = i / twigSegs;
          const t1 = (i + 1) / twigSegs;
          this.pushLightningSegment(
            this.boltPtsX[i],
            this.boltPtsY[i],
            this.boltPtsZ[i],
            this.boltPtsX[i + 1],
            this.boltPtsY[i + 1],
            this.boltPtsZ[i + 1],
            1.9 * (1.0 - t0 * 0.6),
            1.9 * (1.0 - t1 * 0.6),
            0.46 * (1.0 - t0 * 0.55)
          );
        }
      }
    }

    // Store normalized world direction toward upper-mid bolt trunk for SkyAndAtmosphere lockstep lighting
    const dirX = this.trunkPtsX[10] - origin.x;
    const dirY = Math.max(this.trunkPtsY[10] - origin.y, 180.0);
    const dirZ = this.trunkPtsZ[10] - origin.z;
    const dirLen = Math.hypot(dirX, dirY, dirZ);
    if (dirLen > 1e-4) {
      this.lightningDir.set(dirX / dirLen, dirY / dirLen, dirZ / dirLen);
    } else {
      this.lightningDir.set(0.0, 1.0, 0.0);
    }

    this.lightningGeometry.setDrawRange(0, this.lightningSegCount * 6);
    this.lightningPosAttr.needsUpdate = true;
    this.lightningDirAttr.needsUpdate = true;
    this.lightningParamAttr.needsUpdate = true;
  }

  private displaceBoltPolyline(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    segs: number,
    maxJitter: number
  ): void {
    this.boltPtsX[0] = x0;
    this.boltPtsY[0] = y0;
    this.boltPtsZ[0] = z0;
    this.boltPtsX[segs] = x1;
    this.boltPtsY[segs] = y1;
    this.boltPtsZ[segs] = z1;

    for (let step = segs; step > 1; step >>= 1) {
      const half = step >> 1;
      const jitter = maxJitter * (step / segs);
      for (let i = 0; i < segs; i += step) {
        const mid = i + half;
        const mx = 0.5 * (this.boltPtsX[i] + this.boltPtsX[i + step]);
        const my = 0.5 * (this.boltPtsY[i] + this.boltPtsY[i + step]);
        const mz = 0.5 * (this.boltPtsZ[i] + this.boltPtsZ[i + step]);
        this.boltPtsX[mid] = mx + (this.rand() * 2.0 - 1.0) * jitter;
        this.boltPtsY[mid] = my + (this.rand() * 2.0 - 1.0) * jitter * 0.16;
        this.boltPtsZ[mid] = mz + (this.rand() * 2.0 - 1.0) * jitter;
      }
    }
  }

  private pushLightningSegment(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    w0: number,
    w1: number,
    bright: number
  ): void {
    if (this.lightningSegCount >= MAX_LIGHTNING_SEGMENTS) return;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return;
    const invLen = 1.0 / len;
    const ux = dx * invLen;
    const uy = dy * invLen;
    const uz = dz * invLen;

    const vBase = this.lightningSegCount * 4;
    const p3 = vBase * 3;
    const p4 = vBase * 4;

    // v0: P0, side = -1, capExtend = -1
    this.lightningPosData[p3] = x0;
    this.lightningPosData[p3 + 1] = y0;
    this.lightningPosData[p3 + 2] = z0;
    this.lightningDirData[p3] = ux;
    this.lightningDirData[p3 + 1] = uy;
    this.lightningDirData[p3 + 2] = uz;
    this.lightningParamData[p4] = -1.0;
    this.lightningParamData[p4 + 1] = w0;
    this.lightningParamData[p4 + 2] = -1.0;
    this.lightningParamData[p4 + 3] = bright;

    // v1: P0, side = +1, capExtend = -1
    this.lightningPosData[p3 + 3] = x0;
    this.lightningPosData[p3 + 4] = y0;
    this.lightningPosData[p3 + 5] = z0;
    this.lightningDirData[p3 + 3] = ux;
    this.lightningDirData[p3 + 4] = uy;
    this.lightningDirData[p3 + 5] = uz;
    this.lightningParamData[p4 + 4] = 1.0;
    this.lightningParamData[p4 + 5] = w0;
    this.lightningParamData[p4 + 6] = -1.0;
    this.lightningParamData[p4 + 7] = bright;

    // v2: P1, side = -1, capExtend = +1
    this.lightningPosData[p3 + 6] = x1;
    this.lightningPosData[p3 + 7] = y1;
    this.lightningPosData[p3 + 8] = z1;
    this.lightningDirData[p3 + 6] = ux;
    this.lightningDirData[p3 + 7] = uy;
    this.lightningDirData[p3 + 8] = uz;
    this.lightningParamData[p4 + 8] = -1.0;
    this.lightningParamData[p4 + 9] = w1;
    this.lightningParamData[p4 + 10] = 1.0;
    this.lightningParamData[p4 + 11] = bright;

    // v3: P1, side = +1, capExtend = +1
    this.lightningPosData[p3 + 9] = x1;
    this.lightningPosData[p3 + 10] = y1;
    this.lightningPosData[p3 + 11] = z1;
    this.lightningDirData[p3 + 9] = ux;
    this.lightningDirData[p3 + 10] = uy;
    this.lightningDirData[p3 + 11] = uz;
    this.lightningParamData[p4 + 12] = 1.0;
    this.lightningParamData[p4 + 13] = w1;
    this.lightningParamData[p4 + 14] = 1.0;
    this.lightningParamData[p4 + 15] = bright;

    this.lightningSegCount++;
  }

  // ---------------------------------------------------------------------------
  // System 2E Implementation: GPU-Animated 3D Swirling NYC Winter Snowfall
  // ---------------------------------------------------------------------------

  private updateSnowfall(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    lighting: LightingState,
    snowIntensity: number
  ): void {
    if (snowIntensity < 0.01 || this.maxSnowParticles <= 0) {
      this.snowMesh.visible = false;
      return;
    }

    this.snowGeometry.instanceCount = this.maxSnowParticles;
    this.snowMesh.visible = true;

    const damp = 1.0 - Math.exp(-dt * 7.5);
    this.snowSmoothedVel.lerp(playerVel, damp);

    const u = this.snowMaterial.uniforms;
    u.uTime.value = time;
    (u.uBoxCenter.value as THREE.Vector3).copy(playerPos);
    (u.uPlayerVel.value as THREE.Vector3).copy(this.snowSmoothedVel);
    (u.uWindOffset.value as THREE.Vector2).set(this.snowWindOffX, this.snowWindOffZ);
    u.uSnowIntensity.value = snowIntensity;
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
    u.uLightningFlash.value = this.liveLightningFlash;
  }

  // ---------------------------------------------------------------------------
  // System 2F Implementation: Low-Altitude Volumetric Street-Canyon Mist Sheets
  // ---------------------------------------------------------------------------

  private updateCanyonMist(
    time: number,
    playerPos: THREE.Vector3,
    lighting: LightingState,
    fogHeightDensity: number
  ): void {
    if (fogHeightDensity < 0.05 || this.maxMistSheets <= 0) {
      this.mistMesh.visible = false;
      return;
    }

    this.mistGeometry.instanceCount = this.maxMistSheets;
    this.mistMesh.visible = true;

    const u = this.mistMaterial.uniforms;
    u.uTime.value = time;
    (u.uPlayerXZ.value as THREE.Vector2).set(playerPos.x, playerPos.z);
    (u.uWindOffset.value as THREE.Vector2).set(this.mistWindOffX, this.mistWindOffZ);
    u.uFogHeightDensity.value = fogHeightDensity;
    (u.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
    u.uLightningFlash.value = this.liveLightningFlash;
  }

  // ---------------------------------------------------------------------------
  // System 3 Implementation: High-Speed Wind Streaks & Dive Shock Trails
  // ---------------------------------------------------------------------------

  private updateWindAndDiveVfx(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    speed: number,
    lighting: LightingState,
    diveAmount: number
  ): void {
    const speedRatio = Math.min(Math.max((speed - WIND_SPEED_THRESHOLD) / 28.0, 0.0), 1.0);
    const windIntensity = Math.min(speedRatio * (1.0 + diveAmount * 0.55) + diveAmount * 0.28 * Math.min(speed / 22.0, 1.0), 1.0);

    // Smooth orthonormal flight basis aligned to player velocity
    if (speed > 2.0) {
      const targetFwd = this._v0.copy(playerVel).multiplyScalar(1.0 / speed);
      const blend = 1.0 - Math.exp(-dt * 12.0);
      this.flowForward.lerp(targetFwd, blend);
      if (this.flowForward.lengthSq() > 1e-6) {
        this.flowForward.normalize();
      } else {
        this.flowForward.set(0, 0, -1);
      }
    }

    const refUp = Math.abs(this.flowForward.y) < 0.92 ? this._up : this._fallbackUp;
    this.flowRight.crossVectors(refUp, this.flowForward).normalize();
    this.flowUp.crossVectors(this.flowForward, this.flowRight).normalize();

    if (windIntensity > 0.008) {
      this.windMesh.visible = true;
      this.windFlowDist += Math.max(speed, 26.0) * (1.0 + diveAmount * 0.45) * dt;

      const u = this.windMaterial.uniforms;
      u.uTime.value = time;
      u.uFlowDist.value = this.windFlowDist;
      (u.uCenter.value as THREE.Vector3).copy(playerPos);
      (u.uFlowForward.value as THREE.Vector3).copy(this.flowForward);
      (u.uFlowRight.value as THREE.Vector3).copy(this.flowRight);
      (u.uFlowUp.value as THREE.Vector3).copy(this.flowUp);
      u.uIntensity.value = windIntensity;
      u.uDiveAmount.value = diveAmount;
      (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
      (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    } else {
      this.windMesh.visible = false;
    }

    // Dive-bomb compressible aerodynamic shock-cone shells
    const diveConeIntensity =
      diveAmount > 0.14 && speed > WIND_SPEED_THRESHOLD
        ? Math.min(((diveAmount - 0.14) / 0.65) * Math.min((speed - WIND_SPEED_THRESHOLD) / 18.0, 1.0), 1.0)
        : 0.0;

    if (diveConeIntensity > 0.01) {
      this.diveConeMesh.visible = true;
      const du = this.diveConeMaterial.uniforms;
      du.uTime.value = time;
      (du.uCenter.value as THREE.Vector3).copy(playerPos);
      (du.uFlowForward.value as THREE.Vector3).copy(this.flowForward);
      (du.uFlowRight.value as THREE.Vector3).copy(this.flowRight);
      (du.uFlowUp.value as THREE.Vector3).copy(this.flowUp);
      du.uDiveIntensity.value = diveConeIntensity;
      (du.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    } else {
      this.diveConeMesh.visible = false;
    }

    // World-space curved trailing aerodynamic vapor wisps during high-speed swings & dive-bombs
    if (speed > 29.0 || (diveAmount > 0.22 && speed > 22.0)) {
      const rate = (speed - 24.0) * 0.42 + diveAmount * 22.0;
      this.diveVaporAccum += Math.max(rate, 0.0) * dt;

      let emitted = 0;
      while (this.diveVaporAccum >= 1.0 && emitted < 3) {
        this.diveVaporAccum -= 1.0;
        emitted++;

        // Dual trailing slipstream vortices alternating cleanly behind both shoulders
        const sideSign = this.diveVaporParity;
        this.diveVaporParity = -this.diveVaporParity;
        const shoulderOff = 0.55 + diveAmount * 0.35 + this.rand() * 0.25;
        const backOff = 0.8 + this.rand() * 0.6;

        const wx =
          playerPos.x -
          this.flowForward.x * backOff +
          this.flowRight.x * shoulderOff * sideSign +
          this.flowUp.x * (this.rand() - 0.5) * 0.35;
        const wy =
          playerPos.y -
          this.flowForward.y * backOff +
          this.flowRight.y * shoulderOff * sideSign +
          this.flowUp.y * (this.rand() - 0.5) * 0.35;
        const wz =
          playerPos.z -
          this.flowForward.z * backOff +
          this.flowRight.z * shoulderOff * sideSign +
          this.flowUp.z * (this.rand() - 0.5) * 0.35;

        const swirlOut = 0.7 + diveAmount * 1.6;
        const carry = 0.12;
        this.emitPuff(
          wx,
          wy,
          wz,
          playerVel.x * carry + this.flowRight.x * swirlOut * sideSign,
          playerVel.y * carry + this.flowRight.y * swirlOut * sideSign,
          playerVel.z * carry + this.flowRight.z * swirlOut * sideSign,
          0.32 + diveAmount * 0.24 + this.rand() * 0.14,
          0.36 + diveAmount * 0.22,
          1.45 + diveAmount * 1.35,
          sideSign * (2.2 + this.rand() * 2.5),
          4.2,
          0.15,
          0.90,
          0.94,
          0.99,
          (0.11 + diveAmount * 0.14) * Math.min(speedRatio + diveAmount * 0.5, 1.0)
        );
      }
      if (this.diveVaporAccum > 3.0) this.diveVaporAccum = 3.0;
    } else {
      this.diveVaporAccum = 0.0;
    }
  }

  // ---------------------------------------------------------------------------
  // System 4 Implementation: Pooled Volumetric Puffs & Directional Streaks
  // ---------------------------------------------------------------------------

  private emitPuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    startScale: number,
    endScale: number,
    rotSpeed: number,
    drag: number,
    gravity: number,
    r: number,
    g: number,
    b: number,
    baseAlpha: number
  ): void {
    const idx = this.puffCursor;
    this.puffCursor = (this.puffCursor + 1) % PUFF_POOL_SIZE;

    this.puffPosX[idx] = x;
    this.puffPosY[idx] = y;
    this.puffPosZ[idx] = z;
    this.puffVelX[idx] = vx;
    this.puffVelY[idx] = vy;
    this.puffVelZ[idx] = vz;
    this.puffAge[idx] = 0;
    this.puffMaxAge[idx] = maxAge;
    this.puffStartScale[idx] = startScale;
    this.puffEndScale[idx] = endScale;
    this.puffRot[idx] = this.rand() * Math.PI * 2.0;
    this.puffRotSpeed[idx] = rotSpeed;
    this.puffDrag[idx] = drag;
    this.puffGravity[idx] = gravity;
    this.puffColR[idx] = r;
    this.puffColG[idx] = g;
    this.puffColB[idx] = b;
    this.puffBaseAlpha[idx] = baseAlpha;
    this.puffSeed[idx] = this.rand() * 100.0;
    this.puffHasActive = true;
  }

  private emitStreak(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    width: number,
    lenFactor: number,
    minLen: number,
    drag: number,
    gravity: number,
    r: number,
    g: number,
    b: number,
    baseAlpha: number
  ): void {
    const idx = this.streakCursor;
    this.streakCursor = (this.streakCursor + 1) % STREAK_POOL_SIZE;

    this.streakPosX[idx] = x;
    this.streakPosY[idx] = y;
    this.streakPosZ[idx] = z;
    this.streakVelX[idx] = vx;
    this.streakVelY[idx] = vy;
    this.streakVelZ[idx] = vz;
    this.streakAge[idx] = 0;
    this.streakMaxAge[idx] = maxAge;
    this.streakWidth[idx] = width;
    this.streakLenFactor[idx] = lenFactor;
    this.streakMinLen[idx] = minLen;
    this.streakDrag[idx] = drag;
    this.streakGravity[idx] = gravity;
    this.streakColR[idx] = r;
    this.streakColG[idx] = g;
    this.streakColB[idx] = b;
    this.streakBaseAlpha[idx] = baseAlpha;
    this.streakHasActive = true;
  }

  private updatePuffPool(dt: number, lighting: LightingState): void {
    if (!this.puffHasActive) {
      this.activePuffCount = 0;
      this.puffMesh.visible = false;
      return;
    }

    let writeCount = 0;
    for (let i = 0; i < PUFF_POOL_SIZE; i++) {
      const maxAge = this.puffMaxAge[i];
      if (maxAge <= 0) continue;

      const age = this.puffAge[i] + dt;
      if (age >= maxAge) {
        this.puffMaxAge[i] = 0;
        continue;
      }
      this.puffAge[i] = age;

      const damp = Math.exp(-this.puffDrag[i] * dt);
      const vx = this.puffVelX[i] * damp;
      const vy = (this.puffVelY[i] + this.puffGravity[i] * dt) * damp;
      const vz = this.puffVelZ[i] * damp;

      this.puffVelX[i] = vx;
      this.puffVelY[i] = vy;
      this.puffVelZ[i] = vz;

      const px = this.puffPosX[i] + vx * dt;
      const py = this.puffPosY[i] + vy * dt;
      const pz = this.puffPosZ[i] + vz * dt;
      this.puffPosX[i] = px;
      this.puffPosY[i] = py;
      this.puffPosZ[i] = pz;

      const rot = this.puffRot[i] + this.puffRotSpeed[i] * dt;
      this.puffRot[i] = rot;

      const t = age / maxAge;
      const growT = 1.0 - (1.0 - t) * (1.0 - t);
      const scale = this.puffStartScale[i] + (this.puffEndScale[i] - this.puffStartScale[i]) * growT;

      // Crisp fade-in over first 12%, graceful dissipation over remaining 88%
      const fadeIn = t < 0.12 ? t / 0.12 : 1.0;
      const fadeOut = 1.0 - t * t;
      const alpha = this.puffBaseAlpha[i] * fadeIn * fadeOut;

      const o4 = writeCount * 4;
      this.puffGpuPosScale[o4] = px;
      this.puffGpuPosScale[o4 + 1] = py;
      this.puffGpuPosScale[o4 + 2] = pz;
      this.puffGpuPosScale[o4 + 3] = scale;

      this.puffGpuColAlpha[o4] = this.puffColR[i];
      this.puffGpuColAlpha[o4 + 1] = this.puffColG[i];
      this.puffGpuColAlpha[o4 + 2] = this.puffColB[i];
      this.puffGpuColAlpha[o4 + 3] = alpha;

      const o2 = writeCount * 2;
      this.puffGpuRotSeed[o2] = rot;
      this.puffGpuRotSeed[o2 + 1] = this.puffSeed[i];

      writeCount++;
    }

    if (writeCount === 0) {
      this.puffHasActive = false;
      this.activePuffCount = 0;
      this.puffGeometry.instanceCount = 0;
      this.puffMesh.visible = false;
      return;
    }

    this.activePuffCount = writeCount;
    this.puffMesh.visible = true;
    this.puffGeometry.instanceCount = writeCount;
    this.puffGpuPosScaleAttr.needsUpdate = true;
    this.puffGpuColAlphaAttr.needsUpdate = true;
    this.puffGpuRotSeedAttr.needsUpdate = true;

    const u = this.puffMaterial.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
    u.uLightningFlash.value = this.liveLightningFlash;
  }

  private updateStreakPool(dt: number, lighting: LightingState): void {
    if (!this.streakHasActive) {
      this.activeStreakCount = 0;
      this.streakMesh.visible = false;
      return;
    }

    let writeCount = 0;
    for (let i = 0; i < STREAK_POOL_SIZE; i++) {
      const maxAge = this.streakMaxAge[i];
      if (maxAge <= 0) continue;

      const age = this.streakAge[i] + dt;
      if (age >= maxAge) {
        this.streakMaxAge[i] = 0;
        continue;
      }
      this.streakAge[i] = age;

      const damp = Math.exp(-this.streakDrag[i] * dt);
      const vx = this.streakVelX[i] * damp;
      const vy = (this.streakVelY[i] + this.streakGravity[i] * dt) * damp;
      const vz = this.streakVelZ[i] * damp;

      this.streakVelX[i] = vx;
      this.streakVelY[i] = vy;
      this.streakVelZ[i] = vz;

      const px = this.streakPosX[i] + vx * dt;
      const py = this.streakPosY[i] + vy * dt;
      const pz = this.streakPosZ[i] + vz * dt;
      this.streakPosX[i] = px;
      this.streakPosY[i] = py;
      this.streakPosZ[i] = pz;

      const spd = Math.hypot(vx, vy, vz);
      const invSpd = spd > 1e-4 ? 1.0 / spd : 0.0;
      const dx = spd > 1e-4 ? vx * invSpd : 0.0;
      const dy = spd > 1e-4 ? vy * invSpd : 1.0;
      const dz = spd > 1e-4 ? vz * invSpd : 0.0;

      const t = age / maxAge;
      const alpha = this.streakBaseAlpha[i] * (1.0 - t * t);
      const len = Math.max(this.streakMinLen[i], spd * this.streakLenFactor[i]);

      const o4 = writeCount * 4;
      this.streakGpuHead[o4] = px;
      this.streakGpuHead[o4 + 1] = py;
      this.streakGpuHead[o4 + 2] = pz;
      this.streakGpuHead[o4 + 3] = this.streakWidth[i] * (1.0 - t * 0.45);

      this.streakGpuDirLen[o4] = dx;
      this.streakGpuDirLen[o4 + 1] = dy;
      this.streakGpuDirLen[o4 + 2] = dz;
      this.streakGpuDirLen[o4 + 3] = len;

      this.streakGpuColAlpha[o4] = this.streakColR[i];
      this.streakGpuColAlpha[o4 + 1] = this.streakColG[i];
      this.streakGpuColAlpha[o4 + 2] = this.streakColB[i];
      this.streakGpuColAlpha[o4 + 3] = alpha;

      writeCount++;
    }

    if (writeCount === 0) {
      this.streakHasActive = false;
      this.activeStreakCount = 0;
      this.streakGeometry.instanceCount = 0;
      this.streakMesh.visible = false;
      return;
    }

    this.activeStreakCount = writeCount;
    this.streakMesh.visible = true;
    this.streakGeometry.instanceCount = writeCount;
    this.streakGpuHeadAttr.needsUpdate = true;
    this.streakGpuDirLenAttr.needsUpdate = true;
    this.streakGpuColAlphaAttr.needsUpdate = true;

    const u = this.streakMaterial.uniforms;
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
  }

  // ---------------------------------------------------------------------------
  // System 5 Implementation: Manhattan Rooftop Pigeon Flocks (60 Birds)
  // ---------------------------------------------------------------------------

  private initPigeonColors(): void {
    // Authentic urban NYC rock pigeon plumage color variations (linear multipliers)
    const tintPalette: readonly [number, number, number][] = [
      [1.0, 1.0, 1.04],   // classic blue-bar rock dove
      [0.82, 0.84, 0.88], // dark checker slate
      [1.15, 1.16, 1.18], // pale silver-grey urban dove
      [0.94, 0.86, 0.78], // warm bronze-ash checker
      [0.72, 0.74, 0.78], // smoky charcoal
    ];

    const tempColor = new THREE.Color();
    for (let i = 0; i < PIGEON_COUNT; i++) {
      const tint = tintPalette[Math.floor(this.rand() * tintPalette.length)];
      tempColor.setRGB(tint[0], tint[1], tint[2]);
      this.pigeonMesh.setColorAt(i, tempColor);
    }

    if (this.pigeonMesh.instanceColor) {
      this.pigeonMesh.instanceColor.needsUpdate = true;
    }
  }

  private positionPigeonFlocks(centerX: number, centerY: number, centerZ: number): void {
    const baseAlt = Math.min(Math.max(centerY, 45.0), 195.0);

    for (let f = 0; f < PIGEON_FLOCK_COUNT; f++) {
      const ang = (f / PIGEON_FLOCK_COUNT) * Math.PI * 2.0 + 0.35;
      const dist = 42.0 + f * 26.0 + this.rand() * 20.0;

      this.flockCenterX[f] = centerX + Math.cos(ang) * dist;
      this.flockCenterZ[f] = centerZ + Math.sin(ang) * dist;
      this.flockCenterY[f] = Math.min(Math.max(baseAlt + (f - 2) * 18.0 + (this.rand() - 0.5) * 16.0, 32.0), 215.0);
      this.flockRadiusX[f] = 30.0 + this.rand() * 26.0;
      this.flockRadiusZ[f] = 26.0 + this.rand() * 28.0;
      this.flockOrbitAngle[f] = this.rand() * Math.PI * 2.0;
      this.flockOrbitSpeed[f] = (f % 2 === 0 ? 1 : -1) * (0.24 + this.rand() * 0.14);
      this.flockAltAmp[f] = 5.0 + this.rand() * 9.0;

      const fx = this.flockCenterX[f] + Math.cos(this.flockOrbitAngle[f]) * this.flockRadiusX[f];
      const fy = this.flockCenterY[f];
      const fz = this.flockCenterZ[f] + Math.sin(this.flockOrbitAngle[f]) * this.flockRadiusZ[f];

      const tangX = -Math.sin(this.flockOrbitAngle[f]) * Math.sign(this.flockOrbitSpeed[f]);
      const tangZ = Math.cos(this.flockOrbitAngle[f]) * Math.sign(this.flockOrbitSpeed[f]);

      for (let b = 0; b < PIGEONS_PER_FLOCK; b++) {
        const i = f * PIGEONS_PER_FLOCK + b;
        this.pFlockId[i] = f;

        this.pPosX[i] = fx + (this.rand() - 0.5) * 16.0;
        this.pPosY[i] = fy + (this.rand() - 0.5) * 7.0;
        this.pPosZ[i] = fz + (this.rand() - 0.5) * 16.0;

        const initSpeed = 10.5 + this.rand() * 3.5;
        this.pVelX[i] = tangX * initSpeed + (this.rand() - 0.5) * 2.0;
        this.pVelY[i] = (this.rand() - 0.5) * 1.2;
        this.pVelZ[i] = tangZ * initSpeed + (this.rand() - 0.5) * 2.0;

        this.pBank[i] = 0;
        this.pFlapPhase[i] = this.rand() * Math.PI * 2.0;
        this.pFlapAmp[i] = 0.85;
        this.pFlapFreq[i] = 6.8 + this.rand() * 2.0;
        this.pGlideTimer[i] = (this.rand() - 0.35) * 3.0;
        this.pPanicTimer[i] = 0;
        this.pPanicDelay[i] = 0;
        this.pScale[i] = 0.90 + this.rand() * 0.24;
      }
    }
  }

  private updatePigeonFlocks(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    lighting: LightingState
  ): void {
    const heroHorizSpeed = Math.hypot(playerVel.x, playerVel.z);
    const travelDirX = heroHorizSpeed > 2.0 ? playerVel.x / heroHorizSpeed : this.flowForward.x;
    const travelDirZ = heroHorizSpeed > 2.0 ? playerVel.z / heroHorizSpeed : this.flowForward.z;
    const travelNorm = Math.hypot(travelDirX, travelDirZ);
    const dirX = travelNorm > 0.01 ? travelDirX / travelNorm : 0.0;
    const dirZ = travelNorm > 0.01 ? travelDirZ / travelNorm : -1.0;

    // 1. Advance flock wheeling waypoints & smoothly recycle far-behind flocks ahead of hero
    for (let f = 0; f < PIGEON_FLOCK_COUNT; f++) {
      const dxp = this.flockCenterX[f] - playerPos.x;
      const dzp = this.flockCenterZ[f] - playerPos.z;
      if (dxp * dxp + dzp * dzp > 290.0 * 290.0) {
        const aheadDist = 155.0 + this.rand() * 85.0;
        const sideSpread = (this.rand() - 0.5) * 175.0;
        const newCX = playerPos.x + dirX * aheadDist - dirZ * sideSpread;
        const newCZ = playerPos.z + dirZ * aheadDist + dirX * sideSpread;
        const newCY = Math.min(Math.max(playerPos.y + (this.rand() - 0.5) * 65.0, 32.0), 215.0);

        const shiftX = newCX - this.flockCenterX[f];
        const shiftY = newCY - this.flockCenterY[f];
        const shiftZ = newCZ - this.flockCenterZ[f];

        this.flockCenterX[f] = newCX;
        this.flockCenterY[f] = newCY;
        this.flockCenterZ[f] = newCZ;

        const baseBird = f * PIGEONS_PER_FLOCK;
        for (let b = 0; b < PIGEONS_PER_FLOCK; b++) {
          const idx = baseBird + b;
          this.pPosX[idx] += shiftX;
          this.pPosY[idx] += shiftY;
          this.pPosZ[idx] += shiftZ;
          this.pPanicTimer[idx] = 0;
          this.pPanicDelay[idx] = 0;
        }
      }

      this.flockOrbitAngle[f] += this.flockOrbitSpeed[f] * dt;
      const ang = this.flockOrbitAngle[f];
      // Sweeping figure-8 / elliptical canyon soaring path between Midtown skyscrapers
      this.flockTargetX[f] = this.flockCenterX[f] + Math.cos(ang) * this.flockRadiusX[f];
      this.flockTargetZ[f] = this.flockCenterZ[f] + Math.sin(ang * (f % 2 === 0 ? 1.0 : 2.0)) * this.flockRadiusZ[f];
      this.flockTargetY[f] = this.flockCenterY[f] + Math.sin(ang * 1.4 + f) * this.flockAltAmp[f];
    }

    // 2. Per-bird boid aerodynamics, dynamic 25m hero scatter, wingbeat & transform
    for (let i = 0; i < PIGEON_COUNT; i++) {
      const f = this.pFlockId[i];
      const baseBird = f * PIGEONS_PER_FLOCK;

      const px = this.pPosX[i];
      const py = this.pPosY[i];
      const pz = this.pPosZ[i];
      let vx = this.pVelX[i];
      let vy = this.pVelY[i];
      let vz = this.pVelZ[i];

      // Delayed chain-reaction scatter from startled flockmates
      if (this.pPanicDelay[i] > 0) {
        this.pPanicDelay[i] -= dt;
        if (this.pPanicDelay[i] <= 0 && this.pPanicTimer[i] < 1.8) {
          this.pPanicTimer[i] = 2.0 + this.rand() * 1.2;
          const awayX = px - playerPos.x + (this.rand() - 0.5) * 8.0;
          const awayY = Math.max(py - playerPos.y, 0.0) + 4.0 + this.rand() * 5.0;
          const awayZ = pz - playerPos.z + (this.rand() - 0.5) * 8.0;
          const aLen = Math.hypot(awayX, awayY, awayZ) || 1.0;
          const burst = 16.0 + this.rand() * 6.5;
          vx = (awayX / aLen) * burst;
          vy = (awayY / aLen) * burst * 0.65;
          vz = (awayZ / aLen) * burst;
        }
      }

      if (this.pPanicTimer[i] > 0) {
        this.pPanicTimer[i] = Math.max(0, this.pPanicTimer[i] - dt);
      }

      // Check hero proximity (< 25m) for dynamic scatter explosion!
      const hdx = px - playerPos.x;
      const hdy = py - playerPos.y;
      const hdz = pz - playerPos.z;
      const hDistSq = hdx * hdx + hdy * hdy + hdz * hdz;

      let ax = 0;
      let ay = 0;
      let az = 0;

      if (hDistSq < PIGEON_SCATTER_RADIUS_SQ) {
        const hDist = Math.sqrt(hDistSq) + 0.001;
        const proximity = 1.0 - hDist / PIGEON_SCATTER_RADIUS;

        // Fresh scatter burst + contagious flock alarm wave
        if (this.pPanicTimer[i] < 1.9) {
          this.pPanicTimer[i] = 2.4 + this.rand() * 1.3;
          const burst = 18.0 + this.rand() * 7.5;
          const rx = hdx / hDist + (this.rand() - 0.5) * 0.7;
          const ry = Math.max(hdy / hDist, 0.15) + 0.32 + this.rand() * 0.4;
          const rz = hdz / hDist + (this.rand() - 0.5) * 0.7;
          const rLen = Math.hypot(rx, ry, rz) || 1.0;
          vx = (rx / rLen) * burst;
          vy = (ry / rLen) * burst * 0.7;
          vz = (rz / rLen) * burst;

          // Alert flockmates with authentic staggered reaction wave
          for (let b = 0; b < PIGEONS_PER_FLOCK; b++) {
            const mate = baseBird + b;
            if (mate === i || this.pPanicTimer[mate] > 1.5 || this.pPanicDelay[mate] > 0) continue;
            const md = Math.hypot(this.pPosX[mate] - px, this.pPosY[mate] - py, this.pPosZ[mate] - pz);
            if (md < 24.0) {
              this.pPanicDelay[mate] = 0.04 + md * 0.007;
            }
          }
        }

        // Continuous strong radial evasive steering while hero is within 25m
        const evadeForce = (18.0 + 34.0 * proximity);
        ax += (hdx / hDist) * evadeForce;
        ay += (hdy / hDist + 0.42) * evadeForce * 0.75;
        az += (hdz / hDist) * evadeForce;
      }

      // Intra-flock cohesion, alignment & separation (12 birds -> ultra-fast O(12))
      let sepX = 0;
      let sepY = 0;
      let sepZ = 0;
      let aliX = 0;
      let aliY = 0;
      let aliZ = 0;
      let cohX = 0;
      let cohY = 0;
      let cohZ = 0;
      let neighbors = 0;

      for (let b = 0; b < PIGEONS_PER_FLOCK; b++) {
        const j = baseBird + b;
        if (j === i) continue;
        const dx = px - this.pPosX[j];
        const dy = py - this.pPosY[j];
        const dz = pz - this.pPosZ[j];
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < 400.0 && dSq > 1e-4) {
          neighbors++;
          cohX += this.pPosX[j];
          cohY += this.pPosY[j];
          cohZ += this.pPosZ[j];
          aliX += this.pVelX[j];
          aliY += this.pVelY[j];
          aliZ += this.pVelZ[j];
          if (dSq < 11.5) {
            const invD = 1.0 / dSq;
            sepX += dx * invD;
            sepY += dy * invD;
            sepZ += dz * invD;
          }
        }
      }

      const panicFactor = Math.min(this.pPanicTimer[i] / 2.2, 1.0);
      const calmWeight = 1.0 - panicFactor * 0.75;

      // Steer toward moving flock canyon waypoint
      ax += (this.flockTargetX[f] - px) * 0.24 * calmWeight;
      ay += (this.flockTargetY[f] - py) * 0.34 * calmWeight;
      az += (this.flockTargetZ[f] - pz) * 0.24 * calmWeight;

      if (neighbors > 0) {
        const invN = 1.0 / neighbors;
        ax += (cohX * invN - px) * 0.16 * calmWeight + (aliX * invN - vx) * 0.55 * calmWeight + sepX * 9.5;
        ay += (cohY * invN - py) * 0.18 * calmWeight + (aliY * invN - vy) * 0.45 * calmWeight + sepY * 7.5;
        az += (cohZ * invN - pz) * 0.16 * calmWeight + (aliZ * invN - vz) * 0.55 * calmWeight + sepZ * 9.5;
      }

      // Soft urban canyon altitude envelope (never dip below street rooftops/water)
      if (py < 24.0) ay += (24.0 - py) * 2.2;
      if (py > 240.0) ay -= (py - 240.0) * 1.4;

      // Gentle swirling air turbulence
      const turbPhase = time * 1.3 + i * 1.91;
      ax += Math.cos(turbPhase) * (1.2 + panicFactor * 3.8);
      ay += Math.sin(turbPhase * 1.27) * (0.7 + panicFactor * 2.2);
      az += Math.sin(turbPhase * 0.88) * (1.2 + panicFactor * 3.8);

      // Integrate velocity & clamp to authentic avian airspeed envelope
      vx += ax * dt;
      vy += ay * dt;
      vz += az * dt;

      const curSpeed = Math.hypot(vx, vy, vz);
      const minSpd = 8.5 + panicFactor * 6.5;
      const maxSpd = 15.0 + panicFactor * 10.5;
      if (curSpeed > 1e-4) {
        const clampedSpd = Math.min(Math.max(curSpeed, minSpd), maxSpd);
        const sRatio = clampedSpd / curSpeed;
        vx *= sRatio;
        vy *= sRatio;
        vz *= sRatio;
      } else {
        vx = 10.0;
        vy = 0.0;
        vz = 0.0;
      }

      const nextX = px + vx * dt;
      const nextY = py + vy * dt;
      const nextZ = pz + vz * dt;

      this.pPosX[i] = nextX;
      this.pPosY[i] = nextY;
      this.pPosZ[i] = nextZ;
      this.pVelX[i] = vx;
      this.pVelY[i] = vy;
      this.pVelZ[i] = vz;

      // Build banked aerodynamic flight basis (forward = +Z, right = +X, up = +Y, det = +1)
      const invSpd = 1.0 / (Math.hypot(vx, vy, vz) || 1.0);
      const fwd = this._v0.set(vx * invSpd, vy * invSpd, vz * invSpd);
      const refUp = Math.abs(fwd.y) < 0.94 ? this._up : this._fallbackUp;
      const baseRight = this._v1.crossVectors(refUp, fwd).normalize();
      const baseUp = this._v2.crossVectors(fwd, baseRight).normalize();

      // Bank naturally into lateral turns
      const lateralAcc = ax * baseRight.x + ay * baseRight.y + az * baseRight.z;
      const targetBank = Math.min(Math.max(-lateralAcc * 0.085, -0.95), 0.95);
      this.pBank[i] += (targetBank - this.pBank[i]) * (1.0 - Math.exp(-dt * 6.5));

      const cb = Math.cos(this.pBank[i]);
      const sb = Math.sin(this.pBank[i]);
      const bankedRight = this._v3
        .set(
          baseRight.x * cb + baseUp.x * sb,
          baseRight.y * cb + baseUp.y * sb,
          baseRight.z * cb + baseUp.z * sb
        )
        .normalize();
      const bankedUp = this._v4.crossVectors(fwd, bankedRight).normalize();

      const sc = this.pScale[i];
      this._mat4.makeBasis(
        bankedRight.multiplyScalar(sc),
        bankedUp.multiplyScalar(sc),
        fwd.multiplyScalar(sc)
      );
      this._mat4.setPosition(nextX, nextY, nextZ);
      this.pigeonMesh.setMatrixAt(i, this._mat4);

      // Authentic flap-and-glide cadence (climbing or panicked -> frantic beats; gliding downward -> outstretched glide)
      this.pGlideTimer[i] -= dt;
      if (this.pGlideTimer[i] < -1.4) {
        this.pGlideTimer[i] = 1.4 + this.rand() * 2.2;
      }
      const isGliding = panicFactor < 0.1 && vy < 0.9 && this.pGlideTimer[i] < 0.0;
      const climbBoost = Math.max(vy * 0.12, 0.0);
      const targetAmp = isGliding ? 0.08 : Math.min(0.88 + climbBoost + panicFactor * 0.42, 1.32);
      const flapFreq = this.pFlapFreq[i] * (isGliding ? 0.35 : 1.0 + panicFactor * 0.72 + climbBoost * 0.25);

      this.pFlapAmp[i] += (targetAmp - this.pFlapAmp[i]) * (1.0 - Math.exp(-dt * 7.5));
      this.pFlapPhase[i] += flapFreq * Math.PI * 2.0 * dt;
      if (this.pFlapPhase[i] > 628.3185) this.pFlapPhase[i] -= 628.3185;

      const sweep = Math.min(Math.abs(this.pBank[i]) * 0.45 + (isGliding ? 0.25 : 0.0), 0.75);

      const fOff = i * 4;
      this.pigeonFlapData[fOff] = this.pFlapPhase[i];
      this.pigeonFlapData[fOff + 1] = this.pFlapAmp[i];
      this.pigeonFlapData[fOff + 2] = sweep;
      this.pigeonFlapData[fOff + 3] = 0.0;
    }

    this.pigeonMesh.instanceMatrix.needsUpdate = true;
    this.pigeonFlapAttr.needsUpdate = true;

    const u = this.pigeonMaterial.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (u.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    u.uSunIntensity.value = lighting.sunIntensity;
    (u.uAmbientColor.value as THREE.Color).copy(lighting.ambientColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uNightEmissive.value = lighting.nightEmissive;
  }

  // ---------------------------------------------------------------------------
  // Fast Allocation-Free PRNG (xorshift32)
  // ---------------------------------------------------------------------------

  private rand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return (x >>> 0) / 4294967296;
  }
}
