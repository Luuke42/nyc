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
  redWebOrm: THREE.DataTexture;
  navyTechAlbedo: THREE.DataTexture;
  navyTechNormal: THREE.DataTexture;
  navyTechOrm: THREE.DataTexture;
  carbonAlbedo: THREE.DataTexture;
  carbonNormal: THREE.DataTexture;
  carbonOrm: THREE.DataTexture;
  gunmetalAlbedo: THREE.DataTexture;
  gunmetalNormal: THREE.DataTexture;
  gunmetalOrm: THREE.DataTexture;
  pearlAlbedo: THREE.DataTexture;
  pearlNormal: THREE.DataTexture;
  pearlOrm: THREE.DataTexture;
  all: THREE.DataTexture[];
}

interface HeroVrSharedMaterials {
  redWeb: THREE.MeshPhysicalMaterial;
  navyTech: THREE.MeshPhysicalMaterial;
  carbonGrip: THREE.MeshPhysicalMaterial;
  gunmetal: THREE.MeshPhysicalMaterial;
  pearlArmor: THREE.MeshPhysicalMaterial;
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
  handPos: THREE.Vector3;
  handVelocity: THREE.Vector3;
  // Diegetic combat target-lock override (set via setCombatTargetVisual)
  combatTargetActive: boolean;
  combatTargetPos: THREE.Vector3;
  // Previous rig-local position for physical velocity calculation
  hasPrevLocalPos: boolean;
  prevLocalPos: THREE.Vector3;
  // Procedural animation state
  thwipBlend: number;
  fistBlend: number;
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
// Procedural PS VR2 / Insomniac Triple-A 1024px PBR Suit Textures
// ---------------------------------------------------------------------------

/**
 * Evaluates a seamlessly periodic regular honeycomb micro-hex cell metric.
 * When `cols / rows ≈ sqrt(3)` (e.g. 48/28 = 1.7143 or 32/18 = 1.7778) and `cols` is even,
 * tiles with 100% continuity at both u=1.0 and u=0.5 (zero limb UV seams!).
 * Returns `edgeDist` in [0..0.5]: 0 on hex border groove, 0.5 at hex center.
 */
function evalPeriodicHexEdge(u: number, v: number, cols: number, rows: number): number {
  const gx = u * cols;
  const gy = v * rows;
  const aspectY = cols / rows;

  const ax = gx - Math.floor(gx) - 0.5;
  const ay = (gy - Math.floor(gy) - 0.5) * aspectY;

  const gxb = gx + 0.5;
  const gyb = gy + 0.5;
  const bx = gxb - Math.floor(gxb) - 0.5;
  const by = (gyb - Math.floor(gyb) - 0.5) * aspectY;

  const daSq = ax * ax + ay * ay;
  const dbSq = bx * bx + by * by;
  const dx = daSq <= dbSq ? ax : bx;
  const dy = daSq <= dbSq ? ay : by;

  const absX = dx < 0 ? -dx : dx;
  const absY = dy < 0 ? -dy : dy;
  // Exact pointy-top regular hexagon SDF (inradius = 0.5)
  const hexMetric = Math.max(absX, absX * 0.5 + absY * 0.8660254);
  return Math.max(0.0, 0.5 - hexMetric);
}

/**
 * Periodic 3x3 Sobel tangent-space normal map synthesis with crisp anisotropic filtering.
 */
function buildNormalDataTexture(
  height: Float32Array,
  size: number,
  strength: number,
  anisotropy = 8
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    const rowM = ym * size;
    const rowC = y * size;
    const rowP = yp * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;

      const tl = height[rowM + xm];
      const tc = height[rowM + x];
      const tr = height[rowM + xp];
      const ml = height[rowC + xm];
      const mr = height[rowC + xp];
      const bl = height[rowP + xm];
      const bc = height[rowP + x];
      const br = height[rowP + xp];

      // 3x3 Sobel gradient (normalized by 0.25 to match central-diff scale cleanly)
      const dx = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * 0.25 * strength;
      const dy = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * 0.25 * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;
      const idx = (rowC + x) * 4;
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
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function makeRgbaTexture(
  data: Uint8Array,
  size: number,
  colorSpace: THREE.ColorSpace,
  anisotropy = 8
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates high-frequency PBR textures (1024px crimson micro-hex + 512px navy/carbon/titanium + 256px pearl)
 * with Albedo, Sobel Normal, and glTF-packed ORM [AO/Rough/Metal] for PS VR2 / Insomniac AAA close-up hands.
 */
function createHeroSuitPBRTextures(): HeroVrTextureSet {
  const all: THREE.DataTexture[] = [];
  const TWO_PI = Math.PI * 2;

  // -------------------------------------------------------------------------
  // 1. 1024px Hero Crimson Micro-Hex Ballistic Cloth + Razor-Thin Metallic Gunmetal Webbing
  //    (48x28 exact regular honeycomb + woven nylon micro-twill + 8x8 catenary gunmetal spider-web lattice)
  // -------------------------------------------------------------------------
  const sRed = 1024;
  const redAlb = new Uint8Array(sRed * sRed * 4);
  const redOrm = new Uint8Array(sRed * sRed * 4);
  const redH = new Float32Array(sRed * sRed);
  for (let y = 0; y < sRed; y++) {
    const v = y / sRed;
    const rowOff = y * sRed;
    for (let x = 0; x < sRed; x++) {
      const u = x / sRed;

      // Exact regular micro-hex ballistic cloth weave (48 cols x 28 rows ≈ 1.7143 -> perfect hexagons)
      const hexEdge = evalPeriodicHexEdge(u, v, 48, 28);
      const hexPad = smoothstep(0.030, 0.125, hexEdge);
      const hexDome = smoothstep(0.030, 0.42, hexEdge);
      // Ultra-fine 1024px woven ballistic nylon fiber micro-twill inside each hex pod
      const fabricTwill =
        0.5 +
        0.24 * Math.sin((u * 192.0 + v * 192.0) * TWO_PI) +
        0.18 * Math.sin((u * 192.0 - v * 192.0) * TWO_PI) +
        0.08 * Math.sin((u * 256.0 + v * 128.0) * TWO_PI);
      const clothHeight = hexPad * (0.28 + 0.13 * hexDome) + fabricTwill * 0.055 * hexPad;

      // Razor-thin raised metallic gunmetal webbing lines:
      // 8 radial longitudinal spokes at uWebCell=0/1 + 8 curved catenary orb-web transverse arcs
      const uWebCell = (u * 8.0) % 1.0;
      const distU = uWebCell < 0.5 ? uWebCell : 1.0 - uWebCell;
      // Smooth parabolic spider-web catenary sag midway between spokes (uMid=0), sharp cusp at spokes (uMid=+-0.5)
      const uMid = uWebCell - 0.5;
      const catenarySag = 0.22 * (1.0 - 4.0 * uMid * uMid);
      const archSlope = -1.76 * uMid; // exact derivative d(catenarySag)/d(uWebCell)
      const vWebRaw = (v * 8.0 + catenarySag) % 1.0;
      const vWebCell = vWebRaw < 0 ? vWebRaw + 1.0 : vWebRaw;
      const distV = Math.abs(vWebCell - 0.5) / Math.hypot(1.0, archSlope);

      // Razor-thin metallic filament half-width (~1.05mm real-world width -> crisp 4.0px beveled ridge in 1024px)
      const halfW = 0.0155;
      const dWeb = distU < distV ? distU : distV;
      const webNorm = clamp(dWeb / halfW, 0.0, 1.0);
      const webMask = 1.0 - smoothstep(0.72, 1.04, dWeb / halfW);
      // Rounded convex beveled cylindrical metallic ridge profile
      const webRidge = webMask > 0.001 ? Math.sqrt(Math.max(0.0, 1.0 - webNorm * webNorm)) * webMask : 0.0;
      // Subtle recessed stitch channel hugging both flanks of every gunmetal webbing strand
      const stitchChannel =
        (1.0 - webMask) *
        (1.0 - smoothstep(halfW * 0.95, halfW * 2.35, dWeb)) *
        smoothstep(halfW * 0.72, halfW * 1.12, dWeb);

      // Rich deep Insomniac Advanced Suit crimson on hex cloth vs anodized metallic gunmetal webbing
      const clothAo = (0.71 + 0.29 * hexPad) * (0.93 + 0.07 * fabricTwill) * (1.0 - 0.36 * stitchChannel);
      const clothR = 0.79 * clothAo;
      const clothG = 0.090 * clothAo;
      const clothB = 0.126 * clothAo;

      // Dark anodized CNC gunmetal-titanium webbing with bright beveled crest reflection
      const gunCrest = 0.76 + 0.42 * webRidge;
      const gunR = 0.170 * gunCrest;
      const gunG = 0.192 * gunCrest;
      const gunB = 0.235 * gunCrest;

      const r = clothR * (1.0 - webMask) + gunR * webMask;
      const g = clothG * (1.0 - webMask) + gunG * webMask;
      const b = clothB * (1.0 - webMask) + gunB * webMask;

      const idx = rowOff + x;
      const o = idx * 4;
      redAlb[o] = Math.round(clamp(r * 255, 0, 255));
      redAlb[o + 1] = Math.round(clamp(g * 255, 0, 255));
      redAlb[o + 2] = Math.round(clamp(b * 255, 0, 255));
      redAlb[o + 3] = 255;

      // Sculpted heightfield: recessed stitch trough (-0.15), raised micro-hex cloth, proud metallic web ridge
      redH[idx] = clothHeight * (1.0 - webMask) - stitchChannel * 0.15 + webRidge * 0.96;

      // Packed glTF ORM: R = micro-AO, G = roughness (cloth ~0.55 matte vs gunmetal web ~0.18 crisp!), B = metalness
      const aoVal = clamp((0.77 + 0.23 * hexPad) * (1.0 - 0.32 * stitchChannel), 0.35, 1.0);
      const roughCloth = clamp(0.61 - 0.11 * hexPad - 0.05 * fabricTwill + 0.13 * stitchChannel, 0.35, 0.82);
      const roughGun = clamp(0.26 - 0.10 * webRidge, 0.13, 0.32);
      const roughVal = roughCloth * (1.0 - webMask) + roughGun * webMask;
      const metalVal = 0.06 * (1.0 - webMask) + 0.90 * webMask;

      redOrm[o] = Math.round(aoVal * 255);
      redOrm[o + 1] = Math.round(clamp(roughVal, 0.12, 0.90) * 255);
      redOrm[o + 2] = Math.round(clamp(metalVal, 0.0, 1.0) * 255);
      redOrm[o + 3] = 255;
    }
  }
  const redWebAlbedo = makeRgbaTexture(redAlb, sRed, THREE.SRGBColorSpace, 8);
  const redWebNormal = buildNormalDataTexture(redH, sRed, 7.2, 8);
  const redWebOrm = makeRgbaTexture(redOrm, sRed, THREE.NoColorSpace, 8);
  all.push(redWebAlbedo, redWebNormal, redWebOrm);

  // -------------------------------------------------------------------------
  // 2. 512px Hero Tactical Matte Navy Ripstop Micro-Hex + Double-Stitched Panel Seams
  // -------------------------------------------------------------------------
  const sNavy = 512;
  const navyAlb = new Uint8Array(sNavy * sNavy * 4);
  const navyOrm = new Uint8Array(sNavy * sNavy * 4);
  const navyH = new Float32Array(sNavy * sNavy);
  for (let y = 0; y < sNavy; y++) {
    const v = y / sNavy;
    const rowOff = y * sNavy;
    const seamDistV = Math.abs(((v * 4.0) % 1.0) - 0.5);
    for (let x = 0; x < sNavy; x++) {
      const u = x / sNavy;
      const seamDistU = Math.abs(((u * 4.0) % 1.0) - 0.5);
      const seamDist = seamDistU < seamDistV ? seamDistU : seamDistV;

      // Subtle sub-embossed ballistic micro-hex + high-density Kevlar ripstop grid
      const hexEdge = evalPeriodicHexEdge(u, v, 48, 28);
      const hexWeave = smoothstep(0.04, 0.20, hexEdge);
      const ripstopU = Math.abs(((u * 64.0) % 1.0) - 0.5) < 0.09 ? 1.0 : 0.0;
      const ripstopV = Math.abs(((v * 64.0) % 1.0) - 0.5) < 0.09 ? 1.0 : 0.0;
      const ripstop = ripstopU > ripstopV ? ripstopU : ripstopV;
      const fineTwill = 0.5 + 0.5 * Math.sin((u * 128.0 + v * 128.0) * TWO_PI);

      // Recessed architectural panel seam + flanking double-row tactical micro-stitching
      const seamRecess = 1.0 - smoothstep(0.004, 0.014, seamDist);
      const stitchBand =
        (1.0 - smoothstep(0.018, 0.025, Math.abs(seamDist - 0.028))) *
        smoothstep(0.35, 0.72, 0.5 + 0.5 * Math.sin((seamDistU < seamDistV ? v : u) * 180.0 * TWO_PI));

      const shade =
        (0.80 + 0.14 * hexWeave + 0.08 * ripstop + 0.04 * fineTwill) *
        (1.0 - 0.36 * seamRecess) +
        0.09 * stitchBand;

      const idx = rowOff + x;
      const o = idx * 4;
      navyAlb[o] = Math.round(clamp(0.105 * shade * 255, 0, 255));
      navyAlb[o + 1] = Math.round(clamp(0.205 * shade * 255, 0, 255));
      navyAlb[o + 2] = Math.round(clamp(0.445 * shade * 255, 0, 255));
      navyAlb[o + 3] = 255;

      navyH[idx] = 0.45 + 0.18 * hexWeave + 0.09 * ripstop + 0.04 * fineTwill - 0.42 * seamRecess + 0.16 * stitchBand;

      const aoVal = clamp(0.84 + 0.16 * hexWeave - 0.32 * seamRecess, 0.35, 1.0);
      const roughVal = clamp(0.62 - 0.10 * hexWeave - 0.08 * ripstop + 0.20 * seamRecess - 0.10 * stitchBand, 0.28, 0.88);
      const metalVal = clamp(0.08 + 0.08 * ripstop + 0.14 * stitchBand, 0.04, 0.30);

      navyOrm[o] = Math.round(aoVal * 255);
      navyOrm[o + 1] = Math.round(roughVal * 255);
      navyOrm[o + 2] = Math.round(metalVal * 255);
      navyOrm[o + 3] = 255;
    }
  }
  const navyTechAlbedo = makeRgbaTexture(navyAlb, sNavy, THREE.SRGBColorSpace);
  const navyTechNormal = buildNormalDataTexture(navyH, sNavy, 3.4);
  const navyTechOrm = makeRgbaTexture(navyOrm, sNavy, THREE.NoColorSpace);
  all.push(navyTechAlbedo, navyTechNormal, navyTechOrm);

  // -------------------------------------------------------------------------
  // 3. 512px Crisp 2x2 Woven Carbon-Fiber + Raised Micro-Hex Elastomer Grip Palms
  // -------------------------------------------------------------------------
  const sCarb = 512;
  const carbAlb = new Uint8Array(sCarb * sCarb * 4);
  const carbOrm = new Uint8Array(sCarb * sCarb * 4);
  const carbH = new Float32Array(sCarb * sCarb);
  for (let y = 0; y < sCarb; y++) {
    const v = y / sCarb;
    const rowOff = y * sCarb;
    for (let x = 0; x < sCarb; x++) {
      const u = x / sCarb;

      // Authentic 2x2 diagonal twill carbon-fiber tow weave (40 interlaced tows)
      const tu = u * 40.0;
      const tv = v * 40.0;
      const iu = Math.floor(tu);
      const iv = Math.floor(tv);
      const fu = tu - iu;
      const fv = tv - iv;
      // 2x2 twill step: shifts diagonally by 1 each row
      const twillPhase = ((iu + iv) & 3) < 2 ? 1.0 : 0.0;
      const warpProfile = Math.sin(fu * Math.PI);
      const weftProfile = Math.sin(fv * Math.PI);
      const fiberMicro =
        twillPhase > 0.5
          ? 0.5 + 0.5 * Math.sin(fv * 8.0 * TWO_PI)
          : 0.5 + 0.5 * Math.sin(fu * 8.0 * TWO_PI);
      const carbonTow =
        twillPhase > 0.5
          ? warpProfile * (0.78 + 0.22 * fiberMicro)
          : weftProfile * (0.72 + 0.28 * fiberMicro);

      // Raised tactile micro-hex elastomer grip nodules (32x18 periodic hexes) for crisp VR grip palms
      const gripEdge = evalPeriodicHexEdge(u, v, 32, 18);
      const gripPod = smoothstep(0.08, 0.19, gripEdge);
      const gripBevel = smoothstep(0.08, 0.34, gripEdge);

      // Subtle molded diagonal palm flex channels separating grip clusters
      const flexChannel = 1.0 - smoothstep(0.008, 0.022, Math.abs((((u + v) * 2.0) % 1.0) - 0.5));
      const activePod = gripPod * (1.0 - flexChannel);

      // Glossy woven carbon valleys vs deep charcoal-slate tactile rubber micro-hex grip pods
      const carbonTone = 0.085 + 0.095 * carbonTow + (twillPhase > 0.5 ? 0.028 : 0.0);
      const podTone = 0.115 + 0.045 * gripBevel;
      const tone = (carbonTone * (1.0 - activePod * 0.72) + podTone * (activePod * 0.72)) * (1.0 - 0.35 * flexChannel);

      const idx = rowOff + x;
      const o = idx * 4;
      carbAlb[o] = Math.round(clamp(tone * 0.90 * 255, 0, 255));
      carbAlb[o + 1] = Math.round(clamp(tone * 0.96 * 255, 0, 255));
      carbAlb[o + 2] = Math.round(clamp(tone * 1.12 * 255, 0, 255));
      carbAlb[o + 3] = 255;

      carbH[idx] = 0.24 * carbonTow + 0.54 * activePod * (0.70 + 0.30 * gripBevel) - 0.26 * flexChannel;

      const aoVal = clamp(0.75 + 0.25 * carbonTow - 0.30 * flexChannel, 0.30, 1.0);
      // Carbon weave is sleek & glossy (~0.22); raised grip pods are satin rubber (~0.48)
      const roughCarbon = clamp(0.29 - 0.11 * carbonTow, 0.16, 0.36);
      const roughPod = clamp(0.50 - 0.06 * gripBevel, 0.40, 0.58);
      const roughVal = roughCarbon * (1.0 - activePod) + roughPod * activePod + 0.22 * flexChannel;
      const metalVal = (0.44 * (0.7 + 0.3 * carbonTow)) * (1.0 - activePod) + 0.14 * activePod;

      carbOrm[o] = Math.round(aoVal * 255);
      carbOrm[o + 1] = Math.round(clamp(roughVal, 0.14, 0.85) * 255);
      carbOrm[o + 2] = Math.round(clamp(metalVal, 0.05, 0.60) * 255);
      carbOrm[o + 3] = 255;
    }
  }
  const carbonAlbedo = makeRgbaTexture(carbAlb, sCarb, THREE.SRGBColorSpace);
  const carbonNormal = buildNormalDataTexture(carbH, sCarb, 4.0);
  const carbonOrm = makeRgbaTexture(carbOrm, sCarb, THREE.NoColorSpace);
  all.push(carbonAlbedo, carbonNormal, carbonOrm);

  // -------------------------------------------------------------------------
  // 4. 512px Precision CNC Brushed Titanium for Wrist Web-Shooters
  //    (Anisotropic brush grain + chamfered panel grooves + diamond micro-knurling + Torx micro-fasteners)
  // -------------------------------------------------------------------------
  const sGun = 512;
  const gunAlb = new Uint8Array(sGun * sGun * 4);
  const gunOrm = new Uint8Array(sGun * sGun * 4);
  const gunH = new Float32Array(sGun * sGun);
  for (let y = 0; y < sGun; y++) {
    const v = y / sGun;
    const rowOff = y * sGun;
    // Multi-octave fine anisotropic circumferential CNC brush grain
    const brushA = Math.sin(v * 180.0 * TWO_PI + Math.sin(v * 29.0 * TWO_PI) * 1.4);
    const brushB = Math.sin(v * 340.0 * TWO_PI + Math.cos(v * 53.0 * TWO_PI) * 0.9);
    const brush = 0.5 + 0.30 * brushA + 0.20 * brushB;

    // Machined circumferential CNC panel grooves with bright chamfered lips
    const grooveCell = ((v * 6.0) % 1.0) - 0.5;
    const absGroove = Math.abs(grooveCell);
    const grooveFloor = 1.0 - smoothstep(0.010, 0.024, absGroove);
    const grooveChamfer =
      (1.0 - grooveFloor) * (1.0 - smoothstep(0.020, 0.044, absGroove));

    // Precision diamond micro-knurling grip band along mid-housing strip
    const knurlBand =
      smoothstep(0.38, 0.42, v) * (1.0 - smoothstep(0.58, 0.62, v));

    for (let x = 0; x < sGun; x++) {
      const u = x / sGun;

      // Cross-axis subtle CNC milling sheen variation
      const millGrain =
        0.5 +
        0.28 * Math.sin(u * 24.0 * TWO_PI + v * 12.0 * TWO_PI) +
        0.22 * Math.sin(u * 96.0 * TWO_PI);

      // Diamond micro-knurling pyramids in the knurl band
      let knurl = 0.0;
      if (knurlBand > 0.001) {
        const k1 = Math.abs((((u * 48.0 + v * 48.0) % 1.0) - 0.5) * 2.0);
        const k2 = Math.abs((((u * 48.0 - v * 48.0) % 1.0) - 0.5) * 2.0);
        knurl = (1.0 - Math.max(k1, k2)) * knurlBand;
      }

      // Recessed micro-fastener Torx bolts spaced evenly along housing flanges (8 around wrist)
      const boltU = ((u * 8.0) % 1.0) - 0.5;
      const boltV = ((v * 4.0) % 1.0) - 0.5;
      const boltR = Math.hypot(boltU * 0.65, boltV);
      const boltRing = 1.0 - smoothstep(0.048, 0.068, boltR);
      const boltSocket = 1.0 - smoothstep(0.018, 0.032, boltR);
      const boltRim = boltRing * (1.0 - boltSocket);

      // Subtle vertical seam splits separating wrist armor links (4 modular hinged segments)
      const linkDist = Math.abs(((u * 4.0) % 1.0) - 0.5);
      const linkSeam = 1.0 - smoothstep(0.004, 0.012, linkDist);

      const recess = Math.max(grooveFloor, Math.max(linkSeam, boltSocket * 0.92));
      const highlightEdge = Math.max(grooveChamfer, boltRim * 0.65);

      const shade =
        (0.84 + 0.14 * brush + 0.05 * millGrain + 0.15 * highlightEdge + 0.10 * knurl) *
        (1.0 - 0.66 * recess);

      const idx = rowOff + x;
      const o = idx * 4;
      // Sleek machined brushed dark-titanium albedo
      gunAlb[o] = Math.round(clamp(0.40 * shade * 255, 0, 255));
      gunAlb[o + 1] = Math.round(clamp(0.44 * shade * 255, 0, 255));
      gunAlb[o + 2] = Math.round(clamp(0.52 * shade * 255, 0, 255));
      gunAlb[o + 3] = 255;

      gunH[idx] =
        0.52 +
        0.10 * brush +
        0.26 * knurl +
        0.08 * highlightEdge -
        0.48 * grooveFloor -
        0.42 * linkSeam -
        0.38 * boltSocket;

      const aoVal = clamp(0.96 - 0.55 * recess - 0.14 * (1.0 - knurl) * knurlBand, 0.25, 1.0);
      // Normalized modulation factors so MeshPhysicalMaterial (roughness=0.24, metalness=0.92) hits exact PBR targets
      const roughMod = clamp(
        0.92 + 0.08 * (1.0 - brush) - 0.16 * highlightEdge + 0.14 * recess + 0.08 * knurlBand,
        0.72,
        1.0
      );
      const metalMod = clamp(1.0 - recess * 0.68, 0.30, 1.0);

      gunOrm[o] = Math.round(aoVal * 255);
      gunOrm[o + 1] = Math.round(roughMod * 255);
      gunOrm[o + 2] = Math.round(metalMod * 255);
      gunOrm[o + 3] = 255;
    }
  }
  const gunmetalAlbedo = makeRgbaTexture(gunAlb, sGun, THREE.SRGBColorSpace);
  const gunmetalNormal = buildNormalDataTexture(gunH, sGun, 3.6);
  const gunmetalOrm = makeRgbaTexture(gunOrm, sGun, THREE.NoColorSpace);
  all.push(gunmetalAlbedo, gunmetalNormal, gunmetalOrm);

  // -------------------------------------------------------------------------
  // 5. 256px Micro-Brushed Pearl-Titanium Armor (Knuckle Plate & Twin Cartridges)
  // -------------------------------------------------------------------------
  const sPearl = 256;
  const pearlAlb = new Uint8Array(sPearl * sPearl * 4);
  const pearlOrmBuf = new Uint8Array(sPearl * sPearl * 4);
  const pearlH = new Float32Array(sPearl * sPearl);
  for (let y = 0; y < sPearl; y++) {
    const v = y / sPearl;
    const rowOff = y * sPearl;
    const brush = 0.5 + 0.32 * Math.sin(v * 110.0 * TWO_PI) + 0.18 * Math.sin(v * 230.0 * TWO_PI + 0.7);
    const bandGroove = 1.0 - smoothstep(0.012, 0.026, Math.abs(((v * 3.0) % 1.0) - 0.5));
    for (let x = 0; x < sPearl; x++) {
      const u = x / sPearl;
      const micro = 0.5 + 0.5 * Math.sin(u * 32.0 * TWO_PI + v * 16.0 * TWO_PI);
      const shade = (0.90 + 0.08 * brush + 0.03 * micro) * (1.0 - 0.42 * bandGroove);

      const idx = rowOff + x;
      const o = idx * 4;
      pearlAlb[o] = Math.round(clamp(0.86 * shade * 255, 0, 255));
      pearlAlb[o + 1] = Math.round(clamp(0.90 * shade * 255, 0, 255));
      pearlAlb[o + 2] = Math.round(clamp(0.96 * shade * 255, 0, 255));
      pearlAlb[o + 3] = 255;

      pearlH[idx] = 0.5 + 0.08 * brush - 0.38 * bandGroove;

      // Normalized modulation factors so MeshPhysicalMaterial (roughness=0.22, metalness=0.42) hits exact PBR targets
      const roughMod = clamp(0.88 + 0.12 * (1.0 - brush) + 0.12 * bandGroove, 0.76, 1.0);
      const metalMod = clamp(1.0 - bandGroove * 0.48, 0.50, 1.0);
      pearlOrmBuf[o] = Math.round((0.95 - 0.35 * bandGroove) * 255);
      pearlOrmBuf[o + 1] = Math.round(roughMod * 255);
      pearlOrmBuf[o + 2] = Math.round(metalMod * 255);
      pearlOrmBuf[o + 3] = 255;
    }
  }
  const pearlAlbedo = makeRgbaTexture(pearlAlb, sPearl, THREE.SRGBColorSpace);
  const pearlNormal = buildNormalDataTexture(pearlH, sPearl, 2.2);
  const pearlOrm = makeRgbaTexture(pearlOrmBuf, sPearl, THREE.NoColorSpace);
  all.push(pearlAlbedo, pearlNormal, pearlOrm);

  return {
    redWebAlbedo,
    redWebNormal,
    redWebOrm,
    navyTechAlbedo,
    navyTechNormal,
    navyTechOrm,
    carbonAlbedo,
    carbonNormal,
    carbonOrm,
    gunmetalAlbedo,
    gunmetalNormal,
    gunmetalOrm,
    pearlAlbedo,
    pearlNormal,
    pearlOrm,
    all,
  };
}

function createHeroSharedMaterials(tex: HeroVrTextureSet): HeroVrSharedMaterials {
  // PS VR2 / Insomniac Triple-A MeshPhysicalMaterial suite with fabric sheen, clearcoat & ORM micro-detail
  const redWeb = new THREE.MeshPhysicalMaterial({
    map: tex.redWebAlbedo,
    normalMap: tex.redWebNormal,
    normalScale: new THREE.Vector2(1.22, 1.22),
    roughnessMap: tex.redWebOrm,
    metalnessMap: tex.redWebOrm,
    roughness: 1.0,
    metalness: 1.0,
    sheen: 0.62,
    sheenRoughness: 0.38,
    sheenColor: new THREE.Color(0xff5260),
    clearcoat: 0.16,
    clearcoatRoughness: 0.44,
    envMapIntensity: 1.25,
  });

  const navyTech = new THREE.MeshPhysicalMaterial({
    map: tex.navyTechAlbedo,
    normalMap: tex.navyTechNormal,
    normalScale: new THREE.Vector2(1.08, 1.08),
    roughnessMap: tex.navyTechOrm,
    metalnessMap: tex.navyTechOrm,
    roughness: 1.0,
    metalness: 1.0,
    sheen: 0.50,
    sheenRoughness: 0.44,
    sheenColor: new THREE.Color(0x3a6ce8),
    clearcoat: 0.10,
    clearcoatRoughness: 0.52,
    envMapIntensity: 1.18,
  });

  const carbonGrip = new THREE.MeshPhysicalMaterial({
    map: tex.carbonAlbedo,
    normalMap: tex.carbonNormal,
    normalScale: new THREE.Vector2(1.18, 1.18),
    roughnessMap: tex.carbonOrm,
    metalnessMap: tex.carbonOrm,
    roughness: 1.0,
    metalness: 1.0,
    clearcoat: 0.48,
    clearcoatRoughness: 0.28,
    sheen: 0.22,
    sheenRoughness: 0.42,
    sheenColor: new THREE.Color(0x7c90b2),
    envMapIntensity: 1.25,
  });

  const gunmetal = new THREE.MeshPhysicalMaterial({
    map: tex.gunmetalAlbedo,
    normalMap: tex.gunmetalNormal,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: tex.gunmetalOrm,
    metalnessMap: tex.gunmetalOrm,
    roughness: 0.24,
    metalness: 0.92,
    clearcoat: 0.45,
    clearcoatRoughness: 0.24,
    envMapIntensity: 1.45,
  });

  const pearlArmor = new THREE.MeshPhysicalMaterial({
    map: tex.pearlAlbedo,
    normalMap: tex.pearlNormal,
    normalScale: new THREE.Vector2(0.80, 0.80),
    roughnessMap: tex.pearlOrm,
    metalnessMap: tex.pearlOrm,
    roughness: 0.22,
    metalness: 0.42,
    clearcoat: 0.90,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.4,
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
 * Builds a crisp chamfered beveled armor plate in XZ plane arched gently along X (and optional Z slope).
 */
function buildBeveledPlateGeometry(
  outlineXZ: Array<[number, number]>,
  ySurface: number,
  thickness: number,
  bevelScale: number,
  archDropX: number,
  outwardSignY: number,
  slopeZ = 0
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
    const dropBase = -archDropX * (x - cx) * (x - cx) * outwardSignY + slopeZ * (z - cz);
    basePts.push(new THREE.Vector3(x, ySurface + dropBase, z));

    const tx = cx + (x - cx) * bevelScale;
    const tz = cz + (z - cz) * bevelScale;
    const dropTop = -archDropX * (tx - cx) * (tx - cx) * outwardSignY + slopeZ * (tz - cz);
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
      uvs.push(
        a.x * 12 + 0.5,
        a.z * 12 + 0.5,
        b.x * 12 + 0.5,
        b.z * 12 + 0.5,
        c.x * 12 + 0.5,
        c.z * 12 + 0.5
      );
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

  // Planar-UV top cap fan from centroid (seamless 2x2 woven carbon & brushed pearl orientation)
  const topCenter = new THREE.Vector3();
  for (let i = 0; i < n; i++) topCenter.add(topPts[i]);
  topCenter.divideScalar(n);

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const pA = outwardSignY > 0 ? topPts[i] : topPts[j];
    const pB = outwardSignY > 0 ? topPts[j] : topPts[i];
    positions.push(
      topCenter.x,
      topCenter.y,
      topCenter.z,
      pA.x,
      pA.y,
      pA.z,
      pB.x,
      pB.y,
      pB.z
    );
    uvs.push(
      topCenter.x * 12 + 0.5,
      topCenter.z * 12 + 0.5,
      pA.x * 12 + 0.5,
      pA.z * 12 + 0.5,
      pB.x * 12 + 0.5,
      pB.z * 12 + 0.5
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Merges multiple non-indexed BufferGeometries (with precomputed normals) into a single
 * non-indexed BufferGeometry (0 extra draw calls) and disposes the temporary inputs.
 */
function mergeNonIndexedGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (let i = 0; i < geos.length; i++) {
    totalVerts += geos[i].getAttribute('position').count;
  }
  const posArr = new Float32Array(totalVerts * 3);
  const nrmArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);

  let vertOff = 0;
  for (let i = 0; i < geos.length; i++) {
    const g = geos[i];
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    posArr.set(pos.array as Float32Array, vertOff * 3);
    nrmArr.set(nrm.array as Float32Array, vertOff * 3);
    uvArr.set(uv.array as Float32Array, vertOff * 2);
    vertOff += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nrmArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  return merged;
}

/**
 * Merges non-indexed beveled armor plates into an existing indexed multi-group BufferGeometry's
 * target material group so ZERO extra draw calls are added and both smooth & faceted normals stay crisp.
 */
function mergePlatesIntoMaterialGroup(
  baseGeo: THREE.BufferGeometry,
  plates: THREE.BufferGeometry[],
  targetMaterialIndex: number
): THREE.BufferGeometry {
  const basePos = baseGeo.getAttribute('position');
  const baseNrm = baseGeo.getAttribute('normal');
  const baseUv = baseGeo.getAttribute('uv');
  const baseIdx = baseGeo.getIndex();
  if (!basePos || !baseNrm || !baseUv || !baseIdx) {
    for (let i = 0; i < plates.length; i++) plates[i].dispose();
    return baseGeo;
  }

  let extraVerts = 0;
  for (let i = 0; i < plates.length; i++) {
    extraVerts += plates[i].getAttribute('position').count;
  }
  const totalVerts = basePos.count + extraVerts;
  const posArr = new Float32Array(totalVerts * 3);
  const nrmArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);

  posArr.set(basePos.array as Float32Array, 0);
  nrmArr.set(baseNrm.array as Float32Array, 0);
  uvArr.set(baseUv.array as Float32Array, 0);

  const extraIndices: number[] = [];
  let vertCursor = basePos.count;
  for (let i = 0; i < plates.length; i++) {
    const p = plates[i];
    const pPos = p.getAttribute('position');
    const pNrm = p.getAttribute('normal');
    const pUv = p.getAttribute('uv');
    posArr.set(pPos.array as Float32Array, vertCursor * 3);
    nrmArr.set(pNrm.array as Float32Array, vertCursor * 3);
    uvArr.set(pUv.array as Float32Array, vertCursor * 2);
    for (let k = 0; k < pPos.count; k++) {
      extraIndices.push(vertCursor + k);
    }
    vertCursor += pPos.count;
    p.dispose();
  }

  const mergedIndices: number[] = [];
  const merged = new THREE.BufferGeometry();
  const baseIdxArr = baseIdx.array;
  let appendedToExistingGroup = false;

  for (let g = 0; g < baseGeo.groups.length; g++) {
    const grp = baseGeo.groups[g];
    const groupStart = mergedIndices.length;
    const end = grp.start + grp.count;
    for (let k = grp.start; k < end; k++) {
      mergedIndices.push(baseIdxArr[k]);
    }
    if (grp.materialIndex === targetMaterialIndex && !appendedToExistingGroup) {
      for (let k = 0; k < extraIndices.length; k++) {
        mergedIndices.push(extraIndices[k]);
      }
      appendedToExistingGroup = true;
    }
    merged.addGroup(groupStart, mergedIndices.length - groupStart, grp.materialIndex);
  }

  if (!appendedToExistingGroup && extraIndices.length > 0) {
    const groupStart = mergedIndices.length;
    for (let k = 0; k < extraIndices.length; k++) {
      mergedIndices.push(extraIndices[k]);
    }
    merged.addGroup(groupStart, extraIndices.length, targetMaterialIndex);
  }

  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nrmArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  merged.setIndex(mergedIndices);
  baseGeo.dispose();
  return merged;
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
 * Builds an articulated rounded-tip sculpted finger phalanx segment along -Z
 * with >= 24 smooth radial segments, seamless 0.5-repeat UVs, and tactile carbon grip pads.
 */
function buildFingerSegmentGeometry(
  length: number,
  baseRadius: number,
  tipRadius: number,
  isDistalTip: boolean,
  radialSegs = 24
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
    // Seamless 0.5 circumferential repeat (24 exact hex cols & 4 web lines around finger) + isotropic V scale
    const vCoord = clamp(-z / 0.115, 0, 1.5);
    const ring: THREE.Vector3[] = [];
    const ruv: Array<[number, number]> = [];
    for (let s = 0; s < radialSegs; s++) {
      const a = (2 * Math.PI * s) / radialSegs;
      ring.push(new THREE.Vector3(Math.cos(a) * rx, Math.sin(a) * ry, z));
      ruv.push([(0.5 * s) / radialSegs, vCoord]);
    }
    ruv.push([0.5, vCoord]);
    rings.push(ring);
    uvs.push(ruv);
  }

  const fingerGeo = buildLoftedGeometry(
    rings,
    uvs,
    true,
    true,
    true,
    isDistalTip
      ? (ri, si) => {
          // Tactile carbon grip fingertip cap + palmar grip pad along underside of distal phalanx
          if (ri >= stations.length - 3) return 1;
          const phi = (2 * Math.PI * (si + 0.5)) / radialSegs;
          return Math.sin(phi) < -0.45 && ri >= 1 ? 1 : 0;
        }
      : (ri, si) => {
          // Palmar underside flex grip pad on proximal phalanx
          const phi = (2 * Math.PI * (si + 0.5)) / radialSegs;
          return Math.sin(phi) < -0.58 && ri >= 1 && ri <= 2 ? 1 : 0;
        }
  );

  if (isDistalTip) {
    return fingerGeo;
  }

  // Insomniac Advanced-Suit 2.0 beveled dark-carbon inter-knuckle flex-plates on proximal phalanges
  // (merged directly into Group 1 = carbonGrip -> ZERO extra draw calls!)
  const wBack = baseRadius * 0.64;
  const wMid = baseRadius * 0.78;
  const wFront = baseRadius * 0.56;
  const mcpFlexOutline: Array<[number, number]> = [
    [-wBack, baseRadius * 0.20],
    [wBack, baseRadius * 0.20],
    [wMid, -length * 0.14],
    [wFront, -length * 0.38],
    [-wFront, -length * 0.38],
    [-wMid, -length * 0.14],
  ];
  const mcpFlexPlate = buildBeveledPlateGeometry(
    mcpFlexOutline,
    baseRadius * 0.90,
    baseRadius * 0.25,
    0.74,
    0.54 / Math.max(baseRadius, 1e-4),
    1,
    0.045
  );

  const wPipBack = tipRadius * 0.56;
  const wPipMid = tipRadius * 0.72;
  const wPipFront = tipRadius * 0.52;
  const pipFlexOutline: Array<[number, number]> = [
    [-wPipBack, -length * 0.68],
    [wPipBack, -length * 0.68],
    [wPipMid, -length * 0.84],
    [wPipFront, -length * 0.98],
    [-wPipFront, -length * 0.98],
    [-wPipMid, -length * 0.84],
  ];
  const pipFlexPlate = buildBeveledPlateGeometry(
    pipFlexOutline,
    tipRadius * 0.86,
    tipRadius * 0.22,
    0.72,
    0.56 / Math.max(tipRadius, 1e-4),
    1
  );

  return mergePlatesIntoMaterialGroup(fingerGeo, [mcpFlexPlate, pipFlexPlate], 1);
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
    const vCoord = (0.345 - z) / 0.24; // exact 1:1 isotropic texel density for equilateral micro-hex cloth
    for (let s = 0; s < forearmSegs; s++) {
      const phi = (2 * Math.PI * s) / forearmSegs;
      ring.push(evalForearmPoint(z, phi, lateralSign, 0));
      ruv.push([s / forearmSegs, vCoord]);
    }
    ruv.push([1.0, vCoord]);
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

  // Dorsal Brushed-Titanium Telemetry Housing Bezel + Recessed Carbon Cradle + Micro-LED Status Bar
  const dorsalBezelOutline: Array<[number, number]> = [
    [-0.0175, 0.081],
    [0.0175, 0.081],
    [0.0205, 0.068],
    [0.0175, 0.057],
    [-0.0175, 0.057],
    [-0.0205, 0.068],
  ];
  const bezelGeo = buildBeveledPlateGeometry(dorsalBezelOutline, 0.0272, 0.0040, 0.78, 3.3, 1);
  geometries.push(bezelGeo);
  const bezelMesh = new THREE.Mesh(bezelGeo, sharedMats.gunmetal);
  bezelMesh.castShadow = true;
  recoilGroup.add(bezelMesh);

  const dorsalCradleOutline: Array<[number, number]> = [
    [-0.0135, 0.0765],
    [0.0135, 0.0765],
    [0.0150, 0.0615],
    [-0.0150, 0.0615],
  ];
  const cradleGeo = buildBeveledPlateGeometry(dorsalCradleOutline, 0.0298, 0.0022, 0.84, 3.1, 1);
  geometries.push(cradleGeo);
  const cradleMesh = new THREE.Mesh(cradleGeo, sharedMats.carbonGrip);
  recoilGroup.add(cradleMesh);

  const dorsalLedOutline: Array<[number, number]> = [
    [-0.0105, 0.0735],
    [0.0105, 0.0735],
    [0.0120, 0.0645],
    [-0.0120, 0.0645],
  ];
  const ledGeo = buildBeveledPlateGeometry(dorsalLedOutline, 0.0314, 0.0020, 0.74, 3.0, 1);
  geometries.push(ledGeo);
  const ledMesh = new THREE.Mesh(ledGeo, ledMaterial);
  recoilGroup.add(ledMesh);

  // Underside Precision CNC-Turned Brushed-Titanium Spinneret Barrel + Cooling Fins + Stepped Muzzle Crown (28 segs)
  const nozY = -0.032;
  const nozStations: Array<[number, number]> = [
    [0.088, 0.0058],
    [0.084, 0.0108],
    [0.074, 0.0108],
    [0.072, 0.0092], // machined radiator groove 1
    [0.068, 0.0108],
    [0.064, 0.0092], // machined radiator groove 2
    [0.060, 0.0106],
    [0.055, 0.0102],
    [0.051, 0.0076],
    [0.044, 0.0084], // stepped pressure collar
    [0.037, 0.0066],
    [0.030, 0.0056],
    [0.025, 0.0040], // chamfered muzzle crown
    [0.033, 0.0026], // recessed interior bore
  ];
  const nozzleGeo = buildZAxisLatheGeometry(nozStations, 0, nozY, 28, true, true);
  geometries.push(nozzleGeo);
  const nozzleMesh = new THREE.Mesh(nozzleGeo, sharedMats.gunmetal);
  recoilGroup.add(nozzleMesh);

  // Emissive Micro-Pressurization Aperture Ring inside Spinneret Muzzle
  const muzzleGlowGeo = new THREE.RingGeometry(0.0025, 0.0045, 24);
  geometries.push(muzzleGlowGeo);
  const muzzleGlowMesh = new THREE.Mesh(muzzleGlowGeo, muzzleGlowMaterial);
  muzzleGlowMesh.position.set(0, nozY, 0.0245);
  muzzleGlowMesh.rotation.y = Math.PI;
  recoilGroup.add(muzzleGlowMesh);

  // Twin Pressurized Pearl-Titanium Web-Fluid Cartridges + CNC Titanium Retention Clamps (24 radial segs)
  const cartStations: Array<[number, number]> = [
    [0.085, 0.0022],
    [0.081, 0.0047],
    [0.074, 0.0047],
    [0.072, 0.0043],
    [0.063, 0.0043],
    [0.061, 0.0047],
    [0.054, 0.0047],
    [0.050, 0.0024],
  ];
  const clampStationsA: Array<[number, number]> = [
    [0.0785, 0.0049],
    [0.0765, 0.0059],
    [0.0725, 0.0059],
    [0.0705, 0.0049],
  ];
  const clampStationsB: Array<[number, number]> = [
    [0.0625, 0.0049],
    [0.0605, 0.0059],
    [0.0565, 0.0059],
    [0.0545, 0.0049],
  ];
  for (const xOff of [-0.0155, 0.0155]) {
    const cartGeo = buildZAxisLatheGeometry(cartStations, xOff, nozY + 0.005, 24, true, true);
    geometries.push(cartGeo);
    const cartMesh = new THREE.Mesh(cartGeo, sharedMats.pearlArmor);
    recoilGroup.add(cartMesh);

    const clampAGeo = buildZAxisLatheGeometry(clampStationsA, xOff, nozY + 0.005, 24, false, false);
    const clampBGeo = buildZAxisLatheGeometry(clampStationsB, xOff, nozY + 0.005, 24, false, false);
    geometries.push(clampAGeo, clampBGeo);
    recoilGroup.add(new THREE.Mesh(clampAGeo, sharedMats.gunmetal));
    recoilGroup.add(new THREE.Mesh(clampBGeo, sharedMats.gunmetal));
  }

  // Palmar Brushed-Titanium Mechanical Pressure Actuator Linkage connecting palm trigger to spinneret
  const actuatorOutline: Array<[number, number]> = [
    [-0.0052, 0.048],
    [0.0052, 0.048],
    [0.0066, -0.004],
    [-0.0066, -0.004],
  ];
  const actuatorGeo = buildBeveledPlateGeometry(actuatorOutline, -0.0205, 0.0026, 0.72, 1.8, -1);
  geometries.push(actuatorGeo);
  const actuatorMesh = new THREE.Mesh(actuatorGeo, sharedMats.gunmetal);
  recoilGroup.add(actuatorMesh);

  // Exact world-origin anchor right at the spinneret muzzle tip
  const nozzleAnchor = new THREE.Object3D();
  nozzleAnchor.name = `WebNozzle_${side}`;
  nozzleAnchor.position.set(0, nozY, 0.022);
  recoilGroup.add(nozzleAnchor);

  // -------------------------------------------------------------------------
  // 3. Sculpted Gloved Palm + Crisp Carbon Grip Pad + Layered Pearl Knuckle Armor (28 segs)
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
    const vCoord = (0.038 - z) / 0.21; // seamless 1:1 isotropic texel density matching forearm micro-hex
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
      ruv.push([s / palmSegs, vCoord]);
    }
    ruv.push([1.0, vCoord]);
    pRings.push(ring);
    pUvs.push(ruv);
  }
  const palmGeo = buildLoftedGeometry(pRings, pUvs, true, true, true, (ri, si) => {
    const phi = (2 * Math.PI * (si + 0.5)) / palmSegs;
    // Full ergonomic woven-carbon tactile grip palm extending up to metacarpal knuckle pads
    if (Math.sin(phi) < -0.24 && ri >= 1 && ri <= 4) return 1; // carbonGrip palm pad
    return 0; // redWeb
  });
  geometries.push(palmGeo);
  const palmMesh = new THREE.Mesh(palmGeo, [sharedMats.redWeb, sharedMats.carbonGrip]);
  palmMesh.castShadow = true;
  recoilGroup.add(palmMesh);

  // Dark Woven-Carbon Recessed Socket Trim under Dorsal Knuckle Armor Plate
  // + Twin Beveled Dorsal Metacarpal Suit-Seam Strips (merged cleanly -> 0 extra draw calls!)
  const knuckleTrimOutline: Array<[number, number]> = [
    [-0.030, -0.010],
    [0.030, -0.010],
    [0.036, -0.036],
    [0.026, -0.051],
    [-0.026, -0.051],
    [-0.036, -0.036],
  ];
  const knuckleTrimBaseGeo = buildBeveledPlateGeometry(
    knuckleTrimOutline,
    0.0162,
    0.0022,
    0.84,
    2.9,
    1
  );
  const seamRailLeftOutline: Array<[number, number]> = [
    [-0.019, 0.026],
    [-0.011, 0.026],
    [-0.014, -0.012],
    [-0.024, -0.012],
  ];
  const seamRailRightOutline: Array<[number, number]> = [
    [0.011, 0.026],
    [0.019, 0.026],
    [0.024, -0.012],
    [0.014, -0.012],
  ];
  const seamRailLeftGeo = buildBeveledPlateGeometry(
    seamRailLeftOutline,
    0.0174,
    0.0022,
    0.72,
    3.0,
    1,
    0.105
  );
  const seamRailRightGeo = buildBeveledPlateGeometry(
    seamRailRightOutline,
    0.0174,
    0.0022,
    0.72,
    3.0,
    1,
    0.105
  );
  const knuckleTrimGeo = mergeNonIndexedGeometries([
    knuckleTrimBaseGeo,
    seamRailLeftGeo,
    seamRailRightGeo,
  ]);
  geometries.push(knuckleTrimGeo);
  const knuckleTrimMesh = new THREE.Mesh(knuckleTrimGeo, sharedMats.carbonGrip);
  recoilGroup.add(knuckleTrimMesh);

  // Beveled Brushed Pearl-Titanium Dorsal Knuckle Armor Plate
  const knuckleOutline: Array<[number, number]> = [
    [-0.026, -0.014],
    [0.026, -0.014],
    [0.032, -0.036],
    [0.022, -0.048],
    [-0.022, -0.048],
    [-0.032, -0.036],
  ];
  const knuckleGeo = buildBeveledPlateGeometry(knuckleOutline, 0.0180, 0.0034, 0.78, 2.8, 1);
  geometries.push(knuckleGeo);
  const knuckleMesh = new THREE.Mesh(knuckleGeo, sharedMats.pearlArmor);
  recoilGroup.add(knuckleMesh);

  // Palmar Web-Shooter Trigger Switch Button (pressed by middle & ring fingers!)
  const triggerOutline: Array<[number, number]> = [
    [-0.0095, -0.005],
    [0.0095, -0.005],
    [0.0115, -0.025],
    [-0.0115, -0.025],
  ];
  const triggerGeo = buildBeveledPlateGeometry(triggerOutline, -0.0165, 0.0032, 0.72, 1.5, -1);
  geometries.push(triggerGeo);
  const triggerMesh = new THREE.Mesh(triggerGeo, sharedMats.gunmetal);
  recoilGroup.add(triggerMesh);

  // -------------------------------------------------------------------------
  // 4. Five Articulated Sculpted Fingers (2-joint each, 24 radial segs, carbon tactile pads)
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

    const proxGeo = buildFingerSegmentGeometry(proxLen, baseR, baseR * 0.86, false, 24);
    geometries.push(proxGeo);
    const proxMesh = new THREE.Mesh(proxGeo, [sharedMats.redWeb, sharedMats.carbonGrip]);
    proximal.add(proxMesh);

    const distal = new THREE.Group();
    distal.name = `${name}Dist_${side}`;
    distal.position.set(0, 0, -proxLen);
    distal.rotation.set(baseDistPitch, 0, 0);
    proximal.add(distal);

    const distGeo = buildFingerSegmentGeometry(distLen, baseR * 0.85, baseR * 0.70, true, 24);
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
        vec3 nRaw = normalMatrix * normal;
        vec3 vRaw = -mvPos.xyz;
        vec3 nrm = dot(nRaw, nRaw) > 1e-8 ? normalize(nRaw) : vec3(0.0, 0.0, 1.0);
        vec3 viewDir = dot(vRaw, vRaw) > 1e-8 ? normalize(vRaw) : vec3(0.0, 0.0, 1.0);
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
        float radialCore = pow(max(clamp(vViewDot, 0.0, 1.0), 0.0001), 1.35);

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
        float ringDelta = (r - 0.56) * 8.0;
        float ringWave = exp(-(ringDelta * ringDelta)) * 0.65;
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
  private prevVrLeftSecondaryHeld = false;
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
  private readonly _colHaloCyan = new THREE.Color(0x28f2ff);
  private readonly _colHaloGold = new THREE.Color(0xffcc44);
  private readonly _colCombatCrimson = new THREE.Color(0xff2842);
  private readonly _colCombatGold = new THREE.Color(0xffc93c);
  private readonly _colCombatCore = new THREE.Color(0xfff1cc);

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
      handPos: new THREE.Vector3(),
      handVelocity: new THREE.Vector3(),
      combatTargetActive: false,
      combatTargetPos: new THREE.Vector3(),
      hasPrevLocalPos: false,
      prevLocalPos: new THREE.Vector3(),
      thwipBlend: 0,
      fistBlend: 0,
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
      st.combatTargetActive = false;
      st.lockFlash = 0;
      st.thwipBlend = 0;
      st.fistBlend = 0;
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
    this.leftState.combatTargetActive = false;
    this.leftState.hasPrevLocalPos = false;
    this.leftState.thwipBlend = 0;
    this.leftState.fistBlend = 0;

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
    this.rightState.combatTargetActive = false;
    this.rightState.hasPrevLocalPos = false;
    this.rightState.thwipBlend = 0;
    this.rightState.fistBlend = 0;

    this.prevVrJumpHeld = false;
    this.prevVrSecondaryHeld = false;
    this.prevVrLeftSecondaryHeld = false;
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
      this.leftState.combatTargetActive = false;
      this.rightState.combatTargetActive = false;
      this.leftState.thwipBlend = 0;
      this.leftState.fistBlend = 0;
      this.rightState.thwipBlend = 0;
      this.rightState.fistBlend = 0;
      this.prevVrJumpHeld = false;
      this.prevVrSecondaryHeld = false;
      this.prevVrLeftSecondaryHeld = false;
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
      input.vrLeftHandPos = null;
      input.vrRightHandPos = null;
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
    //    - Y (left buttons[5]) = Combat Dodge (edge press) + Toggle Web-Wings Glide / Web-Zip outside combat
    //    - B (right buttons[5]) = Toggle Web-Wings Glide (or Web-Zip on quick tap while holding forward!)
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

    const leftSecondaryNow = isXrButtonPressed(leftGp, 5);
    const rightSecondaryNow = isXrButtonPressed(rightGp, 5);
    const secondaryNow = leftSecondaryNow || rightSecondaryNow;

    // Left Y (buttons[5]) edge press emits zero-latency combat dodge without breaking Glide/Zip
    if (leftSecondaryNow && !this.prevVrLeftSecondaryHeld) {
      input.dodgePressed = true;
    }
    this.prevVrLeftSecondaryHeld = leftSecondaryNow;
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

    // 6. Write zero-allocation world-space VR aim, hand positions & physical hand velocities into InputSnapshot
    //    only for controllers that have reported a valid tracked pose (preserving synthetic QA overrides)
    if (leftTracked) {
      if (input.vrLeftAimOrigin === null) input.vrLeftAimOrigin = this.leftState.aimOrigin;
      if (input.vrLeftAimDir === null) input.vrLeftAimDir = this.leftState.aimDir;
      if (input.vrLeftHandVelocity === null) input.vrLeftHandVelocity = this.leftState.handVelocity;
      if (input.vrLeftHandPos == null) input.vrLeftHandPos = this.leftState.handPos;
    }
    if (rightTracked) {
      if (input.vrRightAimOrigin === null) input.vrRightAimOrigin = this.rightState.aimOrigin;
      if (input.vrRightAimDir === null) input.vrRightAimDir = this.rightState.aimDir;
      if (input.vrRightHandVelocity === null) input.vrRightHandVelocity = this.rightState.handVelocity;
      if (input.vrRightHandPos == null) input.vrRightHandPos = this.rightState.handPos;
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

    // 2. Compute exact world-space spinneret origin, hand position & forward aim direction
    handRig.nozzleAnchor.updateWorldMatrix(true, false);
    handRig.nozzleAnchor.getWorldPosition(state.aimOrigin);
    state.handPos.copy(state.aimOrigin);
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

    // 4. Populate InputSnapshot with zero-allocation aim rays, hand positions & simulated pull velocities
    //    (preserving explicit synthetic QA overrides when provided)
    if (input.vrLeftAimOrigin === null) input.vrLeftAimOrigin = this.leftState.aimOrigin;
    if (input.vrLeftAimDir === null) input.vrLeftAimDir = this.leftState.aimDir;
    if (input.vrRightAimOrigin === null) input.vrRightAimOrigin = this.rightState.aimOrigin;
    if (input.vrRightAimDir === null) input.vrRightAimDir = this.rightState.aimDir;
    if (input.vrLeftHandVelocity === null) input.vrLeftHandVelocity = this.leftState.handVelocity;
    if (input.vrRightHandVelocity === null) input.vrRightHandVelocity = this.rightState.handVelocity;
    if (input.vrLeftHandPos == null) input.vrLeftHandPos = this.leftState.handPos;
    if (input.vrRightHandPos == null) input.vrRightHandPos = this.rightState.handPos;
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
    // Exact spinneret world position & hand world position
    handRig.nozzleAnchor.updateWorldMatrix(true, false);
    handRig.nozzleAnchor.getWorldPosition(state.aimOrigin);
    state.handPos.copy(state.aimOrigin);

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
    const extVel = state.side === 'left' ? input.vrLeftHandVelocity : input.vrRightHandVelocity;
    this.animateHandRig(dt, state, handRig, extVel);
  }

  // -------------------------------------------------------------------------
  // Diegetic VR Combat Target-Lock Visual Override (Zero Allocations!)
  // -------------------------------------------------------------------------

  /**
   * Shifts the specified hand's VR aim beam, 3D lock reticle & wrist LED to vivid crimson-gold
   * when aimed at an enemy; reverts immediately to electric-cyan building lock when `null`.
   */
  setCombatTargetVisual(side: HandSide, enemyWorldPos: THREE.Vector3 | null): void {
    if (this.disposed) return;
    const isLeft = side === 'left';
    const state = isLeft ? this.leftState : this.rightState;
    const handRig = isLeft ? this.leftHandRig : this.rightHandRig;
    const aimRig = isLeft ? this.leftAimRig : this.rightAimRig;

    const validTarget =
      enemyWorldPos !== null &&
      Number.isFinite(enemyWorldPos.x) &&
      Number.isFinite(enemyWorldPos.y) &&
      Number.isFinite(enemyWorldPos.z);

    if (validTarget) {
      const newlyLocked = !state.combatTargetActive;
      const switchedTarget =
        !newlyLocked && state.combatTargetPos.distanceToSquared(enemyWorldPos) > 1.2 * 1.2;
      state.combatTargetActive = true;
      state.combatTargetPos.copy(enemyWorldPos);
      if (newlyLocked || switchedTarget) {
        state.lockFlash = 1.0;
        if (this.isPresenting()) {
          pulseGamepadHaptics(state.inputSource, 0.22, 18);
        }
      }
    } else {
      state.combatTargetActive = false;
    }

    // Apply immediately so same-frame EnemyManager updates after sampleIntoInput() have zero latency
    if (handRig.root.visible) {
      this.applyAimVisuals(state, handRig, aimRig);
    }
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
      if (!state.combatTargetActive && (!state.prevLocked || (bid !== -1 && bid !== state.lockedBuildingId))) {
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

    this.applyAimVisuals(state, handRig, aimRig);
  }

  private applyAimVisuals(
    state: HandRuntimeState,
    handRig: HeroHandVisualRig,
    aimRig: HeroAimVisualRig
  ): void {
    const combatLock = state.combatTargetActive;
    const buildingLock = !combatLock && state.locked;

    // 1. Update sleek glowing diegetic aiming beam
    aimRig.beamMesh.visible = true;
    aimRig.beamMesh.position.copy(state.aimOrigin);

    let combatDist = VR_UNLOCKED_BEAM_LEN;
    if (combatLock) {
      this._tmpV1.subVectors(state.combatTargetPos, state.aimOrigin);
      const exactLen = Math.max(0.25, this._tmpV1.length());
      combatDist = exactLen;
      this._tmpV1.divideScalar(exactLen);
      this._tmpQ1.setFromUnitVectors(NEG_UNIT_Z, this._tmpV1);
      aimRig.beamMesh.quaternion.copy(this._tmpQ1);
      const beamRadiusScale = 1.08 + 0.38 * state.lockFlash;
      aimRig.beamMesh.scale.set(beamRadiusScale, beamRadiusScale, exactLen);
    } else if (buildingLock) {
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
    aimRig.beamUniforms.uLocked.value = combatLock || buildingLock ? 1.0 : 0.0;

    if (combatLock) {
      // Vivid crimson-gold combat target lock beam for unmistakable wrist impact-web aiming
      aimRig.beamUniforms.uOpacity.value = state.swingHeld
        ? 0.32
        : 0.72 + 0.24 * state.lockFlash;
      aimRig.beamUniforms.uColorCore.value.copy(this._colCombatCrimson);
      aimRig.beamUniforms.uColorEdge.value.copy(this._colCombatGold);
    } else if (state.swingHeld) {
      // Dim targeting filament gently while the actual web strand is deployed
      aimRig.beamUniforms.uOpacity.value = buildingLock ? 0.18 : 0.08;
      aimRig.beamUniforms.uColorCore.value.copy(this._colThwipWhite);
      aimRig.beamUniforms.uColorEdge.value.copy(this._colLockCyan);
    } else if (buildingLock) {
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

    // 2. Update 3D Target Reticle (Crimson-Gold Enemy Lock OR Electric-Cyan Skyscraper Lock)
    if (combatLock) {
      aimRig.targetRoot.visible = true;
      // Face wrist cleanly and float 38cm in front of enemy torso/armor to prevent mesh clipping
      this._tmpV2.copy(this._tmpV1).negate();
      aimRig.targetRoot.position
        .copy(state.combatTargetPos)
        .addScaledVector(this._tmpV2, Math.min(0.38, combatDist * 0.25));

      if (this._tmpV2.z < -0.999) {
        aimRig.targetRoot.quaternion.set(0, 1, 0, 0);
      } else {
        aimRig.targetRoot.quaternion.setFromUnitVectors(UNIT_Z, this._tmpV2);
      }

      const baseScale = clamp(combatDist * 0.032, 0.26, 1.35);
      const snapPop = 1.0 + 0.36 * state.lockFlash;
      const breath = 1.0 + 0.06 * Math.sin(this.elapsedTime * 9.5);
      aimRig.targetRoot.scale.setScalar(baseScale * snapPop * breath);

      // High-energy counter-rotating combat lock reticle rings
      const sideSign = state.side === 'left' ? 1 : -1;
      aimRig.outerRing.rotation.z = this.elapsedTime * 1.75 * sideSign;
      aimRig.innerRing.rotation.z = -this.elapsedTime * 2.65 * sideSign;
      aimRig.diamondCore.rotation.z = Math.PI * 0.25 + this.elapsedTime * 1.2;

      const goldMix = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(this.elapsedTime * 8.5)) + 0.25 * state.lockFlash;
      aimRig.outerMat.color
        .copy(this._colCombatCrimson)
        .lerp(this._colCombatGold, clamp(goldMix * 0.42, 0, 1));
      aimRig.innerMat.color.copy(this._colCombatGold);
      aimRig.coreMat.color.copy(this._colCombatCore);
      aimRig.outerMat.opacity = state.swingHeld ? 0.62 : 0.96;
      aimRig.innerMat.opacity = state.swingHeld ? 0.66 : 0.98;
      aimRig.coreMat.opacity = state.swingHeld ? 0.72 : 1.0;
      aimRig.haloUniforms.uColorA.value.copy(this._colCombatCrimson);
      aimRig.haloUniforms.uColorB.value.copy(this._colCombatGold);
      aimRig.haloUniforms.uTime.value = this.elapsedTime;
      aimRig.haloUniforms.uOpacity.value = state.swingHeld ? 0.45 : 0.88 + 0.22 * state.lockFlash;
    } else if (buildingLock) {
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
      aimRig.haloUniforms.uColorA.value.copy(this._colHaloCyan);
      aimRig.haloUniforms.uColorB.value.copy(this._colHaloGold);
      aimRig.haloUniforms.uTime.value = this.elapsedTime;
      aimRig.haloUniforms.uOpacity.value = state.swingHeld ? 0.32 : 0.78 + 0.22 * state.lockFlash;
    } else {
      aimRig.targetRoot.visible = false;
    }

    // 3. Update Wrist Web-Shooter Dorsal Telemetry LED & Muzzle Aperture Glow
    if (combatLock) {
      this._tmpColor
        .copy(this._colCombatCrimson)
        .lerp(this._colCombatGold, 0.35 + 0.35 * Math.sin(this.elapsedTime * 9.0));
      handRig.ledMaterial.color.copy(this._tmpColor);
      handRig.ledMaterial.emissive.copy(this._tmpColor);
      handRig.ledMaterial.emissiveIntensity = 3.0 + 1.2 * state.lockFlash;
      handRig.muzzleGlowMaterial.color.copy(this._tmpColor);
      handRig.muzzleGlowMaterial.opacity = 0.88 + 0.12 * state.lockFlash;
    } else if (state.swingHeld) {
      handRig.ledMaterial.color.copy(this._colThwipWhite);
      handRig.ledMaterial.emissive.copy(this._colLockCyan);
      handRig.ledMaterial.emissiveIntensity = 3.4;
      handRig.muzzleGlowMaterial.color.copy(this._colThwipWhite);
      handRig.muzzleGlowMaterial.opacity = 0.95;
    } else if (buildingLock) {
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
  // Procedural Finger THWIP, Combat Fist & Organic Idle Pose + Wrist Recoil
  // -------------------------------------------------------------------------

  private animateHandRig(
    dt: number,
    state: HandRuntimeState,
    rig: HeroHandVisualRig,
    externalVel: THREE.Vector3 | null = null
  ): void {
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

    // 2. Dynamic Combat Fist + Iconic Spider-Man THWIP + Relaxed Anatomical Idle:
    //    - Active web-shooting / trigger pull ALWAYS owns the hand with the iconic two-finger THWIP.
    //    - Physical VR punches (> 1.65 m/s) or grip clenches (without shooting) snap cleanly into a
    //      tight anatomical hero combat fist instead of punching with splayed thwip fingers!
    const isActivelyThwipping = state.swingHeld || state.triggerHeld;
    const punchSpeedSq = Math.max(
      state.handVelocity.lengthSq(),
      externalVel ? externalVel.lengthSq() : 0
    );
    const isPunchOrGripFist =
      !isActivelyThwipping &&
      (punchSpeedSq > 1.65 * 1.65 || state.gripHeld);

    const targetThwip = isActivelyThwipping
      ? 1.0
      : isPunchOrGripFist
        ? 0.0
        : state.combatTargetActive
          ? 0.42
          : state.locked
            ? 0.24
            : 0.0;
    const thwipRate = targetThwip > state.thwipBlend ? 24.0 : 12.0;
    state.thwipBlend += (targetThwip - state.thwipBlend) * (1.0 - Math.exp(-dt * thwipRate));

    const targetFist = targetThwip > 0.1 ? 0.0 : isPunchOrGripFist ? 1.0 : 0.0;
    const fistRate = targetFist > state.fistBlend ? 26.0 : 10.0;
    state.fistBlend += (targetFist - state.fistBlend) * (1.0 - Math.exp(-dt * fistRate));

    // Convex blend weights across Relaxed Idle (wi), THWIP (wt), and Combat Fist (wk)
    const rawT = state.thwipBlend;
    const rawK = state.fistBlend;
    const sumTK = rawT + rawK;
    let wt: number;
    let wk: number;
    let wi: number;
    if (sumTK > 1.0) {
      const invSum = 1.0 / sumTK;
      wt = rawT * invSum;
      wk = rawK * invSum;
      wi = 0.0;
    } else {
      wt = rawT;
      wk = rawK;
      wi = 1.0 - sumTK;
    }

    const f = rig.fingers;
    const isLeft = rig.side === 'left';
    const medialSign = isLeft ? 1 : -1;

    // Organic anatomical micro-breathing cascade across relaxed fingers (staggered L/R & index -> pinky)
    const breathPhase = this.elapsedTime * 1.9 + (isLeft ? 0.0 : 1.15);
    const bIdx = Math.sin(breathPhase);
    const bMid = Math.sin(breathPhase + 0.35);
    const bRng = Math.sin(breathPhase + 0.70);
    const bPnk = Math.sin(breathPhase + 1.05);
    const bThm = Math.sin(breathPhase - 0.30);

    // Index: relaxed slight curve -> crisp forward THWIP extension -> tight combat fist curl
    const idxIdleProxX = f.index.baseProxPitch - 0.08 + bIdx * 0.028;
    const idxIdleDistX = f.index.baseDistPitch - 0.10 + bIdx * 0.038;
    f.index.proximal.rotation.x =
      wi * idxIdleProxX + wt * (f.index.baseProxPitch + 0.18) + wk * -1.52;
    f.index.proximal.rotation.y =
      wi * f.index.baseProxYaw +
      wt * (f.index.baseProxYaw - 0.10 * medialSign) +
      wk * (0.02 * medialSign);
    f.index.distal.rotation.x =
      wi * idxIdleDistX + wt * (f.index.baseDistPitch + 0.14) + wk * -1.78;

    // Middle: relaxed anatomical curve -> firm THWIP palm-trigger snap -> tight combat fist curl
    const midIdleProxX = f.middle.baseProxPitch - 0.14 + bMid * 0.032;
    const midIdleDistX = f.middle.baseDistPitch - 0.16 + bMid * 0.042;
    f.middle.proximal.rotation.x =
      wi * midIdleProxX + wt * (f.middle.baseProxPitch - 1.38) + wk * -1.56;
    f.middle.proximal.rotation.y = (wi + wt) * f.middle.baseProxYaw;
    f.middle.distal.rotation.x =
      wi * midIdleDistX + wt * (f.middle.baseDistPitch - 1.28) + wk * -1.80;

    // Ring: deeper natural cascade -> firm THWIP palm-trigger snap -> tight combat fist curl
    const rngIdleProxX = f.ring.baseProxPitch - 0.22 + bRng * 0.034;
    const rngIdleDistX = f.ring.baseDistPitch - 0.24 + bRng * 0.044;
    f.ring.proximal.rotation.x =
      wi * rngIdleProxX + wt * (f.ring.baseProxPitch - 1.42) + wk * -1.58;
    f.ring.proximal.rotation.y =
      (wi + wt) * f.ring.baseProxYaw + wk * (-0.015 * medialSign);
    f.ring.distal.rotation.x =
      wi * rngIdleDistX + wt * (f.ring.baseDistPitch - 1.30) + wk * -1.82;

    // Pinky: deepest organic resting cascade -> crisp outward THWIP flare -> tucked combat fist curl
    const pnkIdleProxX = f.pinky.baseProxPitch - 0.34 + bPnk * 0.036;
    const pnkIdleDistX = f.pinky.baseDistPitch - 0.36 + bPnk * 0.046;
    f.pinky.proximal.rotation.x =
      wi * pnkIdleProxX + wt * (f.pinky.baseProxPitch + 0.20) + wk * -1.54;
    f.pinky.proximal.rotation.y =
      wi * f.pinky.baseProxYaw +
      wt * (f.pinky.baseProxYaw + 0.12 * medialSign) +
      wk * (-0.03 * medialSign);
    f.pinky.distal.rotation.x =
      wi * pnkIdleDistX + wt * (f.pinky.baseDistPitch + 0.14) + wk * -1.76;

    // Thumb: relaxed poise -> outward THWIP balance -> boxer-lock wrap across curled index/middle knuckles
    const thmIdleProxX = f.thumb.baseProxPitch - 0.04 + bThm * 0.020;
    const thmIdleDistX = f.thumb.baseDistPitch - 0.06 + bThm * 0.025;
    f.thumb.proximal.rotation.x =
      wi * thmIdleProxX + wt * (f.thumb.baseProxPitch + 0.10) + wk * -0.52;
    f.thumb.proximal.rotation.y =
      wi * (f.thumb.baseProxYaw + 0.06 * medialSign) +
      wt * (f.thumb.baseProxYaw - 0.14 * medialSign) +
      wk * (0.16 * medialSign);
    f.thumb.proximal.rotation.z = wk * (-1.08 * medialSign);
    f.thumb.distal.rotation.x =
      wi * thmIdleDistX + wt * (f.thumb.baseDistPitch + 0.10) + wk * -0.95;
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
        if (state.combatTargetActive) {
          this._tmpV1.subVectors(state.combatTargetPos, out);
          const exactLen = Math.max(0.25, this._tmpV1.length());
          this._tmpV1.divideScalar(exactLen);
          this._tmpQ1.setFromUnitVectors(NEG_UNIT_Z, this._tmpV1);
          aimRig.beamMesh.quaternion.copy(this._tmpQ1);
          aimRig.beamMesh.scale.z = exactLen;
        } else if (state.locked) {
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
