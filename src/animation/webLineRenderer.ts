import * as THREE from 'three';
import type { HeroPhysicsState, WebLineState } from '../types';

// ---------------------------------------------------------------------------
// Geometry & Simulation Constants
// ---------------------------------------------------------------------------

/** Longitudinal spine segments along each web strand (37 rings total) */
const SPINE_SEGMENTS = 36;
const RING_COUNT = SPINE_SEGMENTS + 1;

/** Primary braided 3-ply silk cable radial resolution (multiple of 3 for 3-lobe braid) */
const PRIMARY_RADIAL_SEGMENTS = 12;
const PRIMARY_RADIAL_VERTS = PRIMARY_RADIAL_SEGMENTS + 1;

/** Secondary helical micro-filament wisp radial resolution */
const WISP_RADIAL_SEGMENTS = 6;
const WISP_RADIAL_VERTS = WISP_RADIAL_SEGMENTS + 1;

/** Star-shaped facade anchor splat mesh resolution (>= 24 radial segments for smooth curvature) */
const SPLAT_RADIAL_SEGMENTS = 24;
const SPLAT_DISC_RINGS = 4;
const SPLAT_COLLAR_RINGS = 4;

/** Nozzle pressurized spray flare resolution */
const NOZZLE_RADIAL_SEGMENTS = 24;

/** Pre-allocated ring-buffer of persistent fading skyscraper facade splats */
const PERSISTENT_SPLAT_POOL_SIZE = 6;
const PERSISTENT_SPLAT_LIFETIME = 5.5; // seconds before dissolving
const RELEASE_RECOIL_DURATION = 0.22; // seconds for severed web whip-fade
const IMPACT_RING_DURATION = 0.28; // seconds for elastic snap-pluck on attach
const SPLAT_POP_DURATION = 0.095; // seconds for energetic impact burst scale

const TWO_PI = Math.PI * 2;
const CATENARY_K = 1.65;
const COSH_K = Math.cosh(CATENARY_K);
const INV_COSH_K_MINUS_1 = 1.0 / (COSH_K - 1.0);

const UNIT_Z = new THREE.Vector3(0, 0, 1);
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const FALLBACK_AXIS_X = new THREE.Vector3(1, 0, 0);

// ---------------------------------------------------------------------------
// Precomputed Lookup Tables (Zero Runtime Trig Overhead)
// ---------------------------------------------------------------------------

const PRIMARY_COS = new Float32Array(PRIMARY_RADIAL_VERTS);
const PRIMARY_SIN = new Float32Array(PRIMARY_RADIAL_VERTS);
const PRIMARY_THETA = new Float32Array(PRIMARY_RADIAL_VERTS);
for (let j = 0; j < PRIMARY_RADIAL_VERTS; j++) {
  const isSeam = j === PRIMARY_RADIAL_SEGMENTS;
  const theta = isSeam ? 0.0 : (j / PRIMARY_RADIAL_SEGMENTS) * TWO_PI;
  PRIMARY_THETA[j] = theta;
  PRIMARY_COS[j] = isSeam ? 1.0 : Math.cos(theta);
  PRIMARY_SIN[j] = isSeam ? 0.0 : Math.sin(theta);
}

const WISP_COS = new Float32Array(WISP_RADIAL_VERTS);
const WISP_SIN = new Float32Array(WISP_RADIAL_VERTS);
for (let j = 0; j < WISP_RADIAL_VERTS; j++) {
  const isSeam = j === WISP_RADIAL_SEGMENTS;
  const theta = isSeam ? 0.0 : (j / WISP_RADIAL_SEGMENTS) * TWO_PI;
  WISP_COS[j] = isSeam ? 1.0 : Math.cos(theta);
  WISP_SIN[j] = isSeam ? 0.0 : Math.sin(theta);
}

/** Normalized true hyperbolic catenary profile: 0 at u=0 and u=1, 1 at u=0.5 */
const CATENARY_LUT = new Float32Array(RING_COUNT);
/** Pinning envelope sin(pi * u) */
const SIN_PI_LUT = new Float32Array(RING_COUNT);
/** 2nd harmonic standing wave sin(2 * pi * u) */
const SIN_2PI_LUT = new Float32Array(RING_COUNT);
/** 3rd harmonic standing wave sin(3 * pi * u) */
const SIN_3PI_LUT = new Float32Array(RING_COUNT);
/** Normalized ring parameter u = i / 36 */
const U_LUT = new Float32Array(RING_COUNT);

for (let i = 0; i < RING_COUNT; i++) {
  const u = i / SPINE_SEGMENTS;
  U_LUT[i] = u;
  const x = 2.0 * u - 1.0;
  CATENARY_LUT[i] = (COSH_K - Math.cosh(CATENARY_K * x)) * INV_COSH_K_MINUS_1;
  SIN_PI_LUT[i] = Math.sin(Math.PI * u);
  SIN_2PI_LUT[i] = Math.sin(TWO_PI * u);
  SIN_3PI_LUT[i] = Math.sin(3.0 * Math.PI * u);
}

// ---------------------------------------------------------------------------
// Internal Types
// ---------------------------------------------------------------------------

interface SilkShaderUniforms {
  uTime: { value: number };
  uTension: { value: number };
  uShootFlash: { value: number };
  uSlack: { value: number };
  uFade: { value: number };
}

interface PBRTextureBundle {
  silkAlbedo: THREE.DataTexture;
  silkNormal: THREE.DataTexture;
  silkRoughness: THREE.DataTexture;
  splatAlbedo: THREE.DataTexture;
  splatNormal: THREE.DataTexture;
  splatRoughness: THREE.DataTexture;
  nozzleAlpha: THREE.DataTexture;
}

interface StrandRig {
  readonly sideIndex: number; // 0 = left, 1 = right
  readonly phaseOffset: number;
  readonly normalOffsetM: number; // tiny offset differentiation to prevent dual-anchor Z-fighting

  // Primary 36-segment braided tensile cable
  readonly primaryMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  readonly primaryGeo: THREE.BufferGeometry;
  readonly primaryPosAttr: THREE.BufferAttribute;
  readonly primaryNormAttr: THREE.BufferAttribute;
  readonly primaryUvAttr: THREE.BufferAttribute;
  readonly primaryMat: THREE.MeshPhysicalMaterial;
  readonly primaryUniforms: SilkShaderUniforms;

  // Secondary 36-segment helical loose silk filament
  readonly wispMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  readonly wispGeo: THREE.BufferGeometry;
  readonly wispPosAttr: THREE.BufferAttribute;
  readonly wispNormAttr: THREE.BufferAttribute;
  readonly wispUvAttr: THREE.BufferAttribute;
  readonly wispMat: THREE.MeshPhysicalMaterial;
  readonly wispUniforms: SilkShaderUniforms;

  // Active facade star-shaped anchor splat
  readonly splatMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  readonly splatMat: THREE.MeshPhysicalMaterial;

  // Pressurized wrist nozzle silk spray flare (visible while shooting out)
  readonly nozzleMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  readonly nozzleMat: THREE.MeshBasicMaterial;

  // Pre-allocated per-frame spine & parallel-transport frame buffers (ZERO allocations!)
  readonly spineX: Float32Array;
  readonly spineY: Float32Array;
  readonly spineZ: Float32Array;
  readonly tanX: Float32Array;
  readonly tanY: Float32Array;
  readonly tanZ: Float32Array;
  readonly sideX: Float32Array;
  readonly sideY: Float32Array;
  readonly sideZ: Float32Array;
  readonly biX: Float32Array;
  readonly biY: Float32Array;
  readonly biZ: Float32Array;

  // Continuity & transient animation state
  readonly prevSideAxis: THREE.Vector3;
  readonly cachedAnchor: THREE.Vector3;
  readonly cachedHandPos: THREE.Vector3;
  readonly cachedAttachNormal: THREE.Vector3;
  readonly cachedSplatQuat: THREE.Quaternion;

  wasActive: boolean;
  hasImpacted: boolean;
  impactAge: number;
  splatPopAge: number;
  splatBaseScale: number;
  releaseTimer: number;
  cachedRestLength: number;
  cachedTension: number;
  cachedSpanLen: number;
  anchorHashAngle: number;
}

interface PersistentSplatSlot {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  readonly mat: THREE.MeshPhysicalMaterial;
  active: boolean;
  age: number;
  baseScale: number;
}

// ---------------------------------------------------------------------------
// Deterministic Hash & Math Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function hashAnchorAngle(x: number, y: number, z: number, sideIndex: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + sideIndex * 19.13) * 43758.5453;
  return (s - Math.floor(s)) * TWO_PI;
}

function isFiniteVec3(v: THREE.Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

// ---------------------------------------------------------------------------
// Procedural Film-Reference PBR Texture Synthesis (Pure TypedArray DataTextures)
// ---------------------------------------------------------------------------

/**
 * Generates seamless 256x256 PBR textures (albedo, tangent-space normal, roughness)
 * representing twisted 3-ply braided biopolymer spider silk with fine micro-fibrils.
 */
function createBraidedSilkTextures(): {
  albedo: THREE.DataTexture;
  normal: THREE.DataTexture;
  roughness: THREE.DataTexture;
} {
  const size = 256;
  const heightField = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  // 1. Evaluate continuous periodic 3-ply twisted cable + longitudinal micro-fiber heightfield
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Primary 3-strand helical rope twist (seamless integer winding: 3 radial x 4 longitudinal)
      const diagA = (u * 3.0 + v * 4.0) * TWO_PI;
      const diagB = (u * 3.0 - v * 4.0) * TWO_PI;
      const plyWave = 0.5 + 0.5 * Math.cos(diagA);
      // Rounded rope-strand profile (sharper valley crevices, plump fiber crests)
      const plyProfile = Math.pow(plyWave, 0.58);

      // Subtle counter-braided cross-binding silk wrap
      const crossWrap = 0.5 + 0.5 * Math.cos(diagB);
      const binding = Math.pow(crossWrap, 3.2) * 0.16;

      // Fine combed longitudinal silk micro-fibrils aligned with the twist
      const microFibers =
        0.5 +
        0.32 * Math.sin((u * 27.0 + v * 36.0) * TWO_PI) +
        0.18 * Math.sin((u * 51.0 + v * 68.0) * TWO_PI + 1.3);

      // Subtle periodic organic tension ripples
      const tensionRipple = 0.5 + 0.5 * Math.sin(v * 16.0 * TWO_PI + Math.sin(u * 6.0 * TWO_PI) * 0.6);

      const h = clamp(plyProfile * 0.72 + binding + microFibers * 0.14 + tensionRipple * 0.05, 0.0, 1.0);
      heightField[y * size + x] = h;

      // Albedo: crisp luminous cool silver-white on crests, cooler silver-slate in braid crevices
      // Crevice contrast ensures strong readability against bright golden sunset skies!
      const shade = 0.72 + 0.28 * h;
      const fiberGlint = 0.96 + 0.04 * microFibers;
      const r = clamp(Math.round(236 * shade * fiberGlint), 0, 255);
      const g = clamp(Math.round(242 * shade * fiberGlint), 0, 255);
      const b = clamp(Math.round(252 * shade * fiberGlint), 0, 255);

      const idx4 = (y * size + x) * 4;
      albedoData[idx4] = r;
      albedoData[idx4 + 1] = g;
      albedoData[idx4 + 2] = b;
      albedoData[idx4 + 3] = 255;

      // Roughness map centered around ~0.25 (glossy tensile crests ~0.18, satin valleys ~0.38)
      const roughVal = clamp(0.38 - 0.20 * plyProfile - 0.04 * microFibers, 0.14, 0.44);
      const roughByte = Math.round(roughVal * 255);
      roughData[idx4] = roughByte;
      roughData[idx4 + 1] = roughByte;
      roughData[idx4 + 2] = roughByte;
      roughData[idx4 + 3] = 255;
    }
  }

  // 2. Derive crisp periodic tangent-space normal map from heightfield via Sobel filter
  const normalStrength = 4.2;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const tl = heightField[ym * size + xm];
      const tc = heightField[ym * size + x];
      const tr = heightField[ym * size + xp];
      const ml = heightField[y * size + xm];
      const mr = heightField[y * size + xp];
      const bl = heightField[yp * size + xm];
      const bc = heightField[yp * size + x];
      const br = heightField[yp * size + xp];

      const dx = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * normalStrength;
      const dy = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * normalStrength;
      const dz = 1.0;
      const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + dz * dz);

      const idx4 = (y * size + x) * 4;
      normalData[idx4] = clamp(Math.round((-dx * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx4 + 1] = clamp(Math.round((-dy * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx4 + 2] = clamp(Math.round((dz * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx4 + 3] = 255;
    }
  }

  const albedo = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.generateMipmaps = true;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.magFilter = THREE.LinearFilter;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  normal.wrapS = THREE.RepeatWrapping;
  normal.wrapT = THREE.RepeatWrapping;
  normal.generateMipmaps = true;
  normal.minFilter = THREE.LinearMipmapLinearFilter;
  normal.magFilter = THREE.LinearFilter;
  normal.anisotropy = 4;
  normal.needsUpdate = true;

  const roughness = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.RepeatWrapping;
  roughness.generateMipmaps = true;
  roughness.minFilter = THREE.LinearMipmapLinearFilter;
  roughness.magFilter = THREE.LinearFilter;
  roughness.anisotropy = 4;
  roughness.needsUpdate = true;

  return { albedo, normal, roughness };
}

/**
 * Generates high-resolution 512x512 star-shaped silk anchor-splat PBR textures:
 * - Dense fibrous central impact boss
 * - 11 asymmetric organic radial silk anchor rays with flared sticky suction tips
 * - Concentric scalloped orb-web structural cross-lacing between arms
 * - Pressurized outer micro-droplet splatter flecks
 * - Matching Sobel tangent-space normal map & satin/gloss roughness map
 */
function createAnchorSplatTextures(): {
  albedo: THREE.DataTexture;
  normal: THREE.DataTexture;
  roughness: THREE.DataTexture;
} {
  const size = 512;
  const heightField = new Float32Array(size * size);
  const alphaField = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  // 11 curated asymmetric star arms (angles, lengths, curvature, widths)
  const ARM_COUNT = 11;
  const armAngles = new Float32Array(ARM_COUNT);
  const armLengths = new Float32Array(ARM_COUNT);
  const armCurves = new Float32Array(ARM_COUNT);
  const armWidths = new Float32Array(ARM_COUNT);

  for (let k = 0; k < ARM_COUNT; k++) {
    const baseAngle = (k / ARM_COUNT) * TWO_PI;
    const jitter = Math.sin(k * 7.31 + 1.1) * 0.14;
    armAngles[k] = baseAngle + jitter;
    // Alternate long structural anchor rays with medium reinforcing spikes
    const isMajor = k % 2 === 0;
    armLengths[k] = isMajor
      ? 0.78 + 0.14 * (0.5 + 0.5 * Math.sin(k * 3.7 + 0.4))
      : 0.54 + 0.16 * (0.5 + 0.5 * Math.cos(k * 5.1 + 1.9));
    armCurves[k] = Math.sin(k * 4.93 + 0.7) * 0.13;
    armWidths[k] = isMajor ? 0.056 : 0.041;
  }

  // Deterministic micro-splatter silk droplets around outer impact halo
  const DROP_COUNT = 34;
  const dropX = new Float32Array(DROP_COUNT);
  const dropY = new Float32Array(DROP_COUNT);
  const dropR = new Float32Array(DROP_COUNT);
  for (let d = 0; d < DROP_COUNT; d++) {
    const ang = ((d * 2.3999632) % TWO_PI) + Math.sin(d * 11.7) * 0.18;
    const rad = 0.44 + 0.44 * ((Math.sin(d * 19.37 + 0.5) * 0.5 + 0.5) ** 0.8);
    dropX[d] = Math.cos(ang) * rad;
    dropY[d] = Math.sin(ang) * rad;
    dropR[d] = 0.014 + 0.022 * (0.5 + 0.5 * Math.cos(d * 8.13));
  }

  const invHalf = 2.0 / size;
  const halfSize = size * 0.5;
  const dropletAlpha = new Float32Array(size * size);
  const dropletHeight = new Float32Array(size * size);

  // Stamp micro-droplet splatter flecks directly into their local pixel bounds (O(drops * r^2))
  for (let d = 0; d < DROP_COUNT; d++) {
    const cx = dropX[d];
    const cy = dropY[d];
    const rad = dropR[d];
    const radSq = rad * rad;
    const invRad = 1.0 / rad;
    const minPx = Math.max(0, Math.floor((cx - rad + 1.0) * halfSize));
    const maxPx = Math.min(size - 1, Math.ceil((cx + rad + 1.0) * halfSize));
    const minPy = Math.max(0, Math.floor((cy - rad + 1.0) * halfSize));
    const maxPy = Math.min(size - 1, Math.ceil((cy + rad + 1.0) * halfSize));

    for (let py = minPy; py <= maxPy; py++) {
      const dy = (py + 0.5) * invHalf - 1.0 - cy;
      const dySq = dy * dy;
      const rowOff = py * size;
      for (let px = minPx; px <= maxPx; px++) {
        const dx = (px + 0.5) * invHalf - 1.0 - cx;
        const distSq = dx * dx + dySq;
        if (distSq >= radSq) continue;
        const nd = Math.sqrt(distSq) * invRad;
        const m = 1.0 - smoothstep(0.45, 1.0, nd);
        const h = Math.sqrt(Math.max(0.0, 1.0 - nd * nd)) * 0.72;
        const idx = rowOff + px;
        if (m > dropletAlpha[idx]) dropletAlpha[idx] = m;
        if (h > dropletHeight[idx]) dropletHeight[idx] = h;
      }
    }
  }

  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5) * invHalf - 1.0;
    const nySq = ny * ny;
    const rowOff = py * size;
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5) * invHalf - 1.0;
      const rSq = nx * nx + nySq;
      const idx = rowOff + px;

      if (rSq > 0.990025) {
        heightField[idx] = 0.0;
        alphaField[idx] = 0.0;
        continue;
      }

      const r = Math.sqrt(rSq);
      const angle = Math.atan2(ny, nx);

      // A. Central pressurized fibrous silk knot
      let coreMask = 0.0;
      let coreHeight = 0.0;
      if (r < 0.28) {
        const swirl = 0.5 + 0.5 * Math.sin(angle * 7.0 + r * 26.0);
        const coreRadius = 0.19 + 0.028 * Math.sin(angle * 5.0 + 0.6) + 0.015 * Math.cos(angle * 11.0);
        coreMask = 1.0 - smoothstep(coreRadius * 0.52, coreRadius * 1.18, r);
        coreHeight = coreMask * (0.86 + 0.14 * swirl);
      }

      // B. 11 Star-shaped radial silk anchor tendrils + flared sticky pad tips
      let rayDensity = 0.0;
      let rayRidge = 0.0;
      let nearestArmDist = 10.0;
      let secondArmDist = 10.0;
      const rSafe = r > 0.04 ? r : 0.04;

      for (let k = 0; k < ARM_COUNT; k++) {
        let dAng = angle - (armAngles[k] + armCurves[k] * rSq);
        if (dAng > Math.PI) dAng -= TWO_PI;
        else if (dAng < -Math.PI) dAng += TWO_PI;
        if (dAng > Math.PI) dAng -= TWO_PI;
        else if (dAng < -Math.PI) dAng += TWO_PI;

        const absAng = dAng < 0.0 ? -dAng : dAng;
        if (absAng < nearestArmDist) {
          secondArmDist = nearestArmDist;
          nearestArmDist = absAng;
        } else if (absAng < secondArmDist) {
          secondArmDist = absAng;
        }

        const len = armLengths[k];
        if (r > len + 0.04) continue;

        const perpDist = absAng * rSafe;
        const baseW = armWidths[k];
        // Fast bounding-width reject skips non-overlapping arms immediately
        if (perpDist > baseW * 2.4) continue;

        const t = clamp(r / len, 0.0, 1.0);
        const rootFlare = 1.0 + 0.85 * (1.0 - smoothstep(0.0, 0.28, t));
        const tipDelta = t - 0.88;
        const tipFoot = tipDelta * tipDelta < 0.07 ? 1.0 + 0.55 * Math.exp(-(tipDelta * tipDelta) / 0.014) : 1.0;
        const tipTaper = 1.0 - smoothstep(0.88, 1.02, t);
        const halfWidth = baseW * (1.0 - 0.56 * t) * rootFlare * tipFoot * (tipTaper > 0.12 ? tipTaper : 0.12);

        if (perpDist > halfWidth * 1.15) continue;

        const lengthMask = 1.0 - smoothstep(len * 0.90, len * 1.03, r);
        const widthMask = 1.0 - smoothstep(halfWidth * 0.42, halfWidth * 1.15, perpDist);
        const strandNorm = clamp(perpDist / (halfWidth > 0.004 ? halfWidth : 0.004), 0.0, 1.0);
        const ridge = Math.sqrt(Math.max(0.0, 1.0 - strandNorm * strandNorm)) * lengthMask;

        const d = widthMask * lengthMask;
        if (d > rayDensity) rayDensity = d;
        if (ridge > rayRidge) rayRidge = ridge;
      }

      // C. Concentric scalloped orb-web cross-lacing filaments bridging adjacent star arms
      let webLacing = 0.0;
      if (r > 0.16 && r < 0.68) {
        const sectorBalance = clamp(nearestArmDist / Math.max(nearestArmDist + secondArmDist, 0.001), 0.0, 0.5);
        const scallopBow = 1.0 - 0.16 * Math.sin(sectorBalance * Math.PI);
        const rScaled = r / scallopBow;

        const dr1 = rScaled - 0.27;
        const dr2 = rScaled - 0.42;
        const dr3 = rScaled - 0.57;
        const ring1 = dr1 * dr1 < 0.0018 ? Math.exp(-(dr1 * dr1) / 0.00026) * 0.92 : 0.0;
        const ring2 = dr2 * dr2 < 0.0014 ? Math.exp(-(dr2 * dr2) / 0.00018) * 0.82 : 0.0;
        const ring3 = dr3 * dr3 < 0.0010 ? Math.exp(-(dr3 * dr3) / 0.00013) * 0.65 : 0.0;

        if (ring1 > 0.0 || ring2 > 0.0 || ring3 > 0.0) {
          const organicBreak = smoothstep(
            0.15,
            0.65,
            0.5 + 0.5 * Math.sin(angle * 4.0 + 1.2) + 0.35 * Math.cos(angle * 9.0)
          );
          webLacing = Math.max(ring1, Math.max(ring2 * (0.55 + 0.45 * organicBreak), ring3 * organicBreak));
        }
      }

      // D. Gossamer fibrous webbing veil tucked close to the inner hub between rays
      const innerVeil =
        r < 0.42
          ? (1.0 - smoothstep(0.14, 0.42, r)) *
            (0.32 + 0.24 * Math.sin(angle * 11.0 + r * 14.0)) *
            (0.55 + 0.45 * smoothstep(0.18, 0.0, nearestArmDist))
          : 0.0;

      // E. Pre-stamped micro-droplet splatter flecks
      const dropA = dropletAlpha[idx];
      const dropH = dropletHeight[idx];

      // Combine all silk features into height & alpha
      const combinedAlpha = clamp(
        Math.max(coreMask, rayDensity, webLacing * 0.88, dropA * 0.92) + innerVeil * 0.42,
        0.0,
        1.0
      );
      const edgeGuard = 1.0 - smoothstep(0.92, 0.99, r);
      const finalAlpha = combinedAlpha * edgeGuard;

      const microGrain =
        finalAlpha > 0.01
          ? 0.5 + 0.5 * Math.sin(nx * 92.0 + ny * 77.0) * Math.cos(nx * 64.0 - ny * 110.0)
          : 0.5;
      const finalHeight = clamp(
        Math.max(coreHeight, rayRidge * 0.84, webLacing * 0.48, dropH) +
          innerVeil * 0.14 +
          (microGrain - 0.5) * 0.04 * finalAlpha,
        0.0,
        1.0
      );

      heightField[idx] = finalHeight;
      alphaField[idx] = finalAlpha;
    }
  }

  // Compute RGBA albedo, tangent-space normal map, and roughness map
  const normalStrength = 5.4;
  for (let py = 0; py < size; py++) {
    const ym = Math.max(0, py - 1);
    const yp = Math.min(size - 1, py + 1);
    for (let px = 0; px < size; px++) {
      const xm = Math.max(0, px - 1);
      const xp = Math.min(size - 1, px + 1);

      const idx = py * size + px;
      const h = heightField[idx];
      const a = alphaField[idx];
      const idx4 = idx * 4;

      if (a <= 0.001 && h <= 0.001) {
        albedoData[idx4] = 235;
        albedoData[idx4 + 1] = 242;
        albedoData[idx4 + 2] = 252;
        albedoData[idx4 + 3] = 0;
        normalData[idx4] = 128;
        normalData[idx4 + 1] = 128;
        normalData[idx4 + 2] = 255;
        normalData[idx4 + 3] = 255;
        roughData[idx4] = 102;
        roughData[idx4 + 1] = 102;
        roughData[idx4 + 2] = 102;
        roughData[idx4 + 3] = 255;
        continue;
      }

      // Crisp pearlescent silk white on raised tendrils, slightly cool translucent silver on thin edges
      const brightness = 0.84 + 0.16 * h;
      albedoData[idx4] = clamp(Math.round(244 * brightness), 0, 255);
      albedoData[idx4 + 1] = clamp(Math.round(248 * brightness), 0, 255);
      albedoData[idx4 + 2] = clamp(Math.round(255 * brightness), 0, 255);
      albedoData[idx4 + 3] = clamp(Math.round(a * 255), 0, 255);

      // Sobel tangent-space normal from heightfield
      const tl = heightField[ym * size + xm];
      const tc = heightField[ym * size + px];
      const tr = heightField[ym * size + xp];
      const ml = heightField[py * size + xm];
      const mr = heightField[py * size + xp];
      const bl = heightField[yp * size + xm];
      const bc = heightField[yp * size + px];
      const br = heightField[yp * size + xp];

      const dx = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * normalStrength;
      const dy = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * normalStrength;
      const dz = 1.0;
      const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + dz * dz);

      normalData[idx4] = clamp(Math.round((-dx * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx4 + 1] = clamp(Math.round((-dy * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx4 + 2] = clamp(Math.round((dz * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx4 + 3] = 255;

      // Glossy biopolymer hub & strands (~0.20), satin fibrous outer mist (~0.40)
      const roughVal = clamp(0.40 - 0.21 * h, 0.16, 0.44);
      const rByte = Math.round(roughVal * 255);
      roughData[idx4] = rByte;
      roughData[idx4 + 1] = rByte;
      roughData[idx4 + 2] = rByte;
      roughData[idx4 + 3] = 255;
    }
  }

  const albedo = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.generateMipmaps = true;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.magFilter = THREE.LinearFilter;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  normal.wrapS = THREE.ClampToEdgeWrapping;
  normal.wrapT = THREE.ClampToEdgeWrapping;
  normal.generateMipmaps = true;
  normal.minFilter = THREE.LinearMipmapLinearFilter;
  normal.magFilter = THREE.LinearFilter;
  normal.anisotropy = 4;
  normal.needsUpdate = true;

  const roughness = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughness.wrapS = THREE.ClampToEdgeWrapping;
  roughness.wrapT = THREE.ClampToEdgeWrapping;
  roughness.generateMipmaps = true;
  roughness.minFilter = THREE.LinearMipmapLinearFilter;
  roughness.magFilter = THREE.LinearFilter;
  roughness.anisotropy = 4;
  roughness.needsUpdate = true;

  return { albedo, normal, roughness };
}

/**
 * Generates a 128x128 streaked silk aerosol jet texture for the wrist nozzle flash
 * while shooting out a pressurized web strand.
 */
function createNozzleSprayTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    // v = 0 at wrist nozzle base, v = 1 at forward flare tip
    const v = y / (size - 1);
    const axialFade = smoothstep(0.0, 0.14, v) * (1.0 - smoothstep(0.32, 1.0, v));
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const streaks =
        0.48 +
        0.28 * Math.sin(u * 14.0 * TWO_PI + v * 3.0) +
        0.16 * Math.sin(u * 29.0 * TWO_PI - v * 5.0) +
        0.08 * Math.cos(u * 47.0 * TWO_PI);
      const alpha = clamp(axialFade * streaks * 0.92, 0.0, 1.0);
      const idx4 = (y * size + x) * 4;
      data[idx4] = 242;
      data[idx4 + 1] = 248;
      data[idx4 + 2] = 255;
      data[idx4 + 3] = Math.round(alpha * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Pre-Allocated Geometry Builders
// ---------------------------------------------------------------------------

/**
 * Creates an indexed 36-segment dynamic tube geometry updated smoothly in-place.
 * Outward CCW winding verified against right-handed (T, U, V = T x U) transport frames.
 */
function createDynamicTubeGeometry(radialSegments: number): {
  geometry: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  normAttr: THREE.BufferAttribute;
  uvAttr: THREE.BufferAttribute;
} {
  const radialVerts = radialSegments + 1;
  const vertCount = RING_COUNT * radialVerts;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  for (let i = 0; i < RING_COUNT; i++) {
    const v = i / SPINE_SEGMENTS;
    for (let j = 0; j < radialVerts; j++) {
      const idx = i * radialVerts + j;
      normals[idx * 3 + 1] = 1.0;
      uvs[idx * 2] = j / radialSegments;
      uvs[idx * 2 + 1] = v * 20.0;
    }
  }

  const indices = new Uint16Array(SPINE_SEGMENTS * radialSegments * 6);
  let ptr = 0;
  for (let i = 0; i < SPINE_SEGMENTS; i++) {
    const rowA = i * radialVerts;
    const rowB = (i + 1) * radialVerts;
    for (let j = 0; j < radialSegments; j++) {
      const a = rowA + j;
      const b = rowB + j;
      const c = rowB + j + 1;
      const d = rowA + j + 1;
      // Verified outward-facing CCW winding: (d - a) x (b - a) = +U
      indices[ptr++] = a;
      indices[ptr++] = d;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
      indices[ptr++] = b;
    }
  }

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const normAttr = new THREE.BufferAttribute(normals, 3);
  normAttr.setUsage(THREE.DynamicDrawUsage);
  const uvAttr = new THREE.BufferAttribute(uvs, 2);
  uvAttr.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('normal', normAttr);
  geometry.setAttribute('uv', uvAttr);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  return { geometry, posAttr, normAttr, uvAttr };
}

/**
 * Builds the 3D sculpted facade anchor-splat geometry facing local +Z:
 * 1. Gently domed 24-segment radial star-splat disc hugging the facade (zero Z-fighting).
 * 2. Integrated 24-segment flared 3D silk anchor collar rising along +Z where the web cable latches.
 * Single unified BufferGeometry -> 1 draw call per splat with true 3D silhouette from all angles!
 */
function createAnchorSplatGeometry(): THREE.BufferGeometry {
  const radialVerts = SPLAT_RADIAL_SEGMENTS + 1;

  // Part 1: Domed splat disc (center vertex + SPLAT_DISC_RINGS rings)
  const discRingRadii = [0.16, 0.36, 0.64, 0.94];
  const discRingZ = [0.028, 0.015, 0.006, 0.002];
  const discVertCount = 1 + SPLAT_DISC_RINGS * radialVerts;
  const discTriCount = SPLAT_RADIAL_SEGMENTS + (SPLAT_DISC_RINGS - 1) * SPLAT_RADIAL_SEGMENTS * 2;

  // Part 2: Raised central 3D flared silk collar / anchor boss rising out along +Z
  const collarRingRadii = [0.175, 0.115, 0.068, 0.036, 0.018];
  const collarRingZ = [0.008, 0.028, 0.056, 0.088, 0.112];
  const collarRingCount = SPLAT_COLLAR_RINGS + 1;
  const collarVertCount = collarRingCount * radialVerts;
  const collarTriCount = SPLAT_COLLAR_RINGS * SPLAT_RADIAL_SEGMENTS * 2;

  const totalVerts = discVertCount + collarVertCount;
  const totalIndices = (discTriCount + collarTriCount) * 3;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint16Array(totalIndices);

  let vCursor = 0;
  let iCursor = 0;

  // Center vertex of disc (index 0)
  positions[0] = 0.0;
  positions[1] = 0.0;
  positions[2] = 0.042;
  normals[0] = 0.0;
  normals[1] = 0.0;
  normals[2] = 1.0;
  uvs[0] = 0.5;
  uvs[1] = 0.5;
  vCursor = 1;

  const maxDiscR = discRingRadii[SPLAT_DISC_RINGS - 1];

  for (let rIdx = 0; rIdx < SPLAT_DISC_RINGS; rIdx++) {
    const r = discRingRadii[rIdx];
    const z = discRingZ[rIdx];
    // Approximate radial slope for smooth domed lighting
    const prevR = rIdx === 0 ? 0.0 : discRingRadii[rIdx - 1];
    const prevZ = rIdx === 0 ? 0.042 : discRingZ[rIdx - 1];
    const slope = (prevZ - z) / Math.max(r - prevR, 0.001);
    const nLen = Math.sqrt(slope * slope + 1.0);
    const nr = slope / nLen;
    const nz = 1.0 / nLen;

    for (let aIdx = 0; aIdx < radialVerts; aIdx++) {
      const ang = aIdx === SPLAT_RADIAL_SEGMENTS ? 0.0 : (aIdx / SPLAT_RADIAL_SEGMENTS) * TWO_PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const v = vCursor++;
      positions[v * 3] = r * ca;
      positions[v * 3 + 1] = r * sa;
      positions[v * 3 + 2] = z;

      normals[v * 3] = nr * ca;
      normals[v * 3 + 1] = nr * sa;
      normals[v * 3 + 2] = nz;

      uvs[v * 2] = 0.5 + (r / maxDiscR) * 0.49 * ca;
      uvs[v * 2 + 1] = 0.5 + (r / maxDiscR) * 0.49 * sa;
    }
  }

  // Disc center fan triangles (CCW facing +Z)
  for (let aIdx = 0; aIdx < SPLAT_RADIAL_SEGMENTS; aIdx++) {
    const p1 = 1 + aIdx;
    const p2 = 1 + aIdx + 1;
    indices[iCursor++] = 0;
    indices[iCursor++] = p1;
    indices[iCursor++] = p2;
  }

  // Disc concentric quads (CCW facing +Z)
  for (let rIdx = 0; rIdx < SPLAT_DISC_RINGS - 1; rIdx++) {
    const row0 = 1 + rIdx * radialVerts;
    const row1 = 1 + (rIdx + 1) * radialVerts;
    for (let aIdx = 0; aIdx < SPLAT_RADIAL_SEGMENTS; aIdx++) {
      const p00 = row0 + aIdx;
      const p01 = row0 + aIdx + 1;
      const p10 = row1 + aIdx;
      const p11 = row1 + aIdx + 1;
      indices[iCursor++] = p00;
      indices[iCursor++] = p10;
      indices[iCursor++] = p11;
      indices[iCursor++] = p00;
      indices[iCursor++] = p11;
      indices[iCursor++] = p01;
    }
  }

  // Part 2: Raised 3D anchor boss / silk collar
  const collarBaseVertex = vCursor;
  for (let cIdx = 0; cIdx < collarRingCount; cIdx++) {
    const r = collarRingRadii[cIdx];
    const z = collarRingZ[cIdx];
    const t = cIdx / SPLAT_COLLAR_RINGS;

    // Outward flared collar normal
    const prevR = cIdx === 0 ? collarRingRadii[0] + 0.04 : collarRingRadii[cIdx - 1];
    const prevZ = cIdx === 0 ? 0.0 : collarRingZ[cIdx - 1];
    const dr = prevR - r;
    const dz = z - prevZ;
    const invN = 1.0 / Math.sqrt(dr * dr + dz * dz);
    const nr = dz * invN;
    const nz = dr * invN;

    for (let aIdx = 0; aIdx < radialVerts; aIdx++) {
      const ang = aIdx === SPLAT_RADIAL_SEGMENTS ? 0.0 : (aIdx / SPLAT_RADIAL_SEGMENTS) * TWO_PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // Subtle organic 6-ribbed root tendon fluting around the anchor collar
      const rib = 1.0 + 0.11 * (1.0 - t) * Math.cos(ang * 6.0);
      const v = vCursor++;
      positions[v * 3] = r * rib * ca;
      positions[v * 3 + 1] = r * rib * sa;
      positions[v * 3 + 2] = z;

      normals[v * 3] = nr * ca;
      normals[v * 3 + 1] = nr * sa;
      normals[v * 3 + 2] = nz;

      // Sample solid central fibrous silk hub of the splat texture
      const uvR = 0.095 * (1.0 - 0.65 * t);
      uvs[v * 2] = 0.5 + uvR * ca;
      uvs[v * 2 + 1] = 0.5 + uvR * sa;
    }
  }

  // Collar quads (outward facing along +r and +z)
  for (let cIdx = 0; cIdx < SPLAT_COLLAR_RINGS; cIdx++) {
    const row0 = collarBaseVertex + cIdx * radialVerts;
    const row1 = collarBaseVertex + (cIdx + 1) * radialVerts;
    for (let aIdx = 0; aIdx < SPLAT_RADIAL_SEGMENTS; aIdx++) {
      const p00 = row0 + aIdx;
      const p01 = row0 + aIdx + 1;
      const p10 = row1 + aIdx;
      const p11 = row1 + aIdx + 1;
      // Verified outward normal: (p01 - p00) x (p10 - p00) -> +tangent x (-dr, +dz) -> (+r, +z)
      indices[iCursor++] = p00;
      indices[iCursor++] = p01;
      indices[iCursor++] = p11;
      indices[iCursor++] = p00;
      indices[iCursor++] = p11;
      indices[iCursor++] = p10;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0.04), 1.15);
  return geometry;
}

/**
 * Builds an open-ended tapered pressurized spray cone aligned along +Z (origin at wrist nozzle).
 */
function createNozzleSprayGeometry(): THREE.BufferGeometry {
  const radialVerts = NOZZLE_RADIAL_SEGMENTS + 1;
  const rings = 4;
  const ringRadii = [0.014, 0.036, 0.068, 0.092];
  const ringZ = [0.0, 0.11, 0.27, 0.44];

  const positions = new Float32Array(rings * radialVerts * 3);
  const normals = new Float32Array(rings * radialVerts * 3);
  const uvs = new Float32Array(rings * radialVerts * 2);
  const indices = new Uint16Array((rings - 1) * NOZZLE_RADIAL_SEGMENTS * 6);

  for (let rIdx = 0; rIdx < rings; rIdx++) {
    const r = ringRadii[rIdx];
    const z = ringZ[rIdx];
    const v = rIdx / (rings - 1);
    for (let aIdx = 0; aIdx < radialVerts; aIdx++) {
      const ang = (aIdx / NOZZLE_RADIAL_SEGMENTS) * TWO_PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const idx = rIdx * radialVerts + aIdx;
      positions[idx * 3] = r * ca;
      positions[idx * 3 + 1] = r * sa;
      positions[idx * 3 + 2] = z;
      normals[idx * 3] = ca;
      normals[idx * 3 + 1] = sa;
      normals[idx * 3 + 2] = 0.0;
      uvs[idx * 2] = aIdx / NOZZLE_RADIAL_SEGMENTS;
      uvs[idx * 2 + 1] = v;
    }
  }

  let ptr = 0;
  for (let rIdx = 0; rIdx < rings - 1; rIdx++) {
    const row0 = rIdx * radialVerts;
    const row1 = (rIdx + 1) * radialVerts;
    for (let aIdx = 0; aIdx < NOZZLE_RADIAL_SEGMENTS; aIdx++) {
      const p00 = row0 + aIdx;
      const p01 = row0 + aIdx + 1;
      const p10 = row1 + aIdx;
      const p11 = row1 + aIdx + 1;
      indices[ptr++] = p00;
      indices[ptr++] = p01;
      indices[ptr++] = p11;
      indices[ptr++] = p00;
      indices[ptr++] = p11;
      indices[ptr++] = p10;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

// ---------------------------------------------------------------------------
// Custom Silk PBR Material Factory (Night + Golden Sunset Contrast & Rim Sheen)
// ---------------------------------------------------------------------------

function createSilkMaterial(
  textures: PBRTextureBundle,
  isSecondaryWisp: boolean
): { material: THREE.MeshPhysicalMaterial; uniforms: SilkShaderUniforms } {
  const uniforms: SilkShaderUniforms = {
    uTime: { value: 0.0 },
    uTension: { value: 0.0 },
    uShootFlash: { value: 0.0 },
    uSlack: { value: 0.0 },
    uFade: { value: 1.0 },
  };

  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(isSecondaryWisp ? 0xf2f7ff : 0xedf2fa),
    map: textures.silkAlbedo,
    normalMap: textures.silkNormal,
    normalScale: new THREE.Vector2(isSecondaryWisp ? 0.65 : 1.15, isSecondaryWisp ? 0.65 : 1.15),
    roughnessMap: textures.silkRoughness,
    roughness: 0.25,
    metalness: isSecondaryWisp ? 0.08 : 0.14,
    sheen: 1.0,
    sheenRoughness: 0.22,
    sheenColor: new THREE.Color(0xffffff),
    clearcoat: isSecondaryWisp ? 0.25 : 0.48,
    clearcoatRoughness: 0.18,
    emissive: new THREE.Color(0xdce8ff),
    emissiveIntensity: isSecondaryWisp ? 0.22 : 0.16,
    transparent: true,
    opacity: isSecondaryWisp ? 0.56 : 0.94,
    depthWrite: !isSecondaryWisp,
    side: THREE.FrontSide,
  });

  material.customProgramCacheKey = () => (isSecondaryWisp ? 'shny-silk-wisp-v1' : 'shny-silk-primary-v1');

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uTension = uniforms.uTension;
    shader.uniforms.uShootFlash = uniforms.uShootFlash;
    shader.uniforms.uSlack = uniforms.uSlack;
    shader.uniforms.uFade = uniforms.uFade;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vSilkUv;`
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
vSilkUv = uv;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform float uTension;
uniform float uShootFlash;
uniform float uSlack;
uniform float uFade;
varying vec2 vSilkUv;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  vec3 silkViewDir = normalize(vViewPosition);
  vec3 silkNorm = normalize(normal);
  float silkNdotV = abs(dot(silkNorm, silkViewDir));
  float silkRim = pow(1.0 - silkNdotV, 2.05);

  // Subtle anisotropic tensile shimmer travelling along braided silk fibers
  float tensionClamped = clamp(uTension, 0.0, 1.6);
  float travelWave = 0.5 + 0.5 * sin(vSilkUv.y * 1.45 - uTime * (12.0 + tensionClamped * 18.0));
  float microGlint = pow(0.5 + 0.5 * sin(vSilkUv.y * 5.2 + vSilkUv.x * 18.8495 - uTime * 7.5), 4.0);

  // Cool silver-white silk rim + sunlit tensile sheen keeps strands crisp in both
  // pitch-dark Manhattan nights AND blazing golden-hour sunsets
  float tautCrispness = mix(1.0, 0.82, clamp(uSlack, 0.0, 1.0));
  vec3 rimTint = mix(vec3(0.86, 0.92, 1.0), vec3(1.0, 0.98, 0.95), microGlint * 0.45 * tautCrispness);
  float baseNightVisibility = ${isSecondaryWisp ? '0.18' : '0.24'};
  float rimStrength = ${isSecondaryWisp ? '0.58' : '0.68'} * silkRim * tautCrispness;
  float tensionSheen = tensionClamped * (0.14 + 0.22 * travelWave) * (0.35 + 0.65 * silkRim);
  float shootBoost = uShootFlash * (0.38 + 0.45 * silkRim);

  totalEmissiveRadiance += rimTint * (baseNightVisibility + rimStrength + tensionSheen + shootBoost);

  // Keep braided center slightly richer & cooler for high contrast against bright skies,
  // while keeping edges silky and translucent
  diffuseColor.a *= clamp((${isSecondaryWisp ? '0.55 + 0.45 * silkRim' : '0.84 + 0.16 * silkRim'}) * uFade, 0.0, 1.0);
}`
      );
  };

  return { material, uniforms };
}

function createSplatMaterial(textures: PBRTextureBundle): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xf7faff),
    map: textures.splatAlbedo,
    normalMap: textures.splatNormal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: textures.splatRoughness,
    roughness: 0.25,
    metalness: 0.06,
    sheen: 0.85,
    sheenRoughness: 0.28,
    sheenColor: new THREE.Color(0xffffff),
    clearcoat: 0.35,
    clearcoatRoughness: 0.22,
    emissive: new THREE.Color(0xdce8ff),
    emissiveIntensity: 0.28,
    transparent: true,
    opacity: 0.96,
    alphaTest: 0.02,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
}

// ---------------------------------------------------------------------------
// WebLineRenderer Class
// ---------------------------------------------------------------------------

export class WebLineRenderer {
  private readonly scene: THREE.Scene;
  private readonly root: THREE.Group;
  private readonly textures: PBRTextureBundle;
  private readonly sharedSplatGeo: THREE.BufferGeometry;
  private readonly sharedNozzleGeo: THREE.BufferGeometry;

  private readonly leftRig: StrandRig;
  private readonly rightRig: StrandRig;
  private readonly persistentSplats: PersistentSplatSlot[];
  private persistentSplatCursor = 0;

  private lastTime = -1;
  private disposed = false;

  // Reusable scratch math objects (ZERO per-frame allocations in update!)
  private readonly _p0 = new THREE.Vector3();
  private readonly _p1 = new THREE.Vector3();
  private readonly _chord = new THREE.Vector3();
  private readonly _chordDir = new THREE.Vector3();
  private readonly _normal = new THREE.Vector3();
  private readonly _sideAxis = new THREE.Vector3();
  private readonly _biAxis = new THREE.Vector3();
  private readonly _gravPerp = new THREE.Vector3();
  private readonly _velPerp = new THREE.Vector3();
  private readonly _tmpVecA = new THREE.Vector3();
  private readonly _tmpQuat = new THREE.Quaternion();
  private readonly _rollQuat = new THREE.Quaternion();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'WebLineRendererRoot';
    this.root.frustumCulled = false;

    const silkTex = createBraidedSilkTextures();
    const splatTex = createAnchorSplatTextures();
    const nozzleAlpha = createNozzleSprayTexture();

    this.textures = {
      silkAlbedo: silkTex.albedo,
      silkNormal: silkTex.normal,
      silkRoughness: silkTex.roughness,
      splatAlbedo: splatTex.albedo,
      splatNormal: splatTex.normal,
      splatRoughness: splatTex.roughness,
      nozzleAlpha,
    };

    this.sharedSplatGeo = createAnchorSplatGeometry();
    this.sharedNozzleGeo = createNozzleSprayGeometry();

    this.leftRig = this.createStrandRig(0, 0.0, 0.024);
    this.rightRig = this.createStrandRig(1, 2.31, 0.032);

    this.persistentSplats = new Array<PersistentSplatSlot>(PERSISTENT_SPLAT_POOL_SIZE);
    for (let i = 0; i < PERSISTENT_SPLAT_POOL_SIZE; i++) {
      const mat = createSplatMaterial(this.textures);
      const mesh = new THREE.Mesh(this.sharedSplatGeo, mat);
      mesh.name = `WebSplatPool_${i}`;
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 3;
      this.root.add(mesh);
      this.persistentSplats[i] = {
        mesh,
        mat,
        active: false,
        age: 0,
        baseScale: 1.0,
      };
    }

    this.scene.add(this.root);
  }

  private createStrandRig(sideIndex: number, phaseOffset: number, normalOffsetM: number): StrandRig {
    const label = sideIndex === 0 ? 'Left' : 'Right';

    // Primary braided 36-segment tensile silk cable
    const primaryBuilt = createDynamicTubeGeometry(PRIMARY_RADIAL_SEGMENTS);
    const primarySilk = createSilkMaterial(this.textures, false);
    const primaryMesh = new THREE.Mesh(primaryBuilt.geometry, primarySilk.material);
    primaryMesh.name = `WebStrandPrimary_${label}`;
    primaryMesh.visible = false;
    primaryMesh.frustumCulled = false;
    primaryMesh.castShadow = false;
    primaryMesh.receiveShadow = false;
    primaryMesh.renderOrder = 4;
    this.root.add(primaryMesh);

    // Secondary 36-segment helical outer silk wisp
    const wispBuilt = createDynamicTubeGeometry(WISP_RADIAL_SEGMENTS);
    const wispSilk = createSilkMaterial(this.textures, true);
    const wispMesh = new THREE.Mesh(wispBuilt.geometry, wispSilk.material);
    wispMesh.name = `WebStrandWisp_${label}`;
    wispMesh.visible = false;
    wispMesh.frustumCulled = false;
    wispMesh.castShadow = false;
    wispMesh.receiveShadow = false;
    wispMesh.renderOrder = 5;
    this.root.add(wispMesh);

    // Active star-shaped facade anchor splat decal
    const splatMat = createSplatMaterial(this.textures);
    const splatMesh = new THREE.Mesh(this.sharedSplatGeo, splatMat);
    splatMesh.name = `WebAnchorSplat_${label}`;
    splatMesh.visible = false;
    splatMesh.frustumCulled = false;
    splatMesh.castShadow = false;
    splatMesh.receiveShadow = false;
    splatMesh.renderOrder = 3;
    this.root.add(splatMesh);

    // Pressurized wrist nozzle silk burst cone
    const nozzleMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xf4f9ff),
      map: this.textures.nozzleAlpha,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const nozzleMesh = new THREE.Mesh(this.sharedNozzleGeo, nozzleMat);
    nozzleMesh.name = `WebNozzleSpray_${label}`;
    nozzleMesh.visible = false;
    nozzleMesh.frustumCulled = false;
    nozzleMesh.castShadow = false;
    nozzleMesh.receiveShadow = false;
    nozzleMesh.renderOrder = 6;
    this.root.add(nozzleMesh);

    return {
      sideIndex,
      phaseOffset,
      normalOffsetM,
      primaryMesh,
      primaryGeo: primaryBuilt.geometry,
      primaryPosAttr: primaryBuilt.posAttr,
      primaryNormAttr: primaryBuilt.normAttr,
      primaryUvAttr: primaryBuilt.uvAttr,
      primaryMat: primarySilk.material,
      primaryUniforms: primarySilk.uniforms,
      wispMesh,
      wispGeo: wispBuilt.geometry,
      wispPosAttr: wispBuilt.posAttr,
      wispNormAttr: wispBuilt.normAttr,
      wispUvAttr: wispBuilt.uvAttr,
      wispMat: wispSilk.material,
      wispUniforms: wispSilk.uniforms,
      splatMesh,
      splatMat,
      nozzleMesh,
      nozzleMat,
      spineX: new Float32Array(RING_COUNT),
      spineY: new Float32Array(RING_COUNT),
      spineZ: new Float32Array(RING_COUNT),
      tanX: new Float32Array(RING_COUNT),
      tanY: new Float32Array(RING_COUNT),
      tanZ: new Float32Array(RING_COUNT),
      sideX: new Float32Array(RING_COUNT),
      sideY: new Float32Array(RING_COUNT),
      sideZ: new Float32Array(RING_COUNT),
      biX: new Float32Array(RING_COUNT),
      biY: new Float32Array(RING_COUNT),
      biZ: new Float32Array(RING_COUNT),
      prevSideAxis: new THREE.Vector3(1, 0, 0),
      cachedAnchor: new THREE.Vector3(),
      cachedHandPos: new THREE.Vector3(),
      cachedAttachNormal: new THREE.Vector3(0, 1, 0),
      cachedSplatQuat: new THREE.Quaternion(),
      wasActive: false,
      hasImpacted: false,
      impactAge: 10.0,
      splatPopAge: 10.0,
      splatBaseScale: 1.0,
      releaseTimer: 0.0,
      cachedRestLength: 10.0,
      cachedTension: 0.0,
      cachedSpanLen: 10.0,
      anchorHashAngle: 0.0,
    };
  }

  /**
   * Updates both left and right silk web strands, whip waves, catenary sag,
   * tensile micro-vibration, nozzle flares, and facade anchor splat decals in-place.
   */
  public update(
    time: number,
    state: HeroPhysicsState,
    leftHandPos: THREE.Vector3,
    rightHandPos: THREE.Vector3
  ): void {
    if (this.disposed) return;

    let dt = 0.016;
    let timeDiscontinuity = false;
    if (this.lastTime >= 0) {
      const rawDt = time - this.lastTime;
      if (rawDt < 0 || rawDt > 0.5) {
        timeDiscontinuity = true;
        dt = 0.016;
      } else {
        dt = clamp(rawDt, 0.0005, 0.05);
      }
    }
    this.lastTime = time;

    if (timeDiscontinuity) {
      this.clearTransientTrails();
    }

    this.updateStrand(this.leftRig, state.leftWeb, leftHandPos, state.velocity, time, dt);
    this.updateStrand(this.rightRig, state.rightWeb, rightHandPos, state.velocity, time, dt);
    this.updatePersistentSplats(dt);
  }

  private clearTransientTrails(): void {
    this.leftRig.releaseTimer = 0.0;
    this.rightRig.releaseTimer = 0.0;
    for (let i = 0; i < PERSISTENT_SPLAT_POOL_SIZE; i++) {
      const slot = this.persistentSplats[i];
      slot.active = false;
      slot.mesh.visible = false;
    }
  }

  private depositPersistentSplat(rig: StrandRig): void {
    if (!rig.hasImpacted) return;

    const slot = this.persistentSplats[this.persistentSplatCursor];
    this.persistentSplatCursor = (this.persistentSplatCursor + 1) % PERSISTENT_SPLAT_POOL_SIZE;

    slot.active = true;
    slot.age = 0.0;
    slot.baseScale = rig.splatBaseScale;

    slot.mesh.position.copy(rig.cachedAnchor).addScaledVector(rig.cachedAttachNormal, rig.normalOffsetM);
    slot.mesh.quaternion.copy(rig.cachedSplatQuat);
    slot.mesh.scale.setScalar(rig.splatBaseScale);
    slot.mat.opacity = 0.94;
    slot.mesh.visible = true;
  }

  private updatePersistentSplats(dt: number): void {
    for (let i = 0; i < PERSISTENT_SPLAT_POOL_SIZE; i++) {
      const slot = this.persistentSplats[i];
      if (!slot.active) continue;

      slot.age += dt;
      if (slot.age >= PERSISTENT_SPLAT_LIFETIME) {
        slot.active = false;
        slot.mesh.visible = false;
        continue;
      }

      // Hold crisply for first 60% of lifetime, then dissolve gracefully
      const fadeProgress = smoothstep(PERSISTENT_SPLAT_LIFETIME * 0.58, PERSISTENT_SPLAT_LIFETIME, slot.age);
      slot.mat.opacity = 0.94 * (1.0 - fadeProgress);
    }
  }

  private updateStrand(
    rig: StrandRig,
    web: WebLineState,
    handPosInput: THREE.Vector3,
    heroVelocity: THREE.Vector3,
    time: number,
    dt: number
  ): void {
    const handPos = isFiniteVec3(handPosInput) ? handPosInput : web.handWorldPos;

    if (web.active && isFiniteVec3(web.anchor) && isFiniteVec3(handPos)) {
      // Detect fresh shot OR mid-air direct re-anchor jump
      const anchorJumped =
        rig.wasActive && rig.cachedAnchor.distanceToSquared(web.anchor) > 0.25;

      if (!rig.wasActive || anchorJumped) {
        if (anchorJumped && rig.hasImpacted) {
          this.depositPersistentSplat(rig);
        }
        rig.wasActive = true;
        rig.hasImpacted = false;
        rig.impactAge = 10.0;
        rig.splatPopAge = 10.0;
        rig.releaseTimer = 0.0;
        rig.anchorHashAngle = hashAnchorAngle(web.anchor.x, web.anchor.y, web.anchor.z, rig.sideIndex);

        // Seed a clean initial parallel-transport reference axis perpendicular to launch chord
        this._chord.subVectors(web.anchor, handPos);
        const initLen = this._chord.length();
        if (initLen > 1e-4) {
          this._chordDir.copy(this._chord).multiplyScalar(1.0 / initLen);
          const refAxis = Math.abs(this._chordDir.y) > 0.94 ? FALLBACK_AXIS_X : WORLD_UP;
          rig.prevSideAxis.crossVectors(refAxis, this._chordDir);
          if (rig.prevSideAxis.lengthSq() > 1e-6) {
            rig.prevSideAxis.normalize();
          } else {
            rig.prevSideAxis.set(1, 0, 0);
          }
        }
      }

      // Guard against zero-length / degenerate initial frame
      const shootProgress = clamp(web.shootProgress, 0.0, 1.0);
      if (shootProgress <= 0.002) {
        this.hideRig(rig);
        return;
      }

      // Compute clean unit facade normal
      this.resolveAttachNormal(web.attachNormal, handPos, web.anchor, this._normal);
      rig.cachedAttachNormal.copy(this._normal);
      rig.cachedAnchor.copy(web.anchor);
      rig.cachedHandPos.copy(handPos);
      rig.cachedRestLength = web.restLength;
      rig.cachedTension = clamp(web.tension, 0.0, 2.0);

      // Endpoint slightly proud of wall surface so strand seats cleanly into 3D splat collar
      this._p0.copy(handPos);
      this._p1.copy(web.anchor).addScaledVector(this._normal, rig.normalOffsetM + 0.025);

      const fullDist = this._p0.distanceTo(this._p1);
      if (fullDist < 0.05) {
        this.hideRig(rig);
        return;
      }
      rig.cachedSpanLen = fullDist;

      // Impact detection when leading silk bolus reaches skyscraper facade
      const tipFracCheck = shootProgress < 0.999 ? 1.0 - Math.pow(1.0 - shootProgress, 1.65) : 1.0;
      if (!rig.hasImpacted && tipFracCheck >= 0.992) {
        rig.hasImpacted = true;
        rig.impactAge = 0.0;
        rig.splatPopAge = 0.0;
      } else if (rig.hasImpacted) {
        rig.impactAge += dt;
        rig.splatPopAge += dt;
      }

      // Build dynamic 36-segment spine & update primary + secondary silk tubes in-place
      this.evaluateActiveStrand(
        rig,
        this._p0,
        this._p1,
        web.restLength,
        rig.cachedTension,
        shootProgress,
        heroVelocity,
        time,
        1.0,
        false
      );

      // Update facade star-shaped anchor splat decal oriented to attachNormal
      this.updateActiveSplat(rig, fullDist);

      // Update pressurized wrist nozzle spray cone during rapid launch
      this.updateNozzleSpray(rig, this._p0, shootProgress, time);
      return;
    }

    // Transition from active -> detached: hand off splat to persistent pool & start brief recoil fade
    if (rig.wasActive) {
      rig.wasActive = false;
      rig.splatMesh.visible = false;
      rig.nozzleMesh.visible = false;

      if (rig.hasImpacted) {
        this.depositPersistentSplat(rig);
      }

      // Avoid stretched ghost recoil if player teleported across Manhattan
      const jumpedFar =
        isFiniteVec3(handPos) && rig.cachedHandPos.distanceToSquared(handPos) > 1600.0;
      rig.releaseTimer = jumpedFar ? 0.0 : RELEASE_RECOIL_DURATION;
    }

    // Render brief cinematic recoil whip-out & fade on web release
    if (rig.releaseTimer > 0.0) {
      rig.releaseTimer -= dt;
      if (rig.releaseTimer <= 0.0) {
        rig.releaseTimer = 0.0;
        this.hideRig(rig);
        return;
      }

      const fadeAlpha = clamp(rig.releaseTimer / RELEASE_RECOIL_DURATION, 0.0, 1.0);
      const recoilProgress = 1.0 - fadeAlpha;

      // Severed web snaps gently away from hand & droops as it dissolves
      if (isFiniteVec3(handPos)) {
        rig.cachedHandPos.lerp(handPos, 0.35);
      }
      this._p0.copy(rig.cachedHandPos);
      // Retract slightly toward anchor as the silk recoils
      this._p1.copy(rig.cachedAnchor).addScaledVector(rig.cachedAttachNormal, rig.normalOffsetM + 0.025);
      this._p0.lerp(this._p1, recoilProgress * 0.24);
      this._p0.y -= recoilProgress * recoilProgress * 1.4;

      const recoilDist = this._p0.distanceTo(this._p1);
      if (recoilDist < 0.08) {
        rig.releaseTimer = 0.0;
        this.hideRig(rig);
        return;
      }

      this.evaluateActiveStrand(
        rig,
        this._p0,
        this._p1,
        recoilDist * (1.0 + 0.16 * recoilProgress),
        0.0,
        1.0,
        heroVelocity,
        time,
        fadeAlpha * fadeAlpha,
        true
      );
      rig.splatMesh.visible = false;
      rig.nozzleMesh.visible = false;
      return;
    }

    this.hideRig(rig);
  }

  private hideRig(rig: StrandRig): void {
    rig.primaryMesh.visible = false;
    rig.wispMesh.visible = false;
    rig.splatMesh.visible = false;
    rig.nozzleMesh.visible = false;
  }

  private resolveAttachNormal(
    attachNormal: THREE.Vector3,
    handPos: THREE.Vector3,
    anchor: THREE.Vector3,
    out: THREE.Vector3
  ): void {
    if (isFiniteVec3(attachNormal)) {
      const lenSq = attachNormal.lengthSq();
      if (lenSq > 1e-6) {
        out.copy(attachNormal).multiplyScalar(1.0 / Math.sqrt(lenSq));
        return;
      }
    }
    out.subVectors(handPos, anchor);
    const fallbackSq = out.lengthSq();
    if (fallbackSq > 1e-6) {
      out.multiplyScalar(1.0 / Math.sqrt(fallbackSq));
    } else {
      out.set(0, 1, 0);
    }
  }

  /**
   * Computes all 37 spine positions (whip wave, hyperbolic catenary sag, aerodynamic drag,
   * and high-frequency Mersenne tensile micro-vibration), builds rotation-minimizing frames,
   * and writes vertices + smooth normals + anchored UVs directly into the GPU buffers.
   */
  private evaluateActiveStrand(
    rig: StrandRig,
    p0: THREE.Vector3,
    p1Full: THREE.Vector3,
    restLength: number,
    tension: number,
    shootProgress: number,
    heroVelocity: THREE.Vector3,
    time: number,
    fadeAlpha: number,
    isReleasing: boolean
  ): void {
    const isShooting = shootProgress < 0.999;
    // Ballistic punchy ease-out: bursts fast from wrist shooter and locks solidly onto anchor at p = 1
    const tipFrac = isShooting ? 1.0 - Math.pow(1.0 - shootProgress, 1.65) : 1.0;

    // Effective tip position along chord
    const endX = p0.x + (p1Full.x - p0.x) * tipFrac;
    const endY = p0.y + (p1Full.y - p0.y) * tipFrac;
    const endZ = p0.z + (p1Full.z - p0.z) * tipFrac;

    const dx = endX - p0.x;
    const dy = endY - p0.y;
    const dz = endZ - p0.z;
    const spanLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (spanLen < 0.04) {
      this.hideRig(rig);
      return;
    }

    const invSpan = 1.0 / spanLen;
    this._chordDir.set(dx * invSpan, dy * invSpan, dz * invSpan);

    // Parallel-transport the strand's base perpendicular frame from previous frame (gimbal-flip free!)
    const prevDot = rig.prevSideAxis.dot(this._chordDir);
    this._sideAxis
      .copy(rig.prevSideAxis)
      .addScaledVector(this._chordDir, -prevDot);
    const sideSq = this._sideAxis.lengthSq();
    if (sideSq > 1e-6) {
      this._sideAxis.multiplyScalar(1.0 / Math.sqrt(sideSq));
    } else {
      const ref = Math.abs(this._chordDir.y) > 0.92 ? FALLBACK_AXIS_X : WORLD_UP;
      this._sideAxis.crossVectors(ref, this._chordDir).normalize();
    }
    rig.prevSideAxis.copy(this._sideAxis);
    this._biAxis.crossVectors(this._chordDir, this._sideAxis).normalize();

    // Gravity direction projected perpendicular to chord (for true hanging catenary sag)
    // grav = (0, -1, 0), gravPerp = grav - dot(grav, chordDir) * chordDir
    const gravDotT = -this._chordDir.y;
    this._gravPerp.set(
      -gravDotT * this._chordDir.x,
      -1.0 - gravDotT * this._chordDir.y,
      -gravDotT * this._chordDir.z
    );
    const gravPerpLen = this._gravPerp.length();
    if (gravPerpLen > 1e-4) {
      // Scale smoothly so vertical webs don't sag sideways, horizontal webs take full gravity weight
      this._gravPerp.multiplyScalar(1.0 / gravPerpLen);
    } else {
      this._gravPerp.set(0, 0, 0);
    }

    // Perpendicular aerodynamic slipstream bow from hero speed
    const vx = Number.isFinite(heroVelocity.x) ? heroVelocity.x : 0.0;
    const vy = Number.isFinite(heroVelocity.y) ? heroVelocity.y : 0.0;
    const vz = Number.isFinite(heroVelocity.z) ? heroVelocity.z : 0.0;
    const vDotT = vx * this._chordDir.x + vy * this._chordDir.y + vz * this._chordDir.z;
    this._velPerp.set(
      vx - vDotT * this._chordDir.x,
      vy - vDotT * this._chordDir.y,
      vz - vDotT * this._chordDir.z
    );

    // -----------------------------------------------------------------------
    // Physical Wave & Sag Envelopes
    // -----------------------------------------------------------------------
    const slackFactor = isShooting ? 0.0 : clamp(1.0 - tension * 1.35, 0.0, 1.0);

    // 1. Damped sinusoidal travelling whip-wave during shootProgress < 1
    const shootWhipEnv = isShooting ? Math.pow(1.0 - shootProgress, 0.68) : 0.0;
    const shootWhipAmp = clamp(spanLen * 0.044, 0.14, 1.38) * shootWhipEnv;

    // 2. Transient elastic impact snap/pluck decaying cleanly after attaching
    const impactRingEnv =
      !isShooting && !isReleasing && rig.impactAge < IMPACT_RING_DURATION
        ? Math.exp(-rig.impactAge * 12.5) * (1.0 - rig.impactAge / IMPACT_RING_DURATION)
        : 0.0;
    const impactPluckAmp = clamp(spanLen * 0.016, 0.06, 0.42) * impactRingEnv;

    // 3. Realistic hyperbolic catenary sag when slack (geometric excess + self-weight)
    let sagMag = 0.0;
    if (!isShooting) {
      const excess = Math.max(0.0, restLength - spanLen);
      // Shallow catenary arc-length relation: s = sqrt(3/8 * L * dL)
      const excessSag =
        excess > 0.01 ? Math.sqrt(0.375 * spanLen * Math.min(excess, spanLen * 0.24)) : 0.0;
      const selfWeightSag = clamp(spanLen * 0.017, 0.04, 1.25) * slackFactor * slackFactor;
      const tensionStiffen = 1.0 / (1.0 + tension * 4.2);
      sagMag =
        clamp((excessSag * (0.4 + 0.6 * slackFactor) + selfWeightSag) * tensionStiffen, 0.0, Math.min(spanLen * 0.24, 5.2)) *
        gravPerpLen;
    }

    // 4. High-frequency tensile micro-vibration proportional to web.tension (Mersenne string modes)
    const vibTension = isShooting || isReleasing ? 0.0 : clamp(tension, 0.0, 1.8);
    const vibAmp = vibTension * clamp(spanLen * 0.0011, 0.006, 0.032);
    const freqScale = 1.0 + Math.sqrt(vibTension) * 0.85;
    const vibW1 = time * 44.0 * freqScale + rig.phaseOffset;
    const vibW2 = time * 89.0 * freqScale + rig.phaseOffset * 1.7;
    const vibW3 = time * 134.0 * freqScale + rig.phaseOffset * 2.3;
    const vibSin1 = Math.sin(vibW1);
    const vibCos1 = Math.cos(vibW1 * 1.07 + 0.8);
    const vibSin2 = Math.sin(vibW2);
    const vibCos3 = Math.cos(vibW3);

    // 5. Aerodynamic bow (subtle wind trailing opposite hero velocity, stronger when shooting/slack)
    const windFactor =
      (isShooting ? 0.0038 * shootWhipEnv : 0.0032 * slackFactor) *
      clamp(spanLen * 0.025, 0.2, 1.4);

    // 6. Release recoil loose flutter
    const recoilAmp = isReleasing ? (1.0 - fadeAlpha) * clamp(spanLen * 0.028, 0.12, 0.85) : 0.0;

    // -----------------------------------------------------------------------
    // Populate 37 Spine Points
    // -----------------------------------------------------------------------
    const spineX = rig.spineX;
    const spineY = rig.spineY;
    const spineZ = rig.spineZ;

    const sx = this._sideAxis.x;
    const sy = this._sideAxis.y;
    const sz = this._sideAxis.z;
    const bx = this._biAxis.x;
    const by = this._biAxis.y;
    const bz = this._biAxis.z;
    const gx = this._gravPerp.x;
    const gy = this._gravPerp.y;
    const gz = this._gravPerp.z;
    const wvx = this._velPerp.x;
    const wvy = this._velPerp.y;
    const wvz = this._velPerp.z;

    const shootTimePhase = time * 48.0 + shootProgress * 15.0 + rig.phaseOffset;
    const impactPhase = rig.impactAge * 58.0 + rig.phaseOffset;

    for (let i = 0; i < RING_COUNT; i++) {
      const u = U_LUT[i];
      const sinPi = SIN_PI_LUT[i];
      const sin2Pi = SIN_2PI_LUT[i];
      const sin3Pi = SIN_3PI_LUT[i];
      const cat = CATENARY_LUT[i];

      let px = p0.x + dx * u;
      let py = p0.y + dy * u;
      let pz = p0.z + dz * u;

      let offSide = 0.0;
      let offBi = 0.0;

      // Damped travelling corkscrew whip-wave during rapid web launch
      if (shootWhipAmp > 1e-4) {
        // Stronger whip amplitude racing toward leading half, cleanly pinned to 0 at wrist & tip
        const spatial = sinPi * (0.45 + 0.55 * Math.pow(u, 0.55));
        const wave1 = u * 16.5 - shootTimePhase;
        const wave2 = u * 29.0 - shootTimePhase * 1.48;
        offSide += spatial * shootWhipAmp * (0.76 * Math.sin(wave1) + 0.24 * Math.sin(wave2));
        offBi += spatial * shootWhipAmp * (0.58 * Math.cos(wave1 + 0.45) + 0.20 * Math.cos(wave2 - 0.3));
      }

      // Elastic attachment snap-pluck wave
      if (impactPluckAmp > 1e-4) {
        const pluck = Math.sin(impactPhase) * sinPi * 0.65 + Math.cos(impactPhase * 1.85) * sin2Pi * 0.35;
        offSide += impactPluckAmp * pluck;
        offBi += impactPluckAmp * Math.cos(impactPhase * 1.35) * sinPi * 0.45;
      }

      // High-frequency Mersenne tensile micro-vibration proportional to web.tension
      if (vibAmp > 1e-5) {
        offSide += vibAmp * (0.56 * sinPi * vibSin1 + 0.30 * sin2Pi * vibSin2 + 0.14 * sin3Pi * vibCos3);
        offBi += vibAmp * (0.52 * sinPi * vibCos1 - 0.28 * sin2Pi * vibCos3 + 0.16 * sin3Pi * vibSin2);
      }

      // Loose sinusoidal whip during release dissolve
      if (recoilAmp > 1e-4) {
        const rw = u * 11.0 - time * 24.0 + rig.phaseOffset;
        offSide += sinPi * recoilAmp * Math.sin(rw);
        offBi += sinPi * recoilAmp * 0.65 * Math.cos(rw * 1.3);
      }

      // Apply local side/binormal wave offsets + hyperbolic catenary sag + aerodynamic drag bow
      px += sx * offSide + bx * offBi + gx * (cat * sagMag) - wvx * (sinPi * windFactor);
      py += sy * offSide + by * offBi + gy * (cat * sagMag) - wvy * (sinPi * windFactor);
      pz += sz * offSide + bz * offBi + gz * (cat * sagMag) - wvz * (sinPi * windFactor);

      spineX[i] = px;
      spineY[i] = py;
      spineZ[i] = pz;
    }

    // -----------------------------------------------------------------------
    // Compute Parallel-Transport Bishop Frames Along Curved 37-Point Spine
    // -----------------------------------------------------------------------
    const tanX = rig.tanX;
    const tanY = rig.tanY;
    const tanZ = rig.tanZ;
    const sideX = rig.sideX;
    const sideY = rig.sideY;
    const sideZ = rig.sideZ;
    const biX = rig.biX;
    const biY = rig.biY;
    const biZ = rig.biZ;

    for (let i = 0; i < RING_COUNT; i++) {
      let tx: number;
      let ty: number;
      let tz: number;
      if (i === 0) {
        tx = spineX[1] - spineX[0];
        ty = spineY[1] - spineY[0];
        tz = spineZ[1] - spineZ[0];
      } else if (i === SPINE_SEGMENTS) {
        tx = spineX[SPINE_SEGMENTS] - spineX[SPINE_SEGMENTS - 1];
        ty = spineY[SPINE_SEGMENTS] - spineY[SPINE_SEGMENTS - 1];
        tz = spineZ[SPINE_SEGMENTS] - spineZ[SPINE_SEGMENTS - 1];
      } else {
        tx = spineX[i + 1] - spineX[i - 1];
        ty = spineY[i + 1] - spineY[i - 1];
        tz = spineZ[i + 1] - spineZ[i - 1];
      }

      const tLenSq = tx * tx + ty * ty + tz * tz;
      if (tLenSq > 1e-10) {
        const invT = 1.0 / Math.sqrt(tLenSq);
        tx *= invT;
        ty *= invT;
        tz *= invT;
      } else {
        tx = this._chordDir.x;
        ty = this._chordDir.y;
        tz = this._chordDir.z;
      }

      tanX[i] = tx;
      tanY[i] = ty;
      tanZ[i] = tz;

      // Parallel-transport side axis cleanly from previous ring
      let ux = i === 0 ? sx : sideX[i - 1];
      let uy = i === 0 ? sy : sideY[i - 1];
      let uz = i === 0 ? sz : sideZ[i - 1];

      const uDotT = ux * tx + uy * ty + uz * tz;
      ux -= uDotT * tx;
      uy -= uDotT * ty;
      uz -= uDotT * tz;

      const uLenSq = ux * ux + uy * uy + uz * uz;
      if (uLenSq > 1e-10) {
        const invU = 1.0 / Math.sqrt(uLenSq);
        ux *= invU;
        uy *= invU;
        uz *= invU;
      } else {
        ux = sx;
        uy = sy;
        uz = sz;
      }

      sideX[i] = ux;
      sideY[i] = uy;
      sideZ[i] = uz;

      // Right-handed binormal V = T x U
      biX[i] = ty * uz - tz * uy;
      biY[i] = tz * ux - tx * uz;
      biZ[i] = tx * uy - ty * ux;
    }

    // -----------------------------------------------------------------------
    // Write Primary 3-Ply Braided Tensile Silk Tube In-Place
    // -----------------------------------------------------------------------
    // Subtle span-aware thickness: delicate (~1.4cm) close up in VR/1st-person,
    // cleanly anti-aliased & legible (~3.2cm) across 90m Manhattan avenue swings!
    const baseCableRadius = clamp(0.0135 + spanLen * 0.00024, 0.0135, 0.033);
    // Slight tensile thinning under high load (Poisson contraction)
    const tensionThinning = 1.0 - clamp(tension, 0.0, 1.5) * 0.065;
    const cableRadius = baseCableRadius * tensionThinning;

    // Anchor UVs to leading tip / skyscraper anchor so silk visibly extrudes out of wrist nozzle
    const uvLengthScale = clamp(spanLen * 0.92, 4.0, 72.0);

    const pPos = rig.primaryPosAttr.array as Float32Array;
    const pNorm = rig.primaryNormAttr.array as Float32Array;
    const pUv = rig.primaryUvAttr.array as Float32Array;

    for (let i = 0; i < RING_COUNT; i++) {
      const u = U_LUT[i];
      const cx = spineX[i];
      const cy = spineY[i];
      const cz = spineZ[i];
      const ux = sideX[i];
      const uy = sideY[i];
      const uz = sideZ[i];
      const vxR = biX[i];
      const vyR = biY[i];
      const vzR = biZ[i];

      // Longitudinal profile:
      // - Crisp compact wrist nozzle exit at u=0..0.06
      // - Streamlined liquid-silk spearhead bolus at leading tip while shootProgress < 1
      // - Flared root convergence into the 3D skyscraper anchor collar once attached
      let profile = 1.0;
      if (u < 0.07) {
        profile = 0.68 + 0.32 * smoothstep(0.0, 0.07, u);
      }
      if (isShooting) {
        if (u > 0.86) {
          const tipT = (u - 0.86) / 0.14;
          // Aerodynamic teardrop bolus swelling then tapering to a fast silk point
          const bolus = 1.0 + 0.92 * Math.sin(tipT * Math.PI);
          const tipClose = 1.0 - smoothstep(0.84, 1.0, tipT);
          profile *= bolus * (0.18 + 0.82 * tipClose);
        }
      } else if (u > 0.91) {
        // Flare gracefully into the 3D anchor collar on the skyscraper facade
        const anchorT = (u - 0.91) / 0.09;
        profile *= 1.0 + 0.58 * anchorT * anchorT;
      }

      const ringR = cableRadius * profile;
      const twistAngle = u * 6.0 * Math.PI + rig.phaseOffset;
      const uvV = (1.0 - u) * uvLengthScale;
      const ringBase = i * PRIMARY_RADIAL_VERTS;

      for (let j = 0; j < PRIMARY_RADIAL_VERTS; j++) {
        const theta = PRIMARY_THETA[j];
        const ct = PRIMARY_COS[j];
        const st = PRIMARY_SIN[j];

        // Subtle physical 3-ply braided cross-section modulation (Nyquist-safe across 12 radial x 36 rings)
        const braidAngle = 3.0 * theta + twistAngle;
        const braidMod = 1.0 + 0.095 * Math.cos(braidAngle);
        const rLocal = ringR * braidMod;

        // Radial direction and perturbed braid normal for crisp twisted specular glints
        const rnx = ux * ct + vxR * st;
        const rny = uy * ct + vyR * st;
        const rnz = uz * ct + vzR * st;

        // Tangent around circumference (-sin * U + cos * V)
        const ctanX = -ux * st + vxR * ct;
        const ctanY = -uy * st + vyR * ct;
        const ctanZ = -uz * st + vzR * ct;
        const slopePerturb = 0.24 * Math.sin(braidAngle);

        let nx = rnx + ctanX * slopePerturb;
        let ny = rny + ctanY * slopePerturb;
        let nz = rnz + ctanZ * slopePerturb;
        const invNLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= invNLen;
        ny *= invNLen;
        nz *= invNLen;

        const vIdx = ringBase + j;
        const v3 = vIdx * 3;
        pPos[v3] = cx + rnx * rLocal;
        pPos[v3 + 1] = cy + rny * rLocal;
        pPos[v3 + 2] = cz + rnz * rLocal;

        pNorm[v3] = nx;
        pNorm[v3 + 1] = ny;
        pNorm[v3 + 2] = nz;

        pUv[vIdx * 2 + 1] = uvV;
      }
    }

    rig.primaryPosAttr.needsUpdate = true;
    rig.primaryNormAttr.needsUpdate = true;
    rig.primaryUvAttr.needsUpdate = true;

    // Update primary silk uniforms & visibility
    rig.primaryUniforms.uTime.value = time;
    rig.primaryUniforms.uTension.value = tension;
    rig.primaryUniforms.uShootFlash.value = isShooting ? 0.85 : impactRingEnv * 0.7;
    rig.primaryUniforms.uSlack.value = slackFactor;
    rig.primaryUniforms.uFade.value = fadeAlpha;
    rig.primaryMat.opacity = 0.94 * fadeAlpha;
    rig.primaryMat.depthWrite = fadeAlpha > 0.55;
    rig.primaryMesh.visible = true;

    // -----------------------------------------------------------------------
    // Write Secondary Helical Outer Silk Micro-Filament In-Place
    // -----------------------------------------------------------------------
    const wPos = rig.wispPosAttr.array as Float32Array;
    const wNorm = rig.wispNormAttr.array as Float32Array;
    const wUv = rig.wispUvAttr.array as Float32Array;

    // Loose outer silk filament spirals wider during launch/slack and pulls tight onto cable under tension
    const orbitBase =
      cableRadius * (1.28 + 2.4 * shootWhipEnv + 1.55 * slackFactor + 1.2 * impactRingEnv) +
      (isReleasing ? (1.0 - fadeAlpha) * 0.08 : 0.0);
    const wispTubeRadius = cableRadius * 0.36;
    const helixTurns = (isShooting ? 4.5 : 3.5) * TWO_PI;
    const helixSpin = time * (isShooting ? 18.0 : 3.5) + rig.phaseOffset * 1.4;

    for (let i = 0; i < RING_COUNT; i++) {
      const u = U_LUT[i];
      const pin = SIN_PI_LUT[i];
      const ux = sideX[i];
      const uy = sideY[i];
      const uz = sideZ[i];
      const vxR = biX[i];
      const vyR = biY[i];
      const vzR = biZ[i];

      const helixAng = u * helixTurns - helixSpin;
      const ch = Math.cos(helixAng);
      const sh = Math.sin(helixAng);
      const orbitR = orbitBase * pin;

      const wcx = spineX[i] + (ux * ch + vxR * sh) * orbitR;
      const wcy = spineY[i] + (uy * ch + vyR * sh) * orbitR;
      const wcz = spineZ[i] + (uz * ch + vzR * sh) * orbitR;

      // Taper micro-filament cleanly into wrist nozzle & anchor knot
      const wr = wispTubeRadius * (0.28 + 0.72 * pin);
      const uvV = (1.0 - u) * uvLengthScale * 0.7;
      const ringBase = i * WISP_RADIAL_VERTS;

      for (let j = 0; j < WISP_RADIAL_VERTS; j++) {
        const ct = WISP_COS[j];
        const st = WISP_SIN[j];

        const nx = ux * ct + vxR * st;
        const ny = uy * ct + vyR * st;
        const nz = uz * ct + vzR * st;

        const vIdx = ringBase + j;
        const v3 = vIdx * 3;
        wPos[v3] = wcx + nx * wr;
        wPos[v3 + 1] = wcy + ny * wr;
        wPos[v3 + 2] = wcz + nz * wr;

        wNorm[v3] = nx;
        wNorm[v3 + 1] = ny;
        wNorm[v3 + 2] = nz;

        wUv[vIdx * 2 + 1] = uvV;
      }
    }

    rig.wispPosAttr.needsUpdate = true;
    rig.wispNormAttr.needsUpdate = true;
    rig.wispUvAttr.needsUpdate = true;

    rig.wispUniforms.uTime.value = time;
    rig.wispUniforms.uTension.value = tension;
    rig.wispUniforms.uShootFlash.value = isShooting ? 0.95 : impactRingEnv * 0.85;
    rig.wispUniforms.uSlack.value = slackFactor;
    rig.wispUniforms.uFade.value = fadeAlpha;
    rig.wispMat.opacity = (isShooting ? 0.68 : 0.48 + 0.14 * slackFactor) * fadeAlpha;
    rig.wispMesh.visible = true;
  }

  /**
   * Positions and orients the star-shaped silk anchor-splat decal squarely onto the
   * skyscraper facade using `web.attachNormal`, with an elastic impact burst pop.
   */
  private updateActiveSplat(rig: StrandRig, fullDist: number): void {
    if (!rig.hasImpacted) {
      rig.splatMesh.visible = false;
      return;
    }

    // Align splat local +Z directly to facade attachNormal + deterministic per-anchor roll
    this._tmpQuat.setFromUnitVectors(UNIT_Z, rig.cachedAttachNormal);
    this._rollQuat.setFromAxisAngle(rig.cachedAttachNormal, rig.anchorHashAngle);
    rig.cachedSplatQuat.multiplyQuaternions(this._rollQuat, this._tmpQuat);

    // Distance-aware readable splat diameter (~0.72m up close, up to ~1.45m high up on supertalls)
    const baseScale = clamp(0.68 + fullDist * 0.0115, 0.72, 1.48);
    rig.splatBaseScale = baseScale;

    // Energetic elastic burst pop on exact moment of wall impact
    let popFactor = 1.0;
    if (rig.splatPopAge < SPLAT_POP_DURATION) {
      const t = clamp(rig.splatPopAge / SPLAT_POP_DURATION, 0.0, 1.0);
      // Fast expand from 0.22 -> 1.15 overshoot -> settle smoothly to 1.0
      popFactor = 0.22 + 0.78 * (1.0 - Math.pow(1.0 - t, 3.0)) + 0.18 * Math.sin(t * Math.PI) * (1.0 - t);
    }

    rig.splatMesh.position
      .copy(rig.cachedAnchor)
      .addScaledVector(rig.cachedAttachNormal, rig.normalOffsetM);
    rig.splatMesh.quaternion.copy(rig.cachedSplatQuat);
    rig.splatMesh.scale.setScalar(baseScale * popFactor);
    rig.splatMat.opacity = 0.96;
    rig.splatMesh.visible = true;
  }

  /**
   * Updates the pressurized wrist web-shooter silk mist flare while shootProgress < 0.8.
   */
  private updateNozzleSpray(
    rig: StrandRig,
    handPos: THREE.Vector3,
    shootProgress: number,
    time: number
  ): void {
    if (shootProgress >= 0.82) {
      rig.nozzleMesh.visible = false;
      return;
    }

    const launchDir = this._tmpVecA.set(rig.tanX[0], rig.tanY[0], rig.tanZ[0]);
    if (launchDir.lengthSq() < 1e-6) {
      rig.nozzleMesh.visible = false;
      return;
    }
    launchDir.normalize();

    const env = Math.sin((shootProgress / 0.82) * Math.PI);
    this._tmpQuat.setFromUnitVectors(UNIT_Z, launchDir);
    this._rollQuat.setFromAxisAngle(launchDir, time * 22.0 + rig.phaseOffset);
    rig.nozzleMesh.quaternion.multiplyQuaternions(this._rollQuat, this._tmpQuat);
    rig.nozzleMesh.position.copy(handPos);

    const axialScale = 0.65 + 0.85 * shootProgress;
    const radialScale = 0.7 + 0.55 * env;
    rig.nozzleMesh.scale.set(radialScale, radialScale, axialScale);
    rig.nozzleMat.opacity = 0.68 * env;
    rig.nozzleMesh.visible = true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.scene.remove(this.root);

    this.disposeRig(this.leftRig);
    this.disposeRig(this.rightRig);

    for (let i = 0; i < this.persistentSplats.length; i++) {
      this.persistentSplats[i].mat.dispose();
    }

    this.sharedSplatGeo.dispose();
    this.sharedNozzleGeo.dispose();

    this.textures.silkAlbedo.dispose();
    this.textures.silkNormal.dispose();
    this.textures.silkRoughness.dispose();
    this.textures.splatAlbedo.dispose();
    this.textures.splatNormal.dispose();
    this.textures.splatRoughness.dispose();
    this.textures.nozzleAlpha.dispose();
  }

  private disposeRig(rig: StrandRig): void {
    rig.primaryGeo.dispose();
    rig.primaryMat.dispose();
    rig.wispGeo.dispose();
    rig.wispMat.dispose();
    rig.splatMat.dispose();
    rig.nozzleMat.dispose();
  }
}
