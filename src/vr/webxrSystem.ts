import * as THREE from 'three';
import type { CameraMode, HandSide, InputSnapshot, SpatialWorldQuery } from '../types';
import type { WebAnchorFinder } from '../physics/webAnchorFinder';
import { detectQuestOrMobile } from '../rendering/performanceProfile';

// ---------------------------------------------------------------------------
// Constants & Tuning
// ---------------------------------------------------------------------------

const VR_MAX_AIM_DIST = 190.0; // Matches WebAnchorFinder DEFAULT_VR_MAX_DIST_M
const VR_UNLOCKED_BEAM_LEN = 22.0;

const SNAP_TURN_ANGLE_RAD = Math.PI / 6; // exact 30 degrees
const SNAP_TURN_TRIGGER = 0.58;
const SNAP_TURN_RESET = 0.28;
const SNAP_TURN_REPEAT_SEC = 0.34;
const SMOOTH_TURN_RAD_PER_SEC = 2.25;
const SMOOTH_TURN_MAX_STEP_RAD = 0.20; // stays below CameraSystem's 0.22 rad instant-snap threshold
const STICK_DEADZONE = 0.15;

const TRIGGER_PRESS_THRESHOLD = 0.45;
const TRIGGER_RELEASE_THRESHOLD = 0.28;
const GRIP_PRESS_THRESHOLD = 0.45;
const GRIP_RELEASE_THRESHOLD = 0.28;
const DUAL_SLINGSHOT_CHORD_SEC = 0.16;
const MAX_PHYSICAL_HAND_SPEED = 18.0;

// Quest 3S Touch Plus B / Y (buttons[5]) tap-vs-hold thresholds:
// Quick tap while holding forward = Web-Zip; hold or neutral stick = Toggle Web-Wings Glide
const VR_SECONDARY_WEB_ZIP_FORWARD_MIN = 0.45;
const VR_SECONDARY_QUICK_TAP_SEC = 0.22;

// Desktop VR Simulator ergonomic forearm offsets (clean AAA VR canyon framing)
const DESKTOP_SIM_HAND_X = 0.245;
const DESKTOP_SIM_HAND_Y = -0.26;
const DESKTOP_SIM_HAND_Z = -0.34;
const DESKTOP_SIM_AIM_OFFSET_X = 0.115;
const DESKTOP_SIM_AIM_OFFSET_Y = 0.065;

// VR Comfort Tunneling Vignette tuning (gentle peripheral rim; keeps Manhattan canyon clear)
const VR_COMFORT_SPEED_START_MPS = 28.0; // Ramps smoothly starting above 28 m/s (~101 km/h)
const VR_COMFORT_SPEED_FULL_MPS = 66.0;  // Full speed contribution at dive/slingshot (~238 km/h)
const VR_COMFORT_MAX_AMOUNT = 0.52;      // Clean upper cap to prevent cramped keyhole darkening

const UNIT_Z = new THREE.Vector3(0, 0, 1);
const NEG_UNIT_Z = new THREE.Vector3(0, 0, -1);

// ---------------------------------------------------------------------------
// Internal Types
// ---------------------------------------------------------------------------

interface HeroVrTextureSet {
  redWebAlbedo: THREE.DataTexture;
  redWebNormal: THREE.DataTexture;
  redWebRoughness: THREE.DataTexture;
  navyTechAlbedo: THREE.DataTexture;
  navyTechNormal: THREE.DataTexture;
  navyTechRoughness: THREE.DataTexture;
  carbonAlbedo: THREE.DataTexture;
  carbonNormal: THREE.DataTexture;
  carbonRoughness: THREE.DataTexture;
  gunmetalAlbedo: THREE.DataTexture;
  gunmetalNormal: THREE.DataTexture;
  gunmetalRoughness: THREE.DataTexture;
  all: THREE.DataTexture[];
}

interface HeroVrSharedMaterials {
  redWeb: THREE.MeshStandardMaterial;
  navyTech: THREE.MeshStandardMaterial;
  carbonGrip: THREE.MeshStandardMaterial;
  gunmetal: THREE.MeshStandardMaterial;
  pearlArmor: THREE.MeshStandardMaterial;
  all: THREE.Material[];
}

interface ArticulatedFinger {
  proximal: THREE.Group;
  distal: THREE.Group;
  baseProxPitch: number;
  baseProxYaw: number;
  baseDistPitch: number;
}

interface HeroHandVisualRig {
  side: HandSide;
  root: THREE.Group;
  recoilGroup: THREE.Group;
  nozzleAnchor: THREE.Object3D;
  ledMaterial: THREE.MeshStandardMaterial;
  muzzleGlowMaterial: THREE.MeshBasicMaterial;
  fingers: {
    thumb: ArticulatedFinger;
    index: ArticulatedFinger;
    middle: ArticulatedFinger;
    ring: ArticulatedFinger;
    pinky: ArticulatedFinger;
  };
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
}

interface BeamShaderUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  uLocked: THREE.IUniform<number>;
  uColorCore: THREE.IUniform<THREE.Color>;
  uColorEdge: THREE.IUniform<THREE.Color>;
}

interface HaloShaderUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  uColorA: THREE.IUniform<THREE.Color>;
  uColorB: THREE.IUniform<THREE.Color>;
}

interface StereoVignetteUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uAmount: THREE.IUniform<number>;
}

interface HeroAimVisualRig {
  beamMesh: THREE.Mesh;
  beamMaterial: THREE.ShaderMaterial;
  beamUniforms: BeamShaderUniforms;
  targetRoot: THREE.Group;
  outerRing: THREE.Mesh;
  innerRing: THREE.Mesh;
  diamondCore: THREE.Mesh;
  haloMesh: THREE.Mesh;
  outerMat: THREE.MeshBasicMaterial;
  innerMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  haloMat: THREE.ShaderMaterial;
  haloUniforms: HaloShaderUniforms;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
}

interface HandRuntimeState {
  side: HandSide;
  controllerIndex: number; // 0 or 1
  connected: boolean;
  inputSource: XRInputSource | null;
  // Event-driven XR select / squeeze flags (works for controllers + hand-tracking pinch)
  xrSelectEventHeld: boolean;
  xrSqueezeEventHeld: boolean;
  // Combined swing / trigger / grip state (with independent hysteresis)
  swingHeld: boolean;
  prevSwingHeld: boolean;
  triggerHeld: boolean;
  prevTriggerHeld: boolean;
  gripHeld: boolean;
  prevGripHeld: boolean;
  triggerPressTimestamp: number;
  // Aim lock state
  locked: boolean;
  prevLocked: boolean;
  lockedBuildingId: number;
  hitDistance: number;
  anchorPos: THREE.Vector3;
  anchorNormal: THREE.Vector3;
  // World-space output vectors (exposed via InputSnapshot without allocation)
  aimOrigin: THREE.Vector3;
  aimDir: THREE.Vector3;
  handVelocity: THREE.Vector3;
  // Previous rig-local position for physical velocity calculation
  hasPrevLocalPos: boolean;
  prevLocalPos: THREE.Vector3;
  // Procedural animation state
  thwipBlend: number;
  recoilOffset: number;
  recoilVel: number;
  lockFlash: number;
  simSwayX: number;
  simSwayY: number;
}

// ---------------------------------------------------------------------------
// Math & Utility Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (Math.abs(e1 - e0) < 1e-8) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function gauss(x: number, mu: number, sigma: number): number {
  const d = (x - mu) / Math.max(sigma, 1e-6);
  return Math.exp(-0.5 * d * d);
}

function angleDiff(a: number, b: number): number {
  let d = (a - b + Math.PI) % (2 * Math.PI);
  if (d < 0) d += 2 * Math.PI;
  return d - Math.PI;
}

function applyRadialDeadzone(
  rawX: number,
  rawY: number,
  deadzone: number,
  out: THREE.Vector2
): THREE.Vector2 {
  const mag = Math.hypot(rawX, rawY);
  if (!Number.isFinite(mag) || mag <= deadzone) {
    out.set(0, 0);
    return out;
  }
  const rescaled = clamp((mag - deadzone) / (1 - deadzone), 0, 1);
  const scale = rescaled / mag;
  out.set(rawX * scale, rawY * scale);
  return out;
}

interface XrHapticActuatorLike {
  pulse?: (value: number, duration: number) => Promise<boolean> | void;
}

interface DualRumbleActuatorLike {
  playEffect?: (
    type: string,
    params: {
      startDelay: number;
      duration: number;
      weakMagnitude: number;
      strongMagnitude: number;
    }
  ) => Promise<string> | void;
}

type XrGamepadWithHaptics = Gamepad & {
  hapticActuators?: ReadonlyArray<XrHapticActuatorLike>;
  vibrationActuator?: DualRumbleActuatorLike | null;
};

const noop = (): void => {};

const REUSABLE_RUMBLE_PARAMS = {
  startDelay: 0,
  duration: 20,
  weakMagnitude: 0.3,
  strongMagnitude: 0.3,
};

function isXrButtonPressed(gp: Gamepad | null | undefined, index: number): boolean {
  if (!gp || !gp.buttons || index >= gp.buttons.length) return false;
  const btn = gp.buttons[index];
  if (!btn) return false;
  return Boolean(btn.pressed) || (Number.isFinite(btn.value) && btn.value >= 0.5);
}

function pulseGamepadHaptics(
  source: XRInputSource | null,
  intensity: number,
  durationMs: number
): void {
  if (!Number.isFinite(intensity) || !Number.isFinite(durationMs) || durationMs <= 0) return;
  const gp = source?.gamepad as XrGamepadWithHaptics | null | undefined;
  if (!gp) return;

  const clampedIntensity = clamp(intensity, 0, 1);
  if (clampedIntensity <= 0) return;
  const clampedDuration = Math.max(5, durationMs);

  const actuators = gp.hapticActuators;
  if (actuators && actuators.length > 0) {
    const actuator = actuators[0];
    if (actuator && typeof actuator.pulse === 'function') {
      try {
        const res = actuator.pulse(clampedIntensity, clampedDuration);
        if (res && typeof res.catch === 'function') {
          res.catch(noop);
        }
        return;
      } catch {
        // Ignore hardware/browser haptics permission failures
      }
    }
  }

  const vib = gp.vibrationActuator;
  if (vib && typeof vib.playEffect === 'function') {
    REUSABLE_RUMBLE_PARAMS.duration = clampedDuration;
    REUSABLE_RUMBLE_PARAMS.weakMagnitude = clampedIntensity * 0.6;
    REUSABLE_RUMBLE_PARAMS.strongMagnitude = clampedIntensity;
    try {
      const res = vib.playEffect('dual-rumble', REUSABLE_RUMBLE_PARAMS);
      if (res && typeof res.catch === 'function') {
        res.catch(noop);
      }
    } catch {
      // Ignore hardware/browser haptics permission failures
    }
  }
}

// ---------------------------------------------------------------------------
// Procedural Film-Reference PBR Suit Textures (matching hero_spider.glb)
// ---------------------------------------------------------------------------

function buildNormalDataTexture(
  height: Float32Array,
  size: number,
  strength: number
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const dx = (height[rowOff + xp] - height[rowOff + xm]) * strength;
      const dy = (height[yp * size + x] - height[ym * size + x]) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;
      const idx = (rowOff + x) * 4;
      data[idx] = Math.round(clamp(nx * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(ny * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(nz * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function makeRgbaTexture(
  data: Uint8Array,
  size: number,
  colorSpace: THREE.ColorSpace
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createHeroSuitPBRTextures(): HeroVrTextureSet {
  const all: THREE.DataTexture[] = [];

  // 1. Hero Crimson Micro-Hex Ballistic Weave + Raised Dark Metallic Webbing Lattice (256x256)
  const sRed = 256;
  const redAlb = new Uint8Array(sRed * sRed * 4);
  const redRgh = new Uint8Array(sRed * sRed * 4);
  const redH = new Float32Array(sRed * sRed);
  for (let y = 0; y < sRed; y++) {
    const v = y / sRed;
    const webV = Math.abs(((v * 10.0) % 1.0) - 0.5) < 0.042 ? 1.0 : 0.0;
    for (let x = 0; x < sRed; x++) {
      const u = x / sRed;
      const hex = Math.abs(Math.sin(u * 48.0 * Math.PI) * Math.sin(v * 48.0 * Math.PI));
      const webU = Math.abs(((u * 8.0) % 1.0) - 0.5) < 0.046 ? 1.0 : 0.0;
      const web = webU > webV ? webU : webV;
      const shade = 0.85 + 0.19 * hex;

      // sRGB crimson base (#c41e28) vs dark graphite raised web (#181a21)
      const r = (0.79 * shade * (1.0 - web) + 0.095 * web) * 255;
      const g = (0.105 * shade * (1.0 - web) + 0.102 * web) * 255;
      const b = (0.145 * shade * (1.0 - web) + 0.128 * web) * 255;

      const idx = y * sRed + x;
      const o = idx * 4;
      redAlb[o] = Math.round(clamp(r, 0, 255));
      redAlb[o + 1] = Math.round(clamp(g, 0, 255));
      redAlb[o + 2] = Math.round(clamp(b, 0, 255));
      redAlb[o + 3] = 255;

      redH[idx] = hex * 0.28 + web * 0.88;
      const rghVal = Math.round(clamp(0.42 * (1.0 - web) + 0.18 * web + 0.07 * hex, 0.12, 0.72) * 255);
      redRgh[o] = rghVal;
      redRgh[o + 1] = rghVal;
      redRgh[o + 2] = rghVal;
      redRgh[o + 3] = 255;
    }
  }
  const redWebAlbedo = makeRgbaTexture(redAlb, sRed, THREE.SRGBColorSpace);
  const redWebNormal = buildNormalDataTexture(redH, sRed, 2.6);
  const redWebRoughness = makeRgbaTexture(redRgh, sRed, THREE.NoColorSpace);
  all.push(redWebAlbedo, redWebNormal, redWebRoughness);

  // 2. Hero Tactical Matte Navy Ripstop Ballistic Weave (256x256)
  const sNavy = 256;
  const navyAlb = new Uint8Array(sNavy * sNavy * 4);
  const navyRgh = new Uint8Array(sNavy * sNavy * 4);
  const navyH = new Float32Array(sNavy * sNavy);
  for (let y = 0; y < sNavy; y++) {
    const v = y / sNavy;
    const seamV = Math.abs(((v * 4.0) % 1.0) - 0.5) < 0.022 ? 1.0 : 0.0;
    for (let x = 0; x < sNavy; x++) {
      const u = x / sNavy;
      const weave = 0.5 + 0.5 * Math.sin(u * 64.0 * Math.PI) * Math.cos(v * 64.0 * Math.PI);
      const seamU = Math.abs(((u * 4.0) % 1.0) - 0.5) < 0.022 ? 1.0 : 0.0;
      const seam = seamU > seamV ? seamU : seamV;
      const shade = 0.84 + 0.2 * weave - 0.2 * seam;

      const idx = y * sNavy + x;
      const o = idx * 4;
      navyAlb[o] = Math.round(clamp(0.115 * shade * 255, 0, 255));
      navyAlb[o + 1] = Math.round(clamp(0.215 * shade * 255, 0, 255));
      navyAlb[o + 2] = Math.round(clamp(0.455 * shade * 255, 0, 255));
      navyAlb[o + 3] = 255;

      navyH[idx] = weave * 0.35 - seam * 0.42 + 0.5;
      const rghVal = Math.round(clamp(0.56 + seam * 0.18 - weave * 0.09, 0.25, 0.88) * 255);
      navyRgh[o] = rghVal;
      navyRgh[o + 1] = rghVal;
      navyRgh[o + 2] = rghVal;
      navyRgh[o + 3] = 255;
    }
  }
  const navyTechAlbedo = makeRgbaTexture(navyAlb, sNavy, THREE.SRGBColorSpace);
  const navyTechNormal = buildNormalDataTexture(navyH, sNavy, 2.2);
  const navyTechRoughness = makeRgbaTexture(navyRgh, sNavy, THREE.NoColorSpace);
  all.push(navyTechAlbedo, navyTechNormal, navyTechRoughness);

  // 3. Satin Carbon Micro-Hex Grip & Seam Trim (128x128)
  const sCarb = 128;
  const carbAlb = new Uint8Array(sCarb * sCarb * 4);
  const carbRgh = new Uint8Array(sCarb * sCarb * 4);
  const carbH = new Float32Array(sCarb * sCarb);
  for (let y = 0; y < sCarb; y++) {
    const v = y / sCarb;
    for (let x = 0; x < sCarb; x++) {
      const u = x / sCarb;
      const diag = 0.5 + 0.5 * Math.sin((u + v) * 32.0 * Math.PI) * Math.sin((u - v) * 32.0 * Math.PI);
      const idx = y * sCarb + x;
      const o = idx * 4;
      const tone = 0.11 + 0.065 * diag;
      carbAlb[o] = Math.round(tone * 0.92 * 255);
      carbAlb[o + 1] = Math.round(tone * 0.97 * 255);
      carbAlb[o + 2] = Math.round(tone * 1.12 * 255);
      carbAlb[o + 3] = 255;
      carbH[idx] = diag * 0.55;
      const rghVal = Math.round(clamp(0.28 - diag * 0.08, 0.14, 0.45) * 255);
      carbRgh[o] = rghVal;
      carbRgh[o + 1] = rghVal;
      carbRgh[o + 2] = rghVal;
      carbRgh[o + 3] = 255;
    }
  }
  const carbonAlbedo = makeRgbaTexture(carbAlb, sCarb, THREE.SRGBColorSpace);
  const carbonNormal = buildNormalDataTexture(carbH, sCarb, 2.0);
  const carbonRoughness = makeRgbaTexture(carbRgh, sCarb, THREE.NoColorSpace);
  all.push(carbonAlbedo, carbonNormal, carbonRoughness);

  // 4. Anodized Brushed CNC Gunmetal Titanium for Wrist Web-Shooters (128x128)
  const sGun = 128;
  const gunAlb = new Uint8Array(sGun * sGun * 4);
  const gunRgh = new Uint8Array(sGun * sGun * 4);
  const gunH = new Float32Array(sGun * sGun);
  for (let y = 0; y < sGun; y++) {
    const v = y / sGun;
    const brush = 0.5 + 0.5 * Math.sin(v * 90.0 * Math.PI + Math.sin(v * 23.0) * 1.7);
    const groove = Math.abs(((v * 6.0) % 1.0) - 0.5) < 0.03 ? 1.0 : 0.0;
    for (let x = 0; x < sGun; x++) {
      const u = x / sGun;
      const micro = 0.5 + 0.5 * Math.sin(u * 14.0 * Math.PI + v * 10.0);
      const shade = 0.88 + 0.14 * brush + 0.04 * micro - 0.28 * groove;
      const idx = y * sGun + x;
      const o = idx * 4;
      gunAlb[o] = Math.round(clamp(0.42 * shade * 255, 0, 255));
      gunAlb[o + 1] = Math.round(clamp(0.46 * shade * 255, 0, 255));
      gunAlb[o + 2] = Math.round(clamp(0.54 * shade * 255, 0, 255));
      gunAlb[o + 3] = 255;
      gunH[idx] = 0.5 + 0.16 * brush - 0.45 * groove;
      const rghVal = Math.round(clamp(0.22 + groove * 0.18 + (1.0 - brush) * 0.08, 0.12, 0.52) * 255);
      gunRgh[o] = rghVal;
      gunRgh[o + 1] = rghVal;
      gunRgh[o + 2] = rghVal;
      gunRgh[o + 3] = 255;
    }
  }
  const gunmetalAlbedo = makeRgbaTexture(gunAlb, sGun, THREE.SRGBColorSpace);
  const gunmetalNormal = buildNormalDataTexture(gunH, sGun, 1.8);
  const gunmetalRoughness = makeRgbaTexture(gunRgh, sGun, THREE.NoColorSpace);
  all.push(gunmetalAlbedo, gunmetalNormal, gunmetalRoughness);

  return {
    redWebAlbedo,
    redWebNormal,
    redWebRoughness,
    navyTechAlbedo,
    navyTechNormal,
    navyTechRoughness,
    carbonAlbedo,
    carbonNormal,
    carbonRoughness,
    gunmetalAlbedo,
    gunmetalNormal,
    gunmetalRoughness,
    all,
  };
}

function createHeroSharedMaterials(tex: HeroVrTextureSet): HeroVrSharedMaterials {
  const redWeb = new THREE.MeshStandardMaterial({
    map: tex.redWebAlbedo,
    normalMap: tex.redWebNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: tex.redWebRoughness,
    roughness: 1.0,
    metalness: 0.12,
  });

  const navyTech = new THREE.MeshStandardMaterial({
    map: tex.navyTechAlbedo,
    normalMap: tex.navyTechNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: tex.navyTechRoughness,
    roughness: 1.0,
    metalness: 0.16,
  });

  const carbonGrip = new THREE.MeshStandardMaterial({
    map: tex.carbonAlbedo,
    normalMap: tex.carbonNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: tex.carbonRoughness,
    roughness: 1.0,
    metalness: 0.34,
  });

  const gunmetal = new THREE.MeshStandardMaterial({
    map: tex.gunmetalAlbedo,
    normalMap: tex.gunmetalNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: tex.gunmetalRoughness,
    roughness: 1.0,
    metalness: 0.90,
  });

  const pearlArmor = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xeef3fb),
    roughness: 0.19,
    metalness: 0.54,
  });

  return {
    redWeb,
    navyTech,
    carbonGrip,
    gunmetal,
    pearlArmor,
    all: [redWeb, navyTech, carbonGrip, gunmetal, pearlArmor],
  };
}

// ---------------------------------------------------------------------------
// Parametric Sculpted Mesh Builders (>= 24 radial segments, clean normals)
// ---------------------------------------------------------------------------

/**
 * Builds a manifold smooth lofted BufferGeometry from closed rings of 3D points.
 * Optionally assigns per-quad material indices into clean material groups.
 */
function buildLoftedGeometry(
  rings: THREE.Vector3[][],
  ringUvs: Array<Array<[number, number]>>,
  capStart: boolean,
  capEnd: boolean,
  flipWinding: boolean,
  matFn?: (ringIdx: number, segIdx: number) => number
): THREE.BufferGeometry {
  const nRings = rings.length;
  const nSegs = rings[0].length;

  // Determine how many material groups we need
  let maxMat = 0;
  if (matFn) {
    for (let r = 0; r < nRings - 1; r++) {
      for (let s = 0; s < nSegs; s++) {
        const m = matFn(r, s);
        if (m > maxMat) maxMat = m;
      }
    }
  }

  // Build vertices with seam duplication (nSegs + 1 per ring) for seamless UVs
  const positions: number[] = [];
  const uvs: number[] = [];
  const stride = nSegs + 1;

  for (let r = 0; r < nRings; r++) {
    for (let s = 0; s <= nSegs; s++) {
      const p = rings[r][s % nSegs];
      const uv = ringUvs[r][s];
      positions.push(p.x, p.y, p.z);
      uvs.push(uv[0], uv[1]);
    }
  }

  const buckets: number[][] = Array.from({ length: maxMat + 1 }, () => []);

  const pushTri = (bucket: number[], a: number, b: number, c: number): void => {
    if (flipWinding) {
      bucket.push(a, c, b);
    } else {
      bucket.push(a, b, c);
    }
  };

  for (let r = 0; r < nRings - 1; r++) {
    const row0 = r * stride;
    const row1 = (r + 1) * stride;
    for (let s = 0; s < nSegs; s++) {
      const m = matFn ? matFn(r, s) : 0;
      const b = buckets[m];
      const i00 = row0 + s;
      const i01 = row0 + s + 1;
      const i10 = row1 + s;
      const i11 = row1 + s + 1;
      pushTri(b, i00, i01, i11);
      pushTri(b, i00, i11, i10);
    }
  }

  if (capStart) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let s = 0; s < nSegs; s++) {
      cx += rings[0][s].x;
      cy += rings[0][s].y;
      cz += rings[0][s].z;
    }
    const centerIdx = positions.length / 3;
    positions.push(cx / nSegs, cy / nSegs, cz / nSegs);
    uvs.push(0.5, 0.5);
    const m = matFn ? matFn(0, 0) : 0;
    const b = buckets[m];
    for (let s = 0; s < nSegs; s++) {
      pushTri(b, centerIdx, s + 1, s);
    }
  }

  if (capEnd) {
    const lastR = nRings - 1;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let s = 0; s < nSegs; s++) {
      cx += rings[lastR][s].x;
      cy += rings[lastR][s].y;
      cz += rings[lastR][s].z;
    }
    const centerIdx = positions.length / 3;
    positions.push(cx / nSegs, cy / nSegs, cz / nSegs);
    uvs.push(0.5, 0.5);
    const rowLast = lastR * stride;
    const m = matFn ? matFn(nRings - 2, 0) : 0;
    const b = buckets[m];
    for (let s = 0; s < nSegs; s++) {
      pushTri(b, centerIdx, rowLast + s, rowLast + s + 1);
    }
  }

  const indices: number[] = [];
  const geo = new THREE.BufferGeometry();
  let offset = 0;
  for (let m = 0; m < buckets.length; m++) {
    const bucket = buckets[m];
    if (bucket.length === 0) continue;
    for (let i = 0; i < bucket.length; i++) {
      indices.push(bucket[i]);
    }
    if (matFn) {
      geo.addGroup(offset, bucket.length, m);
    }
    offset += bucket.length;
  }

  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sweeps a closed smooth tube along a 3D closed curve (e.g., gauntlet cuff carbon piping).
 */
function buildClosedTubeGeometry(
  pts: THREE.Vector3[],
  radius: number,
  radialSegs: number
): THREE.BufferGeometry {
  const n = pts.length;
  const rings: THREE.Vector3[][] = [];
  const uvs: Array<Array<[number, number]>> = [];
  let prevSide: THREE.Vector3 | null = null;
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();
  const binorm = new THREE.Vector3();
  const up = new THREE.Vector3();
  let cumLen = 0;

  for (let i = 0; i <= n; i++) {
    const idx = i % n;
    const prev = pts[(idx - 1 + n) % n];
    const curr = pts[idx];
    const next = pts[(idx + 1) % n];
    if (i > 0) cumLen += curr.distanceTo(pts[(i - 1) % n]);

    tan.subVectors(next, prev);
    if (tan.lengthSq() < 1e-10) tan.set(0, 0, 1);
    else tan.normalize();

    if (!prevSide) {
      up.set(0, 1, 0);
      if (Math.abs(tan.y) > 0.92) up.set(1, 0, 0);
      side.crossVectors(tan, up).normalize();
      prevSide = side.clone();
    } else {
      side.copy(prevSide).addScaledVector(tan, -prevSide.dot(tan));
      if (side.lengthSq() < 1e-8) {
        up.set(0, 1, 0);
        if (Math.abs(tan.y) > 0.92) up.set(1, 0, 0);
        side.crossVectors(tan, up).normalize();
      } else {
        side.normalize();
      }
      prevSide.copy(side);
    }
    binorm.crossVectors(tan, side).normalize();

    const ring: THREE.Vector3[] = [];
    const ringUv: Array<[number, number]> = [];
    for (let s = 0; s < radialSegs; s++) {
      const a = (2 * Math.PI * s) / radialSegs;
      const ca = Math.cos(a) * radius;
      const sa = Math.sin(a) * radius;
      ring.push(
        new THREE.Vector3(
          curr.x + side.x * ca + binorm.x * sa,
          curr.y + side.y * ca + binorm.y * sa,
          curr.z + side.z * ca + binorm.z * sa
        )
      );
      ringUv.push([s / radialSegs, cumLen * 6.0]);
    }
    ringUv.push([1.0, cumLen * 6.0]);
    rings.push(ring);
    uvs.push(ringUv);
  }

  return buildLoftedGeometry(rings, uvs, false, false, false);
}

/**
 * Builds a CNC-turned multi-stepped lathe geometry aligned along -Z (forward)
 * centered at (cx, cy). Uses >= 24 radial segments for film-reference silhouettes.
 */
function buildZAxisLatheGeometry(
  stations: Array<[number, number]>, // [z, radius]
  cx: number,
  cy: number,
  radialSegs: number,
  capStart: boolean,
  capEnd: boolean
): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = [];
  const uvs: Array<Array<[number, number]>> = [];
  const z0 = stations[0][0];

  for (let i = 0; i < stations.length; i++) {
    const [z, r] = stations[i];
    const ring: THREE.Vector3[] = [];
    const ruv: Array<[number, number]> = [];
    for (let s = 0; s < radialSegs; s++) {
      const a = (2 * Math.PI * s) / radialSegs;
      ring.push(new THREE.Vector3(cx + Math.cos(a) * r, cy + Math.sin(a) * r, z));
      ruv.push([s / radialSegs, Math.abs(z - z0) * 18.0]);
    }
    ruv.push([1.0, Math.abs(z - z0) * 18.0]);
    rings.push(ring);
    uvs.push(ruv);
  }

  // For stations sweeping along -Z (decreasing z), flipWinding = true guarantees outward normals
  const flipWinding = stations.length >= 2 && stations[stations.length - 1][0] < stations[0][0];
  return buildLoftedGeometry(rings, uvs, capStart, capEnd, flipWinding);
}

/**
 * Builds a crisp chamfered beveled armor plate in XZ plane arched gently along X.
 */
function buildBeveledPlateGeometry(
  outlineXZ: Array<[number, number]>,
  ySurface: number,
  thickness: number,
  bevelScale: number,
  archDropX: number,
  outwardSignY: number
): THREE.BufferGeometry {
  const n = outlineXZ.length;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += outlineXZ[i][0];
    cz += outlineXZ[i][1];
  }
  cx /= n;
  cz /= n;

  const basePts: THREE.Vector3[] = [];
  const topPts: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const [x, z] = outlineXZ[i];
    const dropBase = -archDropX * (x - cx) * (x - cx) * outwardSignY;
    basePts.push(new THREE.Vector3(x, ySurface + dropBase, z));

    const tx = cx + (x - cx) * bevelScale;
    const tz = cz + (z - cz) * bevelScale;
    const dropTop = -archDropX * (tx - cx) * (tx - cx) * outwardSignY;
    topPts.push(new THREE.Vector3(tx, ySurface + dropTop + thickness * outwardSignY, tz));
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const addQuad = (
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    p3: THREE.Vector3
  ): void => {
    const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void => {
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      uvs.push(a.x * 12, a.z * 12, b.x * 12, b.z * 12, c.x * 12, c.z * 12);
    };
    if (outwardSignY > 0) {
      tri(p0, p1, p2);
      tri(p0, p2, p3);
    } else {
      tri(p0, p2, p1);
      tri(p0, p3, p2);
    }
  };

  // Chamfered bevel sidewalls (flat-shaded crisp facets via unshared verts)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    addQuad(basePts[i], basePts[j], topPts[j], topPts[i]);
  }

  // Flat top cap fan from centroid
  const topCenter = new THREE.Vector3();
  for (let i = 0; i < n; i++) topCenter.add(topPts[i]);
  topCenter.divideScalar(n);

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (outwardSignY > 0) {
      positions.push(
        topCenter.x,
        topCenter.y,
        topCenter.z,
        topPts[i].x,
        topPts[i].y,
        topPts[i].z,
        topPts[j].x,
        topPts[j].y,
        topPts[j].z
      );
    } else {
      positions.push(
        topCenter.x,
        topCenter.y,
        topCenter.z,
        topPts[j].x,
        topPts[j].y,
        topPts[j].z,
        topPts[i].x,
        topPts[i].y,
        topPts[i].z
      );
    }
    uvs.push(0.5, 0.5, 0.8, 0.5, 0.5, 0.8);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Evaluates a point on the anatomically sculpted Hero forearm cross-section.
 * Local coordinates:
 *  z = +0.34 (elbow) -> z = +0.035 (wrist)
 *  +Y = dorsal (back of wrist), -Y = palmar (underside spinneret), +X = right
 */
function evalForearmPoint(
  z: number,
  phi: number,
  mirrorX: number,
  inflate = 0
): THREE.Vector3 {
  // Normalized 0 at wrist (z=0.035), 1 at upper forearm/elbow (z=0.345)
  const t = clamp((z - 0.035) / 0.310, 0, 1);

  // Anatomical forearm profile: lean oval wrist -> muscular brachioradialis peak -> elbow taper
  const muscleCurve = Math.sin(clamp(t * 1.15, 0, 1) * Math.PI);
  const rxBase = 0.031 + 0.0175 * smoothstep(0.0, 0.72, t) + 0.0045 * muscleCurve;
  const ryBase = 0.0235 + 0.0205 * smoothstep(0.0, 0.78, t) + 0.0042 * muscleCurve;

  const cp = Math.cos(phi);
  const sp = Math.sin(phi);

  // Sculpted brachioradialis & flexor carpi muscle relief
  const brachio =
    0.0048 * gauss(t, 0.62, 0.22) * gauss(angleDiff(phi, 0.65 * mirrorX), 0, 0.72);
  const ulnaRidge =
    0.0024 * gauss(t, 0.35, 0.28) * gauss(angleDiff(phi, Math.PI * 0.5), 0, 0.55);
  const wristTendons =
    0.0014 * gauss(t, 0.08, 0.10) * gauss(angleDiff(phi, -Math.PI * 0.5), 0, 0.40);

  const disp = brachio + ulnaRidge + wristTendons + inflate;
  const yCenter = -0.004 * t;
  const xCenter = 0.005 * t * mirrorX;

  return new THREE.Vector3(
    xCenter + (rxBase + disp) * cp,
    yCenter + (ryBase + disp) * sp,
    z
  );
}

/**
 * Builds an articulated rounded-tip sculpted finger phalanx segment along -Z.
 */
function buildFingerSegmentGeometry(
  length: number,
  baseRadius: number,
  tipRadius: number,
  isDistalTip: boolean,
  radialSegs = 16
): THREE.BufferGeometry {
  const stations: Array<[number, number, number]> = []; // [z, rx, ry]
  if (isDistalTip) {
    stations.push([0.004, baseRadius * 0.94, baseRadius * 0.88]);
    stations.push([0.0, baseRadius * 1.03, baseRadius * 0.96]); // knuckle swell
    stations.push([-length * 0.35, baseRadius * 0.93, baseRadius * 0.85]);
    stations.push([-length * 0.70, tipRadius * 1.04, tipRadius * 0.92]);
    stations.push([-length * 0.90, tipRadius * 0.90, tipRadius * 0.78]);
    stations.push([-length * 0.97, tipRadius * 0.56, tipRadius * 0.48]);
    stations.push([-length, tipRadius * 0.20, tipRadius * 0.18]);
  } else {
    stations.push([0.006, baseRadius * 0.92, baseRadius * 0.88]);
    stations.push([0.0, baseRadius * 1.05, baseRadius * 0.98]);
    stations.push([-length * 0.48, baseRadius * 0.92, baseRadius * 0.86]);
    stations.push([-length * 0.88, tipRadius * 1.02, tipRadius * 0.94]);
    stations.push([-length * 1.05, tipRadius * 0.92, tipRadius * 0.85]);
  }

  const rings: THREE.Vector3[][] = [];
  const uvs: Array<Array<[number, number]>> = [];
  for (let i = 0; i < stations.length; i++) {
    const [z, rx, ry] = stations[i];
    const uLen = clamp(-z / Math.max(length, 1e-4), 0, 1);
    const ring: THREE.Vector3[] = [];
    const ruv: Array<[number, number]> = [];
    for (let s = 0; s < radialSegs; s++) {
      const a = (2 * Math.PI * s) / radialSegs;
      ring.push(new THREE.Vector3(Math.cos(a) * rx, Math.sin(a) * ry, z));
      ruv.push([(0.42 * s) / radialSegs, uLen * 0.55]);
    }
    ruv.push([0.42, uLen * 0.55]);
    rings.push(ring);
    uvs.push(ruv);
  }

  return buildLoftedGeometry(
    rings,
    uvs,
    true,
    true,
    true,
    isDistalTip
      ? (ri) => (ri >= stations.length - 3 ? 1 : 0) // tactile carbon grip fingertip
      : undefined
  );
}

/**
 * Constructs a complete Film-Reference VR Hero Forearm + Gloved Hand + Articulated 5 Fingers
 * + Precision Metallic Gunmetal Wrist Web-Shooter with Twin Cartridges & Telemetry LED.
 */
function buildSculptedHeroHandRig(
  side: HandSide,
  sharedMats: HeroVrSharedMaterials
): HeroHandVisualRig {
  const isLeft = side === 'left';
  // Medial (thumb) side: +X for left hand, -X for right hand
  const medialSign = isLeft ? 1 : -1;
  // Lateral (pinky) side: -X for left hand, +X for right hand
  const lateralSign = -medialSign;

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const root = new THREE.Group();
  root.name = `VRHeroHand_${side}`;

  const recoilGroup = new THREE.Group();
  recoilGroup.name = `VRHeroRecoil_${side}`;
  // Subtle ergonomic anatomical forearm pronation roll (~12 deg inward)
  recoilGroup.rotation.z = isLeft ? -0.21 : 0.21;
  root.add(recoilGroup);

  // Per-hand emissive telemetry LED & muzzle glow materials
  const ledMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x38b8ff),
    emissive: new THREE.Color(0x30b4ff),
    emissiveIntensity: 2.2,
    roughness: 0.14,
    metalness: 0.25,
  });
  const muzzleGlowMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x42e8ff),
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  materials.push(ledMaterial, muzzleGlowMaterial);

  // -------------------------------------------------------------------------
  // 1. Sculpted Muscular Forearm + Heroic V-Gauntlet Cuff (28 radial segs)
  // -------------------------------------------------------------------------
  const forearmSegs = 28;
  const forearmZ = [
    0.345, 0.315, 0.285, 0.255, 0.228, 0.202, 0.178, 0.156, 0.135, 0.114, 0.094, 0.074, 0.054,
    0.036,
  ];
  const fRings: THREE.Vector3[][] = [];
  const fUvs: Array<Array<[number, number]>> = [];
  for (let ri = 0; ri < forearmZ.length; ri++) {
    const z = forearmZ[ri];
    const ring: THREE.Vector3[] = [];
    const ruv: Array<[number, number]> = [];
    for (let s = 0; s < forearmSegs; s++) {
      const phi = (2 * Math.PI * s) / forearmSegs;
      ring.push(evalForearmPoint(z, phi, lateralSign, 0));
      ruv.push([(1.15 * s) / forearmSegs, (0.35 - z) * 2.3]);
    }
    ruv.push([1.15, (0.35 - z) * 2.3]);
    fRings.push(ring);
    fUvs.push(ruv);
  }

  const forearmGeo = buildLoftedGeometry(fRings, fUvs, true, true, true, (ri, si) => {
    const zm = 0.5 * (forearmZ[ri] + forearmZ[ri + 1]);
    const phi = (2 * Math.PI * (si + 0.5)) / forearmSegs;
    // Angled heroic red V-gauntlet cuff sweeping up the dorsal forearm
    const cuffZ = 0.172 + 0.032 * Math.sin(phi);
    if (zm <= cuffZ) return 0; // redWeb
    // Dorsal crimson racing stripe up toward elbow
    const dorsalAng = Math.abs(angleDiff(phi, Math.PI * 0.5));
    if (dorsalAng < 0.62) return 0; // redWeb
    return 1; // navyTech
  });
  geometries.push(forearmGeo);
  const forearmMesh = new THREE.Mesh(forearmGeo, [sharedMats.redWeb, sharedMats.navyTech]);
  forearmMesh.castShadow = true;
  forearmMesh.receiveShadow = true;
  recoilGroup.add(forearmMesh);

  // Sculpted carbon seam piping tracing the angled V-gauntlet cuff
  const cuffPts: THREE.Vector3[] = [];
  for (let s = 0; s < 32; s++) {
    const phi = (2 * Math.PI * s) / 32;
    const cuffZ = 0.172 + 0.032 * Math.sin(phi);
    cuffPts.push(evalForearmPoint(cuffZ, phi, lateralSign, 0.0022));
  }
  const cuffGeo = buildClosedTubeGeometry(cuffPts, 0.0026, 10);
  geometries.push(cuffGeo);
  const cuffMesh = new THREE.Mesh(cuffGeo, sharedMats.carbonGrip);
  recoilGroup.add(cuffMesh);

  // -------------------------------------------------------------------------
  // 2. Precision Metallic Gunmetal Wrist Web-Shooter (z = 0.044..0.088)
  // -------------------------------------------------------------------------
  const bandSegs = 32;
  const bandProfile: Array<[number, number]> = [
    [0.090, 0.0008],
    [0.086, 0.0046],
    [0.078, 0.0052],
    [0.075, 0.0032],
    [0.063, 0.0032],
    [0.060, 0.0052],
    [0.050, 0.0046],
    [0.046, 0.0008],
  ];
  const bRings: THREE.Vector3[][] = [];
  const bUvs: Array<Array<[number, number]>> = [];
  for (let ri = 0; ri < bandProfile.length; ri++) {
    const [z, inf] = bandProfile[ri];
    const ring: THREE.Vector3[] = [];
    const ruv: Array<[number, number]> = [];
    for (let s = 0; s < bandSegs; s++) {
      const phi = (2 * Math.PI * s) / bandSegs;
      // Extra machined bulk on underside palmar web-shooter housing
      const palmarBulk = 0.0036 * smoothstep(-0.2, -0.95, Math.sin(phi));
      ring.push(evalForearmPoint(z, phi, lateralSign, inf + palmarBulk));
      ruv.push([s / bandSegs, (0.090 - z) * 18.0]);
    }
    ruv.push([1.0, (0.090 - z) * 18.0]);
    bRings.push(ring);
    bUvs.push(ruv);
  }
  const bandGeo = buildLoftedGeometry(bRings, bUvs, true, true, true, (ri) =>
    ri === 3 ? 1 : 0
  );
  geometries.push(bandGeo);
  const bandMesh = new THREE.Mesh(bandGeo, [sharedMats.gunmetal, sharedMats.carbonGrip]);
  bandMesh.castShadow = true;
  recoilGroup.add(bandMesh);

  // Dorsal Telemetry Housing & Micro-LED Status Bar
  const dorsalLedOutline: Array<[number, number]> = [
    [-0.011, 0.074],
    [0.011, 0.074],
    [0.013, 0.064],
    [-0.013, 0.064],
  ];
  const ledGeo = buildBeveledPlateGeometry(dorsalLedOutline, 0.0285, 0.0032, 0.72, 3.2, 1);
  geometries.push(ledGeo);
  const ledMesh = new THREE.Mesh(ledGeo, ledMaterial);
  recoilGroup.add(ledMesh);

  // Underside Precision Spinneret Barrel + Stepped Muzzle Bezel (28 radial segs)
  const nozY = -0.032;
  const nozStations: Array<[number, number]> = [
    [0.086, 0.0054],
    [0.082, 0.0102],
    [0.056, 0.0102],
    [0.052, 0.0076],
    [0.044, 0.0080],
    [0.036, 0.0064],
    [0.028, 0.0052],
    [0.025, 0.0036],
    [0.033, 0.0028], // recessed interior bore
  ];
  const nozzleGeo = buildZAxisLatheGeometry(nozStations, 0, nozY, 28, true, true);
  geometries.push(nozzleGeo);
  const nozzleMesh = new THREE.Mesh(nozzleGeo, sharedMats.gunmetal);
  recoilGroup.add(nozzleMesh);

  // Emissive Micro-Pressurization Aperture Ring inside Spinneret Muzzle
  const muzzleGlowGeo = new THREE.RingGeometry(0.0026, 0.0046, 24);
  geometries.push(muzzleGlowGeo);
  const muzzleGlowMesh = new THREE.Mesh(muzzleGlowGeo, muzzleGlowMaterial);
  muzzleGlowMesh.position.set(0, nozY, 0.0245);
  muzzleGlowMesh.rotation.y = Math.PI;
  recoilGroup.add(muzzleGlowMesh);

  // Twin Pressurized Pearl-Silver Web-Fluid Cartridges flanking the Spinneret (24 radial segs)
  const cartStations: Array<[number, number]> = [
    [0.084, 0.0022],
    [0.080, 0.0046],
    [0.055, 0.0046],
    [0.051, 0.0024],
  ];
  for (const xOff of [-0.0155, 0.0155]) {
    const cartGeo = buildZAxisLatheGeometry(cartStations, xOff, nozY + 0.005, 24, true, true);
    geometries.push(cartGeo);
    const cartMesh = new THREE.Mesh(cartGeo, sharedMats.pearlArmor);
    recoilGroup.add(cartMesh);
  }

  // Exact world-origin anchor right at the spinneret muzzle tip
  const nozzleAnchor = new THREE.Object3D();
  nozzleAnchor.name = `WebNozzle_${side}`;
  nozzleAnchor.position.set(0, nozY, 0.022);
  recoilGroup.add(nozzleAnchor);

  // -------------------------------------------------------------------------
  // 3. Sculpted Gloved Palm + Carbon Grip Pad + Pearl Knuckle Armor (28 segs)
  // -------------------------------------------------------------------------
  const palmSegs = 28;
  // [z, rxMedial, rxLateral, ryDorsal, ryPalmar, xShift, yShift]
  const palmTable: Array<[number, number, number, number, number, number, number]> = [
    [0.038, 0.032, 0.031, 0.023, 0.022, 0.000, 0.000],
    [0.018, 0.037, 0.035, 0.021, 0.020, 0.002, 0.000],
    [-0.006, 0.044, 0.040, 0.018, 0.019, 0.003, -0.001],
    [-0.030, 0.044, 0.041, 0.017, 0.016, 0.001, 0.001],
    [-0.049, 0.040, 0.039, 0.015, 0.014, 0.000, 0.002],
    [-0.058, 0.026, 0.025, 0.008, 0.008, 0.000, 0.002],
  ];
  const pRings: THREE.Vector3[][] = [];
  const pUvs: Array<Array<[number, number]>> = [];
  for (let ri = 0; ri < palmTable.length; ri++) {
    const [z, rxM, rxL, ryD, ryP, xs, ys] = palmTable[ri];
    const ring: THREE.Vector3[] = [];
    const ruv: Array<[number, number]> = [];
    for (let s = 0; s < palmSegs; s++) {
      const phi = (2 * Math.PI * s) / palmSegs;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const rx = cp * medialSign >= 0 ? rxM : rxL;
      const ry = sp >= 0 ? ryD : ryP;
      const palmCup = -0.003 * smoothstep(-0.3, -1.0, sp) * gauss(z, -0.016, 0.02) * (1 - Math.abs(cp) * 0.65);
      const knuckleRidge = 0.0026 * smoothstep(0.3, 1.0, sp) * gauss(z, -0.044, 0.009);
      ring.push(
        new THREE.Vector3(
          xs * medialSign + rx * cp,
          ys + (ry + palmCup + knuckleRidge) * sp,
          z
        )
      );
      ruv.push([(0.85 * s) / palmSegs, (0.04 - z) * 2.2]);
    }
    ruv.push([0.85, (0.04 - z) * 2.2]);
    pRings.push(ring);
    pUvs.push(ruv);
  }
  const palmGeo = buildLoftedGeometry(pRings, pUvs, true, true, true, (ri, si) => {
    const phi = (2 * Math.PI * (si + 0.5)) / palmSegs;
    if (Math.sin(phi) < -0.35 && ri >= 1 && ri <= 3) return 1; // carbonGrip palm pad
    return 0; // redWeb
  });
  geometries.push(palmGeo);
  const palmMesh = new THREE.Mesh(palmGeo, [sharedMats.redWeb, sharedMats.carbonGrip]);
  palmMesh.castShadow = true;
  recoilGroup.add(palmMesh);

  // Beveled Pearl-White Metallic Dorsal Knuckle Armor Plate
  const knuckleOutline: Array<[number, number]> = [
    [-0.026, -0.014],
    [0.026, -0.014],
    [0.032, -0.036],
    [0.022, -0.048],
    [-0.022, -0.048],
    [-0.032, -0.036],
  ];
  const knuckleGeo = buildBeveledPlateGeometry(knuckleOutline, 0.0175, 0.0034, 0.78, 2.8, 1);
  geometries.push(knuckleGeo);
  const knuckleMesh = new THREE.Mesh(knuckleGeo, sharedMats.pearlArmor);
  recoilGroup.add(knuckleMesh);

  // Palmar Web-Shooter Trigger Switch Button (pressed by middle & ring fingers!)
  const triggerOutline: Array<[number, number]> = [
    [-0.009, -0.006],
    [0.009, -0.006],
    [0.011, -0.024],
    [-0.011, -0.024],
  ];
  const triggerGeo = buildBeveledPlateGeometry(triggerOutline, -0.0165, 0.0030, 0.72, 1.5, -1);
  geometries.push(triggerGeo);
  const triggerMesh = new THREE.Mesh(triggerGeo, sharedMats.gunmetal);
  recoilGroup.add(triggerMesh);

  // -------------------------------------------------------------------------
  // 4. Five Articulated Sculpted Fingers (2-joint each, carbon tactile tips)
  // -------------------------------------------------------------------------
  const makeFinger = (
    name: string,
    x: number,
    y: number,
    z: number,
    proxLen: number,
    distLen: number,
    baseR: number,
    baseProxPitch: number,
    baseProxYaw: number,
    baseDistPitch: number
  ): ArticulatedFinger => {
    const proximal = new THREE.Group();
    proximal.name = `${name}Prox_${side}`;
    proximal.position.set(x, y, z);
    proximal.rotation.set(baseProxPitch, baseProxYaw, 0);
    recoilGroup.add(proximal);

    const proxGeo = buildFingerSegmentGeometry(proxLen, baseR, baseR * 0.86, false, 16);
    geometries.push(proxGeo);
    const proxMesh = new THREE.Mesh(proxGeo, sharedMats.redWeb);
    proximal.add(proxMesh);

    const distal = new THREE.Group();
    distal.name = `${name}Dist_${side}`;
    distal.position.set(0, 0, -proxLen);
    distal.rotation.set(baseDistPitch, 0, 0);
    proximal.add(distal);

    const distGeo = buildFingerSegmentGeometry(distLen, baseR * 0.85, baseR * 0.70, true, 16);
    geometries.push(distGeo);
    const distMesh = new THREE.Mesh(distGeo, [sharedMats.redWeb, sharedMats.carbonGrip]);
    distal.add(distMesh);

    return { proximal, distal, baseProxPitch, baseProxYaw, baseDistPitch };
  };

  const thumb = makeFinger(
    'Thumb',
    0.036 * medialSign,
    -0.008,
    0.002,
    0.034,
    0.032,
    0.0102,
    -0.16,
    -0.54 * medialSign,
    -0.18
  );
  const index = makeFinger(
    'Index',
    0.029 * medialSign,
    0.002,
    -0.052,
    0.038,
    0.040,
    0.0088,
    -0.10,
    -0.06 * medialSign,
    -0.14
  );
  const middle = makeFinger(
    'Middle',
    0.009 * medialSign,
    0.004,
    -0.056,
    0.042,
    0.044,
    0.0091,
    -0.14,
    0.0,
    -0.18
  );
  const ring = makeFinger(
    'Ring',
    -0.011 * medialSign,
    0.002,
    -0.053,
    0.039,
    0.040,
    0.0085,
    -0.16,
    0.05 * medialSign,
    -0.20
  );
  const pinky = makeFinger(
    'Pinky',
    -0.030 * medialSign,
    -0.001,
    -0.047,
    0.032,
    0.034,
    0.0075,
    -0.12,
    0.12 * medialSign,
    -0.15
  );

  return {
    side,
    root,
    recoilGroup,
    nozzleAnchor,
    ledMaterial,
    muzzleGlowMaterial,
    fingers: { thumb, index, middle, ring, pinky },
    geometries,
    materials,
  };
}

// ---------------------------------------------------------------------------
// Diegetic Web-Aiming Beam & 3D Skyscraper Lock Target Ring Builders
// ---------------------------------------------------------------------------

function createAimVisualRig(side: HandSide): HeroAimVisualRig {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // 1. Sleek tapered unit-length aiming filament extending along -Z from 0 to -1
  const beamGeo = new THREE.CylinderGeometry(0.0045, 0.0095, 1.0, 12, 1, true);
  // Orient cylinder axis from Y to -Z, starting at z=0 and ending at z=-1
  beamGeo.rotateX(Math.PI / 2);
  beamGeo.translate(0, 0, -0.5);
  geometries.push(beamGeo);

  const beamUniforms: BeamShaderUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0.25 },
    uLocked: { value: 0 },
    uColorCore: { value: new THREE.Color(0x4ef6ff) },
    uColorEdge: { value: new THREE.Color(0xffd24a) },
  };

  const beamMaterial = new THREE.ShaderMaterial({
    uniforms: beamUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vViewDot;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vec3 nrm = normalize(normalMatrix * normal);
        vec3 viewDir = normalize(-mvPos.xyz);
        vViewDot = abs(dot(nrm, viewDir));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uLocked;
      uniform vec3 uColorCore;
      uniform vec3 uColorEdge;
      varying vec2 vUv;
      varying float vViewDot;

      void main() {
        // vUv.y: 0 near nozzle, 1 at far tip
        float t = 1.0 - vUv.y;
        float nearFade = smoothstep(0.0, 0.035, t);
        float farFade = mix(1.0 - smoothstep(0.32, 1.0, t), 1.0 - smoothstep(0.92, 1.0, t) * 0.35, uLocked);

        // Energy telemetry pulses streaming cleanly from wrist toward building anchor
        float pulseA = 0.5 + 0.5 * sin(t * 28.0 - uTime * 9.5);
        float pulseB = smoothstep(0.65, 1.0, sin(t * 10.0 - uTime * 6.0));
        float radialCore = pow(clamp(vViewDot, 0.0, 1.0), 1.35);

        vec3 col = mix(uColorCore, uColorEdge, (0.28 + 0.52 * pulseB) * uLocked);
        col += vec3(0.42, 0.55, 0.65) * radialCore * (0.45 + 0.55 * uLocked);

        float alpha = uOpacity * nearFade * farFade * (0.35 + 0.65 * radialCore) * (0.78 + 0.22 * pulseA);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  materials.push(beamMaterial);

  const beamMesh = new THREE.Mesh(beamGeo, beamMaterial);
  beamMesh.name = `VRAimBeam_${side}`;
  beamMesh.frustumCulled = false;
  beamMesh.renderOrder = 40;
  beamMesh.visible = false;

  // 2. 3D Building-Lock Target Reticle (gyroscopic cyan/gold holographic ring)
  const targetRoot = new THREE.Group();
  targetRoot.name = `VRAimTarget_${side}`;
  targetRoot.visible = false;

  // Outer precision segmented ring (48 segments)
  const outerGeo = new THREE.RingGeometry(0.44, 0.52, 48);
  geometries.push(outerGeo);
  const outerMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x3af6ff),
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  materials.push(outerMat);
  const outerRing = new THREE.Mesh(outerGeo, outerMat);
  outerRing.renderOrder = 42;
  targetRoot.add(outerRing);

  // Four beveled architectural corner lock brackets on the outer ring
  const bracketGeo = new THREE.RingGeometry(0.55, 0.63, 12, 1, -0.26, 0.52);
  geometries.push(bracketGeo);
  for (let i = 0; i < 4; i++) {
    const bMesh = new THREE.Mesh(bracketGeo, outerMat);
    bMesh.rotation.z = (i * Math.PI) / 2 + Math.PI / 4;
    bMesh.renderOrder = 42;
    outerRing.add(bMesh);
  }

  // Inner counter-rotating gold accent ring (36 segments)
  const innerGeo = new THREE.RingGeometry(0.24, 0.30, 36);
  geometries.push(innerGeo);
  const innerMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xffd452),
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  materials.push(innerMat);
  const innerRing = new THREE.Mesh(innerGeo, innerMat);
  innerRing.position.z = 0.012;
  innerRing.renderOrder = 43;
  targetRoot.add(innerRing);

  // Four crisp inner radial tick marks
  const tickGeo = new THREE.PlaneGeometry(0.036, 0.14);
  geometries.push(tickGeo);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const tick = new THREE.Mesh(tickGeo, innerMat);
    tick.position.set(Math.cos(a) * 0.36, Math.sin(a) * 0.36, 0.004);
    tick.rotation.z = a + Math.PI / 2;
    tick.renderOrder = 43;
    innerRing.add(tick);
  }

  // Central glowing lock diamond core
  const coreGeo = new THREE.RingGeometry(0.001, 0.11, 4);
  geometries.push(coreGeo);
  const coreMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xe8ffff),
    transparent: true,
    opacity: 0.96,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  materials.push(coreMat);
  const diamondCore = new THREE.Mesh(coreGeo, coreMat);
  diamondCore.position.z = 0.02;
  diamondCore.renderOrder = 44;
  targetRoot.add(diamondCore);

  // Soft volumetric glow halo behind the target ring
  const haloGeo = new THREE.PlaneGeometry(1.75, 1.75);
  geometries.push(haloGeo);
  const haloUniforms: HaloShaderUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0.75 },
    uColorA: { value: new THREE.Color(0x28f2ff) },
    uColorB: { value: new THREE.Color(0xffcc44) },
  };
  const haloMat = new THREE.ShaderMaterial({
    uniforms: haloUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float glow = exp(-r * r * 5.2) * (1.0 - smoothstep(0.75, 1.0, r));
        float ringWave = exp(-pow((r - 0.56) * 8.0, 2.0)) * 0.65;
        float pulse = 0.85 + 0.15 * sin(uTime * 7.5);
        vec3 col = mix(uColorA, uColorB, smoothstep(0.18, 0.68, r));
        gl_FragColor = vec4(col, (glow * 0.55 + ringWave) * uOpacity * pulse);
      }
    `,
  });
  materials.push(haloMat);
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.z = -0.008;
  haloMesh.renderOrder = 41;
  targetRoot.add(haloMesh);

  return {
    beamMesh,
    beamMaterial,
    beamUniforms,
    targetRoot,
    outerRing,
    innerRing,
    diamondCore,
    haloMesh,
    outerMat,
    innerMat,
    coreMat,
    haloMat,
    haloUniforms,
    geometries,
    materials,
  };
}

// ---------------------------------------------------------------------------
// In-Headset Stereo VR Comfort Tunnel Vignette (active only during XR stereo)
// ---------------------------------------------------------------------------

function createStereoComfortVignette(): {
  mesh: THREE.Mesh;
  uniforms: StereoVignetteUniforms;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
} {
  // Camera-space stereo quad tuned to Meta Quest 3S FOV (~96 deg H x 90 deg V + IPD margin):
  // At z = -0.80m, a 2.04m quad spans +/-51.9 deg (103.8 deg full FOV) with low stereo IPD
  // parallax (~2.25 deg), so innerR = mix(0.92, 0.44, uAmount) keeps the central >= 72%
  // crystal clear while feathering cleanly into the visible Quest 3S peripheral rim.
  const geometry = new THREE.PlaneGeometry(2.04, 2.04, 1, 1);
  const uniforms: StereoVignetteUniforms = {
    uAmount: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAmount;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float innerR = mix(0.92, 0.44, uAmount);
        float outerR = mix(1.18, 0.70, uAmount);
        float edge = smoothstep(innerR, outerR, r);
        float alpha = edge * edge * smoothstep(0.0, 0.08, uAmount) * 0.94;
        if (alpha <= 0.002) discard;
        gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'VRStereoComfortVignette';
  mesh.position.set(0, 0, -0.80);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9999;
  mesh.visible = false;

  return { mesh, uniforms, geometry, material };
}

// ---------------------------------------------------------------------------
// WebXRSystem Implementation
// ---------------------------------------------------------------------------

export class WebXRSystem {
  readonly rig: THREE.Group;
  vrSupported = false;
  comfortVignetteEnabled = true;
  snapTurnEnabled = true;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly controllers: [THREE.XRTargetRaySpace, THREE.XRTargetRaySpace];
  private readonly xrHands: [THREE.XRHandSpace, THREE.XRHandSpace];

  private readonly simLeftMount: THREE.Group;
  private readonly simRightMount: THREE.Group;

  private readonly textures: HeroVrTextureSet;
  private readonly sharedMaterials: HeroVrSharedMaterials;
  private readonly leftHandRig: HeroHandVisualRig;
  private readonly rightHandRig: HeroHandVisualRig;
  private readonly leftAimRig: HeroAimVisualRig;
  private readonly rightAimRig: HeroAimVisualRig;

  private readonly stereoVignette: {
    mesh: THREE.Mesh;
    uniforms: StereoVignetteUniforms;
    geometry: THREE.BufferGeometry;
    material: THREE.ShaderMaterial;
  };

  private readonly leftState: HandRuntimeState;
  private readonly rightState: HandRuntimeState;

  private activeSession: XRSession | null = null;
  private disposed = false;
  private handsMountedToSim = false;
  private simModeActive = false;
  private elapsedTime = 0;
  private monotonicTime = 0;

  // Desktop VR Simulator mouse state
  private simMouseLeftHeld = false;
  private simMouseRightHeld = false;

  // Real VR secondary button edge & tap-vs-hold tracking (Quest 3S Touch Plus A/X & B/Y)
  private prevVrJumpHeld = false;
  private prevVrSecondaryHeld = false;
  private vrSecondaryHoldTimer = 0;
  private vrSecondaryStartedWithForward = false;
  private vrSecondaryActionFired = false;
  private prevVrWebZipStickHeld = false;

  // Snap / smooth turn state
  private snapTurnReady = true;
  private snapTurnCooldown = 0;
  private lastSnapTurnDir: -1 | 0 | 1 = 0;
  private turnVignettePulse = 0;
  private smoothedComfortAmount = 0;

  // Pre-allocated scratch math objects (ZERO per-frame allocations in hot loops!)
  private readonly _tmpV1 = new THREE.Vector3();
  private readonly _tmpV2 = new THREE.Vector3();
  private readonly _tmpV4 = new THREE.Vector3();
  private readonly _tmpQ1 = new THREE.Quaternion();
  private readonly _tmpQ2 = new THREE.Quaternion();
  private readonly _tmpStick = new THREE.Vector2();
  private readonly _tmpColor = new THREE.Color();

  // Reusable colors for telemetry LED / beam state transitions
  private readonly _colIdleCyan = new THREE.Color(0x38b6ff);
  private readonly _colLockCyan = new THREE.Color(0x38f6ff);
  private readonly _colLockGold = new THREE.Color(0xffd452);
  private readonly _colThwipWhite = new THREE.Color(0xd8ffff);

  // Bound event listeners for clean removal on dispose()
  private readonly onSessionEndBound: () => void;
  private readonly onCanvasMouseDownBound: (e: MouseEvent) => void;
  private readonly onWindowMouseUpBound: (e: MouseEvent) => void;
  private readonly onCanvasContextMenuBound: (e: MouseEvent) => void;
  private readonly onWindowBlurBound: () => void;
  private readonly controllerListeners: Array<{
    controller: THREE.XRTargetRaySpace;
    onConnected: (ev: { data: XRInputSource }) => void;
    onDisconnected: () => void;
    onSelectStart: () => void;
    onSelectEnd: () => void;
    onSqueezeStart: () => void;
    onSqueezeEnd: () => void;
  }> = [];

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    // 1. Enable WebXR with local-floor room-scale reference space (safe when no XR hardware present)
    if (this.renderer.xr) {
      this.renderer.xr.enabled = true;
      if (!this.renderer.xr.isPresenting) {
        this.renderer.xr.setReferenceSpaceType('local-floor');
      }
    }

    // 2. Create VR rig & attach camera inside it
    this.rig = new THREE.Group();
    this.rig.name = 'WebXRRig';
    this.scene.add(this.rig);
    this.rig.add(this.camera);

    // 3. Acquire WebXR controller & hand spaces and parent under this.rig
    const c0 = this.renderer.xr.getController(0);
    const c1 = this.renderer.xr.getController(1);
    c0.name = 'XRController_0';
    c1.name = 'XRController_1';
    this.rig.add(c0, c1);
    this.controllers = [c0, c1];

    const h0 = this.renderer.xr.getHand(0);
    const h1 = this.renderer.xr.getHand(1);
    h0.name = 'XRHand_0';
    h1.name = 'XRHand_1';
    this.rig.add(h0, h1);
    this.xrHands = [h0, h1];

    // 4. Desktop VR Simulator mounts parented directly to camera (zero high-speed lag!)
    this.simLeftMount = new THREE.Group();
    this.simLeftMount.name = 'VRSimMount_left';
    this.simRightMount = new THREE.Group();
    this.simRightMount.name = 'VRSimMount_right';
    this.camera.add(this.simLeftMount, this.simRightMount);

    // 5. Build Film-Reference Procedural PBR Hero Forearms + Gloved Hands + Wrist Web-Shooters
    this.textures = createHeroSuitPBRTextures();
    this.sharedMaterials = createHeroSharedMaterials(this.textures);
    this.leftHandRig = buildSculptedHeroHandRig('left', this.sharedMaterials);
    this.rightHandRig = buildSculptedHeroHandRig('right', this.sharedMaterials);

    // Attach directly to XR controllers by default (hidden until VR or VR-Sim is active)
    c0.add(this.leftHandRig.root);
    c1.add(this.rightHandRig.root);
    this.leftHandRig.root.visible = false;
    this.rightHandRig.root.visible = false;

    // 6. Build Sleek Glowing Diegetic Aiming Beams + 3D Building-Lock Target Rings
    this.leftAimRig = createAimVisualRig('left');
    this.rightAimRig = createAimVisualRig('right');
    this.scene.add(
      this.leftAimRig.beamMesh,
      this.leftAimRig.targetRoot,
      this.rightAimRig.beamMesh,
      this.rightAimRig.targetRoot
    );

    // 7. In-headset Stereo Comfort Vignette (attached to camera, active only while presenting)
    this.stereoVignette = createStereoComfortVignette();
    this.camera.add(this.stereoVignette.mesh);

    // 8. Initialize per-hand runtime state
    this.leftState = this.createHandState('left', 0);
    this.rightState = this.createHandState('right', 1);

    // 9. Register XR controller events
    this.onSessionEndBound = () => this.handleSessionEnd();
    this.bindControllerEvents(0, c0);
    this.bindControllerEvents(1, c1);

    // 10. Register Desktop VR Simulator dual-hand mouse controls
    this.onCanvasMouseDownBound = (e: MouseEvent) => this.handleSimMouseDown(e);
    this.onWindowMouseUpBound = (e: MouseEvent) => this.handleSimMouseUp(e);
    this.onCanvasContextMenuBound = (e: MouseEvent) => {
      if (this.simModeActive) e.preventDefault();
    };
    this.onWindowBlurBound = () => {
      this.simMouseLeftHeld = false;
      this.simMouseRightHeld = false;
    };

    const dom = this.renderer.domElement;
    dom.addEventListener('mousedown', this.onCanvasMouseDownBound);
    dom.addEventListener('contextmenu', this.onCanvasContextMenuBound);
    window.addEventListener('mouseup', this.onWindowMouseUpBound);
    window.addEventListener('blur', this.onWindowBlurBound);
  }

  private createHandState(side: HandSide, controllerIndex: number): HandRuntimeState {
    return {
      side,
      controllerIndex,
      connected: false,
      inputSource: null,
      xrSelectEventHeld: false,
      xrSqueezeEventHeld: false,
      swingHeld: false,
      prevSwingHeld: false,
      triggerHeld: false,
      prevTriggerHeld: false,
      gripHeld: false,
      prevGripHeld: false,
      triggerPressTimestamp: -10,
      locked: false,
      prevLocked: false,
      lockedBuildingId: -1,
      hitDistance: VR_UNLOCKED_BEAM_LEN,
      anchorPos: new THREE.Vector3(),
      anchorNormal: new THREE.Vector3(0, 0, 1),
      aimOrigin: new THREE.Vector3(),
      aimDir: new THREE.Vector3(0, 0, -1),
      handVelocity: new THREE.Vector3(),
      hasPrevLocalPos: false,
      prevLocalPos: new THREE.Vector3(),
      thwipBlend: 0,
      recoilOffset: 0,
      recoilVel: 0,
      lockFlash: 0,
      simSwayX: 0,
      simSwayY: 0,
    };
  }

  private bindControllerEvents(index: number, controller: THREE.XRTargetRaySpace): void {
    const getStateForController = (): HandRuntimeState =>
      this.leftState.controllerIndex === index ? this.leftState : this.rightState;

    const onConnected = (ev: { data: XRInputSource }): void => {
      const source = ev.data;
      if (source.handedness === 'left') {
        this.assignControllerHandedness(index, 'left', source);
      } else if (source.handedness === 'right') {
        this.assignControllerHandedness(index, 'right', source);
      } else {
        const st = getStateForController();
        st.connected = true;
        st.inputSource = source;
        st.hasPrevLocalPos = false;
      }
    };

    const onDisconnected = (): void => {
      const st = getStateForController();
      st.connected = false;
      st.inputSource = null;
      st.xrSelectEventHeld = false;
      st.xrSqueezeEventHeld = false;
      st.hasPrevLocalPos = false;
      st.locked = false;
      st.prevLocked = false;
      st.lockedBuildingId = -1;
      st.lockFlash = 0;
      st.handVelocity.set(0, 0, 0);
      this.clearXRHandPinchLatch(index);
      const handRig = st.side === 'left' ? this.leftHandRig : this.rightHandRig;
      const aimRig = st.side === 'left' ? this.leftAimRig : this.rightAimRig;
      handRig.root.visible = false;
      aimRig.beamMesh.visible = false;
      aimRig.targetRoot.visible = false;
    };

    const onSelectStart = (): void => {
      getStateForController().xrSelectEventHeld = true;
    };
    const onSelectEnd = (): void => {
      getStateForController().xrSelectEventHeld = false;
    };
    const onSqueezeStart = (): void => {
      getStateForController().xrSqueezeEventHeld = true;
    };
    const onSqueezeEnd = (): void => {
      getStateForController().xrSqueezeEventHeld = false;
    };

    controller.addEventListener('connected', onConnected);
    controller.addEventListener('disconnected', onDisconnected);
    controller.addEventListener('selectstart', onSelectStart);
    controller.addEventListener('selectend', onSelectEnd);
    controller.addEventListener('squeezestart', onSqueezeStart);
    controller.addEventListener('squeezeend', onSqueezeEnd);

    this.controllerListeners.push({
      controller,
      onConnected,
      onDisconnected,
      onSelectStart,
      onSelectEnd,
      onSqueezeStart,
      onSqueezeEnd,
    });
  }

  private assignControllerHandedness(
    controllerIndex: number,
    handedness: HandSide,
    source: XRInputSource
  ): void {
    const otherIndex = controllerIndex === 0 ? 1 : 0;
    if (handedness === 'left') {
      if (this.leftState.controllerIndex !== controllerIndex) {
        this.leftState.xrSelectEventHeld = false;
        this.leftState.xrSqueezeEventHeld = false;
      }
      this.leftState.controllerIndex = controllerIndex;
      this.leftState.connected = true;
      this.leftState.inputSource = source;
      this.leftState.hasPrevLocalPos = false;
      if (this.rightState.controllerIndex === controllerIndex) {
        this.rightState.controllerIndex = otherIndex;
        this.rightState.xrSelectEventHeld = false;
        this.rightState.xrSqueezeEventHeld = false;
        this.rightState.hasPrevLocalPos = false;
      }
    } else {
      if (this.rightState.controllerIndex !== controllerIndex) {
        this.rightState.xrSelectEventHeld = false;
        this.rightState.xrSqueezeEventHeld = false;
      }
      this.rightState.controllerIndex = controllerIndex;
      this.rightState.connected = true;
      this.rightState.inputSource = source;
      this.rightState.hasPrevLocalPos = false;
      if (this.leftState.controllerIndex === controllerIndex) {
        this.leftState.controllerIndex = otherIndex;
        this.leftState.xrSelectEventHeld = false;
        this.leftState.xrSqueezeEventHeld = false;
        this.leftState.hasPrevLocalPos = false;
      }
    }
    if (!this.handsMountedToSim) {
      this.mountHandsToXRControllers();
    }
  }

  private mountHandsToXRControllers(): void {
    const leftCtrl = this.controllers[this.leftState.controllerIndex];
    const rightCtrl = this.controllers[this.rightState.controllerIndex];
    if (this.leftHandRig.root.parent !== leftCtrl) {
      leftCtrl.add(this.leftHandRig.root);
    }
    if (this.rightHandRig.root.parent !== rightCtrl) {
      rightCtrl.add(this.rightHandRig.root);
    }
    this.leftHandRig.root.position.set(0, 0, 0);
    this.leftHandRig.root.rotation.set(0, 0, 0);
    this.rightHandRig.root.position.set(0, 0, 0);
    this.rightHandRig.root.rotation.set(0, 0, 0);
    this.handsMountedToSim = false;
  }

  private mountHandsToDesktopSim(): void {
    if (this.leftHandRig.root.parent !== this.simLeftMount) {
      this.simLeftMount.add(this.leftHandRig.root);
    }
    if (this.rightHandRig.root.parent !== this.simRightMount) {
      this.simRightMount.add(this.rightHandRig.root);
    }
    this.leftHandRig.root.position.set(0, 0, 0);
    this.leftHandRig.root.rotation.set(0, 0, 0);
    this.rightHandRig.root.position.set(0, 0, 0);
    this.rightHandRig.root.rotation.set(0, 0, 0);
    this.handsMountedToSim = true;
  }

  private handleSimMouseDown(e: MouseEvent): void {
    if (!this.simModeActive || this.isPresenting()) return;
    if (e.button === 0) {
      this.simMouseLeftHeld = true;
    } else if (e.button === 2) {
      this.simMouseRightHeld = true;
      e.preventDefault();
    }
  }

  private handleSimMouseUp(e: MouseEvent): void {
    if (e.button === 0) {
      this.simMouseLeftHeld = false;
    } else if (e.button === 2) {
      this.simMouseRightHeld = false;
    }
  }

  // -------------------------------------------------------------------------
  // Public WebXR Session Lifecycle API
  // -------------------------------------------------------------------------

  async checkSupport(): Promise<boolean> {
    if (this.disposed) return false;
    if (
      (typeof window !== 'undefined' && window.isSecureContext === false) ||
      typeof navigator === 'undefined' ||
      !navigator.xr ||
      typeof navigator.xr.isSessionSupported !== 'function'
    ) {
      this.vrSupported = false;
      return false;
    }
    try {
      const supported = await navigator.xr.isSessionSupported('immersive-vr');
      this.vrSupported = Boolean(supported);
      return this.vrSupported;
    } catch {
      this.vrSupported = false;
      return false;
    }
  }

  async enterVR(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.isPresenting()) return true;
    if (
      (typeof window !== 'undefined' && window.isSecureContext === false) ||
      typeof navigator === 'undefined' ||
      !navigator.xr ||
      typeof navigator.xr.requestSession !== 'function'
    ) {
      this.vrSupported = false;
      return false;
    }

    try {
      const sessionInit: XRSessionInit = {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      };
      const session = await navigator.xr.requestSession('immersive-vr', sessionInit);
      if (this.disposed) {
        await session.end().catch(() => {});
        return false;
      }

      this.activeSession = session;
      session.addEventListener('end', this.onSessionEndBound);

      try {
        await this.renderer.xr.setSession(session);
      } catch {
        session.removeEventListener('end', this.onSessionEndBound);
        if (this.activeSession === session) {
          this.activeSession = null;
        }
        await session.end().catch(() => {});
        return false;
      }

      if (this.disposed) {
        session.removeEventListener('end', this.onSessionEndBound);
        if (this.activeSession === session) {
          this.activeSession = null;
        }
        await session.end().catch(() => {});
        return false;
      }

      this.vrSupported = true;

      // Fixed foveated rendering tuned for Meta Quest 3S / Mobile XR (1.0) vs PCVR (0.55)
      try {
        if (typeof this.renderer.xr.setFoveation === 'function') {
          this.renderer.xr.setFoveation(detectQuestOrMobile() ? 1.0 : 0.55);
        }
      } catch {
        // Optional hint; safe to ignore on PCVR/browsers without foveation
      }

      this.simModeActive = false;
      this.simMouseLeftHeld = false;
      this.simMouseRightHeld = false;
      this.leftState.hasPrevLocalPos = false;
      this.rightState.hasPrevLocalPos = false;
      this.mountHandsToXRControllers();
      // Keep hands and aim beams hidden until each controller reports a valid tracked pose
      this.leftHandRig.root.visible = false;
      this.rightHandRig.root.visible = false;
      this.leftAimRig.beamMesh.visible = false;
      this.leftAimRig.targetRoot.visible = false;
      this.rightAimRig.beamMesh.visible = false;
      this.rightAimRig.targetRoot.visible = false;
      return true;
    } catch {
      return false;
    }
  }

  async exitVR(): Promise<void> {
    const session = this.activeSession ?? this.renderer.xr.getSession();
    if (session) {
      try {
        await session.end();
      } catch {
        // Session may already be ending
      }
    }
    this.handleSessionEnd();
  }

  private handleSessionEnd(): void {
    if (this.activeSession) {
      this.activeSession.removeEventListener('end', this.onSessionEndBound);
      this.activeSession = null;
    }

    this.leftState.connected = false;
    this.leftState.inputSource = null;
    this.leftState.xrSelectEventHeld = false;
    this.leftState.xrSqueezeEventHeld = false;
    this.leftState.swingHeld = false;
    this.leftState.prevSwingHeld = false;
    this.leftState.triggerHeld = false;
    this.leftState.prevTriggerHeld = false;
    this.leftState.gripHeld = false;
    this.leftState.prevGripHeld = false;
    this.leftState.hasPrevLocalPos = false;

    this.rightState.connected = false;
    this.rightState.inputSource = null;
    this.rightState.xrSelectEventHeld = false;
    this.rightState.xrSqueezeEventHeld = false;
    this.rightState.swingHeld = false;
    this.rightState.prevSwingHeld = false;
    this.rightState.triggerHeld = false;
    this.rightState.prevTriggerHeld = false;
    this.rightState.gripHeld = false;
    this.rightState.prevGripHeld = false;
    this.rightState.hasPrevLocalPos = false;

    this.prevVrJumpHeld = false;
    this.prevVrSecondaryHeld = false;
    this.vrSecondaryHoldTimer = 0;
    this.vrSecondaryStartedWithForward = false;
    this.vrSecondaryActionFired = false;
    this.prevVrWebZipStickHeld = false;
    this.snapTurnReady = true;
    this.snapTurnCooldown = 0;
    this.lastSnapTurnDir = 0;
    this.turnVignettePulse = 0;

    this.clearXRHandPinchLatch(0);
    this.clearXRHandPinchLatch(1);

    // Restore rig to identity so desktop 3rd/1st-person camera transforms remain world-aligned
    this.rig.position.set(0, 0, 0);
    this.rig.quaternion.identity();
    this.rig.updateMatrixWorld(true);

    this.hideAllVisuals();
    this.stereoVignette.uniforms.uAmount.value = 0;
  }

  isPresenting(): boolean {
    return Boolean(this.renderer.xr.isPresenting);
  }

  // -------------------------------------------------------------------------
  // VR Comfort Tunneling Vignette
  // -------------------------------------------------------------------------

  getComfortVignetteAmount(speed: number, gForce: number): number {
    if (!this.comfortVignetteEnabled) {
      this.smoothedComfortAmount = 0;
      this.stereoVignette.mesh.visible = false;
      this.stereoVignette.uniforms.uAmount.value = 0;
      return 0;
    }

    const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 0;
    const safeG = Number.isFinite(gForce) ? Math.abs(gForce) : 1.0;

    // Gentle speed ramp starting smoothly above 28 m/s (~101 km/h) up to 0.38 at 66 m/s (~238 km/h)
    const speedContrib =
      safeSpeed > VR_COMFORT_SPEED_START_MPS
        ? smoothstep(VR_COMFORT_SPEED_START_MPS, VR_COMFORT_SPEED_FULL_MPS, safeSpeed) * 0.38
        : 0;
    // High-G swing-arc / launch acceleration well above normal 1.0G gravity
    const gContrib = smoothstep(2.0, 4.5, safeG) * 0.20;
    // Rotational turn comfort pulse (snap/smooth right-stick turning)
    const turnContrib = this.turnVignettePulse * 0.24;

    const target = clamp(speedContrib + gContrib + turnContrib, 0, VR_COMFORT_MAX_AMOUNT);
    // Engage smoothly on acceleration/turns, relax cleanly
    const rate = target > this.smoothedComfortAmount ? 0.28 : 0.14;
    this.smoothedComfortAmount = clamp(
      this.smoothedComfortAmount + (target - this.smoothedComfortAmount) * rate,
      0,
      VR_COMFORT_MAX_AMOUNT
    );
    if (target < 0.001 && this.smoothedComfortAmount < 0.002) {
      this.smoothedComfortAmount = 0;
    }

    // Also drive the in-headset stereo vignette mesh when EffectComposer is bypassed during XR
    // Skip rendering completely (mesh.visible = false) when uAmount <= 0.01 to avoid wasted overdraw
    const stereoVisible = this.isPresenting() && this.smoothedComfortAmount > 0.01;
    this.stereoVignette.mesh.visible = stereoVisible;
    this.stereoVignette.uniforms.uAmount.value = stereoVisible ? this.smoothedComfortAmount : 0;

    return this.smoothedComfortAmount;
  }

  // -------------------------------------------------------------------------
  // Main Per-Frame Sampling & Diegetic Visual Update (Zero Allocations!)
  // -------------------------------------------------------------------------

  /** Populates VR controller aim rays, grip/trigger states, and physical hand pull velocities into InputSnapshot */
  sampleIntoInput(
    dt: number,
    input: InputSnapshot,
    cameraMode: CameraMode,
    camera: THREE.PerspectiveCamera,
    world: SpatialWorldQuery,
    anchorFinder: WebAnchorFinder
  ): void {
    if (this.disposed) return;

    const safeDt = Number.isFinite(dt) && dt > 1e-5 ? Math.min(dt, 0.1) : 1 / 60;
    this.elapsedTime = (this.elapsedTime + safeDt) % 3600.0;
    this.monotonicTime += safeDt;

    // Decay snap/smooth turn comfort vignette pulse
    this.turnVignettePulse = Math.max(0, this.turnVignettePulse - safeDt * 4.5);

    const presenting = this.isPresenting();
    const isDesktopSim = !presenting && cameraMode === 'vr';
    this.simModeActive = isDesktopSim;

    if (!presenting && !isDesktopSim) {
      // Non-VR desktop (3rd-person / 1st-person): hide all VR rigs & clear VR aim vectors
      this.hideAllVisuals();
      this.simMouseLeftHeld = false;
      this.simMouseRightHeld = false;
      this.leftState.swingHeld = false;
      this.leftState.prevSwingHeld = false;
      this.leftState.triggerHeld = false;
      this.leftState.prevTriggerHeld = false;
      this.leftState.gripHeld = false;
      this.leftState.prevGripHeld = false;
      this.leftState.simSwayX = 0;
      this.leftState.simSwayY = 0;
      this.rightState.swingHeld = false;
      this.rightState.prevSwingHeld = false;
      this.rightState.triggerHeld = false;
      this.rightState.prevTriggerHeld = false;
      this.rightState.gripHeld = false;
      this.rightState.prevGripHeld = false;
      this.rightState.simSwayX = 0;
      this.rightState.simSwayY = 0;
      this.leftState.hasPrevLocalPos = false;
      this.rightState.hasPrevLocalPos = false;
      this.prevVrJumpHeld = false;
      this.prevVrSecondaryHeld = false;
      this.vrSecondaryHoldTimer = 0;
      this.vrSecondaryStartedWithForward = false;
      this.vrSecondaryActionFired = false;
      this.prevVrWebZipStickHeld = false;
      this.snapTurnReady = true;
      this.snapTurnCooldown = 0;
      this.lastSnapTurnDir = 0;
      input.vrLeftAimOrigin = null;
      input.vrLeftAimDir = null;
      input.vrRightAimOrigin = null;
      input.vrRightAimDir = null;
      input.vrLeftHandVelocity = null;
      input.vrRightHandVelocity = null;
      return;
    }

    if (presenting) {
      this.sampleRealWebXR(safeDt, input, world, anchorFinder);
    } else {
      this.sampleDesktopVRSimulator(safeDt, input, camera, world, anchorFinder);
    }
  }

  private hideAllVisuals(): void {
    this.leftHandRig.root.visible = false;
    this.rightHandRig.root.visible = false;
    this.leftAimRig.beamMesh.visible = false;
    this.leftAimRig.targetRoot.visible = false;
    this.rightAimRig.beamMesh.visible = false;
    this.rightAimRig.targetRoot.visible = false;
    this.stereoVignette.mesh.visible = false;
  }

  // -------------------------------------------------------------------------
  // Mode 1: Real 6DoF WebXR Sampling (Quest / Index / Vive / PCVR / Hand Tracking)
  // -------------------------------------------------------------------------

  private sampleRealWebXR(
    dt: number,
    input: InputSnapshot,
    world: SpatialWorldQuery,
    anchorFinder: WebAnchorFinder
  ): void {
    if (this.handsMountedToSim) {
      this.mountHandsToXRControllers();
    }

    // Refresh inputSources in case handedness changed, a controller slept, or hand-tracking toggled
    const session = this.activeSession ?? this.renderer.xr.getSession();
    let leftSource: XRInputSource | null = this.leftState.inputSource;
    let rightSource: XRInputSource | null = this.rightState.inputSource;
    if (session && session.inputSources) {
      let foundLeft: XRInputSource | null = null;
      let foundRight: XRInputSource | null = null;
      const sources = session.inputSources;
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        if (src.handedness === 'left') {
          if (!foundLeft || (!foundLeft.gamepad && src.gamepad)) {
            foundLeft = src;
          }
        } else if (src.handedness === 'right') {
          if (!foundRight || (!foundRight.gamepad && src.gamepad)) {
            foundRight = src;
          }
        }
      }
      if (foundLeft) {
        leftSource = foundLeft;
        this.leftState.inputSource = foundLeft;
        this.leftState.connected = true;
      } else {
        leftSource = null;
        if (this.leftState.connected) {
          this.leftState.connected = false;
          this.leftState.inputSource = null;
          this.leftState.xrSelectEventHeld = false;
          this.leftState.xrSqueezeEventHeld = false;
          this.leftState.hasPrevLocalPos = false;
        }
      }
      if (foundRight) {
        rightSource = foundRight;
        this.rightState.inputSource = foundRight;
        this.rightState.connected = true;
      } else {
        rightSource = null;
        if (this.rightState.connected) {
          this.rightState.connected = false;
          this.rightState.inputSource = null;
          this.rightState.xrSelectEventHeld = false;
          this.rightState.xrSqueezeEventHeld = false;
          this.rightState.hasPrevLocalPos = false;
        }
      }
    }

    // 1. Read Meta Quest 3S Touch Plus (xr-standard) triggers, grips, sticks & face buttons
    const leftGp = leftSource?.gamepad;
    const rightGp = rightSource?.gamepad;

    // Index Trigger (buttons[0]) & Grip Squeeze (buttons[1]) with clean analog hysteresis
    const leftTrigBtn = leftGp && leftGp.buttons && leftGp.buttons.length > 0 ? leftGp.buttons[0] : undefined;
    const leftGripBtn = leftGp && leftGp.buttons && leftGp.buttons.length > 1 ? leftGp.buttons[1] : undefined;
    const rightTrigBtn = rightGp && rightGp.buttons && rightGp.buttons.length > 0 ? rightGp.buttons[0] : undefined;
    const rightGripBtn = rightGp && rightGp.buttons && rightGp.buttons.length > 1 ? rightGp.buttons[1] : undefined;

    const leftTrigVal = leftTrigBtn && Number.isFinite(leftTrigBtn.value) ? leftTrigBtn.value : 0;
    const leftGripVal = leftGripBtn && Number.isFinite(leftGripBtn.value) ? leftGripBtn.value : 0;
    const rightTrigVal = rightTrigBtn && Number.isFinite(rightTrigBtn.value) ? rightTrigBtn.value : 0;
    const rightGripVal = rightGripBtn && Number.isFinite(rightGripBtn.value) ? rightGripBtn.value : 0;

    // Hand-tracking pinch / spider-thwip fallback (clears stale pinch latch when src.hand is absent)
    const leftHandPinch = this.isXRHandPinching(this.leftState.controllerIndex, leftSource);
    const rightHandPinch = this.isXRHandPinching(this.rightState.controllerIndex, rightSource);

    const leftTrigNow =
      this.leftState.xrSelectEventHeld ||
      leftHandPinch ||
      Boolean(leftTrigBtn?.pressed) ||
      (this.leftState.triggerHeld
        ? leftTrigVal > TRIGGER_RELEASE_THRESHOLD
        : leftTrigVal >= TRIGGER_PRESS_THRESHOLD);
    const rightTrigNow =
      this.rightState.xrSelectEventHeld ||
      rightHandPinch ||
      Boolean(rightTrigBtn?.pressed) ||
      (this.rightState.triggerHeld
        ? rightTrigVal > TRIGGER_RELEASE_THRESHOLD
        : rightTrigVal >= TRIGGER_PRESS_THRESHOLD);

    const leftGripNow =
      this.leftState.xrSqueezeEventHeld ||
      Boolean(leftGripBtn?.pressed) ||
      (this.leftState.gripHeld
        ? leftGripVal > GRIP_RELEASE_THRESHOLD
        : leftGripVal >= GRIP_PRESS_THRESHOLD);
    const rightGripNow =
      this.rightState.xrSqueezeEventHeld ||
      Boolean(rightGripBtn?.pressed) ||
      (this.rightState.gripHeld
        ? rightGripVal > GRIP_RELEASE_THRESHOLD
        : rightGripVal >= GRIP_PRESS_THRESHOLD);

    // Index Trigger (buttons[0]) OR Grip Squeeze (buttons[1]) fires that hand's web swing!
    const leftSwingNow = leftTrigNow || leftGripNow || input.swingLeftHeld;
    const rightSwingNow = rightTrigNow || rightGripNow || input.swingHeld;

    this.leftState.prevTriggerHeld = this.leftState.triggerHeld;
    this.leftState.triggerHeld = leftTrigNow;
    this.leftState.prevGripHeld = this.leftState.gripHeld;
    this.leftState.gripHeld = leftGripNow;

    this.rightState.prevTriggerHeld = this.rightState.triggerHeld;
    this.rightState.triggerHeld = rightTrigNow;
    this.rightState.prevGripHeld = this.rightState.gripHeld;
    this.rightState.gripHeld = rightGripNow;

    this.leftState.prevSwingHeld = this.leftState.swingHeld;
    this.leftState.swingHeld = leftSwingNow;
    this.rightState.prevSwingHeld = this.rightState.swingHeld;
    this.rightState.swingHeld = rightSwingNow;

    const leftSwingPressed = input.swingLeftPressed || (leftSwingNow && !this.leftState.prevSwingHeld);
    const leftSwingReleased = input.swingLeftReleased || (!leftSwingNow && this.leftState.prevSwingHeld);
    const rightSwingPressed = input.swingPressed || (rightSwingNow && !this.rightState.prevSwingHeld);
    const rightSwingReleased = input.swingReleased || (!rightSwingNow && this.rightState.prevSwingHeld);

    if (leftSwingPressed) this.leftState.triggerPressTimestamp = this.monotonicTime;
    if (rightSwingPressed) this.rightState.triggerPressTimestamp = this.monotonicTime;

    input.swingLeftHeld = leftSwingNow;
    input.swingLeftPressed = leftSwingPressed;
    input.swingLeftReleased = leftSwingReleased;

    input.swingHeld = rightSwingNow;
    input.swingPressed = rightSwingPressed;
    input.swingReleased = rightSwingReleased;

    // Both hands firing together (Trigger or Grip Squeeze) -> Dual-Web Slingshot / Point Launch!
    if (
      leftSwingNow &&
      rightSwingNow &&
      (leftSwingPressed || rightSwingPressed) &&
      Math.abs(this.leftState.triggerPressTimestamp - this.rightState.triggerPressTimestamp) <=
        DUAL_SLINGSHOT_CHORD_SEC
    ) {
      input.pointLaunchPressed = true;
      pulseGamepadHaptics(leftSource, 0.85, 70);
      pulseGamepadHaptics(rightSource, 0.85, 70);
    }

    // Haptic kick on web fire & crisp release click
    if (leftSwingPressed) pulseGamepadHaptics(leftSource, 0.72, 52);
    else if (leftSwingReleased) pulseGamepadHaptics(leftSource, 0.22, 20);

    if (rightSwingPressed) pulseGamepadHaptics(rightSource, 0.72, 52);
    else if (rightSwingReleased) pulseGamepadHaptics(rightSource, 0.22, 20);

    // 2. Left Thumbstick (xr-standard axes[2], axes[3]) -> Ground Move / Air Carve (+ auto-sprint / L3 dive)
    this.readThumbstick(leftGp, this._tmpStick);
    const leftStickX = this._tmpStick.x;
    // Gamepad stick up is negative Y (axes[3] < 0); InputSnapshot.moveZ is +1 forward
    const leftStickForward = -this._tmpStick.y;
    const leftStickMagSq = this._tmpStick.lengthSq();
    const leftStickClick = isXrButtonPressed(leftGp, 3);

    if (leftStickMagSq > 0) {
      input.moveX = leftStickX;
      input.moveZ = leftStickForward;
      if (leftStickClick || leftStickMagSq > 0.76) {
        input.sprintHeld = true;
      }
    }
    if (leftStickClick) {
      input.sprintHeld = true;
      input.diveHeld = true;
    }

    // 3. Face Buttons (Quest 3S Touch Plus xr-standard):
    //    - A / X (buttons[4]) = Jump / Apex Release Launch
    //    - B / Y (buttons[5]) = Toggle Web-Wings Glide (or Web-Zip on quick tap while holding forward!)
    //    - Right Thumbstick Click (buttons[3]) = Direct Web-Zip shortcut
    const leftJumpNow = isXrButtonPressed(leftGp, 4);
    const rightJumpNow = isXrButtonPressed(rightGp, 4);
    const jumpNow = leftJumpNow || rightJumpNow;

    input.jumpHeld = input.jumpHeld || jumpNow;
    if (jumpNow && !this.prevVrJumpHeld) {
      input.jumpPressed = true;
      if (rightJumpNow) pulseGamepadHaptics(rightSource, 0.30, 22);
      if (leftJumpNow) pulseGamepadHaptics(leftSource, 0.30, 22);
    }
    if (!jumpNow && this.prevVrJumpHeld) input.jumpReleased = true;
    this.prevVrJumpHeld = jumpNow;

    const secondaryNow = isXrButtonPressed(leftGp, 5) || isXrButtonPressed(rightGp, 5);
    const holdingForward =
      leftStickForward >= VR_SECONDARY_WEB_ZIP_FORWARD_MIN ||
      input.moveZ >= VR_SECONDARY_WEB_ZIP_FORWARD_MIN;

    if (secondaryNow && !this.prevVrSecondaryHeld) {
      this.vrSecondaryHoldTimer = 0;
      this.vrSecondaryStartedWithForward = holdingForward;
      this.vrSecondaryActionFired = false;
      if (!holdingForward) {
        // Neutral / carving stick -> zero-latency Web-Wings Glide toggle!
        input.glideTogglePressed = true;
        this.vrSecondaryActionFired = true;
        pulseGamepadHaptics(leftSource, 0.35, 35);
        pulseGamepadHaptics(rightSource, 0.35, 35);
      }
    } else if (secondaryNow && this.prevVrSecondaryHeld) {
      this.vrSecondaryHoldTimer += dt;
      if (
        this.vrSecondaryStartedWithForward &&
        !this.vrSecondaryActionFired &&
        this.vrSecondaryHoldTimer >= VR_SECONDARY_QUICK_TAP_SEC
      ) {
        // Held past quick-tap threshold while holding forward -> Toggle Web-Wings Glide!
        input.glideTogglePressed = true;
        this.vrSecondaryActionFired = true;
        pulseGamepadHaptics(leftSource, 0.35, 35);
        pulseGamepadHaptics(rightSource, 0.35, 35);
      }
    } else if (!secondaryNow && this.prevVrSecondaryHeld) {
      if (
        this.vrSecondaryStartedWithForward &&
        !this.vrSecondaryActionFired &&
        this.vrSecondaryHoldTimer < VR_SECONDARY_QUICK_TAP_SEC
      ) {
        // Quick tap on B / Y while pushing forward -> Web-Zip burst!
        input.webZipPressed = true;
        pulseGamepadHaptics(leftSource, 0.48, 38);
        pulseGamepadHaptics(rightSource, 0.48, 38);
      }
      this.vrSecondaryHoldTimer = 0;
      this.vrSecondaryStartedWithForward = false;
      this.vrSecondaryActionFired = false;
    }
    this.prevVrSecondaryHeld = secondaryNow;

    const webZipStickNow = isXrButtonPressed(rightGp, 3);
    if (webZipStickNow && !this.prevVrWebZipStickHeld) {
      input.webZipPressed = true;
      pulseGamepadHaptics(rightSource, 0.50, 40);
    }
    this.prevVrWebZipStickHeld = webZipStickNow;

    // 4. Right Thumbstick (xr-standard axes[2]) -> 30 deg Snap Turn OR Smooth Turn
    //    (fed into InputSnapshot.lookDeltaX so CameraSystem updates vrRigYaw cleanly in lockstep!)
    this.readThumbstick(rightGp, this._tmpStick);
    this.processRightStickTurning(dt, this._tmpStick.x, this._tmpStick.y, rightSource, input);

    // 5. Update rig world matrix so controller aim rays & hand velocities are exact
    this.rig.updateMatrixWorld(true);
    this.rig.getWorldQuaternion(this._tmpQ2);

    const leftTracked = this.updateXRHandKinematics(
      dt,
      this.leftState,
      this.leftHandRig,
      this.leftAimRig,
      this._tmpQ2,
      world,
      anchorFinder
    );
    const rightTracked = this.updateXRHandKinematics(
      dt,
      this.rightState,
      this.rightHandRig,
      this.rightAimRig,
      this._tmpQ2,
      world,
      anchorFinder
    );

    // 6. Write zero-allocation world-space VR aim & physical hand velocities into InputSnapshot
    //    only for controllers that have reported a valid tracked pose (preserving synthetic QA overrides)
    if (leftTracked) {
      if (input.vrLeftAimOrigin === null) input.vrLeftAimOrigin = this.leftState.aimOrigin;
      if (input.vrLeftAimDir === null) input.vrLeftAimDir = this.leftState.aimDir;
      if (input.vrLeftHandVelocity === null) input.vrLeftHandVelocity = this.leftState.handVelocity;
    }
    if (rightTracked) {
      if (input.vrRightAimOrigin === null) input.vrRightAimOrigin = this.rightState.aimOrigin;
      if (input.vrRightAimDir === null) input.vrRightAimDir = this.rightState.aimDir;
      if (input.vrRightHandVelocity === null) input.vrRightHandVelocity = this.rightState.handVelocity;
    }
  }

  private readThumbstick(gp: Gamepad | null | undefined, out: THREE.Vector2): THREE.Vector2 {
    if (!gp || !gp.axes || gp.axes.length < 2) {
      out.set(0, 0);
      return out;
    }
    // xr-standard (Quest 3S Touch Plus): axes[2,3] = thumbstick; fallback axes[0,1] = touchpad/legacy
    let rawX = 0;
    let rawY = 0;
    if (gp.axes.length >= 4) {
      const ax2 = gp.axes[2];
      const ax3 = gp.axes[3];
      rawX = Number.isFinite(ax2) ? ax2 : 0;
      rawY = Number.isFinite(ax3) ? ax3 : 0;
      if (Math.abs(rawX) < 0.04 && Math.abs(rawY) < 0.04) {
        const ax0 = gp.axes[0];
        const ax1 = gp.axes[1];
        rawX = Number.isFinite(ax0) ? ax0 : 0;
        rawY = Number.isFinite(ax1) ? ax1 : 0;
      }
    } else {
      const ax0 = gp.axes[0];
      const ax1 = gp.axes[1];
      rawX = Number.isFinite(ax0) ? ax0 : 0;
      rawY = Number.isFinite(ax1) ? ax1 : 0;
    }
    return applyRadialDeadzone(rawX, rawY, STICK_DEADZONE, out);
  }

  private clearXRHandPinchLatch(controllerIndex: number): void {
    const hand = this.xrHands[controllerIndex];
    if (!hand) return;
    if (hand.inputState) {
      hand.inputState.pinching = false;
    }
    const middleTip = hand.joints?.['middle-finger-tip'];
    const wrist = hand.joints?.['wrist'];
    if (middleTip) middleTip.visible = false;
    if (wrist) wrist.visible = false;
  }

  private isXRHandPinching(controllerIndex: number, src: XRInputSource | null): boolean {
    const hand = this.xrHands[controllerIndex];
    if (!hand) return false;

    // Three.js WebXRController does not reset hand.inputState.pinching or joint visibility when
    // switching from Hand Tracking back to Touch Plus controllers (src.hand absent) — clear cleanly!
    if (!src || !src.hand || !hand.visible) {
      this.clearXRHandPinchLatch(controllerIndex);
      return false;
    }

    if (hand.inputState?.pinching) return true;
    // Also detect Spider-Man middle-finger-to-palm press when hand-tracking joints are populated
    const middleTip = hand.joints?.['middle-finger-tip'];
    const wrist = hand.joints?.['wrist'];
    if (middleTip && wrist && middleTip.visible && wrist.visible) {
      const dSq = middleTip.position.distanceToSquared(wrist.position);
      if (dSq > 1e-6 && dSq < 0.0081) {
        // Middle tip within 9cm of palm/wrist center -> Spider-Man thwip gesture!
        return true;
      }
    }
    return false;
  }

  private processRightStickTurning(
    dt: number,
    stickX: number,
    stickY: number,
    rightSource: XRInputSource | null,
    input: InputSnapshot
  ): void {
    this.snapTurnCooldown = Math.max(0, this.snapTurnCooldown - dt);

    if (this.snapTurnEnabled) {
      const absX = Math.abs(stickX);
      if (absX < SNAP_TURN_RESET) {
        this.snapTurnReady = true;
        this.lastSnapTurnDir = 0;
        return;
      }
      const dir: -1 | 1 = stickX > 0 ? 1 : -1;
      const reversedDir = this.lastSnapTurnDir !== 0 && dir !== this.lastSnapTurnDir;
      if (
        absX >= SNAP_TURN_TRIGGER &&
        absX >= Math.abs(stickY) * 0.72 &&
        (this.snapTurnReady || reversedDir || this.snapTurnCooldown <= 0)
      ) {
        // Positive lookDeltaX turns right (-yaw in Three.js), >= 0.22 rad triggers instant snap in CameraSystem
        const lookDelta = dir * SNAP_TURN_ANGLE_RAD;
        input.lookDeltaX += lookDelta;
        this.snapTurnReady = false;
        this.lastSnapTurnDir = dir;
        this.snapTurnCooldown = SNAP_TURN_REPEAT_SEC;
        this.turnVignettePulse = 0.85;
        pulseGamepadHaptics(rightSource, 0.14, 14);
      }
    } else if (Math.abs(stickX) > 0.01) {
      // Smooth quadratic curve for precision + full-speed yaw turns (clamped below instant-snap threshold)
      const shaped = Math.sign(stickX) * stickX * stickX;
      input.lookDeltaX += clamp(
        shaped * SMOOTH_TURN_RAD_PER_SEC * dt,
        -SMOOTH_TURN_MAX_STEP_RAD,
        SMOOTH_TURN_MAX_STEP_RAD
      );
      this.turnVignettePulse = Math.max(this.turnVignettePulse, Math.abs(stickX) * 0.9);
    }
  }

  private updateXRHandKinematics(
    dt: number,
    state: HandRuntimeState,
    handRig: HeroHandVisualRig,
    aimRig: HeroAimVisualRig,
    rigWorldQuat: THREE.Quaternion,
    world: SpatialWorldQuery,
    anchorFinder: WebAnchorFinder
  ): boolean {
    const ctrl = this.controllers[state.controllerIndex];

    // Hide sleeping, disconnected, or untracked controllers until a valid tracked pose is reported
    const hasNonZeroPose =
      ctrl.position.lengthSq() > 1e-8 || Math.abs(ctrl.quaternion.w) < 0.999999;
    const hasTrackedPose =
      state.connected &&
      ctrl.visible &&
      hasNonZeroPose &&
      Number.isFinite(ctrl.position.x) &&
      Number.isFinite(ctrl.position.y) &&
      Number.isFinite(ctrl.position.z);

    if (!hasTrackedPose) {
      handRig.root.visible = false;
      aimRig.beamMesh.visible = false;
      aimRig.targetRoot.visible = false;
      state.locked = false;
      state.prevLocked = false;
      state.lockedBuildingId = -1;
      state.lockFlash = 0;
      state.hasPrevLocalPos = false;
      state.handVelocity.set(0, 0, 0);
      return false;
    }

    handRig.root.visible = true;

    // 1. Compute real physical hand velocity in world space (isolated from hero flight speed!)
    if (ctrl.hasLinearVelocity) {
      state.handVelocity.copy(ctrl.linearVelocity).applyQuaternion(rigWorldQuat);
    } else {
      this._tmpV1.copy(ctrl.position);
      if (state.hasPrevLocalPos) {
        this._tmpV2
          .subVectors(this._tmpV1, state.prevLocalPos)
          .divideScalar(dt)
          .applyQuaternion(rigWorldQuat);

        const speedSq = this._tmpV2.lengthSq();
        if (speedSq > MAX_PHYSICAL_HAND_SPEED * MAX_PHYSICAL_HAND_SPEED) {
          this._tmpV2.multiplyScalar(MAX_PHYSICAL_HAND_SPEED / Math.sqrt(speedSq));
        }
        const smooth = 1.0 - Math.exp(-dt * 24.0);
        state.handVelocity.lerp(this._tmpV2, smooth);
      } else {
        state.handVelocity.set(0, 0, 0);
        state.hasPrevLocalPos = true;
      }
      state.prevLocalPos.copy(this._tmpV1);
    }

    // 2. Compute exact world-space spinneret origin & forward aim direction
    handRig.nozzleAnchor.updateWorldMatrix(true, false);
    handRig.nozzleAnchor.getWorldPosition(state.aimOrigin);
    ctrl.getWorldQuaternion(this._tmpQ1);
    state.aimDir.copy(NEG_UNIT_Z).applyQuaternion(this._tmpQ1).normalize();

    // 3. Query Manhattan building anchor & update diegetic beams + 3D target lock rings
    this.updateAimLockAndVisuals(dt, state, handRig, aimRig, world, anchorFinder);

    // 4. Animate sculpted fingers (iconic Spider-Man THWIP!) & wrist recoil
    this.animateHandRig(dt, state, handRig);
    return true;
  }

  // -------------------------------------------------------------------------
  // Mode 2: Desktop VR Simulator Mode (Left/Right Mouse = Dual-Hand Webs!)
  // -------------------------------------------------------------------------

  private sampleDesktopVRSimulator(
    dt: number,
    input: InputSnapshot,
    camera: THREE.PerspectiveCamera,
    world: SpatialWorldQuery,
    anchorFinder: WebAnchorFinder
  ): void {
    if (!this.handsMountedToSim) {
      this.mountHandsToDesktopSim();
    }
    this.leftHandRig.root.visible = true;
    this.rightHandRig.root.visible = true;

    // 1. Dual-hand controls (combines Left/Right Mouse with InputManager gamepad L2/R2 & QA overrides):
    // Left Mouse / L2 = Left Hand Web Shoot; Right Mouse / R2 = Right Hand Web Shoot!
    const leftNow = input.swingLeftHeld || this.simMouseLeftHeld;
    const rightNow = input.swingHeld || this.simMouseRightHeld;

    this.leftState.prevSwingHeld = this.leftState.swingHeld;
    this.leftState.swingHeld = leftNow;
    this.leftState.prevTriggerHeld = this.leftState.triggerHeld;
    this.leftState.triggerHeld = leftNow;

    this.rightState.prevSwingHeld = this.rightState.swingHeld;
    this.rightState.swingHeld = rightNow;
    this.rightState.prevTriggerHeld = this.rightState.triggerHeld;
    this.rightState.triggerHeld = rightNow;

    const leftPressed = input.swingLeftPressed || (leftNow && !this.leftState.prevSwingHeld);
    const leftReleased = input.swingLeftReleased || (!leftNow && this.leftState.prevSwingHeld);
    const rightPressed = input.swingPressed || (rightNow && !this.rightState.prevSwingHeld);
    const rightReleased = input.swingReleased || (!rightNow && this.rightState.prevSwingHeld);

    if (leftPressed) this.leftState.triggerPressTimestamp = this.monotonicTime;
    if (rightPressed) this.rightState.triggerPressTimestamp = this.monotonicTime;

    input.swingLeftHeld = leftNow;
    input.swingLeftPressed = leftPressed;
    input.swingLeftReleased = leftReleased;

    input.swingHeld = rightNow;
    input.swingPressed = rightPressed;
    input.swingReleased = rightReleased;

    // Simultaneous Left + Right Mouse press -> Dual-Web Slingshot / Point Launch
    if (
      leftNow &&
      rightNow &&
      (leftPressed || rightPressed) &&
      Math.abs(this.leftState.triggerPressTimestamp - this.rightState.triggerPressTimestamp) <=
        DUAL_SLINGSHOT_CHORD_SEC
    ) {
      input.pointLaunchPressed = true;
    }

    // 2. Position dual procedural forearms neatly in front of camera with organic hero poise
    this.updateDesktopSimMountPose(dt, this.leftState, this.simLeftMount, input, -1);
    this.updateDesktopSimMountPose(dt, this.rightState, this.simRightMount, input, 1);

    // Ensure world matrices of camera & sim mounts reflect current frame before ray queries
    camera.updateMatrixWorld(true);
    camera.getWorldQuaternion(this._tmpQ1);

    // 3. Compute Left (slightly left/center) & Right (slightly right/center) aim rays + hand pull velocity
    this.updateDesktopSimHandRay(
      dt,
      this.leftState,
      this.leftHandRig,
      this.leftAimRig,
      this._tmpQ1,
      -DESKTOP_SIM_AIM_OFFSET_X,
      DESKTOP_SIM_AIM_OFFSET_Y,
      input,
      world,
      anchorFinder
    );
    this.updateDesktopSimHandRay(
      dt,
      this.rightState,
      this.rightHandRig,
      this.rightAimRig,
      this._tmpQ1,
      DESKTOP_SIM_AIM_OFFSET_X,
      DESKTOP_SIM_AIM_OFFSET_Y,
      input,
      world,
      anchorFinder
    );

    // 4. Populate InputSnapshot with zero-allocation aim rays & simulated pull velocities
    //    (preserving explicit synthetic QA overrides when provided)
    if (input.vrLeftAimOrigin === null) input.vrLeftAimOrigin = this.leftState.aimOrigin;
    if (input.vrLeftAimDir === null) input.vrLeftAimDir = this.leftState.aimDir;
    if (input.vrRightAimOrigin === null) input.vrRightAimOrigin = this.rightState.aimOrigin;
    if (input.vrRightAimDir === null) input.vrRightAimDir = this.rightState.aimDir;
    if (input.vrLeftHandVelocity === null) input.vrLeftHandVelocity = this.leftState.handVelocity;
    if (input.vrRightHandVelocity === null) input.vrRightHandVelocity = this.rightState.handVelocity;
  }

  private updateDesktopSimMountPose(
    dt: number,
    state: HandRuntimeState,
    mount: THREE.Group,
    input: InputSnapshot,
    sideSign: number // -1 left, +1 right
  ): void {
    // Smooth inertial sway driven by camera look deltas (input.lookDeltaX/Y are in radians)
    const swayAlpha = 1.0 - Math.exp(-dt * 10.0);
    const targetSwayX = clamp(-input.lookDeltaX * 0.35, -0.032, 0.032);
    const targetSwayY = clamp(input.lookDeltaY * 0.35, -0.028, 0.028);
    state.simSwayX += (targetSwayX - state.simSwayX) * swayAlpha;
    state.simSwayY += (targetSwayY - state.simSwayY) * swayAlpha;

    // Gentle athletic breathing & active-web forward reach
    const breathPhase = this.elapsedTime * 2.1 + (sideSign < 0 ? 0 : 0.7);
    const breathY = Math.sin(breathPhase) * 0.0045;
    const reach = state.thwipBlend;

    // Positioned cleanly in lower-left / lower-right foreground (y = -0.26, z = -0.34)
    // so both sculpted red-webbed hands, metallic wrist web-shooters & aim lasers
    // frame the Manhattan canyon cleanly like an AAA VR trailer!
    mount.position.set(
      sideSign * (DESKTOP_SIM_HAND_X - 0.028 * reach) + state.simSwayX,
      DESKTOP_SIM_HAND_Y + 0.042 * reach + breathY + state.simSwayY,
      DESKTOP_SIM_HAND_Z - 0.055 * reach
    );

    // Slight inward aim convergence + upward wrist pitch when aiming/firing toward Manhattan towers
    mount.rotation.set(
      0.13 + 0.16 * reach + state.simSwayY * 1.4,
      sideSign * (0.14 - 0.04 * reach) + state.simSwayX * 1.2,
      sideSign * (-0.08 + 0.06 * reach)
    );
  }

  private updateDesktopSimHandRay(
    dt: number,
    state: HandRuntimeState,
    handRig: HeroHandVisualRig,
    aimRig: HeroAimVisualRig,
    camWorldQuat: THREE.Quaternion,
    aimOffsetX: number,
    aimOffsetY: number,
    input: InputSnapshot,
    world: SpatialWorldQuery,
    anchorFinder: WebAnchorFinder
  ): void {
    // Exact spinneret world position
    handRig.nozzleAnchor.updateWorldMatrix(true, false);
    handRig.nozzleAnchor.getWorldPosition(state.aimOrigin);

    // Aim direction: left hand aims slightly left/center, right hand slightly right/center
    state.aimDir.set(aimOffsetX, aimOffsetY, -1.0).normalize().applyQuaternion(camWorldQuat);

    // Simulated physical arm pull-down velocity (lookDeltaY > 0 is pitching down in radians)
    if (state.swingHeld && Math.abs(input.lookDeltaY) > 1e-4) {
      // Frame-rate independent pull speed (~0.55m lever arm * rad/s -> m/s)
      const pullY = clamp(-(input.lookDeltaY / dt) * 0.75, -5.5, 5.5);
      this._tmpV1.set(0, pullY, 0);
      const smooth = 1.0 - Math.exp(-dt * 14.0);
      state.handVelocity.lerp(this._tmpV1, smooth);
    } else {
      const decay = 1.0 - Math.exp(-dt * 12.0);
      state.handVelocity.lerp(this._tmpV4.set(0, 0, 0), decay);
    }

    this.updateAimLockAndVisuals(dt, state, handRig, aimRig, world, anchorFinder);
    this.animateHandRig(dt, state, handRig);
  }

  // -------------------------------------------------------------------------
  // Anchor Querying, Diegetic Beams & 3D Building-Lock Target Rings
  // -------------------------------------------------------------------------

  private updateAimLockAndVisuals(
    dt: number,
    state: HandRuntimeState,
    handRig: HeroHandVisualRig,
    aimRig: HeroAimVisualRig,
    world: SpatialWorldQuery,
    anchorFinder: WebAnchorFinder
  ): void {
    const hit = anchorFinder.findVrAimAnchor(
      state.aimOrigin,
      state.aimDir,
      world,
      VR_MAX_AIM_DIST
    );

    state.prevLocked = state.locked;

    if (
      hit.found &&
      Number.isFinite(hit.point.x) &&
      Number.isFinite(hit.point.y) &&
      Number.isFinite(hit.point.z)
    ) {
      state.locked = true;
      state.anchorPos.copy(hit.point);

      if (hit.normal.lengthSq() > 1e-6) {
        state.anchorNormal.copy(hit.normal).normalize();
      } else {
        state.anchorNormal.copy(state.aimDir).negate().normalize();
      }

      state.hitDistance =
        Number.isFinite(hit.distance) && hit.distance > 0.1
          ? hit.distance
          : state.aimOrigin.distanceTo(state.anchorPos);

      const bid = hit.buildingId;
      // Trigger subtle haptic tick + visual lock flash when acquiring a new building anchor
      if (!state.prevLocked || (bid !== -1 && bid !== state.lockedBuildingId)) {
        state.lockFlash = 1.0;
        if (this.isPresenting()) {
          pulseGamepadHaptics(state.inputSource, 0.16, 16);
        }
      }
      state.lockedBuildingId = bid;
    } else {
      state.locked = false;
      state.lockedBuildingId = -1;
      state.hitDistance = VR_UNLOCKED_BEAM_LEN;
    }

    state.lockFlash = Math.max(0, state.lockFlash - dt * 4.2);

    // 1. Update sleek glowing diegetic aiming beam
    aimRig.beamMesh.visible = true;
    aimRig.beamMesh.position.copy(state.aimOrigin);

    if (state.locked) {
      this._tmpV1.subVectors(state.anchorPos, state.aimOrigin);
      const exactLen = Math.max(0.25, this._tmpV1.length());
      this._tmpV1.divideScalar(exactLen);
      this._tmpQ1.setFromUnitVectors(NEG_UNIT_Z, this._tmpV1);
      aimRig.beamMesh.quaternion.copy(this._tmpQ1);
      aimRig.beamMesh.scale.set(1.0 + 0.35 * state.lockFlash, 1.0 + 0.35 * state.lockFlash, exactLen);
    } else {
      this._tmpQ1.setFromUnitVectors(NEG_UNIT_Z, state.aimDir);
      aimRig.beamMesh.quaternion.copy(this._tmpQ1);
      aimRig.beamMesh.scale.set(0.75, 0.75, VR_UNLOCKED_BEAM_LEN);
    }

    aimRig.beamUniforms.uTime.value = this.elapsedTime;
    aimRig.beamUniforms.uLocked.value = state.locked ? 1.0 : 0.0;

    if (state.swingHeld) {
      // Dim targeting filament gently while the actual web strand is deployed
      aimRig.beamUniforms.uOpacity.value = state.locked ? 0.18 : 0.08;
      aimRig.beamUniforms.uColorCore.value.copy(this._colThwipWhite);
      aimRig.beamUniforms.uColorEdge.value.copy(this._colLockCyan);
    } else if (state.locked) {
      // Vivid cyan-to-gold energy filament when locked onto a real Manhattan skyscraper
      aimRig.beamUniforms.uOpacity.value = 0.56 + 0.24 * state.lockFlash;
      aimRig.beamUniforms.uColorCore.value.copy(this._colLockCyan);
      aimRig.beamUniforms.uColorEdge.value.copy(this._colLockGold);
    } else {
      // Subtle translucent ice-cyan search filament when scanning open sky
      aimRig.beamUniforms.uOpacity.value = 0.20;
      aimRig.beamUniforms.uColorCore.value.copy(this._colIdleCyan);
      aimRig.beamUniforms.uColorEdge.value.copy(this._colIdleCyan);
    }

    // 2. Update 3D Building-Lock Target Ring flush against the skyscraper facade
    if (state.locked) {
      aimRig.targetRoot.visible = true;
      // Offset 14cm off facade along outward surface normal to guarantee zero z-fighting
      aimRig.targetRoot.position
        .copy(state.anchorPos)
        .addScaledVector(state.anchorNormal, 0.14);

      // Orient reticle flush to building surface normal (safe antiparallel fallback)
      if (state.anchorNormal.z < -0.999) {
        aimRig.targetRoot.quaternion.set(0, 1, 0, 0);
      } else {
        aimRig.targetRoot.quaternion.setFromUnitVectors(UNIT_Z, state.anchorNormal);
      }

      // Distance-compensated crisp readable scale across 10m..115m avenues
      const baseScale = clamp(state.hitDistance * 0.023, 0.36, 2.35);
      const snapPop = 1.0 + 0.32 * state.lockFlash;
      const breath = 1.0 + 0.045 * Math.sin(this.elapsedTime * 6.5);
      const finalScale = baseScale * snapPop * breath;
      aimRig.targetRoot.scale.setScalar(finalScale);

      // Counter-rotating gyroscopic precision reticle rings
      aimRig.outerRing.rotation.z = this.elapsedTime * 1.15 * (state.side === 'left' ? 1 : -1);
      aimRig.innerRing.rotation.z = -this.elapsedTime * 1.9 * (state.side === 'left' ? 1 : -1);
      aimRig.diamondCore.rotation.z = Math.PI * 0.25 + this.elapsedTime * 0.7;

      const goldMix = 0.38 + 0.32 * Math.sin(this.elapsedTime * 5.0) + 0.30 * state.lockFlash;
      aimRig.outerMat.color.copy(this._colLockCyan).lerp(this._colLockGold, clamp(goldMix * 0.45, 0, 1));
      aimRig.innerMat.color.copy(this._colLockGold);
      aimRig.coreMat.color.copy(this._colThwipWhite);
      aimRig.outerMat.opacity = state.swingHeld ? 0.45 : 0.92;
      aimRig.innerMat.opacity = state.swingHeld ? 0.48 : 0.95;
      aimRig.coreMat.opacity = state.swingHeld ? 0.55 : 0.98;
      aimRig.haloUniforms.uTime.value = this.elapsedTime;
      aimRig.haloUniforms.uOpacity.value = state.swingHeld ? 0.32 : 0.78 + 0.22 * state.lockFlash;
    } else {
      aimRig.targetRoot.visible = false;
    }

    // 3. Update Wrist Web-Shooter Dorsal Telemetry LED & Muzzle Aperture Glow
    if (state.swingHeld) {
      handRig.ledMaterial.color.copy(this._colThwipWhite);
      handRig.ledMaterial.emissive.copy(this._colLockCyan);
      handRig.ledMaterial.emissiveIntensity = 3.4;
      handRig.muzzleGlowMaterial.color.copy(this._colThwipWhite);
      handRig.muzzleGlowMaterial.opacity = 0.95;
    } else if (state.locked) {
      this._tmpColor
        .copy(this._colLockCyan)
        .lerp(this._colLockGold, 0.45 + 0.35 * Math.sin(this.elapsedTime * 7.0));
      handRig.ledMaterial.color.copy(this._tmpColor);
      handRig.ledMaterial.emissive.copy(this._tmpColor);
      handRig.ledMaterial.emissiveIntensity = 2.6 + 1.1 * state.lockFlash;
      handRig.muzzleGlowMaterial.color.copy(this._tmpColor);
      handRig.muzzleGlowMaterial.opacity = 0.75 + 0.2 * state.lockFlash;
    } else {
      handRig.ledMaterial.color.copy(this._colIdleCyan);
      handRig.ledMaterial.emissive.copy(this._colIdleCyan);
      handRig.ledMaterial.emissiveIntensity = 1.4;
      handRig.muzzleGlowMaterial.color.copy(this._colIdleCyan);
      handRig.muzzleGlowMaterial.opacity = 0.32;
    }
  }

  // -------------------------------------------------------------------------
  // Procedural Finger THWIP Pose & Wrist Recoil Spring Animation
  // -------------------------------------------------------------------------

  private animateHandRig(dt: number, state: HandRuntimeState, rig: HeroHandVisualRig): void {
    // 1. Trigger crisp mechanical web-shooter kickback on press
    if (state.swingHeld && !state.prevSwingHeld) {
      state.recoilVel += 0.38;
    }

    // Damped spring recovery for wrist recoil
    const stiffness = 190.0;
    const damping = 22.0;
    const accel = -stiffness * state.recoilOffset - damping * state.recoilVel;
    state.recoilVel += accel * dt;
    state.recoilOffset = clamp(state.recoilOffset + state.recoilVel * dt, -0.008, 0.036);

    // Subtle high-frequency line-tension vibration while holding an active web
    const vib = state.swingHeld ? Math.sin(this.elapsedTime * 46.0) * 0.0011 : 0;
    rig.recoilGroup.position.set(vib, state.recoilOffset * 0.22, state.recoilOffset);
    rig.recoilGroup.rotation.x = state.recoilOffset * 3.8;

    // 2. Smooth blend into iconic Spider-Man THWIP finger gesture:
    // Middle + Ring fingers snap down onto the palm web-shooter trigger switch;
    // Index + Pinky + Thumb extend cleanly forward!
    const targetThwip = state.swingHeld ? 1.0 : state.locked ? 0.24 : 0.0;
    const thwipRate = targetThwip > state.thwipBlend ? 24.0 : 12.0;
    state.thwipBlend += (targetThwip - state.thwipBlend) * (1.0 - Math.exp(-dt * thwipRate));
    const t = state.thwipBlend;

    const f = rig.fingers;
    const isLeft = rig.side === 'left';
    const medialSign = isLeft ? 1 : -1;

    // Middle & Ring curl firmly inward into the palmar web-trigger button
    f.middle.proximal.rotation.x = f.middle.baseProxPitch - 1.38 * t;
    f.middle.distal.rotation.x = f.middle.baseDistPitch - 1.28 * t;

    f.ring.proximal.rotation.x = f.ring.baseProxPitch - 1.42 * t;
    f.ring.distal.rotation.x = f.ring.baseDistPitch - 1.30 * t;

    // Index & Pinky extend crisply upward/outward in classic hero silhouette
    f.index.proximal.rotation.x = f.index.baseProxPitch + 0.18 * t;
    f.index.proximal.rotation.y = f.index.baseProxYaw - 0.10 * medialSign * t;
    f.index.distal.rotation.x = f.index.baseDistPitch + 0.14 * t;

    f.pinky.proximal.rotation.x = f.pinky.baseProxPitch + 0.20 * t;
    f.pinky.proximal.rotation.y = f.pinky.baseProxYaw + 0.12 * medialSign * t;
    f.pinky.distal.rotation.x = f.pinky.baseDistPitch + 0.14 * t;

    // Thumb flares slightly outward for dynamic balance
    f.thumb.proximal.rotation.x = f.thumb.baseProxPitch + 0.10 * t;
    f.thumb.proximal.rotation.y = f.thumb.baseProxYaw - 0.14 * medialSign * t;
    f.thumb.distal.rotation.x = f.thumb.baseDistPitch + 0.10 * t;
  }

  // -------------------------------------------------------------------------
  // World-Space Hand Spinneret Nozzle Origin Query (Zero Allocations!)
  // -------------------------------------------------------------------------

  getHandOriginWorld(side: HandSide, out: THREE.Vector3): THREE.Vector3 {
    const isLeft = side === 'left';
    const rig = isLeft ? this.leftHandRig : this.rightHandRig;
    if (rig.root.visible) {
      rig.nozzleAnchor.updateWorldMatrix(true, false);
      rig.nozzleAnchor.getWorldPosition(out);

      // Weld diegetic aim laser beam to the post-camera live nozzle position (zero lag at high speed!)
      const aimRig = isLeft ? this.leftAimRig : this.rightAimRig;
      if (aimRig.beamMesh.visible) {
        const state = isLeft ? this.leftState : this.rightState;
        aimRig.beamMesh.position.copy(out);
        if (state.locked) {
          this._tmpV1.subVectors(state.anchorPos, out);
          const exactLen = Math.max(0.25, this._tmpV1.length());
          this._tmpV1.divideScalar(exactLen);
          this._tmpQ1.setFromUnitVectors(NEG_UNIT_Z, this._tmpV1);
          aimRig.beamMesh.quaternion.copy(this._tmpQ1);
          aimRig.beamMesh.scale.z = exactLen;
        } else if (this.isPresenting()) {
          this.controllers[state.controllerIndex].getWorldQuaternion(this._tmpQ1);
          aimRig.beamMesh.quaternion.copy(this._tmpQ1);
        } else if (this.simModeActive) {
          this.camera.getWorldQuaternion(this._tmpQ1);
          this._tmpV1
            .set(
              isLeft ? -DESKTOP_SIM_AIM_OFFSET_X : DESKTOP_SIM_AIM_OFFSET_X,
              DESKTOP_SIM_AIM_OFFSET_Y,
              -1.0
            )
            .normalize()
            .applyQuaternion(this._tmpQ1);
          this._tmpQ2.setFromUnitVectors(NEG_UNIT_Z, this._tmpV1);
          aimRig.beamMesh.quaternion.copy(this._tmpQ2);
        }
      }
      return out;
    }

    // Fallback offset in front of camera if queried outside VR / VR-sim mode
    this.camera.updateMatrixWorld(true);
    this.camera.getWorldPosition(out);
    this.camera.getWorldQuaternion(this._tmpQ1);
    const xSign = isLeft ? -1 : 1;
    this._tmpV1
      .set(xSign * DESKTOP_SIM_HAND_X, DESKTOP_SIM_HAND_Y, DESKTOP_SIM_HAND_Z)
      .applyQuaternion(this._tmpQ1);
    out.add(this._tmpV1);
    return out;
  }

  // -------------------------------------------------------------------------
  // Full GPU & DOM Resource Cleanup
  // -------------------------------------------------------------------------

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // End active XR session cleanly if presenting
    if (this.activeSession) {
      this.activeSession.removeEventListener('end', this.onSessionEndBound);
      void this.activeSession.end().catch(noop);
      this.activeSession = null;
    }

    // Remove DOM listeners
    const dom = this.renderer.domElement;
    dom.removeEventListener('mousedown', this.onCanvasMouseDownBound);
    dom.removeEventListener('contextmenu', this.onCanvasContextMenuBound);
    window.removeEventListener('mouseup', this.onWindowMouseUpBound);
    window.removeEventListener('blur', this.onWindowBlurBound);

    // Remove XR controller listeners
    for (let i = 0; i < this.controllerListeners.length; i++) {
      const entry = this.controllerListeners[i];
      entry.controller.removeEventListener('connected', entry.onConnected);
      entry.controller.removeEventListener('disconnected', entry.onDisconnected);
      entry.controller.removeEventListener('selectstart', entry.onSelectStart);
      entry.controller.removeEventListener('selectend', entry.onSelectEnd);
      entry.controller.removeEventListener('squeezestart', entry.onSqueezeStart);
      entry.controller.removeEventListener('squeezeend', entry.onSqueezeEnd);
    }
    this.controllerListeners.length = 0;

    // Detach objects cleanly from scene/camera
    this.scene.remove(
      this.leftAimRig.beamMesh,
      this.leftAimRig.targetRoot,
      this.rightAimRig.beamMesh,
      this.rightAimRig.targetRoot
    );
    this.camera.remove(this.simLeftMount, this.simRightMount, this.stereoVignette.mesh);

    if (this.camera.parent === this.rig) {
      this.scene.add(this.camera);
    }
    this.scene.remove(this.rig);

    // Dispose all procedural geometries, materials, and PBR textures
    const disposeHand = (rig: HeroHandVisualRig): void => {
      for (const g of rig.geometries) g.dispose();
      for (const m of rig.materials) m.dispose();
    };
    const disposeAim = (rig: HeroAimVisualRig): void => {
      for (const g of rig.geometries) g.dispose();
      for (const m of rig.materials) m.dispose();
    };

    disposeHand(this.leftHandRig);
    disposeHand(this.rightHandRig);
    disposeAim(this.leftAimRig);
    disposeAim(this.rightAimRig);

    this.stereoVignette.geometry.dispose();
    this.stereoVignette.material.dispose();

    for (const m of this.sharedMaterials.all) m.dispose();
    for (const t of this.textures.all) t.dispose();
  }
}
