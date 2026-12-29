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

/** Selective HDR bloom calibration (crisp daytime highlights vs. controlled Times Square neon glow). */
const DAY_BLOOM_THRESHOLD = 0.98;
const NIGHT_BLOOM_THRESHOLD = 0.92;
const DAY_BLOOM_STRENGTH = 0.18;
const NIGHT_BLOOM_STRENGTH = 0.42;
const DAY_BLOOM_RADIUS = 0.36;
const NIGHT_BLOOM_RADIUS = 0.45;
const BLOOM_SMOOTH_KNEE = 0.14;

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
    soft = (soft * soft) / (4.0 * knee);
    float contribution = max(brightness - luminosityThreshold, soft);

    if (contribution <= 0.0001 || brightness <= 0.0001) {
      gl_FragColor = vec4(defaultColor.rgb, defaultOpacity);
      return;
    }

    // Soft highlight ceiling preserves hue saturation and stops HDR specular spikes from whiteout
    float compressed = contribution / (1.0 + contribution * 0.28);
    vec3 bloomColor = rgb * (compressed / brightness);

    gl_FragColor = vec4(bloomColor, texel.a);
  }
`;

export interface SpeedAndCinematicsUniforms {
  tDiffuse: THREE.IUniform<THREE.Texture | null>;
  uTime: THREE.IUniform<number>;
  uAspect: THREE.IUniform<number>;
  uSpeedFactor: THREE.IUniform<number>;
  uDiveAmount: THREE.IUniform<number>;
  uNightFactor: THREE.IUniform<number>;
  uVrComfort: THREE.IUniform<number>;
}

/**
 * Linear-HDR cinematic post-processing shader applied prior to ACES Filmic OutputPass:
 * - Subtle edge radial blur, ultra-subtle edge chromatic aberration, and procedural
 *   radial wind-streak speed lines ONLY when swinging/diving above 32 m/s.
 * - Gentle 35mm filmic lens vignette that keeps Manhattan daylight crisp.
 * - Aspect-corrected circular VR Comfort Tunneling Vignette driven by uVrComfort (0..1).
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
    uTime: { value: 0.0 },
    uAspect: { value: 16.0 / 9.0 },
    uSpeedFactor: { value: 0.0 },
    uDiveAmount: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uVrComfort: { value: 0.0 },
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
    uniform float uTime;
    uniform float uAspect;
    uniform float uSpeedFactor;
    uniform float uDiveAmount;
    uniform float uNightFactor;
    uniform float uVrComfort;

    float hash11(float p) {
      p = fract(p * 0.1031);
      p *= p + 33.33;
      p *= p + p;
      return fract(p);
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
      if (activeRay <= 0.001) {
        return 0.0;
      }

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
      return activeRay * angularProfile * radialProfile * pulse;
    }

    void main() {
      vec2 centered = vUv - 0.5;
      // Aspect-corrected coordinates for true circular radial geometry
      vec2 circ = vec2(centered.x * uAspect, centered.y);
      // Screen-fitted distance: 0 at center, 1.0 at edge midpoints, ~1.414 at corners
      float uvDist = length(centered) * 2.0;

      vec4 baseTexel = texture2D(tDiffuse, vUv);
      vec3 color = baseTexel.rgb;

      // 1. High-speed FX (strictly bypassed when speedMps <= 32 m/s -> single tap fast path)
      if (uSpeedFactor > 0.001) {
        float velocityBoost = uSpeedFactor * (1.0 + 0.35 * uDiveAmount);
        float speedEdge = smoothstep(0.34, 1.25, uvDist);

        if (speedEdge > 0.001) {
          // Interleaved Gradient Noise jitter eliminates radial tap stepping cleanly
          float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

          // 6-tap subtle edge radial blur streaming along motion direction from center
          vec2 blurStep = centered * (0.022 * velocityBoost * speedEdge) * 0.2;
          vec3 accum = color * 1.25;
          float weightSum = 1.25;

          for (int i = 1; i <= 5; i++) {
            float fi = float(i) - 0.5 + ign * 0.65;
            float w = 1.0 - float(i) * 0.14;
            vec2 sampleUv = clamp(vUv - blurStep * fi, vec2(0.001), vec2(0.999));
            accum += texture2D(tDiffuse, sampleUv).rgb * w;
            weightSum += w;
          }
          color = accum / weightSum;

          // Ultra-subtle radial chromatic aberration confined strictly to outer corners
          float caMask = speedEdge * speedEdge;
          float caAmount = 0.0036 * velocityBoost * caMask;
          if (caAmount > 0.0001) {
            vec2 caOffset = centered * caAmount;
            float rSample = texture2D(tDiffuse, clamp(vUv + caOffset, vec2(0.001), vec2(0.999))).r;
            float bSample = texture2D(tDiffuse, clamp(vUv - caOffset, vec2(0.001), vec2(0.999))).b;
            color.r = mix(color.r, rSample, 0.55);
            color.b = mix(color.b, bSample, 0.55);
          }
        }

        // Subtle procedural radial wind-streak speed lines around outer periphery
        float lineStart = mix(0.58, 0.44, uDiveAmount);
        float lineMask = smoothstep(lineStart, 1.35, uvDist);
        if (lineMask > 0.001) {
          float angleNorm = atan(circ.y, circ.x) * 0.15915494309 + 0.5;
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

      // 2. Subtle optical 35mm filmic vignette (calibrated in linear HDR space)
      float filmicFalloff = smoothstep(0.55, 1.55, uvDist);
      float filmicStrength = 0.22 + 0.08 * uNightFactor + 0.10 * uDiveAmount * uSpeedFactor;
      float filmicVignette = 1.0 - filmicFalloff * filmicFalloff * filmicStrength;
      color *= filmicVignette;

      // 3. Smooth circular VR Comfort Tunneling Vignette (diagonal-normalized true circle:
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

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function sanitizePositive(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value;
}

export class PostProcessingPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  // Lazily allocated HalfFloat HDR EffectComposer + passes (null when disabled / in XR to save ~40 MB VRAM)
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private speedPass: ShaderPass | null = null;
  private outputPass: OutputPass | null = null;

  // Cached typed uniform handles (zero per-frame allocations or string lookups)
  private uTime: THREE.IUniform<number> | null = null;
  private uAspect: THREE.IUniform<number> | null = null;
  private uSpeedFactor: THREE.IUniform<number> | null = null;
  private uDiveAmount: THREE.IUniform<number> | null = null;
  private uNightFactor: THREE.IUniform<number> | null = null;
  private uVrComfort: THREE.IUniform<number> | null = null;

  private readonly _tmpSize = new THREE.Vector2();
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

    // 1. Scene linear-HDR render pass
    const renderPass = new RenderPass(this.scene, this.camera);

    // 2. Selective HDR bloom pass (0.98 day / 0.92 night threshold, soft-knee firefly clamping)
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width * pixelRatio, height * pixelRatio),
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

    // 3. Speed FX, filmic vignette, and circular VR comfort tunneling vignette pass
    const speedPass = new ShaderPass(SpeedAndCinematicsShader);
    const uniforms = speedPass.uniforms as unknown as SpeedAndCinematicsUniforms;
    this.uTime = uniforms.uTime;
    this.uAspect = uniforms.uAspect;
    this.uSpeedFactor = uniforms.uSpeedFactor;
    this.uDiveAmount = uniforms.uDiveAmount;
    this.uNightFactor = uniforms.uNightFactor;
    this.uVrComfort = uniforms.uVrComfort;
    this.uAspect.value = width / height;

    // 4. ACES Filmic tone mapping + sRGB OETF final pass
    const outputPass = new OutputPass();

    // Assemble HalfFloat linear-HDR EffectComposer pipeline
    const composer = new EffectComposer(this.renderer);
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(speedPass);
    composer.addPass(outputPass);
    composer.setSize(width, height);

    this.renderPass = renderPass;
    this.bloomPass = bloomPass;
    this.speedPass = speedPass;
    this.outputPass = outputPass;
    this.composer = composer;
    return true;
  }

  private releasePipeline(): void {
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
    this.uTime = null;
    this.uAspect = null;
    this.uSpeedFactor = null;
    this.uDiveAmount = null;
    this.uNightFactor = null;
    this.uVrComfort = null;
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    this.camera = camera;
    if (this.renderPass) {
      this.renderPass.camera = camera;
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
    // Release any idle HalfFloat composer/bloom targets immediately (~40 MB VRAM saved on Quest 3S).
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
      !this.uSpeedFactor ||
      !this.uDiveAmount ||
      !this.uNightFactor ||
      !this.uVrComfort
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

    // Dynamically tune selective HDR bloom: crisp daylight highlights, controlled night neon
    // Use quadratic night ramp so dawn/golden-hour sunlight on bright steel never triggers night glare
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

    // Sync SpeedAndCinematicsShader uniforms (zero allocations)
    this.uTime.value = this.elapsedTime;
    this.uSpeedFactor.value = this.smoothedSpeed;
    this.uDiveAmount.value = this.smoothedDive;
    this.uNightFactor.value = night;
    this.uVrComfort.value = this.smoothedVrComfort;

    this.composer.render(safeDt);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.releasePipeline();
  }
}
