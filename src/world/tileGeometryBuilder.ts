import * as THREE from 'three';
import earcut from 'earcut';
import type { BuildingCollider, PointLaunchTarget } from '../types';
import type { ArchitectureMaterialSet } from '../textures/pbrArchitectureAtlas';
import type {
  BuildingRecord,
  ParkRecord,
  StreetRecord,
  TileData,
} from './spatialFormat';
import { MANHATTAN_GRID_ANGLE_RAD, TILE_SIZE } from './worldCoords';

export interface PropPlacement {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
}

export interface BuiltTileAssets {
  group: THREE.Group;
  colliders: BuildingCollider[];
  waterTowerSpots: PropPlacement[];
  hvacSpots: PropPlacement[];
  streetlampSpots: PropPlacement[];
  billboardSpots: Array<{
    x: number;
    y: number;
    z: number;
    rotY: number;
    width: number;
    height: number;
  }>;
  pointLaunchSpots: Array<{
    position: THREE.Vector3;
    normal: THREE.Vector3;
    kind: PointLaunchTarget['kind'];
  }>;
  dispose(): void;
}

// Numeric mirrors of const enums in spatialFormat.ts (100% safe under isolatedModules + esbuild)
const BUILDING_STYLE_COUNT = 6;
const ROAD_CLASS_LOCAL = 0;
const ROAD_CLASS_AVENUE = 1;
const ROAD_CLASS_HIGHWAY = 2;
const ROAD_CLASS_BRIDGE = 3;
const TRAF_DIR_TWO_WAY = 0;
const TRAF_DIR_PEDESTRIAN = 3;

const FLAG_SETBACK = 1;
const FLAG_WATER_TOWER = 2;
const FLAG_SPIRE = 4;
const FLAG_BILLBOARD = 8;

const SPIRE_RADIAL_SEGMENTS = 24;
const STREET_SUBDIV_MAX_LEN = 16.0;
const PARK_CELL_SIZE = 64.0;
const PARK_DRAPE_THRESHOLD = 42.0;

// Exact rotated Central Park interior bounds (inset cleanly inside 5th Ave, CPW, 59th St & 110th St
// so perimeter Manhattan avenues & corner rotaries retain full asphalt, lane markings, and streetlamps)
const CP_CENTER_X = 1692.1;
const CP_CENTER_Z = -3779.5;
const CP_INTERIOR_HALF_U = 408.0; // cross-park half-width (5th Ave / CPW are at +/-429m)
const CP_INTERIOR_HALF_V = 2034.0; // along-park half-length (59th / 110th St are at +/-2060m)
const CP_COS = Math.cos(MANHATTAN_GRID_ANGLE_RAD);
const CP_SIN = Math.sin(MANHATTAN_GRID_ANGLE_RAD);

function isInsideCentralParkInterior(x: number, z: number): boolean {
  const dx = x - CP_CENTER_X;
  const dz = z - CP_CENTER_Z;
  const cpU = dx * CP_COS + dz * CP_SIN;
  const cpV = -dx * CP_SIN + dz * CP_COS;
  return Math.abs(cpU) < CP_INTERIOR_HALF_U && Math.abs(cpV) < CP_INTERIOR_HALF_V;
}

/**
 * Architectural UV calibration table matched 1:1 to `pbrArchitectureAtlas.ts`
 * so every facade texture & 3D Interior Parallax Room-Box shader aligns cleanly
 * floor-by-floor and bay-by-bay with real NYC building proportions.
 */
interface StyleAtlasMetrics {
  readonly roomCols: number;
  readonly roomRows: number;
  readonly bayWidthM: number;
  readonly floorHeightM: number;
  /** Solid masonry/pier UV strip width (windowMask === 0) used on narrow < 1.5m corner jogs */
  readonly pierStripU: number;
}

const STYLE_ATLAS_METRICS: readonly StyleAtlasMetrics[] = [
  // 0: PreWarBrickBrownstone (4 bays x 4 stories)
  { roomCols: 4, roomRows: 4, bayWidthM: 3.4, floorHeightM: 3.5, pierStripU: 0.055 },
  // 1: ArtDecoLimestone (6 fluted bays x 4 stories)
  { roomCols: 6, roomRows: 4, bayWidthM: 2.65, floorHeightM: 3.7, pierStripU: 0.025 },
  // 2: MidCenturyCurtain (4 curtain bays x 4 stories)
  { roomCols: 4, roomRows: 4, bayWidthM: 3.9, floorHeightM: 3.85, pierStripU: 0.03 },
  // 3: ModernSupertallGlass (4 floor-to-ceiling glass bays x 4 stories)
  { roomCols: 4, roomRows: 4, bayWidthM: 4.4, floorHeightM: 4.1, pierStripU: 0.02 },
  // 4: CivicGranite (4 classical bays x 3 monumental stories)
  { roomCols: 4, roomRows: 3, bayWidthM: 4.2, floorHeightM: 4.8, pierStripU: 0.045 },
  // 5: TimesSquareNeon (4 retail/LED bays x 4 stories)
  { roomCols: 4, roomRows: 4, bayWidthM: 4.1, floorHeightM: 4.0, pierStripU: 0.025 },
];

// Ground-floor commercial podium (`pbrArchitectureAtlas.ts`: 4 storefront bays x 1 grand story)
const PODIUM_COLS = 4;
const PODIUM_BAY_WIDTH_M = 4.0;
const PODIUM_PIER_U = 0.024;
const PODIUM_PLINTH_V0 = 0.006;
const PODIUM_PLINTH_V1 = 0.068;
const PODIUM_CORNICE_V0 = 0.946;
const PODIUM_CORNICE_V1 = 0.996;

// Surface world-meter tiling matching pbrArchitectureAtlas.ts canvas densities
const ROOF_UV_SCALE = 0.1; // 10m per tar-and-gravel membrane tile
const SPIRE_UV_SCALE = 0.16; // ~6.25m per brushed stainless panel tile
const ROAD_V_SCALE = 1 / 12.0; // 12m per asphalt aggregate/crack repeat along avenue
const PARK_GRASS_UV_SCALE = 0.125; // 8m per lush grass-blade turf tile (macro noise in shader)
const PARK_WATER_UV_SCALE = 0.06;
const PARK_PLAZA_UV_SCALE = 0.25; // 4m per 8x4 bluestone/sandstone paver tile

/**
 * Fast typed-array BufferGeometry accumulator (zero temporary BufferGeometries or mergeGeometries GC).
 * Automatically selects Uint16Array indices whenever vertex count <= 65535.
 */
class GeometryAccumulator {
  private pos: Float32Array;
  private norm: Float32Array;
  private uv: Float32Array;
  private col: Float32Array | null;
  private idx: Uint32Array;
  public vertCount = 0;
  public indexCount = 0;
  private readonly hasColor: boolean;

  constructor(initialVerts = 256, initialIndices = 512, withColor = false) {
    const vCap = Math.max(16, initialVerts);
    const iCap = Math.max(24, initialIndices);
    this.hasColor = withColor;
    this.pos = new Float32Array(vCap * 3);
    this.norm = new Float32Array(vCap * 3);
    this.uv = new Float32Array(vCap * 2);
    this.col = withColor ? new Float32Array(vCap * 3) : null;
    this.idx = new Uint32Array(iCap);
  }

  private ensureVerts(extra: number): void {
    const needed = this.vertCount + extra;
    let cap = this.pos.length / 3;
    if (needed <= cap) return;
    while (cap < needed) cap *= 2;
    const nextPos = new Float32Array(cap * 3);
    nextPos.set(this.pos);
    this.pos = nextPos;
    const nextNorm = new Float32Array(cap * 3);
    nextNorm.set(this.norm);
    this.norm = nextNorm;
    const nextUv = new Float32Array(cap * 2);
    nextUv.set(this.uv);
    this.uv = nextUv;
    if (this.hasColor && this.col) {
      const nextCol = new Float32Array(cap * 3);
      nextCol.set(this.col);
      this.col = nextCol;
    }
  }

  private ensureIndices(extra: number): void {
    const needed = this.indexCount + extra;
    let cap = this.idx.length;
    if (needed <= cap) return;
    while (cap < needed) cap *= 2;
    const nextIdx = new Uint32Array(cap);
    nextIdx.set(this.idx);
    this.idx = nextIdx;
  }

  public addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    cr = 1,
    cg = 1,
    cb = 1
  ): number {
    this.ensureVerts(1);
    const vi = this.vertCount++;
    const p3 = vi * 3;
    const p2 = vi * 2;
    this.pos[p3] = x;
    this.pos[p3 + 1] = y;
    this.pos[p3 + 2] = z;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u;
    this.uv[p2 + 1] = v;
    if (this.col) {
      this.col[p3] = cr;
      this.col[p3 + 1] = cg;
      this.col[p3 + 2] = cb;
    }
    return vi;
  }

  public addTriangle(a: number, b: number, c: number): void {
    this.ensureIndices(3);
    const ii = this.indexCount;
    this.idx[ii] = a;
    this.idx[ii + 1] = b;
    this.idx[ii + 2] = c;
    this.indexCount = ii + 3;
  }

  public addQuad(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    x3: number,
    y3: number,
    z3: number,
    nx: number,
    ny: number,
    nz: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number,
    u3: number,
    v3: number,
    cr = 1,
    cg = 1,
    cb = 1
  ): void {
    this.ensureVerts(4);
    this.ensureIndices(6);
    const base = this.vertCount;
    this.vertCount = base + 4;

    let p3 = base * 3;
    let p2 = base * 2;

    this.pos[p3] = x0;
    this.pos[p3 + 1] = y0;
    this.pos[p3 + 2] = z0;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u0;
    this.uv[p2 + 1] = v0;
    if (this.col) {
      this.col[p3] = cr;
      this.col[p3 + 1] = cg;
      this.col[p3 + 2] = cb;
    }

    p3 += 3;
    p2 += 2;
    this.pos[p3] = x1;
    this.pos[p3 + 1] = y1;
    this.pos[p3 + 2] = z1;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u1;
    this.uv[p2 + 1] = v1;
    if (this.col) {
      this.col[p3] = cr;
      this.col[p3 + 1] = cg;
      this.col[p3 + 2] = cb;
    }

    p3 += 3;
    p2 += 2;
    this.pos[p3] = x2;
    this.pos[p3 + 1] = y2;
    this.pos[p3 + 2] = z2;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u2;
    this.uv[p2 + 1] = v2;
    if (this.col) {
      this.col[p3] = cr;
      this.col[p3 + 1] = cg;
      this.col[p3 + 2] = cb;
    }

    p3 += 3;
    p2 += 2;
    this.pos[p3] = x3;
    this.pos[p3 + 1] = y3;
    this.pos[p3 + 2] = z3;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u3;
    this.uv[p2 + 1] = v3;
    if (this.col) {
      this.col[p3] = cr;
      this.col[p3 + 1] = cg;
      this.col[p3 + 2] = cb;
    }

    const ii = this.indexCount;
    this.idx[ii] = base;
    this.idx[ii + 1] = base + 1;
    this.idx[ii + 2] = base + 2;
    this.idx[ii + 3] = base;
    this.idx[ii + 4] = base + 2;
    this.idx[ii + 5] = base + 3;
    this.indexCount = ii + 6;
  }

  /**
   * Adds a quad with a smooth vertical vertex-color gradient:
   * bottom vertices (0, 1) get (botR, botG, botB) and top vertices (2, 3) get (topR, topG, topB).
   */
  public addGradientQuad(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    x3: number,
    y3: number,
    z3: number,
    nx: number,
    ny: number,
    nz: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number,
    u3: number,
    v3: number,
    botR: number,
    botG: number,
    botB: number,
    topR: number,
    topG: number,
    topB: number
  ): void {
    this.ensureVerts(4);
    this.ensureIndices(6);
    const base = this.vertCount;
    this.vertCount = base + 4;

    let p3 = base * 3;
    let p2 = base * 2;

    this.pos[p3] = x0;
    this.pos[p3 + 1] = y0;
    this.pos[p3 + 2] = z0;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u0;
    this.uv[p2 + 1] = v0;
    if (this.col) {
      this.col[p3] = botR;
      this.col[p3 + 1] = botG;
      this.col[p3 + 2] = botB;
    }

    p3 += 3;
    p2 += 2;
    this.pos[p3] = x1;
    this.pos[p3 + 1] = y1;
    this.pos[p3 + 2] = z1;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u1;
    this.uv[p2 + 1] = v1;
    if (this.col) {
      this.col[p3] = botR;
      this.col[p3 + 1] = botG;
      this.col[p3 + 2] = botB;
    }

    p3 += 3;
    p2 += 2;
    this.pos[p3] = x2;
    this.pos[p3 + 1] = y2;
    this.pos[p3 + 2] = z2;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u2;
    this.uv[p2 + 1] = v2;
    if (this.col) {
      this.col[p3] = topR;
      this.col[p3 + 1] = topG;
      this.col[p3 + 2] = topB;
    }

    p3 += 3;
    p2 += 2;
    this.pos[p3] = x3;
    this.pos[p3 + 1] = y3;
    this.pos[p3 + 2] = z3;
    this.norm[p3] = nx;
    this.norm[p3 + 1] = ny;
    this.norm[p3 + 2] = nz;
    this.uv[p2] = u3;
    this.uv[p2 + 1] = v3;
    if (this.col) {
      this.col[p3] = topR;
      this.col[p3 + 1] = topG;
      this.col[p3 + 2] = topB;
    }

    const ii = this.indexCount;
    this.idx[ii] = base;
    this.idx[ii + 1] = base + 1;
    this.idx[ii + 2] = base + 2;
    this.idx[ii + 3] = base;
    this.idx[ii + 4] = base + 2;
    this.idx[ii + 5] = base + 3;
    this.indexCount = ii + 6;
  }

  /**
   * Adds an oriented architectural prism rotated around Y by rotY.
   * Local +X = (cosR, 0, -sinR), local +Z = (sinR, 0, cosR) (right-handed).
   */
  public addOrientedBox(
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    width: number,
    depth: number,
    rotY: number,
    uvScale: number,
    includeBottom = false,
    botR = 1,
    botG = 1,
    botB = 1,
    topR = botR,
    topG = botG,
    topB = botB,
    capR = topR,
    capG = topG,
    capB = topB
  ): void {
    const hw = width * 0.5;
    const hd = depth * 0.5;
    const h = y1 - y0;
    if (hw <= 1e-4 || hd <= 1e-4 || h <= 1e-4) return;

    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);

    const xNN = cx - hw * cosR - hd * sinR;
    const zNN = cz + hw * sinR - hd * cosR;
    const xPN = cx + hw * cosR - hd * sinR;
    const zPN = cz - hw * sinR - hd * cosR;
    const xPP = cx + hw * cosR + hd * sinR;
    const zPP = cz - hw * sinR + hd * cosR;
    const xNP = cx - hw * cosR + hd * sinR;
    const zNP = cz + hw * sinR + hd * cosR;

    const uW = width * uvScale;
    const uD = depth * uvScale;
    const vH = h * uvScale;

    // +Z face
    this.addGradientQuad(
      xNP, y0, zNP,
      xPP, y0, zPP,
      xPP, y1, zPP,
      xNP, y1, zNP,
      sinR, 0, cosR,
      0, 0, uW, 0, uW, vH, 0, vH,
      botR, botG, botB, topR, topG, topB
    );
    // -Z face
    this.addGradientQuad(
      xPN, y0, zPN,
      xNN, y0, zNN,
      xNN, y1, zNN,
      xPN, y1, zPN,
      -sinR, 0, -cosR,
      0, 0, uW, 0, uW, vH, 0, vH,
      botR, botG, botB, topR, topG, topB
    );
    // +X face
    this.addGradientQuad(
      xPP, y0, zPP,
      xPN, y0, zPN,
      xPN, y1, zPN,
      xPP, y1, zPP,
      cosR, 0, -sinR,
      0, 0, uD, 0, uD, vH, 0, vH,
      botR, botG, botB, topR, topG, topB
    );
    // -X face
    this.addGradientQuad(
      xNN, y0, zNN,
      xNP, y0, zNP,
      xNP, y1, zNP,
      xNN, y1, zNN,
      -cosR, 0, sinR,
      0, 0, uD, 0, uD, vH, 0, vH,
      botR, botG, botB, topR, topG, topB
    );
    // +Y top cap
    this.addQuad(
      xNP, y1, zNP,
      xPP, y1, zPP,
      xPN, y1, zPN,
      xNN, y1, zNN,
      0, 1, 0,
      0, 0, uW, 0, uW, uD, 0, uD,
      capR, capG, capB
    );
    if (includeBottom) {
      this.addQuad(
        xNN, y0, zNN,
        xPN, y0, zPN,
        xPP, y0, zPP,
        xNP, y0, zNP,
        0, -1, 0,
        0, 0, uW, 0, uW, uD, 0, uD,
        botR * 0.76, botG * 0.76, botB * 0.76
      );
    }
  }

  /**
   * Adds a smooth tapered cylinder / frustum (24 radial segments for film-reference spires)
   * with analytical outward sloped normals and crisp caps.
   */
  public addTaperedCylinder(
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    r0: number,
    r1: number,
    segments: number,
    capBottom: boolean,
    capTop: boolean,
    uvScale: number,
    vOffset = 0,
    botR = 1,
    botG = 1,
    botB = 1,
    topR = botR,
    topG = botG,
    topB = botB
  ): void {
    const h = y1 - y0;
    if (h <= 1e-4 || (r0 <= 1e-4 && r1 <= 1e-4)) return;
    const segs = Math.max(8, segments);
    const dr = r0 - r1;
    const slopeLen = Math.hypot(h, dr);
    const nRad = h / slopeLen;
    const nUp = dr / slopeLen;
    const circU = Math.PI * (r0 + r1) * uvScale;
    const v0 = vOffset * uvScale;
    const v1 = (vOffset + h) * uvScale;

    this.ensureVerts((segs + 1) * 2);
    this.ensureIndices(segs * 6);
    const base = this.vertCount;

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const ang = t * Math.PI * 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const nx = cosA * nRad;
      const nz = sinA * nRad;
      const u = t * circU;
      this.addVertex(cx + cosA * r0, y0, cz + sinA * r0, nx, nUp, nz, u, v0, botR, botG, botB);
      this.addVertex(cx + cosA * r1, y1, cz + sinA * r1, nx, nUp, nz, u, v1, topR, topG, topB);
    }

    for (let i = 0; i < segs; i++) {
      const a0 = base + i * 2;
      const a1 = a0 + 1;
      const b0 = a0 + 2;
      const b1 = a0 + 3;
      this.addTriangle(a0, a1, b1);
      this.addTriangle(a0, b1, b0);
    }

    if (capTop && r1 > 1e-4) {
      const centerIdx = this.addVertex(cx, y1, cz, 0, 1, 0, 0.5, 0.5, topR, topG, topB);
      const rimStart = this.vertCount;
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        this.addVertex(
          cx + cosA * r1,
          y1,
          cz + sinA * r1,
          0,
          1,
          0,
          0.5 + cosA * 0.5,
          0.5 + sinA * 0.5,
          topR,
          topG,
          topB
        );
      }
      for (let i = 0; i < segs; i++) {
        const curr = rimStart + i;
        const next = rimStart + ((i + 1) % segs);
        this.addTriangle(centerIdx, next, curr);
      }
    }

    if (capBottom && r0 > 1e-4) {
      const bCapR = botR * 0.82;
      const bCapG = botG * 0.82;
      const bCapB = botB * 0.82;
      const centerIdx = this.addVertex(cx, y0, cz, 0, -1, 0, 0.5, 0.5, bCapR, bCapG, bCapB);
      const rimStart = this.vertCount;
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        this.addVertex(
          cx + cosA * r0,
          y0,
          cz + sinA * r0,
          0,
          -1,
          0,
          0.5 + cosA * 0.5,
          0.5 + sinA * 0.5,
          bCapR,
          bCapG,
          bCapB
        );
      }
      for (let i = 0; i < segs; i++) {
        const curr = rimStart + i;
        const next = rimStart + ((i + 1) % segs);
        this.addTriangle(centerIdx, curr, next);
      }
    }
  }

  public toBufferGeometry(): THREE.BufferGeometry | null {
    if (this.indexCount === 0 || this.vertCount === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, this.vertCount * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(this.norm.slice(0, this.vertCount * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, this.vertCount * 2), 2));
    if (this.col) {
      geo.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, this.vertCount * 3), 3));
    }

    if (this.vertCount <= 65535) {
      const idx16 = new Uint16Array(this.indexCount);
      for (let i = 0; i < this.indexCount; i++) {
        idx16[i] = this.idx[i];
      }
      geo.setIndex(new THREE.BufferAttribute(idx16, 1));
    } else {
      geo.setIndex(new THREE.BufferAttribute(this.idx.slice(0, this.indexCount), 1));
    }

    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

// ============================================================================
// Deterministic hashing & 2D computational geometry utilities
// ============================================================================

function hashFloat(seed: number): number {
  let x = (seed ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

interface CleanedPolygon {
  ring: Float32Array;
  area: number;
  cx: number;
  cz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Deduplicates near-coincident vertices, computes exact shoelace area & centroid,
 * and normalizes orientation so signedArea2 = sum(x_i*z_{i+1} - x_{i+1}*z_i) > 0.
 */
function cleanRing(raw: Float32Array, minArea = 1.0): CleanedPolygon | null {
  const rawCount = raw.length >> 1;
  if (rawCount < 3) return null;

  const tmp: number[] = [];
  for (let i = 0; i < rawCount; i++) {
    const x = raw[i * 2];
    const z = raw[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const len = tmp.length;
    if (len >= 2) {
      const dx = x - tmp[len - 2];
      const dz = z - tmp[len - 1];
      if (dx * dx + dz * dz < 0.01) continue;
    }
    tmp.push(x, z);
  }

  while (tmp.length >= 6) {
    const dx = tmp[tmp.length - 2] - tmp[0];
    const dz = tmp[tmp.length - 1] - tmp[1];
    if (dx * dx + dz * dz < 0.01) {
      tmp.length -= 2;
    } else {
      break;
    }
  }

  const count = tmp.length >> 1;
  if (count < 3) return null;

  let area2 = 0;
  let cxSum = 0;
  let czSum = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const x0 = tmp[i * 2];
    const z0 = tmp[i * 2 + 1];
    const j = (i + 1) % count;
    const x1 = tmp[j * 2];
    const z1 = tmp[j * 2 + 1];
    const cross = x0 * z1 - x1 * z0;
    area2 += cross;
    cxSum += (x0 + x1) * cross;
    czSum += (z0 + z1) * cross;
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (z0 < minZ) minZ = z0;
    if (z0 > maxZ) maxZ = z0;
  }

  const absArea = Math.abs(area2) * 0.5;
  if (absArea < minArea) return null;

  const ring = new Float32Array(count * 2);
  if (area2 < 0) {
    for (let i = 0; i < count; i++) {
      const src = (count - 1 - i) * 2;
      ring[i * 2] = tmp[src];
      ring[i * 2 + 1] = tmp[src + 1];
    }
  } else {
    ring.set(tmp);
  }

  const inv3Area2 = 1 / (3 * area2);
  const cx = cxSum * inv3Area2;
  const cz = czSum * inv3Area2;

  return { ring, area: absArea, cx, cz, minX, maxX, minZ, maxZ };
}

function pointInRing(px: number, pz: number, ring: Float32Array): boolean {
  const n = ring.length >> 1;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function minDistanceToRingEdges(px: number, pz: number, ring: Float32Array): number {
  const n = ring.length >> 1;
  let minD2 = Infinity;
  for (let i = 0; i < n; i++) {
    const ax = ring[i * 2];
    const az = ring[i * 2 + 1];
    const j = (i + 1) % n;
    const bx = ring[j * 2];
    const bz = ring[j * 2 + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let t = 0;
    if (len2 > 1e-8) {
      t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
    }
    const ex = px - (ax + dx * t);
    const ez = pz - (az + dz * t);
    const d2 = ex * ex + ez * ez;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

/**
 * Finds a guaranteed interior point (safe for concave L/U-shaped Manhattan courtyard buildings).
 */
function findSafeInteriorPoint(
  ring: Float32Array,
  cx: number,
  cz: number,
  tris: number[]
): [number, number] {
  if (pointInRing(cx, cz, ring) && minDistanceToRingEdges(cx, cz, ring) > 0.8) {
    return [cx, cz];
  }
  let bestScore = -1;
  let bestX = cx;
  let bestZ = cz;
  for (let i = 0; i < tris.length; i += 3) {
    const i0 = tris[i] * 2;
    const i1 = tris[i + 1] * 2;
    const i2 = tris[i + 2] * 2;
    const x0 = ring[i0];
    const z0 = ring[i0 + 1];
    const x1 = ring[i1];
    const z1 = ring[i1 + 1];
    const x2 = ring[i2];
    const z2 = ring[i2 + 1];
    const mx = (x0 + x1 + x2) / 3;
    const mz = (z0 + z1 + z2) / 3;
    const triArea = Math.abs((x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0)) * 0.5;
    const clearance = minDistanceToRingEdges(mx, mz, ring);
    const score = clearance * Math.sqrt(Math.max(triArea, 0.1));
    if (score > bestScore) {
      bestScore = score;
      bestX = mx;
      bestZ = mz;
    }
  }
  return [bestX, bestZ];
}

function ringSignedArea2(ring: Float32Array): number {
  const n = ring.length >> 1;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area2 += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return area2;
}

function scaleRingTowardPoint(
  ring: Float32Array,
  anchorX: number,
  anchorZ: number,
  scaleFactor: number
): Float32Array {
  const out = new Float32Array(ring.length);
  for (let i = 0; i < ring.length; i += 2) {
    out[i] = anchorX + (ring[i] - anchorX) * scaleFactor;
    out[i + 1] = anchorZ + (ring[i + 1] - anchorZ) * scaleFactor;
  }
  return out;
}

/**
 * Mitered 2D polygon offset (positive = outset/cornice, negative = inset/parapet/podium reveal).
 * Falls back cleanly to centroid scaling if mitered inset would invert narrow concave wings.
 */
function offsetRingSafe(
  ring: Float32Array,
  offsetDist: number,
  anchorX: number,
  anchorZ: number,
  fallbackScale: number
): Float32Array {
  const n = ring.length >> 1;
  const out = new Float32Array(n * 2);

  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    const next = (i + 1) % n;
    const px = ring[prev * 2];
    const pz = ring[prev * 2 + 1];
    const cx = ring[i * 2];
    const cz = ring[i * 2 + 1];
    const nx = ring[next * 2];
    const nz = ring[next * 2 + 1];

    const e0x = cx - px;
    const e0z = cz - pz;
    const l0 = Math.hypot(e0x, e0z);
    const e1x = nx - cx;
    const e1z = nz - cz;
    const l1 = Math.hypot(e1x, e1z);

    // Outward normal for ring with area2 > 0 is (dz/l, -dx/l)
    const n0x = l0 > 1e-5 ? e0z / l0 : 0;
    const n0z = l0 > 1e-5 ? -e0x / l0 : 0;
    const n1x = l1 > 1e-5 ? e1z / l1 : n0x;
    const n1z = l1 > 1e-5 ? -e1x / l1 : n0z;

    let mx = n0x + n1x;
    let mz = n0z + n1z;
    const mLen = Math.hypot(mx, mz);
    let miterScale = 1.0;
    if (mLen > 1e-4) {
      mx /= mLen;
      mz /= mLen;
      const dot = mx * n1x + mz * n1z;
      miterScale = Math.min(1.85, 1.0 / Math.max(0.45, dot));
    } else {
      mx = n1x;
      mz = n1z;
    }

    out[i * 2] = cx + mx * offsetDist * miterScale;
    out[i * 2 + 1] = cz + mz * offsetDist * miterScale;
  }

  const origArea2 = ringSignedArea2(ring);
  const newArea2 = ringSignedArea2(out);
  let valid = newArea2 > origArea2 * (offsetDist < 0 ? 0.12 : 0.9);
  if (valid) {
    // Verify EVERY edge preserves forward direction for both insets and concave-corner outsets
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ox = ring[j * 2] - ring[i * 2];
      const oz = ring[j * 2 + 1] - ring[i * 2 + 1];
      const ix = out[j * 2] - out[i * 2];
      const iz = out[j * 2 + 1] - out[i * 2 + 1];
      if (ox * ix + oz * iz <= 1e-6) {
        valid = false;
        break;
      }
    }
  }

  if (!valid) {
    return scaleRingTowardPoint(ring, anchorX, anchorZ, fallbackScale);
  }
  return out;
}

interface DominantFrame {
  angle: number;
  obbW: number;
  obbD: number;
  obbCx: number;
  obbCz: number;
}

function computeDominantFrame(ring: Float32Array, cx: number, cz: number): DominantFrame {
  const n = ring.length >> 1;
  let bestLen2 = -1;
  let angle = -0.506145; // Default ~29 deg Manhattan grid
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = ring[j * 2] - ring[i * 2];
    const dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    const l2 = dx * dx + dz * dz;
    if (l2 > bestLen2) {
      bestLen2 = l2;
      angle = Math.atan2(-dz, dx);
    }
  }

  const cosR = Math.cos(angle);
  const sinR = Math.sin(angle);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (let i = 0; i < n; i++) {
    const dx = ring[i * 2] - cx;
    const dz = ring[i * 2 + 1] - cz;
    const u = dx * cosR - dz * sinR;
    const v = dx * sinR + dz * cosR;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const cu = (minU + maxU) * 0.5;
  const cv = (minV + maxV) * 0.5;
  return {
    angle,
    obbW: maxU - minU,
    obbD: maxV - minV,
    obbCx: cx + cu * cosR + cv * sinR,
    obbCz: cz - cu * sinR + cv * cosR,
  };
}

function boxInsideRing(
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  rotY: number,
  ring: Float32Array
): boolean {
  const cosR = Math.cos(rotY);
  const sinR = Math.sin(rotY);
  const corners: ReadonlyArray<[number, number]> = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ];
  for (let i = 0; i < 4; i++) {
    const lx = corners[i][0];
    const lz = corners[i][1];
    const wx = cx + lx * cosR + lz * sinR;
    const wz = cz - lx * sinR + lz * cosR;
    if (!pointInRing(wx, wz, ring)) return false;
  }
  return pointInRing(cx, cz, ring);
}

// ============================================================================
// PS5 Per-Building Architectural Tint Palette & Baked Street-Canyon Height-AO
// ============================================================================

const STREET_AO_BASE = 0.52;
const STREET_AO_PODIUM_TOP = 0.78;
const STREET_AO_FULL_HEIGHT_M = 26.0;
const RECESS_AO_UNDER_LIP = 0.72;

// Pre-War carved sandstone cornice UV band in `pbrArchitectureAtlas.ts` (style 0, 0% glass mask)
const PREWAR_DENTIL_V0 = 0.967;
const PREWAR_CORNICE_V0 = 0.976;
const PREWAR_CORNICE_V1 = 0.998;

interface BuildingPalette {
  facadeR: number;
  facadeG: number;
  facadeB: number;
  podiumR: number;
  podiumG: number;
  podiumB: number;
  corniceR: number;
  corniceG: number;
  corniceB: number;
  useSandstoneCornice: boolean;
  roofDeckR: number;
  roofDeckG: number;
  roofDeckB: number;
  parapetR: number;
  parapetG: number;
  parapetB: number;
  pentWallR: number;
  pentWallG: number;
  pentWallB: number;
  louverR: number;
  louverG: number;
  louverB: number;
  louverTopR: number;
  louverTopG: number;
  louverTopB: number;
}

// Pre-allocated zero-GC scratch containers used inside synchronous compileBuilding()
const _palette: BuildingPalette = {
  facadeR: 1,
  facadeG: 1,
  facadeB: 1,
  podiumR: 1,
  podiumG: 1,
  podiumB: 1,
  corniceR: 1,
  corniceG: 1,
  corniceB: 1,
  useSandstoneCornice: false,
  roofDeckR: 0.72,
  roofDeckG: 0.72,
  roofDeckB: 0.74,
  parapetR: 1,
  parapetG: 1,
  parapetB: 1,
  pentWallR: 0.96,
  pentWallG: 0.96,
  pentWallB: 0.96,
  louverR: 0.82,
  louverG: 0.84,
  louverB: 0.88,
  louverTopR: 0.62,
  louverTopG: 0.64,
  louverTopB: 0.68,
};

const _splitY = new Float32Array(6);
const _splitAO = new Float32Array(6);

/**
 * Deterministic NYC architectural tint palette keyed to real NYC `b.id` + `b.style` + `b.year`.
 * Linear-space RGB multipliers calibrated against `pbrArchitectureAtlas.ts` base albedos so
 * adjacent Manhattan buildings display authentic brownstone, crimson-brick, buff sandstone,
 * cast-iron, cream/buff Indiana limestone, grey granite, and steel-blue/silver-cyan/bronze/slate
 * curtain-wall glass variety with zero flat repetition and energy-conserving luminance.
 */
function computeBuildingPalette(b: BuildingRecord, styleIdx: number, out: BuildingPalette): void {
  const year = b.year > 1700 && b.year < 2100 ? b.year : 1925 + (b.id % 80);
  const seed =
    (Math.imul(b.id | 0, 2654435761) ^
      Math.imul(year, 2246822519) ^
      Math.imul(styleIdx + 1, 3266489917)) >>>
    0;

  const hSwatch = hashFloat(seed ^ 0x1a2b3c4d);
  const hTemp = hashFloat(seed ^ 0x5e6f7a8b) - 0.5; // [-0.5, 0.5] warm/cool micro-shift
  const hLuma = hashFloat(seed ^ 0x9c0d1e2f) - 0.5; // [-0.5, 0.5] subtle weathering luma shift
  const hRoof = hashFloat(seed ^ 0x3f4e5d6c);
  const hLouver = hashFloat(seed ^ 0x7b8a9901);

  let fr = 1.0;
  let fg = 1.0;
  let fb = 1.0;
  let useSandstoneCornice = false;

  if (styleIdx === 0) {
    // Style 0: Pre-War Brick, Brownstone, Buff Sandstone & Cast-Iron (< 1920)
    // Era-aware weighting: pre-1895 skews more cast-iron & brownstone; post-1895 skews buff sandstone & brick
    const eraShift = year <= 1895 ? -0.10 : year >= 1905 ? 0.08 : 0.0;
    const p = clamp(hSwatch + eraShift, 0.0, 0.999);
    if (p < 0.24) {
      // Warm Manhattan brownstone (#b89c8a feel over terracotta brick & sandstone trim)
      fr = 0.88;
      fg = 0.93;
      fb = 0.86;
      useSandstoneCornice = true;
    } else if (p < 0.48) {
      // Weathered muted crimson-brick (#a67c72 feel)
      fr = 1.04;
      fg = 0.74;
      fb = 0.68;
      useSandstoneCornice = hLouver > 0.35;
    } else if (p < 0.68) {
      // Buff sandstone / ochre pre-war masonry (#c2b49b feel)
      fr = 1.08;
      fg = 1.18;
      fb = 0.98;
      useSandstoneCornice = true;
    } else if (p < 0.82) {
      // Dark charcoal cast-iron / SoHo loft (#7a7d84 feel)
      fr = 0.58;
      fg = 0.70;
      fb = 0.82;
      useSandstoneCornice = false;
    } else if (p < 0.92) {
      // Warm aged Greenwich/Chelsea terracotta brick
      fr = 1.06;
      fg = 0.89;
      fb = 0.76;
      useSandstoneCornice = true;
    } else {
      // Deep chocolate-umber Hudson Valley brownstone
      fr = 0.72;
      fg = 0.67;
      fb = 0.59;
      useSandstoneCornice = false;
    }
  } else if (styleIdx === 1) {
    // Style 1: Art Deco Limestone & Terracotta (1920-1949)
    const eraShift = year < 1930 ? -0.06 : 0.05;
    const p = clamp(hSwatch + eraShift, 0.0, 0.999);
    if (p < 0.28) {
      // Warm cream Indiana limestone
      fr = 1.08;
      fg = 1.04;
      fb = 0.94;
    } else if (p < 0.54) {
      // Pale buff stone
      fr = 1.01;
      fg = 0.99;
      fb = 0.93;
    } else if (p < 0.76) {
      // Cool grey granite / weathered limestone
      fr = 0.82;
      fg = 0.88;
      fb = 0.98;
    } else if (p < 0.90) {
      // Warm rosy-tan terracotta Art Deco (Barclay-Vesey / Walker Tower)
      fr = 1.08;
      fg = 0.93;
      fb = 0.83;
    } else {
      // Aged silver-slate Art Deco granite
      fr = 0.74;
      fg = 0.79;
      fb = 0.87;
    }
  } else if (styleIdx === 2) {
    // Style 2: Mid-Century International Curtain Wall (1950-1989)
    if (hSwatch < 0.24) {
      // Steel-blue corporate curtain wall
      fr = 0.84;
      fg = 0.98;
      fb = 1.18;
    } else if (hSwatch < 0.46) {
      // Warm bronze-tinted curtain wall (Seagram Building aesthetic)
      fr = 1.16;
      fg = 0.96;
      fb = 0.78;
    } else if (hSwatch < 0.68) {
      // Silver-cyan / Lever House seafoam curtain glass
      fr = 0.86;
      fg = 1.10;
      fb = 1.14;
    } else if (hSwatch < 0.86) {
      // Charcoal-slate anodized aluminum
      fr = 0.72;
      fg = 0.78;
      fb = 0.86;
    } else {
      // Warm champagne-titanium anodized curtain wall
      fr = 1.08;
      fg = 1.03;
      fb = 0.92;
    }
  } else if (styleIdx === 3) {
    // Style 3: Modern Supertall Reflective Glass (1990+)
    if (hSwatch < 0.26) {
      // Crisp steel-blue curtain glass
      fr = 0.84;
      fg = 0.98;
      fb = 1.20;
    } else if (hSwatch < 0.50) {
      // Luminous silver-cyan low-iron glass
      fr = 0.92;
      fg = 1.10;
      fb = 1.16;
    } else if (hSwatch < 0.70) {
      // Warm bronze-tint / champagne glass tower
      fr = 1.16;
      fg = 1.00;
      fb = 0.82;
    } else if (hSwatch < 0.88) {
      // Deep charcoal-slate smoked glass
      fr = 0.72;
      fg = 0.78;
      fb = 0.88;
    } else {
      // Emerald-teal Park Ave / Midtown curtain glass
      fr = 0.78;
      fg = 1.08;
      fb = 1.04;
    }
  } else if (styleIdx === 4) {
    // Style 4: Monumental Beaux-Arts Civic Granite
    if (hSwatch < 0.30) {
      // Warm Milford granite
      fr = 1.04;
      fg = 1.00;
      fb = 0.93;
    } else if (hSwatch < 0.56) {
      // Pale Beaux-Arts marble / limestone
      fr = 1.10;
      fg = 1.09;
      fb = 1.04;
    } else if (hSwatch < 0.80) {
      // Cool weathered grey granite
      fr = 0.84;
      fg = 0.89;
      fb = 0.96;
    } else {
      // Warm rose-buff classical ashlar
      fr = 1.08;
      fg = 0.95;
      fb = 0.86;
    }
  } else {
    // Style 5: Sleek Dark Midtown Commercial Glass (Times Square / Broadway)
    if (hSwatch < 0.28) {
      // Obsidian charcoal-slate
      fr = 0.82;
      fg = 0.86;
      fb = 0.92;
    } else if (hSwatch < 0.56) {
      // Smoked steel-blue Midtown curtain glass
      fr = 0.84;
      fg = 0.98;
      fb = 1.18;
    } else if (hSwatch < 0.80) {
      // Dark bronze-tinted corporate glass
      fr = 1.14;
      fg = 0.98;
      fb = 0.84;
    } else {
      // Brushed silver-slate aluminum & glass
      fr = 1.00;
      fg = 1.06;
      fb = 1.14;
    }
  }

  // Subtle organic per-building weathering & warm/cool variation (prevents adjacent clones)
  const lumaMul = 1.0 + hLuma * 0.12;
  const tempR = 1.0 + hTemp * 0.06;
  const tempB = 1.0 - hTemp * 0.06;
  out.facadeR = clamp(fr * lumaMul * tempR, 0.46, 1.24);
  out.facadeG = clamp(fg * lumaMul, 0.48, 1.24);
  out.facadeB = clamp(fb * lumaMul * tempB, 0.46, 1.26);

  // Ground-floor podium: harmonize 45% building architectural tone with 55% natural dressed granite
  const podLuma = 0.96 + hLuma * 0.16;
  out.podiumR = clamp((0.55 + 0.45 * out.facadeR) * podLuma, 0.72, 1.24);
  out.podiumG = clamp((0.55 + 0.45 * out.facadeG) * podLuma, 0.72, 1.22);
  out.podiumB = clamp((0.55 + 0.45 * out.facadeB) * podLuma, 0.72, 1.24);

  // Crown cornice color: carved sandstone on Pre-War stone variants, or rich bronze/stone/cast-iron entablature
  out.useSandstoneCornice = useSandstoneCornice;
  if (useSandstoneCornice) {
    out.corniceR = clamp(out.facadeR * 1.08, 0.65, 1.26);
    out.corniceG = clamp(out.facadeG * 1.06, 0.65, 1.24);
    out.corniceB = clamp(out.facadeB * 1.03, 0.62, 1.22);
  } else if (styleIdx === 1) {
    // Art Deco stepped entablature cornice (lifted cleanly on podium cornice molding so it gleams against sky)
    out.corniceR = clamp(out.facadeR * 1.32, 0.88, 1.48);
    out.corniceG = clamp(out.facadeG * 1.28, 0.88, 1.44);
    out.corniceB = clamp(out.facadeB * 1.22, 0.86, 1.42);
  } else if (styleIdx === 0) {
    // Pre-War painted cast-iron or subtly oxidized copper sheet-metal cornice
    if (hLouver < 0.30) {
      // Subtle weathered patinated copper-bronze cornice
      out.corniceR = 0.94;
      out.corniceG = 1.12;
      out.corniceB = 1.02;
    } else {
      // Dark architectural cast-iron / painted sheet-metal cornice
      out.corniceR = clamp(0.96 + hTemp * 0.14, 0.84, 1.14);
      out.corniceG = clamp(0.95 + hLuma * 0.10, 0.84, 1.12);
      out.corniceB = clamp(0.98 - hTemp * 0.10, 0.84, 1.16);
    }
  } else {
    // Mid-Century / Modern / Civic / Times Square architectural metal/stone coping flash
    out.corniceR = clamp((0.50 + 0.50 * out.facadeR) * 1.18, 0.82, 1.36);
    out.corniceG = clamp((0.50 + 0.50 * out.facadeG) * 1.18, 0.82, 1.36);
    out.corniceB = clamp((0.50 + 0.50 * out.facadeB) * 1.18, 0.84, 1.38);
  }

  // Recessed dark rooftop tar-and-gravel deck (clearly darker inside crisp raised parapets)
  if (hRoof < 0.30) {
    // Deep weathered coal-tar bitumen deck
    out.roofDeckR = 0.62;
    out.roofDeckG = 0.63;
    out.roofDeckB = 0.66;
  } else if (hRoof < 0.62) {
    // Dark gravel-ballast roof membrane
    out.roofDeckR = 0.72;
    out.roofDeckG = 0.70;
    out.roofDeckB = 0.68;
  } else if (hRoof < 0.85) {
    // Cool slate EPDM membrane
    out.roofDeckR = 0.66;
    out.roofDeckG = 0.70;
    out.roofDeckB = 0.75;
  } else {
    // Sun-weathered warm gravel bitumen
    out.roofDeckR = 0.77;
    out.roofDeckG = 0.74;
    out.roofDeckB = 0.69;
  }

  // Crisp raised parapet walls & coping rim (contrasts cleanly against recessed dark tar deck)
  out.parapetR = clamp((0.52 + 0.48 * out.facadeR) * 1.08, 0.84, 1.24);
  out.parapetG = clamp((0.52 + 0.48 * out.facadeG) * 1.08, 0.84, 1.24);
  out.parapetB = clamp((0.52 + 0.48 * out.facadeB) * 1.06, 0.84, 1.24);

  // Mechanical penthouse enclosure walls (architectural concrete/masonry harmonized to tower)
  out.pentWallR = clamp((0.58 + 0.42 * out.facadeR) * 1.02, 0.78, 1.18);
  out.pentWallG = clamp((0.58 + 0.42 * out.facadeG) * 1.02, 0.78, 1.18);
  out.pentWallB = clamp((0.58 + 0.42 * out.facadeB) * 1.02, 0.78, 1.20);

  // Sleek mechanical penthouse metallic louver collar & tinted louver top screen
  if (hLouver < 0.24) {
    // Dark anodized architectural bronze louver
    out.louverR = 0.80;
    out.louverG = 0.70;
    out.louverB = 0.58;
  } else if (hLouver < 0.50) {
    // Gunmetal charcoal-slate mechanical louver
    out.louverR = 0.64;
    out.louverG = 0.68;
    out.louverB = 0.74;
  } else if (hLouver < 0.76) {
    // Brushed galvanized zinc-steel louver
    out.louverR = 0.88;
    out.louverG = 0.91;
    out.louverB = 0.95;
  } else {
    // Patinated architectural steel-blue louver
    out.louverR = 0.68;
    out.louverG = 0.78;
    out.louverB = 0.90;
  }
  // Darker recessed louver intake top grille contrasts sharply from aerial web-swinging angles
  out.louverTopR = out.louverR * 0.74;
  out.louverTopG = out.louverG * 0.74;
  out.louverTopB = out.louverB * 0.76;
}

/**
 * Smooth baked Street-Canyon Height-AO ramp (ZERO GPU shader cost on PC & Quest 3S):
 *   - 0.52 at street base (y <= groundY)
 *   - 0.78 at podium top (y = groundY + podiumH)
 *   - 1.00 above 26m canyon opening (y >= groundY + 26m)
 */
function computeStreetCanyonAO(y: number, groundY: number, podiumH: number): number {
  const h = y - groundY;
  if (h <= 0.0) return STREET_AO_BASE;
  const safePodH = Math.max(0.5, podiumH);
  if (h <= safePodH) {
    const t = h / safePodH;
    const smooth = t * t * (3.0 - 2.0 * t);
    const eased = t * 0.65 + smooth * 0.35;
    return STREET_AO_BASE + (STREET_AO_PODIUM_TOP - STREET_AO_BASE) * eased;
  }
  if (h >= STREET_AO_FULL_HEIGHT_M) return 1.0;
  const span = Math.max(1.0, STREET_AO_FULL_HEIGHT_M - safePodH);
  const t = clamp((h - safePodH) / span, 0.0, 1.0);
  const eased = t * (2.0 - t);
  return STREET_AO_PODIUM_TOP + (1.0 - STREET_AO_PODIUM_TOP) * eased;
}

// ============================================================================
// Architectural Extrusion Primitives (Verified Right-Handed Outward TBN & Winding)
// ============================================================================

/**
 * Extrudes skyscraper facade shaft walls with bay-aligned horizontal UVs,
 * floor-aligned vertical UVs matched 1:1 to `pbrArchitectureAtlas.ts` + 3D Interior Parallax,
 * per-building architectural tint, smooth Street-Canyon Height-AO splits, and crisp 0.72
 * under-cornice / under-parapet / setback recess shadow bands.
 *
 * Traverses reverse ring order so tangent T runs left-to-right from outside,
 * B = (0, 1, 0), and T x B = +N_out (exact right-handed TBN for normal maps & parallax!).
 */
function emitFacadeShaftWalls(
  acc: GeometryAccumulator,
  ring: Float32Array,
  y0: number,
  y1: number,
  metrics: StyleAtlasMetrics,
  groundY: number,
  podiumH: number,
  tintR: number,
  tintG: number,
  tintB: number,
  topUnderShadowDepth: number,
  baseContactShadowDepth = 0.0
): void {
  const tierH = y1 - y0;
  if (tierH <= 0.1) return;
  const n = ring.length >> 1;

  // Snap story count cleanly so top & bottom of every facade/setback sit flush on floor spandrels
  const floors = Math.max(1, Math.round(tierH / metrics.floorHeightM));
  const vStart = 0.0;
  const vEnd = floors / metrics.roomRows;
  const invTierH = 1.0 / tierH;

  // Build exact vertical Height-AO & overhang shadow-catcher knots (zero heap allocation!)
  const clampedBaseShadow =
    baseContactShadowDepth > 0.1 ? Math.min(baseContactShadowDepth, tierH * 0.25) : 0.0;
  const clampedTopShadow =
    topUnderShadowDepth > 0.1 ? Math.min(topUnderShadowDepth, tierH * 0.35) : 0.0;
  const yBaseEnd = y0 + clampedBaseShadow;
  const yShadowStart = y1 - clampedTopShadow;

  let splitCount = 0;
  const baseAO0 = computeStreetCanyonAO(y0, groundY, podiumH);
  _splitY[splitCount] = y0;
  _splitAO[splitCount] =
    clampedBaseShadow > 0.1 ? Math.max(STREET_AO_BASE, baseAO0 * RECESS_AO_UNDER_LIP) : baseAO0;
  splitCount++;

  if (clampedBaseShadow > 0.25 && yBaseEnd < yShadowStart - 0.35) {
    _splitY[splitCount] = yBaseEnd;
    _splitAO[splitCount] = computeStreetCanyonAO(yBaseEnd, groundY, podiumH);
    splitCount++;
  }

  // Smooth canyon-opening mid-knot (14m) & full-sunlight knot (26m) for accurate vertex-AO ramp
  const yMidCanyon = groundY + 14.0;
  if (yMidCanyon > _splitY[splitCount - 1] + 1.5 && yMidCanyon < yShadowStart - 1.5) {
    _splitY[splitCount] = yMidCanyon;
    _splitAO[splitCount] = computeStreetCanyonAO(yMidCanyon, groundY, podiumH);
    splitCount++;
  }
  const yFullCanyon = groundY + STREET_AO_FULL_HEIGHT_M;
  if (yFullCanyon > _splitY[splitCount - 1] + 1.2 && yFullCanyon < yShadowStart - 1.2) {
    _splitY[splitCount] = yFullCanyon;
    _splitAO[splitCount] = 1.0;
    splitCount++;
  }

  if (clampedTopShadow > 0.25 && yShadowStart > _splitY[splitCount - 1] + 0.35) {
    _splitY[splitCount] = yShadowStart;
    _splitAO[splitCount] = computeStreetCanyonAO(yShadowStart, groundY, podiumH);
    splitCount++;
  }

  const topAO = computeStreetCanyonAO(y1, groundY, podiumH);
  _splitY[splitCount] = y1;
  _splitAO[splitCount] =
    clampedTopShadow > 0.1 ? Math.max(STREET_AO_BASE, topAO * RECESS_AO_UNDER_LIP) : topAO;
  splitCount++;

  let baysAccum = 0;

  for (let k = n - 1; k >= 0; k--) {
    const startIdx = (k + 1) % n;
    const endIdx = k;
    const sx = ring[startIdx * 2];
    const sz = ring[startIdx * 2 + 1];
    const ex = ring[endIdx * 2];
    const ez = ring[endIdx * 2 + 1];
    const dx = ex - sx;
    const dz = ez - sz;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;

    // Verified outward unit normal for area2 > 0 ring traversed backwards: (-dz/len, 0, dx/len)
    const nx = -dz / len;
    const nz = dx / len;

    let u0: number;
    let u1: number;
    if (len < metrics.bayWidthM * 0.52) {
      // Narrow architectural corner jogs map to solid masonry/steel pier strip (no squished glass!)
      u0 = 0.002;
      u1 = metrics.pierStripU;
    } else {
      const edgeBays = Math.max(1, Math.round(len / metrics.bayWidthM));
      u0 = baysAccum / metrics.roomCols;
      baysAccum += edgeBays;
      u1 = baysAccum / metrics.roomCols;
    }

    for (let s = 0; s < splitCount - 1; s++) {
      const yb = _splitY[s];
      const yt = _splitY[s + 1];
      const vb = vStart + (yb - y0) * invTierH * (vEnd - vStart);
      const vt = vStart + (yt - y0) * invTierH * (vEnd - vStart);
      const aoB = _splitAO[s];
      const aoT = _splitAO[s + 1];

      acc.addGradientQuad(
        sx, yb, sz,
        ex, yb, ez,
        ex, yt, ez,
        sx, yt, sz,
        nx, 0, nz,
        u0, vb, u1, vb, u1, vt, u0, vt,
        tintR * aoB, tintG * aoB, tintB * aoB,
        tintR * aoT, tintG * aoT, tintB * aoT
      );
    }
  }
}

/**
 * Extrudes ground-floor commercial podium walls aligned to `pbrArchitectureAtlas.ts` `podium`
 * (4 storefront bays horizontally, v = 0..1 vertically from sidewalk plinth to classical cornice)
 * with smooth bottom-to-top Street-Canyon Height-AO & per-building granite/cornice tint.
 */
function emitPodiumWalls(
  acc: GeometryAccumulator,
  ring: Float32Array,
  y0: number,
  y1: number,
  v0: number,
  v1: number,
  masonryOnly: boolean,
  botR = 1,
  botG = 1,
  botB = 1,
  topR = botR,
  topG = botG,
  topB = botB
): void {
  if (y1 <= y0 + 1e-4) return;
  const n = ring.length >> 1;
  let baysAccum = 0;

  for (let k = n - 1; k >= 0; k--) {
    const startIdx = (k + 1) % n;
    const endIdx = k;
    const sx = ring[startIdx * 2];
    const sz = ring[startIdx * 2 + 1];
    const ex = ring[endIdx * 2];
    const ez = ring[endIdx * 2 + 1];
    const dx = ex - sx;
    const dz = ez - sz;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;

    const nx = -dz / len;
    const nz = dx / len;

    let u0: number;
    let u1: number;
    if (masonryOnly) {
      u0 = baysAccum / PODIUM_COLS;
      const span = len / (PODIUM_BAY_WIDTH_M * PODIUM_COLS);
      u1 = u0 + span;
      baysAccum += span * PODIUM_COLS;
    } else if (len < PODIUM_BAY_WIDTH_M * 0.55) {
      // Narrow storefront return maps onto solid polished granite pier
      u0 = 0.002;
      u1 = PODIUM_PIER_U;
    } else {
      const edgeBays = Math.max(1, Math.round(len / PODIUM_BAY_WIDTH_M));
      u0 = baysAccum / PODIUM_COLS;
      baysAccum += edgeBays;
      u1 = baysAccum / PODIUM_COLS;
    }

    acc.addGradientQuad(
      sx, y0, sz,
      ex, y0, ez,
      ex, y1, ez,
      sx, y1, sz,
      nx, 0, nz,
      u0, v0, u1, v0, u1, v1, u0, v1,
      botR, botG, botB,
      topR, topG, topB
    );
  }
}

/**
 * Emits a beveled architectural transition ring band connecting vertex-matched `botRing` (at yBot)
 * to `topRing` (at yTop) with analytical sloped 3D outward normals & baked vertical AO gradient.
 * Used for projecting Pre-War & Art Deco beveled cornice corbels and upper weathered drip-caps.
 */
function emitBeveledRingBand(
  acc: GeometryAccumulator,
  botRing: Float32Array,
  topRing: Float32Array,
  yBot: number,
  yTop: number,
  v0: number,
  v1: number,
  uScale: number,
  botR: number,
  botG: number,
  botB: number,
  topR: number,
  topG: number,
  topB: number
): void {
  const n = botRing.length >> 1;
  if (n < 3 || topRing.length !== botRing.length || yTop <= yBot + 1e-4) return;
  let perim = 0;

  for (let k = n - 1; k >= 0; k--) {
    const startIdx = (k + 1) % n;
    const endIdx = k;
    const x0 = botRing[startIdx * 2];
    const z0 = botRing[startIdx * 2 + 1];
    const x1 = botRing[endIdx * 2];
    const z1 = botRing[endIdx * 2 + 1];
    const x2 = topRing[endIdx * 2];
    const z2 = topRing[endIdx * 2 + 1];
    const x3 = topRing[startIdx * 2];
    const z3 = topRing[startIdx * 2 + 1];

    const edgeLen = Math.hypot(x1 - x0, z1 - z0);
    const topLen = Math.hypot(x2 - x3, z2 - z3);
    if (edgeLen < 1e-4 && topLen < 1e-4) continue;

    // Average tangent U (left-to-right from outside) & sloped up-vector V -> analytical normal U x V
    const ux = x1 - x0 + (x2 - x3);
    const uz = z1 - z0 + (z2 - z3);
    const vx = x3 - x0 + (x2 - x1);
    const vy = (yTop - yBot) * 2.0;
    const vz = z3 - z0 + (z2 - z1);

    // U = (ux, 0, uz), V = (vx, vy, vz) => U x V = (-uz * vy, uz * vx - ux * vz, ux * vy)
    let nx = -uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-6) continue;
    const invN = 1.0 / nLen;
    nx *= invN;
    ny *= invN;
    nz *= invN;

    const span = (edgeLen + topLen) * 0.5;
    const u0 = perim * uScale;
    perim += span;
    const u1 = perim * uScale;

    acc.addGradientQuad(
      x0, yBot, z0,
      x1, yBot, z1,
      x2, yTop, z2,
      x3, yTop, z3,
      nx, ny, nz,
      u0, v0, u1, v0, u1, v1, u0, v1,
      botR, botG, botB,
      topR, topG, topB
    );
  }
}

/**
 * General world-meter wall extrusion used for parapet walls, setback rims, and trim bands.
 */
function emitRingWalls(
  acc: GeometryAccumulator,
  ring: Float32Array,
  y0: number,
  y1: number,
  vBase: number,
  outward: boolean,
  uvScaleU: number,
  uvScaleV: number,
  botR = 1,
  botG = 1,
  botB = 1,
  topR = botR,
  topG = botG,
  topB = botB
): void {
  if (y1 <= y0 + 1e-4) return;
  const n = ring.length >> 1;
  const v0 = (y0 - vBase) * uvScaleV;
  const v1 = (y1 - vBase) * uvScaleV;
  let perim = 0;

  if (outward) {
    for (let k = n - 1; k >= 0; k--) {
      const startIdx = (k + 1) % n;
      const endIdx = k;
      const sx = ring[startIdx * 2];
      const sz = ring[startIdx * 2 + 1];
      const ex = ring[endIdx * 2];
      const ez = ring[endIdx * 2 + 1];
      const dx = ex - sx;
      const dz = ez - sz;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const u0 = perim * uvScaleU;
      perim += len;
      const u1 = perim * uvScaleU;
      acc.addGradientQuad(
        sx, y0, sz,
        ex, y0, ez,
        ex, y1, ez,
        sx, y1, sz,
        nx, 0, nz,
        u0, v0, u1, v0, u1, v1, u0, v1,
        botR, botG, botB,
        topR, topG, topB
      );
    }
  } else {
    for (let k = 0; k < n; k++) {
      const startIdx = k;
      const endIdx = (k + 1) % n;
      const sx = ring[startIdx * 2];
      const sz = ring[startIdx * 2 + 1];
      const ex = ring[endIdx * 2];
      const ez = ring[endIdx * 2 + 1];
      const dx = ex - sx;
      const dz = ez - sz;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const u0 = perim * uvScaleU;
      perim += len;
      const u1 = perim * uvScaleU;
      acc.addGradientQuad(
        sx, y0, sz,
        ex, y0, ez,
        ex, y1, ez,
        sx, y1, sz,
        nx, 0, nz,
        u0, v0, u1, v0, u1, v1, u0, v1,
        botR, botG, botB,
        topR, topG, topB
      );
    }
  }
}

/**
 * Triangulates a flat horizontal cap at height y using earcut with per-triangle
 * crossY winding verification so normals are guaranteed +Y up (or -Y down).
 */
function emitRingCap(
  acc: GeometryAccumulator,
  ring: Float32Array,
  y: number,
  faceUp: boolean,
  uvScale: number,
  precomputedTris?: number[],
  cr = 1,
  cg = 1,
  cb = 1
): void {
  const n = ring.length >> 1;
  if (n < 3) return;
  const tris = precomputedTris ?? earcut(ring);
  if (tris.length < 3) return;

  const ny = faceUp ? 1 : -1;
  const base = acc.vertCount;
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2];
    const z = ring[i * 2 + 1];
    acc.addVertex(x, y, z, 0, ny, 0, x * uvScale, z * uvScale, cr, cg, cb);
  }

  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i];
    const b = tris[i + 1];
    const c = tris[i + 2];
    const x0 = ring[a * 2];
    const z0 = ring[a * 2 + 1];
    const x1 = ring[b * 2];
    const z1 = ring[b * 2 + 1];
    const x2 = ring[c * 2];
    const z2 = ring[c * 2 + 1];
    const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
    if (Math.abs(crossY) < 1e-6) continue;
    if ((crossY > 0) === faceUp) {
      acc.addTriangle(base + a, base + b, base + c);
    } else {
      acc.addTriangle(base + a, base + c, base + b);
    }
  }
}

/**
 * Connects vertex-matched outer & inner rings at height y for parapet coping caps & cornice ledges,
 * supporting separate outer and inner vertex colors for baked soffit/crevice ambient occlusion.
 * When `fixedV` is provided, maps U along ring perimeter and V cleanly across [fixedVInner..fixedV]
 * so tangent-space normal maps always have a full-rank non-degenerate Jacobian on every orientation.
 */
function emitRingStrip(
  acc: GeometryAccumulator,
  outerRing: Float32Array,
  innerRing: Float32Array,
  y: number,
  faceUp: boolean,
  uvScale: number,
  fixedV?: number,
  outR = 1,
  outG = 1,
  outB = 1,
  inR = outR,
  inG = outG,
  inB = outB,
  fixedVInner?: number
): void {
  const n = outerRing.length >> 1;
  if (n < 3 || innerRing.length !== outerRing.length) return;
  const ny = faceUp ? 1 : -1;

  if (fixedV !== undefined) {
    // Non-degenerate perimeter-U x across-strip-V mapping (eliminates zero-Jacobian TBN on E-W/N-S edges)
    const vOut = fixedV;
    const vIn = fixedVInner !== undefined ? fixedVInner : Math.max(0.002, fixedV - 0.012);
    let perim = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ox0 = outerRing[i * 2];
      const oz0 = outerRing[i * 2 + 1];
      const ox1 = outerRing[j * 2];
      const oz1 = outerRing[j * 2 + 1];
      const ix0 = innerRing[i * 2];
      const iz0 = innerRing[i * 2 + 1];
      const ix1 = innerRing[j * 2];
      const iz1 = innerRing[j * 2 + 1];

      const segLen = Math.hypot(ox1 - ox0, oz1 - oz0);
      if (segLen < 1e-4) continue;
      const u0 = perim * uvScale;
      perim += segLen;
      const u1 = perim * uvScale;

      const c1 = (iz0 - oz0) * (ix1 - ox0) - (ix0 - ox0) * (iz1 - oz0);
      const c2 = (iz1 - oz0) * (ox1 - ox0) - (ix1 - ox0) * (oz1 - oz0);
      if (Math.abs(c1) <= 1e-6 && Math.abs(c2) <= 1e-6) continue;

      const vO0 = acc.addVertex(ox0, y, oz0, 0, ny, 0, u0, vOut, outR, outG, outB);
      const vO1 = acc.addVertex(ox1, y, oz1, 0, ny, 0, u1, vOut, outR, outG, outB);
      const vI0 = acc.addVertex(ix0, y, iz0, 0, ny, 0, u0, vIn, inR, inG, inB);
      const vI1 = acc.addVertex(ix1, y, iz1, 0, ny, 0, u1, vIn, inR, inG, inB);

      if (Math.abs(c1) > 1e-6) {
        if ((c1 > 0) === faceUp) {
          acc.addTriangle(vO0, vI0, vI1);
        } else {
          acc.addTriangle(vO0, vI1, vI0);
        }
      }
      if (Math.abs(c2) > 1e-6) {
        if ((c2 > 0) === faceUp) {
          acc.addTriangle(vO0, vI1, vO1);
        } else {
          acc.addTriangle(vO0, vO1, vI1);
        }
      }
    }
    return;
  }

  const baseOuter = acc.vertCount;
  for (let i = 0; i < n; i++) {
    const x = outerRing[i * 2];
    const z = outerRing[i * 2 + 1];
    acc.addVertex(x, y, z, 0, ny, 0, x * uvScale, z * uvScale, outR, outG, outB);
  }
  const baseInner = acc.vertCount;
  for (let i = 0; i < n; i++) {
    const x = innerRing[i * 2];
    const z = innerRing[i * 2 + 1];
    acc.addVertex(x, y, z, 0, ny, 0, x * uvScale, z * uvScale, inR, inG, inB);
  }

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ox0 = outerRing[i * 2];
    const oz0 = outerRing[i * 2 + 1];
    const ox1 = outerRing[j * 2];
    const oz1 = outerRing[j * 2 + 1];
    const ix0 = innerRing[i * 2];
    const iz0 = innerRing[i * 2 + 1];
    const ix1 = innerRing[j * 2];
    const iz1 = innerRing[j * 2 + 1];

    const c1 = (iz0 - oz0) * (ix1 - ox0) - (ix0 - ox0) * (iz1 - oz0);
    if (Math.abs(c1) > 1e-6) {
      if ((c1 > 0) === faceUp) {
        acc.addTriangle(baseOuter + i, baseInner + i, baseInner + j);
      } else {
        acc.addTriangle(baseOuter + i, baseInner + j, baseInner + i);
      }
    }
    const c2 = (iz1 - oz0) * (ox1 - ox0) - (ix1 - ox0) * (oz1 - oz0);
    if (Math.abs(c2) > 1e-6) {
      if ((c2 > 0) === faceUp) {
        acc.addTriangle(baseOuter + i, baseInner + j, baseOuter + j);
      } else {
        acc.addTriangle(baseOuter + i, baseOuter + j, baseInner + j);
      }
    }
  }
}

/**
 * Multi-stepped protruding beveled cornice overhang (+0.45m outward on main Pre-War & Art Deco roofs,
 * scaled proportionally on zoning setback terraces) with analytical sloped corbel & drip-cap normals,
 * baked soffit crevice AO, and crisp raised inner parapet coping framing the recessed dark tar deck.
 */
function emitBeveledCrownCornice(
  corniceAcc: GeometryAccumulator,
  roofAcc: GeometryAccumulator,
  outerRing: Float32Array,
  innerParapetRing: Float32Array,
  deckY: number,
  parapetH: number,
  outsetM: number,
  ringArea: number,
  anchorX: number,
  anchorZ: number,
  useSandstoneUV: boolean,
  corniceR: number,
  corniceG: number,
  corniceB: number,
  parapetR: number,
  parapetG: number,
  parapetB: number,
  roofAO: number
): number {
  const approxR = Math.max(2.5, Math.sqrt(Math.max(4.0, ringArea) / Math.PI));
  const fallbackScale = 1.0 + clamp(outsetM / approxR, 0.008, 0.085);
  const corniceOutRing = offsetRingSafe(outerRing, outsetM, anchorX, anchorZ, fallbackScale);

  // Guaranteed non-intersecting 76% chamfer ring strictly between outerRing and corniceOutRing
  const corniceCapRing = new Float32Array(outerRing.length);
  for (let i = 0; i < outerRing.length; i++) {
    corniceCapRing[i] = outerRing[i] + (corniceOutRing[i] - outerRing[i]) * 0.76;
  }

  const bevelBotY = deckY + parapetH * 0.36;
  const fasciaBotY = deckY + parapetH * 0.72;
  const fasciaTopY = deckY + parapetH + 0.10;
  const crownTopY = fasciaTopY + 0.11;

  const uScale = useSandstoneUV ? 0.085 : 0.075;
  const bevelV0 = useSandstoneUV ? PREWAR_DENTIL_V0 : PODIUM_CORNICE_V0;
  const bevelV1 = useSandstoneUV ? PREWAR_CORNICE_V0 : 0.968;
  const fasciaV0 = useSandstoneUV ? PREWAR_CORNICE_V0 : 0.962;
  const fasciaV1 = useSandstoneUV ? PREWAR_CORNICE_V1 : PODIUM_CORNICE_V1;
  const capVOut = useSandstoneUV ? PREWAR_CORNICE_V1 : PODIUM_CORNICE_V1;
  const capVIn = useSandstoneUV ? PREWAR_CORNICE_V0 : 0.970;

  // 1. Recessed frieze neck directly beneath outward corbel flare (continuous 0.72 -> 0.64 crevice AO)
  emitRingWalls(
    roofAcc,
    outerRing,
    deckY,
    bevelBotY,
    deckY,
    true,
    ROOF_UV_SCALE,
    ROOF_UV_SCALE,
    parapetR * roofAO * RECESS_AO_UNDER_LIP,
    parapetG * roofAO * RECESS_AO_UNDER_LIP,
    parapetB * roofAO * RECESS_AO_UNDER_LIP,
    parapetR * roofAO * 0.64,
    parapetG * roofAO * 0.64,
    parapetB * roofAO * 0.64
  );

  // 2. Protruding angled corbel / bed-molding flare (+0.45m outward) with downward-outward sloped normals
  emitBeveledRingBand(
    corniceAcc,
    outerRing,
    corniceOutRing,
    bevelBotY,
    fasciaBotY,
    bevelV0,
    bevelV1,
    uScale,
    corniceR * roofAO * 0.66,
    corniceG * roofAO * 0.66,
    corniceB * roofAO * 0.66,
    corniceR * roofAO * 0.88,
    corniceG * roofAO * 0.88,
    corniceB * roofAO * 0.88
  );

  // 3. Proud vertical crown cornice fascia lip (+0.45m overhang)
  emitBeveledRingBand(
    corniceAcc,
    corniceOutRing,
    corniceOutRing,
    fasciaBotY,
    fasciaTopY,
    fasciaV0,
    fasciaV1,
    uScale,
    corniceR * roofAO * 0.90,
    corniceG * roofAO * 0.90,
    corniceB * roofAO * 0.90,
    corniceR * roofAO * 1.04,
    corniceG * roofAO * 1.04,
    corniceB * roofAO * 1.04
  );

  // 4. Upper weathered drip-cap chamfer catching golden-hour sky rim highlights
  emitBeveledRingBand(
    corniceAcc,
    corniceOutRing,
    corniceCapRing,
    fasciaTopY,
    crownTopY,
    fasciaV1 - 0.008,
    fasciaV1,
    uScale,
    corniceR * roofAO * 1.03,
    corniceG * roofAO * 1.03,
    corniceB * roofAO * 1.03,
    corniceR * roofAO * 1.08,
    corniceG * roofAO * 1.08,
    corniceB * roofAO * 1.08
  );

  // 5. Crisp horizontal coping rim bridging chamfered crown lip cleanly to raised parapet inner edge
  emitRingStrip(
    corniceAcc,
    corniceCapRing,
    innerParapetRing,
    crownTopY,
    true,
    uScale,
    capVOut,
    corniceR * roofAO * 1.05,
    corniceG * roofAO * 1.05,
    corniceB * roofAO * 1.05,
    corniceR * roofAO * 0.94,
    corniceG * roofAO * 0.94,
    corniceB * roofAO * 0.94,
    capVIn
  );

  // 6. Raised parapet inner wall facing dark recessed tar deck (baked tar-flashing cove AO 0.58 -> 0.94)
  emitRingWalls(
    roofAcc,
    innerParapetRing,
    deckY,
    crownTopY,
    deckY,
    false,
    ROOF_UV_SCALE,
    ROOF_UV_SCALE,
    parapetR * roofAO * 0.58,
    parapetG * roofAO * 0.58,
    parapetB * roofAO * 0.58,
    parapetR * roofAO * 0.94,
    parapetG * roofAO * 0.94,
    parapetB * roofAO * 0.94
  );

  return crownTopY;
}

// ============================================================================
// Sutherland-Hodgman 2D Polygon Clipper for Multi-Tile Parks & Terrain Draping
// ============================================================================

function clipPolygonAxis(
  pts: number[],
  axis: 0 | 1,
  bound: number,
  keepGreater: boolean
): number[] {
  const count = pts.length >> 1;
  if (count < 3) return [];
  const out: number[] = [];

  const isInside = (x: number, z: number): boolean => {
    const val = axis === 0 ? x : z;
    return keepGreater ? val >= bound : val <= bound;
  };

  let sx = pts[(count - 1) * 2];
  let sz = pts[(count - 1) * 2 + 1];
  let sIn = isInside(sx, sz);

  for (let i = 0; i < count; i++) {
    const ex = pts[i * 2];
    const ez = pts[i * 2 + 1];
    const eIn = isInside(ex, ez);

    if (eIn !== sIn) {
      const sVal = axis === 0 ? sx : sz;
      const eVal = axis === 0 ? ex : ez;
      const denom = eVal - sVal;
      const t = Math.abs(denom) > 1e-9 ? clamp((bound - sVal) / denom, 0, 1) : 0;
      const ix = axis === 0 ? bound : sx + (ex - sx) * t;
      const iz = axis === 1 ? bound : sz + (ez - sz) * t;
      out.push(ix, iz);
    }
    if (eIn) {
      out.push(ex, ez);
    }
    sx = ex;
    sz = ez;
    sIn = eIn;
  }

  return out;
}

function clipPolygonToRect(
  ring: Float32Array,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): Float32Array | null {
  let pts: number[] = Array.from(ring);
  pts = clipPolygonAxis(pts, 0, minX, true);
  if (pts.length < 6) return null;
  pts = clipPolygonAxis(pts, 0, maxX, false);
  if (pts.length < 6) return null;
  pts = clipPolygonAxis(pts, 1, minZ, true);
  if (pts.length < 6) return null;
  pts = clipPolygonAxis(pts, 1, maxZ, false);
  if (pts.length < 6) return null;

  const filtered: number[] = [];
  const n = pts.length >> 1;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2];
    const z = pts[i * 2 + 1];
    const len = filtered.length;
    if (len >= 2) {
      const dx = x - filtered[len - 2];
      const dz = z - filtered[len - 1];
      if (dx * dx + dz * dz < 1e-4) continue;
    }
    filtered.push(x, z);
  }
  while (filtered.length >= 6) {
    const dx = filtered[filtered.length - 2] - filtered[0];
    const dz = filtered[filtered.length - 1] - filtered[1];
    if (dx * dx + dz * dz < 1e-4) {
      filtered.length -= 2;
    } else {
      break;
    }
  }
  if (filtered.length < 6) return null;
  return Float32Array.from(filtered);
}

// ============================================================================
// Building Compiler (Podium, Shaft, NYC Setbacks, Parapet, Penthouse, Spire, Spots)
// ============================================================================

function compileBuilding(
  b: BuildingRecord,
  facadeAccs: GeometryAccumulator[],
  podiumAcc: GeometryAccumulator,
  roofAcc: GeometryAccumulator,
  spireMetalAcc: GeometryAccumulator,
  getGroundHeight: (x: number, z: number) => number,
  colliders: BuildingCollider[],
  waterTowerSpots: PropPlacement[],
  hvacSpots: PropPlacement[],
  billboardSpots: BuiltTileAssets['billboardSpots'],
  pointLaunchSpots: BuiltTileAssets['pointLaunchSpots']
): void {
  const cleaned = cleanRing(b.ring, 2.0);
  if (!cleaned) return;

  const { ring, area, cx, cz, minX, maxX, minZ, maxZ } = cleaned;
  const n = ring.length >> 1;
  const height = Math.max(3.5, b.height);

  // Sample exact terrain elevation, falling back gracefully to compiled groundY on waterfront piers
  const sampledCenterY = getGroundHeight(cx, cz);
  const groundY = Number.isFinite(sampledCenterY) && sampledCenterY > 0.5 ? sampledCenterY : b.groundY;

  // Ensure foundation skirt embeds cleanly beneath lowest terrain corner on sloped Manhattan avenues
  let minCornerY = groundY;
  for (let i = 0; i < n; i++) {
    const gy = getGroundHeight(ring[i * 2], ring[i * 2 + 1]);
    if (Number.isFinite(gy) && gy > 0.2 && gy < minCornerY) {
      minCornerY = gy;
    }
  }
  const podiumBottomY = Math.max(groundY - 6.0, Math.min(groundY - 1.5, minCornerY - 1.0));
  const podiumH = Math.min(5.2, height * 0.45);
  const podiumTopY = groundY + podiumH;
  const roofY = groundY + height;

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const minSpan = Math.min(spanX, spanZ);

  const styleIdx = clamp(b.style | 0, 0, BUILDING_STYLE_COUNT - 1);
  const styleMetrics = STYLE_ATLAS_METRICS[styleIdx];
  const facadeAcc = facadeAccs[styleIdx];

  // Deterministic per-building NYC architectural palette (id + style + year, zero GC)
  computeBuildingPalette(b, styleIdx, _palette);
  const {
    facadeR,
    facadeG,
    facadeB,
    podiumR,
    podiumG,
    podiumB,
    corniceR,
    corniceG,
    corniceB,
    useSandstoneCornice,
    roofDeckR,
    roofDeckG,
    roofDeckB,
    parapetR,
    parapetG,
    parapetB,
    pentWallR,
    pentWallG,
    pentWallB,
    louverR,
    louverG,
    louverB,
    louverTopR,
    louverTopG,
    louverTopB,
  } = _palette;
  const corniceTargetAcc = useSandstoneCornice ? facadeAcc : podiumAcc;

  // Register exact polygon collider (augmented with setback topRing & mechanical penthouse OBB below)
  const buildingCollider: BuildingCollider = {
    id: b.id,
    minX: b.minX,
    maxX: b.maxX,
    minZ: b.minZ,
    maxZ: b.maxZ,
    groundY,
    topY: roofY,
    cx: b.cx,
    cz: b.cz,
    ring: b.ring,
    flags: b.flags,
  };
  colliders.push(buildingCollider);

  const baseTris = earcut(ring);
  const [safeCx, safeCz] = findSafeInteriorPoint(ring, cx, cz, baseTris);

  // --------------------------------------------------------------------------
  // 1. Ground-Floor Commercial Podium (framed inset storefront + granite plinth + belt cornice)
  // --------------------------------------------------------------------------
  const podiumInsetDist = Math.min(0.24, minSpan * 0.035);
  const hasPlinth = minSpan >= 4.5;
  const podiumInsetRing = hasPlinth
    ? offsetRingSafe(ring, -podiumInsetDist, safeCx, safeCz, 0.96)
    : ring;

  const hasBeltCourse = height >= 7.0 && podiumH >= 3.0;
  const corniceBotY = hasBeltCourse ? podiumTopY - 0.34 : podiumTopY;
  const storeTopV = hasBeltCourse ? PODIUM_CORNICE_V0 : 1.0;

  const aoBase = STREET_AO_BASE; // 0.52 at street base
  const aoCorniceBot = computeStreetCanyonAO(corniceBotY, groundY, podiumH);
  const aoPodiumTop = computeStreetCanyonAO(podiumTopY, groundY, podiumH); // 0.78 at podium top
  // Subtle recessed under-belt-course shadow at top of recessed storefront
  const aoStoreTop = hasBeltCourse ? aoCorniceBot * 0.86 : aoPodiumTop;

  if (hasPlinth) {
    // Dressed granite sidewalk plinth & foundation skirt (zero buried double walls!)
    const plinthTopY = Math.min(groundY + 0.38, corniceBotY - 0.25);
    if (plinthTopY > podiumBottomY + 0.2) {
      const aoPlinthTop = computeStreetCanyonAO(plinthTopY, groundY, podiumH);
      const plinthRing = offsetRingSafe(ring, 0.07, safeCx, safeCz, 1.01);
      emitPodiumWalls(
        podiumAcc,
        plinthRing,
        podiumBottomY,
        plinthTopY,
        PODIUM_PLINTH_V0,
        PODIUM_PLINTH_V1,
        true,
        podiumR * aoBase,
        podiumG * aoBase,
        podiumB * aoBase,
        podiumR * aoPlinthTop,
        podiumG * aoPlinthTop,
        podiumB * aoPlinthTop
      );
      emitRingStrip(
        podiumAcc,
        plinthRing,
        podiumInsetRing,
        plinthTopY,
        true,
        0.2,
        0.035,
        podiumR * aoPlinthTop * 1.04,
        podiumG * aoPlinthTop * 1.04,
        podiumB * aoPlinthTop * 1.04,
        podiumR * aoPlinthTop * 0.88,
        podiumG * aoPlinthTop * 0.88,
        podiumB * aoPlinthTop * 0.88
      );
      // Above-plinth recessed commercial storefront (v: plinth top -> cornice bottom)
      emitPodiumWalls(
        podiumAcc,
        podiumInsetRing,
        plinthTopY,
        corniceBotY,
        PODIUM_PLINTH_V1,
        storeTopV,
        false,
        podiumR * aoPlinthTop,
        podiumG * aoPlinthTop,
        podiumB * aoPlinthTop,
        podiumR * aoStoreTop,
        podiumG * aoStoreTop,
        podiumB * aoStoreTop
      );
    } else {
      emitPodiumWalls(
        podiumAcc,
        podiumInsetRing,
        podiumBottomY,
        corniceBotY,
        0.0,
        storeTopV,
        false,
        podiumR * aoBase,
        podiumG * aoBase,
        podiumB * aoBase,
        podiumR * aoStoreTop,
        podiumG * aoStoreTop,
        podiumB * aoStoreTop
      );
    }
  } else {
    // Narrow brownstone/lot: solid granite foundation below ground + full storefront above ground
    if (groundY > podiumBottomY + 0.05) {
      emitPodiumWalls(
        podiumAcc,
        podiumInsetRing,
        podiumBottomY,
        groundY,
        PODIUM_PLINTH_V0,
        PODIUM_PLINTH_V1,
        true,
        podiumR * aoBase * 0.92,
        podiumG * aoBase * 0.92,
        podiumB * aoBase * 0.92,
        podiumR * aoBase,
        podiumG * aoBase,
        podiumB * aoBase
      );
    }
    emitPodiumWalls(
      podiumAcc,
      podiumInsetRing,
      groundY,
      corniceBotY,
      0.0,
      storeTopV,
      false,
      podiumR * aoBase,
      podiumG * aoBase,
      podiumB * aoBase,
      podiumR * aoStoreTop,
      podiumG * aoStoreTop,
      podiumB * aoStoreTop
    );
  }

  // Projecting stone belt-course cornice ledge separating podium storefronts from upper tower
  if (hasBeltCourse) {
    const beltRing = minSpan >= 5.0 ? offsetRingSafe(ring, 0.16, safeCx, safeCz, 1.015) : ring;
    const beltR = clamp(podiumR * 1.08, 0.78, 1.32);
    const beltG = clamp(podiumG * 1.08, 0.78, 1.32);
    const beltB = clamp(podiumB * 1.08, 0.78, 1.32);
    emitPodiumWalls(
      podiumAcc,
      beltRing,
      corniceBotY,
      podiumTopY,
      PODIUM_CORNICE_V0,
      PODIUM_CORNICE_V1,
      true,
      beltR * aoCorniceBot,
      beltG * aoCorniceBot,
      beltB * aoCorniceBot,
      beltR * aoPodiumTop * 1.04,
      beltG * aoPodiumTop * 1.04,
      beltB * aoPodiumTop * 1.04
    );
    // Dark crevice AO on underside soffit of belt-course overhang
    emitRingStrip(
      podiumAcc,
      beltRing,
      podiumInsetRing,
      corniceBotY,
      false,
      0.2,
      0.97,
      beltR * aoCorniceBot * 0.88,
      beltG * aoCorniceBot * 0.88,
      beltB * aoCorniceBot * 0.88,
      beltR * aoCorniceBot * 0.66,
      beltG * aoCorniceBot * 0.66,
      beltB * aoCorniceBot * 0.66
    );
    // Sky-lit top ledge of belt course stepping into upper facade shaft
    emitRingStrip(
      podiumAcc,
      beltRing,
      ring,
      podiumTopY,
      true,
      0.2,
      0.97,
      beltR * aoPodiumTop * 1.06,
      beltG * aoPodiumTop * 1.06,
      beltB * aoPodiumTop * 1.06,
      beltR * aoPodiumTop * 0.90,
      beltG * aoPodiumTop * 0.90,
      beltB * aoPodiumTop * 0.90
    );
  }

  // --------------------------------------------------------------------------
  // 2. Main Tower Shaft & Authentic NYC 1916 Zoning Setbacks (flags & 1, height >= 45m)
  // --------------------------------------------------------------------------
  const hasBeveledRoofCornice = styleIdx <= 1 && height >= 12.0;
  const hasSetback = (b.flags & FLAG_SETBACK) !== 0 && height >= 45.0 && minSpan >= 10.0;
  let topRing = ring;
  let topTris = baseTris;
  let topCx = safeCx;
  let topCz = safeCz;
  let topArea = area;
  let mainShaftTopY = roofY;

  if (hasSetback) {
    const setbackY = groundY + height * 0.75;
    mainShaftTopY = setbackY;

    // Lower 75% main tower shaft with full Street-Canyon Height-AO & under-setback recess shadow
    emitFacadeShaftWalls(
      facadeAcc,
      ring,
      podiumTopY,
      setbackY,
      styleMetrics,
      groundY,
      podiumH,
      facadeR,
      facadeG,
      facadeB,
      hasBeveledRoofCornice ? 2.0 : 1.45,
      0.0
    );

    // Step upper 25% inward by ~18% toward centroid for authentic Manhattan wedding-cake profile
    const tier1Ring = scaleRingTowardPoint(ring, safeCx, safeCz, 0.82);
    const tier1Tris = earcut(tier1Ring);
    const tier1Area = Math.abs(ringSignedArea2(tier1Ring)) * 0.5;

    // Recessed dark setback terrace tar deck + raised terrace parapet / beveled setback cornice
    const setbackAO = computeStreetCanyonAO(setbackY, groundY, podiumH);
    emitRingCap(
      roofAcc,
      ring,
      setbackY,
      true,
      ROOF_UV_SCALE,
      baseTris,
      roofDeckR * setbackAO,
      roofDeckG * setbackAO,
      roofDeckB * setbackAO
    );
    const terraceInner = offsetRingSafe(ring, -Math.min(0.42, minSpan * 0.05), safeCx, safeCz, 0.94);
    const terraceParapetH = 0.82;
    if (hasBeveledRoofCornice) {
      emitBeveledCrownCornice(
        corniceTargetAcc,
        roofAcc,
        ring,
        terraceInner,
        setbackY,
        terraceParapetH,
        0.34,
        area,
        safeCx,
        safeCz,
        useSandstoneCornice,
        corniceR,
        corniceG,
        corniceB,
        parapetR,
        parapetG,
        parapetB,
        setbackAO
      );
    } else {
      const terraceParapetTopY = setbackY + terraceParapetH;
      emitRingWalls(
        roofAcc,
        ring,
        setbackY,
        terraceParapetTopY,
        setbackY,
        true,
        ROOF_UV_SCALE,
        ROOF_UV_SCALE,
        parapetR * setbackAO * 0.84,
        parapetG * setbackAO * 0.84,
        parapetB * setbackAO * 0.84,
        parapetR * setbackAO * 1.02,
        parapetG * setbackAO * 1.02,
        parapetB * setbackAO * 1.02
      );
      emitRingWalls(
        roofAcc,
        terraceInner,
        setbackY,
        terraceParapetTopY,
        setbackY,
        false,
        ROOF_UV_SCALE,
        ROOF_UV_SCALE,
        parapetR * setbackAO * 0.58,
        parapetG * setbackAO * 0.58,
        parapetB * setbackAO * 0.58,
        parapetR * setbackAO * 0.94,
        parapetG * setbackAO * 0.94,
        parapetB * setbackAO * 0.94
      );
      emitRingStrip(
        roofAcc,
        ring,
        terraceInner,
        terraceParapetTopY,
        true,
        ROOF_UV_SCALE,
        undefined,
        parapetR * setbackAO * 1.04,
        parapetG * setbackAO * 1.04,
        parapetB * setbackAO * 1.04,
        parapetR * setbackAO * 0.94,
        parapetG * setbackAO * 0.94,
        parapetB * setbackAO * 0.94
      );
    }

    // Supertall towers (>= 120m, wide footprint) receive a classic second wedding-cake crown tier at 90%
    if (height >= 120.0 && minSpan >= 18.0 && tier1Area >= 140.0) {
      const crownY = groundY + height * 0.90;
      emitFacadeShaftWalls(
        facadeAcc,
        tier1Ring,
        setbackY,
        crownY,
        styleMetrics,
        groundY,
        podiumH,
        facadeR,
        facadeG,
        facadeB,
        hasBeveledRoofCornice ? 1.85 : 1.35,
        2.0
      );

      const tier2Ring = scaleRingTowardPoint(ring, safeCx, safeCz, 0.68);
      const tier2Tris = earcut(tier2Ring);
      const tier2Area = Math.abs(ringSignedArea2(tier2Ring)) * 0.5;

      const crownAO = computeStreetCanyonAO(crownY, groundY, podiumH);
      emitRingCap(
        roofAcc,
        tier1Ring,
        crownY,
        true,
        ROOF_UV_SCALE,
        tier1Tris,
        roofDeckR * crownAO,
        roofDeckG * crownAO,
        roofDeckB * crownAO
      );
      const crownInner = offsetRingSafe(tier1Ring, -0.38, safeCx, safeCz, 0.94);
      const crownParapetH = 0.78;
      if (hasBeveledRoofCornice) {
        emitBeveledCrownCornice(
          corniceTargetAcc,
          roofAcc,
          tier1Ring,
          crownInner,
          crownY,
          crownParapetH,
          0.28,
          tier1Area,
          safeCx,
          safeCz,
          useSandstoneCornice,
          corniceR,
          corniceG,
          corniceB,
          parapetR,
          parapetG,
          parapetB,
          crownAO
        );
      } else {
        const crownParapetTopY = crownY + crownParapetH;
        emitRingWalls(
          roofAcc,
          tier1Ring,
          crownY,
          crownParapetTopY,
          crownY,
          true,
          ROOF_UV_SCALE,
          ROOF_UV_SCALE,
          parapetR * crownAO * 0.84,
          parapetG * crownAO * 0.84,
          parapetB * crownAO * 0.84,
          parapetR * crownAO * 1.02,
          parapetG * crownAO * 1.02,
          parapetB * crownAO * 1.02
        );
        emitRingWalls(
          roofAcc,
          crownInner,
          crownY,
          crownParapetTopY,
          crownY,
          false,
          ROOF_UV_SCALE,
          ROOF_UV_SCALE,
          parapetR * crownAO * 0.58,
          parapetG * crownAO * 0.58,
          parapetB * crownAO * 0.58,
          parapetR * crownAO * 0.94,
          parapetG * crownAO * 0.94,
          parapetB * crownAO * 0.94
        );
        emitRingStrip(
          roofAcc,
          tier1Ring,
          crownInner,
          crownParapetTopY,
          true,
          ROOF_UV_SCALE,
          undefined,
          parapetR * crownAO * 1.04,
          parapetG * crownAO * 1.04,
          parapetB * crownAO * 1.04,
          parapetR * crownAO * 0.94,
          parapetG * crownAO * 0.94,
          parapetB * crownAO * 0.94
        );
      }

      emitFacadeShaftWalls(
        facadeAcc,
        tier2Ring,
        crownY,
        roofY,
        styleMetrics,
        groundY,
        podiumH,
        facadeR,
        facadeG,
        facadeB,
        hasBeveledRoofCornice ? 2.0 : 1.35,
        1.8
      );

      topRing = tier2Ring;
      topTris = tier2Tris;
      topArea = tier2Area;
    } else {
      emitFacadeShaftWalls(
        facadeAcc,
        tier1Ring,
        setbackY,
        roofY,
        styleMetrics,
        groundY,
        podiumH,
        facadeR,
        facadeG,
        facadeB,
        hasBeveledRoofCornice ? 2.0 : 1.35,
        2.0
      );
      topRing = tier1Ring;
      topTris = tier1Tris;
      topArea = tier1Area;
    }

    const [tCx, tCz] = findSafeInteriorPoint(topRing, safeCx, safeCz, topTris);
    topCx = tCx;
    topCz = tCz;
    buildingCollider.topRing = topRing;
  } else {
    const shaftUnderShadow = hasBeveledRoofCornice ? 2.0 : height >= 24.0 ? 1.45 : 1.15;
    emitFacadeShaftWalls(
      facadeAcc,
      ring,
      podiumTopY,
      roofY,
      styleMetrics,
      groundY,
      podiumH,
      facadeR,
      facadeG,
      facadeB,
      shaftUnderShadow,
      0.0
    );
  }

  // --------------------------------------------------------------------------
  // 3. Recessed Dark Rooftop Tar Deck, Raised Parapets & Protruding Beveled Crown Cornices
  // --------------------------------------------------------------------------
  const roofAO = computeStreetCanyonAO(roofY, groundY, podiumH);
  emitRingCap(
    roofAcc,
    topRing,
    roofY,
    true,
    ROOF_UV_SCALE,
    topTris,
    roofDeckR * roofAO,
    roofDeckG * roofAO,
    roofDeckB * roofAO
  );

  const topFrame = computeDominantFrame(topRing, topCx, topCz);
  const topMinSpan = Math.min(topFrame.obbW, topFrame.obbD);

  const parapetH = 0.9;
  let parapetTopY = roofY + parapetH;
  const parapetThick = clamp(topMinSpan * 0.07, 0.24, 0.46);
  const innerParapetRing = offsetRingSafe(topRing, -parapetThick, topCx, topCz, 0.92);
  const hasCrownFlash = height >= 24.0 && topMinSpan >= 7.0;

  if (hasBeveledRoofCornice) {
    // Protruding beveled cornice lip overhang (+0.45m outward) on Pre-War & Art Deco roofs
    const corniceOutset = topMinSpan >= 4.5 ? 0.45 : clamp(topMinSpan * 0.095, 0.24, 0.45);
    parapetTopY = emitBeveledCrownCornice(
      corniceTargetAcc,
      roofAcc,
      topRing,
      innerParapetRing,
      roofY,
      parapetH,
      corniceOutset,
      topArea,
      topCx,
      topCz,
      useSandstoneCornice,
      corniceR,
      corniceG,
      corniceB,
      parapetR,
      parapetG,
      parapetB,
      roofAO
    );
  } else if (hasCrownFlash) {
    // Crisp projecting architectural coping crown on Mid-Century / Modern / Civic / Midtown towers
    const copingOutRing = offsetRingSafe(topRing, 0.16, topCx, topCz, 1.016);
    const flashBotY = parapetTopY - 0.18;
    const flashTopY = parapetTopY + 0.08;
    emitRingWalls(
      roofAcc,
      topRing,
      roofY,
      flashBotY,
      roofY,
      true,
      ROOF_UV_SCALE,
      ROOF_UV_SCALE,
      parapetR * roofAO * 0.86,
      parapetG * roofAO * 0.86,
      parapetB * roofAO * 0.86,
      parapetR * roofAO * 0.76,
      parapetG * roofAO * 0.76,
      parapetB * roofAO * 0.76
    );
    emitRingWalls(
      roofAcc,
      innerParapetRing,
      roofY,
      flashTopY,
      roofY,
      false,
      ROOF_UV_SCALE,
      ROOF_UV_SCALE,
      parapetR * roofAO * 0.58,
      parapetG * roofAO * 0.58,
      parapetB * roofAO * 0.58,
      parapetR * roofAO * 0.94,
      parapetG * roofAO * 0.94,
      parapetB * roofAO * 0.94
    );
    emitPodiumWalls(
      podiumAcc,
      copingOutRing,
      flashBotY,
      flashTopY,
      PODIUM_CORNICE_V0,
      PODIUM_CORNICE_V1,
      true,
      corniceR * roofAO * 0.92,
      corniceG * roofAO * 0.92,
      corniceB * roofAO * 0.92,
      corniceR * roofAO * 1.06,
      corniceG * roofAO * 1.06,
      corniceB * roofAO * 1.06
    );
    emitRingStrip(
      podiumAcc,
      copingOutRing,
      topRing,
      flashBotY,
      false,
      0.2,
      0.97,
      corniceR * roofAO * 0.84,
      corniceG * roofAO * 0.84,
      corniceB * roofAO * 0.84,
      corniceR * roofAO * 0.66,
      corniceG * roofAO * 0.66,
      corniceB * roofAO * 0.66
    );
    emitRingStrip(
      podiumAcc,
      copingOutRing,
      innerParapetRing,
      flashTopY,
      true,
      0.2,
      0.97,
      corniceR * roofAO * 1.06,
      corniceG * roofAO * 1.06,
      corniceB * roofAO * 1.06,
      corniceR * roofAO * 0.94,
      corniceG * roofAO * 0.94,
      corniceB * roofAO * 0.94
    );
    parapetTopY = flashTopY;
  } else {
    // Clean 0.9m raised rooftop parapet lip framing recessed dark tar deck
    emitRingWalls(
      roofAcc,
      topRing,
      roofY,
      parapetTopY,
      roofY,
      true,
      ROOF_UV_SCALE,
      ROOF_UV_SCALE,
      parapetR * roofAO * 0.86,
      parapetG * roofAO * 0.86,
      parapetB * roofAO * 0.86,
      parapetR * roofAO * 1.02,
      parapetG * roofAO * 1.02,
      parapetB * roofAO * 1.02
    );
    emitRingWalls(
      roofAcc,
      innerParapetRing,
      roofY,
      parapetTopY,
      roofY,
      false,
      ROOF_UV_SCALE,
      ROOF_UV_SCALE,
      parapetR * roofAO * 0.58,
      parapetG * roofAO * 0.58,
      parapetB * roofAO * 0.58,
      parapetR * roofAO * 0.94,
      parapetG * roofAO * 0.94,
      parapetB * roofAO * 0.94
    );
    emitRingStrip(
      roofAcc,
      topRing,
      innerParapetRing,
      parapetTopY,
      true,
      ROOF_UV_SCALE,
      undefined,
      parapetR * roofAO * 1.04,
      parapetG * roofAO * 1.04,
      parapetB * roofAO * 1.04,
      parapetR * roofAO * 0.94,
      parapetG * roofAO * 0.94,
      parapetB * roofAO * 0.94
    );
  }

  // --------------------------------------------------------------------------
  // 4. Sleek Rooftop Mechanical Penthouse with Tinted Louver Tops (buildings >= 22m)
  // --------------------------------------------------------------------------
  let hasPenthouse = false;
  let phCx = topCx;
  let phCz = topCz;
  let phW = 0;
  let phD = 0;
  let phH = 0;
  let penthouseCrownTopY = roofY;

  if (height >= 22.0 && topArea >= 36.0 && topMinSpan >= 6.5) {
    const hRand = hashFloat(b.id * 73 + 11);
    phW = clamp(topFrame.obbW * (0.34 + hRand * 0.12), 3.2, 16.5);
    phD = clamp(topFrame.obbD * (0.30 + hashFloat(b.id * 97 + 7) * 0.12), 2.8, 13.5);
    phH = clamp(3.1 + (height - 22.0) * 0.022 + hRand * 0.9, 3.2, 7.2);

    if (boxInsideRing(topFrame.obbCx, topFrame.obbCz, phW * 0.52, phD * 0.52, topFrame.angle, topRing)) {
      phCx = topFrame.obbCx;
      phCz = topFrame.obbCz;
      hasPenthouse = true;
    } else {
      let scaleFit = 1.0;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (
          boxInsideRing(
            topCx,
            topCz,
            phW * 0.52 * scaleFit,
            phD * 0.52 * scaleFit,
            topFrame.angle,
            topRing
          )
        ) {
          phW *= scaleFit;
          phD *= scaleFit;
          phCx = topCx;
          phCz = topCz;
          hasPenthouse = phW >= 2.6 && phD >= 2.4;
          break;
        }
        scaleFit *= 0.78;
      }
    }

    if (hasPenthouse) {
      // Main mechanical penthouse enclosure with grounded roof-deck contact AO (0.66 -> 0.98)
      roofAcc.addOrientedBox(
        phCx,
        phCz,
        roofY,
        roofY + phH,
        phW,
        phD,
        topFrame.angle,
        ROOF_UV_SCALE,
        false,
        pentWallR * roofAO * 0.66,
        pentWallG * roofAO * 0.66,
        pentWallB * roofAO * 0.66,
        pentWallR * roofAO * 0.98,
        pentWallG * roofAO * 0.98,
        pentWallB * roofAO * 0.98,
        roofDeckR * roofAO * 0.88,
        roofDeckG * roofAO * 0.88,
        roofDeckB * roofAO * 0.88
      );

      // Stepped architectural coping cornice cap on top of penthouse
      const phCapTopY = roofY + phH + 0.24;
      roofAcc.addOrientedBox(
        phCx,
        phCz,
        roofY + phH - 0.12,
        phCapTopY,
        phW + 0.34,
        phD + 0.34,
        topFrame.angle,
        ROOF_UV_SCALE,
        true,
        parapetR * roofAO * 0.84,
        parapetG * roofAO * 0.84,
        parapetB * roofAO * 0.84,
        parapetR * roofAO * 1.04,
        parapetG * roofAO * 1.04,
        parapetB * roofAO * 1.04,
        parapetR * roofAO * 0.96,
        parapetG * roofAO * 0.96,
        parapetB * roofAO * 0.96
      );

      // Tinted architectural brushed-metal cooling louver collar band around upper mechanical level
      const louverY0 = roofY + phH * 0.54;
      const louverY1 = roofY + phH * 0.86;
      spireMetalAcc.addOrientedBox(
        phCx,
        phCz,
        louverY0,
        louverY1,
        phW + 0.16,
        phD + 0.16,
        topFrame.angle,
        SPIRE_UV_SCALE,
        true,
        louverR * roofAO * 0.82,
        louverG * roofAO * 0.82,
        louverB * roofAO * 0.82,
        louverR * roofAO * 1.00,
        louverG * roofAO * 1.00,
        louverB * roofAO * 1.00,
        louverTopR * roofAO,
        louverTopG * roofAO,
        louverTopB * roofAO
      );

      // Sleek recessed tinted louver top crown / cooling-tower screen atop penthouse cap
      const topLouverH = clamp(phH * 0.24, 0.78, 1.45);
      const topLouverTopY = phCapTopY + topLouverH;
      spireMetalAcc.addOrientedBox(
        phCx,
        phCz,
        phCapTopY,
        topLouverTopY,
        phW * 0.84,
        phD * 0.84,
        topFrame.angle,
        SPIRE_UV_SCALE,
        false,
        louverR * roofAO * 0.78,
        louverG * roofAO * 0.78,
        louverB * roofAO * 0.78,
        louverR * roofAO * 1.02,
        louverG * roofAO * 1.02,
        louverB * roofAO * 1.02,
        louverTopR * roofAO * 0.94,
        louverTopG * roofAO * 0.94,
        louverTopB * roofAO * 0.94
      );
      penthouseCrownTopY = topLouverTopY;

      // Secondary elevator overrun bulkhead with tinted metallic louver cap on tall towers >= 55m
      if (height >= 55.0 && phW >= 6.0 && phD >= 5.0) {
        const bulkH = clamp(phH * 0.42, 1.7, 3.0);
        const bulkTopY = topLouverTopY + bulkH;
        roofAcc.addOrientedBox(
          phCx,
          phCz,
          topLouverTopY,
          bulkTopY,
          phW * 0.50,
          phD * 0.50,
          topFrame.angle,
          ROOF_UV_SCALE,
          false,
          pentWallR * roofAO * 0.76,
          pentWallG * roofAO * 0.76,
          pentWallB * roofAO * 0.76,
          pentWallR * roofAO * 1.00,
          pentWallG * roofAO * 1.00,
          pentWallB * roofAO * 1.00,
          parapetR * roofAO * 0.96,
          parapetG * roofAO * 0.96,
          parapetB * roofAO * 0.96
        );
        // Tinted metallic louver cap crowning the overrun bulkhead
        const bulkCapTopY = bulkTopY + 0.32;
        spireMetalAcc.addOrientedBox(
          phCx,
          phCz,
          bulkTopY,
          bulkCapTopY,
          phW * 0.54,
          phD * 0.54,
          topFrame.angle,
          SPIRE_UV_SCALE,
          true,
          louverR * roofAO * 0.86,
          louverG * roofAO * 0.86,
          louverB * roofAO * 0.86,
          louverR * roofAO * 1.04,
          louverG * roofAO * 1.04,
          louverB * roofAO * 1.04,
          louverTopR * roofAO,
          louverTopG * roofAO,
          louverTopB * roofAO
        );
        penthouseCrownTopY = bulkCapTopY;
      }

      buildingCollider.penthouse = {
        cx: phCx,
        cz: phCz,
        halfW: (phW + 0.34) * 0.5,
        halfD: (phD + 0.34) * 0.5,
        cosA: Math.cos(topFrame.angle),
        sinA: Math.sin(topFrame.angle),
        topY: penthouseCrownTopY,
      };
    }
  }

  // --------------------------------------------------------------------------
  // 5. Sleek Tapered Steel Antenna Spire (flags & 4) with 24-segment smooth rings
  // --------------------------------------------------------------------------
  if ((b.flags & FLAG_SPIRE) !== 0) {
    const spireX = hasPenthouse ? phCx : topCx;
    const spireZ = hasPenthouse ? phCz : topCz;
    const spireBaseY = hasPenthouse ? penthouseCrownTopY : roofY;
    const spireH = clamp(height * (0.18 + hashFloat(b.id * 131) * 0.08), 18.0, 52.0);
    const baseR = clamp(topMinSpan * 0.055, 0.85, 2.1);

    // Tier 1: Steel structural base pedestal + flange ring (subtle contact AO at base)
    const t1Y = spireBaseY + spireH * 0.12;
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, spireBaseY, t1Y, baseR, baseR * 0.72,
      SPIRE_RADIAL_SEGMENTS, false, true, SPIRE_UV_SCALE, 0,
      0.82, 0.83, 0.85, 1.0, 1.0, 1.0
    );
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, t1Y - 0.35, t1Y + 0.25, baseR * 0.92, baseR * 0.86,
      SPIRE_RADIAL_SEGMENTS, true, true, SPIRE_UV_SCALE, spireH * 0.12,
      0.92, 0.93, 0.95, 1.02, 1.02, 1.04
    );

    // Tier 2: Lower broadcast mast shaft + 2 microwave/maintenance gallery collars
    const t2Y = spireBaseY + spireH * 0.48;
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, t1Y, t2Y, baseR * 0.64, baseR * 0.35,
      SPIRE_RADIAL_SEGMENTS, false, true, SPIRE_UV_SCALE, spireH * 0.12,
      0.96, 0.97, 0.99, 1.02, 1.02, 1.04
    );
    const ring1Y = spireBaseY + spireH * 0.28;
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, ring1Y - 0.22, ring1Y + 0.22, baseR * 0.78, baseR * 0.74,
      SPIRE_RADIAL_SEGMENTS, true, true, SPIRE_UV_SCALE, spireH * 0.28,
      0.94, 0.95, 0.97, 1.02, 1.02, 1.04
    );
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, t2Y - 0.25, t2Y + 0.22, baseR * 0.62, baseR * 0.56,
      SPIRE_RADIAL_SEGMENTS, true, true, SPIRE_UV_SCALE, spireH * 0.48,
      0.94, 0.95, 0.97, 1.02, 1.02, 1.04
    );

    // Tier 3: Upper tapered antenna mast + aviation beacon collar
    const t3Y = spireBaseY + spireH * 0.84;
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, t2Y, t3Y, baseR * 0.30, baseR * 0.12,
      SPIRE_RADIAL_SEGMENTS, false, true, SPIRE_UV_SCALE, spireH * 0.48,
      0.98, 0.99, 1.0, 1.04, 1.04, 1.06
    );
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, t3Y - 0.18, t3Y + 0.18, baseR * 0.28, baseR * 0.24,
      SPIRE_RADIAL_SEGMENTS, true, true, SPIRE_UV_SCALE, spireH * 0.84,
      0.98, 0.99, 1.0, 1.04, 1.04, 1.06
    );

    // Tier 4: Lightning needle finial
    const tipY = spireBaseY + spireH;
    spireMetalAcc.addTaperedCylinder(
      spireX, spireZ, t3Y, tipY, baseR * 0.10, 0.035,
      SPIRE_RADIAL_SEGMENTS, false, true, SPIRE_UV_SCALE, spireH * 0.84,
      1.0, 1.0, 1.02, 1.06, 1.06, 1.08
    );

    // High-altitude spire point-launch / perch target
    pointLaunchSpots.push({
      position: new THREE.Vector3(spireX, spireBaseY + spireH * 0.86, spireZ),
      normal: new THREE.Vector3(0, 1, 0),
      kind: 'spire',
    });
  }

  // --------------------------------------------------------------------------
  // 6. Rooftop Prop Spots: Iconic NYC Wooden Water Towers (flags & 2) & HVAC Units
  // --------------------------------------------------------------------------
  const cosA = Math.cos(topFrame.angle);
  const sinA = Math.sin(topFrame.angle);
  let wtPlacedX = 0;
  let wtPlacedZ = 0;
  let hasWaterTowerSpot = false;

  if ((b.flags & FLAG_WATER_TOWER) !== 0 && topArea >= 52.0 && topMinSpan >= 7.2) {
    if (hashFloat(b.id * 41 + 3) < 0.52) {
      const sideSign = hashFloat(b.id * 59 + 1) < 0.5 ? 1 : -1;
      const offsetU = hasPenthouse ? (phW * 0.5 + 2.6) * sideSign : topFrame.obbW * 0.22 * sideSign;
      const offsetV = (hashFloat(b.id * 83 + 5) - 0.5) * Math.min(4.0, topFrame.obbD * 0.28);

      const candidates: ReadonlyArray<[number, number]> = [
        [topCx + offsetU * cosA + offsetV * sinA, topCz - offsetU * sinA + offsetV * cosA],
        [topCx - offsetU * cosA + offsetV * sinA, topCz + offsetU * sinA + offsetV * cosA],
        [topCx + offsetV * cosA + offsetU * sinA, topCz - offsetV * sinA + offsetU * cosA],
        [topCx, topCz],
      ];

      for (let c = 0; c < candidates.length; c++) {
        const wx = candidates[c][0];
        const wz = candidates[c][1];
        if (pointInRing(wx, wz, topRing) && minDistanceToRingEdges(wx, wz, topRing) >= 2.2) {
          if (hasPenthouse) {
            const dx = wx - phCx;
            const dz = wz - phCz;
            const lu = Math.abs(dx * cosA - dz * sinA);
            const lv = Math.abs(dx * sinA + dz * cosA);
            if (lu < phW * 0.5 + 1.8 && lv < phD * 0.5 + 1.8 && c < candidates.length - 1) {
              continue;
            }
          }
          const wtScale = 0.86 + hashFloat(b.id * 107 + 17) * 0.32;
          waterTowerSpots.push({
            x: wx,
            y: roofY,
            z: wz,
            rotY: topFrame.angle + hashFloat(b.id * 19) * Math.PI * 2,
            scale: wtScale,
          });
          wtPlacedX = wx;
          wtPlacedZ = wz;
          hasWaterTowerSpot = true;

          if (height >= 20.0) {
            pointLaunchSpots.push({
              position: new THREE.Vector3(wx, roofY + 6.4 * wtScale, wz),
              normal: new THREE.Vector3(0, 1, 0),
              kind: 'water-tower',
            });
          }
          break;
        }
      }
    }
  }

  // Rooftop HVAC chiller units
  if (height >= 12.0 && topArea >= 62.0 && topMinSpan >= 7.0) {
    const desiredCount = topArea > 320 ? 3 : topArea > 140 ? 2 : 1;
    let placed = 0;
    for (let k = 0; k < desiredCount + 2 && placed < desiredCount; k++) {
      const r1 = hashFloat(b.id * 149 + k * 37 + 13) - 0.5;
      const r2 = hashFloat(b.id * 193 + k * 53 + 29) - 0.5;
      const u = r1 * (topFrame.obbW * 0.62);
      const v = r2 * (topFrame.obbD * 0.62);
      const hx = topFrame.obbCx + u * cosA + v * sinA;
      const hz = topFrame.obbCz - u * sinA + v * cosA;
      if (!pointInRing(hx, hz, topRing) || minDistanceToRingEdges(hx, hz, topRing) < 1.8) continue;

      if (hasPenthouse) {
        const dx = hx - phCx;
        const dz = hz - phCz;
        const lu = Math.abs(dx * cosA - dz * sinA);
        const lv = Math.abs(dx * sinA + dz * cosA);
        if (lu < phW * 0.5 + 1.5 && lv < phD * 0.5 + 1.5) continue;
      }
      if (hasWaterTowerSpot) {
        const dwx = hx - wtPlacedX;
        const dwz = hz - wtPlacedZ;
        if (dwx * dwx + dwz * dwz < 9.0) continue;
      }

      const rotStep = hashFloat(b.id * 31 + k * 17) < 0.5 ? 0 : Math.PI * 0.5;
      hvacSpots.push({
        x: hx,
        y: roofY,
        z: hz,
        rotY: topFrame.angle + rotStep,
        scale: 0.8 + hashFloat(b.id * 67 + k * 23) * 0.52,
      });
      placed++;
    }
  }

  // --------------------------------------------------------------------------
  // 7. Times Square Illuminated Billboard Faces (flags & 8) + steel mounting frames
  // --------------------------------------------------------------------------
  if ((b.flags & FLAG_BILLBOARD) !== 0 && height >= 14.0) {
    interface WallCandidate {
      midX: number;
      midZ: number;
      nx: number;
      nz: number;
      len: number;
    }
    const candidates: WallCandidate[] = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i * 2];
      const az = ring[i * 2 + 1];
      const bx = ring[j * 2];
      const bz = ring[j * 2 + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 7.2) continue;
      // Verified outward normal for area2 > 0 ring: (dz/len, -dx/len)
      candidates.push({
        midX: (ax + bx) * 0.5,
        midZ: (az + bz) * 0.5,
        nx: dz / len,
        nz: -dx / len,
        len,
      });
    }
    candidates.sort((a, c) => c.len - a.len);
    const maxBoards = Math.min(3, candidates.length);
    const availShaftH = mainShaftTopY - podiumTopY;

    for (let i = 0; i < maxBoards; i++) {
      const wall = candidates[i];
      const bw = clamp(wall.len * 0.78, 5.5, 22.0);
      const bh = clamp(Math.min(availShaftH * 0.62, bw * 0.74), 4.6, 22.0);
      if (availShaftH < bh + 1.4) continue;

      // Matches timesSquareNeon.ts LocalToWorldTransform: +Z normal -> (+sin(rotY), 0, +cos(rotY))
      const rotY = Math.atan2(wall.nx, wall.nz);
      const boardCenterY = podiumTopY + 1.8 + bh * 0.5;
      const standoff = 0.42;

      billboardSpots.push({
        x: wall.midX + wall.nx * standoff,
        y: boardCenterY,
        z: wall.midZ + wall.nz * standoff,
        rotY,
        width: bw,
        height: bh,
      });

      // Structural steel mounting bracket behind each billboard (dark gunmetal steel + Height-AO)
      const boardBotAO = computeStreetCanyonAO(boardCenterY - bh * 0.5, groundY, podiumH);
      const boardTopAO = computeStreetCanyonAO(boardCenterY + bh * 0.5, groundY, podiumH);
      spireMetalAcc.addOrientedBox(
        wall.midX + wall.nx * 0.18,
        wall.midZ + wall.nz * 0.18,
        boardCenterY - bh * 0.5 - 0.18,
        boardCenterY + bh * 0.5 + 0.18,
        bw + 0.36,
        0.34,
        rotY,
        SPIRE_UV_SCALE,
        true,
        0.58 * boardBotAO,
        0.60 * boardBotAO,
        0.64 * boardBotAO,
        0.62 * boardTopAO,
        0.64 * boardTopAO,
        0.68 * boardTopAO
      );

      // Stacked upper spectacular LED display on tall Times Square canyon facades
      if (availShaftH >= bh * 2.15 + 5.0 && i < 2) {
        const bw2 = clamp(bw * 0.86, 5.0, 18.0);
        const bh2 = clamp(bh * 0.72, 4.2, 16.0);
        const upperY = boardCenterY + bh * 0.5 + 1.6 + bh2 * 0.5;
        if (upperY + bh2 * 0.5 < mainShaftTopY - 1.2) {
          billboardSpots.push({
            x: wall.midX + wall.nx * standoff,
            y: upperY,
            z: wall.midZ + wall.nz * standoff,
            rotY,
            width: bw2,
            height: bh2,
          });
          const upperBotAO = computeStreetCanyonAO(upperY - bh2 * 0.5, groundY, podiumH);
          const upperTopAO = computeStreetCanyonAO(upperY + bh2 * 0.5, groundY, podiumH);
          spireMetalAcc.addOrientedBox(
            wall.midX + wall.nx * 0.18,
            wall.midZ + wall.nz * 0.18,
            upperY - bh2 * 0.5 - 0.16,
            upperY + bh2 * 0.5 + 0.16,
            bw2 + 0.32,
            0.34,
            rotY,
            SPIRE_UV_SCALE,
            true,
            0.58 * upperBotAO,
            0.60 * upperBotAO,
            0.64 * upperBotAO,
            0.62 * upperTopAO,
            0.64 * upperTopAO,
            0.68 * upperTopAO
          );
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 8. Prominent Rooftop Corner Point-Launch Spots
  // --------------------------------------------------------------------------
  if (height >= 14.0) {
    const tn = topRing.length >> 1;
    const cornerCandidates: Array<{
      x: number;
      z: number;
      nx: number;
      nz: number;
      score: number;
    }> = [];

    for (let i = 0; i < tn; i++) {
      const prev = (i - 1 + tn) % tn;
      const next = (i + 1) % tn;
      const px = topRing[prev * 2];
      const pz = topRing[prev * 2 + 1];
      const vx = topRing[i * 2];
      const vz = topRing[i * 2 + 1];
      const nxP = topRing[next * 2];
      const nzP = topRing[next * 2 + 1];

      const e0x = vx - px;
      const e0z = vz - pz;
      const l0 = Math.hypot(e0x, e0z);
      const e1x = nxP - vx;
      const e1z = nzP - vz;
      const l1 = Math.hypot(e1x, e1z);
      if (l0 < 3.5 || l1 < 3.5) continue;

      // Convex outward corner test for ring with area2 > 0
      const cross = (e0x * e1z - e0z * e1x) / (l0 * l1);
      if (cross < 0.38) continue;

      const n0x = e0z / l0;
      const n0z = -e0x / l0;
      const n1x = e1z / l1;
      const n1z = -e1x / l1;
      let bx = n0x + n1x;
      let bz = n0z + n1z;
      const bLen = Math.hypot(bx, bz);
      if (bLen < 1e-4) continue;
      bx /= bLen;
      bz /= bLen;

      cornerCandidates.push({
        x: vx,
        z: vz,
        nx: bx,
        nz: bz,
        score: cross * Math.min(l0, l1),
      });
    }

    cornerCandidates.sort((a, c) => c.score - a.score);
    const chosenX: number[] = [];
    const chosenZ: number[] = [];
    const maxCorners = height >= 40 ? 4 : 2;

    for (let i = 0; i < cornerCandidates.length && chosenX.length < maxCorners; i++) {
      const c = cornerCandidates[i];
      let tooClose = false;
      for (let j = 0; j < chosenX.length; j++) {
        const dx = c.x - chosenX[j];
        const dz = c.z - chosenZ[j];
        if (dx * dx + dz * dz < 49.0) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      chosenX.push(c.x);
      chosenZ.push(c.z);

      const launchNorm = new THREE.Vector3(c.nx * 0.55, 0.835, c.nz * 0.55).normalize();
      pointLaunchSpots.push({
        position: new THREE.Vector3(c.x, parapetTopY + 0.04, c.z),
        normal: launchNorm,
        kind: 'rooftop-corner',
      });
    }
  }
}

// ============================================================================
// Street Ribbon Compiler (Mitered Joins, NYC Lane Markings, Curb Streetlamps)
// ============================================================================

function pointInsideAnyCollider(
  x: number,
  z: number,
  colliders: BuildingCollider[]
): boolean {
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ) {
      if (pointInRing(x, z, c.ring)) return true;
    }
  }
  return false;
}

/**
 * Emits a painted road stripe segment aligned along a street sub-segment at lateral offset `latOffset`.
 */
function emitStripeQuad(
  acc: GeometryAccumulator,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  rx: number,
  rz: number,
  latOffset: number,
  halfStripeW: number,
  yA: number,
  yB: number,
  nx: number,
  ny: number,
  nz: number,
  cr: number,
  cg: number,
  cb: number
): void {
  const c0x = ax + rx * latOffset;
  const c0z = az + rz * latOffset;
  const c1x = bx + rx * latOffset;
  const c1z = bz + rz * latOffset;
  const wx = rx * halfStripeW;
  const wz = rz * halfStripeW;

  acc.addQuad(
    c0x - wx, yA, c0z - wz,
    c0x + wx, yA, c0z + wz,
    c1x + wx, yB, c1z + wz,
    c1x - wx, yB, c1z - wz,
    nx, ny, nz,
    0, 0, 1, 0, 1, 1, 0, 1,
    cr, cg, cb
  );
}

function compileStreets(
  streets: StreetRecord[],
  streetAcc: GeometryAccumulator,
  markingsAcc: GeometryAccumulator,
  getGroundHeight: (x: number, z: number) => number,
  colliders: BuildingCollider[],
  streetlampSpots: PropPlacement[],
  pointLaunchSpots: BuiltTileAssets['pointLaunchSpots']
): void {
  const lampCellSize = 18.0;
  const lampGrid = new Map<number, number[]>();

  const tryPlaceStreetlamp = (
    lx: number,
    lz: number,
    rotY: number,
    scale: number,
    isAvenue: boolean
  ): void => {
    const cx = Math.floor(lx / lampCellSize);
    const cz = Math.floor(lz / lampCellSize);
    const minDistSq = 16.5 * 16.5;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const key = ((cx + dx) * 73856093) ^ ((cz + dz) * 19349663);
        const bucket = lampGrid.get(key);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i += 2) {
          const ex = lx - bucket[i];
          const ez = lz - bucket[i + 1];
          if (ex * ex + ez * ez < minDistSq) return;
        }
      }
    }

    const groundY = getGroundHeight(lx, lz);
    if (!Number.isFinite(groundY) || groundY < 0.5) return;
    if (pointInsideAnyCollider(lx, lz, colliders)) return;

    const key = (cx * 73856093) ^ (cz * 19349663);
    let bucket = lampGrid.get(key);
    if (!bucket) {
      bucket = [];
      lampGrid.set(key, bucket);
    }
    bucket.push(lx, lz);

    streetlampSpots.push({ x: lx, y: groundY, z: lz, rotY, scale });

    if (isAvenue && streetlampSpots.length % 3 === 0) {
      pointLaunchSpots.push({
        position: new THREE.Vector3(lx, groundY + 6.8 * scale, lz),
        normal: new THREE.Vector3(0, 1, 0),
        kind: 'lamp',
      });
    }
  };

  // NYC DOT road-marking thermoplastic colors (linearized sRGB-friendly tones)
  const yellowR = 0.88;
  const yellowG = 0.68;
  const yellowB = 0.14;
  const whiteR = 0.86;
  const whiteG = 0.88;
  const whiteB = 0.90;

  for (let sIdx = 0; sIdx < streets.length; sIdx++) {
    const s = streets[sIdx];
    const rawPts = s.points;
    const rawCount = rawPts.length >> 1;
    // Skip pedestrian footpaths (trafDir === 3) so walkways never render bright asphalt ribbons
    if (rawCount < 2 || s.width < 1.0 || s.trafDir === TRAF_DIR_PEDESTRIAN) continue;

    // 1. Clean duplicate points and subdivide long segments for smooth terrain hugging
    const ptsX: number[] = [];
    const ptsZ: number[] = [];
    for (let i = 0; i < rawCount; i++) {
      const x = rawPts[i * 2];
      const z = rawPts[i * 2 + 1];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (ptsX.length === 0) {
        ptsX.push(x);
        ptsZ.push(z);
        continue;
      }
      const prevX = ptsX[ptsX.length - 1];
      const prevZ = ptsZ[ptsZ.length - 1];
      const segLen = Math.hypot(x - prevX, z - prevZ);
      if (segLen < 0.25) continue;
      if (segLen > STREET_SUBDIV_MAX_LEN) {
        const steps = Math.ceil(segLen / STREET_SUBDIV_MAX_LEN);
        for (let st = 1; st <= steps; st++) {
          const t = st / steps;
          ptsX.push(prevX + (x - prevX) * t);
          ptsZ.push(prevZ + (z - prevZ) * t);
        }
      } else {
        ptsX.push(x);
        ptsZ.push(z);
      }
    }

    const count = ptsX.length;
    if (count < 2) continue;

    // Detect Central Park interior bounds (inset ~38m inside 5th Ave, CPW, 59th St & 110th St)
    const firstX = ptsX[0];
    const firstZ = ptsZ[0];
    const lastX = ptsX[count - 1];
    const lastZ = ptsZ[count - 1];
    const midIdx = count >> 1;
    const midX = count === 2 ? (firstX + lastX) * 0.5 : ptsX[midIdx];
    const midZ = count === 2 ? (firstZ + lastZ) * 0.5 : ptsZ[midIdx];
    const inCentralPark =
      isInsideCentralParkInterior(midX, midZ) ||
      (isInsideCentralParkInterior(firstX, firstZ) && isInsideCentralParkInterior(lastX, lastZ));

    // Skip bright asphalt ribbons & highway markings for Central Park pedestrian footpaths,
    // narrow trails (< 6.0m), and LION-encoded interior park walkways/footbridges so emerald lawns stay clean
    if (
      inCentralPark &&
      (s.width < 6.0 || s.roadClass === ROAD_CLASS_LOCAL || s.roadClass === ROAD_CLASS_BRIDGE)
    ) {
      continue;
    }

    const halfW = s.width * 0.5;
    // Layered elevation bias cleanly ABOVE parks_grass (+0.12m) & parks_plaza (+0.14m) so
    // real perimeter avenues & transverses are NEVER buried beneath park grass polygons,
    // while millimeter stagger prevents intersection Z-fighting
    let classBias = 0.16;
    if (s.roadClass === ROAD_CLASS_AVENUE) classBias = 0.175;
    else if (s.roadClass === ROAD_CLASS_HIGHWAY || s.roadClass === ROAD_CLASS_BRIDGE) {
      classBias = 0.185;
    }
    const elevOffset = classBias + (sIdx % 7) * 0.0012;

    // Precompute segment unit directions & right-hand unit normals: Right = F x Up = (-dz, 0, dx)
    const segDirX = new Float32Array(count - 1);
    const segDirZ = new Float32Array(count - 1);
    const segRightX = new Float32Array(count - 1);
    const segRightZ = new Float32Array(count - 1);
    const segLens = new Float32Array(count - 1);

    for (let i = 0; i < count - 1; i++) {
      const dx = ptsX[i + 1] - ptsX[i];
      const dz = ptsZ[i + 1] - ptsZ[i];
      const len = Math.hypot(dx, dz);
      segLens[i] = len;
      if (len > 1e-5) {
        const inv = 1 / len;
        segDirX[i] = dx * inv;
        segDirZ[i] = dz * inv;
        segRightX[i] = -dz * inv;
        segRightZ[i] = dx * inv;
      }
    }

    // 2. Compute mitered left/right curb positions & along-axis UVs
    const leftX = new Float32Array(count);
    const leftY = new Float32Array(count);
    const leftZ = new Float32Array(count);
    const rightX = new Float32Array(count);
    const rightY = new Float32Array(count);
    const rightZ = new Float32Array(count);
    const centerY = new Float32Array(count);
    const alongV = new Float32Array(count);

    const endOverlap = Math.min(1.4, halfW * 0.22);
    let accumDist = 0;

    for (let i = 0; i < count; i++) {
      if (i > 0) accumDist += segLens[i - 1];
      alongV[i] = accumDist * ROAD_V_SCALE;

      let px = ptsX[i];
      let pz = ptsZ[i];
      let mx: number;
      let mz: number;
      let miterScale = 1.0;

      if (i === 0) {
        mx = segRightX[0];
        mz = segRightZ[0];
        px -= segDirX[0] * endOverlap;
        pz -= segDirZ[0] * endOverlap;
      } else if (i === count - 1) {
        mx = segRightX[count - 2];
        mz = segRightZ[count - 2];
        px += segDirX[count - 2] * endOverlap;
        pz += segDirZ[count - 2] * endOverlap;
      } else {
        const r0x = segRightX[i - 1];
        const r0z = segRightZ[i - 1];
        const r1x = segRightX[i];
        const r1z = segRightZ[i];
        mx = r0x + r1x;
        mz = r0z + r1z;
        const mLen = Math.hypot(mx, mz);
        if (mLen < 0.2) {
          mx = r1x;
          mz = r1z;
          miterScale = 1.0;
        } else {
          mx /= mLen;
          mz /= mLen;
          const dot = mx * r1x + mz * r1z;
          miterScale = Math.min(1.85, 1.0 / Math.max(0.45, dot));
        }
      }

      const off = halfW * miterScale;
      const lx = px - mx * off;
      const lz = pz - mz * off;
      const rx = px + mx * off;
      const rz = pz + mz * off;

      const cH = getGroundHeight(px, pz);
      const lH = getGroundHeight(lx, lz);
      const rH = getGroundHeight(rx, rz);
      const centerValid = Number.isFinite(cH) ? cH : 2.0;
      const leftSample = Number.isFinite(lH) ? lH : centerValid;
      const rightSample = Number.isFinite(rH) ? rH : centerValid;

      centerY[i] = centerValid + elevOffset;
      leftX[i] = lx;
      leftZ[i] = lz;
      leftY[i] = centerValid * 0.55 + leftSample * 0.45 + elevOffset;
      rightX[i] = rx;
      rightZ[i] = rz;
      rightY[i] = centerValid * 0.55 + rightSample * 0.45 + elevOffset;
    }

    // 3. Emit asphalt ribbon quads + aligned NYC yellow/white dashed avenue markings
    // Never paint dotted/double highway centerlines across Central Park interior lawns
    const emitMarkings = !inCentralPark && s.width >= 7.5;
    const isTwoWay = s.trafDir === TRAF_DIR_TWO_WAY;
    const laneCount = Math.max(1, Math.min(6, s.lanes || Math.round(s.width / 3.4)));
    let dashCursor = 0;

    for (let i = 0; i < count - 1; i++) {
      const lx0 = leftX[i];
      const ly0 = leftY[i];
      const lz0 = leftZ[i];
      const rx0 = rightX[i];
      const ry0 = rightY[i];
      const rz0 = rightZ[i];
      const rx1 = rightX[i + 1];
      const ry1 = rightY[i + 1];
      const rz1 = rightZ[i + 1];
      const lx1 = leftX[i + 1];
      const ly1 = leftY[i + 1];
      const lz1 = leftZ[i + 1];

      const ax = rx0 - lx0;
      const ay = ry0 - ly0;
      const az = rz0 - lz0;
      const bx = rx1 - lx0;
      const by = ry1 - ly0;
      const bz = rz1 - lz0;
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-6) continue;
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const v0 = alongV[i];
      const v1 = alongV[i + 1];
      // Verify per-triangle upward (+Y) winding so acute hairpin road turns never produce inverted faces
      const tri1CrossY = (rz0 - lz0) * (rx1 - lx0) - (rx0 - lx0) * (rz1 - lz0);
      const tri2CrossY = (rz1 - lz0) * (lx1 - lx0) - (rx1 - lx0) * (lz1 - lz0);
      if (Math.abs(tri1CrossY) > 1e-4 || Math.abs(tri2CrossY) > 1e-4) {
        const iL0 = streetAcc.addVertex(lx0, ly0, lz0, nx, ny, nz, 0, v0);
        const iR0 = streetAcc.addVertex(rx0, ry0, rz0, nx, ny, nz, 1, v0);
        const iR1 = streetAcc.addVertex(rx1, ry1, rz1, nx, ny, nz, 1, v1);
        const iL1 = streetAcc.addVertex(lx1, ly1, lz1, nx, ny, nz, 0, v1);
        if (Math.abs(tri1CrossY) > 1e-4) {
          if (tri1CrossY > 0) streetAcc.addTriangle(iL0, iR0, iR1);
          else streetAcc.addTriangle(iL0, iR1, iR0);
        }
        if (Math.abs(tri2CrossY) > 1e-4) {
          if (tri2CrossY > 0) streetAcc.addTriangle(iL0, iR1, iL1);
          else streetAcc.addTriangle(iL0, iL1, iR1);
        }
      }

      // NYC Thermoplastic Road Markings (double-yellow centerlines + dashed white lane dividers)
      const segLen = segLens[i];
      if (emitMarkings && segLen > 2.2) {
        const paintLift = 0.016;
        const p0x = ptsX[i];
        const p0z = ptsZ[i];
        const dx = segDirX[i];
        const dz = segDirZ[i];
        const rx = segRightX[i];
        const rz = segRightZ[i];

        // Keep markings cleanly back from intersection crosswalk boxes at endpoints
        const trimStart = i === 0 ? Math.min(segLen * 0.25, 3.2) : 0.0;
        const trimEnd = i === count - 2 ? Math.min(segLen * 0.25, 3.2) : 0.0;
        const usableStart = trimStart;
        const usableEnd = segLen - trimEnd;

        if (usableEnd > usableStart + 1.0) {
          const yStartBase = centerY[i] + (centerY[i + 1] - centerY[i]) * (usableStart / segLen) + paintLift;
          const yEndBase = centerY[i] + (centerY[i + 1] - centerY[i]) * (usableEnd / segLen) + paintLift;

          // Double solid Manhattan yellow centerline on two-way avenues & streets
          if (isTwoWay && s.width >= 9.0) {
            const sx = p0x + dx * usableStart;
            const sz = p0z + dz * usableStart;
            const ex = p0x + dx * usableEnd;
            const ez = p0z + dz * usableEnd;
            emitStripeQuad(
              markingsAcc, sx, sz, ex, ez, rx, rz,
              -0.13, 0.06, yStartBase, yEndBase, nx, ny, nz,
              yellowR, yellowG, yellowB
            );
            emitStripeQuad(
              markingsAcc, sx, sz, ex, ez, rx, rz,
              0.13, 0.06, yStartBase, yEndBase, nx, ny, nz,
              yellowR, yellowG, yellowB
            );
          }

          // Dashed white lane dividers aligned with avenue travel lanes (3.0m paint / 6.0m gap)
          const usableW = s.width - 1.6;
          const laneDividers: number[] = [];
          if (laneCount >= 2 && usableW >= 6.0) {
            const stepW = usableW / laneCount;
            for (let l = 1; l < laneCount; l++) {
              const lat = -usableW * 0.5 + l * stepW;
              // Skip center divider when double-yellow centerline already occupies center
              if (isTwoWay && Math.abs(lat) < 0.75) continue;
              laneDividers.push(lat);
            }
          }

          if (laneDividers.length > 0) {
            const cycle = 9.0;
            const dashLen = 3.0;
            let d = usableStart;
            while (d < usableEnd) {
              const phase = (dashCursor + d) % cycle;
              if (phase < dashLen) {
                const segEnd = Math.min(usableEnd, d + (dashLen - phase));
                if (segEnd - d > 0.35) {
                  const t0 = d / segLen;
                  const t1 = segEnd / segLen;
                  const ya = centerY[i] + (centerY[i + 1] - centerY[i]) * t0 + paintLift;
                  const yb = centerY[i] + (centerY[i + 1] - centerY[i]) * t1 + paintLift;
                  const sx = p0x + dx * d;
                  const sz = p0z + dz * d;
                  const ex = p0x + dx * segEnd;
                  const ez = p0z + dz * segEnd;
                  for (let li = 0; li < laneDividers.length; li++) {
                    emitStripeQuad(
                      markingsAcc, sx, sz, ex, ez, rx, rz,
                      laneDividers[li], 0.065, ya, yb, nx, ny, nz,
                      whiteR, whiteG, whiteB
                    );
                  }
                }
                d = segEnd + (cycle - dashLen);
              } else {
                d += cycle - phase;
              }
            }
          }
        }
        dashCursor += segLen;
      }
    }

    // 4. Emit spaced curbside streetlampSpots along avenues & streets
    if (s.roadClass === ROAD_CLASS_BRIDGE) continue;

    const isAvenue = s.roadClass === ROAD_CLASS_AVENUE || s.roadClass === ROAD_CLASS_HIGHWAY;
    const spacing = isAvenue ? 34.0 : 42.0;
    const curbOffset = halfW + 0.55;
    const lampScale = isAvenue ? 1.06 : 0.92;
    const bothSides = s.width >= 15.0;

    let distSinceLamp = 10.0;
    let sideToggle = sIdx & 1;

    for (let i = 0; i < count - 1; i++) {
      const segLen = segLens[i];
      if (segLen < 1e-3) continue;
      let cursor = distSinceLamp;
      const dx = segDirX[i];
      const dz = segDirZ[i];
      const rx = segRightX[i];
      const rz = segRightZ[i];

      while (cursor <= segLen - 6.0) {
        const baseX = ptsX[i] + dx * cursor;
        const baseZ = ptsZ[i] + dz * cursor;

        if (bothSides) {
          tryPlaceStreetlamp(
            baseX + rx * curbOffset,
            baseZ + rz * curbOffset,
            Math.atan2(-rx, -rz),
            lampScale,
            isAvenue
          );
          tryPlaceStreetlamp(
            baseX - rx * curbOffset,
            baseZ - rz * curbOffset,
            Math.atan2(rx, rz),
            lampScale,
            isAvenue
          );
        } else {
          const sign = (sideToggle++ & 1) === 0 ? 1 : -1;
          tryPlaceStreetlamp(
            baseX + rx * curbOffset * sign,
            baseZ + rz * curbOffset * sign,
            Math.atan2(-rx * sign, -rz * sign),
            lampScale,
            isAvenue
          );
        }
        cursor += spacing;
      }
      distSinceLamp = cursor - segLen;
      if (distSinceLamp < 0) distSinceLamp = 0;
    }
  }
}

// ============================================================================
// Park Triangulator (Grass +0.12m, Plazas +0.14m, Central Park Water Basins +0.20m)
// ============================================================================

function emitDrapedPolygon(
  acc: GeometryAccumulator,
  polyRing: Float32Array,
  origRingForValidation: Float32Array | null,
  elevOffset: number,
  uvScale: number,
  flatWaterNormal: boolean,
  getGroundHeight: (x: number, z: number) => number
): void {
  const n = polyRing.length >> 1;
  if (n < 3) return;
  const tris = earcut(polyRing);
  if (tris.length < 3) return;

  const base = acc.vertCount;
  for (let i = 0; i < n; i++) {
    const x = polyRing[i * 2];
    const z = polyRing[i * 2 + 1];
    const gy = getGroundHeight(x, z);
    const y = (Number.isFinite(gy) ? gy : 2.0) + elevOffset;

    let nx = 0;
    let ny = 1;
    let nz = 0;
    if (!flatWaterNormal) {
      const hL = getGroundHeight(x - 4.0, z);
      const hR = getGroundHeight(x + 4.0, z);
      const hD = getGroundHeight(x, z - 4.0);
      const hU = getGroundHeight(x, z + 4.0);
      if (
        Number.isFinite(hL) &&
        Number.isFinite(hR) &&
        Number.isFinite(hD) &&
        Number.isFinite(hU)
      ) {
        const dHx = (hR - hL) * 0.125;
        const dHz = (hU - hD) * 0.125;
        const len = Math.hypot(-dHx, 1.0, -dHz);
        nx = -dHx / len;
        ny = 1.0 / len;
        nz = -dHz / len;
      }
    }
    acc.addVertex(x, y, z, nx, ny, nz, x * uvScale, z * uvScale);
  }

  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i];
    const b = tris[i + 1];
    const c = tris[i + 2];
    const x0 = polyRing[a * 2];
    const z0 = polyRing[a * 2 + 1];
    const x1 = polyRing[b * 2];
    const z1 = polyRing[b * 2 + 1];
    const x2 = polyRing[c * 2];
    const z2 = polyRing[c * 2 + 1];
    const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
    if (Math.abs(crossY) < 1e-5) continue;

    if (origRingForValidation) {
      const mx = (x0 + x1 + x2) / 3;
      const mz = (z0 + z1 + z2) / 3;
      if (!pointInRing(mx, mz, origRingForValidation)) continue;
    }

    if (crossY > 0) {
      acc.addTriangle(base + a, base + b, base + c);
    } else {
      acc.addTriangle(base + a, base + c, base + b);
    }
  }
}

function compileParks(
  tile: TileData,
  parkGrassAcc: GeometryAccumulator,
  parkWaterAcc: GeometryAccumulator,
  parkPlazaAcc: GeometryAccumulator,
  getGroundHeight: (x: number, z: number) => number
): void {
  const tileMinX = tile.tx * TILE_SIZE;
  const tileMaxX = tileMinX + TILE_SIZE;
  const tileMinZ = tile.tz * TILE_SIZE;
  const tileMaxZ = tileMinZ + TILE_SIZE;

  for (let pIdx = 0; pIdx < tile.parks.length; pIdx++) {
    const park: ParkRecord = tile.parks[pIdx];
    const cleaned = cleanRing(park.ring, 4.0);
    if (!cleaned) continue;

    let acc: GeometryAccumulator;
    let elevOffset: number;
    let uvScale: number;
    let flatWaterNormal = false;

    if (park.kind === 1) {
      acc = parkWaterAcc;
      elevOffset = 0.20;
      uvScale = PARK_WATER_UV_SCALE;
      flatWaterNormal = true;
    } else if (park.kind === 2) {
      acc = parkPlazaAcc;
      elevOffset = 0.14;
      uvScale = PARK_PLAZA_UV_SCALE;
    } else {
      acc = parkGrassAcc;
      elevOffset = 0.12;
      uvScale = PARK_GRASS_UV_SCALE;
    }

    // Clip every park polygon to this 512m tile's exact bounds so multi-tile parks (Central Park)
    // stitch seamlessly across adjacent tiles with zero coplanar Z-fighting
    const clipped = clipPolygonToRect(cleaned.ring, tileMinX, tileMaxX, tileMinZ, tileMaxZ);
    if (!clipped) continue;

    let cMinX = Infinity;
    let cMaxX = -Infinity;
    let cMinZ = Infinity;
    let cMaxZ = -Infinity;
    for (let i = 0; i < clipped.length; i += 2) {
      const x = clipped[i];
      const z = clipped[i + 1];
      if (x < cMinX) cMinX = x;
      if (x > cMaxX) cMaxX = x;
      if (z < cMinZ) cMinZ = z;
      if (z > cMaxZ) cMaxZ = z;
    }

    const spanX = cMaxX - cMinX;
    const spanZ = cMaxZ - cMinZ;
    if (spanX < 0.5 || spanZ < 0.5) continue;

    if (spanX <= PARK_DRAPE_THRESHOLD && spanZ <= PARK_DRAPE_THRESHOLD) {
      emitDrapedPolygon(
        acc,
        clipped,
        cleaned.ring,
        elevOffset,
        uvScale,
        flatWaterNormal,
        getGroundHeight
      );
    } else {
      const gx0 = Math.floor(cMinX / PARK_CELL_SIZE) * PARK_CELL_SIZE;
      const gz0 = Math.floor(cMinZ / PARK_CELL_SIZE) * PARK_CELL_SIZE;
      for (let x = gx0; x < cMaxX; x += PARK_CELL_SIZE) {
        const x1 = Math.min(tileMaxX, x + PARK_CELL_SIZE);
        const x0 = Math.max(tileMinX, x);
        if (x1 - x0 < 0.25) continue;
        for (let z = gz0; z < cMaxZ; z += PARK_CELL_SIZE) {
          const z1 = Math.min(tileMaxZ, z + PARK_CELL_SIZE);
          const z0 = Math.max(tileMinZ, z);
          if (z1 - z0 < 0.25) continue;
          const cellRing = clipPolygonToRect(clipped, x0, x1, z0, z1);
          if (!cellRing) continue;
          emitDrapedPolygon(
            acc,
            cellRing,
            cleaned.ring,
            elevOffset,
            uvScale,
            flatWaterNormal,
            getGroundHeight
          );
        }
      }
    }
  }
}

// ============================================================================
// Public Entry Point
// ============================================================================

function ensureVertexColorsEnabled(mat: THREE.MeshStandardMaterial | undefined): void {
  if (mat && !mat.vertexColors) {
    mat.vertexColors = true;
    mat.needsUpdate = true;
  }
}

export function buildTileGeometry(
  tile: TileData,
  mats: ArchitectureMaterialSet,
  getGroundHeight: (x: number, z: number) => number
): BuiltTileAssets {
  const group = new THREE.Group();
  group.name = `tile_${tile.tx}_${tile.tz}`;

  // Seamlessly enable vertexColors on building style, podium, roof, and penthouse/spire metal materials
  // so per-building architectural tint + Street-Canyon Height-AO work natively alongside pbrArchitectureAtlas.ts
  for (let s = 0; s < mats.styles.length; s++) {
    ensureVertexColorsEnabled(mats.styles[s]);
  }
  ensureVertexColorsEnabled(mats.podium);
  ensureVertexColorsEnabled(mats.roof);
  ensureVertexColorsEnabled(mats.spireMetal);

  const colliders: BuildingCollider[] = [];
  const waterTowerSpots: PropPlacement[] = [];
  const hvacSpots: PropPlacement[] = [];
  const streetlampSpots: PropPlacement[] = [];
  const billboardSpots: BuiltTileAssets['billboardSpots'] = [];
  const pointLaunchSpots: BuiltTileAssets['pointLaunchSpots'] = [];

  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];

  const bCount = tile.buildings.length;
  const sCount = tile.streets.length;
  const pCount = tile.parks.length;

  const facadeAccs: GeometryAccumulator[] = new Array(BUILDING_STYLE_COUNT);
  const perStyleEst = Math.max(64, Math.ceil(bCount * 22));
  for (let s = 0; s < BUILDING_STYLE_COUNT; s++) {
    facadeAccs[s] = new GeometryAccumulator(perStyleEst, perStyleEst * 2, true);
  }
  const podiumAcc = new GeometryAccumulator(Math.max(128, bCount * 32), Math.max(256, bCount * 64), true);
  const roofAcc = new GeometryAccumulator(Math.max(128, bCount * 32), Math.max(256, bCount * 64), true);
  const spireMetalAcc = new GeometryAccumulator(Math.max(128, bCount * 16), Math.max(256, bCount * 32), true);
  const streetAcc = new GeometryAccumulator(Math.max(128, sCount * 16), Math.max(256, sCount * 24));
  const markingsAcc = new GeometryAccumulator(Math.max(64, sCount * 12), Math.max(128, sCount * 18), true);
  const parkGrassAcc = new GeometryAccumulator(Math.max(64, pCount * 48), Math.max(128, pCount * 96));
  const parkWaterAcc = new GeometryAccumulator(64, 128);
  const parkPlazaAcc = new GeometryAccumulator(64, 128);

  // 1. Compile all buildings into 6 style buckets + podium + roof + spireMetal
  for (let i = 0; i < bCount; i++) {
    compileBuilding(
      tile.buildings[i],
      facadeAccs,
      podiumAcc,
      roofAcc,
      spireMetalAcc,
      getGroundHeight,
      colliders,
      waterTowerSpots,
      hvacSpots,
      billboardSpots,
      pointLaunchSpots
    );
  }

  // 2. Compile mitered asphalt roadway ribbons, aligned NYC lane markings & curb streetlamps
  if (sCount > 0) {
    compileStreets(
      tile.streets,
      streetAcc,
      markingsAcc,
      getGroundHeight,
      colliders,
      streetlampSpots,
      pointLaunchSpots
    );
  }

  // 3. Compile earcut-triangulated parks: grass (+0.12m), plazas (+0.14m), Central Park ponds (+0.20m)
  if (pCount > 0) {
    compileParks(tile, parkGrassAcc, parkWaterAcc, parkPlazaAcc, getGroundHeight);
  }

  const addBucketMesh = (
    name: string,
    acc: GeometryAccumulator,
    material: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean
  ): void => {
    const geo = acc.toBufferGeometry();
    if (!geo) return;
    ownedGeometries.push(geo);
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  };

  // 6 merged facade buckets (one per BuildingStyle 0..5)
  for (let s = 0; s < BUILDING_STYLE_COUNT; s++) {
    const mat = mats.styles[s] ?? mats.styles[0];
    if (mat) {
      addBucketMesh(`buildings_style_${s}`, facadeAccs[s], mat, true, true);
    }
  }
  addBucketMesh('buildings_podium', podiumAcc, mats.podium, true, true);
  addBucketMesh('buildings_roof', roofAcc, mats.roof, true, true);
  addBucketMesh('buildings_spire_metal', spireMetalAcc, mats.spireMetal, true, true);
  addBucketMesh('streets_asphalt', streetAcc, mats.roadAsphalt, false, true);

  if (markingsAcc.indexCount > 0) {
    const markingsMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.76,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    ownedMaterials.push(markingsMat);
    addBucketMesh('streets_markings', markingsAcc, markingsMat, false, true);
  }

  addBucketMesh('parks_grass', parkGrassAcc, mats.parkGrass, false, true);
  addBucketMesh('parks_plaza', parkPlazaAcc, mats.parkPlaza, false, true);

  // Shimmering reflective Central Park pond / reservoir surface (kind = 1, +0.20m)
  if (parkWaterAcc.indexCount > 0) {
    const pondWaterMat = new THREE.MeshStandardMaterial({
      color: 0x164456,
      roughness: 0.08,
      metalness: 0.42,
      envMapIntensity: 1.75,
    });
    ownedMaterials.push(pondWaterMat);
    addBucketMesh('parks_water', parkWaterAcc, pondWaterMat, false, true);
  }

  group.matrixAutoUpdate = false;
  group.updateMatrix();

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < ownedGeometries.length; i++) {
      ownedGeometries[i].dispose();
    }
    ownedGeometries.length = 0;
    // Only dispose tile-local materials (pond water / road markings); NEVER dispose shared `mats`!
    for (let i = 0; i < ownedMaterials.length; i++) {
      ownedMaterials[i].dispose();
    }
    ownedMaterials.length = 0;
    group.clear();
  };

  return {
    group,
    colliders,
    waterTowerSpots,
    hvacSpots,
    streetlampSpots,
    billboardSpots,
    pointLaunchSpots,
    dispose,
  };
}
