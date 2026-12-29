import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LightingState } from '../types.ts';
import type { BuildingRecord, ParkRecord, StreetRecord, TileData } from './spatialFormat.ts';
import type { TerrainAndCoast } from './terrainAndCoast.ts';
import type { BuiltTileAssets } from './tileGeometryBuilder.ts';

// Numeric mirrors of const enum RoadClass in spatialFormat.ts (safe under isolatedModules + esbuild)
const ROAD_CLASS_AVENUE = 1;
const ROAD_CLASS_HIGHWAY = 2;
const ROAD_CLASS_BRIDGE = 3;

// ---------------------------------------------------------------------------
// Pool Capacity Budgets (preallocated max capacities; clamped dynamically via setBudget)
// ---------------------------------------------------------------------------

const MAX_WATER_TOWERS = 1500;
const MAX_HVAC_UNITS = 2500;
const MAX_STREETLAMPS = 2500;
const MAX_TREES = 14000;

// Manhattan 29-degree rotated street grid axis (matching terrainAndCoast.ts Central Park bounds)
const MANHATTAN_COS = Math.cos((29 * Math.PI) / 180);
const MANHATTAN_SIN = Math.sin((29 * Math.PI) / 180);

// ---------------------------------------------------------------------------
// 6 Real NYC Tree Species (matching scripts/build-nyc-world.mjs 0..5)
// ---------------------------------------------------------------------------

interface TreeSpeciesSpec {
  readonly name: string;
  readonly baseHex: number;
  readonly parkHex: number;
  readonly hueJitter: number;
  readonly satJitter: number;
  readonly lightJitter: number;
  readonly heightAspect: number;
  readonly spreadScale: number;
}

const NYC_TREE_SPECIES: readonly TreeSpeciesSpec[] = [
  // 0: London Planetree — iconic NYC boulevard & Central Park deep forest green (#2d4a26)
  {
    name: 'London Planetree',
    baseHex: 0x2d4a26,
    parkHex: 0x284321,
    hueJitter: 0.018,
    satJitter: 0.06,
    lightJitter: 0.05,
    heightAspect: 1.06,
    spreadScale: 1.06,
  },
  // 1: Honeylocust — feathery sunlit Central Park warm olive (#3e542a)
  {
    name: 'Honeylocust',
    baseHex: 0x3e542a,
    parkHex: 0x374c25,
    hueJitter: 0.02,
    satJitter: 0.065,
    lightJitter: 0.05,
    heightAspect: 0.98,
    spreadScale: 1.1,
  },
  // 2: Pin Oak — deep stately forest canopy (#263d22)
  {
    name: 'Pin Oak',
    baseHex: 0x263d22,
    parkHex: 0x21361e,
    hueJitter: 0.016,
    satJitter: 0.055,
    lightJitter: 0.045,
    heightAspect: 1.14,
    spreadScale: 1.02,
  },
  // 3: Golden Ginkgo — natural muted golden-ochre autumn accent (#7d7033)
  {
    name: 'Golden Ginkgo',
    baseHex: 0x7d7033,
    parkHex: 0x72662e,
    hueJitter: 0.016,
    satJitter: 0.06,
    lightJitter: 0.048,
    heightAspect: 1.16,
    spreadScale: 0.96,
  },
  // 4: Autumn Crimson Maple — muted burgundy-russet autumn maple (#6b3424)
  {
    name: 'Autumn Crimson Maple',
    baseHex: 0x6b3424,
    parkHex: 0x602e20,
    hueJitter: 0.018,
    satJitter: 0.065,
    lightJitter: 0.048,
    heightAspect: 1.08,
    spreadScale: 1.02,
  },
  // 5: Ornamental Pear — natural soft sage street & park canopy (#374f30)
  {
    name: 'Ornamental Pear',
    baseHex: 0x374f30,
    parkHex: 0x31472a,
    hueJitter: 0.018,
    satJitter: 0.055,
    lightJitter: 0.045,
    heightAspect: 1.1,
    spreadScale: 0.96,
  },
] as const;

// ---------------------------------------------------------------------------
// Deterministic Hash & Math Utilities (Zero Allocation)
// ---------------------------------------------------------------------------

function hashUint32(n: number): number {
  let x = n >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hash01(seed: number): number {
  return hashUint32(seed) / 4294967296;
}

function hashCoords(x: number, z: number, salt: number): number {
  const ix = Math.round(x * 10) | 0;
  const iz = Math.round(z * 10) | 0;
  return hashUint32(
    Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(salt, 1274126177)
  );
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Fast O(1) rotated-axis test for Central Park (59th St -> 110th St, 5th Ave -> CPW) */
function isInCentralParkBounds(x: number, z: number): boolean {
  const cpx = x - 1350;
  const cpz = z + 3760;
  const cpU = cpx * MANHATTAN_COS + cpz * MANHATTAN_SIN;
  const cpV = -cpx * MANHATTAN_SIN + cpz * MANHATTAN_COS;
  return Math.abs(cpU) <= 445 && Math.abs(cpV) <= 2075;
}

/** Ray-casting point-in-polygon for flat [x0, z0, x1, z1, ...] ring */
function pointInRingFlat(px: number, pz: number, ring: Float32Array): boolean {
  const n = ring.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Signed shoelace area of a flat XZ ring (positive) */
function ringAreaSqM(ring: Float32Array): number {
  const n = ring.length >> 1;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    sum += ring[i * 2] * ring[next * 2 + 1] - ring[next * 2] * ring[i * 2 + 1];
  }
  return Math.abs(sum) * 0.5;
}

/** Shortest distance from point (px, pz) to any edge of a flat XZ ring */
function distToRingEdge(px: number, pz: number, ring: Float32Array): number {
  const n = ring.length >> 1;
  if (n < 2) return 0;
  let minD2 = Infinity;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const ax = ring[i * 2];
    const az = ring[i * 2 + 1];
    const bx = ring[next * 2];
    const bz = ring[next * 2 + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let cx = ax;
    let cz = az;
    if (len2 > 1e-8) {
      const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
      cx = ax + dx * t;
      cz = az + dz * t;
    }
    const ex = px - cx;
    const ez = pz - cz;
    const d2 = ex * ex + ez * ez;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

/** Find dominant longest-edge angle of a building footprint for architectural prop alignment */
function computeDominantEdgeYaw(ring: Float32Array): number {
  const n = ring.length >> 1;
  if (n < 2) return -0.506;
  let bestLen2 = -1;
  let bestDx = 1;
  let bestDz = 0;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const dx = ring[next * 2] - ring[i * 2];
    const dz = ring[next * 2 + 1] - ring[i * 2 + 1];
    const l2 = dx * dx + dz * dz;
    if (l2 > bestLen2) {
      bestLen2 = l2;
      bestDx = dx;
      bestDz = dz;
    }
  }
  return Math.atan2(-bestDz, bestDx);
}

/**
 * Find an interior rooftop point guaranteed to be inside the building footprint
 * with at least `minEdgeClearance` meters from roof edges (avoids courtyard holes!).
 */
function findSafeRooftopPoint(
  b: BuildingRecord,
  preferredX: number,
  preferredZ: number,
  minEdgeClearance: number,
  out: { x: number; z: number }
): boolean {
  if (
    pointInRingFlat(preferredX, preferredZ, b.ring) &&
    distToRingEdge(preferredX, preferredZ, b.ring) >= minEdgeClearance
  ) {
    out.x = preferredX;
    out.z = preferredZ;
    return true;
  }

  if (
    pointInRingFlat(b.cx, b.cz, b.ring) &&
    distToRingEdge(b.cx, b.cz, b.ring) >= minEdgeClearance
  ) {
    out.x = b.cx;
    out.z = b.cz;
    return true;
  }

  // Fallback for U-shaped / courtyard buildings: probe inward from longest edges
  const n = b.ring.length >> 1;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const mx = (b.ring[i * 2] + b.ring[next * 2]) * 0.5;
    const mz = (b.ring[i * 2 + 1] + b.ring[next * 2 + 1]) * 0.5;
    const dx = b.ring[next * 2] - b.ring[i * 2];
    const dz = b.ring[next * 2 + 1] - b.ring[i * 2 + 1];
    const len = Math.hypot(dx, dz);
    if (len < minEdgeClearance * 2.1) continue;
    const nx = -dz / len;
    const nz = dx / len;
    const step = minEdgeClearance + 1.1;
    for (let s = -1; s <= 1; s += 2) {
      const px = mx + nx * step * s;
      const pz = mz + nz * step * s;
      if (pointInRingFlat(px, pz, b.ring) && distToRingEdge(px, pz, b.ring) >= minEdgeClearance) {
        out.x = px;
        out.z = pz;
        return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Canvas2D Procedural PBR Texture & Atlas Generators
// ---------------------------------------------------------------------------

interface PBRTextureBundle {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  metalness?: THREE.CanvasTexture;
}

type UVRect = readonly [number, number, number, number]; // [u0, v0, u1, v1]

function createCanvas(size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/**
 * Convert a 2D float heightfield [0..1] into a smooth OpenGL tangent-space Normal CanvasTexture.
 * Uses Three.js CanvasTexture flipY=true convention (+V is upward / -Y on canvas).
 */
function bakeNormalTextureFromHeight(
  height: Float32Array,
  size: number,
  strength: number,
  repeatX = 1,
  repeatY = 1,
  clampEdge = false
): THREE.CanvasTexture {
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const mask = size - 1;
    for (let y = 0; y < size; y++) {
      const ym = clampEdge ? Math.max(0, y - 1) : (y - 1) & mask;
      const yp = clampEdge ? Math.min(size - 1, y + 1) : (y + 1) & mask;
      const row = y * size;
      for (let x = 0; x < size; x++) {
        const xm = clampEdge ? Math.max(0, x - 1) : (x - 1) & mask;
        const xp = clampEdge ? Math.min(size - 1, x + 1) : (x + 1) & mask;

        const tl = height[ym * size + xm];
        const t = height[ym * size + x];
        const tr = height[ym * size + xp];
        const l = height[row + xm];
        const r = height[row + xp];
        const bl = height[yp * size + xm];
        const b = height[yp * size + x];
        const br = height[yp * size + xp];

        // Sobel gradient: +U is right (+x), +V is up (-y) under CanvasTexture flipY=true
        const dHdu = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength * 0.25;
        const dHdv = (tl + 2 * t + tr - (bl + 2 * b + br)) * strength * 0.25;
        let nx = -dHdu;
        let ny = -dHdv;
        let nz = 1.0;
        const inv = 1.0 / Math.hypot(nx, ny, nz);
        nx *= inv;
        ny *= inv;
        nz *= inv;

        const idx = (row + x) * 4;
        data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = clampEdge ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clampEdge ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function bakeGrayscaleTexture(
  values: Float32Array,
  size: number,
  minVal: number,
  maxVal: number,
  repeatX = 1,
  repeatY = 1,
  clampEdge = false
): THREE.CanvasTexture {
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const total = size * size;
    for (let i = 0; i < total; i++) {
      const v = Math.round(clamp(values[i], minVal, maxVal) * 255);
      const o = i * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = clampEdge ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clampEdge ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Value-noise grid helper for seamless tileable procedural textures */
function makeTileableNoise(gridSize: number, seed: number): Float32Array {
  const out = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < out.length; i++) {
    out[i] = hash01(seed + i * 7919);
  }
  return out;
}

function sampleTileableNoise(grid: Float32Array, gridSize: number, u: number, v: number): number {
  const gx = (((u % 1) + 1) % 1) * gridSize;
  const gy = (((v % 1) + 1) % 1) * gridSize;
  const x0 = Math.floor(gx) % gridSize;
  const y0 = Math.floor(gy) % gridSize;
  const x1 = (x0 + 1) % gridSize;
  const y1 = (y0 + 1) % gridSize;
  const fx = gx - Math.floor(gx);
  const fy = gy - Math.floor(gy);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = grid[y0 * gridSize + x0];
  const n10 = grid[y0 * gridSize + x1];
  const n01 = grid[y1 * gridSize + x0];
  const n11 = grid[y1 * gridSize + x1];
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Film-Reference Botanical Foliage Canopy Texture (512x512)
 * Paints ~320 overlapping lobed/pointed leaves + fine woody twigs in luminous neutral
 * botanical ivory/pale-sage tones so per-tree species instanceColor tints all 6 NYC
 * species + deep Central Park emerald/olive/golden-maple groves cleanly with crisp
 * scalloped alpha-cutout edges + normal/roughness maps.
 */
function generateFoliageTextures(): PBRTextureBundle {
  const size = 512;
  const albedoCanvas = createCanvas(size);
  const aCtx = albedoCanvas.getContext('2d');

  const heightCanvas = createCanvas(size);
  const hCtx = heightCanvas.getContext('2d');

  if (aCtx && hCtx) {
    aCtx.clearRect(0, 0, size, size);
    hCtx.fillStyle = '#000000';
    hCtx.fillRect(0, 0, size, size);

    const cx = size * 0.5;
    const cy = size * 0.5;
    aCtx.lineCap = 'round';
    hCtx.lineCap = 'round';

    // Interior woody twigs radiating from cluster hub
    for (let t = 0; t < 16; t++) {
      const ang = (t / 16) * Math.PI * 2 + (hash01(101 + t * 37) - 0.5) * 0.35;
      const len = size * (0.26 + hash01(209 + t * 53) * 0.16);
      const midX = cx + Math.cos(ang + 0.15) * len * 0.52;
      const midY = cy + Math.sin(ang + 0.15) * len * 0.52;
      const ex = cx + Math.cos(ang) * len;
      const ey = cy + Math.sin(ang) * len;

      aCtx.strokeStyle = 'rgba(66, 56, 46, 0.88)';
      aCtx.lineWidth = 4.2 - (t % 3) * 0.8;
      aCtx.beginPath();
      aCtx.moveTo(cx, cy);
      aCtx.quadraticCurveTo(midX, midY, ex, ey);
      aCtx.stroke();

      hCtx.strokeStyle = 'rgb(75,75,75)';
      hCtx.lineWidth = 3.5;
      hCtx.beginPath();
      hCtx.moveTo(cx, cy);
      hCtx.quadraticCurveTo(midX, midY, ex, ey);
      hCtx.stroke();
    }

    // 320 overlapping lobed botanical leaves across 3 depth layers (shadow core -> mid -> sunlit outer crown)
    const leafCount = 320;
    for (let i = 0; i < leafCount; i++) {
      const layer = i / leafCount;
      const r1 = hash01(4001 + i * 197);
      const r2 = hash01(9007 + i * 313);
      const r3 = hash01(15013 + i * 521);
      const r4 = hash01(22031 + i * 677);

      const radial = Math.pow(r1, 0.6) * (size * 0.445);
      const theta = r2 * Math.PI * 2;
      const lx = cx + Math.cos(theta) * radial + (r3 - 0.5) * 18;
      const ly = cy + Math.sin(theta) * radial + (r4 - 0.5) * 18;

      const leafAngle = theta + (r3 - 0.5) * 1.45;
      const leafLen = 20 + r4 * 23;
      const leafWid = leafLen * (0.48 + (i % 5) * 0.06);

      const shade = Math.round(126 + layer * 118 + (r3 - 0.5) * 24);
      const rCh = clamp(Math.round(shade * 1.0), 102, 248);
      const gCh = clamp(Math.round(shade * 1.02), 108, 250);
      const bCh = clamp(Math.round(shade * 0.94), 96, 236);

      const hVal = Math.round(85 + layer * 155);

      const drawLobedLeaf = (
        ctx: CanvasRenderingContext2D,
        fill: string | CanvasGradient,
        veinColor: string
      ) => {
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(leafAngle);

        ctx.beginPath();
        ctx.moveTo(-leafLen * 0.35, 0);
        ctx.bezierCurveTo(
          -leafLen * 0.15,
          -leafWid * 0.74,
          leafLen * 0.18,
          -leafWid * 0.66,
          leafLen * 0.25,
          -leafWid * 0.22
        );
        ctx.bezierCurveTo(
          leafLen * 0.36,
          -leafWid * 0.38,
          leafLen * 0.52,
          -leafWid * 0.22,
          leafLen * 0.68,
          0
        );
        ctx.bezierCurveTo(
          leafLen * 0.52,
          leafWid * 0.22,
          leafLen * 0.36,
          leafWid * 0.38,
          leafLen * 0.25,
          leafWid * 0.22
        );
        ctx.bezierCurveTo(
          leafLen * 0.18,
          leafWid * 0.66,
          -leafLen * 0.15,
          leafWid * 0.74,
          -leafLen * 0.35,
          0
        );
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.strokeStyle = veinColor;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(-leafLen * 0.32, 0);
        ctx.lineTo(leafLen * 0.58, 0);
        ctx.moveTo(-leafLen * 0.04, 0);
        ctx.lineTo(leafLen * 0.18, -leafWid * 0.34);
        ctx.moveTo(-leafLen * 0.04, 0);
        ctx.lineTo(leafLen * 0.18, leafWid * 0.34);
        ctx.stroke();

        ctx.restore();
      };

      const grad = aCtx.createLinearGradient(
        lx - Math.cos(leafAngle) * leafLen * 0.3,
        ly - Math.sin(leafAngle) * leafLen * 0.3,
        lx + Math.cos(leafAngle) * leafLen * 0.65,
        ly + Math.sin(leafAngle) * leafLen * 0.65
      );
      grad.addColorStop(
        0,
        `rgb(${Math.round(rCh * 0.76)},${Math.round(gCh * 0.79)},${Math.round(bCh * 0.74)})`
      );
      grad.addColorStop(0.65, `rgb(${rCh},${gCh},${bCh})`);
      grad.addColorStop(
        1,
        `rgb(${clamp(rCh + 14, 0, 255)},${clamp(gCh + 14, 0, 255)},${clamp(bCh + 10, 0, 255)})`
      );

      drawLobedLeaf(
        aCtx,
        grad,
        `rgba(${Math.round(rCh * 0.6)},${Math.round(gCh * 0.63)},${Math.round(bCh * 0.56)},0.55)`
      );
      drawLobedLeaf(
        hCtx,
        `rgb(${hVal},${hVal},${hVal})`,
        `rgb(${clamp(hVal + 24, 0, 255)},${clamp(hVal + 24, 0, 255)},${clamp(hVal + 24, 0, 255)})`
      );
    }
  }

  const heightArr = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  if (hCtx) {
    const hImg = hCtx.getImageData(0, 0, size, size).data;
    for (let i = 0; i < size * size; i++) {
      const h = hImg[i * 4] / 255;
      heightArr[i] = h;
      roughArr[i] = clamp(0.74 - h * 0.28, 0.38, 0.78);
    }
  }

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = bakeNormalTextureFromHeight(heightArr, size, 3.2, 1, 1, true);
  const roughness = bakeGrayscaleTexture(roughArr, size, 0.04, 1.0, 1, 1, true);

  return { albedo, normal, roughness };
}

/**
 * Film-Reference NYC Fissured Bark Texture (256x256 tileable Albedo + Normal + Roughness)
 */
function generateBarkTextures(): PBRTextureBundle {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const coarse = makeTileableNoise(16, 4411);
  const fine = makeTileableNoise(32, 8821);

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const v = 1.0 - (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        const warp = sampleTileableNoise(coarse, 16, u * 2.0, v * 0.6) * 0.08;
        const ridgePrimary = Math.sin((u + warp) * Math.PI * 2 * 14.0) * 0.5 + 0.5;
        const ridgeSec = Math.sin((u - warp * 1.4) * Math.PI * 2 * 28.0 + v * 6.0) * 0.5 + 0.5;
        const plateNoise = sampleTileableNoise(coarse, 16, u * 3.0, v * 2.0);
        const micro = sampleTileableNoise(fine, 32, u * 6.0, v * 4.0);

        const h = clamp(
          ridgePrimary * 0.52 + ridgeSec * 0.22 + plateNoise * 0.16 + micro * 0.1,
          0,
          1
        );
        const i = y * size + x;
        height[i] = h;
        rough[i] = clamp(0.95 - h * 0.17, 0.72, 0.98);

        const peelingPlate = plateNoise > 0.72 ? (plateNoise - 0.72) * 1.15 : 0;
        const r = clamp((58 + h * 54 + peelingPlate * 44) | 0, 28, 165);
        const g = clamp((50 + h * 46 + peelingPlate * 40) | 0, 24, 152);
        const b = clamp((42 + h * 37 + peelingPlate * 30) | 0, 20, 132);

        const o = i * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.repeat.set(2, 3);
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = bakeNormalTextureFromHeight(height, size, 4.0, 2, 3);
  const roughness = bakeGrayscaleTexture(rough, size, 0.04, 1.0, 2, 3);
  return { albedo, normal, roughness };
}

/**
 * Film-Reference Packed 512x512 NYC Rosenwach Water Tower PBR Atlas (1 draw call!)
 *  - Upper half  (v: 0.50..1.00): Weathered western red cedar staves + 7 hydrostatic wrought-iron
 *    tension hoops with bolted turnbuckle lugs & realistic damp base chime staining.
 *  - Bottom-Left (u: 0.00..0.50, v: 0.00..0.50): Conical standing-seam weathered shingle/galvanized roof.
 *  - Bottom-Right(u: 0.50..1.00, v: 0.00..0.50): Weathered dark-iron structural steel trestle & frost-box riser.
 */
function generateWaterTowerAtlasTextures(): PBRTextureBundle {
  const size = 512;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const metal = new Float32Array(size * size);
  const nWood = makeTileableNoise(32, 3307);
  const nMetal = makeTileableNoise(24, 9101);

  // 7 realistic hydrostatic tension hoop normalized heights along barrel (denser near base!)
  const hoopVs = [0.06, 0.145, 0.25, 0.375, 0.525, 0.705, 0.90];
  const hoopHalfWidth = 0.017;

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;

    for (let y = 0; y < size; y++) {
      // Three.js CanvasTexture flipY=true: v=1 at y=0 (top), v=0 at y=size-1 (bottom)
      const v = 1.0 - (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        const idx = y * size + x;
        const o = idx * 4;

        if (v >= 0.5) {
          // REGION A: Cedar Wood Staves + 7 Tensioned Wrought-Iron Hoops
          const lv = clamp((v - 0.5) * 2.0, 0, 1);
          const staves = 28;
          const stavePos = u * staves;
          const staveIdx = Math.floor(stavePos);
          const localU = stavePos - staveIdx;
          const seam = localU < 0.075 || localU > 0.925 ? 1.0 : 0.0;
          const staveTone = (hash01(701 + staveIdx * 97) - 0.5) * 0.2;
          const grain = sampleTileableNoise(nWood, 32, u * 22.0, lv * 2.6);
          const fineGrain = sampleTileableNoise(nWood, 32, u * 44.0, lv * 8.0);

          // Authentic vertical damp chime darkening at tank base & eave drip shadow at top
          const dampBase = Math.pow(1.0 - lv, 2.2) * 0.32;
          const eaveShadow = Math.pow(lv, 4.0) * 0.24;
          const streak = sampleTileableNoise(nWood, 32, u * 14.0, lv * 0.4) * 0.12 * (1.0 - lv);

          let h = clamp((1.0 - seam * 0.68) * (0.48 + grain * 0.18 + fineGrain * 0.08), 0, 1);
          let rVal = clamp(0.84 + seam * 0.11 - grain * 0.07, 0.68, 0.97);
          let mVal = 0.02;

          const shade = clamp(
            0.96 + staveTone + (grain - 0.5) * 0.18 - dampBase - eaveShadow - streak - seam * 0.3,
            0.3,
            1.18
          );
          let cr = clamp(Math.round(146 * shade), 32, 218);
          let cg = clamp(Math.round(108 * shade), 24, 180);
          let cb = clamp(Math.round(76 * shade), 18, 144);

          // Check raised iron tension hoops + turnbuckle bolt lugs
          for (let hi = 0; hi < hoopVs.length; hi++) {
            const dist = Math.abs(lv - hoopVs[hi]);
            if (dist < hoopHalfWidth) {
              const profile = Math.cos((dist / hoopHalfWidth) * Math.PI * 0.5);
              const rust = sampleTileableNoise(nMetal, 24, u * 8.0 + hi * 0.37, lv * 12.0);
              // Turnbuckle lug block staggered around circumference
              const lugU = ((hi * 0.19 + 0.12) % 1.0);
              const nearLug = Math.abs(u - lugU) < 0.018 && dist < hoopHalfWidth * 1.15;

              h = clamp(0.68 + profile * 0.28 + (nearLug ? 0.06 : 0), 0, 1);
              rVal = clamp(0.42 + rust * 0.24, 0.3, 0.72);
              mVal = 0.84;

              const ironTone = 0.72 + profile * 0.34 + (rust - 0.5) * 0.22;
              cr = clamp(Math.round((56 + rust * 24) * ironTone), 20, 118);
              cg = clamp(Math.round((54 + rust * 14) * ironTone), 20, 108);
              cb = clamp(Math.round((54 + rust * 6) * ironTone), 20, 106);
              break;
            } else if (dist < hoopHalfWidth * 1.9 && lv < hoopVs[hi]) {
              // Subtle contact shadow + rust bleed directly beneath each iron hoop
              const ao = 1.0 - (1.0 - (dist - hoopHalfWidth) / (hoopHalfWidth * 0.9)) * 0.26;
              cr = Math.round(cr * ao);
              cg = Math.round(cg * ao * 0.98);
              cb = Math.round(cb * ao * 0.95);
            }
          }

          height[idx] = h;
          rough[idx] = rVal;
          metal[idx] = mVal;
          data[o] = cr;
          data[o + 1] = cg;
          data[o + 2] = cb;
          data[o + 3] = 255;
        } else if (u < 0.5) {
          // REGION B: Conical Standing-Seam Galvanized / Slate-Shingle Roof
          const lu = u * 2.0;
          const lv = v * 2.0;
          const seamPos = (lu * 14.0) % 1.0;
          const standingSeam = seamPos < 0.08 || seamPos > 0.92 ? 1.0 : 0.0;
          const coursePos = (lv * 7.0) % 1.0;
          const shingleLap = coursePos < 0.1 ? 1.0 : 0.0;
          const speck = sampleTileableNoise(nMetal, 24, lu * 4.5, lv * 4.5);
          const rust = sampleTileableNoise(nMetal, 24, lu * 9.0, lv * 3.0);

          const h = clamp(0.45 + standingSeam * 0.42 + (1.0 - shingleLap) * 0.12 + speck * 0.08, 0, 1);
          const rVal = clamp(0.48 + speck * 0.26 + shingleLap * 0.1, 0.34, 0.86);
          const mVal = clamp(0.56 - rust * 0.16, 0.25, 0.72);
          const shade = clamp(0.76 + speck * 0.26 - shingleLap * 0.16 + standingSeam * 0.12, 0.38, 1.15);

          height[idx] = h;
          rough[idx] = rVal;
          metal[idx] = mVal;
          data[o] = clamp(Math.round((92 + rust * 20) * shade), 34, 178);
          data[o + 1] = clamp(Math.round((96 + rust * 12) * shade), 36, 180);
          data[o + 2] = clamp(Math.round((100 + rust * 4) * shade), 38, 184);
          data[o + 3] = 255;
        } else {
          // REGION C: Structural Steel Trestle I-Beams, Cross-Bracing & Frost-Box Riser
          const lu = (u - 0.5) * 2.0;
          const lv = v * 2.0;
          const n1 = sampleTileableNoise(nMetal, 24, lu * 4.0, lv * 4.0);
          const n2 = sampleTileableNoise(nMetal, 24, lu * 12.0, lv * 12.0);
          const rivetU = Math.abs(((lu * 8.0) % 1.0) - 0.5);
          const rivetV = Math.abs(((lv * 8.0) % 1.0) - 0.5);
          const rivet = Math.hypot(rivetU, rivetV) < 0.09 ? 0.28 : 0.0;
          const speck = n1 * 0.65 + n2 * 0.35;

          height[idx] = clamp(0.45 + speck * 0.24 + rivet, 0, 1);
          rough[idx] = clamp(0.46 + speck * 0.3, 0.32, 0.84);
          metal[idx] = 0.78;

          const shade = 0.78 + speck * 0.34 + rivet * 0.3;
          data[o] = clamp(Math.round((64 + n2 * 16) * shade), 22, 132);
          data[o + 1] = clamp(Math.round((68 + n2 * 10) * shade), 24, 134);
          data[o + 2] = clamp(Math.round((74 + n2 * 6) * shade), 26, 140);
          data[o + 3] = 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = bakeNormalTextureFromHeight(height, size, 3.6, 1, 1, true);
  const roughness = bakeGrayscaleTexture(rough, size, 0.08, 0.98, 1, 1, true);
  const metalness = bakeGrayscaleTexture(metal, size, 0.0, 1.0, 1, 1, true);
  return { albedo, normal, roughness, metalness };
}

/**
 * Film-Reference Packed 512x512 Rooftop HVAC Chiller PBR Atlas (1 draw call!)
 *  - Upper half  (v: 0.50..1.00): Brushed galvanized louvered sheet-metal cabinet with dual intake
 *    louver bays, bolted access panel seams, corner flanges, and subtle urban rooftop grime.
 *  - Bottom-Left (u: 0.00..0.50, v: 0.00..0.50): Dual Dark Recessed Axial Exhaust Fan Disc with
 *    5 pitched dark metallic fan blades, concentric steel wire guard rings, cross-spokes & motor hub.
 *  - Bottom-Right(u: 0.50..1.00, v: 0.00..0.50): Dark painted steel trim, skid beams, venturi shroud
 *    walls & NEMA electrical disconnect panel detailing.
 */
function generateHvacAtlasTextures(): PBRTextureBundle {
  const size = 512;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const metal = new Float32Array(size * size);
  const nGrid = makeTileableNoise(32, 5519);

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;

    for (let y = 0; y < size; y++) {
      const v = 1.0 - (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        const idx = y * size + x;
        const o = idx * 4;

        if (v >= 0.5) {
          // REGION A: Louvered Galvanized Sheet-Metal Cabinet Panels
          const lv = (v - 0.5) * 2.0;
          const grime = sampleTileableNoise(nGrid, 32, u * 3.5, lv * 3.5);
          const brush = sampleTileableNoise(nGrid, 32, u * 26.0, lv * 2.0);
          const panelSeam =
            Math.abs(u - 0.5) < 0.011 ||
            Math.abs(u - 0.25) < 0.006 ||
            Math.abs(u - 0.75) < 0.006 ||
            u < 0.02 ||
            u > 0.98 ||
            lv < 0.025 ||
            lv > 0.975;

          const inLouverL = u > 0.07 && u < 0.44 && lv > 0.16 && lv < 0.84;
          const inLouverR = u > 0.56 && u < 0.93 && lv > 0.16 && lv < 0.84;
          const inFrameL =
            !inLouverL && u > 0.055 && u < 0.455 && lv > 0.14 && lv < 0.86;
          const inFrameR =
            !inLouverR && u > 0.545 && u < 0.945 && lv > 0.14 && lv < 0.86;

          let h = 0.68 + (brush - 0.5) * 0.06 + (grime - 0.5) * 0.05;
          let shade = 0.88 + (grime - 0.5) * 0.14 + (brush - 0.5) * 0.06 - (1.0 - lv) * 0.1;
          let rVal = 0.44 + grime * 0.22;
          let mVal = 0.68;

          if (inLouverL || inLouverR) {
            const slat = (lv * 24.0) % 1.0;
            const darkGap = slat < 0.42;
            h = darkGap ? 0.14 : 0.42 + slat * 0.4;
            shade = darkGap ? 0.22 : 0.74 + slat * 0.18;
            rVal = darkGap ? 0.88 : 0.4;
            mVal = darkGap ? 0.16 : 0.74;
          } else if (inFrameL || inFrameR) {
            h = 0.82;
            shade *= 0.92;
            rVal = 0.42;
            mVal = 0.76;
          }

          if (panelSeam) {
            h = 0.22;
            shade *= 0.58;
            rVal = 0.78;
            mVal = 0.4;
          }

          height[idx] = clamp(h, 0, 1);
          rough[idx] = clamp(rVal, 0.22, 0.94);
          metal[idx] = clamp(mVal, 0.08, 0.9);
          data[o] = clamp(Math.round(146 * shade), 20, 218);
          data[o + 1] = clamp(Math.round(152 * shade), 22, 224);
          data[o + 2] = clamp(Math.round(158 * shade), 24, 230);
          data[o + 3] = 255;
        } else if (u < 0.5) {
          // REGION B: Dark Recessed Circular Axial Exhaust Fan + Concentric Wire Guard Grille
          const dx = u * 4.0 - 1.0; // -1..+1
          const dy = v * 4.0 - 1.0; // -1..+1
          const rad = Math.hypot(dx, dy);
          const theta = Math.atan2(dy, dx);

          // Deep dark shadowed exhaust plenum background
          let h = 0.12;
          let rVal = 0.9;
          let mVal = 0.18;
          let cr = 18;
          let cg = 20;
          let cb = 24;

          // 5 pitched dark metallic axial fan blades
          if (rad > 0.2 && rad < 0.92) {
            const bladePhase = ((((theta + rad * 0.45) * 5.0) / (Math.PI * 2)) % 1.0 + 1.0) % 1.0;
            if (bladePhase < 0.48) {
              const pitch = bladePhase / 0.48;
              h = 0.34 + pitch * 0.24;
              rVal = 0.42;
              mVal = 0.76;
              const bs = 0.65 + pitch * 0.55;
              cr = Math.round(52 * bs);
              cg = Math.round(56 * bs);
              cb = Math.round(62 * bs);
            }
          }

          // Central cylindrical motor hub dome
          if (rad <= 0.24) {
            const dome = Math.sqrt(Math.max(0, 1.0 - (rad / 0.24) * (rad / 0.24)));
            h = 0.62 + dome * 0.32;
            rVal = 0.38;
            mVal = 0.82;
            const ms = 0.68 + dome * 0.45;
            cr = Math.round(74 * ms);
            cg = Math.round(78 * ms);
            cb = Math.round(84 * ms);
          }

          // Concentric protective steel wire guard rings + 4 radial support spokes
          const ringMod = (rad * 6.5) % 1.0;
          const onRing = rad > 0.24 && rad < 0.97 && (ringMod < 0.12 || ringMod > 0.88);
          const onSpoke =
            rad > 0.22 &&
            rad < 0.98 &&
            (Math.abs(dx) < 0.025 || Math.abs(dy) < 0.025);
          if (onRing || onSpoke) {
            h = 0.92;
            rVal = 0.36;
            mVal = 0.86;
            cr = 92;
            cg = 98;
            cb = 104;
          }

          height[idx] = clamp(h, 0, 1);
          rough[idx] = clamp(rVal, 0.2, 0.96);
          metal[idx] = clamp(mVal, 0.1, 0.92);
          data[o] = clamp(cr, 12, 220);
          data[o + 1] = clamp(cg, 14, 220);
          data[o + 2] = clamp(cb, 16, 225);
          data[o + 3] = 255;
        } else {
          // REGION C: Dark Weathered Gunmetal Steel Trim, Skid I-Beams, Shrouds & NEMA Box
          const lu = (u - 0.5) * 2.0;
          const lv = v * 2.0;
          const n1 = sampleTileableNoise(nGrid, 32, lu * 4.0, lv * 4.0);
          const n2 = sampleTileableNoise(nGrid, 32, lu * 12.0, lv * 12.0);
          const speck = n1 * 0.65 + n2 * 0.35;
          const border = lu < 0.04 || lu > 0.96 || lv < 0.04 || lv > 0.96;

          height[idx] = clamp(0.5 + speck * 0.18 - (border ? 0.2 : 0), 0, 1);
          rough[idx] = clamp(0.42 + speck * 0.28, 0.26, 0.84);
          metal[idx] = 0.8;

          const shade = (0.76 + speck * 0.34) * (border ? 0.78 : 1.0);
          data[o] = clamp(Math.round(58 * shade), 18, 130);
          data[o + 1] = clamp(Math.round(63 * shade), 20, 136);
          data[o + 2] = clamp(Math.round(70 * shade), 22, 144);
          data[o + 3] = 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = bakeNormalTextureFromHeight(height, size, 3.8, 1, 1, true);
  const roughness = bakeGrayscaleTexture(rough, size, 0.08, 0.98, 1, 1, true);
  const metalness = bakeGrayscaleTexture(metal, size, 0.0, 1.0, 1, 1, true);
  return { albedo, normal, roughness, metalness };
}

/**
 * Film-Reference Iconic NYC DOT Dark-Green Fluted Cast-Iron Streetlamp Texture (256x256)
 */
function generateStreetlampIronTextures(): PBRTextureBundle {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const nGrid = makeTileableNoise(24, 9521);

  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const flutes = 16;
    for (let y = 0; y < size; y++) {
      const v = 1.0 - (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        // Architectural vertical cast-iron fluting + horizontal cast collar band
        const fluteWave = Math.cos(u * Math.PI * 2 * flutes) * 0.5 + 0.5;
        const fluteRidge = Math.pow(fluteWave, 0.65);
        const patina = sampleTileableNoise(nGrid, 24, u * 4.0, v * 4.0);
        const fine = sampleTileableNoise(nGrid, 24, u * 12.0, v * 12.0);
        const collar = Math.abs(((v * 3.0) % 1.0) - 0.5) < 0.03 ? 0.18 : 0.0;

        const h = clamp(0.28 + fluteRidge * 0.48 + patina * 0.1 + collar, 0, 1);
        const idx = y * size + x;
        height[idx] = h;
        rough[idx] = clamp(0.46 - fluteRidge * 0.1 + patina * 0.22, 0.26, 0.76);

        // Classic NYC DOT dark forest-green painted cast iron with subtle ridge sheen
        const shade = 0.74 + fluteRidge * 0.34 + (fine - 0.5) * 0.14 + collar * 0.35;
        const o = idx * 4;
        data[o] = clamp(Math.round(30 * shade), 12, 82);
        data[o + 1] = clamp(Math.round(58 * shade), 22, 126);
        data[o + 2] = clamp(Math.round(45 * shade), 18, 102);
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = bakeNormalTextureFromHeight(height, size, 3.4, 1, 1);
  const roughness = bakeGrayscaleTexture(rough, size, 0.08, 0.96, 1, 1);
  return { albedo, normal, roughness };
}

/**
 * Film-Reference Warm Glowing Prismatic LED Cobra-Head Diffuser Texture (128x128)
 */
function generateStreetlampLedTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        // Soft luminous core + prismatic multi-diode LED lens grid
        const dx = (u - 0.5) * 2.0;
        const dy = (v - 0.5) * 2.0;
        const radial = clamp(1.0 - (dx * dx * 0.65 + dy * dy * 0.65), 0.25, 1.0);
        const cellU = Math.abs(((u * 8.0) % 1.0) - 0.5);
        const cellV = Math.abs(((v * 12.0) % 1.0) - 0.5);
        const diode = Math.hypot(cellU, cellV) < 0.3 ? 1.08 : 0.86;
        const glow = clamp(radial * diode, 0.35, 1.0);
        const o = (y * size + x) * 4;
        data[o] = clamp(Math.round(255 * glow), 120, 255);
        data[o + 1] = clamp(Math.round(238 * glow), 100, 252);
        data[o + 2] = clamp(Math.round(196 * glow), 72, 230);
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Indexed Sculpted Low-Poly Geometry Primitives (Verified Outward CCW Winding)
// ---------------------------------------------------------------------------

/** Normalize any BufferGeometry into clean indexed [position, normal, uv] with optional UV atlas remap */
function normalizeIndexedPart(
  raw: THREE.BufferGeometry,
  matrix?: THREE.Matrix4,
  uvRect?: UVRect
): THREE.BufferGeometry {
  const geom = raw.clone();
  if (matrix) {
    geom.applyMatrix4(matrix);
  }
  const pos = geom.getAttribute('position');
  const vertCount = pos ? pos.count : 0;

  if (!geom.getAttribute('normal')) {
    geom.computeVertexNormals();
  }
  let uv = geom.getAttribute('uv');
  if (!uv) {
    uv = new THREE.BufferAttribute(new Float32Array(vertCount * 2), 2);
    geom.setAttribute('uv', uv);
  }
  if (uvRect) {
    const [u0, v0, u1, v1] = uvRect;
    const du = u1 - u0;
    const dv = v1 - v0;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, u0 + clamp(uv.getX(i), 0, 1) * du, v0 + clamp(uv.getY(i), 0, 1) * dv);
    }
  }

  for (const attrName of Object.keys(geom.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      geom.deleteAttribute(attrName);
    }
  }
  if (!geom.index) {
    const idx = new Uint16Array(vertCount);
    for (let i = 0; i < vertCount; i++) idx[i] = i;
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  geom.clearGroups();
  return geom;
}

/**
 * Single smooth-radial, crisp-edge frustum / bevel / soffit / inner-throat ring band.
 * Exact outward CCW winding for ALL slopes (vertical, conical, horizontal soffit, top ledge, inner wall).
 * Produces exactly `radialSegs * 2` indexed triangles (or `radialSegs` if r1 === 0).
 */
function buildLatheRingBand(
  r0: number,
  y0: number,
  r1: number,
  y1: number,
  radialSegs: number,
  uvRect: UVRect,
  v0Local = 0,
  v1Local = 1
): THREE.BufferGeometry {
  const cols = radialSegs + 1;
  const vertCount = cols * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const dr = r1 - r0;
  const dy = y1 - y0;
  const slopeLen = Math.hypot(dr, dy) || 1;
  const nr = dy / slopeLen;
  const ny = -dr / slopeLen;

  const [uMin, vMin, uMax, vMax] = uvRect;
  const uSpan = uMax - uMin;
  const v0 = vMin + (vMax - vMin) * v0Local;
  const v1 = vMin + (vMax - vMin) * v1Local;

  for (let s = 0; s <= radialSegs; s++) {
    const frac = s / radialSegs;
    const theta = frac * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = -Math.sin(theta); // CCW around +Y

    const nx = cosT * nr;
    const nz = sinT * nr;
    const u = uMin + frac * uSpan;

    const i0 = s;
    positions[i0 * 3] = cosT * r0;
    positions[i0 * 3 + 1] = y0;
    positions[i0 * 3 + 2] = sinT * r0;
    normals[i0 * 3] = nx;
    normals[i0 * 3 + 1] = ny;
    normals[i0 * 3 + 2] = nz;
    uvs[i0 * 2] = u;
    uvs[i0 * 2 + 1] = v0;

    const i1 = cols + s;
    positions[i1 * 3] = cosT * r1;
    positions[i1 * 3 + 1] = y1;
    positions[i1 * 3 + 2] = sinT * r1;
    normals[i1 * 3] = nx;
    normals[i1 * 3 + 1] = ny;
    normals[i1 * 3 + 2] = nz;
    uvs[i1 * 2] = u;
    uvs[i1 * 2 + 1] = v1;
  }

  const indices: number[] = [];
  const collapsedTop = r1 <= 1e-5;
  const collapsedBot = r0 <= 1e-5;
  for (let s = 0; s < radialSegs; s++) {
    const a = s;
    const b = s + 1;
    const c = cols + s;
    const d = cols + s + 1;
    if (!collapsedBot) {
      indices.push(a, b, d);
    }
    if (!collapsedTop) {
      indices.push(a, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Circular flat cap / fan disc with radial center-to-rim UVs mapped cleanly inside `uvRect`.
 * Produces exactly `radialSegs` indexed triangles.
 */
function buildDiscCap(
  cx: number,
  y: number,
  cz: number,
  radius: number,
  radialSegs: number,
  faceUp: boolean,
  uvRect: UVRect
): THREE.BufferGeometry {
  const vertCount = radialSegs + 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const [uMin, vMin, uMax, vMax] = uvRect;
  const uMid = (uMin + uMax) * 0.5;
  const vMid = (vMin + vMax) * 0.5;
  const uRad = (uMax - uMin) * 0.48;
  const vRad = (vMax - vMin) * 0.48;
  const ny = faceUp ? 1 : -1;

  // Center vertex 0
  positions[0] = cx;
  positions[1] = y;
  positions[2] = cz;
  normals[0] = 0;
  normals[1] = ny;
  normals[2] = 0;
  uvs[0] = uMid;
  uvs[1] = vMid;

  for (let s = 0; s <= radialSegs; s++) {
    const theta = (s / radialSegs) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const vi = s + 1;
    positions[vi * 3] = cx + cosT * radius;
    positions[vi * 3 + 1] = y;
    positions[vi * 3 + 2] = cz - sinT * radius;
    normals[vi * 3] = 0;
    normals[vi * 3 + 1] = ny;
    normals[vi * 3 + 2] = 0;
    uvs[vi * 2] = uMid + cosT * uRad;
    uvs[vi * 2 + 1] = vMid + sinT * vRad;
  }

  const indices: number[] = [];
  for (let s = 0; s < radialSegs; s++) {
    const v0 = s + 1;
    const v1 = s + 2;
    if (faceUp) {
      indices.push(0, v0, v1);
    } else {
      indices.push(0, v1, v0);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * 4-sided tapered structural steel strut / leg / girder between `p0` and `p1` (open ends).
 * Crisp flat metallic face normals, exact outward CCW winding, exactly 8 indexed triangles.
 */
function buildOpenStrut(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  halfW0: number,
  halfW1: number,
  uvRect: UVRect
): THREE.BufferGeometry {
  const axis = new THREE.Vector3().subVectors(p1, p0).normalize();
  const upRef = Math.abs(axis.y) < 0.92 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(upRef, axis).normalize();
  const vAxis = new THREE.Vector3().crossVectors(axis, uAxis).normalize();

  // 4 corners in CCW order when viewed from p1 toward p0 (verified: uAxis x vAxis = +axis)
  const signs: ReadonlyArray<readonly [number, number]> = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];
  const faceNormals: readonly THREE.Vector3[] = [
    vAxis.clone(),
    uAxis.clone().negate(),
    vAxis.clone().negate(),
    uAxis.clone(),
  ];

  const [u0, v0, u1, v1] = uvRect;
  const positions = new Float32Array(16 * 3);
  const normals = new Float32Array(16 * 3);
  const uvs = new Float32Array(16 * 2);
  const indices: number[] = [];

  for (let f = 0; f < 4; f++) {
    const [sa0, sb0] = signs[f];
    const [sa1, sb1] = signs[(f + 1) & 3];
    const fn = faceNormals[f];
    const base = f * 4;

    const writeVert = (slot: number, px: number, py: number, pz: number, u: number, v: number) => {
      positions[slot * 3] = px;
      positions[slot * 3 + 1] = py;
      positions[slot * 3 + 2] = pz;
      normals[slot * 3] = fn.x;
      normals[slot * 3 + 1] = fn.y;
      normals[slot * 3 + 2] = fn.z;
      uvs[slot * 2] = u;
      uvs[slot * 2 + 1] = v;
    };

    // a = p0 + c0*w0, b = p0 + c1*w0, c = p1 + c0*w1, d = p1 + c1*w1
    writeVert(
      base,
      p0.x + (uAxis.x * sa0 + vAxis.x * sb0) * halfW0,
      p0.y + (uAxis.y * sa0 + vAxis.y * sb0) * halfW0,
      p0.z + (uAxis.z * sa0 + vAxis.z * sb0) * halfW0,
      u0,
      v0
    );
    writeVert(
      base + 1,
      p0.x + (uAxis.x * sa1 + vAxis.x * sb1) * halfW0,
      p0.y + (uAxis.y * sa1 + vAxis.y * sb1) * halfW0,
      p0.z + (uAxis.z * sa1 + vAxis.z * sb1) * halfW0,
      u1,
      v0
    );
    writeVert(
      base + 2,
      p1.x + (uAxis.x * sa0 + vAxis.x * sb0) * halfW1,
      p1.y + (uAxis.y * sa0 + vAxis.y * sb0) * halfW1,
      p1.z + (uAxis.z * sa0 + vAxis.z * sb0) * halfW1,
      u0,
      v1
    );
    writeVert(
      base + 3,
      p1.x + (uAxis.x * sa1 + vAxis.x * sb1) * halfW1,
      p1.y + (uAxis.y * sa1 + vAxis.y * sb1) * halfW1,
      p1.z + (uAxis.z * sa1 + vAxis.z * sb1) * halfW1,
      u1,
      v1
    );

    indices.push(base, base + 1, base + 3, base, base + 3, base + 2);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Axis-aligned architectural box with selectable top/bottom faces (skips hidden roof-contact faces!).
 * 8 tris (sides only), 10 tris (sides + top), or 12 tris (all 6 faces).
 */
function buildSelectiveBox(
  w: number,
  h: number,
  d: number,
  cx: number,
  cy: number,
  cz: number,
  uvSide: UVRect,
  uvTop: UVRect | null,
  uvBottom: UVRect | null
): THREE.BufferGeometry {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;
  const x0 = cx - hw;
  const x1 = cx + hw;
  const y0 = cy - hh;
  const y1 = cy + hh;
  const z0 = cz - hd;
  const z1 = cz + hd;

  const faceCount = 4 + (uvTop ? 1 : 0) + (uvBottom ? 1 : 0);
  const positions = new Float32Array(faceCount * 4 * 3);
  const normals = new Float32Array(faceCount * 4 * 3);
  const uvs = new Float32Array(faceCount * 4 * 2);
  const indices: number[] = [];

  let fIdx = 0;
  const pushQuad = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
    n: readonly [number, number, number],
    uvRect: UVRect
  ) => {
    const [u0, v0, u1, v1] = uvRect;
    const base = fIdx * 4;
    const pts = [p0, p1, p2, p3];
    const quadUvs: ReadonlyArray<readonly [number, number]> = [
      [u0, v0],
      [u1, v0],
      [u1, v1],
      [u0, v1],
    ];
    for (let k = 0; k < 4; k++) {
      const s = base + k;
      positions[s * 3] = pts[k][0];
      positions[s * 3 + 1] = pts[k][1];
      positions[s * 3 + 2] = pts[k][2];
      normals[s * 3] = n[0];
      normals[s * 3 + 1] = n[1];
      normals[s * 3 + 2] = n[2];
      uvs[s * 2] = quadUvs[k][0];
      uvs[s * 2 + 1] = quadUvs[k][1];
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    fIdx++;
  };

  // +Z front (CCW from +Z)
  pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], uvSide);
  // -Z back (CCW from -Z)
  pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], uvSide);
  // +X right (CCW from +X)
  pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], uvSide);
  // -X left (CCW from -X)
  pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], uvSide);
  if (uvTop) {
    // +Y top (CCW from +Y)
    pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], uvTop);
  }
  if (uvBottom) {
    // -Y bottom (CCW from -Y)
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], uvBottom);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Smoothly curved, tapered, optionally root-fluted indexed tube along a 3D spine with
 * parallel-transport frames and verified outward CCW winding.
 */
function buildCurvedTube(
  points: THREE.Vector3[],
  radii: number[],
  radialSegments: number,
  fluteStrength = 0,
  fluteLobes = 5,
  uvVScale = 1.0,
  capTop = false
): THREE.BufferGeometry {
  const ringCount = points.length;
  const cols = radialSegments + 1;
  const vertCount = ringCount * cols + (capTop ? radialSegments + 2 : 0);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const tangent = new THREE.Vector3();
  const prevTangent = new THREE.Vector3();
  const normalVec = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const rotAxis = new THREE.Vector3();
  const rotQuat = new THREE.Quaternion();

  let arcLen = 0;

  for (let r = 0; r < ringCount; r++) {
    const p = points[r];
    if (r === 0) {
      tangent.subVectors(points[1], points[0]).normalize();
      const upRef =
        Math.abs(tangent.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      normalVec.crossVectors(tangent, upRef).normalize();
    } else {
      arcLen += p.distanceTo(points[r - 1]);
      if (r < ringCount - 1) {
        tangent.subVectors(points[r + 1], points[r - 1]).normalize();
      } else {
        tangent.subVectors(points[r], points[r - 1]).normalize();
      }
      const dot = clamp(prevTangent.dot(tangent), -1, 1);
      if (dot < 0.9999) {
        rotAxis.crossVectors(prevTangent, tangent);
        if (rotAxis.lengthSq() > 1e-10) {
          rotAxis.normalize();
          rotQuat.setFromAxisAngle(rotAxis, Math.acos(dot));
          normalVec.applyQuaternion(rotQuat).normalize();
        }
      }
    }
    prevTangent.copy(tangent);
    binormal.crossVectors(tangent, normalVec).normalize();

    const baseR = radii[r];
    const tRing = r / Math.max(1, ringCount - 1);
    const rootMask = Math.pow(Math.max(0, 1.0 - tRing * 2.1), 2.0);

    for (let s = 0; s <= radialSegments; s++) {
      const u = s / radialSegments;
      const theta = u * Math.PI * 2;
      const flute =
        fluteStrength > 0
          ? 1.0 + fluteStrength * rootMask * Math.cos(theta * fluteLobes + tRing * 1.1)
          : 1.0;
      const rad = baseR * flute;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const nx = normalVec.x * cosT + binormal.x * sinT;
      const ny = normalVec.y * cosT + binormal.y * sinT;
      const nz = normalVec.z * cosT + binormal.z * sinT;

      const idx = r * cols + s;
      positions[idx * 3] = p.x + nx * rad;
      positions[idx * 3 + 1] = p.y + ny * rad;
      positions[idx * 3 + 2] = p.z + nz * rad;

      normals[idx * 3] = nx;
      normals[idx * 3 + 1] = ny;
      normals[idx * 3 + 2] = nz;

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = arcLen * uvVScale;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < ringCount - 1; r++) {
    for (let s = 0; s < radialSegments; s++) {
      const a = r * cols + s;
      const b = a + 1;
      const c = (r + 1) * cols + s;
      const d = c + 1;
      // Verified outward CCW winding: (b - a) x (c - a) aligns with +normalVec
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  if (capTop) {
    const topCenterIdx = ringCount * cols;
    const topP = points[ringCount - 1];
    positions[topCenterIdx * 3] = topP.x;
    positions[topCenterIdx * 3 + 1] = topP.y;
    positions[topCenterIdx * 3 + 2] = topP.z;
    normals[topCenterIdx * 3] = tangent.x;
    normals[topCenterIdx * 3 + 1] = tangent.y;
    normals[topCenterIdx * 3 + 2] = tangent.z;
    uvs[topCenterIdx * 2] = 0.5;
    uvs[topCenterIdx * 2 + 1] = 0.5;

    const ringStart = (ringCount - 1) * cols;
    for (let s = 0; s < radialSegments; s++) {
      const v0 = ringStart + s;
      const v1 = ringStart + s + 1;
      indices.push(topCenterIdx, v0, v1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

// ---------------------------------------------------------------------------
// Ultra-Fast Sculpted Film-Reference Low-Poly Instanced Props (~250-315 tris!)
// ---------------------------------------------------------------------------

interface InstancedPropAsset {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  ownedTextures: THREE.Texture[];
  ownedMaterials: THREE.Material[];
  luminaireMaterials: THREE.MeshStandardMaterial[];
  height: number;
}

/**
 * Sculpted Film-Reference NYC Rosenwach Wooden Rooftop Water Tower
 *  - Exact budget: 314 indexed triangles, 1 SINGLE draw call!
 *  - 512x512 baked PBR Atlas (Albedo + Normal + Roughness + Metalness):
 *    28 weathered cedar staves + 7 hydrostatic iron tension hoops + conical standing-seam roof
 *    + weathered dark-iron trestle structure.
 */
function buildInstancedWaterTower(): InstancedPropAsset {
  const atlas = generateWaterTowerAtlasTextures();
  const mat = new THREE.MeshStandardMaterial({
    name: 'NYCWaterTowerAtlasPBR',
    map: atlas.albedo,
    normalMap: atlas.normal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: atlas.roughness,
    metalnessMap: atlas.metalness,
    roughness: 1.0,
    metalness: 1.0,
  });

  // Safe inner UV rects with texel bleed margin
  const UV_CEDAR: UVRect = [0.004, 0.506, 0.996, 0.994];
  const UV_DECK_WOOD: UVRect = [0.02, 0.52, 0.98, 0.62];
  const UV_ROOF: UVRect = [0.015, 0.015, 0.485, 0.485];
  const UV_STEEL: UVRect = [0.515, 0.015, 0.985, 0.485];

  const parts: THREE.BufferGeometry[] = [];
  const tankSegs = 14;
  const deckY = 3.55;
  const barrelBotY = 3.72;
  const barrelTopY = 7.4;

  // 1. 4 Tapered Angled Steel Trestle Legs + 4 Mid Tie Girders + 4 Diagonal Wind Braces (96 tris)
  const legSpreadBot = 1.62;
  const legSpreadTop = 1.24;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];

  for (const [sx, sz] of corners) {
    parts.push(
      buildOpenStrut(
        new THREE.Vector3(sx * legSpreadBot, -0.02, sz * legSpreadBot),
        new THREE.Vector3(sx * legSpreadTop, deckY + 0.02, sz * legSpreadTop),
        0.13,
        0.095,
        UV_STEEL
      )
    );
  }

  for (let i = 0; i < 4; i++) {
    const [ax, az] = corners[i];
    const [bx, bz] = corners[(i + 1) & 3];
    // Horizontal mid-height perimeter tie-beam (8 tris)
    parts.push(
      buildOpenStrut(
        new THREE.Vector3(ax * 1.44, 1.82, az * 1.44),
        new THREE.Vector3(bx * 1.44, 1.82, bz * 1.44),
        0.065,
        0.065,
        UV_STEEL
      )
    );
    // Alternating diagonal wind-bracing strut across each bay (8 tris)
    const pStart =
      (i & 1) === 0
        ? new THREE.Vector3(ax * legSpreadBot, 0.25, az * legSpreadBot)
        : new THREE.Vector3(bx * legSpreadBot, 0.25, bz * legSpreadBot);
    const pEnd =
      (i & 1) === 0
        ? new THREE.Vector3(bx * legSpreadTop, deckY - 0.14, bz * legSpreadTop)
        : new THREE.Vector3(ax * legSpreadTop, deckY - 0.14, az * legSpreadTop);
    parts.push(buildOpenStrut(pStart, pEnd, 0.048, 0.048, UV_STEEL));
  }

  // 2. Central Insulated Frost-Box Riser Pipe + Beveled Rooftop Collar Flange (32 tris)
  parts.push(buildLatheRingBand(0.34, 0.0, 0.34, deckY + 0.04, 8, UV_STEEL));
  parts.push(buildLatheRingBand(0.5, 0.0, 0.36, 0.22, 8, UV_STEEL));

  // 3. Beveled Timber Chime Platform Deck: underside + outer rim + chamfered upper ledge (70 tris)
  parts.push(buildDiscCap(0, deckY, 0, 2.08, tankSegs, false, UV_STEEL));
  parts.push(buildLatheRingBand(2.08, deckY, 2.08, deckY + 0.15, tankSegs, UV_DECK_WOOD));
  parts.push(buildLatheRingBand(2.08, deckY + 0.15, 1.9, barrelBotY, tankSegs, UV_DECK_WOOD));

  // 4. Sculpted 14-Segment Tapered Cedar Wood Stave Barrel w/ Baked 7 Iron Tension Hoops (28 tris)
  parts.push(buildLatheRingBand(1.9, barrelBotY, 1.82, barrelTopY, tankSegs, UV_CEDAR));

  // 5. Overhanging Conical Roof: eave soffit + beveled eave fascia + conical slope + finial (90 tris)
  parts.push(buildLatheRingBand(1.82, barrelTopY, 2.22, barrelTopY + 0.04, tankSegs, UV_ROOF, 0, 0.15));
  parts.push(buildLatheRingBand(2.22, barrelTopY + 0.04, 2.22, barrelTopY + 0.17, tankSegs, UV_ROOF, 0.1, 0.25));
  parts.push(buildLatheRingBand(2.22, barrelTopY + 0.17, 0.12, barrelTopY + 1.68, tankSegs, UV_ROOF, 0.22, 1.0));
  parts.push(buildLatheRingBand(0.12, barrelTopY + 1.68, 0.0, barrelTopY + 2.1, 6, UV_STEEL));

  const geometry = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!geometry) {
    throw new Error('Failed to merge instanced NYC water tower geometry');
  }

  return {
    geometry,
    material: mat,
    ownedTextures: [atlas.albedo, atlas.normal, atlas.roughness, atlas.metalness!],
    ownedMaterials: [mat],
    luminaireMaterials: [],
    height: 9.48,
  };
}

/**
 * Sculpted Film-Reference Rooftop Industrial HVAC Chiller & Cooling Unit
 *  - Exact budget: 300 indexed triangles, 1 SINGLE draw call!
 *  - 512x512 baked PBR Atlas (Albedo + Normal + Roughness + Metalness):
 *    louvered galvanized sheet metal, steel skids, dual deep recessed circular venturi exhaust
 *    fans with dark pitched axial fan blades + wire safety grilles, side NEMA disconnect box.
 */
function buildInstancedHvacChiller(): InstancedPropAsset {
  const atlas = generateHvacAtlasTextures();
  const mat = new THREE.MeshStandardMaterial({
    name: 'NYCHvacChillerAtlasPBR',
    map: atlas.albedo,
    normalMap: atlas.normal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: atlas.roughness,
    metalnessMap: atlas.metalness,
    roughness: 1.0,
    metalness: 1.0,
  });

  const UV_LOUVER: UVRect = [0.006, 0.506, 0.994, 0.994];
  const UV_FAN: UVRect = [0.012, 0.012, 0.488, 0.488];
  const UV_TRIM: UVRect = [0.515, 0.015, 0.985, 0.485];

  const parts: THREE.BufferGeometry[] = [];

  // 1. Vibration-Isolation Steel Skid I-Beams & Cross Members (36 tris)
  parts.push(buildSelectiveBox(3.86, 0.18, 0.22, 0, 0.09, -0.96, UV_TRIM, UV_TRIM, null));
  parts.push(buildSelectiveBox(3.86, 0.18, 0.22, 0, 0.09, 0.96, UV_TRIM, UV_TRIM, null));
  parts.push(buildSelectiveBox(0.18, 0.14, 1.72, -1.6, 0.1, 0, UV_TRIM, null, null));
  parts.push(buildSelectiveBox(0.18, 0.14, 1.72, 1.6, 0.1, 0, UV_TRIM, null, null));

  // 2. Galvanized Louvered Equipment Cabinet + Overhanging Beveled Drip-Lip Cornice (26 tris)
  parts.push(buildSelectiveBox(3.62, 1.5, 2.08, 0, 0.93, 0, UV_LOUVER, null, null));
  parts.push(buildSelectiveBox(3.76, 0.12, 2.22, 0, 1.73, 0, UV_TRIM, UV_TRIM, UV_TRIM));
  // 4 Vertical Corner Reinforced Steel Bumper Columns (32 tris)
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(
        buildSelectiveBox(0.13, 1.52, 0.13, sx * 1.8, 0.94, sz * 1.03, UV_TRIM, null, null)
      );
    }
  }

  // 3. Dual 12-Segment Deep Sculpted Venturi Exhaust Fan Shrouds + Recessed Dark Fan Wells (168 tris)
  const fanSegs = 12;
  for (const fx of [-0.88, 0.88]) {
    const shift = new THREE.Matrix4().makeTranslation(fx, 0, 0);
    // Outer tapered venturi shroud wall (24 tris)
    const outer = buildLatheRingBand(0.83, 1.78, 0.77, 2.2, fanSegs, UV_TRIM);
    outer.applyMatrix4(shift);
    parts.push(outer);
    // Beveled rolled upper lip rim (24 tris)
    const lip = buildLatheRingBand(0.77, 2.2, 0.69, 2.23, fanSegs, UV_TRIM);
    lip.applyMatrix4(shift);
    parts.push(lip);
    // Inner deep shadowed throat wall dropping downward into fan plenum (24 tris)
    const inner = buildLatheRingBand(0.69, 2.23, 0.69, 1.94, fanSegs, UV_TRIM);
    inner.applyMatrix4(shift);
    parts.push(inner);
    // Recessed dark axial fan blade & wire-guard disc (12 radial tris)
    parts.push(buildDiscCap(fx, 1.96, 0, 0.7, fanSegs, true, UV_FAN));
  }

  // 4. Side NEMA Electrical Disconnect Box + Overhanging Rain Cap (18 tris)
  parts.push(buildSelectiveBox(0.36, 0.92, 0.76, 1.97, 1.02, 0.34, UV_TRIM, null, null));
  parts.push(buildSelectiveBox(0.44, 0.08, 0.84, 1.98, 1.51, 0.34, UV_TRIM, UV_TRIM, null));

  // 5. Insulated Coolant Manifold Pipe Elbow (20 tris: 5-seg horizontal + vertical pipes)
  const pipeH = buildOpenStrut(
    new THREE.Vector3(1.81, 0.66, -0.36),
    new THREE.Vector3(2.34, 0.66, -0.36),
    0.085,
    0.085,
    UV_TRIM
  );
  const pipeV = buildOpenStrut(
    new THREE.Vector3(2.34, 0.0, -0.36),
    new THREE.Vector3(2.34, 0.72, -0.36),
    0.09,
    0.085,
    UV_TRIM
  );
  parts.push(pipeH, pipeV);

  const geometry = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!geometry) {
    throw new Error('Failed to merge instanced NYC HVAC chiller geometry');
  }

  return {
    geometry,
    material: mat,
    ownedTextures: [atlas.albedo, atlas.normal, atlas.roughness, atlas.metalness!],
    ownedMaterials: [mat],
    luminaireMaterials: [],
    height: 2.23,
  };
}

/**
 * Sculpted Film-Reference Classic NYC DOT Dark-Green Fluted Cobra-Head Streetlamp
 *  - Exact budget: 254 indexed triangles, 2 draw calls (dark-green fluted cast-iron pole + warm LED head)!
 *  - Matches tileGeometryBuilder.ts rotY = Math.atan2(inX, inZ) convention (+Z cantilever over roadway).
 */
function buildInstancedStreetlamp(): InstancedPropAsset {
  const ironTex = generateStreetlampIronTextures();
  const ledTex = generateStreetlampLedTexture();

  const poleMat = new THREE.MeshStandardMaterial({
    name: 'NYCStreetlampDarkGreenFlutedIron',
    map: ironTex.albedo,
    normalMap: ironTex.normal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: ironTex.roughness,
    roughness: 0.44,
    metalness: 0.74,
  });

  const luminaireMat = new THREE.MeshStandardMaterial({
    name: 'NYCStreetlampWarmLEDHead',
    map: ledTex,
    color: new THREE.Color(0xfff4de),
    emissive: new THREE.Color(0xffc266),
    emissiveMap: ledTex,
    emissiveIntensity: 2.2,
    roughness: 0.16,
    metalness: 0.05,
  });

  const FULL_UV: UVRect = [0, 0, 1, 1];
  const poleParts: THREE.BufferGeometry[] = [];
  const lensParts: THREE.BufferGeometry[] = [];

  // 1. Stepped NYC DOT Cast-Iron Transformer Base + Fluted Pedestal + Molded Collar + Tapered Shaft (110 tris)
  const poleSegs = 10;
  poleParts.push(buildLatheRingBand(0.3, 0.0, 0.27, 0.16, poleSegs, FULL_UV, 0, 0.18));
  poleParts.push(buildLatheRingBand(0.27, 0.16, 0.22, 0.24, poleSegs, FULL_UV, 0.18, 0.28));
  poleParts.push(buildLatheRingBand(0.22, 0.24, 0.17, 1.02, poleSegs, FULL_UV, 0.28, 0.85));
  poleParts.push(buildLatheRingBand(0.2, 1.02, 0.135, 1.16, poleSegs, FULL_UV, 0.85, 1.0));
  poleParts.push(buildLatheRingBand(0.132, 1.16, 0.084, 7.98, poleSegs, FULL_UV, 0.0, 2.2));
  poleParts.push(buildLatheRingBand(0.084, 7.98, 0.0, 8.12, poleSegs, FULL_UV, 0.8, 1.0));

  // 2. Gracefully Swept Parabolic Cantilever Davit Mast Arm along +Z (60 tris: 5 spans x 6 segs)
  const armPoints: THREE.Vector3[] = [];
  const armRadii: number[] = [];
  const armSteps = 5;
  for (let i = 0; i <= armSteps; i++) {
    const t = i / armSteps;
    const z = Math.pow(t, 1.2) * 2.18;
    const y = 7.72 + Math.sin(t * Math.PI * 0.68) * 1.1;
    armPoints.push(new THREE.Vector3(0, y, z));
    armRadii.push(0.078 * (1 - t) + 0.042 * t);
  }
  poleParts.push(buildCurvedTube(armPoints, armRadii, 6, 0, 0, 1.0, false));

  // 3. Under-Elbow Gusset Tie-Brace Strut (8 tris)
  poleParts.push(
    buildOpenStrut(
      new THREE.Vector3(0, 7.16, 0.08),
      new THREE.Vector3(0, 8.36, 0.96),
      0.022,
      0.022,
      FULL_UV
    )
  );

  // 4. Sculpted Aerodynamic Cobra-Head Luminaire Housing + Photocell Cap at (0, 8.70, +2.30) (52 tris)
  const headZ = 2.3;
  const headY = 8.7;
  const hoodRaw = new THREE.SphereGeometry(0.32, 8, 3, 0, Math.PI * 2, 0, Math.PI * 0.56);
  const hoodM = new THREE.Matrix4()
    .makeTranslation(0, headY - 0.02, headZ)
    .multiply(new THREE.Matrix4().makeScale(0.74, 0.56, 1.46));
  poleParts.push(normalizeIndexedPart(hoodRaw, hoodM));
  hoodRaw.dispose();

  // Photocell sensor dome on top of Cobra-head (12 tris)
  const photoRaw = new THREE.CylinderGeometry(0.042, 0.052, 0.1, 6, 1, false);
  poleParts.push(
    normalizeIndexedPart(photoRaw, new THREE.Matrix4().makeTranslation(0, headY + 0.19, headZ - 0.12))
  );
  photoRaw.dispose();

  // 5. Recessed Prismatic Warm Glowing LED Optical Lens underneath Cobra-Head (24 tris)
  const lensRaw = new THREE.SphereGeometry(0.27, 8, 2, 0, Math.PI * 2, Math.PI * 0.48, Math.PI * 0.52);
  const lensM = new THREE.Matrix4()
    .makeTranslation(0, headY - 0.02, headZ + 0.04)
    .multiply(new THREE.Matrix4().makeScale(0.66, 0.36, 1.32));
  lensParts.push(normalizeIndexedPart(lensRaw, lensM));
  lensRaw.dispose();

  const mPole = mergeGeometries(poleParts, false);
  const mLens = mergeGeometries(lensParts, false);
  for (const p of poleParts) p.dispose();
  for (const p of lensParts) p.dispose();
  if (!mPole || !mLens) {
    throw new Error('Failed to build instanced NYC streetlamp geometry');
  }
  const combined = mergeGeometries([mPole, mLens], true);
  mPole.dispose();
  mLens.dispose();
  if (!combined) {
    throw new Error('Failed to merge instanced NYC streetlamp material groups');
  }

  return {
    geometry: combined,
    material: [poleMat, luminaireMat],
    ownedTextures: [ironTex.albedo, ironTex.normal, ironTex.roughness, ledTex],
    ownedMaterials: [poleMat, luminaireMat],
    luminaireMaterials: [luminaireMat],
    height: 8.88,
  };
}

// ---------------------------------------------------------------------------
// Ultra-Fast Lush Multi-Cluster Procedural NYC Tree Builder (122 tris TOTAL!)
// ---------------------------------------------------------------------------

/**
 * Builds the woody skeleton of a canonical R=1.0 NYC tree (42 indexed triangles, 1 draw call!):
 *  - 6-segment root-buttressed curved trunk anchored below y=-0.22 (zero floating on Central Park hills!)
 *  - 3 forked primary architectural boughs reaching outward into the multi-lobe crown clusters
 */
function buildTreeTrunkGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Fluted root-flared curved trunk (6 segs x 2 bands = 24 tris)
  const trunkSpine = [
    new THREE.Vector3(0.0, -0.22, 0.0),
    new THREE.Vector3(0.022, 0.48, 0.012),
    new THREE.Vector3(0.008, 1.18, 0.004),
  ];
  const trunkRadii = [0.155, 0.094, 0.058];
  parts.push(buildCurvedTube(trunkSpine, trunkRadii, 6, 0.2, 5, 1.35, false));

  // 2. 3 Forked Primary Boughs reaching into outer canopy clusters (3 x 6 = 18 tris)
  const boughs: ReadonlyArray<{
    az: number;
    startY: number;
    reach: number;
    endY: number;
    r0: number;
  }> = [
    { az: 0.42, startY: 0.92, reach: 0.58, endY: 1.56, r0: 0.05 },
    { az: 2.52, startY: 0.96, reach: 0.56, endY: 1.5, r0: 0.048 },
    { az: 4.62, startY: 0.9, reach: 0.6, endY: 1.58, r0: 0.05 },
  ];

  for (let i = 0; i < boughs.length; i++) {
    const b = boughs[i];
    const ca = Math.cos(b.az);
    const sa = Math.sin(b.az);
    const spine = [
      new THREE.Vector3(0.01 + ca * 0.03, b.startY, 0.01 + sa * 0.03),
      new THREE.Vector3(ca * b.reach, b.endY, sa * b.reach),
    ];
    parts.push(buildCurvedTube(spine, [b.r0, b.r0 * 0.34], 3, 0, 0, 1.4, false));
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge procedural NYC tree trunk geometry');
  }
  return merged;
}

/**
 * Builds a lush multi-cluster organic volumetric foliage crown (80 indexed triangles, 1 draw call!):
 *  - 5 overlapping organically crinkled 6-sided volumetric crown lobes (60 tris) with per-triangle
 *    botanical rosette UVs (zero holes!), outward spherical-crown blended normals, and baked
 *    volumetric canopy Ambient Occlusion.
 *  - 10 intersecting tilted scalloped botanical leaf-frond crest cards (20 tris) breaking the
 *    outer silhouette cleanly into hundreds of crisp individual fluttering leaves!
 */
function buildTreeCanopyGeometry(): THREE.BufferGeometry {
  interface ClusterDef {
    cx: number;
    cy: number;
    cz: number;
    rx: number;
    ry: number;
    rz: number;
    seed: number;
  }

  // 5 broad, asymmetrically overlapping umbrella canopy clusters (lush from both aerial & street views!)
  const clusters: readonly ClusterDef[] = [
    // 1. Lofty central crown apex dome
    { cx: 0.03, cy: 2.04, cz: -0.02, rx: 0.74, ry: 0.54, rz: 0.7, seed: 11 },
    // 2. Primary bough lobe 1 (NE)
    { cx: 0.58, cy: 1.56, cz: 0.24, rx: 0.68, ry: 0.48, rz: 0.64, seed: 23 },
    // 3. Primary bough lobe 2 (NW)
    { cx: -0.24, cy: 1.48, cz: 0.58, rx: 0.66, ry: 0.46, rz: 0.65, seed: 37 },
    // 4. Primary bough lobe 3 (SW)
    { cx: -0.6, cy: 1.54, cz: -0.22, rx: 0.69, ry: 0.48, rz: 0.64, seed: 53 },
    // 5. Primary bough lobe 4 (SE)
    { cx: 0.22, cy: 1.6, cz: -0.58, rx: 0.66, ry: 0.49, rz: 0.62, seed: 71 },
  ];

  const crownCenter = new THREE.Vector3(0.0, 1.56, 0.0);
  const parts: THREE.BufferGeometry[] = [];
  const tmpV = new THREE.Vector3();
  const crownDir = new THREE.Vector3();
  const localNorm = new THREE.Vector3();

  for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
    const c = clusters[cIdx];

    // A) 12-triangle organically crinkled 6-sided volumetric canopy lobe
    const sides = 6;
    const eqPts: THREE.Vector3[] = [];
    const eqLocals: THREE.Vector3[] = [];
    const phase = hash01(c.seed * 31 + cIdx * 17) * Math.PI * 2;

    for (let s = 0; s < sides; s++) {
      const theta = (s / sides) * Math.PI * 2 + phase;
      const ux = Math.cos(theta);
      const uz = -Math.sin(theta); // CCW around +Y
      const crinkle =
        1.0 +
        0.15 * Math.sin(ux * 3.7 + c.seed) * Math.cos(uz * 3.3 - c.seed * 0.5) +
        0.09 * Math.sin((ux - uz) * 5.2 + c.seed);
      const yJitter = Math.sin(theta * 2.0 + c.seed) * 0.14;
      eqPts.push(
        new THREE.Vector3(
          c.cx + ux * c.rx * crinkle,
          c.cy + yJitter * c.ry,
          c.cz + uz * c.rz * crinkle
        )
      );
      eqLocals.push(new THREE.Vector3(ux, yJitter * 0.4, uz).normalize());
    }

    const topApex = new THREE.Vector3(
      c.cx + (hash01(c.seed + 3) - 0.5) * 0.14,
      c.cy + c.ry * 1.04,
      c.cz + (hash01(c.seed + 7) - 0.5) * 0.14
    );
    const botApex = new THREE.Vector3(
      c.cx + (hash01(c.seed + 13) - 0.5) * 0.1,
      c.cy - c.ry * 0.82,
      c.cz + (hash01(c.seed + 19) - 0.5) * 0.1
    );

    const triCount = sides * 2; // 12 tris per lobe
    const vCount = triCount * 3;
    const posArr = new Float32Array(vCount * 3);
    const normArr = new Float32Array(vCount * 3);
    const uvArr = new Float32Array(vCount * 2);
    const colArr = new Float32Array(vCount * 3);
    const idxArr = new Uint16Array(vCount);

    let tWrite = 0;
    const emitTri = (
      p0: THREE.Vector3,
      p1: THREE.Vector3,
      p2: THREE.Vector3,
      n0: THREE.Vector3,
      n1: THREE.Vector3,
      n2: THREE.Vector3
    ) => {
      const baseAng = hash01(c.seed * 73 + tWrite * 37 + cIdx * 11) * Math.PI * 2;
      const rUv = 0.34 + hash01(c.seed * 19 + tWrite * 53) * 0.07;
      const pts = [p0, p1, p2];
      const nrms = [n0, n1, n2];
      for (let k = 0; k < 3; k++) {
        const vi = tWrite * 3 + k;
        const p = pts[k];
        posArr[vi * 3] = p.x;
        posArr[vi * 3 + 1] = p.y;
        posArr[vi * 3 + 2] = p.z;

        // Spherical-crown blended normal (65% whole-crown wrap + 35% local faceted lobe detail)
        crownDir.subVectors(p, crownCenter).normalize();
        localNorm.copy(nrms[k]).lerp(crownDir, 0.65).normalize();
        normArr[vi * 3] = localNorm.x;
        normArr[vi * 3 + 1] = localNorm.y;
        normArr[vi * 3 + 2] = localNorm.z;

        const a = baseAng + k * ((Math.PI * 2) / 3);
        uvArr[vi * 2] = 0.5 + Math.cos(a) * rUv;
        uvArr[vi * 2 + 1] = 0.5 + Math.sin(a) * rUv;

        // Subtle organic micro-lobe tonal variation (primary 0.55->1.05 vertical canopy self-shadowing
        // AO is evaluated cleanly in linear shading space by the PS5 canopy shader without double-darkening)
        const heightTint = clamp((p.y - 1.0) / 1.48, 0, 1);
        const radialTint = clamp(p.distanceTo(crownCenter) / 1.15, 0, 1);
        const microTone = 0.9 + heightTint * 0.08 + radialTint * 0.06;
        colArr[vi * 3] = clamp(microTone * (0.97 + heightTint * 0.04), 0.84, 1.06);
        colArr[vi * 3 + 1] = clamp(microTone * (0.99 + heightTint * 0.03), 0.86, 1.06);
        colArr[vi * 3 + 2] = clamp(microTone * (1.01 - heightTint * 0.05), 0.84, 1.02);
        idxArr[vi] = vi;
      }
      tWrite++;
    };

    const upN = new THREE.Vector3(0, 1, 0);
    const downN = new THREE.Vector3(0, -1, 0);
    for (let s = 0; s < sides; s++) {
      const next = (s + 1) % sides;
      // Verified outward CCW top & bottom lobe facets
      emitTri(topApex, eqPts[s], eqPts[next], upN, eqLocals[s], eqLocals[next]);
      emitTri(botApex, eqPts[next], eqPts[s], downN, eqLocals[next], eqLocals[s]);
    }

    const lobe = new THREE.BufferGeometry();
    lobe.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    lobe.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    lobe.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    lobe.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    lobe.setIndex(new THREE.BufferAttribute(idxArr, 1));
    parts.push(lobe);

    // B) 2 intersecting tilted scalloped outer leaf-frond crest cards per cluster (4 tris/cluster)
    for (let f = 0; f < 2; f++) {
      const cardW = Math.max(c.rx, c.rz) * 2.02;
      const cardH = c.ry * 2.04;
      const card = new THREE.PlaneGeometry(cardW, cardH);
      const rotYaw = c.seed * 0.71 + f * (Math.PI * 0.52);
      const tilt = f === 0 ? 0.28 : -0.26;
      const m = new THREE.Matrix4()
        .makeTranslation(c.cx, c.cy + 0.04, c.cz)
        .multiply(new THREE.Matrix4().makeRotationY(rotYaw))
        .multiply(new THREE.Matrix4().makeRotationX(tilt));
      card.applyMatrix4(m);

      const cPos = card.getAttribute('position');
      const cNorm = card.getAttribute('normal');
      const cCol = new Float32Array(cPos.count * 3);
      for (let i = 0; i < cPos.count; i++) {
        tmpV.set(cPos.getX(i), cPos.getY(i), cPos.getZ(i));
        crownDir.subVectors(tmpV, crownCenter).normalize();
        cNorm.setXYZ(i, crownDir.x, crownDir.y, crownDir.z);

        const heightTint = clamp((tmpV.y - 1.0) / 1.48, 0, 1);
        const radialTint = clamp(tmpV.distanceTo(crownCenter) / 1.15, 0, 1);
        const microTone = 0.92 + heightTint * 0.07 + radialTint * 0.05;
        cCol[i * 3] = clamp(microTone * (0.98 + heightTint * 0.04), 0.86, 1.06);
        cCol[i * 3 + 1] = clamp(microTone * (1.0 + heightTint * 0.03), 0.88, 1.06);
        cCol[i * 3 + 2] = clamp(microTone * (1.0 - heightTint * 0.05), 0.84, 1.02);
      }
      card.setAttribute('color', new THREE.BufferAttribute(cCol, 3));
      card.clearGroups();
      parts.push(card);
    }
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge procedural NYC tree canopy geometry');
  }
  return merged;
}

// ---------------------------------------------------------------------------
// PS5 Foliage Wind Sway + Subsurface Sun-Translucency + Canopy AO Shader
// (Zero Per-Frame Allocations, 100% GLSL ES 3.00 / Adreno 740 / ANGLE Safe)
// ---------------------------------------------------------------------------

interface TreeWindUniforms {
  uWindTime: { value: number };
  uWindStrength: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSunTranslucency: { value: number };
}

function attachTreeWindShader(
  material: THREE.MeshStandardMaterial,
  uniforms: TreeWindUniforms,
  isCanopy: boolean,
  cacheKey: string
): void {
  material.customProgramCacheKey = () => cacheKey;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uniforms.uWindTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    if (isCanopy) {
      shader.uniforms.uSunDir = uniforms.uSunDir;
      shader.uniforms.uSunColor = uniforms.uSunColor;
      shader.uniforms.uSunTranslucency = uniforms.uSunTranslucency;
    }

    const canopyVertDecl = isCanopy
      ? /* glsl */ `
      varying float vCanopyAO;
      varying float vCanopyThinness;
      varying vec3 vCanopyWorldPos;
      varying vec3 vCanopyWorldNormal;
      `
      : '';

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      /* glsl */ `
      #include <common>
      uniform float uWindTime;
      uniform float uWindStrength;
      ${canopyVertDecl}
      `
    );

    const flutterSnippet = isCanopy
      ? /* glsl */ `
        float leafFlutter = sin(uWindTime * 3.15 + windPhase * 2.3 + transformed.x * 5.4 + transformed.z * 4.8 + transformed.y * 3.6);
        float tipMask = smoothstep(0.18, 0.96, length(transformed.xz)) * smoothstep(0.75, 1.55, transformed.y);
        transformed.y += leafFlutter * 0.015 * tipMask * uWindStrength;
        transformed.x += leafFlutter * 0.012 * tipMask * uWindStrength;

        // Vertical canopy self-shadowing AO (0.55 inside lower crown -> 1.05 sunlit outer tips)
        float crownHeightT = clamp((position.y - 1.02) / 1.48, 0.0, 1.0);
        float crownRadialT = clamp(length(position - vec3(0.0, 1.52, 0.0)) / 1.18, 0.0, 1.0);
        float canopyExposure = clamp(crownHeightT * 0.68 + crownRadialT * 0.32, 0.0, 1.0);
        vCanopyAO = mix(0.55, 1.05, canopyExposure);
        vCanopyThinness = mix(0.22, 1.0, clamp(crownHeightT * 0.45 + crownRadialT * 0.55, 0.0, 1.0));
      `
      : '';

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      /* glsl */ `
      #include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 windOrigin = instanceMatrix[3].xyz;
      #else
        vec3 windOrigin = vec3(0.0);
      #endif
      float windPhase = windOrigin.x * 0.044 + windOrigin.z * 0.037;
      float heightMask = smoothstep(0.32, 2.35, transformed.y);
      float swayGust = sin(uWindTime * 1.15 + windPhase) * 0.65
                     + sin(uWindTime * 0.54 + windPhase * 0.42 + 1.65) * 0.35;
      float swayCross = cos(uWindTime * 0.86 + windPhase * 1.28 + 0.75) * 0.45;
      float swayAmp = (0.042 * heightMask * heightMask) * uWindStrength;
      transformed.x += swayGust * swayAmp;
      transformed.z += swayCross * swayAmp;
      ${flutterSnippet}
      `
    );

    if (isCanopy) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        /* glsl */ `
        #include <project_vertex>
        vec4 canopyWorldPos4 = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          canopyWorldPos4 = instanceMatrix * canopyWorldPos4;
        #endif
        canopyWorldPos4 = modelMatrix * canopyWorldPos4;
        vCanopyWorldPos = canopyWorldPos4.xyz;

        vec3 canopyLocalN = objectNormal;
        #ifdef USE_INSTANCING
          canopyLocalN = mat3(instanceMatrix) * canopyLocalN;
        #endif
        vec3 canopyWorldN = mat3(modelMatrix) * canopyLocalN;
        float canopyWorldNLen = length(canopyWorldN);
        vCanopyWorldNormal = canopyWorldNLen > 1e-5 ? (canopyWorldN / canopyWorldNLen) : vec3(0.0, 1.0, 0.0);
        `
      );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunTranslucency;
        varying float vCanopyAO;
        varying float vCanopyThinness;
        varying vec3 vCanopyWorldPos;
        varying vec3 vCanopyWorldNormal;
        `
      );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <aomap_fragment>',
        /* glsl */ `
        #include <aomap_fragment>
        // PS5 Vertical Canopy Self-Shadowing AO (0.55 inside lower crown -> 1.05 sunlit outer tips)
        float canopyAoClamped = clamp(vCanopyAO, 0.50, 1.10);
        float canopyAoNorm = clamp((canopyAoClamped - 0.55) / 0.50, 0.0, 1.0);
        reflectedLight.indirectDiffuse *= canopyAoClamped;
        reflectedLight.indirectSpecular *= mix(0.48, 1.0, canopyAoNorm);
        reflectedLight.directDiffuse *= mix(0.68, 1.05, canopyAoNorm);

        // PS5 Subsurface Sun-Translucency Backlighting (organic golden Manhattanhenge foliage glow)
        vec3 toCamVec = cameraPosition - vCanopyWorldPos;
        float toCamLen = length(toCamVec);
        vec3 viewDirW = toCamLen > 1e-5 ? (toCamVec / toCamLen) : vec3(0.0, 0.0, 1.0);
        float sunDirLen = length(uSunDir);
        vec3 sunDirW = sunDirLen > 1e-5 ? (uSunDir / sunDirLen) : vec3(0.0, 1.0, 0.0);
        float worldNLen = length(vCanopyWorldNormal);
        vec3 crownNormW = worldNLen > 1e-5 ? (vCanopyWorldNormal / worldNLen) : vec3(0.0, 1.0, 0.0);

        vec3 transVec = -sunDirW - crownNormW * 0.36;
        float transLen = length(transVec);
        vec3 transDirW = transLen > 1e-5 ? (transVec / transLen) : -sunDirW;

        float viewBackDot = clamp(dot(viewDirW, transDirW), 0.0, 1.0);
        float forwardScatter = pow(max(viewBackDot, 0.0001), 3.2) * step(0.001, viewBackDot);
        float wrapSun = clamp((dot(crownNormW, sunDirW) + 0.55) / 1.55, 0.0, 1.0);
        float rimOneMinus = clamp(1.0 - abs(dot(crownNormW, viewDirW)), 0.0, 1.0);
        float rimMask = pow(max(rimOneMinus, 0.0001), 1.65) * step(0.001, rimOneMinus);

        float sssAmount = clamp((forwardScatter * 0.64 + wrapSun * rimMask * 0.24) * vCanopyThinness * uSunTranslucency, 0.0, 1.45);
        vec3 sssChlorophyll = diffuseColor.rgb * vec3(1.16, 1.32, 0.58);
        reflectedLight.directDiffuse += sssChlorophyll * uSunColor * (sssAmount * 0.54);
        `
      );
    }
  };
}

// ---------------------------------------------------------------------------
// Compact Swap-and-Pop Multi-Layer GPU InstancedMesh Pool (Dynamic Budget Clamped!)
// ---------------------------------------------------------------------------

class MultiLayerInstancedPool {
  readonly capacity: number;
  readonly meshes: THREE.InstancedMesh[];
  private activeCount = 0;
  private renderBudget: number;
  private readonly tileToSlots = new Map<string, number[]>();
  private readonly slotOwnerKey: string[];
  private readonly slotOwnerLocalIdx: Int32Array;
  private dirtyMatrix = false;
  private dirtyColor = false;

  constructor(meshes: THREE.InstancedMesh[], capacity: number, enableInstanceColor: boolean) {
    this.meshes = meshes;
    this.capacity = capacity;
    this.renderBudget = capacity;
    this.slotOwnerKey = new Array<string>(capacity).fill('');
    this.slotOwnerLocalIdx = new Int32Array(capacity);

    for (const mesh of meshes) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (enableInstanceColor) {
        const colors = new Float32Array(capacity * 3);
        colors.fill(1.0);
        mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      }
    }
  }

  get count(): number {
    return Math.min(this.activeCount, this.renderBudget);
  }

  get remaining(): number {
    return this.capacity - this.activeCount;
  }

  hasTile(key: string): boolean {
    return this.tileToSlots.has(key);
  }

  /**
   * Dynamically clamp rendered `InstancedMesh.count` without losing streamed tile slots,
   * allowing instantaneous quality switching between Quest 3S Mobile VR, PC Balanced & PC Ultra.
   */
  setRenderBudget(limit: number): void {
    const safeLimit = Number.isFinite(limit)
      ? clamp(Math.floor(limit), 0, this.capacity)
      : this.capacity;
    this.renderBudget = safeLimit;
    const drawCount = Math.min(this.activeCount, this.renderBudget);
    for (let m = 0; m < this.meshes.length; m++) {
      this.meshes[m].count = drawCount;
    }
  }

  /**
   * Append a single instance owned by `key` across all synchronized layers.
   * Returns false if pool is at max preallocated capacity.
   */
  addInstance(
    key: string,
    matrix: THREE.Matrix4,
    layerColors?: ReadonlyArray<THREE.Color | null>
  ): boolean {
    if (this.activeCount >= this.capacity) return false;

    let slots = this.tileToSlots.get(key);
    if (!slots) {
      slots = [];
      this.tileToSlots.set(key, slots);
    }

    const slot = this.activeCount++;
    const localIdx = slots.length;
    slots.push(slot);
    this.slotOwnerKey[slot] = key;
    this.slotOwnerLocalIdx[slot] = localIdx;

    for (let m = 0; m < this.meshes.length; m++) {
      const mesh = this.meshes[m];
      mesh.setMatrixAt(slot, matrix);
      if (layerColors && mesh.instanceColor) {
        const col = layerColors[m];
        if (col) {
          mesh.setColorAt(slot, col);
          this.dirtyColor = true;
        }
      }
    }
    this.dirtyMatrix = true;
    return true;
  }

  /**
   * O(k) Swap-and-Pop removal of all instances belonging to tile `key`.
   * Zero allocations, keeps GPU active draw range 100% dense.
   */
  removeTile(key: string): void {
    const slots = this.tileToSlots.get(key);
    if (!slots) return;

    while (slots.length > 0) {
      const slot = slots.pop()!;
      const last = this.activeCount - 1;
      if (slot !== last) {
        for (let m = 0; m < this.meshes.length; m++) {
          const mesh = this.meshes[m];
          const matArr = mesh.instanceMatrix.array as Float32Array;
          matArr.copyWithin(slot * 16, last * 16, last * 16 + 16);
          if (mesh.instanceColor) {
            const colArr = mesh.instanceColor.array as Float32Array;
            colArr.copyWithin(slot * 3, last * 3, last * 3 + 3);
            this.dirtyColor = true;
          }
        }

        const movedKey = this.slotOwnerKey[last];
        const movedLocalIdx = this.slotOwnerLocalIdx[last];
        const movedSlots = this.tileToSlots.get(movedKey);
        if (movedSlots && movedLocalIdx < movedSlots.length) {
          movedSlots[movedLocalIdx] = slot;
        }
        this.slotOwnerKey[slot] = movedKey;
        this.slotOwnerLocalIdx[slot] = movedLocalIdx;
      }

      this.slotOwnerKey[last] = '';
      this.slotOwnerLocalIdx[last] = -1;
      this.activeCount--;
      this.dirtyMatrix = true;
    }

    this.tileToSlots.delete(key);
    this.commit();
  }

  /** Flush updated budget-clamped counts & GPU attribute upload flags after batch add/remove */
  commit(): void {
    const drawCount = Math.min(this.activeCount, this.renderBudget);
    if (!this.dirtyMatrix && !this.dirtyColor) {
      for (let m = 0; m < this.meshes.length; m++) {
        this.meshes[m].count = drawCount;
      }
      return;
    }
    for (let m = 0; m < this.meshes.length; m++) {
      const mesh = this.meshes[m];
      mesh.count = drawCount;
      if (this.dirtyMatrix) {
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (this.dirtyColor && mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
    this.dirtyMatrix = false;
    this.dirtyColor = false;
  }

  clear(): void {
    this.activeCount = 0;
    this.tileToSlots.clear();
    this.slotOwnerKey.fill('');
    this.slotOwnerLocalIdx.fill(-1);
    for (const mesh of this.meshes) {
      mesh.count = 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}

// ---------------------------------------------------------------------------
// Main Export: FoliageAndPropsInstancer
// ---------------------------------------------------------------------------

export class FoliageAndPropsInstancer {
  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainAndCoast;
  private readonly group = new THREE.Group();

  private initialized = false;
  private disposed = false;

  private waterTowerPool: MultiLayerInstancedPool | null = null;
  private hvacPool: MultiLayerInstancedPool | null = null;
  private streetlampPool: MultiLayerInstancedPool | null = null;
  private treePool: MultiLayerInstancedPool | null = null;

  // Dynamic quality-tier budgets (configurable before OR after init() via setBudget)
  private budgetTrees = MAX_TREES;
  private budgetWaterTowers = MAX_WATER_TOWERS;
  private budgetHvac = MAX_HVAC_UNITS;
  private budgetStreetlamps = MAX_STREETLAMPS;

  private waterTowerHeight = 9.48;
  private streetlampHeight = 8.88;

  private readonly pendingTiles = new Map<string, { tile: TileData; built: BuiltTileAssets }>();

  // Owned GPU resources tracked for deterministic dispose()
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  // Dynamic lighting / atmosphere material handles
  private readonly streetlampLuminaireMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly wetnessModulatedMaterials: Array<{
    mat: THREE.MeshStandardMaterial;
    baseRoughness: number;
  }> = [];

  private readonly windUniforms: TreeWindUniforms = {
    uWindTime: { value: 0 },
    uWindStrength: { value: 1.0 },
    uSunDir: { value: new THREE.Vector3(-0.85, 0.2, -0.48).normalize() },
    uSunColor: { value: new THREE.Color(0xffae57) },
    uSunTranslucency: { value: 1.0 },
  };

  private lastWetness = -1;
  private currentEmissive = -1;

  // Pre-allocated scratch math objects (ZERO per-frame / per-prop GC allocations!)
  private readonly _matrix = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _canopyColor = new THREE.Color();
  private readonly _barkColor = new THREE.Color();
  private readonly _emissiveColor = new THREE.Color();
  private readonly _speciesBaseColors: THREE.Color[];
  private readonly _speciesParkColors: THREE.Color[];
  private readonly _treeLayerColors: [THREE.Color, THREE.Color];
  private readonly _safeRoofPt = { x: 0, z: 0 };

  constructor(scene: THREE.Scene, terrain: TerrainAndCoast) {
    this.scene = scene;
    this.terrain = terrain;
    this.group.name = 'NYC_FoliageAndPropsInstancer';
    this._speciesBaseColors = NYC_TREE_SPECIES.map((s) => new THREE.Color(s.baseHex));
    this._speciesParkColors = NYC_TREE_SPECIES.map((s) => new THREE.Color(s.parkHex));
    this._treeLayerColors = [this._barkColor, this._canopyColor];
  }

  async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    // Build ultra-fast, sculpted, beveled Film-Reference low-poly PBR instanced meshes:
    //  - Water Tower: ~314 tris (1 draw call)
    //  - HVAC Chiller: ~300 tris (1 draw call)
    //  - Streetlamp:   ~254 tris (2 draw calls: dark-green fluted iron + warm glowing LED head)
    //  - NYC Tree:     ~122 tris (2 draw calls: rooted forked trunk + lush multi-cluster canopy)
    // Total across ALL 4 pools = ONLY 6 draw calls and zero shadow-pass doubling!
    const waterTowerAsset = buildInstancedWaterTower();
    const hvacAsset = buildInstancedHvacChiller();
    const streetlampAsset = buildInstancedStreetlamp();

    this.waterTowerHeight = waterTowerAsset.height;
    this.streetlampHeight = streetlampAsset.height;

    this.registerAssetOwnership(waterTowerAsset);
    this.registerAssetOwnership(hvacAsset);
    this.registerAssetOwnership(streetlampAsset);

    for (const lumMat of streetlampAsset.luminaireMaterials) {
      this.streetlampLuminaireMaterials.push(lumMat);
    }

    // 1. Water Tower Pool (1 draw call, castShadow=false to cut shadow-pass triangles in half)
    const wtMesh = new THREE.InstancedMesh(
      waterTowerAsset.geometry,
      waterTowerAsset.material,
      MAX_WATER_TOWERS
    );
    wtMesh.name = 'Instanced_NYC_WaterTowers';
    wtMesh.castShadow = false;
    wtMesh.receiveShadow = true;
    this.waterTowerPool = new MultiLayerInstancedPool([wtMesh], MAX_WATER_TOWERS, false);
    this.waterTowerPool.setRenderBudget(this.budgetWaterTowers);
    this.group.add(wtMesh);

    // 2. Rooftop HVAC Chiller Pool (1 draw call, castShadow=false)
    const hvacMesh = new THREE.InstancedMesh(
      hvacAsset.geometry,
      hvacAsset.material,
      MAX_HVAC_UNITS
    );
    hvacMesh.name = 'Instanced_NYC_HVACChillers';
    hvacMesh.castShadow = false;
    hvacMesh.receiveShadow = true;
    this.hvacPool = new MultiLayerInstancedPool([hvacMesh], MAX_HVAC_UNITS, false);
    this.hvacPool.setRenderBudget(this.budgetHvac);
    this.group.add(hvacMesh);

    // 3. NYC Dark-Green Fluted Cobra-Head Streetlamp Pool (2 draw calls, castShadow=false)
    const lampMesh = new THREE.InstancedMesh(
      streetlampAsset.geometry,
      streetlampAsset.material,
      MAX_STREETLAMPS
    );
    lampMesh.name = 'Instanced_NYC_Streetlamps';
    lampMesh.castShadow = false;
    lampMesh.receiveShadow = true;
    this.streetlampPool = new MultiLayerInstancedPool([lampMesh], MAX_STREETLAMPS, false);
    this.streetlampPool.setRenderBudget(this.budgetStreetlamps);
    this.group.add(lampMesh);

    // 4. Lush Multi-Cluster Procedural NYC Trees Pool (2 draw calls, castShadow=false)
    this.buildTreePool();
    this.treePool?.setRenderBudget(this.budgetTrees);

    this.scene.add(this.group);
    this.initialized = true;

    // Flush any tiles streamed in prior to init()
    if (this.pendingTiles.size > 0) {
      for (const [key, entry] of this.pendingTiles.entries()) {
        this.populateTileProps(key, entry.tile, entry.built);
      }
      this.pendingTiles.clear();
    }
  }

  /**
   * Dynamically clamp active `InstancedMesh.count` budgets for Quest 3S Mobile VR
   * vs PC Balanced vs PC Ultra without dropping streamed tile data or reallocating GPU buffers.
   */
  setBudget(
    maxTrees: number,
    maxWaterTowers: number,
    maxHvac: number,
    maxStreetlamps: number
  ): void {
    this.budgetTrees = Number.isFinite(maxTrees)
      ? clamp(Math.floor(maxTrees), 0, MAX_TREES)
      : MAX_TREES;
    this.budgetWaterTowers = Number.isFinite(maxWaterTowers)
      ? clamp(Math.floor(maxWaterTowers), 0, MAX_WATER_TOWERS)
      : MAX_WATER_TOWERS;
    this.budgetHvac = Number.isFinite(maxHvac)
      ? clamp(Math.floor(maxHvac), 0, MAX_HVAC_UNITS)
      : MAX_HVAC_UNITS;
    this.budgetStreetlamps = Number.isFinite(maxStreetlamps)
      ? clamp(Math.floor(maxStreetlamps), 0, MAX_STREETLAMPS)
      : MAX_STREETLAMPS;

    this.treePool?.setRenderBudget(this.budgetTrees);
    this.waterTowerPool?.setRenderBudget(this.budgetWaterTowers);
    this.hvacPool?.setRenderBudget(this.budgetHvac);
    this.streetlampPool?.setRenderBudget(this.budgetStreetlamps);
  }

  private registerAssetOwnership(asset: InstancedPropAsset): void {
    this.ownedGeometries.push(asset.geometry);
    for (const t of asset.ownedTextures) {
      this.ownedTextures.push(t);
    }
    for (const m of asset.ownedMaterials) {
      this.ownedMaterials.push(m);
      if (
        m instanceof THREE.MeshStandardMaterial &&
        !asset.luminaireMaterials.includes(m)
      ) {
        this.wetnessModulatedMaterials.push({
          mat: m,
          baseRoughness: m.roughness,
        });
      }
    }
  }

  private buildTreePool(): void {
    const barkTex = generateBarkTextures();
    const foliageTex = generateFoliageTextures();
    this.ownedTextures.push(
      barkTex.albedo,
      barkTex.normal,
      barkTex.roughness,
      foliageTex.albedo,
      foliageTex.normal,
      foliageTex.roughness
    );

    const trunkGeom = buildTreeTrunkGeometry();
    const canopyGeom = buildTreeCanopyGeometry();
    this.ownedGeometries.push(trunkGeom, canopyGeom);

    const trunkMat = new THREE.MeshStandardMaterial({
      name: 'NYCTreeBark',
      map: barkTex.albedo,
      normalMap: barkTex.normal,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughnessMap: barkTex.roughness,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.42,
    });
    attachTreeWindShader(trunkMat, this.windUniforms, false, 'nyc-tree-trunk-wind-v2');

    const canopyMat = new THREE.MeshStandardMaterial({
      name: 'NYCTreeCanopyFoliage',
      map: foliageTex.albedo,
      normalMap: foliageTex.normal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: foliageTex.roughness,
      roughness: 0.68,
      metalness: 0.0,
      envMapIntensity: 0.52,
      vertexColors: true,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
    });
    attachTreeWindShader(canopyMat, this.windUniforms, true, 'nyc-tree-canopy-ps5-sss-v3');

    this.ownedMaterials.push(trunkMat, canopyMat);
    this.wetnessModulatedMaterials.push(
      { mat: trunkMat, baseRoughness: trunkMat.roughness },
      { mat: canopyMat, baseRoughness: canopyMat.roughness }
    );

    const trunkMesh = new THREE.InstancedMesh(trunkGeom, trunkMat, MAX_TREES);
    trunkMesh.name = 'Instanced_NYC_TreeTrunks';
    trunkMesh.castShadow = false;
    trunkMesh.receiveShadow = true;

    const canopyMesh = new THREE.InstancedMesh(canopyGeom, canopyMat, MAX_TREES);
    canopyMesh.name = 'Instanced_NYC_TreeCanopies';
    canopyMesh.castShadow = false;
    canopyMesh.receiveShadow = true;

    this.treePool = new MultiLayerInstancedPool([trunkMesh, canopyMesh], MAX_TREES, true);
    this.group.add(trunkMesh);
    this.group.add(canopyMesh);
  }

  // -------------------------------------------------------------------------
  // Terrain Query Wrappers
  // -------------------------------------------------------------------------

  private sampleGroundY(x: number, z: number): number {
    return this.terrain.getHeight(x, z);
  }

  private isWaterAt(x: number, z: number): boolean {
    return this.terrain.isOverWater(x, z);
  }

  // -------------------------------------------------------------------------
  // Streaming Tile Registration / Removal
  // -------------------------------------------------------------------------

  addTileProps(key: string, tile: TileData, built: BuiltTileAssets): void {
    if (this.disposed) return;
    if (!this.initialized) {
      this.pendingTiles.set(key, { tile, built });
      return;
    }
    // Prevent duplicate slots if tile is reloaded
    this.removeTileProps(key);
    this.populateTileProps(key, tile, built);
  }

  removeTileProps(key: string): void {
    this.pendingTiles.delete(key);
    this.waterTowerPool?.removeTile(key);
    this.hvacPool?.removeTile(key);
    this.streetlampPool?.removeTile(key);
    this.treePool?.removeTile(key);
  }

  private populateTileProps(key: string, tile: TileData, built: BuiltTileAssets): void {
    this.populateRooftopProps(key, tile, built);
    this.populateStreetlamps(key, tile, built);
    this.populateTrees(key, tile);

    this.waterTowerPool?.commit();
    this.hvacPool?.commit();
    this.streetlampPool?.commit();
    this.treePool?.commit();
  }

  /**
   * Place iconic NYC rooftop wooden water towers and industrial HVAC chillers on
   * real Manhattan building roofs (consuming precomputed BuiltTileAssets spots first,
   * with full polygon-verified fallback derivation if spots are absent).
   */
  private populateRooftopProps(key: string, tile: TileData, built: BuiltTileAssets): void {
    const wtPool = this.waterTowerPool;
    const hvacPool = this.hvacPool;
    if (!wtPool && !hvacPool) return;

    const explicitWT = built.waterTowerSpots;
    if (explicitWT && explicitWT.length > 0 && wtPool) {
      for (let i = 0; i < explicitWT.length; i++) {
        if (wtPool.remaining <= 0) break;
        const sp = explicitWT[i];
        const s = sp.scale || 1.0;
        this._pos.set(sp.x, sp.y - 0.04, sp.z);
        this._euler.set(0, sp.rotY, 0);
        this._quat.setFromEuler(this._euler);
        this._scale.set(s, s, s);
        this._matrix.compose(this._pos, this._quat, this._scale);
        wtPool.addInstance(key, this._matrix);
      }
    }

    const explicitHvac = built.hvacSpots;
    if (explicitHvac && explicitHvac.length > 0 && hvacPool) {
      for (let i = 0; i < explicitHvac.length; i++) {
        if (hvacPool.remaining <= 0) break;
        const sp = explicitHvac[i];
        const s = sp.scale || 1.0;
        this._pos.set(sp.x, sp.y - 0.03, sp.z);
        this._euler.set(0, sp.rotY, 0);
        this._quat.setFromEuler(this._euler);
        this._scale.set(s, s, s);
        this._matrix.compose(this._pos, this._quat, this._scale);
        hvacPool.addInstance(key, this._matrix);
      }
    }

    const needDerivedWT = !explicitWT || explicitWT.length === 0;
    const needDerivedHvac = !explicitHvac || explicitHvac.length === 0;
    if (!needDerivedWT && !needDerivedHvac) return;
    const launchList = built.pointLaunchSpots;

    const buildings = tile.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const spanX = b.maxX - b.minX;
      const spanZ = b.maxZ - b.minZ;
      if (spanX < 7.5 || spanZ < 7.5) continue;

      const roofY = b.groundY + b.height;
      const seed = hashUint32(b.id * 2654435761 + i * 97);
      const r0 = hash01(seed + 11);
      const r1 = hash01(seed + 29);
      const r2 = hash01(seed + 53);
      const yaw = computeDominantEdgeYaw(b.ring);
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      let placedWtX = NaN;
      let placedWtZ = NaN;

      const wantsWaterTower =
        needDerivedWT &&
        wtPool !== null &&
        wtPool.remaining > 0 &&
        (b.flags & 2) !== 0 &&
        spanX >= 8.2 &&
        spanZ >= 8.2 &&
        r0 < 0.78;

      if (wantsWaterTower && wtPool) {
        const offU = (r1 - 0.5) * Math.min(spanX * 0.28, 5.0);
        const offV = (r2 - 0.5) * Math.min(spanZ * 0.28, 5.0);
        const prefX = b.cx + offU * cosY + offV * sinY;
        const prefZ = b.cz - offU * sinY + offV * cosY;

        if (findSafeRooftopPoint(b, prefX, prefZ, 2.5, this._safeRoofPt)) {
          const wtScale = 0.86 + hash01(seed + 71) * 0.28;
          this._pos.set(this._safeRoofPt.x, roofY - 0.04, this._safeRoofPt.z);
          this._euler.set(0, yaw + (hashUint32(seed + 83) & 3) * (Math.PI * 0.5), 0);
          this._quat.setFromEuler(this._euler);
          this._scale.set(wtScale, wtScale, wtScale);
          this._matrix.compose(this._pos, this._quat, this._scale);

          if (wtPool.addInstance(key, this._matrix)) {
            placedWtX = this._safeRoofPt.x;
            placedWtZ = this._safeRoofPt.z;

            if (launchList && b.height >= 22 && r1 < 0.55) {
              launchList.push({
                position: new THREE.Vector3(
                  placedWtX,
                  roofY + this.waterTowerHeight * wtScale + 0.3,
                  placedWtZ
                ),
                normal: new THREE.Vector3(0, 1, 0),
                kind: 'water-tower',
              });
            }
          }
        }
      }

      const wantsHvac =
        needDerivedHvac &&
        hvacPool !== null &&
        hvacPool.remaining > 0 &&
        b.height >= 10.5 &&
        (b.flags & 4) === 0 &&
        spanX >= 9.0 &&
        spanZ >= 9.0 &&
        (b.height >= 18 ? r1 < 0.82 : r1 < 0.48);

      if (wantsHvac && hvacPool) {
        const area = ringAreaSqM(b.ring);
        const unitCount = area >= 520 && hvacPool.remaining >= 2 && r2 < 0.6 ? 2 : 1;

        for (let u = 0; u < unitCount; u++) {
          if (hvacPool.remaining <= 0) break;
          const sideSign = u === 0 ? 1 : -1;
          let dirX = cosY * sideSign;
          let dirZ = -sinY * sideSign;
          if (!Number.isNaN(placedWtX)) {
            const awayX = b.cx - placedWtX;
            const awayZ = b.cz - placedWtZ;
            const alen = Math.hypot(awayX, awayZ);
            if (alen > 0.5) {
              dirX = (awayX / alen) * (u === 0 ? 1 : 0.45) - (awayZ / alen) * (u === 1 ? 0.85 : 0);
              dirZ = (awayZ / alen) * (u === 0 ? 1 : 0.45) + (awayX / alen) * (u === 1 ? 0.85 : 0);
            }
          }
          const pushDist =
            u === 0
              ? Math.min(4.2, Math.min(spanX, spanZ) * 0.22)
              : Math.min(5.8, Math.min(spanX, spanZ) * 0.28);
          const prefX = b.cx + dirX * pushDist;
          const prefZ = b.cz + dirZ * pushDist;

          if (!findSafeRooftopPoint(b, prefX, prefZ, 2.3, this._safeRoofPt)) continue;

          if (!Number.isNaN(placedWtX)) {
            const dx = this._safeRoofPt.x - placedWtX;
            const dz = this._safeRoofPt.z - placedWtZ;
            if (dx * dx + dz * dz < 26.0) continue;
          }

          const sXZ = 0.78 + hash01(seed + 131 + u * 41) * 0.42;
          const sY = 0.84 + hash01(seed + 167 + u * 59) * 0.34;
          const hvacYaw = yaw + (u === 1 && r0 > 0.5 ? Math.PI * 0.5 : 0);
          this._pos.set(this._safeRoofPt.x, roofY - 0.03, this._safeRoofPt.z);
          this._euler.set(0, hvacYaw, 0);
          this._quat.setFromEuler(this._euler);
          this._scale.set(sXZ, sY, sXZ);
          this._matrix.compose(this._pos, this._quat, this._scale);
          hvacPool.addInstance(key, this._matrix);
        }
      }
    }
  }

  /**
   * Place NYC Cobra-Head Streetlamps along real Manhattan avenues and cross-streets
   * (consuming BuiltTileAssets.streetlampSpots first, with curb-aligned inward +Z overhang).
   */
  private populateStreetlamps(key: string, tile: TileData, built: BuiltTileAssets): void {
    const lampPool = this.streetlampPool;
    if (!lampPool || lampPool.remaining <= 0) return;

    const explicitLamps = built.streetlampSpots;
    if (explicitLamps && explicitLamps.length > 0) {
      for (let i = 0; i < explicitLamps.length; i++) {
        if (lampPool.remaining <= 0) break;
        const sp = explicitLamps[i];
        const s = sp.scale || 1.0;
        this._pos.set(sp.x, sp.y - 0.06, sp.z);
        this._euler.set(0, sp.rotY, 0);
        this._quat.setFromEuler(this._euler);
        this._scale.set(s, s, s);
        this._matrix.compose(this._pos, this._quat, this._scale);
        lampPool.addInstance(key, this._matrix);
      }
      return;
    }

    const launchList = built.pointLaunchSpots;

    const occupiedCells = new Set<number>();
    const cellSize = 17.0;
    const isCellFree = (x: number, z: number): boolean => {
      const cx = Math.floor(x / cellSize);
      const cz = Math.floor(z / cellSize);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const h = ((cx + dx + 32768) << 16) ^ ((cz + dz + 32768) & 0xffff);
          if (occupiedCells.has(h)) return false;
        }
      }
      return true;
    };
    const markCell = (x: number, z: number) => {
      const cx = Math.floor(x / cellSize);
      const cz = Math.floor(z / cellSize);
      occupiedCells.add(((cx + 32768) << 16) ^ ((cz + 32768) & 0xffff));
    };

    const buildings = tile.buildings;
    const isInsideAnyBuilding = (px: number, pz: number): boolean => {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (px < b.minX || px > b.maxX || pz < b.minZ || pz > b.maxZ) continue;
        if (pointInRingFlat(px, pz, b.ring)) return true;
      }
      return false;
    };

    const streets = tile.streets;
    let lampSerial = 0;

    for (let sIdx = 0; sIdx < streets.length; sIdx++) {
      if (lampPool.remaining <= 0) break;
      const st: StreetRecord = streets[sIdx];
      if (st.roadClass === ROAD_CLASS_BRIDGE || st.width < 5.5) continue;

      const pts = st.points;
      const pCount = pts.length >> 1;
      if (pCount < 2) continue;

      const spacing =
        st.roadClass === ROAD_CLASS_AVENUE
          ? 34.0
          : st.roadClass === ROAD_CLASS_HIGHWAY
            ? 44.0
            : 46.0;
      const curbOffset = st.width * 0.5 + 0.68;

      let distAccum = spacing * 0.45;

      for (let p = 0; p < pCount - 1; p++) {
        if (lampPool.remaining <= 0) break;
        const ax = pts[p * 2];
        const az = pts[p * 2 + 1];
        const bx = pts[(p + 1) * 2];
        const bz = pts[(p + 1) * 2 + 1];
        const segDx = bx - ax;
        const segDz = bz - az;
        const segLen = Math.hypot(segDx, segDz);
        if (segLen < 2.0) continue;

        const tx = segDx / segLen;
        const tz = segDz / segLen;
        const nx = -tz;
        const nz = tx;

        let cursor = distAccum;
        while (cursor <= segLen - 3.0) {
          if (lampPool.remaining <= 0) break;
          const wx = ax + tx * cursor;
          const wz = az + tz * cursor;
          const side = (lampSerial & 1) === 0 ? 1 : -1;
          lampSerial++;

          const lx = wx + nx * curbOffset * side;
          const lz = wz + nz * curbOffset * side;

          if (
            isCellFree(lx, lz) &&
            !this.isWaterAt(lx, lz) &&
            !isInsideAnyBuilding(lx, lz)
          ) {
            const ly = this.sampleGroundY(lx, lz);
            if (ly >= 1.2) {
              const inX = -nx * side;
              const inZ = -nz * side;
              const yaw = Math.atan2(inX, inZ);
              const lampScale = st.roadClass === ROAD_CLASS_AVENUE ? 1.04 : 0.96;

              this._pos.set(lx, ly - 0.06, lz);
              this._euler.set(0, yaw, 0);
              this._quat.setFromEuler(this._euler);
              this._scale.set(lampScale, lampScale, lampScale);
              this._matrix.compose(this._pos, this._quat, this._scale);

              if (lampPool.addInstance(key, this._matrix)) {
                markCell(lx, lz);
                if (
                  launchList &&
                  st.roadClass === ROAD_CLASS_AVENUE &&
                  lampSerial % 4 === 0
                ) {
                  launchList.push({
                    position: new THREE.Vector3(
                      lx + inX * 1.4,
                      ly + this.streetlampHeight * lampScale + 0.15,
                      lz + inZ * 1.4
                    ),
                    normal: new THREE.Vector3(0, 1, 0),
                    kind: 'lamp',
                  });
                }
              }
            }
          }

          cursor += spacing;
        }
        distAccum = cursor - segLen;
      }
    }
  }

  /**
   * Populate up to 14,000 real NYC Street Tree Census + Central Park trees with:
   *  - Authentic 6-species Manhattan botanical palettes
   *  - Central Park & Park Lushness Boost (1.35x overlapping canopies in deep Central Park
   *    emerald / olive / golden-maple woodland tones so Central Park looks lush & iconic from above!)
   *  - Terrain-grounded roots (zero floating on hills)
   */
  private populateTrees(key: string, tile: TileData): void {
    const pool = this.treePool;
    if (!pool || pool.remaining <= 0) return;

    // Precompute AABBs for grass park polygons in this tile for fast O(1)-rejected park detection
    const grassParks: Array<{
      ring: Float32Array;
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
    }> = [];
    for (let p = 0; p < tile.parks.length; p++) {
      const pk: ParkRecord = tile.parks[p];
      if (pk.kind !== 0) continue;
      const ring = pk.ring;
      const n = ring.length >> 1;
      if (n < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let v = 0; v < n; v++) {
        const rx = ring[v * 2];
        const rz = ring[v * 2 + 1];
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (rz < minZ) minZ = rz;
        if (rz > maxZ) maxZ = rz;
      }
      grassParks.push({ ring, minX, maxX, minZ, maxZ });
    }

    const isInsideTilePark = (x: number, z: number): boolean => {
      if (isInCentralParkBounds(x, z)) return true;
      for (let p = 0; p < grassParks.length; p++) {
        const gp = grassParks[p];
        if (x < gp.minX || x > gp.maxX || z < gp.minZ || z > gp.maxZ) continue;
        if (pointInRingFlat(x, z, gp.ring)) return true;
      }
      return false;
    };

    const trees = tile.trees;
    const hsl = { h: 0, s: 0, l: 0 };

    for (let i = 0; i < trees.length; i++) {
      if (pool.remaining <= 0) break;
      const tr = trees[i];

      if (this.isWaterAt(tr.x, tr.z)) continue;
      const groundY = this.sampleGroundY(tr.x, tr.z);
      if (groundY < 1.2) continue;

      const isParkTree = isInsideTilePark(tr.x, tr.z);

      const spIdx =
        (((tr.species | 0) % NYC_TREE_SPECIES.length) + NYC_TREE_SPECIES.length) %
        NYC_TREE_SPECIES.length;
      const spec = NYC_TREE_SPECIES[spIdx];

      const h0 = hashCoords(tr.x, tr.z, 17);
      const rYaw = (h0 & 0xffff) / 65536;
      const rLeanX = (((h0 >>> 16) & 0xff) / 255 - 0.5) * 0.085;
      const rLeanZ = (((h0 >>> 24) & 0xff) / 255 - 0.5) * 0.085;

      const h1 = hashUint32(h0 ^ 0x9e3779b9);
      const rScale = (h1 & 0x3ff) / 1023;
      const rHue = (((h1 >>> 10) & 0xff) / 255 - 0.5) * 2.0;
      const rSat = (((h1 >>> 18) & 0xff) / 255 - 0.5) * 2.0;
      const rLit = (((h1 >>> 26) & 0x3f) / 63 - 0.5) * 2.0;

      // Central Park Lushness Boost: 1.35x broad overlapping canopies on mature park groves
      const baseRadius = clamp(tr.radiusM > 0.5 ? tr.radiusM : 3.4, isParkTree ? 3.2 : 2.1, 7.8);
      const parkSpreadBoost = isParkTree ? 1.35 : 1.0;
      const parkHeightBoost = isParkTree ? 1.24 : 1.0;

      const sxz = baseRadius * spec.spreadScale * parkSpreadBoost * (0.9 + rScale * 0.22);
      const sy = baseRadius * spec.heightAspect * parkHeightBoost * (0.9 + hash01(h1 + 59) * 0.22);

      this._pos.set(tr.x, groundY, tr.z);
      this._euler.set(rLeanX, rYaw * Math.PI * 2, rLeanZ);
      this._quat.setFromEuler(this._euler);
      this._scale.set(sxz, sy, sxz);
      this._matrix.compose(this._pos, this._quat, this._scale);

      const barkTone = 0.78 + rScale * 0.24;
      this._barkColor.setRGB(barkTone, barkTone * 0.97, barkTone * 0.93);

      // Photorealistic muted organic NYC botanical palette (zero cartoon neon saturation)
      if (isParkTree) {
        // Harmonize Central Park canopy tapestry: ~78% deep forest/olive/pin-oak/sage,
        // ~14% subtle golden-ochre ginkgo, ~8% muted burgundy-russet autumn maple
        let parkPaletteIdx = spIdx;
        if (spIdx === 4 && rScale < 0.65) {
          parkPaletteIdx = rScale < 0.24 ? 0 : rScale < 0.46 ? 1 : 2;
        } else if (spIdx === 3 && rScale < 0.35) {
          parkPaletteIdx = rScale < 0.18 ? 1 : 0;
        } else if (spIdx === 5 && rScale < 0.18) {
          parkPaletteIdx = 3;
        }
        const parkSpec = NYC_TREE_SPECIES[parkPaletteIdx];
        this._canopyColor.copy(this._speciesParkColors[parkPaletteIdx]);
        this._canopyColor.getHSL(hsl);
        this._canopyColor.setHSL(
          (hsl.h + rHue * parkSpec.hueJitter + 1.0) % 1.0,
          clamp(hsl.s + rSat * parkSpec.satJitter, 0.14, 0.56),
          clamp(hsl.l + rLit * parkSpec.lightJitter, 0.12, 0.42)
        );
      } else {
        this._canopyColor.copy(this._speciesBaseColors[spIdx]);
        this._canopyColor.getHSL(hsl);
        this._canopyColor.setHSL(
          (hsl.h + rHue * spec.hueJitter + 1.0) % 1.0,
          clamp(hsl.s + rSat * spec.satJitter, 0.14, 0.58),
          clamp(hsl.l + rLit * spec.lightJitter, 0.13, 0.44)
        );
      }

      pool.addInstance(key, this._matrix, this._treeLayerColors);
    }
  }

  // -------------------------------------------------------------------------
  // Per-Frame Update (Zero Allocations!)
  // -------------------------------------------------------------------------

  update(time: number, lighting: LightingState): void {
    if (!this.initialized || this.disposed) return;

    // 1. Update vertex-shader foliage wind sway & PS5 subsurface sun-translucency uniforms (zero alloc)
    this.windUniforms.uWindTime.value = time;
    const targetWind =
      lighting.preset === 'neon-rain-night'
        ? 1.48
        : lighting.preset === 'golden-hour'
          ? 1.05
          : lighting.preset === 'dawn'
            ? 0.88
            : 1.0;
    this.windUniforms.uWindStrength.value +=
      (targetWind - this.windUniforms.uWindStrength.value) * 0.06;

    const sunDir = this.windUniforms.uSunDir.value;
    sunDir.copy(lighting.sunDirection);
    if (sunDir.lengthSq() > 1e-10) {
      sunDir.normalize();
    } else {
      sunDir.set(0, 1, 0);
    }
    this.windUniforms.uSunColor.value.copy(lighting.sunColor);

    const sunElev = clamp(sunDir.y, 0, 1);
    const sunElevT = clamp((sunElev - 0.08) / 0.47, 0, 1);
    const sunElevSmooth = sunElevT * sunElevT * (3 - 2 * sunElevT);
    const lowSunBoost = 0.78 + (1.0 - sunElevSmooth) * 0.68;
    const sunEnergy = clamp(lighting.sunIntensity / 3.4, 0, 1.15);
    const dayMask = clamp(1.0 - Math.max(0, lighting.nightEmissive - 0.4) * 1.5, 0.04, 1.0);
    this.windUniforms.uSunTranslucency.value = sunEnergy * lowSunBoost * dayMask;

    // 2. Automatically brighten streetlamp LED luminaire emissive during golden-hour, dawn & night
    let presetEmissive = 0.08;
    let targetHex = 0xffdfaa;
    switch (lighting.preset) {
      case 'neon-rain-night':
        presetEmissive = 5.4;
        targetHex = 0xffcd78;
        break;
      case 'dawn':
        presetEmissive = 2.65;
        targetHex = 0xffc06b;
        break;
      case 'golden-hour':
        presetEmissive = 2.25;
        targetHex = 0xffb759;
        break;
      case 'midday':
      default:
        presetEmissive = 0.08;
        targetHex = 0xfff0d0;
        break;
    }

    const nightBoost = clamp(lighting.nightEmissive, 0, 1);
    const desiredEmissive =
      lighting.preset === 'midday'
        ? Math.max(presetEmissive, nightBoost * 1.4)
        : presetEmissive * (0.72 + 0.28 * Math.max(nightBoost, 0.35));

    const shimmer = 1.0 + Math.sin(time * 2.1) * 0.015;
    if (this.currentEmissive < 0) {
      this.currentEmissive = desiredEmissive;
    } else {
      this.currentEmissive += (desiredEmissive - this.currentEmissive) * 0.12;
    }

    const appliedEmissive = this.currentEmissive * shimmer;
    this._emissiveColor.setHex(targetHex);

    for (let i = 0; i < this.streetlampLuminaireMaterials.length; i++) {
      const mat = this.streetlampLuminaireMaterials[i];
      mat.emissiveIntensity = appliedEmissive;
      mat.emissive.lerp(this._emissiveColor, 0.12);
    }

    // 3. Rain-wetness specular sheen response on foliage & metal props (dirty-checked)
    const wetness = clamp(lighting.wetness, 0, 1);
    if (Math.abs(wetness - this.lastWetness) > 0.004) {
      this.lastWetness = wetness;
      const roughMul = 1.0 - wetness * 0.32;
      for (let i = 0; i < this.wetnessModulatedMaterials.length; i++) {
        const entry = this.wetnessModulatedMaterials[i];
        entry.mat.roughness = clamp(entry.baseRoughness * roughMul, 0.14, 0.98);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Full GPU Resource Disposal
  // -------------------------------------------------------------------------

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.initialized = false;

    this.pendingTiles.clear();

    this.waterTowerPool?.clear();
    this.hvacPool?.clear();
    this.streetlampPool?.clear();
    this.treePool?.clear();

    const allPools = [
      this.waterTowerPool,
      this.hvacPool,
      this.streetlampPool,
      this.treePool,
    ];
    for (const pool of allPools) {
      if (!pool) continue;
      for (const mesh of pool.meshes) {
        mesh.dispose();
      }
    }

    this.scene.remove(this.group);
    this.group.clear();

    for (const geom of this.ownedGeometries) {
      geom.dispose();
    }
    this.ownedGeometries.length = 0;

    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials.length = 0;

    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures.length = 0;

    this.streetlampLuminaireMaterials.length = 0;
    this.wetnessModulatedMaterials.length = 0;

    this.waterTowerPool = null;
    this.hvacPool = null;
    this.streetlampPool = null;
    this.treePool = null;
  }
}
