import * as THREE from 'three';

export type QualityTier = 'auto' | 'quest3s-mobile' | 'pc-balanced' | 'pc-ultra';

export interface ResolvedPerformanceProfile {
  tier: Exclude<QualityTier, 'auto'>;
  isQuestOrMobile: boolean;
  pixelRatioMax: number;
  xrFoveation: number; // 0..1 (1.0 = max Quest hardware Fixed Foveated Rendering)
  xrFramebufferScale: number;
  shadowMapSize: number;
  shadowExtent: number;
  shadowsEnabled: boolean;
  tileLoadRadius: number; // in 512m tiles (1 = 3x3 ~750m, 2 = 5x5 ~1250m)
  tileUnloadRadius: number;
  maxTileBuildsPerFrame: number;
  skylineDetailCutoutM: number;
  maxTrees: number;
  maxWaterTowers: number;
  maxHvac: number;
  maxStreetlamps: number;
  maxVehicles: number;
  maxPedestrians: number;
  maxRainParticles: number;
  maxSteamPlumes: number;
  enablePostProcessing: boolean;
  enableFullInteriorParallax: boolean;
  landmarkDrawDistanceM: number;
  targetFps: number;
}

export function detectQuestOrMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /OculusBrowser|Quest|Android|Mobile|iPhone|iPad/i.test(ua);
}

export function resolvePerformanceProfile(
  requested: QualityTier,
  isXrPresenting: boolean
): ResolvedPerformanceProfile {
  const mobile = detectQuestOrMobile();
  let effective: Exclude<QualityTier, 'auto'>;

  if (requested === 'auto') {
    if (mobile) {
      effective = 'quest3s-mobile';
    } else if (isXrPresenting) {
      // PCVR on GTX 1650 benefits from lean stereo budget
      effective = 'quest3s-mobile';
    } else {
      effective = 'pc-balanced';
    }
  } else {
    effective = requested;
  }

  if (effective === 'quest3s-mobile') {
    return {
      tier: 'quest3s-mobile',
      isQuestOrMobile: mobile,
      pixelRatioMax: 1.25,
      xrFoveation: 1.0,
      xrFramebufferScale: mobile ? 0.88 : 0.92,
      shadowMapSize: 1024,
      shadowExtent: 150,
      shadowsEnabled: false, // Eliminates dual-eye dynamic shadow pass on standalone mobile VR (~50% draw-call & triangle reduction while ambient/hemisphere/baked AO lighting stays crisp)
      tileLoadRadius: 1,
      tileUnloadRadius: 2,
      maxTileBuildsPerFrame: 1,
      skylineDetailCutoutM: 480,
      maxTrees: 1600,
      maxWaterTowers: 200,
      maxHvac: 280,
      maxStreetlamps: 320,
      maxVehicles: 72,
      maxPedestrians: 48,
      maxRainParticles: 650,
      maxSteamPlumes: 8,
      enablePostProcessing: false,
      enableFullInteriorParallax: false,
      landmarkDrawDistanceM: 3200, // Nearby hero landmarks render high-poly GLBs; SkylineHorizon seamlessly covers the rest of 20km Manhattan
      targetFps: 72,
    };
  }

  if (effective === 'pc-ultra') {
    return {
      tier: 'pc-ultra',
      isQuestOrMobile: false,
      pixelRatioMax: 2.0,
      xrFoveation: 0.75,
      xrFramebufferScale: 1.0,
      shadowMapSize: 2048,
      shadowExtent: 280,
      shadowsEnabled: true,
      tileLoadRadius: 2,
      tileUnloadRadius: 3,
      maxTileBuildsPerFrame: 2,
      skylineDetailCutoutM: 920,
      maxTrees: 14000,
      maxWaterTowers: 1400,
      maxHvac: 2200,
      maxStreetlamps: 2200,
      maxVehicles: 300,
      maxPedestrians: 280,
      maxRainParticles: 2400,
      maxSteamPlumes: 24,
      enablePostProcessing: true,
      enableFullInteriorParallax: true,
      landmarkDrawDistanceM: 18000,
      targetFps: 60,
    };
  }

  // pc-balanced (tuned for buttery-smooth 60 FPS on NVIDIA GeForce GTX 1650!)
  return {
    tier: 'pc-balanced',
    isQuestOrMobile: false,
    pixelRatioMax: 1.5,
    xrFoveation: 0.85,
    xrFramebufferScale: 0.95,
    shadowMapSize: 2048,
    shadowExtent: 230,
    shadowsEnabled: true,
    tileLoadRadius: 2,
    tileUnloadRadius: 3,
    maxTileBuildsPerFrame: 2,
    skylineDetailCutoutM: 880,
    maxTrees: 9000,
    maxWaterTowers: 900,
    maxHvac: 1500,
    maxStreetlamps: 1500,
    maxVehicles: 220,
    maxPedestrians: 180,
    maxRainParticles: 1600,
    maxSteamPlumes: 18,
    enablePostProcessing: true,
    enableFullInteriorParallax: true,
    landmarkDrawDistanceM: 16000,
    targetFps: 60,
  };
}

interface XrHapticActuatorLike {
  pulse?: (val: number, dur: number) => Promise<boolean> | void;
}

interface XrVibrationActuatorLike {
  playEffect?: (
    type: string,
    params: {
      startDelay?: number;
      duration: number;
      strongMagnitude: number;
      weakMagnitude: number;
    }
  ) => Promise<string> | void;
}

type XrGamepadHaptics = Omit<Gamepad, 'vibrationActuator'> & {
  hapticActuators?: ReadonlyArray<XrHapticActuatorLike>;
  vibrationActuator?: XrVibrationActuatorLike | null;
};

/**
 * Trigger WebXR controller haptics cleanly on Meta Quest 3S Touch Plus & PCVR controllers.
 */
export function pulseXrHaptics(
  renderer: THREE.WebGLRenderer,
  side: 'left' | 'right' | 'both',
  intensity: number,
  durationMs: number
): void {
  if (!Number.isFinite(intensity) || !Number.isFinite(durationMs) || durationMs <= 0) return;
  const session = renderer.xr?.getSession?.();
  if (!session) return;
  const clampedInt = Math.max(0, Math.min(1, intensity));
  if (clampedInt <= 0) return;
  for (const src of session.inputSources) {
    if (side !== 'both' && src.handedness !== side) continue;
    const gp = src.gamepad as XrGamepadHaptics | null | undefined;
    if (!gp) continue;

    const actuator = gp.hapticActuators?.[0];
    if (actuator && typeof actuator.pulse === 'function') {
      try {
        const res = actuator.pulse(clampedInt, durationMs);
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
        continue;
      } catch {
        // Fall through to vibrationActuator fallback or ignore browser-specific rejections
      }
    }

    const vib = gp.vibrationActuator;
    if (vib && typeof vib.playEffect === 'function') {
      try {
        const res = vib.playEffect('dual-rumble', {
          duration: durationMs,
          strongMagnitude: clampedInt,
          weakMagnitude: clampedInt * 0.6,
        });
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore browser-specific haptics rejections
      }
    }
  }
}

/**
 * Applies Quest 3S / WebXR foveation & framebuffer scale safely to renderer.
 */
export function applyRendererProfile(
  renderer: THREE.WebGLRenderer,
  profile: ResolvedPerformanceProfile
): void {
  const isPresenting = Boolean(renderer.xr?.isPresenting);

  // NEVER call renderer.setPixelRatio while WebXR is presenting (Three.js disallows
  // mutating drawing buffer size/pixelRatio during an active XR session).
  if (!isPresenting) {
    const dpr =
      typeof window !== 'undefined' &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    renderer.setPixelRatio(Math.min(dpr, profile.pixelRatioMax));
  }

  // Intentionally do NOT toggle renderer.shadowMap.enabled here: flipping it invalidates
  // USE_SHADOWMAP across every material shader and causes a ~20s D3D11 recompilation freeze.
  // SkyAndAtmosphere.setShadowBudget() toggles sunLight.castShadow cleanly with 0ms stall.

  if (renderer.xr) {
    try {
      if (typeof renderer.xr.setFoveation === 'function') {
        renderer.xr.setFoveation(profile.xrFoveation);
      }
    } catch {
      // Older browsers without foveation support
    }
    if (!isPresenting) {
      try {
        if (typeof renderer.xr.setFramebufferScaleFactor === 'function') {
          renderer.xr.setFramebufferScaleFactor(profile.xrFramebufferScale);
        }
      } catch {
        // Ignore if not supported before session start
      }
    }
  }
}
