import * as THREE from 'three';
import type { LightingState, TimeOfDayPreset } from '../types';

const WATER_PLANE_SIZE = 48000;
const WATER_PLANE_SEGMENTS = 96;

interface WaterUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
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
  uSkyHorizon: THREE.IUniform<THREE.Color>;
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
uniform vec3 uSkyHorizon;

varying vec3 vWorldPos;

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

// Analytical-gradient value noise (val, dval/dx, dval/dy) for organic non-periodic river chop
vec3 valueNoiseGrad(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;
  return vec3(
    a + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    du.x * (k1 + k3 * u.y),
    du.y * (k2 + k3 * u.x)
  );
}

// Analytical 2nd-order Stokes / Gerstner trochoidal wave octave with directional Nyquist pixel-footprint AA,
// grazing-angle foreshortening damping, and Toksvig variance preservation into GGX roughness.
void addGerstnerOctave(
  vec2 sampleXZ,
  vec2 dir,
  float wavelength,
  float steepSlope,
  float crestSharpness,
  float speedMul,
  float ampAtten,
  float grazingDamp,
  vec2 viewHoriz,
  vec2 dpdx,
  vec2 dpdy,
  float filterScale,
  float monoDist,
  float t,
  inout vec2 grad,
  inout float crestAccum,
  inout float heightAccum,
  inout float filteredVar,
  inout vec2 horizShift
) {
  float k = PI2 / wavelength;
  // Physical deep-water gravity-capillary dispersion: omega = sqrt(g*k + (sigma/rho)*k^3)
  float omega = sqrt(9.81 * k + 0.000074 * k * k * k) * speedMul;

  // Directional pixel footprint catches foreshortened waves along the view axis early,
  // blended with isotropic filterScale so domain-warped crests remain strictly alias-free.
  float dirFootprint = max(abs(dot(dir, dpdx)), abs(dot(dir, dpdy)));
  float waveFilter = max(mix(dirFootprint, filterScale, 0.38), monoDist * 0.0012);
  float lodW = smoothstep(waveFilter * 1.8, waveFilter * 7.2, wavelength);

  // Along-view waves suffer stronger grazing self-occlusion & cause horizontal banding; damp them smoothly
  float alignView = abs(dot(dir, viewHoriz));
  float dirGrazing = mix(1.0 - 0.52 * alignView * alignView, 1.0, grazingDamp);

  float activeAtten = lodW * ampAtten * dirGrazing;
  float activeSlope = steepSlope * activeAtten;
  float lostSlope = steepSlope * (1.0 - activeAtten);
  filteredVar += lostSlope * lostSlope;

  if (activeAtten > 0.001) {
    float phase = k * dot(dir, sampleXZ + horizShift) - omega * t;
    float s = sin(phase);
    float c = cos(phase);
    float cos2 = 2.0 * c * c - 1.0;
    float invNorm = 1.0 / (1.0 + crestSharpness);
    float dWave = (c + crestSharpness * cos2) * invNorm;

    grad += dir * (activeSlope * dWave);
    // Cascading horizontal Gerstner advection for organic crest bending
    horizShift -= dir * (s * (activeSlope / k) * 0.65);

    float normH = (s + crestSharpness * s * c) * invNorm;
    heightAccum += normH * activeSlope;
    crestAccum += max(0.0, normH) * activeSlope;
  }
}

// Expanding concentric raindrop impact rings visible near the water during rain / high wetness
vec2 evaluateRainRipples(vec2 worldXZ, float t, float fade) {
  vec2 grad = vec2(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float scale = layer == 0 ? 0.62 : 0.96;
    vec2 p = worldXZ * scale + vec2(float(layer) * 13.7, float(layer) * 29.3);
    vec2 cell = floor(p);
    vec2 local = fract(p);
    vec2 rnd = hash22(cell + float(layer) * 71.0);
    // Keep drop center inset from cell borders so ring decays smoothly to 0 before boundary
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

// Height-correlated Smith-GGX Visibility Term
float V_SmithGGX(float NdotV, float NdotL, float alpha) {
  float a2 = alpha * alpha;
  float ggxV = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2);
  float ggxL = NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);
  return 0.5 / max(ggxV + ggxL, 1e-5);
}

// Geographically anchored Manhattan & NY Harbor skyline reflection shimmer.
// Coordinates: Origin (0,0) = Empire State Building, +X = East, -Z = North, Manhattan axis = 29 deg E of N.
vec3 applyManhattanSkylineReflection(
  vec2 worldXZ,
  vec3 R,
  vec3 skyCol,
  float fresnel,
  float nightEmissive,
  float dayLit,
  vec3 sunColor,
  vec3 ambientColor,
  float t
) {
  if (R.y <= 0.0005 || R.y > 0.62) {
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
    if (tHit > 40.0 && tHit < 9500.0) {
      float vHit = v0 + dv * tHit;
      float islandSpan = smoothstep(-5150.0, -4550.0, vHit) * (1.0 - smoothstep(11500.0, 14000.0, vHit));
      if (islandSpan > 0.01) {
        // Financial District (One WTC) around v = -4250m, Midtown (ESB/Chrysler/Hudson Yards) around v = +350m
        float fidiPeak = exp(-pow2((vHit + 4250.0) / 780.0)) * 395.0;
        float midtownPeak = exp(-pow2((vHit - 350.0) / 1450.0)) * 415.0;
        float uptownBand = smoothstep(1800.0, 2800.0, vHit) * (1.0 - smoothstep(7500.0, 10500.0, vHit)) * 115.0;
        float envelope = 72.0 * islandSpan + fidiPeak + midtownPeak + uptownBand;

        float b1 = hash11(floor(vHit * 0.014));
        float b2 = hash11(floor(vHit * 0.037 + 17.3));
        float towerProfile = envelope * (0.42 + 0.58 * mix(b1, b2, 0.45));

        float rayHeight = tanElev * tHit;
        float belowRoof = 1.0 - smoothstep(towerProfile * 0.72, towerProfile * 1.08, rayHeight);
        float distFade = exp(-tHit * 0.00024) * smoothstep(40.0, 220.0, tHit);

        bestMask = belowRoof * islandSpan * distFade;
        bestAlong = vHit;
        bestDist = tHit;
        bestHeightFrac = saturate(rayHeight / max(towerProfile, 1.0));
        // Times Square & Midtown Broadway neon bias
        neonBias = exp(-pow2((vHit - 950.0) / 900.0));
      }
    }
  }

  // 2) Upper New York Harbor views (Statue of Liberty looking North toward Battery Park & One WTC)
  if (v0 < -4400.0 && dv > 0.04) {
    float tHit = (-4450.0 - v0) / dv;
    if (tHit > 60.0 && tHit < 12000.0) {
      float uHit = u0 + du * tHit;
      float tipSpan = exp(-pow2(uHit / 1350.0));
      if (tipSpan > 0.02) {
        float b1 = hash11(floor(uHit * 0.016 + 4.1));
        float b2 = hash11(floor(uHit * 0.041 + 9.7));
        float towerProfile = (110.0 + 365.0 * tipSpan) * (0.45 + 0.55 * mix(b1, b2, 0.4));

        float rayHeight = tanElev * tHit;
        float belowRoof = 1.0 - smoothstep(towerProfile * 0.72, towerProfile * 1.08, rayHeight);
        float distFade = exp(-tHit * 0.00018) * smoothstep(60.0, 280.0, tHit);
        float harborMask = belowRoof * tipSpan * distFade;

        if (harborMask > bestMask) {
          bestMask = harborMask;
          bestAlong = uHit;
          bestDist = tHit;
          bestHeightFrac = saturate(rayHeight / max(towerProfile, 1.0));
          neonBias = 0.25;
        }
      }
    }
  }

  // 3) Subtle opposite-shore waterfront shimmer (Jersey City / Hoboken / DUMBO / Long Island City)
  float shoreCoord = atan(rDir.y, rDir.x) * 420.0;
  float shoreBldg = hash11(floor(shoreCoord * 0.19));
  float shoreElevMax = 0.024 + 0.052 * shoreBldg;
  float shoreInRange = 1.0 - smoothstep(4800.0, 15500.0, length(worldXZ - vec2(-600.0, 1200.0)));
  float shoreMask = (1.0 - smoothstep(shoreElevMax * 0.65, shoreElevMax * 1.12, tanElev)) * shoreInRange * 0.42;

  float combinedMask = max(bestMask, shoreMask);
  if (combinedMask < 0.002) {
    return skyCol;
  }

  // Subtle architectural silhouette occlusion of the bright sky reflection during daytime/golden hour
  float dayOcclusion = combinedMask * dayLit * (1.0 - nightEmissive * 0.75) * 0.24;
  vec3 result = skyCol * (1.0 - dayOcclusion);

  // Vertically stretched shimmering window ribbons driven by perturbed reflection angle
  float colCoord = bestMask >= shoreMask ? bestAlong * 0.045 : shoreCoord * 0.55;
  float colId = floor(colCoord);
  float colFrac = fract(colCoord);
  float colRand = hash11(colId * 1.37 + 11.1);
  float colRand2 = hash11(colId * 2.91 + 37.7);

  float bandFreq = mix(46.0, 14.0, saturate(bestDist / 6500.0));
  float floorBands = 0.58 + 0.42 * sin(bestHeightFrac * bandFreq + colRand * 19.0);
  float pillarGap = smoothstep(0.06, 0.22, colFrac) * (1.0 - smoothstep(0.78, 0.94, colFrac));
  float twinkle = 0.86 + 0.14 * sin(t * (1.1 + colRand * 1.7) + colId * 3.1);

  vec3 warmOffice = vec3(1.0, 0.42, 0.08);
  vec3 coolGlass = vec3(0.16, 0.58, 1.0);
  vec3 neonAccent = mix(vec3(1.0, 0.05, 0.28), vec3(0.04, 0.80, 1.0), step(0.5, colRand2));

  vec3 nightColor = mix(warmOffice, coolGlass, smoothstep(0.55, 0.88, colRand));
  nightColor = mix(nightColor, neonAccent, neonBias * smoothstep(0.72, 0.95, colRand2) * 0.65);

  // Subtle warm sunlit limestone / curtain-wall facade glint during golden hour & midday
  vec3 dayFacade = mix(ambientColor * 0.55, sunColor * 0.68 + vec3(0.20, 0.13, 0.06), 0.55);
  float dayBounce = dayLit * (0.09 + 0.09 * colRand) * (1.0 - nightEmissive * 0.6);

  float litWindows = smoothstep(0.20, 0.86, colRand * 0.65 + colRand2 * 0.35);
  float nightStrength = nightEmissive * (0.38 + 1.30 * litWindows) * floorBands * pillarGap * twinkle;
  float duskWarm = smoothstep(0.05, 0.45, nightEmissive) * litWindows * 0.18;

  vec3 shimmer = dayFacade * dayBounce + nightColor * (nightStrength + duskWarm);
  result += shimmer * combinedMask * (0.30 + 0.70 * fresnel);
  return result;
}

void main() {
  vec2 worldXZ = vWorldPos.xz;

  // Per-eye exact view ray using Three.js built-in cameraPosition (stereo-accurate in WebXR VR)
  vec3 toCam = cameraPosition - vWorldPos;
  float viewDist = length(toCam);
  vec3 V = toCam / max(viewDist, 1e-4);

  // Stable mono distance from rig/cameraPos for uniform LOD anti-aliasing across VR eyes
  float monoDist = length(vWorldPos - uCameraPos);
  vec2 dpdx = dFdx(worldXZ);
  vec2 dpdy = dFdy(worldXZ);
  float pixelFootprint = max(length(dpdx), length(dpdy));
  float filterScale = max(pixelFootprint, monoDist * 0.0011);

  // Geometric flat-water viewing elevation cosine (0 at horizon grazing, 1 looking straight down)
  float geomNdotV = clamp(abs(V.y), 0.0, 1.0);
  vec2 viewHoriz = V.xz / max(length(V.xz), 1e-4);

  // Smooth grazing-angle (NdotV) & distance wave attenuation: prevents self-occluded grazing wave
  // backfaces from snapping reflections between horizon and zenith while folding energy into roughness.
  float grazingDamp = smoothstep(0.015, 0.32, geomNdotV);
  float swellDistDamp = 1.0 - 0.62 * smoothstep(220.0, 2400.0, monoDist);
  float chopDistDamp = 1.0 - 0.55 * smoothstep(120.0, 1400.0, monoDist);

  float swellAtten = mix(0.14, 1.0, grazingDamp) * swellDistDamp;
  float midAtten = mix(0.18, 1.0, smoothstep(0.015, 0.28, geomNdotV)) * mix(swellDistDamp, chopDistDamp, 0.5);
  float chopAtten = mix(0.24, 1.0, smoothstep(0.012, 0.22, geomNdotV)) * chopDistDamp;

  // Wind-gust "cat's paws" field drifting along Manhattan estuary channel (29 deg E of N)
  vec2 channelDrift = vec2(0.48481, -0.87462) * (uTime * 1.35);
  float gustMacro = valueNoise((worldXZ - channelDrift) * 0.0042);
  float gustMid = valueNoise(worldXZ * 0.0115 + vec2(uTime * 0.085, -uTime * 0.12));
  float windGust = saturate(gustMacro * 0.65 + gustMid * 0.35);

  // Multi-scale rotated domain warps so wave crests bend irregularly with zero periodic banding
  // from 2m skimming up to 400m+ rooftop vantage points
  mat2 rotWarp = mat2(0.80, -0.60, 0.60, 0.80);
  vec2 warpUV1 = worldXZ * 0.0068 + vec2(uTime * 0.028, -uTime * 0.022);
  vec2 warpUV2 = (rotWarp * worldXZ) * 0.0195 + vec2(-uTime * 0.048, uTime * 0.036);
  vec2 warpUV3 = (rotWarp * worldXZ) * 0.0520 + vec2(uTime * 0.072, -uTime * 0.058);

  float warp1a = valueNoise(warpUV1) - 0.5;
  float warp1b = valueNoise(warpUV1 + vec2(37.4, 19.2)) - 0.5;
  float warp2a = valueNoise(warpUV2) - 0.5;
  float warp2b = valueNoise(warpUV2 + vec2(23.1, 41.7)) - 0.5;
  float warp3 = valueNoise(warpUV3) - 0.5;

  vec2 macroWarp = vec2(warp1a, warp1b) * 26.0 + vec2(warp2a, warp2b) * 11.0;
  vec2 midWarp = vec2(warp2a, warp2b) * 6.2 + vec2(warp3, -warp2a) * 2.2;
  vec2 microWarp = vec2(warp2b, -warp2a) * 2.1 + vec2(warp3, -warp3) * 0.85;

  // Spatial wave-packet envelopes break long coherent wave trains into natural river wave groups
  float packet1 = mix(0.60, 1.22, saturate(0.5 + warp1a * 0.85 + warp2b * 0.55));
  float packet2 = mix(0.58, 1.24, saturate(0.5 - warp1b * 0.85 + warp2a * 0.55));
  float packet3 = mix(0.55, 1.26, saturate(0.5 + warp2a * 0.80 - warp1a * 0.60));
  float packet4 = mix(0.62, 1.25, saturate(0.5 + warp2b * 0.75 + warp3 * 0.65));

  float windAmp = uWindStrength;
  float chopAmp = uWindStrength * (0.68 + 0.56 * windGust);
  float microAmp = uWindStrength * (0.55 + 0.78 * windGust);

  vec2 grad = vec2(0.0);
  float crestAccum = 0.0;
  float heightAccum = 0.0;
  float filteredVar = 0.0;
  vec2 horizShift = vec2(0.0);

  // 7 multi-scale Gerstner wave octaves spanning 137m harbor swells down to 0.56m capillary ripples
  // Octave 1: Macro harbor & Hudson fetch swell (clearly readable from 400m+ rooftops)
  addGerstnerOctave(
    worldXZ + macroWarp, vec2(0.3907, -0.9205), 137.0, 0.042 * windAmp * packet1,
    0.26, 0.92, swellAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );
  // Octave 2: Cross-estuary tidal & shipping-channel swell
  addGerstnerOctave(
    worldXZ + macroWarp * 0.78 + midWarp * 0.45, vec2(0.9781, -0.2079), 61.3, 0.052 * windAmp * packet2,
    0.28, 0.96, swellAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );
  // Octave 3: Medium river wave train (crisp from 30m to 300m altitude)
  addGerstnerOctave(
    worldXZ + macroWarp * 0.40 + midWarp, vec2(-0.3256, -0.9455), 24.7, 0.068 * windAmp * packet3,
    0.32, 1.00, midAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );
  // Octave 4: Estuary wind chop (10m to 120m altitude)
  addGerstnerOctave(
    worldXZ + macroWarp * 0.22 + midWarp * 0.75 + microWarp, vec2(0.8290, 0.5592), 9.8, 0.084 * chopAmp * packet4,
    0.34, 1.04, midAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );
  // Octave 5: Fine sparkling surface wavelets (5m to 50m altitude)
  addGerstnerOctave(
    worldXZ + midWarp * 0.35 + microWarp, vec2(0.7314, -0.6820), 3.55, 0.100 * chopAmp,
    0.32, 1.08, chopAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );
  // Octave 6: Micro capillary ripples (razor-sharp at 2m to 20m above waves)
  addGerstnerOctave(
    worldXZ + microWarp * 0.75, vec2(-0.8829, -0.4695), 1.18, 0.094 * microAmp,
    0.24, 1.12, chopAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );
  // Cross-capillary sub-harmonic for crisp diamond micro-sparkles at close range
  addGerstnerOctave(
    worldXZ - microWarp * 0.60, vec2(-0.4695, 0.8829), 0.56, 0.064 * microAmp,
    0.18, 1.18, chopAtten, grazingDamp, viewHoriz, dpdx, dpdy, filterScale, monoDist, uTime,
    grad, crestAccum, heightAccum, filteredVar, horizShift
  );

  // Non-periodic isotropic river-eddy turbulence breaks any residual plane-wave regularity
  mat2 rotTurbA = mat2(0.8660, 0.5000, -0.5000, 0.8660);
  mat2 rotTurbAT = mat2(0.8660, -0.5000, 0.5000, 0.8660);
  mat2 rotTurbB = mat2(-0.4226, 0.9063, -0.9063, -0.4226);
  mat2 rotTurbBT = mat2(-0.4226, -0.9063, 0.9063, -0.4226);

  float turbLodA = smoothstep(filterScale * 1.6, filterScale * 6.5, 34.0);
  float turbBaseA = 0.032 * windAmp * (0.65 + 0.55 * windGust);
  float turbActiveA = midAtten * turbLodA;
  float turbAmpA = turbBaseA * turbActiveA;
  if (turbAmpA > 0.0005) {
    vec3 nA = valueNoiseGrad((rotTurbA * (worldXZ + macroWarp * 0.35)) * 0.029 + vec2(uTime * 0.085, -uTime * 0.062));
    grad += (rotTurbAT * nA.yz) * turbAmpA;
    heightAccum += (nA.x - 0.5) * turbAmpA * 0.8;
  }
  float turbLodB = smoothstep(filterScale * 1.6, filterScale * 6.5, 10.5);
  float turbBaseB = 0.038 * chopAmp;
  float turbActiveB = chopAtten * turbLodB;
  float turbAmpB = turbBaseB * turbActiveB;
  if (turbAmpB > 0.0005) {
    vec3 nB = valueNoiseGrad((rotTurbB * (worldXZ + midWarp * 0.45)) * 0.095 + vec2(-uTime * 0.14, uTime * 0.11));
    grad += (rotTurbBT * nB.yz) * turbAmpB;
    heightAccum += (nB.x - 0.5) * turbAmpB * 0.7;
  }
  float lostTurbA = turbBaseA * (1.0 - turbActiveA);
  float lostTurbB = turbBaseB * (1.0 - turbActiveB);
  filteredVar += (lostTurbA * lostTurbA + lostTurbB * lostTurbB) * 0.5;

  // Subtle concentric raindrop impact rings during neon-rain-night / wet weather
  if (uWetness > 0.25 && monoDist < 115.0) {
    float rainFade = smoothstep(115.0, 18.0, monoDist) * smoothstep(0.25, 0.78, uWetness) * mix(0.45, 1.0, grazingDamp);
    grad += evaluateRainRipples(worldXZ, uTime, rainFade);
  }

  // Softly bound along-view slope relative to viewing elevation at grazing angles so self-occluded
  // wave backfaces never clip reflection rays to R.y=0.001, while keeping full sideways river shimmer.
  float gradAlongView = dot(grad, viewHoriz);
  vec2 gradPerpView = grad - viewHoriz * gradAlongView;
  float maxAlongSlope = geomNdotV * 0.72 + 0.008;
  float alongRatio = gradAlongView / maxAlongSlope;
  float clampedAlong = gradAlongView * inversesqrt(1.0 + alongRatio * alongRatio);
  grad = gradPerpView + viewHoriz * clampedAlong;

  vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
  if (!gl_FrontFacing) {
    N = -N;
  }

  // Prevent inverted grazing reflection rays on steep wave backfaces
  float NdotV = max(dot(N, V), 0.002);

  // Effective microfacet roughness combining wind-gust slickness + Toksvig AA filtered wave variance
  float baseRoughness = mix(0.028, 0.066, windGust) + uWetness * 0.014;
  float roughness = sqrt(clamp(baseRoughness * baseRoughness + filteredVar * 1.85, 0.0007, 0.52));

  // Grazing roughness lobe blur blends analytical sky gradient toward macro elevation smoothly
  float skyRoughBlur = saturate(roughness * 1.35) * (1.0 - grazingDamp * 0.72) * 0.55;

  // Primary celestial light direction (sun in daytime/golden-hour/dawn, or moon at night)
  vec3 L = uSunDirection;
  float sunHorizonFade = smoothstep(-0.04, 0.08, L.y);
  vec3 specLightColor = uSunColor * uSunIntensity * sunHorizonFade;

  // Fallback lunar specular when sunDirection dips below horizon at night
  if (sunHorizonFade < 0.15 && uNightEmissive > 0.25) {
    vec3 moonDir = normalize(vec3(-0.42, 0.44, -0.79));
    float moonBlend = (1.0 - sunHorizonFade) * uNightEmissive;
    L = normalize(mix(L, moonDir, moonBlend));
    specLightColor = mix(specLightColor, vec3(0.46, 0.60, 0.88) * 0.48, moonBlend);
    sunHorizonFade = max(sunHorizonFade, moonBlend * 0.85);
  }

  // Physical Schlick Fresnel for air-to-water interface (IOR 1.333 -> F0 = 0.02)
  float fresnelNdotV = mix(NdotV, max(geomNdotV, 0.002), skyRoughBlur * 0.65);
  float fresnel = 0.02 + 0.98 * pow(1.0 - fresnelNdotV, 5.0);
  // Subtle roughness damping of extreme grazing Fresnel for choppy wind patches
  fresnel = clamp(fresnel * mix(1.0, 0.88, saturate(roughness * 1.4)), 0.02, 0.98);

  // --- 1. Deep Atlantic Estuary Water Absorption & Subsurface Scatter (#0a2230 to #113447) ---
  float estuaryDepthVar = valueNoise(worldXZ * 0.00085 + vec2(3.1, -1.7));
  float absorptionMix = saturate(0.20 + 0.42 * estuaryDepthVar + 0.38 * (1.0 - fresnelNdotV) + heightAccum * 0.65);
  vec3 waterAlbedo = mix(uDeepColor, uShallowColor, absorptionMix);

  float dayLit = saturate(1.0 - uNightEmissive * 0.88);
  vec3 waterIrradiance =
    uAmbientColor * 1.05 +
    uSkyZenith * 0.55 +
    uSunColor * (uSunIntensity * (0.10 + 0.58 * max(L.y, 0.0)) * sunHorizonFade);
  vec3 waterBody = waterAlbedo * waterIrradiance;

  // Forward emerald-teal subsurface scattering through backlit wave crests
  float sssView = pow(saturate(dot(V, normalize(-L + N * 0.42))), 3.2);
  float sssMask = saturate(crestAccum * 2.4) * (0.35 + 0.65 * (1.0 - NdotV)) * dayLit;
  vec3 sssTint = mix(uShallowColor * 2.8, vec3(0.025, 0.145, 0.155), 0.55);
  vec3 sssColor = sssTint * (uSunColor * uSunIntensity * sunHorizonFade) * (sssView * sssMask * 0.55);
  waterBody += sssColor;

  // --- 2. Sky Gradient, Clouds & Manhattan Skyline Reflection ---
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.001);
  R = normalize(R);

  vec3 R_flat = normalize(vec3(-V.x, max(geomNdotV, 0.001), -V.z));
  vec3 R_sky = normalize(mix(R, R_flat, skyRoughBlur));

  float elev = saturate(R_sky.y);
  vec3 skyCol = mix(uSkyHorizon, uSkyZenith, pow(elev, 0.52));

  // Solar / lunar Mie atmospheric glow in the reflected sky
  float sunAlign = max(dot(R_sky, L), 0.0);
  float lowSunBoost = mix(1.45, 0.52, saturate(L.y * 2.2));
  float mieGlow = pow(sunAlign, 8.0) * 0.24 + pow(sunAlign, 64.0) * 0.52;
  skyCol += specLightColor * (mieGlow * lowSunBoost * 0.28);

  // Warm golden-hour / dawn azimuthal horizon scatter band
  vec2 rHorizDir = R_sky.xz / max(length(R_sky.xz), 1e-4);
  vec2 lHorizDir = L.xz / max(length(L.xz), 1e-4);
  float azimAlign = max(dot(rHorizDir, lHorizDir), 0.0);
  float goldenBand = pow(1.0 - elev, 6.0) * pow(azimAlign, 2.4) * lowSunBoost * dayLit;
  skyCol += specLightColor * (goldenBand * 0.12);

  // Subtle reflected high-altitude cloud streaks for realistic aerial sky break-up
  vec2 cloudUV = (R_sky.xz / (elev + 0.18)) * 0.42 + vec2(uTime * 0.0035, -uTime * 0.0022);
  float cloudN = valueNoise(cloudUV * 2.1) * 0.65 + valueNoise(cloudUV * 4.7 + 7.3) * 0.35;
  float cloudMask = smoothstep(0.52, 0.86, cloudN) * smoothstep(0.04, 0.28, elev) * (1.0 - elev * 0.55);
  vec3 cloudTint = mix(uSkyHorizon * 1.12, uSunColor * (0.42 + 0.30 * sunAlign) + uAmbientColor * 0.45, 0.42 * sunHorizonFade);
  skyCol = mix(skyCol, cloudTint, cloudMask * mix(0.24, 0.10, uNightEmissive));

  // Apply Manhattan & Harbor skyline reflection shimmer
  vec3 reflectedEnv = applyManhattanSkylineReflection(
    worldXZ, R, skyCol, fresnel, uNightEmissive, dayLit, uSunColor, uAmbientColor, uTime
  );

  vec3 color = mix(waterBody, reflectedEnv, fresnel);

  // --- 3. Dual-Lobe GGX Sun / Moon Specular Sparkle Path ---
  float NdotL = max(dot(N, L), 0.0);
  if (NdotL > 0.0) {
    vec3 halfSum = L + V;
    vec3 H = halfSum / max(length(halfSum), 1e-4);
    float NdotH = max(dot(N, H), 0.0);
    float VdotH = max(dot(V, H), 0.0);
    float F_spec = 0.02 + 0.98 * pow(1.0 - VdotH, 5.0);

    // Tight glittering solar/lunar sparkle core
    float alphaCore = max(roughness * roughness, 0.0012);
    float D_core = D_GGX(NdotH, alphaCore);
    float Vis_core = V_SmithGGX(NdotV, NdotL, alphaCore);

    // Secondary broader shimmer ribbon for capillary glitter trail across NY Harbor
    float alphaTrail = clamp(roughness * 2.5, 0.085, 0.48);
    float D_trail = D_GGX(NdotH, alphaTrail);
    float Vis_trail = V_SmithGGX(NdotV, NdotL, alphaTrail);

    float specEnergy = (D_core * Vis_core * 0.85 + D_trail * Vis_trail * 0.26) * F_spec * NdotL;
    // Softly cap extreme sub-pixel spikes while preserving rich HDR sparkle for ACES tone mapping
    specEnergy = min(specEnergy, 14.0);
    color += specLightColor * specEnergy;
  }

  // --- 4. Restrained Wind-Chop Micro-Foam Flecks ---
  float chopSlope = length(grad);
  float foamNoise = valueNoise(worldXZ * 0.42 + channelDrift * 0.22);
  float foamFade = 1.0 - smoothstep(180.0, 1400.0, monoDist);
  float foamThresh = mix(0.30, 0.21, saturate(uWetness * 0.65 + (uWindStrength - 0.8) * 0.5));
  float foamMask = smoothstep(foamThresh, foamThresh + 0.16, chopSlope + crestAccum * 0.55)
    * smoothstep(0.42, 0.78, foamNoise)
    * foamFade
    * (0.14 + 0.24 * uWetness);
  vec3 foamColor = (uAmbientColor * 0.75 + uSunColor * uSunIntensity * sunHorizonFade * 0.35 + uSkyHorizon * 0.30) * 0.68;
  color = mix(color, foamColor, saturate(foamMask));

  // --- 5. Seamless Atmospheric Distance Fog matching lighting.fogColor & lighting.fogDensity ---
  float expFog = 1.0 - exp(-uFogDensity * uFogDensity * viewDist * viewDist);
  // Dissolve outer 48km plane edges invisibly into horizon fog even at ultra-low fogDensity
  float outerCoord = max(abs(worldXZ.x), abs(worldXZ.y));
  float edgeFade = smoothstep(18500.0, 23700.0, outerCoord);
  float fogFactor = 1.0 - (1.0 - saturate(expFog)) * (1.0 - edgeFade);
  color = mix(color, uFogColor, fogFactor);

  gl_FragColor = vec4(color, 1.0);

  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Pre-allocated base zenith tints per time-of-day preset (linear values via THREE.Color)
const PRESET_ZENITH_TINT: Record<TimeOfDayPreset, THREE.Color> = {
  'golden-hour': new THREE.Color(0x163262),
  midday: new THREE.Color(0x144ea4),
  dawn: new THREE.Color(0x1a2a58),
  'neon-rain-night': new THREE.Color(0x060d1c),
};

const PRESET_WIND_BASE: Record<TimeOfDayPreset, number> = {
  'golden-hour': 0.94,
  midday: 1.04,
  dawn: 0.78,
  'neon-rain-night': 1.12,
};

export class WaterSystem {
  private readonly scene: THREE.Scene;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly uniforms: WaterUniforms;
  private readonly tmpZenith = new THREE.Color();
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

    this.uniforms = {
      uTime: { value: 0 },
      uCameraPos: { value: new THREE.Vector3(0, 120, 0) },
      uSunDirection: { value: new THREE.Vector3(-0.65, 0.24, 0.72).normalize() },
      uSunColor: { value: new THREE.Color(0xffb46b) },
      uSunIntensity: { value: 2.4 },
      uAmbientColor: { value: new THREE.Color(0x3a4a66) },
      uFogColor: { value: new THREE.Color(0xc98d68) },
      uFogDensity: { value: 0.00018 },
      uWetness: { value: 0.0 },
      uNightEmissive: { value: 0.15 },
      uWindStrength: { value: 0.94 },
      uDeepColor: { value: new THREE.Color(0x0a2230) },
      uShallowColor: { value: new THREE.Color(0x113447) },
      uSkyZenith: { value: new THREE.Color(0x163262) },
      uSkyHorizon: { value: new THREE.Color(0xc98d68) },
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

    const baseWind = PRESET_WIND_BASE[lighting.preset] ?? 1.0;
    u.uWindStrength.value = baseWind + wetness * 0.28;

    // Anchor reflected horizon radiance to lighting.fogColor so grazing reflection blends seamlessly into horizon
    u.uSkyHorizon.value.copy(lighting.fogColor);

    // Derive exposure-matched Rayleigh sky zenith radiance from preset hue + fog/ambient scene scale
    const fogLuma =
      lighting.fogColor.r * 0.2126 +
      lighting.fogColor.g * 0.7152 +
      lighting.fogColor.b * 0.0722;
    const ambLuma =
      lighting.ambientColor.r * 0.2126 +
      lighting.ambientColor.g * 0.7152 +
      lighting.ambientColor.b * 0.0722;

    const zenithTint = PRESET_ZENITH_TINT[lighting.preset] ?? PRESET_ZENITH_TINT.midday;
    const tintLuma = Math.max(
      zenithTint.r * 0.2126 + zenithTint.g * 0.7152 + zenithTint.b * 0.0722,
      1e-4
    );
    // Keep zenith noticeably deeper than horizon haze while tracking scene lighting radiance
    const targetZenithLuma = Math.max(fogLuma * 0.42, ambLuma * 0.55) * (1.0 - nightEmissive * 0.35);
    const scale = Math.min(Math.max(targetZenithLuma / tintLuma, 0.05), 8.0);

    this.tmpZenith.copy(zenithTint).multiplyScalar(scale);
    // Subtle blend with ambient color to track dynamic lighting transitions cleanly
    this.tmpZenith.lerp(lighting.ambientColor, 0.22);
    u.uSkyZenith.value.copy(this.tmpZenith);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
