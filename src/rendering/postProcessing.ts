import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/** Speed threshold in meters/second above which radial speed FX engage (~72 mph). */
const SPEED_FX_THRESHOLD_MPS = 32.0;
/** Span above threshold over which speed FX reach full cinematic intensity (~152 mph). */
const SPEED_FX_RANGE_MPS = 36.0;

/**
 * Selective HDR bloom calibration (PS5 Spider-Man 2 crispness):
 * Tight 0.94 daytime threshold with subtle warm optical halo and zero hazy washout,
 * smoothly opening to controlled Times Square neon glow at night.
 */
const DAY_BLOOM_THRESHOLD = 0.94;
const NIGHT_BLOOM_THRESHOLD = 0.90;
const DAY_BLOOM_STRENGTH = 0.21;
const NIGHT_BLOOM_STRENGTH = 0.40;
const DAY_BLOOM_RADIUS = 0.34;
const NIGHT_BLOOM_RADIUS = 0.44;
const BLOOM_SMOOTH_KNEE = 0.12;

/** Default PS5 cinematic strengths (calibrated for native 4K-style crispness & depth grounding). */
const DEFAULT_AO_STRENGTH = 0.92;
const DEFAULT_CAS_STRENGTH = 0.42;
const DEFAULT_GRADE_STRENGTH = 1.0;

/** Subtle warm daytime optical bloom tint per mip (lerped to neutral at night for true neon hues). */
const DAY_BLOOM_MIP_TINTS: ReadonlyArray<readonly [number, number, number]> = [
  [1.0, 0.99, 0.97],
  [1.02, 0.98, 0.94],
  [1.04, 0.97, 0.91],
  [1.06, 0.96, 0.88],
  [1.08, 0.95, 0.85],
];

/**
 * Selective HDR high-pass filter with quadratic soft-knee excess extraction and
 * chromaticity-preserving firefly compression. Prevents sunlit metal (e.g., One WTC)
 * and dense Times Square Jumbotrons from washing out into hazy white glare while
 * keeping true emissive beacons, neon signage, and solar highlights crisp and vibrant.
 */
const SELECTIVE_BLOOM_HIGH_PASS_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec3 defaultColor;
  uniform float defaultOpacity;
  uniform float luminosityThreshold;
  uniform float smoothWidth;

  varying vec2 vUv;

  void main() {
    vec4 texel = texture2D(tDiffuse, vUv);
    vec3 rgb = clamp(texel.rgb, vec3(0.0), vec3(32.0));

    // Blend perceptual luminance with small peak-channel weight so saturated neon hues
    // still trigger bloom cleanly while neutral bright metal stays strictly at threshold
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float brightness = mix(luma, peak, 0.25);

    // Quadratic soft-knee excess extraction above luminosityThreshold
    float knee = max(smoothWidth, 0.001);
    float soft = clamp(brightness - luminosityThreshold + knee, 0.0, 2.0 * knee);
    soft = (soft * soft) / max(4.0 * knee, 0.0001);
    float contribution = max(brightness - luminosityThreshold, soft);

    vec4 outColor = vec4(defaultColor.rgb, defaultOpacity);
    if (contribution > 0.0001 && brightness > 0.0001) {
      // Soft highlight ceiling preserves hue saturation and stops HDR specular spikes from whiteout
      float compressed = contribution / (1.0 + contribution * 0.30);
      vec3 bloomColor = rgb * (compressed / max(brightness, 0.0001));
      outColor = vec4(bloomColor, texel.a);
    }

    gl_FragColor = outColor;
  }
`;

export interface SpeedAndCinematicsUniforms {
  tDiffuse: THREE.IUniform<THREE.Texture | null>;
  tDepth: THREE.IUniform<THREE.Texture | null>;
  uHasDepth: THREE.IUniform<number>;
  uTime: THREE.IUniform<number>;
  uAspect: THREE.IUniform<number>;
  uTexelSize: THREE.IUniform<THREE.Vector2>;
  uCameraNear: THREE.IUniform<number>;
  uCameraFar: THREE.IUniform<number>;
  uTanHalfFov: THREE.IUniform<THREE.Vector2>;
  uSpeedFactor: THREE.IUniform<number>;
  uDiveAmount: THREE.IUniform<number>;
  uNightFactor: THREE.IUniform<number>;
  uVrComfort: THREE.IUniform<number>;
  uSunScreenPos: THREE.IUniform<THREE.Vector2>;
  uSunIntensity: THREE.IUniform<number>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uAoStrength: THREE.IUniform<number>;
  uCasStrength: THREE.IUniform<number>;
  uGradeStrength: THREE.IUniform<number>;
}

/**
 * PS5 Triple-A Linear-HDR Compositor Shader applied right before ACES Filmic OutputPass:
 * 1. 5-tap Contrast-Adaptive Sharpening (CAS) in perceptual space (zero HDR ringing).
 * 2. Real-time 8-tap rotated multi-scale Screen-Space GTAO / Horizon Contact AO from
 *    hardware scene DepthTexture with edge-preserving normal reconstruction & multi-bounce
 *    color preservation (cleanly fades out beyond 420m so horizon/sky stay crystal clear).
 * 3. 12-tap radial sky-occlusion Volumetric Manhattanhenge Sun-Shafts (God-Rays) with
 *    IGN jittering & physical foreground air-column modulation.
 * 4. High-speed radial motion blur, corner chromatic aberration, and seamless polar
 *    wind-streak speed lines strictly above 32 m/s.
 * 5. Sony/Insomniac Filmic Color Grading (S-curve toe/shoulder, cool-blue shadows vs.
 *    warm golden highlights, neon-safe vibrance).
 * 6. Gentle 35mm optical vignette + aspect-corrected circular VR Comfort Tunneling Vignette.
 */
export const SpeedAndCinematicsShader: {
  name: string;
  uniforms: SpeedAndCinematicsUniforms;
  vertexShader: string;
  fragmentShader: string;
} = {
  name: 'SpeedAndCinematicsShader',

  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uHasDepth: { value: 0.0 },
    uTime: { value: 0.0 },
    uAspect: { value: 16.0 / 9.0 },
    uTexelSize: { value: new THREE.Vector2(1.0 / 1920.0, 1.0 / 1080.0) },
    uCameraNear: { value: 0.15 },
    uCameraFar: { value: 36000.0 },
    uTanHalfFov: { value: new THREE.Vector2(1.11, 0.625) },
    uSpeedFactor: { value: 0.0 },
    uDiveAmount: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uVrComfort: { value: 0.0 },
    uSunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    uSunIntensity: { value: 0.0 },
    uSunColor: { value: new THREE.Color(0xffae57) },
    uAoStrength: { value: DEFAULT_AO_STRENGTH },
    uCasStrength: { value: DEFAULT_CAS_STRENGTH },
    uGradeStrength: { value: DEFAULT_GRADE_STRENGTH },
  },

  vertexShader: /* glsl */ `
    varying vec2 vUv;

    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,

  fragmentShader: /* glsl */ `
    varying vec2 vUv;

    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform float uHasDepth;
    uniform float uTime;
    uniform float uAspect;
    uniform vec2 uTexelSize;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform vec2 uTanHalfFov;
    uniform float uSpeedFactor;
    uniform float uDiveAmount;
    uniform float uNightFactor;
    uniform float uVrComfort;
    uniform vec2 uSunScreenPos;
    uniform float uSunIntensity;
    uniform vec3 uSunColor;
    uniform float uAoStrength;
    uniform float uCasStrength;
    uniform float uGradeStrength;

    float getLuma(vec3 c) {
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }

    float hash11(float p) {
      p = fract(p * 0.1031);
      p *= p + 33.33;
      p *= p + p;
      return fract(p);
    }

    /**
     * Converts hardware perspective depth [0..1] into positive eye-space distance in meters.
     * Guarded against zero denominators for GLSL ES 3.00 / Adreno 740 / HLSL stability.
     */
    float linearizeDepth(float rawDepth) {
      float zNdc = clamp(rawDepth, 0.0, 1.0) * 2.0 - 1.0;
      float nearP = max(uCameraNear, 0.001);
      float farP = max(uCameraFar, nearP + 1.0);
      float denom = max(farP + nearP - zNdc * (farP - nearP), 0.0001);
      return clamp((2.0 * nearP * farP) / denom, nearP, farP);
    }

    /** Reconstructs right-handed OpenGL view-space position (camera looks down -Z). */
    vec3 getViewPos(vec2 uv, float linearZ) {
      vec2 ndc = uv * 2.0 - 1.0;
      return vec3(ndc * uTanHalfFov * linearZ, -linearZ);
    }

    /**
     * Edge-preserving 4-tap view-space normal reconstruction from hardware depth.
     * Picks the minimum-discontinuity neighbor on each axis so skyscraper silhouettes
     * and street ledges never produce halo artifacts.
     */
    vec3 reconstructViewNormal(vec2 uv, vec3 centerPos, float centerZ) {
      vec2 dx = vec2(uTexelSize.x, 0.0);
      vec2 dy = vec2(0.0, uTexelSize.y);

      vec2 uvL = clamp(uv - dx, vec2(0.0005), vec2(0.9995));
      vec2 uvR = clamp(uv + dx, vec2(0.0005), vec2(0.9995));
      vec2 uvD = clamp(uv - dy, vec2(0.0005), vec2(0.9995));
      vec2 uvU = clamp(uv + dy, vec2(0.0005), vec2(0.9995));

      float zL = linearizeDepth(texture2D(tDepth, uvL).r);
      float zR = linearizeDepth(texture2D(tDepth, uvR).r);
      float zD = linearizeDepth(texture2D(tDepth, uvD).r);
      float zU = linearizeDepth(texture2D(tDepth, uvU).r);

      vec3 dpdx = vec3(1.0, 0.0, 0.0);
      if (abs(zR - centerZ) < abs(zL - centerZ)) {
        dpdx = getViewPos(uvR, zR) - centerPos;
      } else {
        dpdx = centerPos - getViewPos(uvL, zL);
      }

      vec3 dpdy = vec3(0.0, 1.0, 0.0);
      if (abs(zU - centerZ) < abs(zD - centerZ)) {
        dpdy = getViewPos(uvU, zU) - centerPos;
      } else {
        dpdy = centerPos - getViewPos(uvD, zD);
      }

      vec3 rawN = cross(dpdx, dpdy);
      float nLen = length(rawN);
      vec3 normal = vec3(0.0, 0.0, 1.0);
      if (nLen > 1e-6) {
        normal = rawN / nLen;
      }
      return normal;
    }

    /**
     * Jimenez 2016 analytic multi-bounce GTAO tinting: keeps brick, brownstone, and
     * limestone crevices warmly saturated instead of turning flat muddy black.
     */
    vec3 multiBounceAO(float visibility, vec3 albedoApprox) {
      vec3 a = 2.0404 * albedoApprox - 0.3324;
      vec3 b = -4.7951 * albedoApprox + 0.6417;
      vec3 c = 2.7552 * albedoApprox + 0.6903;
      float v = clamp(visibility, 0.0, 1.0);
      return max(vec3(v), ((v * a + b) * v + c) * v);
    }

    /**
     * Real-time 8-tap rotated stratified Horizon GTAO / Contact AO:
     * 4 opposing directional slices (0/45/90/135 deg + IGN rotation) with staggered
     * inner contact radii (building bases, curbs, cornices, vehicles) and outer
     * architectural crevice radii (setbacks, alleys, bridge arches).
     */
    float computeGTAO(vec2 uv, vec3 viewPos, float linearZ, vec3 normal, float ign) {
      float worldRadius = clamp(0.75 + linearZ * 0.085, 0.75, 14.0);
      vec2 projScale = max(linearZ * uTanHalfFov, vec2(0.001));
      vec2 uvRadius = clamp((worldRadius * 0.5) / projScale, uTexelSize * 4.0, vec2(0.068, 0.068));

      float rangeScale = max(worldRadius * 1.45, 1.15);
      float invRangeScale = 1.0 / rangeScale;
      float bias = 0.062 + 0.00032 * linearZ;
      float skyCutoff = max(uCameraFar * 0.68, 500.0);

      // Rotate 4 slices within [0, PI/4) per pixel via IGN for ultra-low variance
      float baseAngle = ign * 0.78539816;
      float jitter = (fract(ign * 7.13 + 0.37) - 0.5) * 0.08;

      float occSum = 0.0;

      for (int i = 0; i < 4; i++) {
        float fi = float(i);
        float angle = baseAngle + fi * 0.78539816;
        vec2 dir = vec2(cos(angle), sin(angle)) * uvRadius;

        // Staggered dual-scale contact + architectural crevice radii across the 8 taps
        float rPos = clamp(0.20 + fi * 0.11 + jitter, 0.12, 0.62);
        float rNeg = clamp(0.62 + fi * 0.12 - jitter, 0.48, 1.00);

        // Tap A (+direction, tight-to-mid contact ring)
        vec2 uvA = clamp(uv + dir * rPos, vec2(0.001), vec2(0.999));
        float dA = texture2D(tDepth, uvA).r;
        float zA = linearizeDepth(dA);
        if (zA < skyCutoff) {
          vec3 vA = getViewPos(uvA, zA) - viewPos;
          float distA = sqrt(max(dot(vA, vA), 1e-6));
          float nDotVA = dot(normal, vA) / distA;
          float normDistA = distA * invRangeScale;
          float falloffA = max(0.0, 1.0 - normDistA * normDistA);
          occSum += max(0.0, nDotVA - bias) * falloffA;
        }

        // Tap B (-direction, mid-to-outer architectural crevice ring)
        vec2 uvB = clamp(uv - dir * rNeg, vec2(0.001), vec2(0.999));
        float dB = texture2D(tDepth, uvB).r;
        float zB = linearizeDepth(dB);
        if (zB < skyCutoff) {
          vec3 vB = getViewPos(uvB, zB) - viewPos;
          float distB = sqrt(max(dot(vB, vB), 1e-6));
          float nDotVB = dot(normal, vB) / distB;
          float normDistB = distB * invRangeScale;
          float falloffB = max(0.0, 1.0 - normDistB * normDistB);
          occSum += max(0.0, nDotVB - bias) * falloffB;
        }
      }

      float occNorm = clamp((occSum * 0.125) * 3.85, 0.0, 1.0);
      return clamp(1.0 - occNorm * 0.86, 0.14, 1.0);
    }

    /**
     * 12-tap radial sky-occlusion Volumetric Manhattanhenge Sun-Shafts (God-Rays):
     * Marches depth-buffer sky visibility toward the projected 3D sun position so
     * blazing golden beams slice physically between skyscrapers with zero color bleed.
     */
    float computeSunShafts(vec2 uv, float linearZ, float ign) {
      vec2 toSun = uv - uSunScreenPos;
      float toSunLen = length(toSun);
      float clampedLen = min(toSunLen, 0.65);
      vec2 raySpan = toSunLen > 1e-5 ? (toSun * (clampedLen / toSunLen)) : vec2(0.0);
      vec2 stepUv = raySpan * (0.92 / 12.0);

      float skyStart = max(uCameraFar * 0.62, 450.0);
      float skyEnd = max(uCameraFar * 0.90, skyStart + 50.0);

      vec2 sampleUv = uv - stepUv * ign;
      float illuminationDecay = 1.0;
      float shaftAccum = 0.0;

      for (int i = 0; i < 12; i++) {
        sampleUv -= stepUv;

        float inBounds =
          step(0.001, sampleUv.x) *
          step(sampleUv.x, 0.999) *
          step(0.001, sampleUv.y) *
          step(sampleUv.y, 0.999);

        vec2 clampedUv = clamp(sampleUv, vec2(0.001), vec2(0.999));
        float sampleZ = linearizeDepth(texture2D(tDepth, clampedUv).r);
        float skyOpen = smoothstep(skyStart, skyEnd, sampleZ) * inBounds;

        // Aspect-corrected Mie radial falloff concentrates shafts around the solar aureole
        vec2 sunDiff = (clampedUv - uSunScreenPos) * vec2(uAspect, 1.0);
        float sunDist = length(sunDiff);
        float mieProximity = exp(-sunDist * 1.95);

        shaftAccum += skyOpen * mieProximity * illuminationDecay;
        illuminationDecay *= 0.885;
      }

      // Smooth radial envelope across widescreen + physical air-column depth weighting
      float pixelSunDist = length((uv - uSunScreenPos) * vec2(uAspect, 1.0));
      float radialEnvelope = exp(-pixelSunDist * 0.95);
      float airColumn = mix(0.28, 1.0, smoothstep(3.0, 140.0, linearZ));
      float rawShaft = (shaftAccum * 0.285) * uSunIntensity * airColumn * radialEnvelope;
      // Soft knee compression keeps golden shafts luminous without white clipping
      return rawShaft / (1.0 + rawShaft * 0.65);
    }

    /**
     * 5-tap AMD FidelityFX-style Contrast-Adaptive Sharpening (CAS) evaluated in
     * perceptual Reinhard-sqrt luma space to eliminate HDR dark-halo ringing while
     * making distant Manhattan mullions, brick mortar, and suit weave razor-sharp.
     */
    vec3 applyCAS(vec2 uv, vec3 centerCol, float strength) {
      vec3 colN = clamp(texture2D(tDiffuse, clamp(uv + vec2(0.0, uTexelSize.y), vec2(0.0005), vec2(0.9995))).rgb, vec3(0.0), vec3(64.0));
      vec3 colS = clamp(texture2D(tDiffuse, clamp(uv - vec2(0.0, uTexelSize.y), vec2(0.0005), vec2(0.9995))).rgb, vec3(0.0), vec3(64.0));
      vec3 colE = clamp(texture2D(tDiffuse, clamp(uv + vec2(uTexelSize.x, 0.0), vec2(0.0005), vec2(0.9995))).rgb, vec3(0.0), vec3(64.0));
      vec3 colW = clamp(texture2D(tDiffuse, clamp(uv - vec2(uTexelSize.x, 0.0), vec2(0.0005), vec2(0.9995))).rgb, vec3(0.0), vec3(64.0));

      float lC = max(getLuma(centerCol), 0.0);
      float lN = max(getLuma(colN), 0.0);
      float lS = max(getLuma(colS), 0.0);
      float lE = max(getLuma(colE), 0.0);
      float lW = max(getLuma(colW), 0.0);

      // Perceptual [0..1) compression prevents negative ringing beside bright HDR speculars/neon
      float pC = sqrt(lC / (1.0 + lC));
      float pN = sqrt(lN / (1.0 + lN));
      float pS = sqrt(lS / (1.0 + lS));
      float pE = sqrt(lE / (1.0 + lE));
      float pW = sqrt(lW / (1.0 + lW));

      float minP = min(pC, min(min(pN, pS), min(pE, pW)));
      float maxP = max(pC, max(max(pN, pS), max(pE, pW)));

      // Adaptive contrast lobe attenuates automatically on high-contrast silhouette edges
      float dMin = minP;
      float dMax = max(1.0 - maxP, 0.0001);
      float amp = sqrt(clamp(min(dMin, dMax) / max(maxP, 0.0001), 0.0, 1.0));
      float w = -amp * mix(0.06, 0.165, clamp(strength, 0.0, 1.0));

      float invNorm = 1.0 / max(1.0 + 4.0 * w, 0.25);
      float sharpP = clamp((pC + (pN + pS + pE + pW) * w) * invNorm, 0.0, 0.9995);

      // Invert perceptual mapping back to linear HDR luma ratio (hue-preserving)
      float sharpP2 = sharpP * sharpP;
      float sharpL = sharpP2 / max(1.0 - sharpP2, 0.0005);
      float gain = clamp(sharpL / max(lC, 0.0005), 0.74, 1.32);

      // Guard near-black pixels so noise floor is never amplified
      float validMask = smoothstep(0.002, 0.025, lC);
      return mix(centerCol, centerCol * gain, validMask);
    }

    /**
     * Sony / Insomniac PS5 Filmic Color Grading (pre-ACES linear HDR space):
     * - Subtle filmic S-curve toe/shoulder contrast for crisp shadow depth & bright highlights.
     * - Cool slate-blue shadow split-tone vs. warm golden highlight split-tone.
     * - Neon-safe selective vibrance that enriches architecture & suit without clipping.
     */
    vec3 applyFilmicGrade(vec3 col, float nightFactor, float strength) {
      vec3 safeCol = max(col, vec3(0.0));
      float luma = getLuma(safeCol);

      // 1. Filmic toe & midtone contrast S-curve (complements OutputPass ACES Filmic shoulder)
      float toeShoulder = mix(0.925, 1.048, smoothstep(0.018, 0.52, luma));
      // Softly preserve very high HDR specular headroom above 1.2
      float hdrPreserve = mix(toeShoulder, 1.015, smoothstep(1.1, 3.0, luma));
      vec3 graded = safeCol * hdrPreserve;

      // 2. Insomniac cool-blue shadows vs. warm golden highlights split-toning
      float shadowMask = 1.0 - smoothstep(0.025, 0.34, luma);
      float highlightMask = smoothstep(0.24, 1.15, luma) * (1.0 - smoothstep(4.0, 10.0, luma) * 0.45);

      vec3 shadowTint = mix(vec3(0.925, 0.968, 1.075), vec3(0.905, 0.958, 1.095), nightFactor);
      vec3 highlightTint = mix(vec3(1.048, 1.010, 0.945), vec3(1.018, 1.005, 1.000), nightFactor);

      vec3 splitTint = mix(vec3(1.0), shadowTint, shadowMask * 0.56);
      splitTint *= mix(vec3(1.0), highlightTint, highlightMask * 0.54);
      graded *= splitTint;

      // 3. Selective filmic vibrance (boosts mid-saturation architecture/suit, spares neon peaks)
      float gLuma = getLuma(graded);
      float maxC = max(graded.r, max(graded.g, graded.b));
      float minC = min(graded.r, min(graded.g, graded.b));
      float sat = (maxC - minC) / max(maxC, 0.0001);
      float vibBoost = 1.0 + 0.115 * (1.0 - sat) * (1.0 - 0.35 * nightFactor);
      graded = max(mix(vec3(gLuma), graded, vibBoost), vec3(0.0));

      return mix(safeCol, graded, clamp(strength, 0.0, 1.0));
    }

    /**
     * Seamless polar wind-streak layer around 0..2PI using integer angular slots
     * and interior-contained tapered profiles (zero atan seam at +/-PI).
     */
    float speedLineLayer(
      float angleNorm,
      float radius,
      float time,
      float slots,
      float radialFreq,
      float flowSpeed,
      float seedOffset
    ) {
      float scaled = angleNorm * slots;
      float idx = floor(scaled);
      float local = fract(scaled);
      float wrappedIdx = mod(idx, slots);

      float h1 = hash11(wrappedIdx + seedOffset);
      float activeRay = smoothstep(0.72, 0.98, h1);
      float result = 0.0;

      if (activeRay > 0.001) {
        float h2 = hash11(wrappedIdx * 1.73 + seedOffset + 19.37);
        float h3 = hash11(wrappedIdx * 2.91 + seedOffset + 47.11);

        // Tapered filament strictly within [0.17, 0.83] of its slot -> seamless boundaries
        float center = 0.35 + h2 * 0.30;
        float halfWidth = mix(0.08, 0.18, h3);
        float angularProfile = 1.0 - smoothstep(0.0, halfWidth, abs(local - center));
        angularProfile *= angularProfile;

        // Outward-streaming radial dash with crisp head and soft tail
        float phase = radius * radialFreq - time * (flowSpeed + h2 * 2.4) + h3 * 17.0;
        float dash = fract(phase);
        float radialProfile = smoothstep(0.0, 0.22, dash) * (1.0 - smoothstep(0.45, 0.92, dash));

        float pulse = 0.55 + 0.45 * sin(time * (4.0 + h1 * 5.0) + h3 * 6.2831853);
        result = activeRay * angularProfile * radialProfile * pulse;
      }

      return result;
    }

    void main() {
      vec2 centered = vUv - 0.5;
      // Aspect-corrected coordinates for true circular radial geometry
      vec2 circ = vec2(centered.x * uAspect, centered.y);
      // Screen-fitted distance: 0 at center, 1.0 at edge midpoints, ~1.414 at corners
      float uvDist = length(centered) * 2.0;

      // Interleaved Gradient Noise shared cleanly across GTAO, God-Rays, and radial blur
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

      vec4 baseTexel = texture2D(tDiffuse, vUv);
      vec3 baseRgb = clamp(baseTexel.rgb, vec3(0.0), vec3(64.0));
      vec3 color = baseRgb;

      float rawDepth = 1.0;
      float linearZ = uCameraFar;
      if (uHasDepth > 0.5) {
        rawDepth = texture2D(tDepth, vUv).r;
        linearZ = linearizeDepth(rawDepth);
      }
      float isSkyCenter = smoothstep(max(uCameraFar * 0.58, 450.0), max(uCameraFar * 0.88, 520.0), linearZ);

      // 1. High-speed edge factor (used to attenuate CAS cleanly when peripheral motion blur engages)
      float speedEdge = uSpeedFactor > 0.001 ? smoothstep(0.34, 1.25, uvDist) : 0.0;

      // 2. 5-Tap Contrast-Adaptive Sharpening (CAS) — razor-sharp Manhattan mullions & brick facades
      float effectiveCas = uCasStrength * (1.0 - speedEdge * uSpeedFactor * 0.9) * (1.0 - isSkyCenter * 0.78);
      if (effectiveCas > 0.005) {
        color = applyCAS(vUv, color, effectiveCas);
      }

      // 3. Real-Time 8-Tap Screen-Space GTAO / Horizon Contact AO (smoothly fades out > 420m)
      vec3 aoTintFactor = vec3(1.0);
      if (uHasDepth > 0.5 && uAoStrength > 0.001 && rawDepth < 0.99998 && linearZ > 0.18 && linearZ < 420.0) {
        float aoFade = smoothstep(0.18, 0.70, linearZ) * (1.0 - smoothstep(260.0, 420.0, linearZ));
        if (aoFade > 0.001) {
          vec3 viewPos = getViewPos(vUv, linearZ);
          vec3 viewNormal = reconstructViewNormal(vUv, viewPos, linearZ);
          float rawVis = computeGTAO(vUv, viewPos, linearZ, viewNormal, ign);

          // Emissive/bright specular protection: glowing windows & Times Square neon stay luminous
          float baseLuma = getLuma(color);
          float emissiveProtect = smoothstep(0.85, 2.40, baseLuma);
          float nightSoften = mix(1.0, 0.74, uNightFactor);
          float aoWeight = clamp(uAoStrength * aoFade * nightSoften * (1.0 - emissiveProtect * 0.78), 0.0, 1.0);
          float vis = mix(1.0, rawVis, aoWeight);

          vec3 albedoApprox = clamp(color / max(1.0 + baseLuma, 1.0), vec3(0.05), vec3(0.85));
          aoTintFactor = multiBounceAO(vis, albedoApprox);
          color *= aoTintFactor;
        }
      }

      // 4. 12-Tap Volumetric Manhattanhenge Crepuscular Sun-Shafts (God-Rays)
      vec3 shaftAdded = vec3(0.0);
      if (uHasDepth > 0.5 && uSunIntensity > 0.002) {
        float shaft = computeSunShafts(vUv, linearZ, ign);
        if (shaft > 0.0005) {
          // Full blazing beams slicing across shadowed skyscrapers & streets; ultra-subtle over open sky
          // so the atmospheric sky dome retains deep cobalt-to-amber richness without double-Mie washout
          float canyonBoost = mix(1.0, 0.14, isSkyCenter);
          vec3 outerGold = uSunColor * vec3(1.08, 0.86, 0.64);
          vec3 coreGold = uSunColor * 1.35;
          vec3 shaftColor = mix(outerGold, coreGold, clamp(shaft, 0.0, 1.0));
          shaftAdded = shaftColor * (shaft * 0.66 * canyonBoost);
          color += shaftAdded;
        }
      }

      // 5. High-speed Swinging/Diving FX (strictly bypassed when speedMps <= 32 m/s)
      if (uSpeedFactor > 0.001) {
        float velocityBoost = uSpeedFactor * (1.0 + 0.35 * uDiveAmount);

        if (speedEdge > 0.001) {
          // 6-tap subtle edge radial blur streaming along motion direction from center
          vec2 blurStep = centered * (0.022 * velocityBoost * speedEdge) * 0.2;
          vec3 accum = baseRgb * 1.25;
          float weightSum = 1.25;

          for (int i = 1; i <= 5; i++) {
            float fi = float(i) - 0.5 + ign * 0.65;
            float w = 1.0 - float(i) * 0.14;
            vec2 sampleUv = clamp(vUv - blurStep * fi, vec2(0.001), vec2(0.999));
            accum += clamp(texture2D(tDiffuse, sampleUv).rgb, vec3(0.0), vec3(64.0)) * w;
            weightSum += w;
          }
          vec3 blurred = (accum / max(weightSum, 0.0001)) * aoTintFactor + shaftAdded;
          color = mix(color, blurred, clamp(speedEdge * 0.92, 0.0, 1.0));

          // Ultra-subtle radial chromatic aberration confined strictly to outer corners
          float caMask = speedEdge * speedEdge;
          float caAmount = 0.0036 * velocityBoost * caMask;
          if (caAmount > 0.0001) {
            vec2 caOffset = centered * caAmount;
            float rSample = clamp(texture2D(tDiffuse, clamp(vUv + caOffset, vec2(0.001), vec2(0.999))).r, 0.0, 64.0) * aoTintFactor.r + shaftAdded.r;
            float bSample = clamp(texture2D(tDiffuse, clamp(vUv - caOffset, vec2(0.001), vec2(0.999))).b, 0.0, 64.0) * aoTintFactor.b + shaftAdded.b;
            color.r = mix(color.r, rSample, 0.55);
            color.b = mix(color.b, bSample, 0.55);
          }
        }

        // Subtle procedural radial wind-streak speed lines around outer periphery
        float lineStart = mix(0.58, 0.44, uDiveAmount);
        float lineMask = smoothstep(lineStart, 1.35, uvDist);
        if (lineMask > 0.001) {
          float safeCircX = (abs(circ.x) + abs(circ.y)) > 1e-5 ? circ.x : 1.0;
          float angleNorm = atan(circ.y, safeCircX) * 0.15915494309 + 0.5;
          float linesA = speedLineLayer(angleNorm, uvDist, uTime, 84.0, 1.15, 3.8, 11.0);
          float linesB = speedLineLayer(angleNorm, uvDist, uTime, 148.0, 1.85, 5.6, 73.0);
          float lines = (linesA * 0.65 + linesB * 0.45) * lineMask;

          vec3 dayLineColor = vec3(0.92, 0.96, 1.0);
          vec3 nightLineColor = vec3(0.55, 0.72, 0.95);
          vec3 lineColor = mix(dayLineColor, nightLineColor, uNightFactor);
          float lineIntensity = 0.16 * velocityBoost * mix(1.0, 0.58, uNightFactor);

          color += lineColor * (lines * lineIntensity);
        }
      }

      // 6. Sony / Insomniac Filmic Color Grading (pre-ACES linear HDR space)
      if (uGradeStrength > 0.001) {
        color = applyFilmicGrade(color, uNightFactor, uGradeStrength);
      }

      // 7. Subtle optical 35mm filmic vignette (calibrated in linear HDR space)
      float filmicFalloff = smoothstep(0.55, 1.55, uvDist);
      float filmicStrength = 0.22 + 0.08 * uNightFactor + 0.10 * uDiveAmount * uSpeedFactor;
      float filmicVignette = 1.0 - filmicFalloff * filmicFalloff * filmicStrength;
      color *= filmicVignette;

      // 8. Smooth circular VR Comfort Tunneling Vignette (diagonal-normalized true circle:
      //    keeps central >= 72% of viewport crystal clear & unobstructed even at max comfort
      //    while feathering only the peripheral rim gently dark to prevent VR motion sickness)
      if (uVrComfort > 0.0005) {
        float viewportDiag = max(length(vec2(uAspect, 1.0)), 0.001);
        float tunnelRadius = length(circ) * (2.82842712 / viewportDiag);
        float engage = smoothstep(0.0, 0.20, uVrComfort);
        float innerRadius = mix(1.18, 0.98, uVrComfort);
        float outerRadius = mix(1.58, 1.36, uVrComfort);
        float rawMask = 1.0 - smoothstep(innerRadius, outerRadius, tunnelRadius);
        // Perceptual linear-space feather so sRGB output gradient is silky smooth toward dark rim
        float comfortMask = mix(1.0, rawMask * rawMask, engage);
        color *= comfortMask;
      }

      gl_FragColor = vec4(max(color, vec3(0.0)), baseTexel.a);
    }
  `,
};

/**
 * Depth-aware ShaderPass that dynamically binds the active `readBuffer.depthTexture`
 * on every render pass without framebuffer feedback loops or extra scene passes.
 */
class DepthAwareCinematicsPass extends ShaderPass {
  constructor(shader: typeof SpeedAndCinematicsShader) {
    super(shader);
    this.material.depthTest = false;
    this.material.depthWrite = false;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ): void {
    const depthTex = readBuffer.depthTexture ?? null;
    if (this.uniforms['tDepth']) {
      this.uniforms['tDepth'].value = depthTex;
    }
    if (this.uniforms['uHasDepth']) {
      this.uniforms['uHasDepth'].value = depthTex !== null ? 1.0 : 0.0;
    }
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function sanitizePositive(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value;
}

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / span);
  return t * t * (3.0 - 2.0 * t);
}

export class PostProcessingPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  // Lazily allocated HalfFloat HDR + DepthTexture EffectComposer + passes
  // (null when disabled or in active WebXR stereo sessions -> zero VRAM overhead on Quest 3S)
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private speedPass: DepthAwareCinematicsPass | null = null;
  private outputPass: OutputPass | null = null;

  // Cached typed uniform handles (zero per-frame allocations or string lookups)
  private uTime: THREE.IUniform<number> | null = null;
  private uAspect: THREE.IUniform<number> | null = null;
  private uTexelSize: THREE.IUniform<THREE.Vector2> | null = null;
  private uCameraNear: THREE.IUniform<number> | null = null;
  private uCameraFar: THREE.IUniform<number> | null = null;
  private uTanHalfFov: THREE.IUniform<THREE.Vector2> | null = null;
  private uSpeedFactor: THREE.IUniform<number> | null = null;
  private uDiveAmount: THREE.IUniform<number> | null = null;
  private uNightFactor: THREE.IUniform<number> | null = null;
  private uVrComfort: THREE.IUniform<number> | null = null;
  private uSunScreenPos: THREE.IUniform<THREE.Vector2> | null = null;
  private uSunIntensity: THREE.IUniform<number> | null = null;
  private uSunColor: THREE.IUniform<THREE.Color> | null = null;
  private uAoStrength: THREE.IUniform<number> | null = null;
  private uCasStrength: THREE.IUniform<number> | null = null;
  private uGradeStrength: THREE.IUniform<number> | null = null;
  private tDepth: THREE.IUniform<THREE.Texture | null> | null = null;

  // Preallocated scratch vectors & colors (zero per-frame GC pressure)
  private readonly _tmpSize = new THREE.Vector2();
  private readonly _tmpCamPos = new THREE.Vector3();
  private readonly _tmpCamForward = new THREE.Vector3();
  private readonly _tmpSunDir = new THREE.Vector3();
  private readonly _tmpSunWorld = new THREE.Vector3();

  // Sun-shaft state (driven explicitly via setSunScreenPosition or auto-projected from scene sun)
  private readonly sunScreenPos = new THREE.Vector2(0.5, 0.5);
  private readonly sunShaftColor = new THREE.Color(0xffae57);
  private sunShaftIntensity = 0.0;
  private hasExternalSunPosition = false;
  private cachedSunLight: THREE.DirectionalLight | null = null;

  private width: number;
  private height: number;
  private hasExplicitResize = false;

  private enabled: boolean;
  private disposed = false;
  private initialized = false;
  private lastPixelRatio: number;
  private elapsedTime = 0;

  // Smoothed cinematic state
  private smoothedSpeed = 0;
  private smoothedDive = 0;
  private smoothedNight = 0;
  private smoothedVrComfort = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    enabled = true
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.enabled = Boolean(enabled);

    // Guarantee ACES Filmic sRGB output when caller leaves default NoToneMapping
    if (this.renderer.toneMapping === THREE.NoToneMapping) {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.renderer.getSize(this._tmpSize);
    this.width = Math.max(2, Math.floor(this._tmpSize.x));
    this.height = Math.max(2, Math.floor(this._tmpSize.y));
    this.lastPixelRatio = this.renderer.getPixelRatio();
  }

  private findSceneSunLight(): THREE.DirectionalLight | null {
    if (this.cachedSunLight !== null && this.cachedSunLight.parent === this.scene) {
      return this.cachedSunLight;
    }

    let bestLight: THREE.DirectionalLight | null = null;
    const children = this.scene.children;
    for (let i = 0; i < children.length; i++) {
      const obj = children[i];
      if (obj instanceof THREE.DirectionalLight) {
        if (obj.name === 'ManhattanSunMoonLight') {
          bestLight = obj;
          break;
        }
        if (bestLight === null || obj.castShadow || obj.intensity > bestLight.intensity) {
          bestLight = obj;
        }
      }
    }

    this.cachedSunLight = bestLight;
    return bestLight;
  }

  private updateAutoSunProjection(nightFactor: number): void {
    const sunLight = this.findSceneSunLight();
    if (sunLight === null) {
      this.sunShaftIntensity = 0.0;
      return;
    }

    this._tmpSunDir.copy(sunLight.position).sub(sunLight.target.position);
    const dirLenSq = this._tmpSunDir.lengthSq();
    if (dirLenSq <= 1e-6) {
      this.sunShaftIntensity = 0.0;
      return;
    }
    this._tmpSunDir.multiplyScalar(1.0 / Math.sqrt(dirLenSq));

    this.camera.updateMatrixWorld();
    this.camera.getWorldPosition(this._tmpCamPos);
    this.camera.getWorldDirection(this._tmpCamForward);

    const forwardDot = this._tmpCamForward.dot(this._tmpSunDir);
    if (forwardDot <= 0.08) {
      this.sunShaftIntensity = 0.0;
      return;
    }

    // Strongest during dramatic low-angle Manhattanhenge Golden Hour & Dawn; crisp at midday; subdued at night
    const elevMask = smoothstepJS(-0.02, 0.08, this._tmpSunDir.y);
    const lowSunDrama = 1.0 - 0.52 * smoothstepJS(0.18, 0.72, this._tmpSunDir.y);
    const facingMask = smoothstepJS(0.14, 0.78, forwardDot);
    const lightPower = clamp01(sunLight.intensity / 3.2);
    const nightAtten = 1.0 - nightFactor * 0.82;
    const baseIntensity =
      elevMask * facingMask * lowSunDrama * (0.28 + 0.72 * lightPower) * nightAtten;

    if (baseIntensity <= 0.002) {
      this.sunShaftIntensity = 0.0;
      return;
    }

    this._tmpSunWorld.copy(this._tmpCamPos).addScaledVector(this._tmpSunDir, 10000.0);
    this._tmpSunWorld.project(this.camera);

    const uvX = this._tmpSunWorld.x * 0.5 + 0.5;
    const uvY = this._tmpSunWorld.y * 0.5 + 0.5;
    if (!Number.isFinite(uvX) || !Number.isFinite(uvY)) {
      this.sunShaftIntensity = 0.0;
      return;
    }

    // Smoothly attenuate shafts as the sun moves beyond the screen edges
    const offX = Math.max(0.0, Math.abs(uvX - 0.5) - 0.55);
    const offY = Math.max(0.0, Math.abs(uvY - 0.5) - 0.55);
    const offDist = Math.sqrt(offX * offX + offY * offY);
    const edgeFade = 1.0 - smoothstepJS(0.0, 0.75, offDist);

    this.sunScreenPos.set(clampRange(uvX, -2.0, 3.0), clampRange(uvY, -2.0, 3.0));
    this.sunShaftIntensity = clampRange(baseIntensity * edgeFade, 0.0, 2.0);
    this.sunShaftColor.copy(sunLight.color);
  }

  private syncTexelSize(pixelRatio: number): void {
    if (!this.uTexelSize) return;
    const rtW = this.composer ? Math.max(2, this.composer.readBuffer.width) : Math.max(2, Math.floor(this.width * pixelRatio));
    const rtH = this.composer ? Math.max(2, this.composer.readBuffer.height) : Math.max(2, Math.floor(this.height * pixelRatio));
    this.uTexelSize.value.set(1.0 / rtW, 1.0 / rtH);
  }

  private ensurePipeline(): boolean {
    if (this.disposed) return false;
    if (
      this.composer !== null &&
      this.renderPass !== null &&
      this.bloomPass !== null &&
      this.speedPass !== null &&
      this.outputPass !== null
    ) {
      const pixelRatio = this.renderer.getPixelRatio();
      if (pixelRatio !== this.lastPixelRatio) {
        this.lastPixelRatio = pixelRatio;
        this.composer.setPixelRatio(pixelRatio);
        this.composer.setSize(this.width, this.height);
        this.bloomPass.resolution.set(this.width * pixelRatio, this.height * pixelRatio);
        this.syncTexelSize(pixelRatio);
      }
      return true;
    }

    if (!this.hasExplicitResize) {
      this.renderer.getSize(this._tmpSize);
      this.width = Math.max(2, Math.floor(this._tmpSize.x));
      this.height = Math.max(2, Math.floor(this._tmpSize.y));
    }

    const width = this.width;
    const height = this.height;
    const pixelRatio = this.renderer.getPixelRatio();
    this.lastPixelRatio = pixelRatio;

    const rtWidth = Math.max(2, Math.floor(width * pixelRatio));
    const rtHeight = Math.max(2, Math.floor(height * pixelRatio));

    // Attach real hardware 24-bit DepthTexture directly to EffectComposer's HalfFloat HDR FBO
    // (replaces implicit depth renderbuffer -> zero extra VRAM & zero extra scene geometry pass!)
    const supportsDepthTexture =
      this.renderer.capabilities.isWebGL2 || this.renderer.extensions.has('WEBGL_depth_texture');

    const rtOptions: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
    };

    if (supportsDepthTexture) {
      const depthTexture = new THREE.DepthTexture(
        rtWidth,
        rtHeight,
        THREE.UnsignedIntType,
        undefined,
        THREE.ClampToEdgeWrapping,
        THREE.ClampToEdgeWrapping,
        THREE.NearestFilter,
        THREE.NearestFilter,
        1,
        THREE.DepthFormat
      );
      depthTexture.generateMipmaps = false;
      rtOptions.depthTexture = depthTexture;
    }

    const primaryRenderTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, rtOptions);
    primaryRenderTarget.texture.name = 'PostProcessingPipeline.hdrDepthRT1';

    // Assemble HalfFloat linear-HDR + DepthTexture EffectComposer (normalize logical size before addPass)
    const composer = new EffectComposer(this.renderer, primaryRenderTarget);
    composer.renderTarget2.texture.name = 'PostProcessingPipeline.hdrDepthRT2';
    composer.setSize(width, height);

    // 1. Scene linear-HDR render pass (populates color + hardware 24-bit DepthTexture in one pass)
    const renderPass = new RenderPass(this.scene, this.camera);

    // 2. Selective HDR bloom pass (tight 0.94 day / 0.90 night threshold, warm halo, zero washout)
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(rtWidth, rtHeight),
      DAY_BLOOM_STRENGTH,
      DAY_BLOOM_RADIUS,
      DAY_BLOOM_THRESHOLD
    );
    const highPassUniforms = bloomPass.highPassUniforms as Record<
      string,
      THREE.IUniform<number> | undefined
    >;
    if (highPassUniforms['smoothWidth']) {
      highPassUniforms['smoothWidth'].value = BLOOM_SMOOTH_KNEE;
    }
    bloomPass.materialHighPassFilter.fragmentShader = SELECTIVE_BLOOM_HIGH_PASS_FRAGMENT_SHADER;
    bloomPass.materialHighPassFilter.needsUpdate = true;

    // 3. PS5 GTAO + Volumetric Sun-Shafts + CAS + Filmic Grading + Speed FX + Vignette pass
    const speedPass = new DepthAwareCinematicsPass(SpeedAndCinematicsShader);
    const uniforms = speedPass.uniforms as unknown as SpeedAndCinematicsUniforms;
    this.tDepth = uniforms.tDepth;
    this.uTime = uniforms.uTime;
    this.uAspect = uniforms.uAspect;
    this.uTexelSize = uniforms.uTexelSize;
    this.uCameraNear = uniforms.uCameraNear;
    this.uCameraFar = uniforms.uCameraFar;
    this.uTanHalfFov = uniforms.uTanHalfFov;
    this.uSpeedFactor = uniforms.uSpeedFactor;
    this.uDiveAmount = uniforms.uDiveAmount;
    this.uNightFactor = uniforms.uNightFactor;
    this.uVrComfort = uniforms.uVrComfort;
    this.uSunScreenPos = uniforms.uSunScreenPos;
    this.uSunIntensity = uniforms.uSunIntensity;
    this.uSunColor = uniforms.uSunColor;
    this.uAoStrength = uniforms.uAoStrength;
    this.uCasStrength = uniforms.uCasStrength;
    this.uGradeStrength = uniforms.uGradeStrength;

    this.uAspect.value = width / height;
    this.uAoStrength.value = DEFAULT_AO_STRENGTH;
    this.uCasStrength.value = DEFAULT_CAS_STRENGTH;
    this.uGradeStrength.value = DEFAULT_GRADE_STRENGTH;

    // 4. ACES Filmic tone mapping + sRGB OETF final pass
    const outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(speedPass);
    composer.addPass(outputPass);

    this.renderPass = renderPass;
    this.bloomPass = bloomPass;
    this.speedPass = speedPass;
    this.outputPass = outputPass;
    this.composer = composer;
    this.syncTexelSize(pixelRatio);
    return true;
  }

  private releasePipeline(): void {
    if (this.tDepth) {
      this.tDepth.value = null;
    }
    if (this.bloomPass) {
      this.bloomPass.materialHighPassFilter.dispose();
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.speedPass) {
      this.speedPass.dispose();
      this.speedPass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    this.renderPass = null;
    this.tDepth = null;
    this.uTime = null;
    this.uAspect = null;
    this.uTexelSize = null;
    this.uCameraNear = null;
    this.uCameraFar = null;
    this.uTanHalfFov = null;
    this.uSpeedFactor = null;
    this.uDiveAmount = null;
    this.uNightFactor = null;
    this.uVrComfort = null;
    this.uSunScreenPos = null;
    this.uSunIntensity = null;
    this.uSunColor = null;
    this.uAoStrength = null;
    this.uCasStrength = null;
    this.uGradeStrength = null;
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    this.camera = camera;
    if (this.renderPass) {
      this.renderPass.camera = camera;
    }
  }

  /**
   * Sets the projected 3D sun screen UV coordinates [0..1] (off-screen values allowed
   * for edge-streaming rays), intensity [0..2], and scatter tint color for real-time
   * Volumetric Manhattanhenge Sun-Shafts. If never called, the pipeline automatically
   * projects the active directional sun light from the scene.
   */
  setSunScreenPosition(
    screenX: number,
    screenY: number,
    intensity: number,
    color?: THREE.Color
  ): void {
    this.hasExternalSunPosition = true;
    const safeX = Number.isFinite(screenX) ? clampRange(screenX, -2.5, 3.5) : 0.5;
    const safeY = Number.isFinite(screenY) ? clampRange(screenY, -2.5, 3.5) : 0.5;
    const safeIntensity = Number.isFinite(intensity) ? clampRange(intensity, 0.0, 2.5) : 0.0;

    this.sunScreenPos.set(safeX, safeY);
    this.sunShaftIntensity = safeIntensity;
    if (color) {
      this.sunShaftColor.copy(color);
    }
  }

  resize(width: number, height: number): void {
    if (this.disposed) return;

    const safeWidth = Math.max(2, Math.floor(width));
    const safeHeight = Math.max(2, Math.floor(height));
    this.width = safeWidth;
    this.height = safeHeight;
    this.hasExplicitResize = true;

    if (this.renderer.xr?.isPresenting) return;

    const pixelRatio = this.renderer.getPixelRatio();
    if (!this.composer || !this.bloomPass || !this.uAspect) {
      this.lastPixelRatio = pixelRatio;
      return;
    }

    if (pixelRatio !== this.lastPixelRatio) {
      this.lastPixelRatio = pixelRatio;
      this.composer.setPixelRatio(pixelRatio);
    }

    this.composer.setSize(safeWidth, safeHeight);
    this.bloomPass.resolution.set(safeWidth * pixelRatio, safeHeight * pixelRatio);
    this.uAspect.value = safeWidth / safeHeight;
    this.syncTexelSize(pixelRatio);
  }

  setEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    this.enabled = next;
    if (!next) {
      this.initialized = false;
      this.releasePipeline();
    }
  }

  render(
    dt: number,
    speedMps: number,
    diveAmount: number,
    nightFactor: number,
    vrComfortVignette: number
  ): void {
    if (this.disposed) return;

    // CRITICAL: Bypass EffectComposer in active WebXR stereo sessions or when disabled
    // so VR renders directly at native stereo frame rate with zero stereo glitches.
    // Release any idle HalfFloat composer/bloom/depth targets immediately (~40 MB VRAM saved on Quest 3S).
    if (this.renderer.xr?.isPresenting || !this.enabled) {
      this.initialized = false;
      if (this.composer !== null) {
        this.releasePipeline();
      }
      this.renderer.render(this.scene, this.camera);
      return;
    }

    if (
      !this.ensurePipeline() ||
      !this.composer ||
      !this.bloomPass ||
      !this.uTime ||
      !this.uCameraNear ||
      !this.uCameraFar ||
      !this.uTanHalfFov ||
      !this.uSpeedFactor ||
      !this.uDiveAmount ||
      !this.uNightFactor ||
      !this.uVrComfort ||
      !this.uSunScreenPos ||
      !this.uSunIntensity ||
      !this.uSunColor
    ) {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    const safeDt = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.1) : 0.016;
    const safeSpeed = sanitizePositive(speedMps);
    const targetDive = clamp01(diveAmount);
    const targetNight = clamp01(nightFactor);
    const targetVrComfort = clamp01(vrComfortVignette);

    // Smoothstep speed ramp strictly above 32 m/s (0.0 below/at 32 m/s)
    const rawSpeed = clamp01((safeSpeed - SPEED_FX_THRESHOLD_MPS) / SPEED_FX_RANGE_MPS);
    const targetSpeedFactor = rawSpeed * rawSpeed * (3.0 - 2.0 * rawSpeed);

    if (!this.initialized) {
      this.smoothedSpeed = targetSpeedFactor;
      this.smoothedDive = targetDive;
      this.smoothedNight = targetNight;
      this.smoothedVrComfort = targetVrComfort;
      this.initialized = true;
    } else if (safeDt > 0) {
      const speedRate = targetSpeedFactor > this.smoothedSpeed ? 8.5 : 10.5;
      this.smoothedSpeed +=
        (targetSpeedFactor - this.smoothedSpeed) * (1.0 - Math.exp(-safeDt * speedRate));
      if (targetSpeedFactor === 0 && this.smoothedSpeed < 0.0008) {
        this.smoothedSpeed = 0;
      }

      const diveAlpha = 1.0 - Math.exp(-safeDt * 8.0);
      this.smoothedDive += (targetDive - this.smoothedDive) * diveAlpha;
      if (targetDive === 0 && this.smoothedDive < 0.0008) {
        this.smoothedDive = 0;
      }

      const nightAlpha = 1.0 - Math.exp(-safeDt * 5.0);
      this.smoothedNight += (targetNight - this.smoothedNight) * nightAlpha;

      // VR comfort tunnel closes immediately to prevent discomfort and relaxes smoothly
      const vrRate = targetVrComfort > this.smoothedVrComfort ? 28.0 : 12.0;
      this.smoothedVrComfort +=
        (targetVrComfort - this.smoothedVrComfort) * (1.0 - Math.exp(-safeDt * vrRate));
      if (targetVrComfort === 0 && this.smoothedVrComfort < 0.0005) {
        this.smoothedVrComfort = 0;
      }
    }

    // Advance bounded shader clock for radial wind-streak motion
    this.elapsedTime = (this.elapsedTime + safeDt) % 3600.0;

    // Dynamically tune selective HDR bloom: tight 0.94 day threshold + subtle warm optical halo,
    // transitioning smoothly into neutral-hue Times Square neon glow at night
    const night = this.smoothedNight;
    const nightBloomMix = night * night;
    this.bloomPass.threshold =
      DAY_BLOOM_THRESHOLD + (NIGHT_BLOOM_THRESHOLD - DAY_BLOOM_THRESHOLD) * nightBloomMix;
    this.bloomPass.strength = Math.min(
      NIGHT_BLOOM_STRENGTH,
      DAY_BLOOM_STRENGTH + (NIGHT_BLOOM_STRENGTH - DAY_BLOOM_STRENGTH) * nightBloomMix
    );
    this.bloomPass.radius = Math.min(
      NIGHT_BLOOM_RADIUS,
      DAY_BLOOM_RADIUS + (NIGHT_BLOOM_RADIUS - DAY_BLOOM_RADIUS) * nightBloomMix
    );

    const bloomTints = this.bloomPass.bloomTintColors;
    const tintCount = Math.min(bloomTints.length, DAY_BLOOM_MIP_TINTS.length);
    for (let i = 0; i < tintCount; i++) {
      const dayTint = DAY_BLOOM_MIP_TINTS[i];
      bloomTints[i].set(
        dayTint[0] + (1.0 - dayTint[0]) * nightBloomMix,
        dayTint[1] + (1.0 - dayTint[1]) * nightBloomMix,
        dayTint[2] + (1.0 - dayTint[2]) * nightBloomMix
      );
    }

    // Auto-project scene sun into screen UV space if caller hasn't explicitly set sun position
    if (!this.hasExternalSunPosition) {
      this.updateAutoSunProjection(night);
    }

    // Sync active PerspectiveCamera frustum parameters for exact GTAO view-space reconstruction
    const camNear =
      Number.isFinite(this.camera.near) && this.camera.near > 0.001 ? this.camera.near : 0.15;
    const camFar =
      Number.isFinite(this.camera.far) && this.camera.far > camNear + 1.0
        ? this.camera.far
        : 36000.0;
    const camFov = Number.isFinite(this.camera.fov)
      ? clampRange(this.camera.fov, 15.0, 150.0)
      : 64.0;
    const camAspect =
      Number.isFinite(this.camera.aspect) && this.camera.aspect > 0.05
        ? this.camera.aspect
        : this.width / Math.max(1, this.height);
    const tanHalfFovY = Math.tan((camFov * Math.PI) / 360.0);

    // Sync SpeedAndCinematicsShader uniforms (zero allocations)
    this.uTime.value = this.elapsedTime;
    this.uCameraNear.value = camNear;
    this.uCameraFar.value = camFar;
    this.uTanHalfFov.value.set(tanHalfFovY * camAspect, tanHalfFovY);
    this.uSpeedFactor.value = this.smoothedSpeed;
    this.uDiveAmount.value = this.smoothedDive;
    this.uNightFactor.value = night;
    this.uVrComfort.value = this.smoothedVrComfort;
    this.uSunScreenPos.value.copy(this.sunScreenPos);
    this.uSunIntensity.value = this.sunShaftIntensity;
    this.uSunColor.value.copy(this.sunShaftColor);

    this.composer.render(safeDt);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.cachedSunLight = null;
    this.releasePipeline();
  }
}
