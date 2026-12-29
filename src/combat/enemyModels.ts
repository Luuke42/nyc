/**
 * Film-Reference Procedural 3D Tactical Enemy Characters, Shared PBR Texture Atlas,
 * Sculpted Silk Web-Cocoon, Crime Heist Beacon Prop & Diegetic Spider-Sense Halo
 * for Super Hero New York (Three.js WebGL2 + WebXR Quest 3S / PC).
 *
 * Visual & Engineering Standards:
 *  - ZERO bare primitive parts (no Box/Cylinder/Sphere/ConeGeometry on characters or props).
 *    All curved anatomy, helmets, visors, limbs, barrels, scopes, reactor cores, and silk
 *    cocoons use >= 24 radial segment LatheGeometry; all armor plates, chest rigs, pauldrons,
 *    weapons, gauntlets, and heist crates use beveled ExtrudeGeometry with normalized UVs.
 *  - Per-bone geometry merging by material + shared archetype geometry/material/texture pools
 *    keep Quest 3S VR draw calls & GPU memory lean even with full enemy squads active.
 *  - ZERO trick banners or text HUD overlays — all combat cues (Spider-Sense arc, laser sight,
 *    telegraph halo, world micro-bars, crime hologram column) are 100% diegetic 3D.
 *  - ZERO per-frame heap allocations inside runtime `update()` loops.
 */

import * as THREE from 'three';
import type {
  CameraMode,
  EncounterLocationKind,
  EnemyArchetype,
} from '../types';

// ============================================================================
// Public Interfaces
// ============================================================================

export interface EnemyArchetypeMaterials {
  kevlar: THREE.MeshStandardMaterial;
  armor: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  weaponMetal: THREE.MeshStandardMaterial;
  visorBase: THREE.MeshStandardMaterial;
  energyAccent: THREE.MeshStandardMaterial;
}

export interface EnemyArchetypeGeometrySet {
  hipY: number;
  headTopY: number;
  torsoOffsetY: number;
  neckOffsetY: number;
  shoulderX: number;
  shoulderY: number;
  upperArmLen: number;
  forearmLen: number;
  hipX: number;
  thighLen: number;
  weaponRestPitchX: number;
  muzzleLocalPos: THREE.Vector3;

  // Rigidly skinned whole-body material-batched geometries (collapses 26 meshes -> 6 draw calls!)
  skinnedKevlar: THREE.BufferGeometry;
  skinnedArmor: THREE.BufferGeometry;
  skinnedTrim: THREE.BufferGeometry;
  skinnedEnergy: THREE.BufferGeometry;

  // Individual head visor (per-instance telegraph flash) & weapon chassis
  headVisor: THREE.BufferGeometry;
  weaponMetal: THREE.BufferGeometry;

  webCocoon: THREE.BufferGeometry;
}

export interface EnemyModelResources {
  textures: {
    kevlarAlbedo: THREE.CanvasTexture;
    kevlarNormal: THREE.CanvasTexture;
    kevlarOrm: THREE.CanvasTexture;
    armorAlbedo: THREE.CanvasTexture;
    armorNormal: THREE.CanvasTexture;
    armorOrm: THREE.CanvasTexture;
    silkAlbedo: THREE.CanvasTexture;
    silkNormal: THREE.CanvasTexture;
    silkOrm: THREE.CanvasTexture;
    techEmissive: THREE.CanvasTexture;
  };
  archetypes: Record<EnemyArchetype, EnemyArchetypeMaterials>;
  geometries: Record<EnemyArchetype, EnemyArchetypeGeometrySet>;
  sharedMaterials: {
    webCocoon: THREE.MeshStandardMaterial;
    laserSight: THREE.MeshBasicMaterial;
    telegraphRing: THREE.ShaderMaterial;
    healthBarBg: THREE.MeshBasicMaterial;
    healthBarFill: THREE.MeshBasicMaterial;
    webBarFill: THREE.MeshBasicMaterial;
    crateBody: THREE.MeshStandardMaterial;
    crateTrim: THREE.MeshStandardMaterial;
    crateClampBase: THREE.MeshStandardMaterial;
    dishMetal: THREE.MeshStandardMaterial;
  };
  sharedGeometries: {
    laserBeam: THREE.BufferGeometry;
    telegraphHalo: THREE.BufferGeometry;
    healthBarBg: THREE.BufferGeometry;
    healthBarFill: THREE.BufferGeometry;
    webBarFill: THREE.BufferGeometry;
    crateBody: THREE.BufferGeometry;
    crateTrim: THREE.BufferGeometry;
    crateClamps: THREE.BufferGeometry;
    relayBase: THREE.BufferGeometry;
    relayDish: THREE.BufferGeometry;
    relayEmitter: THREE.BufferGeometry;
    beaconColumn: THREE.BufferGeometry;
  };
  dispose(): void;
}

export interface EnemyRig {
  root: THREE.Group;
  hips: THREE.Object3D;
  torso: THREE.Object3D;
  head: THREE.Object3D;
  leftUpperArm: THREE.Object3D;
  leftForearm: THREE.Object3D;
  rightUpperArm: THREE.Object3D;
  rightForearm: THREE.Object3D;
  leftThigh: THREE.Object3D;
  leftShin: THREE.Object3D;
  rightThigh: THREE.Object3D;
  rightShin: THREE.Object3D;
  weaponGroup: THREE.Object3D;
  muzzlePoint: THREE.Object3D;
  webCocoon: THREE.Mesh;
  laserSight: THREE.Mesh;
  telegraphRing: THREE.Mesh;
  healthBarBg: THREE.Mesh;
  healthBarFill: THREE.Mesh;
  webBarFill: THREE.Mesh;
  visorMaterial: THREE.MeshStandardMaterial;
  skeleton: THREE.Skeleton;
  primaryShadowMesh: THREE.Mesh;
  secondaryShadowMesh: THREE.Mesh;
}

export interface CrimeObjectiveVisual {
  root: THREE.Group;
  beaconColumn: THREE.Mesh;
  beaconMaterial: THREE.ShaderMaterial;
  dishHead: THREE.Group;
  clampGlowMaterial: THREE.MeshStandardMaterial;
  update(time: number, alertIntensity?: number, playerDistance?: number): void;
  dispose(): void;
}

export interface SpiderSenseVisual {
  root: THREE.Group;
  update(
    time: number,
    intensity: number,
    threatAngleRad: number,
    cameraMode: CameraMode,
    heroHeadPos: THREE.Vector3,
    camera: THREE.Camera
  ): void;
  dispose(): void;
}

// ============================================================================
// Constants & Zero-Allocation Scratch Math
// ============================================================================

const TEX_SIZE = 512;
const BAR_WIDTH = 0.54;
const BAR_BG_WIDTH = 0.58;
const BAR_BG_HEIGHT = 0.056;
const HP_BAR_HEIGHT = 0.022;
const WEB_BAR_HEIGHT = 0.014;
const BEACON_HEIGHT_M = 140.0;

const _scratchCamPos = new THREE.Vector3();
const _scratchCamQuat = new THREE.Quaternion();
const _scratchForward = new THREE.Vector3();

// ============================================================================
// Deterministic PRNG & Periodic Noise Utilities
// ============================================================================

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashGrid(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function buildSeamlessNoise128(
  seed: number,
  basePeriod: number,
  octaves: number,
  persistence: number
): Float32Array {
  const size = 128;
  const out = new Float32Array(size * size);
  let amp = 1.0;
  let ampSum = 0.0;
  let period = basePeriod;

  for (let o = 0; o < octaves; o++) {
    const octSeed = seed + o * 1013;
    const invSize = period / size;
    for (let y = 0; y < size; y++) {
      const fy = y * invSize;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const y1 = y0 + 1;
      const row = y * size;
      for (let x = 0; x < size; x++) {
        const fx = x * invSize;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const x1 = x0 + 1;

        const v00 = hashGrid(x0, y0, period, octSeed);
        const v10 = hashGrid(x1, y0, period, octSeed);
        const v01 = hashGrid(x0, y1, period, octSeed);
        const v11 = hashGrid(x1, y1, period, octSeed);

        const vx0 = v00 + (v10 - v00) * sx;
        const vx1 = v01 + (v11 - v01) * sx;
        out[row + x] += (vx0 + (vx1 - vx0) * sy) * amp;
      }
    }
    ampSum += amp;
    amp *= persistence;
    period *= 2;
  }

  const invSum = 1 / ampSum;
  for (let i = 0; i < out.length; i++) {
    out[i] *= invSum;
  }
  return out;
}

function sampleNoise128(noise: Float32Array, fx: number, fy: number): number {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const ix0 = x0 & 127;
  const iy0 = (y0 & 127) << 7;
  const ix1 = (x0 + 1) & 127;
  const iy1 = ((y0 + 1) & 127) << 7;

  const v00 = noise[iy0 | ix0];
  const v10 = noise[iy0 | ix1];
  const v01 = noise[iy1 | ix0];
  const v11 = noise[iy1 | ix1];

  const vx0 = v00 + (v10 - v00) * tx;
  const vx1 = v01 + (v11 - v01) * tx;
  return vx0 + (vx1 - vx0) * ty;
}

// ============================================================================
// Procedural 512x512 PBR Texture Atlas Generators (Albedo, Sobel Normal, ORM, Emissive)
// ============================================================================

function createCanvas2D(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Failed to create 2D canvas context for enemy PBR texture generation');
  }
  return { canvas, ctx };
}

function configureTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Converts a tileable 8-bit height field (`Float32Array` in [0..1]) into a seamless
 * OpenGL tangent-space Normal Map (`NoColorSpace`) via periodic 3x3 Sobel gradients.
 */
function heightFieldToNormalTexture(
  height: Float32Array,
  size: number,
  strength: number
): THREE.CanvasTexture {
  const mask = size - 1;
  const { canvas, ctx } = createCanvas2D(size);
  const img = ctx.createImageData(size, size);
  const dst = img.data;
  const scale = strength * 0.25;

  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size;
    const yc = y * size;
    const yp = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;

      const tl = height[ym + xm];
      const tm = height[ym + x];
      const tr = height[ym + xp];
      const ml = height[yc + xm];
      const mr = height[yc + xp];
      const bl = height[yp + xm];
      const bm = height[yp + x];
      const br = height[yp + xp];

      // OpenGL tangent space (flipY = true): nx = left - right, ny = bottom - top
      const nx = (tl + 2 * ml + bl - (tr + 2 * mr + br)) * scale;
      const ny = (bl + 2 * bm + br - (tl + 2 * tm + tr)) * scale;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + 1.0);

      const outIdx = (yc + x) << 2;
      dst[outIdx] = clampByte(Math.round((nx * invLen * 0.5 + 0.5) * 255));
      dst[outIdx + 1] = clampByte(Math.round((ny * invLen * 0.5 + 0.5) * 255));
      dst[outIdx + 2] = clampByte(Math.round((invLen * 0.5 + 0.5) * 255));
      dst[outIdx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return configureTexture(canvas, THREE.NoColorSpace);
}

/**
 * 1. Carbon-Kevlar Ballistic Hex-Weave PBR Set (512x512):
 *    Micro-hexagonal tactical ballistic weave cells with diagonal twill fibers,
 *    metallic carbon seam weave, and double-stitched reinforcement panel seams.
 */
function generateCarbonKevlarPBR(fineNoise: Float32Array): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  orm: THREE.CanvasTexture;
} {
  const size = TEX_SIZE;
  const { canvas: albCanvas, ctx: albCtx } = createCanvas2D(size);
  const { canvas: ormCanvas, ctx: ormCtx } = createCanvas2D(size);
  const albImg = albCtx.createImageData(size, size);
  const ormImg = ormCtx.createImageData(size, size);
  const alb = albImg.data;
  const orm = ormImg.data;
  const height = new Float32Array(size * size);

  // Seamless periodic hex lattice: 32 columns x 32 rows tiled cleanly across 512px
  const cellW = 16.0;
  const cellH = 16.0;

  for (let y = 0; y < size; y++) {
    const row = y * size;
    const nyCoord = y * 0.25;
    // Periodic horizontal panel seam at y = 128 and y = 384
    const seamDistY = Math.min(Math.abs(((y + 128) & 255) - 128), 20);
    const isHorizontalSeam = seamDistY < 3;
    const isStitchRow = seamDistY === 5;

    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      const nFine = sampleNoise128(fineNoise, x * 0.35, nyCoord);

      // Compute seamless hexagonal cell distance using shifted brick-hex metric
      const gy = y / cellH;
      const r0 = Math.floor(gy);
      const fy = gy - r0;
      const shift = (r0 & 1) * 0.5;
      const gx = x / cellW + shift;
      const fx = gx - Math.floor(gx);

      // Distance from hex cell center in periodic [0,1] domain
      const dx = Math.abs(fx - 0.5);
      const dy = Math.abs(fy - 0.5);
      const hexDist = Math.max(dx * 1.1547 + dy * 0.57735, dy * 1.1547);

      // Smooth raised hex dome + crisp trench wall
      const edgeT = clamp((0.52 - hexDist) / 0.14, 0, 1);
      const dome = edgeT * edgeT * (3 - 2 * edgeT);

      // Diagonal carbon-kevlar twill weave micro-ribs inside each hex cell
      const twillPhase = ((x + y) % 6) / 6.0;
      const crossPhase = ((x - y + 512) % 6) / 6.0;
      const weave = 0.5 + 0.5 * Math.sin(twillPhase * Math.PI * 2) * Math.cos(crossPhase * Math.PI * 2);
      const carbonThread = ((x + (y << 1)) & 7) === 0 ? 1.0 : 0.0;

      // Vertical reinforcement seam at x = 0 / 256
      const seamDistX = Math.min(Math.abs(((x + 128) & 255) - 128), 20);
      const inSeam = isHorizontalSeam || seamDistX < 3;
      const isStitch =
        (!inSeam && isStitchRow && seamDistY === 5 && ((x >> 2) & 1) === 0) ||
        (!inSeam && seamDistX === 5 && ((y >> 2) & 1) === 0);

      let hVal = 0.24 + dome * 0.54 + weave * 0.12 * dome + (nFine - 0.5) * 0.05;
      let ao = 0.66 + dome * 0.34;
      let rough = 0.72 - dome * 0.16 - carbonThread * 0.14 + (nFine - 0.5) * 0.06;
      let metal = 0.08 + carbonThread * 0.28 * dome;

      // Base neutral charcoal-silver so archetype material color tints cleanly
      let shade = 112 + dome * 58 + weave * 22 + carbonThread * 18 + (nFine - 0.5) * 14;

      if (inSeam) {
        hVal = 0.14;
        ao = 0.52;
        rough = 0.82;
        metal = 0.05;
        shade = 72;
      } else if (isStitch) {
        hVal = 0.88;
        ao = 0.92;
        rough = 0.42;
        metal = 0.45;
        shade = 198;
      }

      height[row + x] = clamp(hVal, 0, 1);

      alb[idx] = clampByte(shade * 0.96);
      alb[idx + 1] = clampByte(shade * 0.99);
      alb[idx + 2] = clampByte(shade * 1.05);
      alb[idx + 3] = 255;

      orm[idx] = clampByte(clamp(ao, 0.45, 1.0) * 255);
      orm[idx + 1] = clampByte(clamp(rough, 0.25, 0.95) * 255);
      orm[idx + 2] = clampByte(clamp(metal, 0.0, 1.0) * 255);
      orm[idx + 3] = 255;
    }
  }

  albCtx.putImageData(albImg, 0, 0);
  ormCtx.putImageData(ormImg, 0, 0);

  return {
    albedo: configureTexture(albCanvas, THREE.SRGBColorSpace),
    normal: heightFieldToNormalTexture(height, size, 4.6),
    orm: configureTexture(ormCanvas, THREE.NoColorSpace),
  };
}

/**
 * 2. Beveled Gunmetal / Matte Titanium Armor Plate PBR Set (512x512):
 *    Directional brushed metal grain, recessed chamfered panel lines, countersunk
 *    micro-bolts, tactical vent louvers, bright brushed edge wear & subtle combat scratches.
 *    Neutral light-titanium albedo allows crisp per-archetype tinting via `material.color`.
 */
function generateTitaniumArmorPBR(
  fineNoise: Float32Array,
  macroNoise: Float32Array
): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  orm: THREE.CanvasTexture;
} {
  const size = TEX_SIZE;
  const { canvas: albCanvas, ctx: albCtx } = createCanvas2D(size);
  const { canvas: ormCanvas, ctx: ormCtx } = createCanvas2D(size);
  const albImg = albCtx.createImageData(size, size);
  const ormImg = ormCtx.createImageData(size, size);
  const alb = albImg.data;
  const orm = ormImg.data;
  const height = new Float32Array(size * size);

  // Base brushed titanium field
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      // Anisotropic horizontal brushed metal streaks + subtle macro alloy variation
      const brushed = sampleNoise128(fineNoise, x * 0.08, y * 1.45);
      const micro = sampleNoise128(fineNoise, x * 0.45, y * 0.45);
      const macro = sampleNoise128(macroNoise, x * 0.25, y * 0.25);

      const hVal = 0.62 + (brushed - 0.5) * 0.05 + (micro - 0.5) * 0.03;
      const baseLum = 176 + (brushed - 0.5) * 22 + (macro - 0.5) * 26;
      const rough = 0.40 + (macro - 0.5) * 0.12 + (brushed - 0.5) * 0.06;
      const metal = 0.80 + (brushed - 0.5) * 0.08;

      height[row + x] = clamp(hVal, 0, 1);

      alb[idx] = clampByte(baseLum * 0.96);
      alb[idx + 1] = clampByte(baseLum * 0.99);
      alb[idx + 2] = clampByte(baseLum * 1.04);
      alb[idx + 3] = 255;

      orm[idx] = 248; // R: AO
      orm[idx + 1] = clampByte(clamp(rough, 0.18, 0.85) * 255); // G: Roughness
      orm[idx + 2] = clampByte(clamp(metal, 0.2, 0.98) * 255); // B: Metalness
      orm[idx + 3] = 255;
    }
  }

  // Helper to carve chamfered panel grooves + metallic edge wear highlights
  const carveGrooveH = (cy: number, x0: number, x1: number, halfW: number): void => {
    for (let dy = -halfW - 3; dy <= halfW + 3; dy++) {
      const y = (cy + dy + size) & (size - 1);
      const row = y * size;
      const ady = Math.abs(dy);
      for (let x = x0; x <= x1; x++) {
        const px = (x + size) & (size - 1);
        const idx = (row + px) << 2;
        if (ady <= halfW) {
          const depth = 1.0 - (ady / (halfW + 1)) * 0.35;
          height[row + px] = Math.min(height[row + px], 0.22 * (1 - depth * 0.5));
          alb[idx] = clampByte(alb[idx] * 0.48);
          alb[idx + 1] = clampByte(alb[idx + 1] * 0.50);
          alb[idx + 2] = clampByte(alb[idx + 2] * 0.53);
          orm[idx] = 128;
          orm[idx + 1] = 175;
          orm[idx + 2] = 108;
        } else if (ady <= halfW + 2) {
          // Subtle chamfered edge-wear metallic highlight right next to panel seam
          const wear = 0.5 + 0.5 * sampleNoise128(fineNoise, px * 0.5, y * 0.5);
          height[row + px] = Math.min(1.0, height[row + px] + 0.05);
          alb[idx] = clampByte(alb[idx] + 24 * wear);
          alb[idx + 1] = clampByte(alb[idx + 1] + 26 * wear);
          alb[idx + 2] = clampByte(alb[idx + 2] + 30 * wear);
          orm[idx + 1] = clampByte(orm[idx + 1] - 32 * wear);
          orm[idx + 2] = clampByte(Math.min(250, orm[idx + 2] + 24 * wear));
        }
      }
    }
  };

  const carveGrooveV = (cx: number, y0: number, y1: number, halfW: number): void => {
    for (let y = y0; y <= y1; y++) {
      const py = (y + size) & (size - 1);
      const row = py * size;
      for (let dx = -halfW - 3; dx <= halfW + 3; dx++) {
        const px = (cx + dx + size) & (size - 1);
        const idx = (row + px) << 2;
        const adx = Math.abs(dx);
        if (adx <= halfW) {
          height[row + px] = Math.min(height[row + px], 0.18);
          alb[idx] = clampByte(alb[idx] * 0.48);
          alb[idx + 1] = clampByte(alb[idx + 1] * 0.50);
          alb[idx + 2] = clampByte(alb[idx + 2] * 0.53);
          orm[idx] = 128;
          orm[idx + 1] = 175;
          orm[idx + 2] = 108;
        } else if (adx <= halfW + 2) {
          const wear = 0.5 + 0.5 * sampleNoise128(fineNoise, px * 0.5, py * 0.5);
          height[row + px] = Math.min(1.0, height[row + px] + 0.05);
          alb[idx] = clampByte(alb[idx] + 24 * wear);
          alb[idx + 1] = clampByte(alb[idx + 1] + 26 * wear);
          alb[idx + 2] = clampByte(alb[idx + 2] + 30 * wear);
          orm[idx + 1] = clampByte(orm[idx + 1] - 32 * wear);
          orm[idx + 2] = clampByte(Math.min(250, orm[idx + 2] + 24 * wear));
        }
      }
    }
  };

  // Armor panel seam layout (tileable military-tech sub-plating)
  carveGrooveH(0, 0, size - 1, 2);
  carveGrooveH(256, 0, size - 1, 2);
  carveGrooveH(128, 0, 255, 1);
  carveGrooveH(384, 256, size - 1, 1);
  carveGrooveV(0, 0, size - 1, 2);
  carveGrooveV(256, 0, size - 1, 2);
  carveGrooveV(128, 256, size - 1, 1);
  carveGrooveV(384, 0, 255, 1);

  // Countersunk hex-socket micro-bolts at panel corners
  const stampBolt = (bx: number, by: number, rad: number): void => {
    for (let dy = -rad - 2; dy <= rad + 2; dy++) {
      const py = (by + dy + size) & (size - 1);
      const row = py * size;
      for (let dx = -rad - 2; dx <= rad + 2; dx++) {
        const px = (bx + dx + size) & (size - 1);
        const d = Math.hypot(dx, dy);
        const idx = (row + px) << 2;
        if (d <= rad * 0.45) {
          // Inner hex socket recess
          height[row + px] = 0.14;
          alb[idx] = 68;
          alb[idx + 1] = 72;
          alb[idx + 2] = 78;
          orm[idx] = 110;
          orm[idx + 1] = 165;
          orm[idx + 2] = 180;
        } else if (d <= rad) {
          // Raised beveled bolt flange
          height[row + px] = 0.84;
          alb[idx] = 205;
          alb[idx + 1] = 210;
          alb[idx + 2] = 218;
          orm[idx] = 235;
          orm[idx + 1] = 72;
          orm[idx + 2] = 242;
        } else if (d <= rad + 1.8) {
          // Countersunk collar trench
          height[row + px] = 0.34;
          alb[idx] = clampByte(alb[idx] * 0.65);
          alb[idx + 1] = clampByte(alb[idx + 1] * 0.65);
          alb[idx + 2] = clampByte(alb[idx + 2] * 0.68);
          orm[idx] = 152;
        }
      }
    }
  };

  const boltPositions: ReadonlyArray<readonly [number, number]> = [
    [18, 18], [238, 18], [18, 110], [238, 110],
    [18, 146], [238, 146], [18, 238], [238, 238],
    [274, 18], [366, 18], [402, 18], [494, 18],
    [274, 238], [366, 238], [402, 238], [494, 238],
    [18, 274], [110, 274], [146, 274], [238, 274],
    [18, 494], [110, 494], [146, 494], [238, 494],
    [274, 274], [494, 274], [274, 366], [494, 366],
    [274, 402], [494, 402], [274, 494], [494, 494],
  ];
  for (const [bx, by] of boltPositions) {
    stampBolt(bx, by, 5.5);
  }

  // Recessed tactical louver cooling slots in quadrant (295..475, 425..475)
  for (let slat = 0; slat < 4; slat++) {
    const sy = 428 + slat * 12;
    carveGrooveH(sy, 298, 470, 2);
  }

  // Fine deterministic combat scratches exposing bright low-roughness titanium beneath finish
  const rand = mulberry32(42197);
  for (let s = 0; s < 48; s++) {
    let sx = rand() * size;
    let sy = rand() * size;
    const angle = (rand() - 0.5) * 1.4 + (s % 2 === 0 ? 0.25 : -0.35);
    const len = 14 + rand() * 44;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    for (let step = 0; step < len; step++) {
      const px = ((Math.round(sx) % size) + size) & (size - 1);
      const py = ((Math.round(sy) % size) + size) & (size - 1);
      const fade = Math.sin((step / len) * Math.PI);
      const row = py * size;
      const idx = (row + px) << 2;
      height[row + px] = Math.max(0.1, height[row + px] - 0.14 * fade);
      alb[idx] = clampByte(alb[idx] + 38 * fade);
      alb[idx + 1] = clampByte(alb[idx + 1] + 40 * fade);
      alb[idx + 2] = clampByte(alb[idx + 2] + 44 * fade);
      orm[idx + 1] = clampByte(Math.max(42, orm[idx + 1] - 58 * fade));
      orm[idx + 2] = clampByte(Math.min(252, orm[idx + 2] + 38 * fade));
      sx += ca;
      sy += sa;
    }
  }

  albCtx.putImageData(albImg, 0, 0);
  ormCtx.putImageData(ormImg, 0, 0);

  return {
    albedo: configureTexture(albCanvas, THREE.SRGBColorSpace),
    normal: heightFieldToNormalTexture(height, size, 5.2),
    orm: configureTexture(ormCanvas, THREE.NoColorSpace),
  };
}

/**
 * 3. Braided Silk Web-Cocoon PBR Set (512x512):
 *    Organic multi-layer crisscrossed glossy pearlescent spider-silk strands
 *    with crisp cylindrical height profiles for Sobel normals & iridescent silk roughness.
 */
function generateBraidedSilkPBR(fineNoise: Float32Array): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  orm: THREE.CanvasTexture;
} {
  const size = TEX_SIZE;
  const { canvas: albCanvas, ctx: albCtx } = createCanvas2D(size);
  const { canvas: ormCanvas, ctx: ormCtx } = createCanvas2D(size);
  const albImg = albCtx.createImageData(size, size);
  const ormImg = ormCtx.createImageData(size, size);
  const alb = albImg.data;
  const orm = ormImg.data;
  const height = new Float32Array(size * size);

  // Initialize deeper woven spider-silk base layer
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const n = sampleNoise128(fineNoise, x * 0.22, y * 0.22);
      height[row + x] = 0.16 + n * 0.12;
    }
  }

  // Stamp periodic organic braided silk strands across multiple wrap angles
  // Integer slope ratios guarantee 100% seamless tiling across [0..512)!
  const rand = mulberry32(90210);
  const strandPasses: ReadonlyArray<{
    count: number;
    dx: number;
    dy: number;
    minW: number;
    maxW: number;
    amp: number;
    wobbleAmp: number;
    wobbleFreq: number;
  }> = [
    { count: 28, dx: 1, dy: 0, minW: 5.0, maxW: 11.0, amp: 0.42, wobbleAmp: 7.5, wobbleFreq: 2 },
    { count: 24, dx: 1, dy: 1, minW: 4.5, maxW: 9.5, amp: 0.46, wobbleAmp: 6.0, wobbleFreq: 2 },
    { count: 24, dx: 1, dy: -1, minW: 4.5, maxW: 9.5, amp: 0.48, wobbleAmp: 6.0, wobbleFreq: 3 },
    { count: 18, dx: 2, dy: 1, minW: 3.0, maxW: 6.5, amp: 0.52, wobbleAmp: 5.0, wobbleFreq: 2 },
    { count: 18, dx: 2, dy: -1, minW: 3.0, maxW: 6.5, amp: 0.54, wobbleAmp: 5.0, wobbleFreq: 2 },
    { count: 32, dx: 1, dy: 2, minW: 1.8, maxW: 3.6, amp: 0.62, wobbleAmp: 4.0, wobbleFreq: 4 },
  ];

  const twoPiOverSize = (Math.PI * 2) / size;

  for (const pass of strandPasses) {
    const dirLen = Math.hypot(pass.dx, pass.dy);
    const nx = -pass.dy / dirLen;
    const ny = pass.dx / dirLen;

    for (let i = 0; i < pass.count; i++) {
      const originX = rand() * size;
      const originY = rand() * size;
      const halfWidth = pass.minW + rand() * (pass.maxW - pass.minW);
      const phase = rand() * Math.PI * 2;
      const strandAmp = pass.amp * (0.78 + rand() * 0.34);
      const steps = Math.ceil(size * dirLen * 1.15);
      const stepScale = size / steps;

      for (let s = 0; s < steps; s++) {
        const t = s * stepScale;
        const wobble = Math.sin(t * twoPiOverSize * pass.wobbleFreq + phase) * pass.wobbleAmp;
        const cx = originX + pass.dx * t + nx * wobble;
        const cy = originY + pass.dy * t + ny * wobble;
        const braidTwist = 0.86 + 0.14 * Math.sin(t * 0.28 + phase);

        const rad = Math.ceil(halfWidth + 1);
        for (let o = -rad; o <= rad; o++) {
          const distFrac = Math.abs(o) / halfWidth;
          if (distFrac >= 1.0) continue;
          const px = ((Math.round(cx + nx * o) % size) + size) & (size - 1);
          const py = ((Math.round(cy + ny * o) % size) + size) & (size - 1);
          // Cylindrical convex silk cable cross-section
          const profile = Math.sqrt(Math.max(0, 1.0 - distFrac * distFrac));
          const candidateH = clamp(0.28 + profile * strandAmp * braidTwist, 0, 1);
          const idx = py * size + px;
          if (candidateH > height[idx]) {
            height[idx] = height[idx] * 0.22 + candidateH * 0.78;
          }
        }
      }
    }
  }

  // Convert rich silk height field into pearlescent ivory-white Albedo + ORM
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const h = height[row + x];
      const micro = sampleNoise128(fineNoise, x * 0.6, y * 0.6);
      const idx = (row + x) << 2;

      const sheen = clamp((h - 0.18) / 0.76, 0, 1);
      const r = 186 + sheen * 64 + (micro - 0.5) * 8;
      const g = 192 + sheen * 60 + (micro - 0.5) * 8;
      const b = 204 + sheen * 50 + (micro - 0.5) * 8;

      alb[idx] = clampByte(r);
      alb[idx + 1] = clampByte(g);
      alb[idx + 2] = clampByte(b);
      alb[idx + 3] = 255;

      // Deep pockets have higher AO shadow & roughness; outer braided crowns are pearlescent glossy
      const ao = 0.58 + sheen * 0.42;
      const rough = 0.56 - sheen * 0.31 + (micro - 0.5) * 0.04;
      const metal = 0.04 + sheen * 0.08;

      orm[idx] = clampByte(ao * 255);
      orm[idx + 1] = clampByte(clamp(rough, 0.2, 0.68) * 255);
      orm[idx + 2] = clampByte(metal * 255);
      orm[idx + 3] = 255;
    }
  }

  albCtx.putImageData(albImg, 0, 0);
  ormCtx.putImageData(ormImg, 0, 0);

  return {
    albedo: configureTexture(albCanvas, THREE.SRGBColorSpace, 2, 2),
    normal: heightFieldToNormalTexture(height, size, 6.0),
    orm: configureTexture(ormCanvas, THREE.NoColorSpace, 2, 2),
  };
}

/**
 * 4. Shared Emissive Tech-Visor & Reactor Core Louver Pattern (512x512, sRGB):
 *    Neutral high-contrast white/silver HUD scan-grid + glowing energy core slats,
 *    tinted cleanly per archetype via `material.emissive`.
 */
function generateTechEmissiveMap(): THREE.CanvasTexture {
  const size = TEX_SIZE;
  const { canvas, ctx } = createCanvas2D(size);

  ctx.fillStyle = '#d8e4f0';
  ctx.fillRect(0, 0, size, size);

  // Subtle glowing core gradient bands
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0.0, '#c8d6e6');
  grad.addColorStop(0.25, '#ffffff');
  grad.addColorStop(0.5, '#e2eef8');
  grad.addColorStop(0.75, '#ffffff');
  grad.addColorStop(1.0, '#c8d6e6');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Crisp micro-tech HUD scanlines & optical louver bars
  ctx.fillStyle = 'rgba(20, 26, 36, 0.28)';
  for (let y = 0; y < size; y += 8) {
    ctx.fillRect(0, y, size, 2);
  }

  // Fine hexagonal/diagonal optic mesh overlay
  ctx.strokeStyle = 'rgba(18, 22, 30, 0.22)';
  ctx.lineWidth = 1.5;
  for (let i = -size; i < size * 2; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + size, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
  }

  // Bright horizontal focus bands for visors & reactor vents
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.fillRect(0, size * 0.44, size, size * 0.12);

  return configureTexture(canvas, THREE.SRGBColorSpace);
}

// ============================================================================
// Sculpted Film-Reference Geometry Builders (ZERO Bare Primitives!)
// ============================================================================

function ensureUv1(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv');
  if (uv && !geo.getAttribute('uv1')) {
    geo.setAttribute('uv1', uv.clone());
  }
  return geo;
}

function createRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const cr = Math.min(r, hw * 0.9, hh * 0.9);
  const s = new THREE.Shape();
  s.moveTo(-hw + cr, -hh);
  s.lineTo(hw - cr, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + cr);
  s.lineTo(hw, hh - cr);
  s.quadraticCurveTo(hw, hh, hw - cr, hh);
  s.lineTo(-hw + cr, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - cr);
  s.lineTo(-hw, -hh + cr);
  s.quadraticCurveTo(-hw, -hh, -hw + cr, -hh);
  return s;
}

function createChamferPlateShape(
  topW: number,
  botW: number,
  h: number,
  chamfer: number
): THREE.Shape {
  const htw = topW * 0.5;
  const hbw = botW * 0.5;
  const hh = h * 0.5;
  const ct = Math.min(chamfer, htw * 0.65, hh * 0.45);
  const cb = Math.min(chamfer, hbw * 0.65, hh * 0.45);
  const s = new THREE.Shape();
  s.moveTo(-hbw + cb, -hh);
  s.lineTo(hbw - cb, -hh);
  s.lineTo(hbw, -hh + cb);
  s.lineTo(htw, hh - ct);
  s.lineTo(htw - ct, hh);
  s.lineTo(-htw + ct, hh);
  s.lineTo(-htw, hh - ct);
  s.lineTo(-hbw, -hh + cb);
  s.closePath();
  return s;
}

function createHexShape(radius: number): THREE.Shape {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const x = Math.cos(a) * radius;
    const y = Math.sin(a) * radius;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

/**
 * Builds a centered, beveled ExtrudeGeometry with cleanly scaled UVs and uv1 for aoMap.
 */
function makeBeveledExtrude(
  shape: THREE.Shape,
  depth: number,
  bevelThickness = 0.012,
  bevelSize = 0.010,
  uvScale = 2.6,
  bevelSegments = 2
): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.004, depth),
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments,
    curveSegments: 12,
    steps: 1,
  });
  geo.translate(0, 0, -depth * 0.5);

  const uv = geo.getAttribute('uv');
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale);
    }
    uv.needsUpdate = true;
  }

  geo.computeVertexNormals();
  return ensureUv1(geo);
}

/**
 * Builds a sculpted LatheGeometry with STRICTLY >= 24 radial segments, optional
 * elliptical cross-section scaling (anatomical muscle/helmet contours), and clean UVs.
 */
function makeSculptedLathe(
  profile: ReadonlyArray<readonly [number, number]>,
  segments = 24,
  scaleX = 1.0,
  scaleZ = 1.0,
  phiStart = 0,
  phiLength = Math.PI * 2,
  uvScaleU = 1.5,
  uvScaleV = 2.4
): THREE.BufferGeometry {
  const safeSegs = Math.max(24, segments);
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < profile.length; i++) {
    pts.push(new THREE.Vector2(Math.max(0.0005, profile[i][0]), profile[i][1]));
  }
  const geo = new THREE.LatheGeometry(pts, safeSegs, phiStart, phiLength);
  if (scaleX !== 1.0 || scaleZ !== 1.0) {
    geo.scale(scaleX, 1.0, scaleZ);
  }

  const uv = geo.getAttribute('uv');
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * uvScaleU, uv.getY(i) * uvScaleV);
    }
    uv.needsUpdate = true;
  }

  geo.computeVertexNormals();
  return ensureUv1(geo);
}

/**
 * Transforms a geometry in-place (scale -> rotateXYZ -> translate) and returns it.
 */
function transformGeo(
  geo: THREE.BufferGeometry,
  tx = 0,
  ty = 0,
  tz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.BufferGeometry {
  if (sx !== 1 || sy !== 1 || sz !== 1) geo.scale(sx, sy, sz);
  if (rx !== 0) geo.rotateX(rx);
  if (ry !== 0) geo.rotateY(ry);
  if (rz !== 0) geo.rotateZ(rz);
  if (tx !== 0 || ty !== 0 || tz !== 0) geo.translate(tx, ty, tz);
  return geo;
}

/**
 * Merges an array of BufferGeometries into a single draw-call geometry, normalizing
 * attributes (`position`, `normal`, `uv`, `uv1`) and disposing temporary input geometries.
 */
function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    if (!pos || pos.count === 0) {
      g.dispose();
      continue;
    }
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
    }
    ensureUv1(g);
    normalized.push(g);
    totalVerts += pos.count;
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outUv1 = new Float32Array(totalVerts * 2);

  let vOffset = 0;
  for (let i = 0; i < normalized.length; i++) {
    const g = normalized[i];
    const pos = g.getAttribute('position');
    const norm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const uv1 = g.getAttribute('uv1');
    const count = pos.count;

    for (let v = 0; v < count; v++) {
      const i3 = (vOffset + v) * 3;
      const i2 = (vOffset + v) * 2;
      outPos[i3] = pos.getX(v);
      outPos[i3 + 1] = pos.getY(v);
      outPos[i3 + 2] = pos.getZ(v);

      outNorm[i3] = norm.getX(v);
      outNorm[i3 + 1] = norm.getY(v);
      outNorm[i3 + 2] = norm.getZ(v);

      outUv[i2] = uv.getX(v);
      outUv[i2 + 1] = uv.getY(v);

      outUv1[i2] = uv1.getX(v);
      outUv1[i2 + 1] = uv1.getY(v);
    }

    vOffset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  merged.setAttribute('uv1', new THREE.BufferAttribute(outUv1, 2));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

interface RigidSkinnedPart {
  geo: THREE.BufferGeometry | null;
  boneIndex: number;
  ox: number;
  oy: number;
  oz: number;
}

/**
 * Merges multiple bone-local geometries into a single rigidly-bound `SkinnedMesh` BufferGeometry
 * (each vertex translated into root bind-pose space with `skinIndex = [boneIndex,0,0,0]`,
 * `skinWeight = [1,0,0,0]`). Cuts enemy draw calls by ~80% with 100% identical AAA geometry!
 */
function mergeRigidSkinnedGeometries(parts: RigidSkinnedPart[]): THREE.BufferGeometry {
  const normalized: Array<{ g: THREE.BufferGeometry; boneIndex: number; ox: number; oy: number; oz: number }> = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p.geo) continue;
    const raw = p.geo;
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    if (!pos || pos.count === 0) {
      g.dispose();
      continue;
    }
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
    }
    ensureUv1(g);
    normalized.push({ g, boneIndex: p.boneIndex, ox: p.ox, oy: p.oy, oz: p.oz });
    totalVerts += pos.count;
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outUv1 = new Float32Array(totalVerts * 2);
  const outSkinIdx = new Uint16Array(totalVerts * 4);
  const outSkinWgt = new Float32Array(totalVerts * 4);

  let vOffset = 0;
  for (let i = 0; i < normalized.length; i++) {
    const { g, boneIndex, ox, oy, oz } = normalized[i];
    const pos = g.getAttribute('position');
    const norm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const uv1 = g.getAttribute('uv1');
    const count = pos.count;

    for (let v = 0; v < count; v++) {
      const vi = vOffset + v;
      const i3 = vi * 3;
      const i2 = vi * 2;
      const i4 = vi * 4;

      outPos[i3] = pos.getX(v) + ox;
      outPos[i3 + 1] = pos.getY(v) + oy;
      outPos[i3 + 2] = pos.getZ(v) + oz;

      outNorm[i3] = norm.getX(v);
      outNorm[i3 + 1] = norm.getY(v);
      outNorm[i3 + 2] = norm.getZ(v);

      outUv[i2] = uv.getX(v);
      outUv[i2 + 1] = uv.getY(v);

      outUv1[i2] = uv1.getX(v);
      outUv1[i2 + 1] = uv1.getY(v);

      outSkinIdx[i4] = boneIndex;
      outSkinWgt[i4] = 1.0;
    }

    vOffset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  merged.setAttribute('uv1', new THREE.BufferAttribute(outUv1, 2));
  merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(outSkinIdx, 4));
  merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(outSkinWgt, 4));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

// ============================================================================
// Sculpted Insomniac-Style Multi-Band Braided Silk Web-Cocoon Geometry
// ============================================================================

function buildWebCocoonGeometry(radiusX: number, radiusZ: number, heightScale: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const yMin = -0.58 * heightScale;
  const yMax = 0.56 * heightScale;

  // Helper returning the slim, athletic anatomical cross-section hugging shoulders/chest/waist/thighs
  // (NEVER an egg-shaped belly bulge!)
  const evalBodyRadii = (t: number): [number, number] => {
    const clampedT = clamp(t, 0, 1);
    // Athletic V-taper: narrower calves/knees -> tapered waist -> sculpted chest/shoulders -> narrow neck collar
    const legToWaist = 0.62 + 0.16 * smoothstep(0.0, 0.38, clampedT);
    const chestFlare = 1.0 + 0.24 * Math.exp(-Math.pow((clampedT - 0.78) / 0.20, 2));
    const waistCinched = 1.0 - 0.16 * Math.exp(-Math.pow((clampedT - 0.44) / 0.16, 2));
    const endTaper = smoothstep(0.0, 0.08, clampedT) * (1.0 - 0.32 * smoothstep(0.88, 1.0, clampedT));
    const shape = legToWaist * chestFlare * waistCinched * Math.max(0.28, endTaper);
    return [radiusX * 0.78 * shape, radiusZ * 0.68 * shape];
  };

  // 1. Sculpted 3D criss-cross braided silk restraining straps wrapping tightly from calves -> shoulders!
  //    12 helical/diagonal silk cables + 4 taut horizontal collar/arm/waist/knee tension bands
  const addSilkBand = (
    tStart: number,
    tEnd: number,
    turns: number,
    phaseOffset: number,
    tubeRadius: number,
    radialOutset: number,
    curvePts = 28
  ): void => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= curvePts; i++) {
      const f = i / curvePts;
      const t = tStart + (tEnd - tStart) * f;
      const y = yMin + (yMax - yMin) * t;
      const theta = phaseOffset + f * Math.PI * 2 * turns;
      const [rx, rz] = evalBodyRadii(t);
      const tensionRipple = 1.0 + 0.025 * Math.sin(f * Math.PI * 6.0 + phaseOffset);
      pts.push(
        new THREE.Vector3(
          Math.cos(theta) * (rx + radialOutset) * tensionRipple,
          y,
          Math.sin(theta) * (rz + radialOutset) * tensionRipple
        )
      );
    }
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const tube = new THREE.TubeGeometry(curve, 26, tubeRadius, 8, false);
    parts.push(ensureUv1(tube));
  };

  // Diagonal criss-cross X-harness straps pinning shoulders, chest & upper arms
  addSilkBand(0.46, 0.94, 1.35, 0.25, 0.026 * heightScale, 0.022, 32);
  addSilkBand(0.46, 0.94, -1.35, 2.35, 0.026 * heightScale, 0.024, 32);
  addSilkBand(0.56, 0.97, 1.15, 1.45, 0.022 * heightScale, 0.018, 28);
  addSilkBand(0.56, 0.97, -1.15, 4.10, 0.022 * heightScale, 0.020, 28);

  // Mid-torso & pinned-forearm criss-cross tension bindings
  addSilkBand(0.24, 0.72, 1.60, 0.80, 0.025 * heightScale, 0.020, 32);
  addSilkBand(0.24, 0.72, -1.60, 3.60, 0.025 * heightScale, 0.022, 32);
  addSilkBand(0.32, 0.64, 1.20, 5.10, 0.020 * heightScale, 0.016, 26);

  // Lower hip, thigh & knee spiral bindings
  addSilkBand(0.05, 0.44, 1.45, 0.40, 0.024 * heightScale, 0.018, 28);
  addSilkBand(0.05, 0.44, -1.45, 3.10, 0.024 * heightScale, 0.020, 28);

  // Taut horizontal locking rings at shoulders, elbows, waist & knees (closed loops)
  const lockLevels: Array<[number, number]> = [
    [0.84, 0.024],
    [0.62, 0.025],
    [0.42, 0.022],
    [0.18, 0.022],
  ];
  for (let l = 0; l < lockLevels.length; l++) {
    const [tLvl, rTube] = lockLevels[l];
    const yLvl = yMin + (yMax - yMin) * tLvl;
    const [rx, rz] = evalBodyRadii(tLvl);
    const loopPts: THREE.Vector3[] = [];
    for (let k = 0; k < 20; k++) {
      const ang = (k / 20) * Math.PI * 2;
      const waveY = Math.sin(ang * 2.0 + l * 1.4) * 0.028 * heightScale;
      loopPts.push(
        new THREE.Vector3(
          Math.cos(ang) * (rx + 0.020),
          yLvl + waveY,
          Math.sin(ang) * (rz + 0.020)
        )
      );
    }
    const loopCurve = new THREE.CatmullRomCurve3(loopPts, true, 'centripetal');
    parts.push(ensureUv1(new THREE.TubeGeometry(loopCurve, 24, rTube * heightScale, 8, true)));
  }

  // 2. Slim ribbed inner silk tension mesh (hugging inside the braided straps — NOT bulging!)
  const profile: Array<[number, number]> = [];
  const rings = 20;
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const y = yMin + (yMax - yMin) * t;
    const [rx] = evalBodyRadii(t);
    profile.push([Math.max(0.015, rx * 0.94), y]);
  }
  const innerSheath = makeSculptedLathe(
    profile,
    24,
    1.0,
    (radiusZ * 0.68) / Math.max(0.05, radiusX * 0.78),
    0,
    Math.PI * 2,
    2.5,
    3.0
  );
  const pos = innerSheath.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 0.03) continue;
    const theta = Math.atan2(z, x);
    const disp = 1.0 + 0.032 * Math.sin(theta * 4.0 + y * 22.0) + 0.022 * Math.sin(theta * 5.0 - y * 18.0);
    pos.setXYZ(i, x * disp, y, z * disp);
  }
  pos.needsUpdate = true;
  innerSheath.computeVertexNormals();
  parts.push(ensureUv1(innerSheath));

  return mergeGeometries(parts);
}

// ============================================================================
// Archetype Sculpted Limb, Armor, Helmet & Weapon Builders
// ============================================================================

function buildHipsGeometries(archetype: EnemyArchetype): {
  kevlar: THREE.BufferGeometry;
  armor: THREE.BufferGeometry;
} {
  const isHeavy = archetype === 'heavy';
  const isRecon = archetype === 'marksman';
  const sx = isHeavy ? 1.28 : isRecon ? 0.94 : 1.0;
  const sz = isHeavy ? 1.25 : isRecon ? 0.94 : 1.0;
  const sy = isHeavy ? 1.14 : 1.0;

  // 24-seg sculpted kevlar pelvis & hip transition
  const kevlar = makeSculptedLathe(
    [
      [0.045, -0.095 * sy],
      [0.145 * sx, -0.065 * sy],
      [0.172 * sx, -0.015 * sy],
      [0.168 * sx, 0.045 * sy],
      [0.152 * sx, 0.088 * sy],
    ],
    24,
    1.0,
    (0.76 * sz) / sx
  );

  const armorParts: THREE.BufferGeometry[] = [];

  // Heavy tactical utility belt collar (24-seg sculpted belt ring)
  armorParts.push(
    makeSculptedLathe(
      [
        [0.174 * sx, 0.015 * sy],
        [0.186 * sx, 0.024 * sy],
        [0.186 * sx, 0.066 * sy],
        [0.172 * sx, 0.074 * sy],
      ],
      24,
      1.0,
      (0.78 * sz) / sx
    )
  );

  // Front chamfered tactical belt buckle + groin armor codpiece
  armorParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(0.105 * sx, 0.088 * sx, 0.062 * sy, 0.014), 0.026, 0.008, 0.007),
      0,
      0.044 * sy,
      0.142 * sz
    )
  );
  armorParts.push(
    transformGeo(
      makeBeveledExtrude(
        createChamferPlateShape(0.125 * sx, 0.068 * sx, 0.118 * sy, 0.018),
        isHeavy ? 0.036 : 0.022,
        0.010,
        0.008
      ),
      0,
      -0.035 * sy,
      0.128 * sz,
      0.16
    )
  );

  // Left & Right side utility pouches / heavy hip tasset skirts
  for (const side of [-1, 1] as const) {
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(
          createRoundedRectShape(0.062 * sx, isHeavy ? 0.135 : 0.085, 0.012),
          isHeavy ? 0.042 : 0.032,
          0.008,
          0.006
        ),
        side * 0.182 * sx,
        isHeavy ? -0.025 : 0.028 * sy,
        0.025 * sz,
        0,
        side * Math.PI * 0.5,
        side * (isHeavy ? -0.14 : -0.06)
      )
    );
    // Rear belt magazine / grenade pouch
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createRoundedRectShape(0.072 * sx, 0.074 * sy, 0.010), 0.032, 0.007, 0.006),
        side * 0.086 * sx,
        0.034 * sy,
        -0.132 * sz,
        0,
        side * 0.22
      )
    );
  }

  return { kevlar, armor: mergeGeometries(armorParts) };
}

function buildTorsoGeometries(archetype: EnemyArchetype): {
  kevlar: THREE.BufferGeometry;
  armor: THREE.BufferGeometry;
  trim: THREE.BufferGeometry;
  energy: THREE.BufferGeometry | null;
} {
  const isHeavy = archetype === 'heavy';
  const isRecon = archetype === 'marksman';
  const sx = isHeavy ? 1.32 : isRecon ? 0.94 : 1.02;
  const sz = isHeavy ? 1.28 : isRecon ? 0.94 : 1.0;
  const h = isHeavy ? 0.62 : 0.51;

  // Sculpted athletic kevlar core torso (waist -> ribcage -> broad upper chest -> trapezius)
  const kevlar = makeSculptedLathe(
    [
      [0.144 * sx, -0.01],
      [0.150 * sx, h * 0.18],
      [0.172 * sx, h * 0.42],
      [0.205 * sx, h * 0.68],
      [0.214 * sx, h * 0.84],
      [0.155 * sx, h * 0.96],
      [0.078 * sx, h * 1.03],
    ],
    24,
    1.0,
    (0.68 * sz) / sx
  );

  const armorParts: THREE.BufferGeometry[] = [];
  const trimParts: THREE.BufferGeometry[] = [];
  const energyParts: THREE.BufferGeometry[] = [];

  if (isHeavy) {
    // --- ARMORED EXO-BRUTE TORSO: Chamfered Tungsten-Steel Cowl + Twin Dorsal Reactors ---
    // Massive sloped front chest breastplate
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.46, 0.34, 0.34, 0.055), 0.11, 0.022, 0.018),
        0,
        0.37,
        0.145,
        -0.10
      )
    );
    // Lower abdominal segmented armored plates (2 stacked beveled slats)
    for (let i = 0; i < 2; i++) {
      armorParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.30 - i * 0.03, 0.27 - i * 0.03, 0.095, 0.018), 0.06, 0.012, 0.010),
          0,
          0.16 - i * 0.09,
          0.152,
          0.06
        )
      );
    }
    // High industrial exo shoulder cowl / roll-cage framing neck & helmet
    for (const side of [-1, 1] as const) {
      armorParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.16, 0.19, 0.22, 0.032), 0.24, 0.018, 0.015),
          side * 0.245,
          0.56,
          0.01,
          0.05,
          side * -0.14,
          side * 0.16
        )
      );
      // Hazard-orange industrial cowl trim plates
      trimParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.14, 0.15, 0.055, 0.012), 0.035, 0.008, 0.006),
          side * 0.23,
          0.61,
          0.135,
          -0.18,
          side * -0.16
        )
      );
    }
    // Central chest radiator frame & glowing molten-orange core vent
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.18, 0.14, 0.14, 0.025), 0.036, 0.010, 0.008),
        0,
        0.39,
        0.205,
        -0.10
      )
    );
    energyParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.11, 0.085, 0.072, 0.012), 0.022, 0.005, 0.004),
        0,
        0.39,
        0.222,
        -0.10
      )
    );

    // Armored dorsal chassis housing
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.42, 0.32, 0.44, 0.045), 0.12, 0.018, 0.015),
        0,
        0.36,
        -0.155
      )
    );

    // TWIN DORSAL POWER-REACTOR CYLINDERS (28 radial segments each!) with cooling fins & glowing vents
    for (const side of [-1, 1] as const) {
      const rx = side * 0.148;
      const rz = -0.245;
      // Sculpted 28-seg finned reactor housing cylinder
      const reactorProfile: Array<[number, number]> = [
        [0.01, -0.02],
        [0.082, 0.0],
        [0.095, 0.02],
        [0.084, 0.04],
        // Stacked machined cooling fins
        [0.104, 0.065], [0.104, 0.082], [0.080, 0.090],
        [0.106, 0.115], [0.106, 0.132], [0.080, 0.140],
        [0.106, 0.165], [0.106, 0.182], [0.080, 0.190],
        [0.104, 0.215], [0.104, 0.232], [0.080, 0.240],
        [0.102, 0.265], [0.102, 0.282], [0.082, 0.295],
        // Top beveled dome pressure cap
        [0.096, 0.325],
        [0.072, 0.365],
        [0.036, 0.388],
        [0.008, 0.395],
      ];
      armorParts.push(
        transformGeo(makeSculptedLathe(reactorProfile, 28), rx, 0.24, rz, -0.09, 0, side * -0.06)
      );

      // Glowing orange energy core sleeve visible through reactor cooling fins & rear exhaust vent!
      energyParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [0.086, 0.055],
              [0.090, 0.175],
              [0.086, 0.292],
            ],
            24
          ),
          rx,
          0.24,
          rz,
          -0.09,
          0,
          side * -0.06
        )
      );
      // Glowing rear exhaust core slot cap on back of each reactor
      energyParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.058, 0.20, 0.014), 0.022, 0.005, 0.005),
          rx,
          0.42,
          rz - 0.095,
          -0.09,
          0,
          side * -0.06
        )
      );
      // Caution trim mounting collar straps
      trimParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.09, 0.04, 0.008), 0.06, 0.006, 0.005),
          rx,
          0.56,
          rz + 0.04,
          -0.09
        )
      );
    }
  } else if (isRecon) {
    // --- ROOFTOP RECON SNIPER TORSO: Sleek Obsidian Armor + Sculpted Tactical Hood/Collar ---
    // Streamlined contoured chest rig plate
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.32, 0.24, 0.26, 0.036), 0.058, 0.014, 0.012),
        0,
        0.31,
        0.105,
        -0.06
      )
    );
    // Segmented lower abdomen armor
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.22, 0.19, 0.11, 0.020), 0.040, 0.010, 0.008),
        0,
        0.125,
        0.102,
        0.04
      )
    );
    // Diagonal tactical recon bandolier ammo cells across chest
    for (let c = 0; c < 3; c++) {
      trimParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.044, 0.072, 0.008), 0.026, 0.005, 0.004),
          -0.08 + c * 0.065,
          0.26 + c * 0.045,
          0.145,
          -0.08,
          0,
          -0.42
        )
      );
    }
    // Sculpted draped tactical recon hood-collar / shoulder mantle (24-seg flared collar + beveled shoulder shawl)
    armorParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.215, 0.41],
            [0.195, 0.46],
            [0.142, 0.51],
            [0.118, 0.555],
            [0.126, 0.58],
          ],
          24,
          1.08,
          0.86
        ),
        0,
        0.0,
        -0.008
      )
    );
    // Compact recon dorsal comms & battery telemetry pack
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.22, 0.18, 0.30, 0.028), 0.075, 0.014, 0.012),
        0,
        0.31,
        -0.135
      )
    );
    // Sleek vertical tactical comms antenna blade on left dorsal pack
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.012, 0.022, 0.28, 0.004), 0.010, 0.003, 0.002),
        0.072,
        0.54,
        -0.155,
        -0.16
      )
    );
    // Subtle crimson telemetry status slit on dorsal pack
    energyParts.push(
      transformGeo(
        makeBeveledExtrude(createRoundedRectShape(0.075, 0.016, 0.004), 0.012, 0.002, 0.002),
        0,
        0.37,
        -0.180
      )
    );
  } else {
    // --- SYNDICATE ENFORCER (BRAWLER) TORSO: Matte Gunmetal + Crimson-Trimmed Plate Carrier ---
    // Contoured beveled ballistic chest plate carrier
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.36, 0.27, 0.28, 0.042), 0.072, 0.016, 0.014),
        0,
        0.315,
        0.112,
        -0.08
      )
    );
    // Dark crimson Syndicate upper chest yoke & sternum V-crest trim
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.31, 0.20, 0.105, 0.022), 0.028, 0.009, 0.008),
        0,
        0.375,
        0.148,
        -0.12
      )
    );
    // Segmented abdominal kevlar-plate slats
    for (let i = 0; i < 2; i++) {
      armorParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.24 - i * 0.02, 0.21 - i * 0.02, 0.068, 0.012), 0.042, 0.009, 0.008),
          0,
          0.145 - i * 0.072,
          0.115,
          0.04
        )
      );
    }
    // Armored ballistic neck collar (24-seg beveled gorget)
    armorParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.145, 0.455],
            [0.122, 0.505],
            [0.108, 0.538],
            [0.115, 0.548],
          ],
          24,
          1.06,
          0.92
        ),
        0,
        0,
        -0.006
      )
    );
    // Dorsal tactical pack + spine armor plates + crimson accent bar
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.28, 0.22, 0.34, 0.036), 0.082, 0.015, 0.013),
        0,
        0.305,
        -0.135
      )
    );
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.18, 0.14, 0.075, 0.014), 0.026, 0.007, 0.006),
        0,
        0.39,
        -0.178
      )
    );
    // Shoulder harness straps bridging chest carrier to dorsal pack
    for (const side of [-1, 1] as const) {
      armorParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.068, 0.028, 0.008), 0.22, 0.007, 0.006),
          side * 0.125,
          0.468,
          -0.005,
          0.06,
          0,
          side * -0.18
        )
      );
    }
  }

  return {
    kevlar,
    armor: mergeGeometries(armorParts),
    trim: mergeGeometries(trimParts),
    energy: energyParts.length > 0 ? mergeGeometries(energyParts) : null,
  };
}

function buildHeadGeometries(archetype: EnemyArchetype): {
  armor: THREE.BufferGeometry;
  trim: THREE.BufferGeometry | null;
  visor: THREE.BufferGeometry;
} {
  const armorParts: THREE.BufferGeometry[] = [];
  const trimParts: THREE.BufferGeometry[] = [];
  const visorParts: THREE.BufferGeometry[] = [];

  if (archetype === 'heavy') {
    // --- HEAVY ARMORED JUGGERNAUT HELMET (head origin y=1.75 -> top y=2.10 => height 0.35m) ---
    // Ribbed armored neck + gorget seal
    armorParts.push(
      makeSculptedLathe(
        [
          [0.098, 0.0],
          [0.088, 0.04],
          [0.094, 0.07],
        ],
        24
      )
    );
    // 28-segment heavy dome helmet with flared blast skirt
    armorParts.push(
      makeSculptedLathe(
        [
          [0.128, 0.065],
          [0.148, 0.11],
          [0.146, 0.195],
          [0.136, 0.265],
          [0.106, 0.315],
          [0.056, 0.342],
          [0.006, 0.350],
        ],
        28,
        0.98,
        1.08
      )
    );
    // Reinforced brow blast-visor shield & jaw respirator bumper
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.22, 0.25, 0.072, 0.018), 0.065, 0.012, 0.010),
        0,
        0.242,
        0.135,
        -0.22
      )
    );
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.18, 0.14, 0.085, 0.018), 0.075, 0.012, 0.010),
        0,
        0.115,
        0.135,
        0.18
      )
    );
    // Top caution-orange helmet ridge crest
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.055, 0.075, 0.042, 0.010), 0.20, 0.008, 0.006),
        0,
        0.328,
        -0.01
      )
    );
    // Twin side ear hydraulic/comms pods (24-seg Lathe)
    for (const side of [-1, 1] as const) {
      armorParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [0.048, 0],
              [0.052, 0.015],
              [0.040, 0.036],
              [0.010, 0.042],
            ],
            24
          ),
          side * 0.135,
          0.185,
          -0.005,
          0,
          0,
          side * -Math.PI * 0.5
        )
      );
    }
    // Fierce contoured glowing orange thermal slit visor (28-seg partial Lathe arc facing +Z)
    visorParts.push(
      makeSculptedLathe(
        [
          [0.149, 0.165],
          [0.155, 0.184],
          [0.152, 0.206],
        ],
        28,
        0.99,
        1.08,
        -Math.PI * 0.34,
        Math.PI * 0.68
      )
    );
  } else if (archetype === 'marksman') {
    // --- ROOFTOP RECON SNIPER HELMET (head origin y=1.51 -> top y=1.80 => height 0.29m) ---
    // Sculpted neck seal
    armorParts.push(
      makeSculptedLathe(
        [
          [0.064, 0.0],
          [0.056, 0.038],
          [0.062, 0.065],
        ],
        24
      )
    );
    // Sleek 28-segment sculpted recon visor helmet
    armorParts.push(
      makeSculptedLathe(
        [
          [0.072, 0.062],
          [0.098, 0.105],
          [0.108, 0.168],
          [0.105, 0.228],
          [0.084, 0.268],
          [0.044, 0.285],
          [0.005, 0.290],
        ],
        28,
        0.94,
        1.08
      )
    );
    // Draped tactical hood shroud hugging sides & crown (partial 28-seg Lathe wrap around rear/sides!)
    trimParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.118, 0.055],
            [0.124, 0.145],
            [0.120, 0.235],
            [0.096, 0.278],
            [0.045, 0.292],
          ],
          28,
          1.0,
          1.12,
          Math.PI * 0.36,
          Math.PI * 1.28
        ),
        0,
        0.002,
        -0.004
      )
    );
    // Contoured beveled stealth faceplate mask
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.14, 0.095, 0.135, 0.022), 0.042, 0.010, 0.008),
        0,
        0.150,
        0.095,
        0.08
      )
    );
    // GLOWING CRIMSON OPTIC TRIAD (3 sculpted 24-seg circular rangefinder pods in triangular formation!)
    const triadPositions: ReadonlyArray<readonly [number, number, number, number]> = [
      [0.0, 0.194, 0.118, 0.022],     // Upper center main thermal/ballistic scope lens
      [-0.036, 0.154, 0.116, 0.018],  // Right cheek tactical optic
      [0.036, 0.154, 0.116, 0.018],   // Left cheek tactical optic
    ];
    for (const [ox, oy, oz, rad] of triadPositions) {
      // Beveled armored lens bezel ring (24-seg Lathe rotated to face +Z)
      armorParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [rad * 1.15, -0.012],
              [rad * 1.26, 0.006],
              [rad * 1.05, 0.018],
              [rad * 0.78, 0.015],
            ],
            24
          ),
          ox,
          oy,
          oz,
          Math.PI * 0.5
        )
      );
      // Glowing crimson recessed optic lens dome (24-seg Lathe rotated to face +Z)
      visorParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [rad * 0.85, 0.005],
              [rad * 0.80, 0.014],
              [rad * 0.45, 0.021],
              [0.002, 0.023],
            ],
            24
          ),
          ox,
          oy,
          oz,
          Math.PI * 0.5
        )
      );
    }
  } else {
    // --- SYNDICATE ENFORCER (BRAWLER) HELMET (head origin y=1.51 -> top y=1.80 => height 0.29m) ---
    // Sculpted kevlar/armored neck sleeve
    armorParts.push(
      makeSculptedLathe(
        [
          [0.068, 0.0],
          [0.060, 0.04],
          [0.066, 0.068],
        ],
        24
      )
    );
    // 28-segment sculpted tactical enforcer helmet dome
    armorParts.push(
      makeSculptedLathe(
        [
          [0.084, 0.068],
          [0.106, 0.112],
          [0.115, 0.174],
          [0.110, 0.232],
          [0.088, 0.268],
          [0.048, 0.285],
          [0.005, 0.290],
        ],
        28,
        0.96,
        1.09
      )
    );
    // Angular beveled mandible / jaw guard
    armorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.145, 0.095, 0.072, 0.016), 0.056, 0.010, 0.008),
        0,
        0.106,
        0.098,
        0.18
      )
    );
    // Dark crimson Syndicate helmet crown ridge stripe
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.036, 0.048, 0.028, 0.007), 0.175, 0.006, 0.005),
        0,
        0.278,
        -0.008
      )
    );
    // Ear comms pods (24-seg Lathe)
    for (const side of [-1, 1] as const) {
      armorParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [0.036, 0],
              [0.039, 0.012],
              [0.028, 0.026],
              [0.006, 0.030],
            ],
            24
          ),
          side * 0.106,
          0.168,
          -0.004,
          0,
          0,
          side * -Math.PI * 0.5
        )
      );
    }
    // Contoured wrap-around glowing amber-orange tactical visor (28-seg curved visor arc facing +Z!)
    visorParts.push(
      makeSculptedLathe(
        [
          [0.114, 0.142],
          [0.120, 0.165],
          [0.119, 0.194],
          [0.112, 0.208],
        ],
        28,
        0.97,
        1.09,
        -Math.PI * 0.39,
        Math.PI * 0.78
      )
    );
  }

  return {
    armor: mergeGeometries(armorParts),
    trim: trimParts.length > 0 ? mergeGeometries(trimParts) : null,
    visor: mergeGeometries(visorParts),
  };
}

function buildArmGeometries(
  archetype: EnemyArchetype,
  side: 1 | -1, // +1 = anatomical Left (+X), -1 = anatomical Right (-X)
  upperArmLen: number,
  forearmLen: number
): {
  upperKevlar: THREE.BufferGeometry;
  upperArmor: THREE.BufferGeometry;
  foreKevlar: THREE.BufferGeometry;
  foreArmor: THREE.BufferGeometry;
  foreEnergy: THREE.BufferGeometry | null;
} {
  const isHeavy = archetype === 'heavy';
  const isRecon = archetype === 'marksman';
  const rScale = isHeavy ? 1.38 : isRecon ? 0.92 : 1.02;

  // --- UPPER ARM (origin = shoulder joint, extends downward along -Y to -upperArmLen) ---
  const upperKevlar = makeSculptedLathe(
    [
      [0.036 * rScale, -upperArmLen - 0.015],
      [0.049 * rScale, -upperArmLen * 0.85],
      [0.056 * rScale, -upperArmLen * 0.50],
      [0.064 * rScale, -upperArmLen * 0.16],
      [0.058 * rScale, 0.015],
      [0.025 * rScale, 0.045],
    ],
    24,
    0.96,
    1.05
  );

  const upperArmorParts: THREE.BufferGeometry[] = [];
  // Layered beveled shoulder pauldron (angled outward on +side X)
  const pauldronW = isHeavy ? 0.21 : isRecon ? (side > 0 ? 0.15 : 0.12) : 0.155;
  const pauldronH = isHeavy ? 0.19 : 0.135;
  upperArmorParts.push(
    transformGeo(
      makeBeveledExtrude(
        createChamferPlateShape(pauldronW * 0.86, pauldronW, pauldronH, 0.024),
        isHeavy ? 0.052 : 0.032,
        0.014,
        0.012
      ),
      side * (0.065 * rScale),
      -0.028,
      0,
      0,
      side * Math.PI * 0.5,
      side * 0.28
    )
  );
  if (isHeavy) {
    // Heavy Exo-Brute secondary upper shoulder crest & hydraulic elbow drum
    upperArmorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.16, 0.19, 0.09, 0.018), 0.045, 0.012, 0.010),
        side * 0.088,
        0.045,
        0,
        0,
        side * Math.PI * 0.5,
        side * 0.48
      )
    );
  }
  // Sculpted elbow guard cup
  upperArmorParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(0.065 * rScale, 0.055 * rScale, 0.072 * rScale, 0.014), 0.026, 0.008, 0.007),
      0,
      -upperArmLen + 0.01,
      -0.048 * rScale,
      0.18
    )
  );

  // --- FOREARM + GLOVED FIST / HYDRAULIC GAUNTLET (origin = elbow, extends to -forearmLen) ---
  const foreKevlar = makeSculptedLathe(
    [
      [0.028 * rScale, -forearmLen - 0.055],
      [0.044 * rScale, -forearmLen - 0.022], // Sculpted fist/hand mass
      [0.036 * rScale, -forearmLen + 0.02],  // Wrist taper
      [0.046 * rScale, -forearmLen * 0.58],  // Muscular brachioradialis
      [0.052 * rScale, -forearmLen * 0.22],
      [0.046 * rScale, 0.012],
    ],
    24,
    0.94,
    1.04
  );

  const foreArmorParts: THREE.BufferGeometry[] = [];
  const foreEnergyParts: THREE.BufferGeometry[] = [];

  if (isHeavy) {
    // OVERSIZED ARTICULATED HYDRAULIC GAUNTLET (chamfered forearm casing + twin 24-seg piston rods + heavy knuckle ram!)
    foreArmorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.145, 0.175, forearmLen * 0.88, 0.026), 0.155, 0.018, 0.015),
        side * 0.016,
        -forearmLen * 0.56,
        0.014
      )
    );
    // Oversized armored pneumatic striker fist & bevel knuckle guard
    foreArmorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.145, 0.130, 0.115, 0.022), 0.145, 0.016, 0.014),
        side * 0.012,
        -forearmLen - 0.038,
        0.024
      )
    );
    // Twin parallel 24-segment hydraulic piston cylinders along outer gauntlet
    for (const pz of [-0.042, 0.042] as const) {
      foreArmorParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [0.018, -forearmLen * 0.86],
              [0.020, -forearmLen * 0.52],
              [0.028, -forearmLen * 0.50],
              [0.028, -forearmLen * 0.10],
              [0.022, -forearmLen * 0.06],
            ],
            24
          ),
          side * 0.105,
          0,
          pz
        )
      );
    }
    // Glowing orange hydraulic pressure vent on outer gauntlet wrist
    foreEnergyParts.push(
      transformGeo(
        makeBeveledExtrude(createRoundedRectShape(0.032, 0.11, 0.008), 0.018, 0.004, 0.003),
        side * 0.102,
        -forearmLen * 0.62,
        0.015,
        0,
        side * Math.PI * 0.5
      )
    );
  } else {
    // Sleek beveled tactical vambrace bracer + armored knuckle plate
    foreArmorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.072 * rScale, 0.056 * rScale, forearmLen * 0.66, 0.012), 0.030, 0.008, 0.007),
        side * 0.042 * rScale,
        -forearmLen * 0.52,
        0.004,
        0,
        side * Math.PI * 0.5
      )
    );
    // Beveled tactical armored glove knuckles
    foreArmorParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.058 * rScale, 0.052 * rScale, 0.058 * rScale, 0.010), 0.032, 0.007, 0.006),
        side * 0.022 * rScale,
        -forearmLen - 0.022,
        0.018,
        0,
        side * Math.PI * 0.35
      )
    );
    // Recon sniper left wrist tactical rangefinder display pad
    if (isRecon && side > 0) {
      foreEnergyParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.034, 0.058, 0.006), 0.010, 0.002, 0.002),
          side * 0.058,
          -forearmLen * 0.64,
          0.012,
          0,
          side * Math.PI * 0.5
        )
      );
    }
  }

  return {
    upperKevlar,
    upperArmor: mergeGeometries(upperArmorParts),
    foreKevlar,
    foreArmor: mergeGeometries(foreArmorParts),
    foreEnergy: foreEnergyParts.length > 0 ? mergeGeometries(foreEnergyParts) : null,
  };
}

function buildLegGeometries(
  archetype: EnemyArchetype,
  side: 1 | -1,
  thighLen: number,
  shinBootHeight: number
): {
  thighKevlar: THREE.BufferGeometry;
  thighArmor: THREE.BufferGeometry;
  shinKevlar: THREE.BufferGeometry;
  shinArmor: THREE.BufferGeometry;
} {
  const isHeavy = archetype === 'heavy';
  const isRecon = archetype === 'marksman';
  const rScale = isHeavy ? 1.32 : isRecon ? 0.94 : 1.02;

  // --- THIGH (origin = hip joint, extends down along -Y to -thighLen) ---
  const thighKevlar = makeSculptedLathe(
    [
      [0.054 * rScale, -thighLen - 0.018],
      [0.068 * rScale, -thighLen * 0.82],
      [0.084 * rScale, -thighLen * 0.45],
      [0.094 * rScale, -thighLen * 0.14],
      [0.082 * rScale, 0.025],
      [0.042 * rScale, 0.055],
    ],
    24,
    0.94,
    1.08
  );

  const thighArmorParts: THREE.BufferGeometry[] = [];
  // Outer beveled thigh plate / holster rig
  thighArmorParts.push(
    transformGeo(
      makeBeveledExtrude(
        createChamferPlateShape(0.115 * rScale, 0.088 * rScale, thighLen * 0.52, 0.018),
        isHeavy ? 0.040 : 0.026,
        0.010,
        0.008
      ),
      side * 0.086 * rScale,
      -thighLen * 0.46,
      0.012,
      0,
      side * Math.PI * 0.5
    )
  );
  // Front quadriceps beveled plate
  thighArmorParts.push(
    transformGeo(
      makeBeveledExtrude(
        createChamferPlateShape(0.105 * rScale, 0.082 * rScale, thighLen * 0.46, 0.016),
        isHeavy ? 0.036 : 0.022,
        0.009,
        0.007
      ),
      0,
      -thighLen * 0.48,
      0.086 * rScale,
      -0.06
    )
  );

  // --- SHIN + BOOT (origin = knee joint, boot sole lands at exact y = -shinBootHeight -> world y = 0.00!) ---
  const ankleY = -shinBootHeight + 0.095;
  const shinKevlar = makeSculptedLathe(
    [
      [0.044 * rScale, ankleY],
      [0.054 * rScale, ankleY + 0.10],
      [0.068 * rScale, -shinBootHeight * 0.42], // Sculpted calf gastrocnemius swell
      [0.062 * rScale, -0.06],
      [0.054 * rScale, 0.018],
    ],
    24,
    0.94,
    1.08
  );

  const shinArmorParts: THREE.BufferGeometry[] = [];
  // Chamfered tactical knee pad
  shinArmorParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(0.094 * rScale, 0.078 * rScale, 0.105 * rScale, 0.018), 0.034, 0.010, 0.009),
      0,
      -0.015,
      0.068 * rScale,
      -0.08
    )
  );
  // Contoured beveled shin greave
  shinArmorParts.push(
    transformGeo(
      makeBeveledExtrude(
        createChamferPlateShape(0.092 * rScale, 0.072 * rScale, shinBootHeight * 0.56, 0.016),
        isHeavy ? 0.042 : 0.026,
        0.010,
        0.008
      ),
      0,
      -shinBootHeight * 0.44,
      0.062 * rScale,
      0.04
    )
  );

  // Sculpted armored combat boot (sole sits at EXACT y = -shinBootHeight -> standing world y = 0.00!)
  // Ankle cuff + heel column (24-seg Lathe)
  shinArmorParts.push(
    transformGeo(
      makeSculptedLathe(
        [
          [0.054 * rScale, -shinBootHeight + 0.008],
          [0.060 * rScale, -shinBootHeight + 0.045],
          [0.056 * rScale, -shinBootHeight + 0.115],
          [0.064 * rScale, -shinBootHeight + 0.145],
        ],
        24,
        0.96,
        1.14
      ),
      0,
      0,
      -0.012
    )
  );
  // Beveled armored boot forefoot & reinforced sole tread (bottom sits flush at y = -shinBootHeight!)
  const bootW = 0.104 * rScale;
  const bootH = 0.074 * (isHeavy ? 1.12 : 1.0);
  const bootLen = 0.215 * (isHeavy ? 1.18 : 1.0);
  const bootBevel = 0.010;
  shinArmorParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(bootW * 0.88, bootW, bootH - bootBevel * 2, 0.016), bootLen - bootBevel * 2, bootBevel, bootBevel),
      0,
      -shinBootHeight + bootH * 0.5,
      0.055 * (isHeavy ? 1.12 : 1.0)
    )
  );

  return {
    thighKevlar,
    thighArmor: mergeGeometries(thighArmorParts),
    shinKevlar,
    shinArmor: mergeGeometries(shinArmorParts),
  };
}

function buildWeaponGeometries(archetype: EnemyArchetype): {
  metal: THREE.BufferGeometry;
  energy: THREE.BufferGeometry;
  muzzleLocalPos: THREE.Vector3;
} {
  const metalParts: THREE.BufferGeometry[] = [];
  const energyParts: THREE.BufferGeometry[] = [];

  if (archetype === 'brawler') {
    // --- ELECTRIC SHOCK BATON (local +Z emitter axis, twin glowing cyan plasma coils!) ---
    // Ergonomic ribbed handle + pommel cap + insulated shaft (24-seg Lathe rotated to +Z)
    metalParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.008, -0.14],
            [0.025, -0.13],
            [0.021, -0.10],
            [0.019, -0.02],
            [0.020, 0.06],
            [0.028, 0.085],
            [0.022, 0.11],
            [0.018, 0.54],
            [0.022, 0.56],
            [0.014, 0.60],
          ],
          24
        ),
        0,
        0,
        0,
        Math.PI * 0.5
      )
    );
    // Beveled hexagonal tactical handguard
    metalParts.push(
      transformGeo(
        makeBeveledExtrude(createHexShape(0.044), 0.018, 0.006, 0.005),
        0,
        0,
        0.095
      )
    );
    // Twin beveled insulated emitter prongs flanking the plasma tip
    for (const side of [-1, 1] as const) {
      metalParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.012, 0.016, 0.026, 0.004), 0.24, 0.004, 0.003),
          side * 0.024,
          0,
          0.48
        )
      );
    }
    // TWIN GLOWING CYAN PLASMA COILS (24-seg deeply grooved helical coil sleeves!)
    for (const coilZ of [0.33, 0.48] as const) {
      energyParts.push(
        transformGeo(
          makeSculptedLathe(
            [
              [0.019, 0.00],
              [0.028, 0.012],
              [0.022, 0.024],
              [0.029, 0.036],
              [0.022, 0.048],
              [0.029, 0.060],
              [0.022, 0.072],
              [0.028, 0.084],
              [0.019, 0.096],
            ],
            24
          ),
          0,
          0,
          coilZ,
          Math.PI * 0.5
        )
      );
    }
    // Glowing cyan tip emitter arc node
    energyParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.016, 0.58],
            [0.020, 0.605],
            [0.010, 0.625],
          ],
          24
        ),
        0,
        0,
        0,
        Math.PI * 0.5
      )
    );

    return {
      metal: mergeGeometries(metalParts),
      energy: mergeGeometries(energyParts),
      muzzleLocalPos: new THREE.Vector3(0, 0, 0.625),
    };
  }

  if (archetype === 'marksman') {
    // --- DETAILED BEVELED PULSE RIFLE (local +Z barrel axis, +Y top rail/scope) ---
    // Sculpted receiver chassis (beveled upper + lower receiver)
    metalParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.042, 0.048, 0.092, 0.010), 0.34, 0.008, 0.007),
        0,
        0.045,
        0.09
      )
    );
    // Ergonomic beveled buttstock & recoil pad (-Z)
    metalParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.032, 0.036, 0.095, 0.010), 0.24, 0.008, 0.007),
        0,
        0.024,
        -0.18
      )
    );
    // Pistol grip extending into palm
    metalParts.push(
      transformGeo(
        makeBeveledExtrude(createRoundedRectShape(0.030, 0.115, 0.008), 0.038, 0.006, 0.005),
        0,
        -0.028,
        -0.01,
        -0.28
      )
    );
    // Angled tactical foregrip
    metalParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.026, 0.022, 0.078, 0.006), 0.042, 0.005, 0.004),
        0,
        -0.016,
        0.31,
        0.34
      )
    );
    // Chamfered perforated barrel shroud / handguard
    metalParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.046, 0.044, 0.056, 0.011), 0.26, 0.007, 0.006),
        0,
        0.056,
        0.36
      )
    );
    // Picatinny top rail with 9 crisp notched teeth along upper receiver & shroud!
    for (let t = 0; t < 9; t++) {
      metalParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.024, 0.028, 0.012, 0.003), 0.024, 0.003, 0.002),
          0,
          0.099,
          -0.02 + t * 0.046
        )
      );
    }
    // Twin scope mounting rings
    for (const sz of [0.04, 0.17] as const) {
      metalParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.024, 0.042, 0.005), 0.022, 0.004, 0.003),
          0,
          0.122,
          sz
        )
      );
    }
    // 24-segment sculpted sniper scope tube (eyepiece bell -> turret center -> flared objective bell!)
    metalParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.019, -0.04],
            [0.023, -0.02],
            [0.017, 0.03],
            [0.022, 0.09],
            [0.022, 0.13],
            [0.017, 0.15],
            [0.025, 0.22],
            [0.028, 0.27],
            [0.024, 0.28],
          ],
          24
        ),
        0,
        0.148,
        0,
        Math.PI * 0.5
      )
    );
    // 24-segment fluted precision barrel & slotted muzzle brake
    metalParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.015, 0.44],
            [0.014, 0.60],
            [0.020, 0.615],
            [0.018, 0.655],
            [0.021, 0.675],
            [0.012, 0.685],
          ],
          24
        ),
        0,
        0.062,
        0,
        Math.PI * 0.5
      )
    );

    // GLOWING CRIMSON PLASMA MAGAZINE CELL + side rail power strip + scope front optic lens!
    energyParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.030, 0.026, 0.105, 0.006), 0.056, 0.005, 0.004),
        0,
        -0.032,
        0.135,
        0.14
      )
    );
    // Glowing crimson power rail slots along barrel shroud
    for (const side of [-1, 1] as const) {
      energyParts.push(
        transformGeo(
          makeBeveledExtrude(createRoundedRectShape(0.012, 0.014, 0.003), 0.16, 0.002, 0.002),
          side * 0.026,
          0.060,
          0.35
        )
      );
    }
    // Glowing scope objective lens
    energyParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.020, 0.268],
            [0.016, 0.278],
            [0.002, 0.281],
          ],
          24
        ),
        0,
        0.148,
        0,
        Math.PI * 0.5
      )
    );

    return {
      metal: mergeGeometries(metalParts),
      energy: mergeGeometries(energyParts),
      muzzleLocalPos: new THREE.Vector3(0, 0.062, 0.685),
    };
  }

  // --- HEAVY ARMORED EXO-BRUTE: HYDRAULIC SHOCK-RAM STRIKER HEAD ON RIGHT GAUNTLET ---
  metalParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(0.155, 0.140, 0.125, 0.024), 0.065, 0.014, 0.012),
      0,
      -0.02,
      0.065
    )
  );
  // Twin hardened pneumatic impact spikes/studs (24-seg beveled Lathe rams)
  for (const sx of [-0.042, 0.042] as const) {
    metalParts.push(
      transformGeo(
        makeSculptedLathe(
          [
            [0.024, 0.08],
            [0.026, 0.11],
            [0.018, 0.135],
            [0.006, 0.142],
          ],
          24
        ),
        sx,
        -0.02,
        0,
        Math.PI * 0.5
      )
    );
  }
  // Glowing orange thermal impact plate core
  energyParts.push(
    transformGeo(
      makeBeveledExtrude(createRoundedRectShape(0.085, 0.036, 0.008), 0.018, 0.004, 0.003),
      0,
      -0.02,
      0.105
    )
  );

  return {
    metal: mergeGeometries(metalParts),
    energy: mergeGeometries(energyParts),
    muzzleLocalPos: new THREE.Vector3(0, -0.02, 0.145),
  };
}

function buildArchetypeGeometrySet(archetype: EnemyArchetype): EnemyArchetypeGeometrySet {
  const isHeavy = archetype === 'heavy';
  // Exact standing proportions: feet = 0.00m; brawler/marksman hips=0.94, headTop=1.80; heavy headTop=2.10!
  const hipY = isHeavy ? 1.06 : 0.94;
  const headTopY = isHeavy ? 2.10 : 1.80;
  const torsoOffsetY = isHeavy ? 0.07 : 0.06;
  const neckOffsetY = isHeavy ? 0.62 : 0.51;
  const shoulderX = isHeavy ? 0.305 : archetype === 'marksman' ? 0.215 : 0.228;
  const shoulderY = isHeavy ? 0.51 : 0.43;
  const upperArmLen = isHeavy ? 0.34 : 0.29;
  const forearmLen = isHeavy ? 0.32 : 0.26;
  const hipX = isHeavy ? 0.145 : 0.105;
  const thighLen = isHeavy ? 0.51 : 0.45;
  const shinBootHeight = hipY - thighLen; // Exact ground contact y = 0.00!

  const hips = buildHipsGeometries(archetype);
  const torso = buildTorsoGeometries(archetype);
  const head = buildHeadGeometries(archetype);
  const leftArm = buildArmGeometries(archetype, 1, upperArmLen, forearmLen);
  const rightArm = buildArmGeometries(archetype, -1, upperArmLen, forearmLen);
  const leftLeg = buildLegGeometries(archetype, 1, thighLen, shinBootHeight);
  const rightLeg = buildLegGeometries(archetype, -1, thighLen, shinBootHeight);
  const weapon = buildWeaponGeometries(archetype);
  const webCocoon = buildWebCocoonGeometry(
    isHeavy ? 0.43 : 0.32,
    isHeavy ? 0.36 : 0.25,
    isHeavy ? 1.18 : 1.0
  );

  // Exact root-space bind-pose bone origins (all 12 bones at zero rotation)
  const torsoY = hipY + torsoOffsetY;
  const headY = torsoY + neckOffsetY;
  const headZ = 0.01;
  const shY = torsoY + shoulderY;
  const foreY = shY - upperArmLen;
  const weapY = foreY - forearmLen - 0.015;
  const weapZ = 0.025;
  const shinY = hipY - thighLen;

  // Bone indices:
  // 0:hips, 1:torso, 2:head, 3:leftUpperArm, 4:leftForearm, 5:rightUpperArm, 6:rightForearm,
  // 7:weaponGroup, 8:leftThigh, 9:leftShin, 10:rightThigh, 11:rightShin
  const skinnedKevlar = mergeRigidSkinnedGeometries([
    { geo: hips.kevlar, boneIndex: 0, ox: 0, oy: hipY, oz: 0 },
    { geo: torso.kevlar, boneIndex: 1, ox: 0, oy: torsoY, oz: 0 },
    { geo: leftArm.upperKevlar, boneIndex: 3, ox: shoulderX, oy: shY, oz: 0 },
    { geo: leftArm.foreKevlar, boneIndex: 4, ox: shoulderX, oy: foreY, oz: 0 },
    { geo: rightArm.upperKevlar, boneIndex: 5, ox: -shoulderX, oy: shY, oz: 0 },
    { geo: rightArm.foreKevlar, boneIndex: 6, ox: -shoulderX, oy: foreY, oz: 0 },
    { geo: leftLeg.thighKevlar, boneIndex: 8, ox: hipX, oy: hipY, oz: 0 },
    { geo: leftLeg.shinKevlar, boneIndex: 9, ox: hipX, oy: shinY, oz: 0 },
    { geo: rightLeg.thighKevlar, boneIndex: 10, ox: -hipX, oy: hipY, oz: 0 },
    { geo: rightLeg.shinKevlar, boneIndex: 11, ox: -hipX, oy: shinY, oz: 0 },
  ]);

  const skinnedArmor = mergeRigidSkinnedGeometries([
    { geo: hips.armor, boneIndex: 0, ox: 0, oy: hipY, oz: 0 },
    { geo: torso.armor, boneIndex: 1, ox: 0, oy: torsoY, oz: 0 },
    { geo: head.armor, boneIndex: 2, ox: 0, oy: headY, oz: headZ },
    { geo: leftArm.upperArmor, boneIndex: 3, ox: shoulderX, oy: shY, oz: 0 },
    { geo: leftArm.foreArmor, boneIndex: 4, ox: shoulderX, oy: foreY, oz: 0 },
    { geo: rightArm.upperArmor, boneIndex: 5, ox: -shoulderX, oy: shY, oz: 0 },
    { geo: rightArm.foreArmor, boneIndex: 6, ox: -shoulderX, oy: foreY, oz: 0 },
    { geo: leftLeg.thighArmor, boneIndex: 8, ox: hipX, oy: hipY, oz: 0 },
    { geo: leftLeg.shinArmor, boneIndex: 9, ox: hipX, oy: shinY, oz: 0 },
    { geo: rightLeg.thighArmor, boneIndex: 10, ox: -hipX, oy: hipY, oz: 0 },
    { geo: rightLeg.shinArmor, boneIndex: 11, ox: -hipX, oy: shinY, oz: 0 },
  ]);

  const skinnedTrim = mergeRigidSkinnedGeometries([
    { geo: torso.trim, boneIndex: 1, ox: 0, oy: torsoY, oz: 0 },
    { geo: head.trim, boneIndex: 2, ox: 0, oy: headY, oz: headZ },
  ]);

  const skinnedEnergy = mergeRigidSkinnedGeometries([
    { geo: torso.energy, boneIndex: 1, ox: 0, oy: torsoY, oz: 0 },
    { geo: leftArm.foreEnergy, boneIndex: 4, ox: shoulderX, oy: foreY, oz: 0 },
    { geo: rightArm.foreEnergy, boneIndex: 6, ox: -shoulderX, oy: foreY, oz: 0 },
    { geo: weapon.energy, boneIndex: 7, ox: -shoulderX, oy: weapY, oz: weapZ },
  ]);

  return {
    hipY,
    headTopY,
    torsoOffsetY,
    neckOffsetY,
    shoulderX,
    shoulderY,
    upperArmLen,
    forearmLen,
    hipX,
    thighLen,
    weaponRestPitchX: archetype === 'marksman' ? 1.12 : archetype === 'brawler' ? 0.72 : 0.0,
    muzzleLocalPos: weapon.muzzleLocalPos,

    skinnedKevlar,
    skinnedArmor,
    skinnedTrim,
    skinnedEnergy,

    headVisor: head.visor,
    weaponMetal: weapon.metal,
    webCocoon,
  };
}

// ============================================================================
// Shared Combat VFX & Crime Heist Prop Geometries
// ============================================================================

function buildLaserBeamGeometry(): THREE.BufferGeometry {
  // Unit-length (0..1m along +Z) 24-seg tapered laser beam so `scale.z = dist` aims cleanly!
  const beam = transformGeo(
    makeSculptedLathe(
      [
        [0.0055, 0.0],
        [0.0075, 0.5],
        [0.0110, 1.0],
      ],
      24
    ),
    0,
    0,
    0,
    Math.PI * 0.5
  );
  return beam;
}

function buildTelegraphHaloGeometry(): THREE.BufferGeometry {
  // Sleek 36-segment diegetic overhead warning halo disc (transparent shader cuts crisp segmented rings)
  const geo = new THREE.RingGeometry(0.16, 0.44, 36, 1);
  geo.rotateX(-Math.PI * 0.5);
  return geo;
}

function createTelegraphRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0xff2638) },
      uHotColor: { value: new THREE.Color(0xffb440) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vLocalXZ;
      void main() {
        vLocalXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uHotColor;
      varying vec2 vLocalXZ;

      void main() {
        float r = length(vLocalXZ);
        float ang = atan(vLocalXZ.y, vLocalXZ.x);

        // Crisp concentric double tactical threat ring + 6 directional chevron notches
        float outerRing = exp(-pow((r - 0.36) / 0.028, 2.0));
        float innerRing = exp(-pow((r - 0.24) / 0.018, 2.0)) * 0.72;
        float notches = 0.55 + 0.45 * smoothstep(-0.2, 0.55, cos(ang * 6.0));
        float alpha = (outerRing * notches + innerRing) * 0.92;
        if (alpha < 0.02) discard;

        vec3 col = mix(uColor, uHotColor, outerRing * 0.45);
        gl_FragColor = vec4(col * 1.45, alpha);
      }
    `,
  });
}

function buildCrimeCrateAndRelayGeometries(): {
  crateBody: THREE.BufferGeometry;
  crateTrim: THREE.BufferGeometry;
  crateClamps: THREE.BufferGeometry;
  relayBase: THREE.BufferGeometry;
  relayDish: THREE.BufferGeometry;
  relayEmitter: THREE.BufferGeometry;
  beaconColumn: THREE.BufferGeometry;
} {
  // --- 1. REINFORCED SYNDICATE HEIST CRATE (grounded at y = 0.0, 1.18m x 0.74m x 0.76m) ---
  const bodyParts: THREE.BufferGeometry[] = [];
  const trimParts: THREE.BufferGeometry[] = [];
  const clampParts: THREE.BufferGeometry[] = [];

  // Grounded heavy skid rails (y = 0.00 to 0.08)
  for (const sz of [-0.28, 0.28] as const) {
    bodyParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(1.12, 1.16, 0.064, 0.012), 0.11, 0.008, 0.008),
        0,
        0.040,
        sz
      )
    );
  }
  // Main beveled reinforced armored chassis
  bodyParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(1.08, 1.12, 0.48, 0.042), 0.66, 0.018, 0.016),
      0,
      0.33,
      0
    )
  );
  // Raised chamfered hinged armored lid
  bodyParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(1.02, 1.10, 0.13, 0.032), 0.68, 0.016, 0.014),
      0,
      0.64,
      0
    )
  );
  // Recessed side reinforcement ribs
  for (const sx of [-0.28, 0.0, 0.28] as const) {
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createChamferPlateShape(0.06, 0.08, 0.42, 0.010), 0.73, 0.010, 0.008),
        sx,
        0.34,
        0
      )
    );
  }
  // 8 heavy corner armor shock bumpers
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      for (const cy of [0.14, 0.56] as const) {
        trimParts.push(
          transformGeo(
            makeBeveledExtrude(createChamferPlateShape(0.14, 0.14, 0.12, 0.022), 0.14, 0.012, 0.010),
            sx * 0.53,
            cy,
            sz * 0.31
          )
        );
      }
    }
  }
  // Top twin recessed carry handles
  for (const sx of [-0.36, 0.36] as const) {
    trimParts.push(
      transformGeo(
        makeBeveledExtrude(createRoundedRectShape(0.16, 0.032, 0.008), 0.14, 0.007, 0.006),
        sx,
        0.73,
        0
      )
    );
  }
  // 4 GLOWING CRIMSON SECURITY CLAMPS + central top biolock core!
  for (const sx of [-0.34, 0.34] as const) {
    for (const sz of [-1, 1] as const) {
      clampParts.push(
        transformGeo(
          makeBeveledExtrude(createChamferPlateShape(0.072, 0.082, 0.145, 0.014), 0.042, 0.008, 0.006),
          sx,
          0.56,
          sz * 0.365
        )
      );
    }
  }
  clampParts.push(
    transformGeo(
      makeBeveledExtrude(createChamferPlateShape(0.19, 0.19, 0.024, 0.026), 0.19, 0.006, 0.005),
      0,
      0.722,
      0
    )
  );

  // --- 2. TACTICAL RELAY EMITTER TRIPOD & 28-SEGMENT PARABOLIC DISH ---
  const baseParts: THREE.BufferGeometry[] = [];
  // Central ribbed telescopic relay mast (24-seg Lathe, grounded from y = 0.08 to y = 1.48)
  baseParts.push(
    makeSculptedLathe(
      [
        [0.14, 0.0],
        [0.15, 0.04],
        [0.095, 0.10],
        [0.072, 0.45],
        [0.086, 0.48],
        [0.056, 0.52],
        [0.050, 1.32],
        [0.082, 1.38],
        [0.074, 1.48],
      ],
      24
    )
  );
  // 3 splayed beveled tripod stabilizer legs grounded at y = 0.0
  for (let l = 0; l < 3; l++) {
    const a = (l / 3) * Math.PI * 2 + 0.35;
    const leg = transformGeo(
      makeBeveledExtrude(createChamferPlateShape(0.052, 0.074, 0.72, 0.010), 0.042, 0.008, 0.006),
      0,
      0.32,
      0.26,
      0.56
    );
    leg.rotateY(a);
    baseParts.push(leg);

    const foot = transformGeo(
      makeBeveledExtrude(createHexShape(0.075), 0.032, 0.007, 0.006),
      Math.sin(a) * 0.46,
      0.022,
      Math.cos(a) * 0.46,
      Math.PI * 0.5
    );
    baseParts.push(foot);
  }

  // 28-SEGMENT PARABOLIC RELAY DISH HEAD (pivot at top of mast y = 1.48)
  const dishParts: THREE.BufferGeometry[] = [];
  const dishProfile: Array<[number, number]> = [
    [0.01, -0.06],
    [0.14, -0.045],
    [0.28, 0.02],
    [0.42, 0.12],
    [0.52, 0.23],
    [0.55, 0.26],  // Thick beveled outer dish rim
    [0.52, 0.28],
    [0.40, 0.155], // Inner concave parabolic reflector face
    [0.25, 0.055],
    [0.11, 0.005],
    [0.01, -0.005],
  ];
  dishParts.push(makeSculptedLathe(dishProfile, 28));
  // 3 sleek beveled feed-horn support struts converging to the LNB focal point (y = 0.44)
  for (let s = 0; s < 3; s++) {
    const a = (s / 3) * Math.PI * 2;
    const strut = transformGeo(
      makeBeveledExtrude(createRoundedRectShape(0.018, 0.42, 0.004), 0.014, 0.003, 0.002),
      0,
      0.30,
      0.22,
      0.84
    );
    strut.rotateY(a);
    dishParts.push(strut);
  }
  // 24-segment LNB receiver feed horn housing
  dishParts.push(
    transformGeo(
      makeSculptedLathe(
        [
          [0.058, 0.36],
          [0.046, 0.43],
          [0.062, 0.48],
          [0.044, 0.52],
          [0.010, 0.54],
        ],
        24
      ),
      0,
      0,
      0
    )
  );
  // Glowing crimson signal emitter focal lens inside feed horn
  const relayEmitter = makeSculptedLathe(
    [
      [0.042, 0.48],
      [0.048, 0.53],
      [0.032, 0.58],
      [0.004, 0.60],
    ],
    24
  );

  // --- 3. 140m TALL MULTI-LAYER TRANSLUCENT HOLOGRAPHIC SIGNAL COLUMN (32 radial segments) ---
  // Outer atmospheric beam + inner concentrated laser-beacon core merged into 1 single draw call!
  const outerCol = makeSculptedLathe(
    [
      [0.36, 0.0],
      [0.54, 8.0],
      [0.92, 32.0],
      [1.48, 76.0],
      [2.25, BEACON_HEIGHT_M],
    ],
    32,
    1.0,
    1.0,
    0,
    Math.PI * 2,
    1.0,
    1.0
  );
  const innerCol = makeSculptedLathe(
    [
      [0.14, 0.0],
      [0.22, 14.0],
      [0.36, 52.0],
      [0.56, BEACON_HEIGHT_M * 0.78],
    ],
    24,
    1.0,
    1.0,
    0,
    Math.PI * 2,
    1.0,
    1.0
  );
  const beaconColumn = mergeGeometries([outerCol, innerCol]);

  return {
    crateBody: mergeGeometries(bodyParts),
    crateTrim: mergeGeometries(trimParts),
    crateClamps: mergeGeometries(clampParts),
    relayBase: mergeGeometries(baseParts),
    relayDish: mergeGeometries(dishParts),
    relayEmitter,
    beaconColumn,
  };
}

function createCrimeBeaconMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uAlert: { value: 1.0 },
      uProximityFade: { value: 1.0 },
      uBaseColor: { value: new THREE.Color(0xff2434) },
      uTopColor: { value: new THREE.Color(0xff9624) },
    },
    vertexShader: /* glsl */ `
      varying float vHeight;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      void main() {
        vHeight = position.y;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uAlert;
      uniform float uProximityFade;
      uniform vec3 uBaseColor;
      uniform vec3 uTopColor;

      varying float vHeight;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      void main() {
        float hNorm = clamp(vHeight / ${BEACON_HEIGHT_M.toFixed(1)}, 0.0, 1.0);

        // Smooth volumetric fade-in at emitter and clean fade-out to zero at 140m altitude
        float baseIn = smoothstep(0.0, 0.025, hNorm);
        float topOut = pow(1.0 - smoothstep(0.12, 1.0, hNorm), 1.85);

        // Soft cylindrical volumetric Fresnel edge falloff
        float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float volEdge = pow(facing, 1.35);

        // Rising holographic pulse waves & high-frequency tactical shimmer
        float wave1 = 0.68 + 0.32 * sin(vHeight * 0.38 - uTime * 4.4);
        float wave2 = 0.80 + 0.20 * sin(vHeight * 1.45 - uTime * 9.2);
        float pulse = 0.82 + 0.18 * sin(uTime * 3.1);

        float alpha = baseIn * topOut * volEdge * wave1 * wave2 * pulse * (0.28 + 0.26 * uAlert) * uProximityFade;
        if (alpha < 0.004) discard;

        vec3 col = mix(uBaseColor, uTopColor, smoothstep(0.0, 0.72, hNorm));
        col += vec3(0.35, 0.18, 0.08) * smoothstep(0.82, 1.0, wave1) * (1.0 - hNorm);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

// ============================================================================
// Shared Archetype Resource Factory & Cleanup
// ============================================================================

export function createEnemyArchetypeResources(): EnemyModelResources {
  const fineNoise = buildSeamlessNoise128(1337, 16, 4, 0.55);
  const macroNoise = buildSeamlessNoise128(7331, 4, 3, 0.52);

  const kevlarPbr = generateCarbonKevlarPBR(fineNoise);
  const armorPbr = generateTitaniumArmorPBR(fineNoise, macroNoise);
  const silkPbr = generateBraidedSilkPBR(fineNoise);
  const techEmissive = generateTechEmissiveMap();

  const makeKevlarMat = (colorHex: number, roughness = 1.0, metalness = 1.0): THREE.MeshStandardMaterial =>
    new THREE.MeshStandardMaterial({
      color: colorHex,
      map: kevlarPbr.albedo,
      normalMap: kevlarPbr.normal,
      normalScale: new THREE.Vector2(1.3, 1.3),
      aoMap: kevlarPbr.orm,
      aoMapIntensity: 0.55,
      roughnessMap: kevlarPbr.orm,
      metalnessMap: kevlarPbr.orm,
      roughness,
      metalness,
    });

  const makeArmorMat = (
    colorHex: number,
    roughness = 0.96,
    metalness = 0.96,
    normalStrength = 1.15
  ): THREE.MeshStandardMaterial =>
    new THREE.MeshStandardMaterial({
      color: colorHex,
      map: armorPbr.albedo,
      normalMap: armorPbr.normal,
      normalScale: new THREE.Vector2(normalStrength, normalStrength),
      aoMap: armorPbr.orm,
      aoMapIntensity: 0.55,
      roughnessMap: armorPbr.orm,
      metalnessMap: armorPbr.orm,
      roughness,
      metalness,
    });

  const makeVisorMat = (emissiveHex: number, emissiveIntensity: number): THREE.MeshStandardMaterial =>
    new THREE.MeshStandardMaterial({
      color: 0x10141c,
      emissive: emissiveHex,
      emissiveMap: techEmissive,
      emissiveIntensity,
      roughness: 0.16,
      metalness: 0.72,
    });

  const sharedWeaponGunmetal = makeArmorMat(0x3a414d, 0.85, 1.0, 1.05);

  const archetypes: Record<EnemyArchetype, EnemyArchetypeMaterials> = {
    brawler: {
      kevlar: makeKevlarMat(0x343a46),
      armor: makeArmorMat(0x464f5e),
      trim: makeArmorMat(0xa21e28, 0.88, 0.82),
      weaponMetal: sharedWeaponGunmetal,
      visorBase: makeVisorMat(0xff8818, 2.2),
      energyAccent: makeVisorMat(0x22e8ff, 2.6), // Twin glowing cyan shock-baton plasma coils
    },
    marksman: {
      kevlar: makeKevlarMat(0x2a303c),
      armor: makeArmorMat(0x323a48, 0.92, 0.94),
      trim: Object.assign(makeArmorMat(0x525c6e, 0.95, 0.78), { side: THREE.DoubleSide }),
      weaponMetal: sharedWeaponGunmetal,
      visorBase: makeVisorMat(0xff2238, 2.5), // Glowing crimson optic triad
      energyAccent: makeVisorMat(0xff2238, 2.4), // Glowing crimson pulse-rifle magazine cell
    },
    heavy: {
      kevlar: makeKevlarMat(0x2e343e),
      armor: makeArmorMat(0x768190, 0.88, 1.0, 1.25), // Chamfered tungsten-steel exo-frame
      trim: makeArmorMat(0xb85016, 0.90, 0.76),       // Industrial hazard-amber trim
      weaponMetal: makeArmorMat(0x4c5460, 0.82, 1.0, 1.20),
      visorBase: makeVisorMat(0xff6210, 2.4),         // Glowing molten-orange thermal visor
      energyAccent: makeVisorMat(0xff6210, 2.4),      // Glowing orange dorsal power-reactor core vents
    },
  };

  const geometries: Record<EnemyArchetype, EnemyArchetypeGeometrySet> = {
    brawler: buildArchetypeGeometrySet('brawler'),
    marksman: buildArchetypeGeometrySet('marksman'),
    heavy: buildArchetypeGeometrySet('heavy'),
  };

  // World-space ultra-minimal health & web micro-bars (left-anchored fills for clean `scale.x` 0..1!)
  const healthBarBgGeo = new THREE.PlaneGeometry(BAR_BG_WIDTH, BAR_BG_HEIGHT);
  const healthBarFillGeo = new THREE.PlaneGeometry(BAR_WIDTH, HP_BAR_HEIGHT);
  healthBarFillGeo.translate(BAR_WIDTH * 0.5, 0, 0);
  const webBarFillGeo = new THREE.PlaneGeometry(BAR_WIDTH, WEB_BAR_HEIGHT);
  webBarFillGeo.translate(BAR_WIDTH * 0.5, 0, 0);

  const crimeGeos = buildCrimeCrateAndRelayGeometries();

  const sharedMaterials = {
    webCocoon: new THREE.MeshStandardMaterial({
      color: 0xf4f8ff,
      map: silkPbr.albedo,
      normalMap: silkPbr.normal,
      normalScale: new THREE.Vector2(1.25, 1.25),
      aoMap: silkPbr.orm,
      aoMapIntensity: 0.5,
      roughnessMap: silkPbr.orm,
      metalnessMap: silkPbr.orm,
      roughness: 0.95,
      metalness: 0.95,
      emissive: 0x101822,
      emissiveIntensity: 0.22,
    }),
    laserSight: new THREE.MeshBasicMaterial({
      color: 0xff1e34,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    telegraphRing: createTelegraphRingMaterial(),
    healthBarBg: new THREE.MeshBasicMaterial({
      color: 0x0a0e16,
      transparent: true,
      opacity: 0.68,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    healthBarFill: new THREE.MeshBasicMaterial({
      color: 0xef2b3d,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    webBarFill: new THREE.MeshBasicMaterial({
      color: 0xdaf2ff,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    crateBody: makeArmorMat(0x4a5360, 0.90, 0.96, 1.2),
    crateTrim: makeArmorMat(0x282e38, 0.95, 0.85, 1.1),
    crateClampBase: makeVisorMat(0xff2634, 2.2),
    dishMetal: makeArmorMat(0x8894a4, 0.82, 0.96, 1.1),
  };

  const sharedGeometries = {
    laserBeam: buildLaserBeamGeometry(),
    telegraphHalo: buildTelegraphHaloGeometry(),
    healthBarBg: healthBarBgGeo,
    healthBarFill: healthBarFillGeo,
    webBarFill: webBarFillGeo,
    ...crimeGeos,
  };

  const textures = {
    kevlarAlbedo: kevlarPbr.albedo,
    kevlarNormal: kevlarPbr.normal,
    kevlarOrm: kevlarPbr.orm,
    armorAlbedo: armorPbr.albedo,
    armorNormal: armorPbr.normal,
    armorOrm: armorPbr.orm,
    silkAlbedo: silkPbr.albedo,
    silkNormal: silkPbr.normal,
    silkOrm: silkPbr.orm,
    techEmissive,
  };

  return {
    textures,
    archetypes,
    geometries,
    sharedMaterials,
    sharedGeometries,
    dispose(): void {
      const disposedGeos = new Set<THREE.BufferGeometry>();
      const disposeGeo = (g: THREE.BufferGeometry | null | undefined): void => {
        if (!g || disposedGeos.has(g)) return;
        disposedGeos.add(g);
        g.dispose();
      };

      const archetypeKeys: readonly EnemyArchetype[] = ['brawler', 'marksman', 'heavy'];
      for (const key of archetypeKeys) {
        const gSet = geometries[key];
        disposeGeo(gSet.skinnedKevlar);
        disposeGeo(gSet.skinnedArmor);
        disposeGeo(gSet.skinnedTrim);
        disposeGeo(gSet.skinnedEnergy);
        disposeGeo(gSet.headVisor);
        disposeGeo(gSet.weaponMetal);
        disposeGeo(gSet.webCocoon);
      }

      for (const g of Object.values(sharedGeometries)) {
        disposeGeo(g);
      }

      const disposedMats = new Set<THREE.Material>();
      const disposeMat = (m: THREE.Material | null | undefined): void => {
        if (!m || disposedMats.has(m)) return;
        disposedMats.add(m);
        m.dispose();
      };

      for (const key of archetypeKeys) {
        const mSet = archetypes[key];
        disposeMat(mSet.kevlar);
        disposeMat(mSet.armor);
        disposeMat(mSet.trim);
        disposeMat(mSet.weaponMetal);
        disposeMat(mSet.visorBase);
        disposeMat(mSet.energyAccent);
      }
      for (const m of Object.values(sharedMaterials)) {
        disposeMat(m);
      }

      for (const t of Object.values(textures)) {
        t.dispose();
      }
    },
  };
}

// ============================================================================
// Articulated Film-Reference Character Rig Builder
// ============================================================================

function makeSolidMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  name: string
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  return mesh;
}

function makeSkinnedBodyMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  skeleton: THREE.Skeleton,
  bindMatrix: THREE.Matrix4,
  name: string,
  castShadow: boolean,
  receiveShadow: boolean
): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  mesh.frustumCulled = false; // Skinned limbs move freely; parent root.visible gates pooling!
  mesh.bind(skeleton, bindMatrix);
  return mesh;
}

export function buildArticulatedEnemyRig(
  archetype: EnemyArchetype,
  resources: EnemyModelResources
): EnemyRig {
  const g = resources.geometries[archetype];
  const m = resources.archetypes[archetype];
  const sm = resources.sharedMaterials;
  const sg = resources.sharedGeometries;

  // Per-instance visor material clone (shares GPU texture; allows individual telegraph flash / KO dim!)
  const visorMaterial = m.visorBase.clone();

  const root = new THREE.Group();
  root.name = `Enemy_${archetype}`;

  // --- 12-BONE ARTICULATED SKELETON (feet touch exact y = 0.00!) ---
  const hips = new THREE.Bone();
  hips.name = 'Hips';
  hips.position.set(0, g.hipY, 0);
  root.add(hips);

  const torso = new THREE.Bone();
  torso.name = 'Torso';
  torso.position.set(0, g.torsoOffsetY, 0);
  hips.add(torso);

  const head = new THREE.Bone();
  head.name = 'Head';
  head.position.set(0, g.neckOffsetY, 0.01);
  torso.add(head);

  const leftUpperArm = new THREE.Bone();
  leftUpperArm.name = 'LeftUpperArm';
  leftUpperArm.position.set(g.shoulderX, g.shoulderY, 0);
  torso.add(leftUpperArm);

  const leftForearm = new THREE.Bone();
  leftForearm.name = 'LeftForearm';
  leftForearm.position.set(0, -g.upperArmLen, 0);
  leftUpperArm.add(leftForearm);

  const rightUpperArm = new THREE.Bone();
  rightUpperArm.name = 'RightUpperArm';
  rightUpperArm.position.set(-g.shoulderX, g.shoulderY, 0);
  torso.add(rightUpperArm);

  const rightForearm = new THREE.Bone();
  rightForearm.name = 'RightForearm';
  rightForearm.position.set(0, -g.upperArmLen, 0);
  rightUpperArm.add(rightForearm);

  const weaponGroup = new THREE.Bone();
  weaponGroup.name = 'WeaponGroup';
  weaponGroup.position.set(0, -g.forearmLen - 0.015, 0.025);
  rightForearm.add(weaponGroup);

  const leftThigh = new THREE.Bone();
  leftThigh.name = 'LeftThigh';
  leftThigh.position.set(g.hipX, 0, 0);
  hips.add(leftThigh);

  const leftShin = new THREE.Bone();
  leftShin.name = 'LeftShin';
  leftShin.position.set(0, -g.thighLen, 0);
  leftThigh.add(leftShin);

  const rightThigh = new THREE.Bone();
  rightThigh.name = 'RightThigh';
  rightThigh.position.set(-g.hipX, 0, 0);
  hips.add(rightThigh);

  const rightShin = new THREE.Bone();
  rightShin.name = 'RightShin';
  rightShin.position.set(0, -g.thighLen, 0);
  rightThigh.add(rightShin);

  // Bind skeleton while root & all 12 bones are in exact zero-rotation bind pose!
  root.updateMatrixWorld(true);
  const bones: THREE.Bone[] = [
    hips,
    torso,
    head,
    leftUpperArm,
    leftForearm,
    rightUpperArm,
    rightForearm,
    weaponGroup,
    leftThigh,
    leftShin,
    rightThigh,
    rightShin,
  ];
  const skeleton = new THREE.Skeleton(bones);
  const identityBind = new THREE.Matrix4();

  // Only 4 whole-body SkinnedMeshes + 1 HeadVisor + 1 WeaponBody = 6 draw calls per enemy!
  const bodyArmor = makeSkinnedBodyMesh(g.skinnedArmor, m.armor, skeleton, identityBind, 'BodyArmor', true, true);
  const bodyKevlar = makeSkinnedBodyMesh(g.skinnedKevlar, m.kevlar, skeleton, identityBind, 'BodyKevlar', true, true);
  const bodyTrim = makeSkinnedBodyMesh(g.skinnedTrim, m.trim, skeleton, identityBind, 'BodyTrim', false, true);
  const bodyEnergy = makeSkinnedBodyMesh(g.skinnedEnergy, m.energyAccent, skeleton, identityBind, 'BodyEnergy', false, false);
  root.add(bodyArmor, bodyKevlar, bodyTrim, bodyEnergy);

  // Apply weapon rest pitch AFTER bind pose calculation!
  weaponGroup.rotation.x = g.weaponRestPitchX;

  // Per-instance glowing visor on head bone (for individual telegraph flash / KO dim)
  const headVisorMesh = makeSolidMesh(g.headVisor, visorMaterial, 'HeadVisor');
  headVisorMesh.castShadow = false;
  headVisorMesh.receiveShadow = false;
  head.add(headVisorMesh);

  // Weapon metallic body on weaponGroup bone
  const weaponBodyMesh = makeSolidMesh(g.weaponMetal, m.weaponMetal, 'WeaponBody');
  weaponBodyMesh.castShadow = false;
  weaponGroup.add(weaponBodyMesh);

  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.name = 'MuzzlePoint';
  muzzlePoint.position.copy(g.muzzleLocalPos);
  weaponGroup.add(muzzlePoint);

  // Crisp red targeting laser beam (child of muzzlePoint; scale.z sets exact distance in meters!)
  const laserSight = new THREE.Mesh(sg.laserBeam, sm.laserSight);
  laserSight.name = 'LaserSight';
  laserSight.scale.set(1, 1, 24);
  laserSight.visible = false;
  laserSight.castShadow = false;
  laserSight.receiveShadow = false;
  laserSight.frustumCulled = true;
  muzzlePoint.add(laserSight);

  // --- SCULPTED INSOMNIAC BRAIDED SILK WEB-COCOON (attached to hips so it tracks knockbacks & tumbles!) ---
  const webCocoon = new THREE.Mesh(g.webCocoon, sm.webCocoon);
  webCocoon.name = 'WebCocoon';
  webCocoon.position.set(0, 0.16, 0.01);
  webCocoon.visible = false;
  webCocoon.castShadow = false;
  webCocoon.receiveShadow = true;
  webCocoon.frustumCulled = true;
  hips.add(webCocoon);

  // --- DIEGETIC CRIMSON ATTACK TELEGRAPH HALO ---
  const telegraphRing = new THREE.Mesh(sg.telegraphHalo, sm.telegraphRing);
  telegraphRing.name = 'TelegraphRing';
  telegraphRing.position.set(0, g.headTopY + 0.12, 0);
  telegraphRing.visible = false;
  telegraphRing.castShadow = false;
  telegraphRing.receiveShadow = false;
  telegraphRing.frustumCulled = true;
  root.add(telegraphRing);

  // --- ULTRA-MINIMAL DIEGETIC WORLD-SPACE MICRO-BARS (ONLY visible while damaged / webbed!) ---
  const healthBarBg = new THREE.Mesh(sg.healthBarBg, sm.healthBarBg);
  healthBarBg.name = 'HealthBarBg';
  healthBarBg.position.set(0, g.headTopY + 0.24, 0);
  healthBarBg.visible = false;
  healthBarBg.castShadow = false;
  healthBarBg.receiveShadow = false;
  healthBarBg.frustumCulled = true;
  root.add(healthBarBg);

  const healthBarFill = new THREE.Mesh(sg.healthBarFill, sm.healthBarFill);
  healthBarFill.name = 'HealthBarFill';
  healthBarFill.position.set(-BAR_WIDTH * 0.5, 0.009, 0.002);
  healthBarFill.castShadow = false;
  healthBarFill.receiveShadow = false;
  healthBarFill.frustumCulled = true;
  healthBarBg.add(healthBarFill);

  const webBarFill = new THREE.Mesh(sg.webBarFill, sm.webBarFill);
  webBarFill.name = 'WebBarFill';
  webBarFill.position.set(-BAR_WIDTH * 0.5, -0.014, 0.002);
  webBarFill.scale.x = 0.0001;
  webBarFill.castShadow = false;
  webBarFill.receiveShadow = false;
  webBarFill.frustumCulled = true;
  healthBarBg.add(webBarFill);

  return {
    root,
    hips,
    torso,
    head,
    leftUpperArm,
    leftForearm,
    rightUpperArm,
    rightForearm,
    leftThigh,
    leftShin,
    rightThigh,
    rightShin,
    weaponGroup,
    muzzlePoint,
    webCocoon,
    laserSight,
    telegraphRing,
    healthBarBg,
    healthBarFill,
    webBarFill,
    visorMaterial,
    skeleton,
    primaryShadowMesh: bodyArmor,
    secondaryShadowMesh: bodyKevlar,
  };
}

/**
 * Releases the per-instance visor material & skeleton bone texture created by `buildArticulatedEnemyRig`
 * without touching the shared geometries or textures in `EnemyModelResources`.
 */
export function disposeEnemyRig(rig: EnemyRig): void {
  rig.visorMaterial.dispose();
  rig.skeleton.dispose();
}

// ============================================================================
// 3D Crime Heist Objective Prop (Heist Crate + 28-Seg Relay Dish + 140m Beacon)
// ============================================================================

export function buildCrimeObjectiveProp(
  resources: EnemyModelResources,
  kind: EncounterLocationKind = 'street'
): CrimeObjectiveVisual {
  const sm = resources.sharedMaterials;
  const sg = resources.sharedGeometries;

  const root = new THREE.Group();
  root.name = `CrimeObjective_${kind}`;

  // Per-instance glowing clamp & emitter material so each heist can pulse independently
  const clampGlowMaterial = sm.crateClampBase.clone();

  // Reinforced Syndicate Heist Crate (grounded at y = 0)
  const crateGroup = new THREE.Group();
  crateGroup.name = 'HeistCrate';
  crateGroup.position.set(-0.42, 0, 0.14);
  crateGroup.rotation.y = 0.24;
  crateGroup.add(
    makeSolidMesh(sg.crateBody, sm.crateBody, 'CrateChassis'),
    makeSolidMesh(sg.crateTrim, sm.crateTrim, 'CrateBumpers'),
    makeSolidMesh(sg.crateClamps, clampGlowMaterial, 'CrateSecurityClamps')
  );
  root.add(crateGroup);

  // Tactical Relay Emitter Tripod & 28-Segment Parabolic Dish (slightly elevated on rooftops)
  const relayGroup = new THREE.Group();
  relayGroup.name = 'TacticalRelay';
  relayGroup.position.set(0.68, 0, -0.18);
  const mastScaleY = kind === 'rooftop' ? 1.18 : 1.0;

  const relayBase = makeSolidMesh(sg.relayBase, sm.crateTrim, 'RelayTripodMast');
  relayBase.scale.set(1, mastScaleY, 1);
  relayGroup.add(relayBase);

  const dishHead = new THREE.Group();
  dishHead.name = 'RelayDishHead';
  dishHead.position.set(0, 1.48 * mastScaleY, 0);
  dishHead.rotation.x = kind === 'rooftop' ? 0.34 : 0.18;
  dishHead.add(
    makeSolidMesh(sg.relayDish, sm.dishMetal, 'ParabolicDish'),
    makeSolidMesh(sg.relayEmitter, clampGlowMaterial, 'DishEmitterHorn')
  );
  relayGroup.add(dishHead);
  root.add(relayGroup);

  // Tall Translucent Pulsing Red-Amber Holographic Signal Column (140m vertical skyline beacon!)
  const beaconMaterial = createCrimeBeaconMaterial();
  const beaconColumn = new THREE.Mesh(sg.beaconColumn, beaconMaterial);
  beaconColumn.name = 'CrimeBeaconColumn';
  beaconColumn.position.set(0.68, 1.52 * mastScaleY, -0.18);
  beaconColumn.castShadow = false;
  beaconColumn.receiveShadow = false;
  beaconColumn.frustumCulled = true;
  beaconColumn.renderOrder = 20;
  root.add(beaconColumn);

  const baseDishPitch = dishHead.rotation.x;

  return {
    root,
    beaconColumn,
    beaconMaterial,
    dishHead,
    clampGlowMaterial,
    update(time: number, alertIntensity = 1.0, playerDistance = 60.0): void {
      const safeAlert = clamp(alertIntensity, 0, 1.5);
      // Gentle slow scanning sweep on the 28-segment rooftop/street relay dish
      dishHead.rotation.y = Math.sin(time * 0.85) * 0.72;
      dishHead.rotation.x = baseDishPitch + Math.cos(time * 0.55) * 0.08;

      // Pulsing crimson security clamps & feed horn
      const clampPulse = 1.4 + 1.35 * (0.5 + 0.5 * Math.sin(time * 4.8));
      clampGlowMaterial.emissiveIntensity = clampPulse * Math.max(0.25, safeAlert);

      // Soften the translucent hologram slightly when Spider-Man is right inside melee combat (<14m)
      const proxFade = clamp((playerDistance - 4.0) / 14.0, 0.22, 1.0);
      beaconMaterial.uniforms.uTime.value = time;
      beaconMaterial.uniforms.uAlert.value = safeAlert;
      beaconMaterial.uniforms.uProximityFade.value = proxFade;
      beaconColumn.visible = safeAlert > 0.02;
    },
    dispose(): void {
      beaconMaterial.dispose();
      clampGlowMaterial.dispose();
    },
  };
}

// ============================================================================
// 3D Diegetic Spider-Sense Warning Halo (3P Head Arc + 1P/VR Comfort Rim)
// ============================================================================

export function buildSpiderSenseVisual(): SpiderSenseVisual {
  const root = new THREE.Group();
  root.name = 'DiegeticSpiderSense';
  root.visible = false;

  // --- 3rd-Person Radiant Jagged Comic-Cinema Spider-Sense Arc Halo ---
  const haloGeo = new THREE.PlaneGeometry(1.42, 1.42);
  const haloMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uThreatAngle: { value: 0 },
      uSenseCool: { value: new THREE.Color(0xdcf0ff) },
      uSenseHot: { value: new THREE.Color(0xff2c3c) },
      uSenseGold: { value: new THREE.Color(0xffc248) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uThreatAngle;
      uniform vec3 uSenseCool;
      uniform vec3 uSenseHot;
      uniform vec3 uSenseGold;
      varying vec2 vUv;

      // Crisp triangular sawtooth wave for iconic jagged Insomniac / Spider-Verse tingle rays
      float zigZag(float x) {
        return abs(fract(x) * 2.0 - 1.0) * 2.0 - 1.0;
      }

      void main() {
        float r = length(vUv);
        if (r < 0.24 || r > 0.98) discard;

        // Polar angle (0 = top/+Y, +PI/2 = right/+X)
        float ang = atan(vUv.x, vUv.y);
        float dirMatch = cos(ang - uThreatAngle);
        float dirBoost = 0.56 + 0.44 * smoothstep(-0.35, 0.85, dirMatch);

        // 3 concentric animated jagged energy arc waves expanding outward from crown
        float phase = fract(uTime * (2.6 + uIntensity * 2.2));
        float jag1 = zigZag(ang * 2.23 + uTime * 0.65) * 0.052;
        float jag2 = zigZag(ang * 3.18 - uTime * 0.90) * 0.036;

        float r1 = 0.36 + phase * 0.46 + jag1 * (0.7 + 0.5 * uIntensity);
        float r2 = 0.36 + fract(phase + 0.5) * 0.46 + jag2 * (0.7 + 0.5 * uIntensity);
        float rCore = 0.37 + jag1 * 0.55;

        float arc1 = exp(-pow((r - r1) / 0.028, 2.0)) * (1.0 - phase);
        float arc2 = exp(-pow((r - r2) / 0.024, 2.0)) * (1.0 - fract(phase + 0.5));
        float coreRing = exp(-pow((r - rCore) / 0.022, 2.0)) * 0.95;

        // Crisp radiant spike bursts around upper/threat hemisphere
        float spikeAng = pow(max(0.0, abs(cos(ang * 7.0 + uTime * 1.4))), 6.0);
        float spikeRadial = smoothstep(0.30, 0.44, r) * (1.0 - smoothstep(0.55, 0.92, r));
        float spikes = spikeAng * spikeRadial * 0.85;

        float outerFade = 1.0 - smoothstep(0.76, 0.97, r);
        float innerCut = smoothstep(0.25, 0.33, r);
        float energy = (coreRing + arc1 * 1.1 + arc2 * 0.9 + spikes) * dirBoost * outerFade * innerCut;

        float alpha = clamp(energy * uIntensity * 1.15, 0.0, 0.96);
        if (alpha < 0.01) discard;

        // Electric white-silver tingle transitioning to blazing crimson-gold at imminent dodge!
        float dangerT = smoothstep(0.52, 0.92, uIntensity);
        vec3 baseCol = mix(uSenseCool, uSenseHot, dangerT);
        vec3 finalCol = mix(baseCol, uSenseGold, clamp(coreRing * dangerT * 0.65, 0.0, 1.0));
        gl_FragColor = vec4(finalCol * (1.25 + 0.55 * uIntensity), alpha);
      }
    `,
  });

  const thirdPersonHalo = new THREE.Mesh(haloGeo, haloMat);
  thirdPersonHalo.name = 'SpiderSense3PHalo';
  thirdPersonHalo.castShadow = false;
  thirdPersonHalo.receiveShadow = false;
  thirdPersonHalo.frustumCulled = false;
  thirdPersonHalo.renderOrder = 40;
  root.add(thirdPersonHalo);

  // --- 1st-Person & WebXR VR Comfort-Safe Peripheral Rim Flash (Center 72% 100% Clear!) ---
  const rimGeo = new THREE.PlaneGeometry(2.55, 2.05);
  const rimMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uThreatAngle: { value: 0 },
      uSenseCool: { value: new THREE.Color(0xdcf0ff) },
      uSenseHot: { value: new THREE.Color(0xff2c3c) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uThreatAngle;
      uniform vec3 uSenseCool;
      uniform vec3 uSenseHot;
      varying vec2 vUv;

      float zigZag(float x) {
        return abs(fract(x) * 2.0 - 1.0) * 2.0 - 1.0;
      }

      void main() {
        float r = length(vUv);
        // Strictly clear central VR comfort zone (never obstructs center FOV!)
        if (r < 0.72) discard;

        float ang = atan(vUv.x, vUv.y);
        float dirMatch = cos(ang - uThreatAngle);
        float dirSector = 0.25 + 0.75 * smoothstep(-0.25, 0.75, dirMatch);

        // Peripheral jagged electric Spider-Sense rim crackle
        float jag = zigZag(ang * 3.82 + uTime * 1.1) * 0.045;
        float rimBand = smoothstep(0.74 + jag, 0.96, r) * (1.0 - smoothstep(1.04, 1.28, r));
        float pulse = 0.72 + 0.28 * sin(uTime * 16.0 - r * 10.0);

        float alpha = clamp(rimBand * dirSector * pulse * uIntensity * 0.58, 0.0, 0.72);
        if (alpha < 0.008) discard;

        vec3 col = mix(uSenseCool, uSenseHot, smoothstep(0.50, 0.90, uIntensity));
        gl_FragColor = vec4(col * 1.2, alpha);
      }
    `,
  });

  const firstPersonRim = new THREE.Mesh(rimGeo, rimMat);
  firstPersonRim.name = 'SpiderSensePeripheralRim';
  firstPersonRim.visible = false;
  firstPersonRim.castShadow = false;
  firstPersonRim.receiveShadow = false;
  firstPersonRim.frustumCulled = false;
  firstPersonRim.renderOrder = 995;
  root.add(firstPersonRim);

  return {
    root,
    update(
      time: number,
      intensity: number,
      threatAngleRad: number,
      cameraMode: CameraMode,
      heroHeadPos: THREE.Vector3,
      camera: THREE.Camera
    ): void {
      if (!Number.isFinite(intensity) || intensity <= 0.004) {
        root.visible = false;
        return;
      }

      const clampedIntensity = clamp(intensity, 0, 1);
      const safeAngle = Number.isFinite(threatAngleRad) ? threatAngleRad : 0;
      root.visible = true;

      camera.getWorldQuaternion(_scratchCamQuat);

      if (cameraMode === 'third-person') {
        thirdPersonHalo.visible = true;
        firstPersonRim.visible = false;

        root.position.set(heroHeadPos.x, heroHeadPos.y + 0.07, heroHeadPos.z);
        root.quaternion.identity();
        thirdPersonHalo.quaternion.copy(_scratchCamQuat);

        const haloScale = 0.86 + clampedIntensity * 0.24;
        thirdPersonHalo.scale.set(haloScale, haloScale, 1);

        haloMat.uniforms.uTime.value = time;
        haloMat.uniforms.uIntensity.value = clampedIntensity;
        haloMat.uniforms.uThreatAngle.value = safeAngle;
      } else {
        // 1st-Person & WebXR VR: comfort-safe peripheral arc at 1.15m stereo convergence distance
        // NEVER modifies or hijacks camera rotation!
        thirdPersonHalo.visible = false;
        firstPersonRim.visible = true;

        camera.getWorldPosition(_scratchCamPos);
        _scratchForward.set(0, 0, -1).applyQuaternion(_scratchCamQuat);
        root.position.copy(_scratchCamPos).addScaledVector(_scratchForward, 1.15);
        root.quaternion.copy(_scratchCamQuat);

        if (camera instanceof THREE.PerspectiveCamera) {
          const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * 1.15;
          const halfW = halfH * clamp(camera.aspect, 0.75, 2.4);
          firstPersonRim.scale.set((halfW * 2.0) / 2.55, (halfH * 2.0) / 2.05, 1);
        } else {
          firstPersonRim.scale.set(1, 1, 1);
        }

        rimMat.uniforms.uTime.value = time;
        rimMat.uniforms.uIntensity.value = clampedIntensity;
        rimMat.uniforms.uThreatAngle.value = safeAngle;
      }
    },
    dispose(): void {
      haloGeo.dispose();
      haloMat.dispose();
      rimGeo.dispose();
      rimMat.dispose();
    },
  };
}
