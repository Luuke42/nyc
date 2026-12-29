/**
 * 1:1 Manhattan & NYC Metro Terrain, Coastline, Seawalls, and Spatial Height Query.
 *
 * Loads `public/world/terrain.bin` (real NYC LiDAR ground elevation + land mask)
 * and `public/world/coast.bin` (official NYC borough coastline polygons), builds:
 *   - Watertight 1:1 Manhattan island & harbor islands terrain combining the exact
 *     ~50m LiDAR interior grid with an `earcut`-triangulated coastline ribbon (zero
 *     T-junctions, zero cracks, draped >= 1.8m to match every building's groundY).
 *   - Exact concrete/granite perimeter seawalls dropping to y = -2.5m with world-space
 *     tidal waterline algae/splash staining, beveled granite waterfront coping curbs,
 *     and instanced chamfered timber pier fender pilings.
 *   - Outer NYC boroughs (Brooklyn, Queens, Bronx, Staten Island) + 1:1 WGS84 New Jersey
 *     western shoreline with authentic Hudson Palisades basalt cliffs and urban fabric PBR.
 *   - Fast O(1), zero-allocation `getHeight(x, z)` and `isOverWater(x, z)` queries.
 */

import * as THREE from 'three';
import earcut from 'earcut';
import {
  COAST_MAGIC,
  CoastPolygon,
  TERRAIN_MAGIC,
  TerrainHeightmap,
  decodeCoastBinary,
  decodeTerrainBinary,
  sampleTerrainHeight,
} from './spatialFormat';
import { latLonToXZ } from './worldCoords';

// ---------------------------------------------------------------------------
// Constants & Geographic Definitions
// ---------------------------------------------------------------------------

const MANHATTAN_MIN_LAND_Y = 2.0;
const SEAWALL_BOTTOM_Y = -2.5;
const HARBOR_SEABED_Y = -2.55;
const OUTER_WATERFRONT_Y = 3.2;

// Coastline resampling & interior grid resolutions
const MANHATTAN_MAX_BOUNDARY_EDGE_M = 56;
const OUTER_MAX_BOUNDARY_EDGE_M = 280;
const OUTER_GRID_STEP_M = 360;
const NJ_GRID_STEP_M = 240;

// Waterfront fender piling spacing & hard instance cap (keeps piers crisp without excess vertices)
const PILING_SPACING = 76.0;
const PIER_PILING_SPACING = 40.0;
const MAX_WATERFRONT_PILINGS = 900;

// O(1) land classification raster grid (20m resolution across NYC metro)
const LAND_GRID_MIN_X = -12000;
const LAND_GRID_MAX_X = 14000;
const LAND_GRID_MIN_Z = -17000;
const LAND_GRID_MAX_Z = 14000;
const LAND_GRID_CELL_M = 20;
const LAND_GRID_INV_CELL = 1 / LAND_GRID_CELL_M;
const LAND_GRID_COLS = Math.ceil((LAND_GRID_MAX_X - LAND_GRID_MIN_X) / LAND_GRID_CELL_M);
const LAND_GRID_ROWS = Math.ceil((LAND_GRID_MAX_Z - LAND_GRID_MIN_Z) / LAND_GRID_CELL_M);

const LAND_CLASS_WATER = 0;
const LAND_CLASS_MANHATTAN = 1;
const LAND_CLASS_OUTER_NYC = 2;
const LAND_CLASS_NJ = 3;

// Real-world WGS84 [lat, lon] waypoints along the New Jersey Hudson River shoreline
// (South to North: Bayonne -> Liberty State Park -> Jersey City -> Hoboken -> Weehawken -> Fort Lee -> Englewood Cliffs)
const NJ_HUDSON_SHORE_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.646, -74.118], // Bayonne South
  [40.654, -74.085], // Constable Hook
  [40.671, -74.072], // Port Jersey
  [40.688, -74.058], // Liberty State Park South
  [40.694, -74.052], // Liberty State Park (west of Liberty Island)
  [40.7015, -74.0445], // Liberty State Park North (west of Ellis Island)
  [40.7060, -74.0310], // Jersey City Paulus Hook / Morris Canal Pier
  [40.7165, -74.0285], // Jersey City Exchange Place / Harborside
  [40.7280, -74.0275], // Jersey City Newport Waterfront
  [40.7358, -74.0242], // Hoboken South / Lackawanna Terminal
  [40.7445, -74.0212], // Hoboken Pier A / Castle Point
  [40.7550, -74.0215], // Hoboken North
  [40.7660, -74.0170], // Weehawken Cove
  [40.7780, -74.0090], // Port Imperial
  [40.7900, -74.0020], // West New York
  [40.8030, -73.9940], // Guttenberg / North Bergen
  [40.8200, -73.9840], // Edgewater South
  [40.8360, -73.9740], // Edgewater North
  [40.8520, -73.9640], // Fort Lee (GW Bridge West)
  [40.8750, -73.9520], // Palisades Interstate Park
  [40.8980, -73.9420], // Englewood Cliffs
];

// Fallback real-world WGS84 Staten Island North/East shore (used if coast.bin excludes boroCode 5)
const STATEN_ISLAND_FALLBACK_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.648, -74.095], // New Brighton
  [40.644, -74.073], // St. George Ferry Terminal
  [40.625, -74.068], // Stapleton / Clifton
  [40.605, -74.055], // Fort Wadsworth (Verrazzano Narrows West)
  [40.580, -74.068], // South Beach
  [40.560, -74.110], // Midland Beach / inland
  [40.585, -74.160], // Todt Hill / Heartland
  [40.635, -74.165], // Mariners Harbor
  [40.645, -74.130], // Port Richmond
];

// Precomputed NJ shore polyline in world XZ (strictly descending in Z: South -> North)
const NJ_SHORE_XZ: ReadonlyArray<readonly [number, number]> = NJ_HUDSON_SHORE_LATLON.map(
  ([lat, lon]) => latLonToXZ(lat, lon)
);

// ---------------------------------------------------------------------------
// Geometry & Mesh Assembly Utilities
// ---------------------------------------------------------------------------

interface PreparedRing {
  xs: number[];
  zs: number[];
  area: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface BuiltPolygonSurface {
  xs: number[];
  zs: number[];
  /** Approximate distance to coastline in meters (0 on boundary, >= step inland) */
  coastDist: number[];
  tris: number[];
  ringCount: number;
}

interface GridSpec {
  originX: number;
  originZ: number;
  stepX: number;
  stepZ: number;
}

interface MergedBuffers {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  parkMasks?: number[];
  indices: number[];
}

interface ProceduralPBRSet {
  map: THREE.CanvasTexture | null;
  normalMap: THREE.CanvasTexture | null;
  roughnessMap: THREE.CanvasTexture | null;
}

function createMergedBuffers(): MergedBuffers {
  return {
    positions: [],
    normals: [],
    uvs: [],
    colors: [],
    indices: [],
  };
}

function finalizeMergedGeometry(
  buf: MergedBuffers,
  computeNormals: boolean
): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(buf.positions, 3));
  if (!computeNormals && buf.normals.length === buf.positions.length) {
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(buf.normals, 3));
  }
  if (buf.uvs.length > 0) {
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uvs, 2));
  }
  if (buf.colors.length > 0) {
    geom.setAttribute('color', new THREE.Float32BufferAttribute(buf.colors, 3));
  }
  if (buf.parkMasks && buf.parkMasks.length > 0) {
    geom.setAttribute('aParkMask', new THREE.Float32BufferAttribute(buf.parkMasks, 1));
  }
  if (buf.indices.length > 0) {
    const vertCount = buf.positions.length / 3;
    const indexArray =
      vertCount > 65535 ? new Uint32Array(buf.indices) : new Uint16Array(buf.indices);
    geom.setIndex(new THREE.BufferAttribute(indexArray, 1));
  }
  if (computeNormals) {
    geom.computeVertexNormals();
    // Guarantee any collinear/isolated vertex still carries a valid unit upward normal
    const normAttr = geom.getAttribute('normal');
    if (normAttr) {
      const arr = normAttr.array as Float32Array;
      for (let i = 0; i < arr.length; i += 3) {
        const lenSq = arr[i] * arr[i] + arr[i + 1] * arr[i + 1] + arr[i + 2] * arr[i + 2];
        if (lenSq < 0.01 || arr[i + 1] <= 0) {
          arr[i] = 0;
          arr[i + 1] = 1;
          arr[i + 2] = 0;
        }
      }
      normAttr.needsUpdate = true;
    }
  }
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Signed 2D orientation in XZ such that orientXZ(a, b, c) > 0
 * corresponds to an upward (+Y) face normal in Three.js (+X right, +Y up, +Z out).
 */
function orientXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number
): number {
  return (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
}

/**
 * Cleans duplicate points, enforces `area2 > 0` winding (so seawall normals point
 * strictly outward), and resamples boundary edges longer than `maxEdgeLen` only where
 * elevation varies (avoiding redundant collinear vertices that earcut would prune).
 */
function prepareAndResampleRing(
  ring: Float32Array,
  maxEdgeLen: number,
  sampleY?: (x: number, z: number) => number
): PreparedRing | null {
  const n = ring.length >> 1;
  if (n < 3) return null;

  const cleanX: number[] = [];
  const cleanZ: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2];
    const z = ring[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const prev = cleanX.length - 1;
    if (prev >= 0) {
      const dx = x - cleanX[prev];
      const dz = z - cleanZ[prev];
      if (dx * dx + dz * dz < 0.0625) continue; // < 0.25m duplicate
    }
    cleanX.push(x);
    cleanZ.push(z);
  }
  while (cleanX.length > 2) {
    const last = cleanX.length - 1;
    const dx = cleanX[last] - cleanX[0];
    const dz = cleanZ[last] - cleanZ[0];
    if (dx * dx + dz * dz < 0.0625) {
      cleanX.pop();
      cleanZ.pop();
    } else {
      break;
    }
  }
  if (cleanX.length < 3) return null;

  // Signed area2 = sum(x_i * z_{i+1} - x_{i+1} * z_i)
  let area2 = 0;
  const count = cleanX.length;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    area2 += cleanX[i] * cleanZ[j] - cleanX[j] * cleanZ[i];
  }
  if (Math.abs(area2) < 16.0) return null; // skip tiny < 8m^2 slivers

  if (area2 < 0) {
    cleanX.reverse();
    cleanZ.reverse();
    area2 = -area2;
  }

  const outX: number[] = [];
  const outZ: number[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const x0 = cleanX[i];
    const z0 = cleanZ[i];
    const x1 = cleanX[j];
    const z1 = cleanZ[j];
    outX.push(x0);
    outZ.push(z0);
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (z0 < minZ) minZ = z0;
    if (z0 > maxZ) maxZ = z0;

    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len > maxEdgeLen && sampleY) {
      const y0 = sampleY(x0, z0);
      const y1 = sampleY(x1, z1);
      const yMid = sampleY((x0 + x1) * 0.5, (z0 + z1) * 0.5);
      // Only subdivide straight edges when terrain elevation actually varies along the edge
      if (Math.abs(yMid - (y0 + y1) * 0.5) > 0.25) {
        const segs = Math.ceil(len / maxEdgeLen);
        const invSegs = 1 / segs;
        for (let s = 1; s < segs; s++) {
          const t = s * invSegs;
          outX.push(x0 + (x1 - x0) * t);
          outZ.push(z0 + (z1 - z0) * t);
        }
      }
    }
  }

  return { xs: outX, zs: outZ, area: area2 * 0.5, minX, maxX, minZ, maxZ };
}

/** Liang-Barsky 2D segment vs AABB intersection test. */
function segmentIntersectsAABB(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;

  if (Math.abs(dx) < 1e-9) {
    if (x0 < minX || x0 > maxX) return false;
  } else {
    const invDx = 1 / dx;
    let tNear = (minX - x0) * invDx;
    let tFar = (maxX - x0) * invDx;
    if (tNear > tFar) {
      const tmp = tNear;
      tNear = tFar;
      tFar = tmp;
    }
    if (tNear > t0) t0 = tNear;
    if (tFar < t1) t1 = tFar;
    if (t0 > t1) return false;
  }

  if (Math.abs(dz) < 1e-9) {
    if (z0 < minZ || z0 > maxZ) return false;
  } else {
    const invDz = 1 / dz;
    let tNear = (minZ - z0) * invDz;
    let tFar = (maxZ - z0) * invDz;
    if (tNear > tFar) {
      const tmp = tNear;
      tNear = tFar;
      tFar = tmp;
    }
    if (tNear > t0) t0 = tNear;
    if (tFar < t1) t1 = tFar;
    if (t0 > t1) return false;
  }

  return true;
}

/**
 * Watertight 1:1 Polygon + Regular Grid Surface Builder:
 *   1. Punches out all strictly-interior regular grid cells (aligned 1:1 with the LiDAR
 *      heightmap for Manhattan, or coarse metro grid for outer boroughs) using an exact
 *      clearance margin from the coastline boundary.
 *   2. Eliminates checkerboard corner pinches so every hole loop is strictly simple.
 *   3. Emits clean right-angled quad triangles for the entire interior grid.
 *   4. Uses `earcut` with the exact rectilinear grid loops as holes to stitch the narrow
 *      waterfront ribbon seamlessly between the coastline and interior grid (zero cracks,
 *      zero T-junctions, guaranteed +Y upward winding on every triangle!).
 */
function buildGridClippedPolygonSurface(
  prepared: PreparedRing,
  grid: GridSpec
): BuiltPolygonSurface | null {
  const ringX = prepared.xs;
  const ringZ = prepared.zs;
  const ringCount = ringX.length;
  if (ringCount < 3) return null;

  const { originX, originZ, stepX, stepZ } = grid;
  const invStepX = 1 / stepX;
  const invStepZ = 1 / stepZ;

  const cMin = Math.floor((prepared.minX - originX) * invStepX) - 1;
  const cMax = Math.ceil((prepared.maxX - originX) * invStepX) + 1;
  const rMin = Math.floor((prepared.minZ - originZ) * invStepZ) - 1;
  const rMax = Math.ceil((prepared.maxZ - originZ) * invStepZ) + 1;
  const cols = cMax - cMin;
  const rows = rMax - rMin;

  const xs = ringX.slice();
  const zs = ringZ.slice();
  const coastDist: number[] = new Array(ringCount).fill(0);
  const tris: number[] = [];

  // Helper to emit a triangle guaranteed to face strictly +Y even after Float32 quantization
  const pushUpwardTri = (a: number, b: number, c: number): void => {
    const ax = Math.fround(xs[a]);
    const az = Math.fround(zs[a]);
    const bx = Math.fround(xs[b]);
    const bz = Math.fround(zs[b]);
    const cx = Math.fround(xs[c]);
    const cz = Math.fround(zs[c]);
    const crossY = orientXZ(ax, az, bx, bz, cx, cz);
    if (Math.abs(crossY) < 0.05) return;
    if (crossY > 0) {
      tris.push(a, b, c);
    } else {
      tris.push(a, c, b);
    }
  };

  // Small polygons (piers, islets) that cannot enclose interior grid cells use direct earcut
  if (cols < 3 || rows < 3 || prepared.area < stepX * stepZ * 2.5) {
    const flat = new Float64Array(ringCount * 2);
    for (let i = 0; i < ringCount; i++) {
      flat[i * 2] = ringX[i];
      flat[i * 2 + 1] = ringZ[i];
    }
    const ear = earcut(flat, undefined, 2);
    for (let i = 0; i < ear.length; i += 3) {
      pushUpwardTri(ear[i], ear[i + 1], ear[i + 2]);
    }
    return tris.length >= 3 ? { xs, zs, coastDist, tris, ringCount } : null;
  }

  // Step 1: Mark all grid cells whose expanded clearance AABB intersects any coastline edge
  const cellBlocked = new Uint8Array(cols * rows);
  const marginX = Math.max(4.0, stepX * 0.22);
  const marginZ = Math.max(4.0, stepZ * 0.22);

  for (let i = 0; i < ringCount; i++) {
    const j = (i + 1) % ringCount;
    const x0 = ringX[i];
    const z0 = ringZ[i];
    const x1 = ringX[j];
    const z1 = ringZ[j];

    const eMinX = (x0 < x1 ? x0 : x1) - marginX;
    const eMaxX = (x0 > x1 ? x0 : x1) + marginX;
    const eMinZ = (z0 < z1 ? z0 : z1) - marginZ;
    const eMaxZ = (z0 > z1 ? z0 : z1) + marginZ;

    const cc0 = Math.max(0, Math.floor((eMinX - originX) * invStepX) - cMin);
    const cc1 = Math.min(cols - 1, Math.floor((eMaxX - originX) * invStepX) - cMin);
    const rr0 = Math.max(0, Math.floor((eMinZ - originZ) * invStepZ) - rMin);
    const rr1 = Math.min(rows - 1, Math.floor((eMaxZ - originZ) * invStepZ) - rMin);

    for (let r = rr0; r <= rr1; r++) {
      const cellZ0 = originZ + (rMin + r) * stepZ - marginZ;
      const cellZ1 = cellZ0 + stepZ + marginZ * 2;
      const rowOff = r * cols;
      for (let c = cc0; c <= cc1; c++) {
        if (cellBlocked[rowOff + c]) continue;
        const cellX0 = originX + (cMin + c) * stepX - marginX;
        const cellX1 = cellX0 + stepX + marginX * 2;
        if (segmentIntersectsAABB(x0, z0, x1, z1, cellX0, cellX1, cellZ0, cellZ1)) {
          cellBlocked[rowOff + c] = 1;
        }
      }
    }
  }

  // Step 2: Fast scanline fill of polygon cell centers; keep only unblocked strictly-interior cells
  const cellInside = new Uint8Array(cols * rows);
  const xHits: number[] = [];
  let insideCount = 0;

  for (let r = 1; r < rows - 1; r++) {
    const wz = originZ + (rMin + r + 0.5) * stepZ;
    xHits.length = 0;
    for (let i = 0, j = ringCount - 1; i < ringCount; j = i++) {
      const zi = ringZ[i];
      const zj = ringZ[j];
      if ((zi <= wz && zj > wz) || (zj <= wz && zi > wz)) {
        const t = (wz - zi) / (zj - zi);
        xHits.push(ringX[i] + t * (ringX[j] - ringX[i]));
      }
    }
    if (xHits.length < 2) continue;
    xHits.sort((a, b) => a - b);

    const rowOff = r * cols;
    for (let k = 0; k + 1 < xHits.length; k += 2) {
      const cStart = Math.max(1, Math.ceil((xHits[k] - originX) * invStepX - 0.5) - cMin);
      const cEnd = Math.min(cols - 2, Math.floor((xHits[k + 1] - originX) * invStepX - 0.5) - cMin);
      for (let c = cStart; c <= cEnd; c++) {
        if (cellBlocked[rowOff + c] === 0) {
          cellInside[rowOff + c] = 1;
          insideCount++;
        }
      }
    }
  }

  // Fallback to direct earcut if polygon is too narrow to enclose interior grid cells
  if (insideCount === 0) {
    const flat = new Float64Array(ringCount * 2);
    for (let i = 0; i < ringCount; i++) {
      flat[i * 2] = ringX[i];
      flat[i * 2 + 1] = ringZ[i];
    }
    const ear = earcut(flat, undefined, 2);
    for (let i = 0; i < ear.length; i += 3) {
      pushUpwardTri(ear[i], ear[i + 1], ear[i + 2]);
    }
    return tris.length >= 3 ? { xs, zs, coastDist, tris, ringCount } : null;
  }

  // Step 3: Remove checkerboard diagonal corner pinches so every hole loop has degree-2 vertices
  let hadPinch = true;
  let pinchGuard = 0;
  while (hadPinch && pinchGuard < 8) {
    hadPinch = false;
    pinchGuard++;
    for (let r = 1; r < rows; r++) {
      for (let c = 1; c < cols; c++) {
        const a = cellInside[(r - 1) * cols + (c - 1)];
        const b = cellInside[(r - 1) * cols + c];
        const d = cellInside[r * cols + (c - 1)];
        const e = cellInside[r * cols + c];
        if (a && e && !b && !d) {
          cellInside[r * cols + c] = 0;
          insideCount--;
          hadPinch = true;
        } else if (!a && !e && b && d) {
          cellInside[r * cols + (c - 1)] = 0;
          insideCount--;
          hadPinch = true;
        }
      }
    }
  }

  if (insideCount === 0) {
    const flat = new Float64Array(ringCount * 2);
    for (let i = 0; i < ringCount; i++) {
      flat[i * 2] = ringX[i];
      flat[i * 2 + 1] = ringZ[i];
    }
    const ear = earcut(flat, undefined, 2);
    for (let i = 0; i < ear.length; i += 3) {
      pushUpwardTri(ear[i], ear[i + 1], ear[i + 2]);
    }
    return tris.length >= 3 ? { xs, zs, coastDist, tris, ringCount } : null;
  }

  // Step 4: Allocate shared vertex indices for interior grid nodes and emit quad triangles
  const vCols = cols + 1;
  const vRows = rows + 1;
  const gridVertIdx = new Int32Array(vCols * vRows).fill(-1);

  const getGridVertex = (vc: number, vr: number, isBoundaryVert: boolean): number => {
    const gIdx = vr * vCols + vc;
    const existing = gridVertIdx[gIdx];
    if (existing >= 0) return existing;
    const idx = xs.length;
    xs.push(originX + (cMin + vc) * stepX);
    zs.push(originZ + (rMin + vr) * stepZ);
    coastDist.push(isBoundaryVert ? stepX * 0.7 : stepX * 1.6);
    gridVertIdx[gIdx] = idx;
    return idx;
  };

  // Directed boundary edges of interior grid union: startGridVert -> endGridVert
  const nextEdge = new Map<number, number>();
  const vertKey = (vc: number, vr: number): number => vr * vCols + vc;

  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      if (cellInside[rowOff + c] === 0) continue;

      const topEmpty = r === 0 || cellInside[(r - 1) * cols + c] === 0;
      const rightEmpty = c === cols - 1 || cellInside[rowOff + c + 1] === 0;
      const botEmpty = r === rows - 1 || cellInside[(r + 1) * cols + c] === 0;
      const leftEmpty = c === 0 || cellInside[rowOff + c - 1] === 0;

      const v00 = getGridVertex(c, r, topEmpty || leftEmpty);
      const v10 = getGridVertex(c + 1, r, topEmpty || rightEmpty);
      const v01 = getGridVertex(c, r + 1, botEmpty || leftEmpty);
      const v11 = getGridVertex(c + 1, r + 1, botEmpty || rightEmpty);

      // Guaranteed +Y upward winding: (v00, v01, v10) and (v10, v01, v11)
      pushUpwardTri(v00, v01, v10);
      pushUpwardTri(v10, v01, v11);

      // Record directed boundary half-edges (interior cell on right -> area2 > 0 for outer holes)
      if (topEmpty) nextEdge.set(vertKey(c, r), vertKey(c + 1, r));
      if (rightEmpty) nextEdge.set(vertKey(c + 1, r), vertKey(c + 1, r + 1));
      if (botEmpty) nextEdge.set(vertKey(c + 1, r + 1), vertKey(c, r + 1));
      if (leftEmpty) nextEdge.set(vertKey(c, r + 1), vertKey(c, r));
    }
  }

  // Step 5: Trace closed rectilinear loops around the interior grid components
  const visited = new Set<number>();
  const outerHoleLoops: number[][] = []; // mesh vertex indices for earcut hole loops
  const innerPocketLoops: number[][] = []; // any enclosed 0-pockets inside grid

  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;
    const loopVerts: number[] = [];
    let cur: number | undefined = startKey;
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const meshIdx = gridVertIdx[cur];
      if (meshIdx >= 0) loopVerts.push(meshIdx);
      cur = nextEdge.get(cur);
    }
    if (loopVerts.length < 3) continue;

    // Classify loop by signed area: area2 > 0 => hole punched out of outer polygon;
    // area2 < 0 => interior 0-pocket completely enclosed inside the grid.
    let area2 = 0;
    const m = loopVerts.length;
    for (let i = 0; i < m; i++) {
      const a = loopVerts[i];
      const b = loopVerts[(i + 1) % m];
      area2 += xs[a] * zs[b] - xs[b] * zs[a];
    }
    if (area2 > 0) {
      outerHoleLoops.push(loopVerts);
    } else if (area2 < 0) {
      innerPocketLoops.push(loopVerts);
    }
  }

  // Step 6: Earcut the watertight waterfront ribbon (outer coast + rectilinear grid hole loops)
  const earVertToMesh: number[] = [];
  const earCoords: number[] = [];
  const holeIndices: number[] = [];

  for (let i = 0; i < ringCount; i++) {
    earVertToMesh.push(i);
    earCoords.push(xs[i], zs[i]);
  }
  for (const loop of outerHoleLoops) {
    holeIndices.push(earVertToMesh.length);
    for (let i = 0; i < loop.length; i++) {
      const mv = loop[i];
      earVertToMesh.push(mv);
      earCoords.push(xs[mv], zs[mv]);
    }
  }

  const ribbonTris = earcut(earCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  for (let i = 0; i < ribbonTris.length; i += 3) {
    const a = earVertToMesh[ribbonTris[i]];
    const b = earVertToMesh[ribbonTris[i + 1]];
    const c = earVertToMesh[ribbonTris[i + 2]];
    pushUpwardTri(a, b, c);
  }

  // Triangulate any enclosed interior 0-pockets seamlessly
  for (const pocket of innerPocketLoops) {
    const pCoords = new Float64Array(pocket.length * 2);
    for (let i = 0; i < pocket.length; i++) {
      pCoords[i * 2] = xs[pocket[i]];
      pCoords[i * 2 + 1] = zs[pocket[i]];
    }
    const pTris = earcut(pCoords, undefined, 2);
    for (let i = 0; i < pTris.length; i += 3) {
      pushUpwardTri(pocket[pTris[i]], pocket[pTris[i + 1]], pocket[pTris[i + 2]]);
    }
  }

  return tris.length >= 3 ? { xs, zs, coastDist, tris, ringCount } : null;
}

// ---------------------------------------------------------------------------
// Analytic Geography: NJ Shore, Palisades Cliffs & Outer Borough Elevation
// ---------------------------------------------------------------------------

/** Returns exact NJ Hudson shoreline X coordinate at world Z (O(log N) binary search). */
function getNjShoreX(z: number): number {
  const pts = NJ_SHORE_XZ;
  const last = pts.length - 1;
  if (z >= pts[0][1]) return pts[0][0];
  if (z <= pts[last][1]) return pts[last][0];

  // pts Z is strictly descending (South +11154 -> North -16600)
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (z <= pts[mid][1]) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const z0 = pts[lo][1];
  const z1 = pts[hi][1];
  const t = (z - z0) / (z1 - z0);
  return pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/** Lightweight deterministic topographic undulation (zero allocations). */
function topoNoise(x: number, z: number): number {
  const s1 = Math.sin(x * 0.00073 + z * 0.00051);
  const s2 = Math.cos(x * 0.00127 - z * 0.00109 + 1.4);
  const s3 = Math.sin(x * 0.00241 + z * 0.00213 + 0.7);
  return 0.5 + 0.25 * s1 + 0.16 * s2 + 0.09 * s3;
}

/**
 * Exact elevation function for outer boroughs (Brooklyn, Queens, Bronx, Staten Island)
 * and New Jersey. Keeps waterfront & outer skyline cluster zones cleanly grounded at 3.0m
 * while raising authentic Hudson Palisades basalt cliffs across from Upper Manhattan.
 */
function sampleOuterLandHeight(x: number, z: number, isNJ: boolean): number {
  if (isNJ) {
    const shoreX = getNjShoreX(z);
    const distInland = shoreX - x; // positive west of Hudson River
    if (distInland <= 45) return OUTER_WATERFRONT_Y;

    // North of Weehawken (z < -1600), the iconic Hudson Palisades basalt cliffs rise!
    const palisadesLatFactor = smoothstep(-1600, -4400, z);
    const cliffSlope = smoothstep(45, 360, distInland);
    const ridgeFalloff = 1.0 - 0.35 * smoothstep(900, 3200, distInland);
    const cliffHeight =
      palisadesLatFactor * cliffSlope * ridgeFalloff * (46.0 + 24.0 * topoNoise(x, z));

    // Gentle inland NJ terrace behind Jersey City Heights / Hoboken
    const jcHeights =
      smoothstep(850, 2200, distInland) *
      smoothstep(6500, 1500, z) *
      (10.0 + 10.0 * topoNoise(x + 900, z - 400));

    return OUTER_WATERFRONT_Y + cliffHeight + jcHeights;
  }

  // Staten Island gentle hills (Todt Hill / St. George bluff)
  if (z > 10500 && x < -5000) {
    const inland = smoothstep(10800, 14000, z) * smoothstep(-5400, -7600, x);
    return OUTER_WATERFRONT_Y + inland * (14.0 + 20.0 * topoNoise(x, z));
  }

  // Bronx hills (Riverdale / Highbridge / Morris Heights north of Harlem River)
  if (z < -5600 && x > 4400) {
    const distEast = smoothstep(5000, 7400, x) * smoothstep(-5600, -7500, z);
    return OUTER_WATERFRONT_Y + distEast * (8.0 + 16.0 * topoNoise(x * 1.1, z * 1.1));
  }

  // Brooklyn & Queens: keep skyline waterfronts flush at 3.0m, gentle rise deeper inland
  const inlandEast = smoothstep(4500, 8200, x);
  const inlandSouth = smoothstep(7400, 11200, z);
  const inlandBlend = inlandEast > inlandSouth ? inlandEast : inlandSouth;
  if (inlandBlend <= 0.001) return OUTER_WATERFRONT_Y;
  return OUTER_WATERFRONT_Y + inlandBlend * (5.0 + 12.0 * topoNoise(x, z));
}

/** Builds the 1:1 WGS84 New Jersey western shoreline landmass polygon. */
function buildNewJerseyPolygon(): CoastPolygon {
  const westEdgeX = -18000;
  const ringPts: Array<readonly [number, number]> = [];
  for (const pt of NJ_SHORE_XZ) {
    ringPts.push(pt);
  }
  const northZ = NJ_SHORE_XZ[NJ_SHORE_XZ.length - 1][1];
  const southZ = NJ_SHORE_XZ[0][1];
  ringPts.push([westEdgeX, northZ]);
  ringPts.push([westEdgeX, (northZ + southZ) * 0.5]);
  ringPts.push([westEdgeX, southZ]);

  const ring = new Float32Array(ringPts.length * 2);
  for (let i = 0; i < ringPts.length; i++) {
    ring[i * 2] = ringPts[i][0];
    ring[i * 2 + 1] = ringPts[i][1];
  }
  return { boroCode: 6, ring }; // internal code 6 = New Jersey
}

/** Builds the 1:1 WGS84 Staten Island North/East shore fallback polygon. */
function buildStatenIslandFallbackPolygon(): CoastPolygon {
  const ring = new Float32Array(STATEN_ISLAND_FALLBACK_LATLON.length * 2);
  for (let i = 0; i < STATEN_ISLAND_FALLBACK_LATLON.length; i++) {
    const [x, z] = latLonToXZ(
      STATEN_ISLAND_FALLBACK_LATLON[i][0],
      STATEN_ISLAND_FALLBACK_LATLON[i][1]
    );
    ring[i * 2] = x;
    ring[i * 2 + 1] = z;
  }
  return { boroCode: 5, ring };
}

// ---------------------------------------------------------------------------
// Fast Scanline Polygon Rasterizer (for O(1) Land / Water Classification)
// ---------------------------------------------------------------------------

function rasterizePolygonToGrid(ring: Float32Array, grid: Uint8Array, value: number): void {
  const n = ring.length >> 1;
  if (n < 3) return;

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = ring[i * 2 + 1];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const rStart = Math.max(0, Math.floor((minZ - LAND_GRID_MIN_Z) * LAND_GRID_INV_CELL));
  const rEnd = Math.min(LAND_GRID_ROWS - 1, Math.ceil((maxZ - LAND_GRID_MIN_Z) * LAND_GRID_INV_CELL));
  if (rStart > rEnd) return;

  const xHits: number[] = [];

  for (let r = rStart; r <= rEnd; r++) {
    const wz = LAND_GRID_MIN_Z + (r + 0.5) * LAND_GRID_CELL_M;
    xHits.length = 0;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const zi = ring[i * 2 + 1];
      const zj = ring[j * 2 + 1];
      if ((zi <= wz && zj > wz) || (zj <= wz && zi > wz)) {
        const xi = ring[i * 2];
        const xj = ring[j * 2];
        const t = (wz - zi) / (zj - zi);
        xHits.push(xi + t * (xj - xi));
      }
    }

    if (xHits.length < 2) continue;
    xHits.sort((a, b) => a - b);

    const rowOffset = r * LAND_GRID_COLS;
    for (let k = 0; k + 1 < xHits.length; k += 2) {
      const c0 = Math.max(0, Math.floor((xHits[k] - LAND_GRID_MIN_X) * LAND_GRID_INV_CELL));
      const c1 = Math.min(
        LAND_GRID_COLS - 1,
        Math.floor((xHits[k + 1] - LAND_GRID_MIN_X) * LAND_GRID_INV_CELL)
      );
      for (let c = c0; c <= c1; c++) {
        const idx = rowOffset + c;
        if (value === LAND_CLASS_MANHATTAN || grid[idx] === LAND_CLASS_WATER) {
          grid[idx] = value;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Procedural Film-Reference PBR Texture Synthesis (Albedo + Normal + Roughness)
// ---------------------------------------------------------------------------

/** Fast inlined 2D integer hash returning [0, 1] with zero closure overhead. */
function fastHash2D(x: number, y: number, seed: number): number {
  let h = (Math.imul(x + 374761393, 668265263) ^ Math.imul(y + 1274126177, 2246822519) ^ seed) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

/** Fast tileable value noise with power-of-two period (bitmask wrap, zero modulo). */
function tileableNoisePow2(x: number, y: number, period: number, seed: number): number {
  const mask = period - 1;
  const gx = x * period;
  const gy = y * period;
  const ix = gx | 0;
  const iy = gy | 0;
  const fx = gx - ix;
  const fy = gy - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const x0 = ix & mask;
  const y0 = iy & mask;
  const x1 = (x0 + 1) & mask;
  const y1 = (y0 + 1) & mask;

  const n00 = fastHash2D(x0, y0, seed);
  const n10 = fastHash2D(x1, y0, seed);
  const n01 = fastHash2D(x0, y1, seed);
  const n11 = fastHash2D(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * ux;
  const nx1 = n01 + (n11 - n01) * ux;
  return nx0 + (nx1 - nx0) * uy;
}

const EMPTY_PBR_SET: ProceduralPBRSet = {
  map: null,
  normalMap: null,
  roughnessMap: null,
};

function createCanvasTextureFromRGBA(
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  isColor: boolean,
  wrapT: THREE.Wrapping = THREE.RepeatWrapping
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = wrapT;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Derives a crisp tangent-space normal map from a heightfield via Sobel filter. */
function buildNormalMapFromHeight(
  size: number,
  height: Float32Array,
  strength: number,
  wrapY = true
): THREE.CanvasTexture | null {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const mask = size - 1;

  for (let y = 0; y < size; y++) {
    const ym1 = wrapY ? (y - 1) & mask : Math.max(0, y - 1);
    const yp1 = wrapY ? (y + 1) & mask : Math.min(mask, y + 1);
    for (let x = 0; x < size; x++) {
      const xm1 = (x - 1) & mask;
      const xp1 = (x + 1) & mask;

      const tl = height[ym1 * size + xm1];
      const t = height[ym1 * size + x];
      const tr = height[ym1 * size + xp1];
      const l = height[y * size + xm1];
      const r = height[y * size + xp1];
      const bl = height[yp1 * size + xm1];
      const b = height[yp1 * size + x];
      const br = height[yp1 * size + xp1];

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const o = (y * size + x) * 4;
      rgba[o] = Math.round((nx * 0.5 + 0.5) * 255);
      rgba[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      rgba[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      rgba[o + 3] = 255;
    }
  }

  return createCanvasTextureFromRGBA(
    size,
    size,
    rgba,
    false,
    wrapY ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping
  );
}

/**
 * Synthesizes seamless 512x512 urban Manhattan dark asphalt & concrete city-block grid
 * PBR textures (Albedo + Sobel Normal + Roughness), aligned 1:1 to Manhattan's 29° street grid
 * (160m x 160m tile = 2 authentic 80m cross-street blocks with dark warm-charcoal asphalt
 * roadways, granite curbs, scored NYC concrete sidewalks, and dark urban lot/alley interiors).
 * Strictly warm-neutral charcoal palette (R >= G > B) so Golden Hour & Midday sky ambient
 * NEVER imparts a purple-grey tint.
 */
function createManhattanSubstratePBR(): ProceduralPBRSet {
  if (typeof document === 'undefined') return EMPTY_PBR_SET;
  const size = 512;
  const invSize = 1 / size;
  const albedo = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    // 2 cross-street blocks along V (each 80m = 0.5 in V)
    const blkV = (v * 2.0) % 1;
    const blkIdxV = Math.floor(v * 2.0) & 1;
    // Cross-street dark asphalt corridor (~13m wide at block boundary)
    const crossStreetDist = Math.min(blkV, 1.0 - blkV);
    const inCrossStreet = crossStreetDist < 0.082;
    const inCrossCurb = !inCrossStreet && crossStreetDist < 0.092;
    const inCrossWalk = !inCrossStreet && !inCrossCurb && crossStreetDist < 0.145;

    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const idx = rowOff + x;

      // Primary wide avenue corridor at u ~ 0/1 (~22m wide) + narrower mid-block service street at u ~ 0.5 (~10m wide)
      const aveDist = Math.min(u, 1.0 - u);
      const midStDist = Math.abs(u - 0.5);
      const inAvenue = aveDist < 0.068;
      const inMidStreet = midStDist < 0.032;
      const inStreet = inCrossStreet || inAvenue || inMidStreet;

      const inAveCurb = !inAvenue && aveDist < 0.078;
      const inMidCurb = !inMidStreet && midStDist < 0.040;
      const inCurb = !inStreet && (inCrossCurb || inAveCurb || inMidCurb);

      const inAveWalk = !inAvenue && !inAveCurb && aveDist < 0.122;
      const inMidWalk = !inMidStreet && !inMidCurb && midStDist < 0.072;
      const inSidewalk = !inStreet && !inCurb && (inCrossWalk || inAveWalk || inMidWalk);

      const macro = tileableNoisePow2(u, v, 8, 104729);
      const mid = tileableNoisePow2(u, v, 32, 224737);
      const fine = tileableNoisePow2(u, v, 128, 334911);
      const grain = fastHash2D(x, y, 224737);
      const grit = (fine - 0.5) * 14 + (grain - 0.5) * 12;

      let r = 64;
      let g = 61;
      let b = 56;
      let hVal = 0.45;
      let rRough = 0.94;

      if (inStreet) {
        // Dark weathered NYC basalt-aggregate warm-charcoal asphalt (matches roadAsphalt cleanly)
        const patch = smoothstep(0.28, 0.74, macro * 0.6 + mid * 0.4);
        // Subtle wheel-track sheen along avenue/cross-street lanes
        const aveLaneD = (aveDist - 0.032) * 58;
        const crossLaneD = (crossStreetDist - 0.042) * 52;
        const laneWear = inAvenue
          ? Math.exp(-aveLaneD * aveLaneD)
          : inCrossStreet
            ? Math.exp(-crossLaneD * crossLaneD)
            : 0.0;
        // Subtle tar crack webbing
        const crackNoise = Math.abs(tileableNoisePow2(u + 0.13, v + 0.27, 16, 449173) - 0.5);
        const tarCrack = crackNoise < 0.016 ? (0.016 - crackNoise) / 0.016 : 0.0;

        const base = 44 + (patch - 0.5) * 11 + grit * 0.65 - laneWear * 5 - tarCrack * 9;
        r = base * 1.03;
        g = base * 1.00;
        b = base * 0.93;
        hVal = 0.14 + fine * 0.12 + grain * 0.08 + tarCrack * 0.06 - laneWear * 0.03;
        rRough = 0.91 - laneWear * 0.09 - tarCrack * 0.16 + (grain - 0.5) * 0.06;
      } else if (inCurb) {
        // Dressed NYC granite curbstone edging every city block
        const curbJoint = ((u * 48) % 1 < 0.06 || (v * 48) % 1 < 0.06) ? 1.0 : 0.0;
        const base = 86 + (mid - 0.5) * 14 + grit * 0.5 - curbJoint * 20;
        r = base * 1.03;
        g = base * 1.00;
        b = base * 0.94;
        hVal = 0.72 + fine * 0.08 - curbJoint * 0.24;
        rRough = 0.93 + curbJoint * 0.05;
      } else if (inSidewalk) {
        // Scored warm-neutral Manhattan concrete sidewalk flags (2.5m slabs)
        const su = (u * 64) % 1;
        const sv = (v * 64) % 1;
        const flagJoint = su < 0.055 || su > 0.945 || sv < 0.055 || sv > 0.945 ? 1.0 : 0.0;
        const flagHash = fastHash2D(Math.floor(u * 64) & 63, Math.floor(v * 64) & 63, 519221);
        const grime = (macro - 0.5) * 12;
        const base = 83 + (flagHash - 0.5) * 13 + grime + grit * 0.55 - flagJoint * 21;
        r = base * 1.04;
        g = base * 1.00;
        b = base * 0.93;
        hVal = 0.62 + (flagHash - 0.5) * 0.06 + fine * 0.10 - flagJoint * 0.28;
        rRough = 0.95 + (flagHash - 0.5) * 0.05 + flagJoint * 0.04;
      } else {
        // City-block interior urban fabric: dark concrete lots, recessed service alleys,
        // courtyard paving & building footprint pads snapped cleanly to inner sidewalk edges
        const subBlockU = u < 0.5 ? 0 : 1;
        const innerU = subBlockU === 0
          ? (u - 0.122) / (0.428 - 0.122)
          : (u - 0.572) / (0.878 - 0.572);
        const innerV = (blkV - 0.145) / (0.855 - 0.145);
        const clampedU = innerU < 0 ? 0 : innerU > 0.9999 ? 0.9999 : innerU;
        const clampedV = innerV < 0 ? 0 : innerV > 0.9999 ? 0.9999 : innerV;

        const lotCol = Math.floor(clampedU * 4);
        const lotRow = Math.floor(clampedV * 3);
        const lotFx = clampedU * 4 - lotCol;
        const lotFy = clampedV * 3 - lotRow;
        const lotSeam = lotFx < 0.04 || lotFx > 0.96 || lotFy < 0.045 || lotFy > 0.955 ? 1.0 : 0.0;
        const lotHash = fastHash2D(lotCol + subBlockU * 17, lotRow + blkIdxV * 23, 661091);
        const lotWarm = (fastHash2D(lotCol * 3 + subBlockU * 11 + 5, lotRow * 5 + blkIdxV * 7 + 7, 719333) - 0.5) * 10;

        // Subtle concrete scoring inside each lot pad
        const padJoint = ((u * 48) % 1 < 0.038 || (v * 48) % 1 < 0.038) ? 0.5 : 0.0;
        const isDarkAlley = lotHash < 0.24;
        const base = isDarkAlley
          ? 52 + (macro - 0.5) * 11 + grit * 0.6 - lotSeam * 14
          : 66 + (lotHash - 0.5) * 20 + (macro - 0.5) * 13 + grit * 0.62 - lotSeam * 18 - padJoint * 10;

        r = base * 1.04 + lotWarm * 0.35;
        g = base * 1.00 + lotWarm * 0.12;
        b = base * 0.92 - lotWarm * 0.22;
        hVal = (isDarkAlley ? 0.32 : 0.52 + lotHash * 0.22) + fine * 0.10 - lotSeam * 0.26 - padJoint * 0.12;
        rRough = 0.93 + (1.0 - lotHash) * 0.06 + lotSeam * 0.04;
      }

      height[idx] = hVal;
      const o = idx * 4;
      albedo[o] = Math.max(16, Math.min(255, Math.round(r)));
      albedo[o + 1] = Math.max(16, Math.min(255, Math.round(g)));
      albedo[o + 2] = Math.max(14, Math.min(255, Math.round(b)));
      albedo[o + 3] = 255;

      const rByte = Math.max(198, Math.min(255, Math.round(rRough * 255)));
      rough[o] = rByte;
      rough[o + 1] = rByte;
      rough[o + 2] = rByte;
      rough[o + 3] = 255;
    }
  }

  return {
    map: createCanvasTextureFromRGBA(size, size, albedo, true),
    normalMap: buildNormalMapFromHeight(size, height, 1.85, true),
    roughnessMap: createCanvasTextureFromRGBA(size, size, rough, false),
  };
}

/**
 * Synthesizes 256x256 NYC Waterfront Concrete/Granite Seawall PBR textures.
 * V maps world elevation [-2.5m .. +3.5m] -> [0 .. 1], anchoring the dark glossy
 * tidal algae & wet splash band cleanly at sea level y = 0.0m around the entire island.
 */
function createSeawallPBR(): ProceduralPBRSet {
  if (typeof document === 'undefined') return EMPTY_PBR_SET;
  const size = 256;
  const invSize = 1 / size;
  const albedo = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = 1.0 - y / (size - 1);
    const worldY = SEAWALL_BOTTOM_Y + v * 6.0;
    const courseRow = Math.floor(v * 10.0);
    const courseFrac = (v * 10.0) % 1;
    const stagger = (courseRow & 1) * 0.5;
    const mortarH = courseFrac < 0.05 || courseFrac > 0.95;
    const runoffV = smoothstep(0.2, 1.0, v) * 0.22;
    const rowOff = y * size;

    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const idx = rowOff + x;

      const macro = tileableNoisePow2(u, v, 8, 350377);
      const stone = tileableNoisePow2(u, v, 32, 511123);
      const micro = fastHash2D(x, y, 350377);

      const blockFrac = (u * 8.0 + stagger) % 1;
      const seam = mortarH || blockFrac < 0.03 || blockFrac > 0.97 ? 1.0 : 0.0;

      const streakNoise = tileableNoisePow2(u, 0.25, 16, 511123);
      const runoff = smoothstep(0.62, 0.92, streakNoise) * runoffV;

      const waterlineWave = (macro - 0.5) * 0.28 + (stone - 0.5) * 0.12;
      const wy = worldY + waterlineWave;
      const wetFactor = 1.0 - smoothstep(-0.15, 0.55, wy);
      const algaeBand = smoothstep(-1.1, -0.1, wy) * (1.0 - smoothstep(0.05, 0.65, wy));
      const splashDamp = 1.0 - smoothstep(0.35, 1.35, wy);

      const blockTint = (fastHash2D(Math.floor(u * 8.0 + stagger) & 7, courseRow, 511123) - 0.5) * 18;
      height[idx] = 0.55 + stone * 0.25 + micro * 0.15 - seam * 0.45;

      let r = 136 + blockTint + (macro - 0.5) * 20 + (micro - 0.5) * 14 - seam * 38;
      let g = 134 + blockTint + (macro - 0.5) * 18 + (micro - 0.5) * 14 - seam * 38;
      let b = 128 + blockTint + (macro - 0.5) * 16 + (micro - 0.5) * 14 - seam * 36;

      r *= 1.0 - runoff;
      g *= 1.0 - runoff;
      b *= 1.0 - runoff * 0.9;

      const dampMul = 1.0 - splashDamp * 0.26;
      r *= dampMul;
      g *= dampMul;
      b *= dampMul;

      r = r * (1.0 - wetFactor * 0.56) - algaeBand * 16;
      g = g * (1.0 - wetFactor * 0.48) + algaeBand * 4;
      b = b * (1.0 - wetFactor * 0.55) - algaeBand * 14;

      const o = idx * 4;
      albedo[o] = Math.max(12, Math.min(255, Math.round(r)));
      albedo[o + 1] = Math.max(14, Math.min(255, Math.round(g)));
      albedo[o + 2] = Math.max(12, Math.min(255, Math.round(b)));
      albedo[o + 3] = 255;

      const rLinear = 0.86 - splashDamp * 0.24 - wetFactor * 0.36 + seam * 0.08 + (micro - 0.5) * 0.06;
      const rByte = Math.max(55, Math.min(250, Math.round(rLinear * 255)));
      rough[o] = rByte;
      rough[o + 1] = rByte;
      rough[o + 2] = rByte;
      rough[o + 3] = 255;
    }
  }

  return {
    map: createCanvasTextureFromRGBA(size, size, albedo, true, THREE.ClampToEdgeWrapping),
    normalMap: buildNormalMapFromHeight(size, height, 2.2, false),
    roughnessMap: createCanvasTextureFromRGBA(size, size, rough, false, THREE.ClampToEdgeWrapping),
  };
}

/**
 * Synthesizes seamless 512x512 NYC metro aerial urban charcoal-olive fabric PBR textures
 * for outer boroughs (Brooklyn, Queens, Bronx, Staten Island) & New Jersey so distant
 * landmasses blend naturally into the 15km aerial haze instead of looking like pale grey slabs.
 */
function createOuterBoroughFabricPBR(): ProceduralPBRSet {
  if (typeof document === 'undefined') return EMPTY_PBR_SET;
  const size = 512;
  const invSize = 1 / size;
  const albedo = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const by = v * 12.0;
    const biy = Math.floor(by) % 12;
    const fy = by - Math.floor(by);
    const isStreet = fy < 0.15 || fy > 0.85;
    const subY = Math.floor(fy * 4);
    const rowOff = y * size;

    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const idx = rowOff + x;

      const bx = u * 16.0;
      const bix = Math.floor(bx) & 15;
      const fx = bx - Math.floor(bx);

      const isRoad = isStreet || fx < 0.13 || fx > 0.87;
      const blockHash = fastHash2D(bix, biy, 611953);
      const lotHash = fastHash2D(bix * 4 + Math.floor(fx * 4), biy * 4 + subY, 777311);
      const macro = tileableNoisePow2(u, v, 8, 611953);
      const district = tileableNoisePow2(u, v, 4, 912347);
      const canopy = tileableNoisePow2(u, v, 32, 819227);
      const grain = fastHash2D(x, y, 777311);

      let r = 60;
      let g = 61;
      let b = 55;
      let hVal = 0.25;
      let rRough = 0.92;

      if (isRoad) {
        // Dark urban charcoal avenues & arterial streets
        const roadShade = 37 + (macro - 0.5) * 10 + (grain - 0.5) * 8;
        r = roadShade * 1.02;
        g = roadShade * 1.00;
        b = roadShade * 0.95;
        hVal = 0.08 + grain * 0.05;
        rRough = 0.88;
      } else if (blockHash > 0.78 || (district > 0.68 && blockHash > 0.58)) {
        // Deep realistic urban olive-forest parks, greenbelts & tree-lined neighborhoods
        const treeVar = (canopy - 0.5) * 16 + (macro - 0.5) * 12 + (grain - 0.5) * 10;
        r = 45 + treeVar * 0.8;
        g = 60 + treeVar * 1.05;
        b = 37 + treeVar * 0.65;
        hVal = 0.48 + canopy * 0.26 + grain * 0.12;
        rRough = 0.96;
      } else {
        // Darker realistic NYC outer-borough urban charcoal-olive rooftop & residential fabric
        const treeLining =
          (fx < 0.22 || fx > 0.78 || fy < 0.24 || fy > 0.76) && canopy > 0.44 ? 0.58 : 0.0;
        const roofWarmth = (lotHash - 0.5) * 16;
        const base =
          64 + (lotHash - 0.5) * 26 + (macro - 0.5) * 14 + (district - 0.5) * 12 + (grain - 0.5) * 10;
        r = base * 1.01 + roofWarmth * 0.35;
        g = base * 1.00 + roofWarmth * 0.12;
        b = base * 0.90 - roofWarmth * 0.22;
        if (treeLining > 0) {
          r = r + (45 - r) * treeLining;
          g = g + (59 - g) * treeLining;
          b = b + (37 - b) * treeLining;
        }
        hVal = 0.55 + lotHash * 0.36;
        rRough = 0.86 + lotHash * 0.12;
      }

      height[idx] = hVal;
      const o = idx * 4;
      albedo[o] = Math.max(18, Math.min(255, Math.round(r)));
      albedo[o + 1] = Math.max(20, Math.min(255, Math.round(g)));
      albedo[o + 2] = Math.max(16, Math.min(255, Math.round(b)));
      albedo[o + 3] = 255;

      const rb = Math.max(185, Math.min(255, Math.round(rRough * 255)));
      rough[o] = rb;
      rough[o + 1] = rb;
      rough[o + 2] = rb;
      rough[o + 3] = 255;
    }
  }

  return {
    map: createCanvasTextureFromRGBA(size, size, albedo, true),
    normalMap: buildNormalMapFromHeight(size, height, 2.2, true),
    roughnessMap: createCanvasTextureFromRGBA(size, size, rough, false),
  };
}

// ---------------------------------------------------------------------------
// Geographic Vertex Color Shading Helpers
// ---------------------------------------------------------------------------

const MANHATTAN_COS = Math.cos((29 * Math.PI) / 180);
const MANHATTAN_SIN = Math.sin((29 * Math.PI) / 180);

function computeManhattanVertexColor(
  x: number,
  y: number,
  z: number,
  distToCoastM: number,
  outRgb: [number, number, number]
): number {
  // Warm-neutral charcoal multiplier (R > G > B) neutralizes cool Golden Hour / Midday
  // sky ambient so Manhattan asphalt & concrete never show a purple-grey tint.
  const blockTone = (topoNoise(x * 3.4, z * 3.4) - 0.5) * 0.08;
  let r = 0.88 + blockTone;
  let g = 0.85 + blockTone * 0.9;
  let b = 0.78 + blockTone * 0.75;

  // Restrained weathered warm granite/concrete promenade rim along Hudson & East River esplanades
  const waterfront = 1.0 - smoothstep(3.5, 24.0, distToCoastM);
  r += waterfront * 0.09;
  g += waterfront * 0.085;
  b += waterfront * 0.065;

  // Central Park rotated axis (59th St -> 110th St)
  const cpx = x - 1350;
  const cpz = z + 3760;
  const cpU = cpx * MANHATTAN_COS + cpz * MANHATTAN_SIN;
  const cpV = -cpx * MANHATTAN_SIN + cpz * MANHATTAN_COS;
  const inCentralPark =
    (1.0 - smoothstep(370, 440, Math.abs(cpU))) * (1.0 - smoothstep(1950, 2060, Math.abs(cpV)));

  const inGovernors = x > -3500 && x < -2150 && z > 6050 && z < 7350 ? 0.65 : 0;
  const inRandalls = x > 4100 && x < 6100 && z > -6000 && z < -3550 ? 0.6 : 0;
  const inInwoodFortTryon = smoothstep(-10800, -12400, z) * smoothstep(26, 48, y) * 0.72;
  const parkBlend = Math.min(1, Math.max(inCentralPark, inGovernors, inRandalls, inInwoodFortTryon));

  if (parkBlend > 0.001) {
    // Rich deep woodland-turf fallback (shader further refines Central Park with procedural meadow/grove noise)
    r = r + (0.48 - r) * parkBlend;
    g = g + (0.86 - g) * parkBlend;
    b = b + (0.28 - b) * parkBlend;
  }

  // Subtle weathered Manhattan Schist stone tone on high Washington Heights / Morningside hills
  const highRidge = smoothstep(34, 66, y) * (1.0 - parkBlend * 0.55);
  if (highRidge > 0.001) {
    r += highRidge * 0.05;
    g += highRidge * 0.045;
    b += highRidge * 0.035;
  }

  outRgb[0] = r;
  outRgb[1] = g;
  outRgb[2] = b;
  return parkBlend;
}

function computeOuterVertexColor(
  x: number,
  y: number,
  z: number,
  isNJ: boolean,
  outRgb: [number, number, number]
): void {
  // Darker realistic urban charcoal-olive base so Brooklyn, Queens, Bronx & NJ
  // dissolve naturally into the 15km aerial haze instead of pale grey slabs.
  const nVar = (topoNoise(x * 1.4, z * 1.4) - 0.5) * 0.12;
  let r = 0.57 + nVar;
  let g = 0.59 + nVar * 1.05;
  let b = 0.50 + nVar * 0.8;

  if (isNJ && z < -1800) {
    const shoreX = getNjShoreX(z);
    const distInland = shoreX - x;
    const palisadesFactor = smoothstep(-1800, -4000, z);

    const cliffFace =
      palisadesFactor * smoothstep(40, 120, distInland) * (1.0 - smoothstep(230, 380, distInland));
    const ridgeForest = palisadesFactor * smoothstep(220, 420, distInland) * smoothstep(22, 46, y);

    if (cliffFace > 0.001) {
      // Dark weathered Hudson Palisades diabase basalt cliffs
      r = r + (0.28 - r) * cliffFace;
      g = g + (0.27 - g) * cliffFace;
      b = b + (0.25 - b) * cliffFace;
    }
    if (ridgeForest > 0.001) {
      // Deep dark olive-pine cliff crest woodland
      r = r + (0.26 - r) * ridgeForest * 0.85;
      g = g + (0.37 - g) * ridgeForest * 0.85;
      b = b + (0.21 - b) * ridgeForest * 0.85;
    }
  } else {
    const lush = smoothstep(6.5, 22.0, y) * 0.52;
    r = r + (0.38 - r) * lush;
    g = g + (0.46 - g) * lush;
    b = b + (0.32 - b) * lush;
  }

  outRgb[0] = r;
  outRgb[1] = g;
  outRgb[2] = b;
}

/**
 * Patches a terrain or seawall `MeshStandardMaterial` with:
 *   1. Smooth far-field-only vertical clearance lift beyond `liftStartM` (strictly 0.0m in the
 *      near-field streaming radius so roads, parks, vehicles & physics match to the millimeter!)
 *      guaranteeing 24-bit depth separation above `y = 0` harbor water at up to 20km viewing distance.
 *   2. Optional organic Central Park / island-park meadow & woodland fragment blending on Manhattan
 *      terrain so distant parklands never show city-block grid lines or flat pale-green slabs.
 */
function applyTerrainDepthAndParkShader(
  material: THREE.MeshStandardMaterial,
  cacheKey: string,
  liftStartM: number,
  liftEndM: number,
  liftMeters: number,
  onlyAboveY: boolean,
  enableParkBlend: boolean
): void {
  material.customProgramCacheKey = () => cacheKey;
  material.onBeforeCompile = (shader) => {
    const vertCommonExtra = enableParkBlend
      ? `attribute float aParkMask;\nvarying float vTerrainParkMask;\nvarying vec3 vTerrainWorldPos;\n`
      : ``;
    const vertBeginBody = onlyAboveY
      ? `vec3 transformed = vec3( position );
if (position.y > 0.5) {
  vec3 terrainWp = (modelMatrix * vec4(transformed, 1.0)).xyz;
  float terrainCamDist = length(terrainWp.xz - cameraPosition.xz);
  transformed.y += smoothstep(${liftStartM.toFixed(1)}, ${liftEndM.toFixed(1)}, terrainCamDist) * ${liftMeters.toFixed(2)};
}`
      : `vec3 transformed = vec3( position );
{
  vec3 terrainWp = (modelMatrix * vec4(transformed, 1.0)).xyz;
  float terrainCamDist = length(terrainWp.xz - cameraPosition.xz);
  transformed.y += smoothstep(${liftStartM.toFixed(1)}, ${liftEndM.toFixed(1)}, terrainCamDist) * ${liftMeters.toFixed(2)};
${enableParkBlend ? `  vTerrainWorldPos = terrainWp;\n  vTerrainParkMask = aParkMask;\n` : ''}}`;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertCommonExtra}`)
      .replace('#include <begin_vertex>', vertBeginBody);

    if (enableParkBlend) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying float vTerrainParkMask;
varying vec3 vTerrainWorldPos;
float terrainParkHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float terrainParkNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(terrainParkHash(i), terrainParkHash(i + vec2(1.0, 0.0)), u.x),
    mix(terrainParkHash(i + vec2(0.0, 1.0)), terrainParkHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
if (vTerrainParkMask > 0.002) {
  vec2 pkXZ = vTerrainWorldPos.xz;
  float pkMacro = terrainParkNoise(pkXZ * 0.0055);
  float pkGrove = terrainParkNoise(pkXZ * 0.022 + vec2(7.3, -4.1));
  float pkFine  = terrainParkNoise(pkXZ * 0.085 + vec2(-13.1, 9.7));
  float pkMix = clamp(pkMacro * 0.50 + pkGrove * 0.35 + pkFine * 0.15, 0.0, 1.0);
  // Linear Central Park woodland/lawn turf matched to near-field parks_grass (zero pale grey-green)
  vec3 pkCanopy = vec3(0.024, 0.064, 0.012);
  vec3 pkMeadow = vec3(0.056, 0.132, 0.024);
  vec3 pkEarth  = vec3(0.048, 0.052, 0.026);
  vec3 pkColor  = mix(pkCanopy, pkMeadow, smoothstep(0.24, 0.78, pkMix));
  pkColor = mix(pkColor, pkEarth, smoothstep(0.76, 0.96, pkGrove) * 0.28);
  diffuseColor.rgb = mix(diffuseColor.rgb, pkColor, smoothstep(0.02, 0.75, vTerrainParkMask));
}
`
        );
    }
  };
}

// ---------------------------------------------------------------------------
// Waterfront Detail Geometry Builders (Seawalls, Beveled Coping, Fender Pilings)
// ---------------------------------------------------------------------------

/**
 * Appends a watertight vertical concrete/granite seawall skirt along a prepared ring
 * (`area2 > 0`) dropping from `ringY` down to `SEAWALL_BOTTOM_Y` (-2.5m).
 */
function appendSeawallSkirt(
  buf: MergedBuffers,
  ringX: number[],
  ringZ: number[],
  ringY: number[]
): void {
  const n = ringX.length;
  if (n < 3) return;

  let accumU = 0;
  const uScale = 1 / 14.0;
  const vInvRange = 1 / 6.0;

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ringX[i];
    const z0 = ringZ[i];
    const y0 = ringY[i];
    const x1 = ringX[j];
    const z1 = ringZ[j];
    const y1 = ringY[j];

    const dx = x1 - x0;
    const dz = z1 - z0;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.05) continue;

    // Outward horizontal normal for area2 > 0 winding
    const nx = dz / segLen;
    const nz = -dx / segLen;

    const u0 = accumU * uScale;
    accumU += segLen;
    const u1 = accumU * uScale;

    const vTop0 = Math.min(1.0, (y0 - SEAWALL_BOTTOM_Y) * vInvRange);
    const vTop1 = Math.min(1.0, (y1 - SEAWALL_BOTTOM_Y) * vInvRange);

    const baseVert = buf.positions.length / 3;
    buf.positions.push(
      x0, y0, z0,
      x1, y1, z1,
      x1, SEAWALL_BOTTOM_Y, z1,
      x0, SEAWALL_BOTTOM_Y, z0
    );
    buf.normals.push(
      nx, 0, nz,
      nx, 0, nz,
      nx, 0, nz,
      nx, 0, nz
    );
    buf.uvs.push(
      u0, vTop0,
      u1, vTop1,
      u1, 0.0,
      u0, 0.0
    );
    buf.indices.push(
      baseVert, baseVert + 1, baseVert + 3,
      baseVert + 1, baseVert + 2, baseVert + 3
    );
  }
}

/**
 * Appends a multi-layered beveled granite waterfront coping capstone running cleanly
 * along Manhattan's bulkheads & piers (chamfered top edge, cantilevered overhang, drip edge).
 */
function appendBeveledGraniteCoping(
  buf: MergedBuffers,
  ringX: number[],
  ringZ: number[],
  ringY: number[]
): void {
  const n = ringX.length;
  if (n < 3) return;

  const profile: ReadonlyArray<readonly [number, number, number, number]> = [
    [-0.55, 0.02, -0.5, 0.866],
    [-0.44, 0.14, -0.15, 0.988],
    [0.14, 0.14, 0.15, 0.988],
    [0.24, 0.06, 0.94, 0.34],
    [0.24, -0.18, 0.98, -0.2],
    [0.0, -0.22, 0.0, -1.0],
  ];

  const miterX = new Float32Array(n);
  const miterZ = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    const next = (i + 1) % n;

    const dx0 = ringX[i] - ringX[prev];
    const dz0 = ringZ[i] - ringZ[prev];
    const l0 = Math.hypot(dx0, dz0) || 1;
    const nx0 = dz0 / l0;
    const nz0 = -dx0 / l0;

    const dx1 = ringX[next] - ringX[i];
    const dz1 = ringZ[next] - ringZ[i];
    const l1 = Math.hypot(dx1, dz1) || 1;
    const nx1 = dz1 / l1;
    const nz1 = -dx1 / l1;

    let mx = nx0 + nx1;
    let mz = nz0 + nz1;
    const mLen = Math.hypot(mx, mz);
    if (mLen < 0.25) {
      mx = nx1;
      mz = nz1;
    } else {
      mx /= mLen;
      mz /= mLen;
      const dot = Math.max(0.55, mx * nx1 + mz * nz1);
      const scale = Math.min(1.65, 1.0 / dot);
      mx *= scale;
      mz *= scale;
    }
    miterX[i] = mx;
    miterZ[i] = mz;
  }

  let accumU = 0;
  const pCount = profile.length;

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ringX[i];
    const z0 = ringZ[i];
    const y0 = ringY[i];
    const x1 = ringX[j];
    const z1 = ringZ[j];
    const y1 = ringY[j];
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    if (segLen < 0.2) continue;

    if (y0 > 9.0 && y1 > 9.0) {
      accumU += segLen;
      continue;
    }

    const nx = (z1 - z0) / segLen;
    const nz = -(x1 - x0) / segLen;
    const u0 = accumU * 0.25;
    accumU += segLen;
    const u1 = accumU * 0.25;

    for (let p = 0; p < pCount - 1; p++) {
      const [outA, dyA, nOutA, nUpA] = profile[p];
      const [outB, dyB, nOutB, nUpB] = profile[p + 1];

      const v0 = p / (pCount - 1);
      const v1 = (p + 1) / (pCount - 1);
      const baseVert = buf.positions.length / 3;

      buf.positions.push(
        x0 + miterX[i] * outA, y0 + dyA, z0 + miterZ[i] * outA,
        x1 + miterX[j] * outA, y1 + dyA, z1 + miterZ[j] * outA,
        x1 + miterX[j] * outB, y1 + dyB, z1 + miterZ[j] * outB,
        x0 + miterX[i] * outB, y0 + dyB, z0 + miterZ[i] * outB
      );
      buf.normals.push(
        nx * nOutA, nUpA, nz * nOutA,
        nx * nOutA, nUpA, nz * nOutA,
        nx * nOutB, nUpB, nz * nOutB,
        nx * nOutB, nUpB, nz * nOutB
      );
      buf.uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
      buf.indices.push(
        baseVert, baseVert + 1, baseVert + 3,
        baseVert + 1, baseVert + 2, baseVert + 3
      );
    }
  }
}

/**
 * Builds a lean, smooth-shaded chamfered timber fender piling (tapered shaft, iron binding
 * collar, beveled top dome) optimized for single-draw-call InstancedMesh rendering.
 */
function createWaterfrontFenderPilingGeometry(): THREE.BufferGeometry {
  const radialSegs = 10;
  const profile: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [0.24, 0.0, 0.14, 0.14, 0.12],  // submerged timber base
    [0.22, 0.52, 0.25, 0.22, 0.18], // tidal creosote waterline
    [0.21, 0.84, 0.38, 0.32, 0.25], // weathered timber shaft
    [0.235, 0.86, 0.23, 0.24, 0.26], // steel binding collar bottom
    [0.235, 0.92, 0.27, 0.28, 0.30], // steel binding collar top
    [0.175, 0.97, 0.42, 0.36, 0.29], // chamfered crown bevel
    [0.0, 1.0, 0.46, 0.40, 0.33],   // crown apex
  ];

  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const ringCount = profile.length;
  const stride = radialSegs + 1;

  for (let r = 0; r < ringCount; r++) {
    const [rad, yNorm, cr, cg, cb] = profile[r];
    for (let s = 0; s <= radialSegs; s++) {
      const u = s / radialSegs;
      const theta = u * Math.PI * 2;
      positions.push(Math.cos(theta) * rad, yNorm, Math.sin(theta) * rad);
      colors.push(cr, cg, cb);
      uvs.push(u, yNorm);
    }
  }

  for (let r = 0; r < ringCount - 1; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

// ---------------------------------------------------------------------------
// Network Binary Fetch Helper (with Magic Validation & BaseURL Fallback)
// ---------------------------------------------------------------------------

async function fetchBinaryWithMagic(
  baseUrl: string | undefined,
  fileName: string,
  expectedMagic: number
): Promise<ArrayBuffer> {
  const candidates: string[] = [];

  if (baseUrl === undefined || baseUrl.trim() === '') {
    candidates.push(`./world/${fileName}`);
    candidates.push(`/world/${fileName}`);
  } else {
    const clean = baseUrl.replace(/\/+$/, '');
    candidates.push(`${clean}/${fileName}`);
    if (!clean.endsWith('/world') && clean !== 'world') {
      candidates.push(
        clean === '' || clean === '.' ? `./world/${fileName}` : `${clean}/world/${fileName}`
      );
    }
  }

  let lastError: Error | null = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status} fetching ${url}`);
        continue;
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 8) {
        lastError = new Error(`Truncated binary (${buf.byteLength} bytes) at ${url}`);
        continue;
      }
      const magic = new DataView(buf).getUint32(0, true);
      if (magic !== expectedMagic) {
        lastError = new Error(`Unexpected magic 0x${magic.toString(16)} at ${url}`);
        continue;
      }
      return buf;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${fileName}`);
}

// ---------------------------------------------------------------------------
// Main Exported Class: TerrainAndCoast
// ---------------------------------------------------------------------------

export class TerrainAndCoast {
  readonly group: THREE.Group;

  private terrainMap: TerrainHeightmap | null = null;
  private manhattanCoastPolys: CoastPolygon[] = [];
  private landClassGrid: Uint8Array | null = null;

  // Cached terrain sampling reciprocals for O(1) bilinear lookup
  private invSpanX = 0;
  private invSpanZ = 0;
  private maxCol = 0;
  private maxRow = 0;

  // Tracked GPU resources for zero-leak dispose()
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.Material[] = [];
  private ownedTextures: THREE.Texture[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'TerrainAndCoast';
  }

  /**
   * Loads `terrain.bin` and `coast.bin`, constructs the 1:1 Manhattan terrain, waterfront
   * seawalls, beveled granite coping, pier fender pilings, outer boroughs, and NJ shore,
   * and attaches `this.group` to `scene`.
   */
  async load(scene: THREE.Scene, baseUrl?: string): Promise<void> {
    this.clearMeshesAndResources();

    const [terrainBuf, coastBuf] = await Promise.all([
      fetchBinaryWithMagic(baseUrl, 'terrain.bin', TERRAIN_MAGIC),
      fetchBinaryWithMagic(baseUrl, 'coast.bin', COAST_MAGIC),
    ]);

    const terrainMap = decodeTerrainBinary(terrainBuf);
    const allCoastPolys = decodeCoastBinary(coastBuf);

    this.terrainMap = terrainMap;
    this.invSpanX = (terrainMap.cols - 1) / (terrainMap.maxX - terrainMap.minX);
    this.invSpanZ = (terrainMap.rows - 1) / (terrainMap.maxZ - terrainMap.minZ);
    this.maxCol = terrainMap.cols - 1;
    this.maxRow = terrainMap.rows - 1;

    const manhattanPolys: CoastPolygon[] = [];
    const outerPolys: CoastPolygon[] = [];
    let hasStatenIsland = false;

    for (const poly of allCoastPolys) {
      if (poly.boroCode === 1) {
        manhattanPolys.push(poly);
      } else {
        outerPolys.push(poly);
        if (poly.boroCode === 5) hasStatenIsland = true;
      }
    }
    this.manhattanCoastPolys = manhattanPolys;

    const njPoly = buildNewJerseyPolygon();
    if (!hasStatenIsland) {
      outerPolys.push(buildStatenIslandFallbackPolygon());
    }

    // Build O(1) 20m spatial land/water classification grid
    const landGrid = new Uint8Array(LAND_GRID_COLS * LAND_GRID_ROWS);
    for (const poly of outerPolys) {
      rasterizePolygonToGrid(poly.ring, landGrid, LAND_CLASS_OUTER_NYC);
    }
    rasterizePolygonToGrid(njPoly.ring, landGrid, LAND_CLASS_NJ);
    for (const poly of manhattanPolys) {
      rasterizePolygonToGrid(poly.ring, landGrid, LAND_CLASS_MANHATTAN);
    }
    this.landClassGrid = landGrid;

    // Synthesize procedural Film-Reference PBR texture sets
    const manhattanPBR = createManhattanSubstratePBR();
    const seawallPBR = createSeawallPBR();
    const outerPBR = createOuterBoroughFabricPBR();
    this.trackPBR(manhattanPBR);
    this.trackPBR(seawallPBR);
    this.trackPBR(outerPBR);

    // 1. Build Manhattan Terrain + Seawalls + Beveled Granite Coping + Pier Pilings
    this.buildManhattanMeshes(manhattanPolys, terrainMap, manhattanPBR, seawallPBR);

    // 2. Build Outer Boroughs (Brooklyn, Queens, Bronx, Staten Island) + NJ Western Shore
    this.buildOuterBoroughMeshes(outerPolys, njPoly, outerPBR, seawallPBR);

    // 3. Build Underwater Harbor Seabed
    this.buildHarborSeabed();

    if (this.group.parent !== scene) {
      scene.add(this.group);
    }
  }

  /**
   * Fast O(1), zero-allocation exact bilinear terrain elevation query.
   * Returns exact draped terrain height (meters above MSL) on land, or `0.0` over water.
   */
  getHeight(x: number, z: number): number {
    const map = this.terrainMap;
    if (!map) return 0.0;

    const landClass = this.getLandClass(x, z);
    if (landClass === LAND_CLASS_WATER) return 0.0;

    if (landClass === LAND_CLASS_MANHATTAN) {
      const u = (x - map.minX) * this.invSpanX;
      const v = (z - map.minZ) * this.invSpanZ;
      if (u < 0 || u >= this.maxCol || v < 0 || v >= this.maxRow) {
        return MANHATTAN_MIN_LAND_Y;
      }
      const c0 = u | 0;
      const r0 = v | 0;
      const fx = u - c0;
      const fz = v - r0;
      const cols = map.cols;
      const idx = r0 * cols + c0;
      const heights = map.heights;
      const h00 = heights[idx];
      const h10 = heights[idx + 1];
      const h01 = heights[idx + cols];
      const h11 = heights[idx + cols + 1];
      const hx0 = h00 + (h10 - h00) * fx;
      const hx1 = h01 + (h11 - h01) * fx;
      const h = hx0 + (hx1 - hx0) * fz;
      return !Number.isFinite(h) || h < MANHATTAN_MIN_LAND_Y ? MANHATTAN_MIN_LAND_Y : h;
    }

    return sampleOuterLandHeight(x, z, landClass === LAND_CLASS_NJ);
  }

  /**
   * Fast O(1), zero-allocation water check against exact 1:1 NYC coastlines.
   */
  isOverWater(x: number, z: number): boolean {
    if (!this.landClassGrid) {
      if (!this.terrainMap) return true;
      return sampleTerrainHeight(this.terrainMap, x, z) < 0.5;
    }
    return this.getLandClass(x, z) === LAND_CLASS_WATER;
  }

  getTerrainMap(): TerrainHeightmap | null {
    return this.terrainMap;
  }

  getManhattanCoastPolys(): CoastPolygon[] {
    return this.manhattanCoastPolys;
  }

  dispose(): void {
    this.clearMeshesAndResources();
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.terrainMap = null;
    this.landClassGrid = null;
    this.manhattanCoastPolys = [];
  }

  // -------------------------------------------------------------------------
  // Internal Query & Resource Management
  // -------------------------------------------------------------------------

  private getLandClass(x: number, z: number): number {
    const grid = this.landClassGrid;
    if (!grid) return LAND_CLASS_WATER;

    const c = Math.floor((x - LAND_GRID_MIN_X) * LAND_GRID_INV_CELL);
    const r = Math.floor((z - LAND_GRID_MIN_Z) * LAND_GRID_INV_CELL);
    if (c >= 0 && c < LAND_GRID_COLS && r >= 0 && r < LAND_GRID_ROWS) {
      return grid[r * LAND_GRID_COLS + c];
    }

    if (x < LAND_GRID_MIN_X && x >= -18000 && z >= -16600 && z <= 11200) {
      return LAND_CLASS_NJ;
    }
    return LAND_CLASS_WATER;
  }

  private trackPBR(pbr: ProceduralPBRSet): void {
    if (pbr.map) this.ownedTextures.push(pbr.map);
    if (pbr.normalMap) this.ownedTextures.push(pbr.normalMap);
    if (pbr.roughnessMap) this.ownedTextures.push(pbr.roughnessMap);
  }

  private clearMeshesAndResources(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[this.group.children.length - 1]);
    }
    for (const geom of this.ownedGeometries) geom.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    for (const tex of this.ownedTextures) tex.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }

  // -------------------------------------------------------------------------
  // Mesh Builders
  // -------------------------------------------------------------------------

  private buildManhattanMeshes(
    polys: CoastPolygon[],
    terrainMap: TerrainHeightmap,
    topPBR: ProceduralPBRSet,
    seawallPBR: ProceduralPBRSet
  ): void {
    const topBuf = createMergedBuffers();
    topBuf.parkMasks = [];
    const wallBuf = createMergedBuffers();
    const copingBuf = createMergedBuffers();
    const pilingPlacements: Array<{ x: number; z: number; topY: number; rotY: number }> = [];
    const rgb: [number, number, number] = [0, 0, 0];

    // Align Manhattan's interior mesh grid 1:1 with the real LiDAR terrain heightmap grid!
    const lidarGrid: GridSpec = {
      originX: terrainMap.minX,
      originZ: terrainMap.minZ,
      stepX: (terrainMap.maxX - terrainMap.minX) / (terrainMap.cols - 1),
      stepZ: (terrainMap.maxZ - terrainMap.minZ) / (terrainMap.rows - 1),
    };

    // 160m x 160m city-block tile aligned 1:1 to Manhattan's 29° avenue/street grid
    const uvScale = 1 / 160.0;
    const sampleManY = (x: number, z: number): number => {
      const h = sampleTerrainHeight(terrainMap, x, z);
      return !Number.isFinite(h) || h < MANHATTAN_MIN_LAND_Y ? MANHATTAN_MIN_LAND_Y : h;
    };

    for (const poly of polys) {
      const prepared = prepareAndResampleRing(poly.ring, MANHATTAN_MAX_BOUNDARY_EDGE_M, sampleManY);
      if (!prepared) continue;

      const surface = buildGridClippedPolygonSurface(prepared, lidarGrid);
      if (!surface) continue;

      const { xs, zs, coastDist, tris, ringCount } = surface;
      const vCount = xs.length;
      const baseVert = topBuf.positions.length / 3;
      const ringY: number[] = new Array(ringCount);

      for (let i = 0; i < vCount; i++) {
        const vx = xs[i];
        const vz = zs[i];
        const rawH = sampleTerrainHeight(terrainMap, vx, vz);
        const vy =
          !Number.isFinite(rawH) || rawH < MANHATTAN_MIN_LAND_Y ? MANHATTAN_MIN_LAND_Y : rawH;
        if (i < ringCount) ringY[i] = vy;

        const parkMask = computeManhattanVertexColor(vx, vy, vz, coastDist[i], rgb);

        topBuf.positions.push(vx, vy, vz);
        // Rotate UVs by Manhattan's 29° street grid so asphalt avenues & cross-streets align cleanly
        const gridU = (vx * MANHATTAN_COS + vz * MANHATTAN_SIN) * uvScale;
        const gridV = (-vx * MANHATTAN_SIN + vz * MANHATTAN_COS) * uvScale;
        topBuf.uvs.push(gridU, gridV);
        topBuf.colors.push(rgb[0], rgb[1], rgb[2]);
        topBuf.parkMasks.push(parkMask);
      }

      for (let i = 0; i < tris.length; i++) {
        topBuf.indices.push(baseVert + tris[i]);
      }

      appendSeawallSkirt(wallBuf, prepared.xs, prepared.zs, ringY);
      appendBeveledGraniteCoping(copingBuf, prepared.xs, prepared.zs, ringY);

      // Authentic pier & waterfront bulkhead fender pilings (spaced & capped for lean GPU vertex budget)
      const isPier = prepared.area < 45000;
      const spacing = isPier ? PIER_PILING_SPACING : PILING_SPACING;
      let distCarry = spacing * 0.5;

      for (let i = 0; i < ringCount; i++) {
        const j = (i + 1) % ringCount;
        const x0 = prepared.xs[i];
        const z0 = prepared.zs[i];
        const y0 = ringY[i];
        const x1 = prepared.xs[j];
        const z1 = prepared.zs[j];
        const y1 = ringY[j];
        const segLen = Math.hypot(x1 - x0, z1 - z0);
        if (segLen < 1.0) continue;

        if (z0 < -10500 && z1 < -10500) continue;
        if (y0 > 5.0 && y1 > 5.0) continue;

        const nx = (z1 - z0) / segLen;
        const nz = -(x1 - x0) / segLen;
        const rotY = Math.atan2(nx, nz);

        let d = distCarry;
        while (d < segLen) {
          const t = d / segLen;
          pilingPlacements.push({
            x: x0 + (x1 - x0) * t + nx * 0.42,
            z: z0 + (z1 - z0) * t + nz * 0.42,
            topY: y0 + (y1 - y0) * t + 0.34,
            rotY,
          });
          d += spacing;
        }
        distCarry = d - segLen;
      }
    }

    if (topBuf.positions.length > 0) {
      const topGeom = finalizeMergedGeometry(topBuf, true);
      const topMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: topPBR.map,
        normalMap: topPBR.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: topPBR.roughnessMap,
        roughness: 0.88,
        metalness: 0.03,
      });
      applyTerrainDepthAndParkShader(topMat, 'manhattan-terrain-pbr-v2', 1800, 6500, 2.0, false, true);
      this.ownedGeometries.push(topGeom);
      this.ownedMaterials.push(topMat);

      const topMesh = new THREE.Mesh(topGeom, topMat);
      topMesh.name = 'ManhattanTerrain';
      topMesh.receiveShadow = true;
      topMesh.castShadow = false;
      this.group.add(topMesh);
    }

    if (wallBuf.positions.length > 0) {
      const wallGeom = finalizeMergedGeometry(wallBuf, false);
      const wallMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: seawallPBR.map,
        normalMap: seawallPBR.normalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughnessMap: seawallPBR.roughnessMap,
        roughness: 0.9,
        metalness: 0.05,
      });
      applyTerrainDepthAndParkShader(wallMat, 'manhattan-seawall-pbr-v2', 1800, 6500, 2.0, true, false);
      this.ownedGeometries.push(wallGeom);
      this.ownedMaterials.push(wallMat);

      const wallMesh = new THREE.Mesh(wallGeom, wallMat);
      wallMesh.name = 'ManhattanSeawalls';
      wallMesh.receiveShadow = true;
      wallMesh.castShadow = false;
      this.group.add(wallMesh);
    }

    if (copingBuf.positions.length > 0) {
      const copingGeom = finalizeMergedGeometry(copingBuf, false);
      const copingMat = new THREE.MeshStandardMaterial({
        color: 0x8f8a82,
        normalMap: topPBR.normalMap,
        normalScale: new THREE.Vector2(0.65, 0.65),
        roughness: 0.82,
        metalness: 0.04,
      });
      applyTerrainDepthAndParkShader(copingMat, 'manhattan-coping-pbr-v2', 1800, 6500, 2.0, false, false);
      this.ownedGeometries.push(copingGeom);
      this.ownedMaterials.push(copingMat);

      const copingMesh = new THREE.Mesh(copingGeom, copingMat);
      copingMesh.name = 'ManhattanWaterfrontCoping';
      copingMesh.receiveShadow = true;
      copingMesh.castShadow = false;
      this.group.add(copingMesh);
    }

    if (pilingPlacements.length > 0) {
      const pilingGeom = createWaterfrontFenderPilingGeometry();
      const pilingMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: topPBR.normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughness: 0.86,
        metalness: 0.08,
      });
      this.ownedGeometries.push(pilingGeom);
      this.ownedMaterials.push(pilingMat);

      const totalPilings = pilingPlacements.length;
      const pilingCount = Math.min(totalPilings, MAX_WATERFRONT_PILINGS);
      const instMesh = new THREE.InstancedMesh(pilingGeom, pilingMat, pilingCount);
      instMesh.name = 'ManhattanWaterfrontPilings';
      instMesh.receiveShadow = true;
      instMesh.castShadow = false;

      const dummy = new THREE.Object3D();
      const stride = totalPilings > pilingCount ? totalPilings / pilingCount : 1;
      for (let i = 0; i < pilingCount; i++) {
        const p = pilingPlacements[stride === 1 ? i : Math.floor(i * stride)];
        const height = Math.max(1.5, p.topY - SEAWALL_BOTTOM_Y);
        dummy.position.set(p.x, SEAWALL_BOTTOM_Y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.set(1, height, 1);
        dummy.updateMatrix();
        instMesh.setMatrixAt(i, dummy.matrix);
      }
      instMesh.instanceMatrix.needsUpdate = true;
      instMesh.computeBoundingSphere();
      this.group.add(instMesh);
    }
  }

  private buildOuterBoroughMeshes(
    outerPolys: CoastPolygon[],
    njPoly: CoastPolygon,
    outerPBR: ProceduralPBRSet,
    seawallPBR: ProceduralPBRSet
  ): void {
    const topBuf = createMergedBuffers();
    const wallBuf = createMergedBuffers();
    const rgb: [number, number, number] = [0, 0, 0];

    const outerGrid: GridSpec = {
      originX: 0,
      originZ: 0,
      stepX: OUTER_GRID_STEP_M,
      stepZ: OUTER_GRID_STEP_M,
    };
    const njGrid: GridSpec = {
      originX: 0,
      originZ: 0,
      stepX: NJ_GRID_STEP_M,
      stepZ: NJ_GRID_STEP_M,
    };

    const allOuter: Array<{ poly: CoastPolygon; isNJ: boolean }> = outerPolys.map((poly) => ({
      poly,
      isNJ: false,
    }));
    allOuter.push({ poly: njPoly, isNJ: true });

    const uvScale = 1 / 256.0;

    for (const { poly, isNJ } of allOuter) {
      const prepared = prepareAndResampleRing(
        poly.ring,
        OUTER_MAX_BOUNDARY_EDGE_M,
        (x, z) => sampleOuterLandHeight(x, z, isNJ)
      );
      if (!prepared) continue;

      const surface = buildGridClippedPolygonSurface(prepared, isNJ ? njGrid : outerGrid);
      if (!surface) continue;

      const { xs, zs, tris, ringCount } = surface;
      const vCount = xs.length;
      const baseVert = topBuf.positions.length / 3;
      const ringY: number[] = new Array(ringCount);

      for (let i = 0; i < vCount; i++) {
        const vx = xs[i];
        const vz = zs[i];
        const vy = sampleOuterLandHeight(vx, vz, isNJ);
        if (i < ringCount) ringY[i] = vy;

        computeOuterVertexColor(vx, vy, vz, isNJ, rgb);
        topBuf.positions.push(vx, vy, vz);
        topBuf.uvs.push(vx * uvScale, vz * uvScale);
        topBuf.colors.push(rgb[0], rgb[1], rgb[2]);
      }

      for (let i = 0; i < tris.length; i++) {
        topBuf.indices.push(baseVert + tris[i]);
      }

      appendSeawallSkirt(wallBuf, prepared.xs, prepared.zs, ringY);
    }

    if (topBuf.positions.length > 0) {
      const outerGeom = finalizeMergedGeometry(topBuf, true);
      const outerMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: outerPBR.map,
        normalMap: outerPBR.normalMap,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughnessMap: outerPBR.roughnessMap,
        roughness: 0.92,
        metalness: 0.02,
      });
      applyTerrainDepthAndParkShader(outerMat, 'outer-borough-pbr-v2', 2400, 10000, 2.4, false, false);
      this.ownedGeometries.push(outerGeom);
      this.ownedMaterials.push(outerMat);

      const outerMesh = new THREE.Mesh(outerGeom, outerMat);
      outerMesh.name = 'OuterBoroughsAndNJ';
      outerMesh.receiveShadow = true;
      outerMesh.castShadow = false;
      this.group.add(outerMesh);
    }

    if (wallBuf.positions.length > 0) {
      const wallGeom = finalizeMergedGeometry(wallBuf, false);
      const wallMat = new THREE.MeshStandardMaterial({
        color: 0x9c988e,
        map: seawallPBR.map,
        normalMap: seawallPBR.normalMap,
        normalScale: new THREE.Vector2(0.95, 0.95),
        roughnessMap: seawallPBR.roughnessMap,
        roughness: 0.92,
        metalness: 0.03,
      });
      applyTerrainDepthAndParkShader(wallMat, 'outer-seawall-pbr-v2', 2400, 10000, 2.4, true, false);
      this.ownedGeometries.push(wallGeom);
      this.ownedMaterials.push(wallMat);

      const wallMesh = new THREE.Mesh(wallGeom, wallMat);
      wallMesh.name = 'OuterBoroughSeawalls';
      wallMesh.receiveShadow = true;
      wallMesh.castShadow = false;
      this.group.add(wallMesh);
    }
  }

  private buildHarborSeabed(): void {
    const geom = new THREE.PlaneGeometry(54000, 54000, 1, 1);
    geom.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0b171f,
      roughness: 0.98,
      metalness: 0.0,
    });
    this.ownedGeometries.push(geom);
    this.ownedMaterials.push(mat);

    const seabed = new THREE.Mesh(geom, mat);
    seabed.name = 'NYHarborSeabed';
    seabed.position.set(2000, HARBOR_SEABED_Y, -1000);
    seabed.receiveShadow = false;
    seabed.castShadow = false;
    this.group.add(seabed);
  }
}
