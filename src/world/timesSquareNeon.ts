import * as THREE from 'three';
import type { LightingState } from '../types';
import { latLonToXZ } from './worldCoords';

export interface BillboardSpot {
  x: number;
  y: number;
  z: number;
  rotY: number;
  width: number;
  height: number;
}

interface HeroBillboardDef {
  id: string;
  lat: number;
  lon: number;
  /** Plaza focal point this hero Jumbotron faces toward */
  targetLat: number;
  targetLon: number;
  y: number;
  width: number;
  height: number;
  /** Signed cylindrical wrap angle in radians (>0 convex outward, <0 concave stadium embrace, 0 flat) */
  arcAngle: number;
  /** Slight downward/upward architectural pitch in radians */
  tiltX: number;
  /** Program variant 0..7 */
  variant: number;
  /** Multi-zone layout mode 0..3 */
  zoneLayout: number;
  /** Curated color signature 0..5 */
  palette: number;
  /** Deterministic phase seed 0..1 */
  seed: number;
  /** Cabinet structural depth in meters */
  depth: number;
  /** Include cantilevered service catwalk & safety rail */
  hasCatwalk: boolean;
}

interface HeroBounds {
  x: number;
  y: number;
  z: number;
  radiusXZ: number;
  halfH: number;
}

interface TileBillboardEntry {
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
}

interface PointLightRig {
  light: THREE.PointLight;
  phaseOffset: number;
  speed: number;
  baseIntensity: number;
}

// ============================================================================
// Constants & Iconic 18-Jumbotron Times Square Bowtie Ring
// Exact real-world bowtie coordinates: 40.7565,-73.9860 to 40.7592,-73.9850
// ============================================================================

const POINT_LIGHT_ACTIVE_RADIUS = 450;
const POINT_LIGHT_ACTIVE_RADIUS_SQ = POINT_LIGHT_ACTIVE_RADIUS * POINT_LIGHT_ACTIVE_RADIUS;
const POINT_LIGHT_FADE_START = 365;

const TIMES_SQUARE_CENTER_LAT = 40.75785;
const TIMES_SQUARE_CENTER_LON = -73.98555;
const TIMES_SQUARE_CENTER_Y = 44.0;

/**
 * 18 iconic curved and angled hero Jumbotrons framing the real Times Square bowtie
 * from One Times Square (42nd St) through the 45th St Broadway/7th Ave crossover
 * up to Duffy Square & 2 Times Square (47th St).
 */
const HERO_JUMBOTRONS: readonly HeroBillboardDef[] = [
  // --- SOUTH FOCAL STACK: ONE TIMES SQUARE (42nd–43rd St, facing North into bowtie) ---
  {
    id: 'one_tsq_lower',
    lat: 40.75668,
    lon: -73.98626,
    targetLat: 40.7582,
    targetLon: -73.98555,
    y: 31.0,
    width: 21.0,
    height: 14.5,
    arcAngle: 0.26,
    tiltX: 0.03,
    variant: 0,
    zoneLayout: 1,
    palette: 1,
    seed: 0.07,
    depth: 0.95,
    hasCatwalk: true,
  },
  {
    id: 'one_tsq_mid',
    lat: 40.75666,
    lon: -73.98627,
    targetLat: 40.7582,
    targetLon: -73.98555,
    y: 52.0,
    width: 19.5,
    height: 20.5,
    arcAngle: 0.22,
    tiltX: 0.02,
    variant: 2,
    zoneLayout: 0,
    palette: 0,
    seed: 0.21,
    depth: 0.95,
    hasCatwalk: true,
  },
  {
    id: 'one_tsq_crown',
    lat: 40.75664,
    lon: -73.98628,
    targetLat: 40.7582,
    targetLon: -73.98555,
    y: 78.5,
    width: 17.5,
    height: 24.0,
    arcAngle: 0.14,
    tiltX: 0.04,
    variant: 3,
    zoneLayout: 2,
    palette: 3,
    seed: 0.37,
    depth: 0.85,
    hasCatwalk: false,
  },

  // --- SOUTH-WEST CANYON: 3 TIMES SQUARE / REUTERS & 7 TIMES SQUARE ---
  {
    id: 'reuters_vertical_blade',
    lat: 40.75696,
    lon: -73.98658,
    targetLat: 40.7571,
    targetLon: -73.98575,
    y: 56.0,
    width: 14.5,
    height: 38.0,
    arcAngle: 0.56,
    tiltX: 0.0,
    variant: 1,
    zoneLayout: 2,
    palette: 2,
    seed: 0.13,
    depth: 0.9,
    hasCatwalk: false,
  },
  {
    id: 'three_tsq_marquee',
    lat: 40.75722,
    lon: -73.98642,
    targetLat: 40.75735,
    targetLon: -73.9856,
    y: 28.0,
    width: 28.5,
    height: 11.5,
    arcAngle: 0.2,
    tiltX: 0.04,
    variant: 5,
    zoneLayout: 1,
    palette: 4,
    seed: 0.44,
    depth: 0.85,
    hasCatwalk: true,
  },
  {
    id: 'seven_tsq_upper',
    lat: 40.75684,
    lon: -73.9865,
    targetLat: 40.7572,
    targetLon: -73.98565,
    y: 88.0,
    width: 20.0,
    height: 21.0,
    arcAngle: 0.12,
    tiltX: 0.05,
    variant: 4,
    zoneLayout: 0,
    palette: 5,
    seed: 0.62,
    depth: 0.85,
    hasCatwalk: false,
  },

  // --- SOUTH-EAST CANYON: NASDAQ CYLINDER & 1500 BROADWAY ---
  {
    id: 'nasdaq_cylinder_tower',
    lat: 40.75705,
    lon: -73.98556,
    targetLat: 40.75725,
    targetLon: -73.98625,
    y: 47.0,
    width: 31.0,
    height: 36.0,
    arcAngle: 1.04,
    tiltX: 0.0,
    variant: 1,
    zoneLayout: 1,
    palette: 0,
    seed: 0.19,
    depth: 1.1,
    hasCatwalk: true,
  },
  {
    id: 'broadway_1500_ribbon',
    lat: 40.75743,
    lon: -73.9853,
    targetLat: 40.75755,
    targetLon: -73.98605,
    y: 29.5,
    width: 34.0,
    height: 12.0,
    arcAngle: 0.44,
    tiltX: 0.03,
    variant: 6,
    zoneLayout: 3,
    palette: 5,
    seed: 0.53,
    depth: 0.9,
    hasCatwalk: true,
  },
  {
    id: 'broadway_1500_upper',
    lat: 40.75747,
    lon: -73.98528,
    targetLat: 40.75758,
    targetLon: -73.98605,
    y: 58.0,
    width: 22.5,
    height: 26.0,
    arcAngle: 0.18,
    tiltX: 0.03,
    variant: 7,
    zoneLayout: 0,
    palette: 3,
    seed: 0.77,
    depth: 0.9,
    hasCatwalk: false,
  },

  // --- CENTRAL BOWTIE WAIST (45th St): MARRIOTT MARQUIS & 1540 BROADWAY ---
  {
    id: 'marriott_marquis_mega_ribbon',
    lat: 40.75802,
    lon: -73.986,
    targetLat: 40.75788,
    targetLon: -73.9852,
    y: 40.0,
    width: 54.0,
    height: 19.0,
    arcAngle: -0.18,
    tiltX: 0.03,
    variant: 6,
    zoneLayout: 3,
    palette: 0,
    seed: 0.29,
    depth: 1.05,
    hasCatwalk: true,
  },
  {
    id: 'marriott_marquis_crown',
    lat: 40.75808,
    lon: -73.98604,
    targetLat: 40.75792,
    targetLon: -73.9852,
    y: 68.0,
    width: 29.0,
    height: 16.5,
    arcAngle: -0.1,
    tiltX: 0.05,
    variant: 0,
    zoneLayout: 1,
    palette: 1,
    seed: 0.83,
    depth: 0.85,
    hasCatwalk: false,
  },
  {
    id: 'broadway_1540_spectacular',
    lat: 40.75796,
    lon: -73.985,
    targetLat: 40.75805,
    targetLon: -73.9858,
    y: 48.0,
    width: 24.5,
    height: 31.0,
    arcAngle: 0.32,
    tiltX: 0.02,
    variant: 2,
    zoneLayout: 0,
    palette: 4,
    seed: 0.41,
    depth: 0.95,
    hasCatwalk: true,
  },
  {
    id: 'broadway_1540_canopy_ticker',
    lat: 40.75786,
    lon: -73.98506,
    targetLat: 40.75795,
    targetLon: -73.98585,
    y: 24.5,
    width: 31.0,
    height: 9.0,
    arcAngle: 0.28,
    tiltX: 0.05,
    variant: 3,
    zoneLayout: 1,
    palette: 1,
    seed: 0.68,
    depth: 0.8,
    hasCatwalk: false,
  },

  // --- NORTH BOWTIE / DUFFY SQUARE FLANKS (46th–47th St) ---
  {
    id: 'duffy_east_panoramic',
    lat: 40.75858,
    lon: -73.98474,
    targetLat: 40.75852,
    targetLon: -73.9855,
    y: 44.0,
    width: 29.0,
    height: 22.5,
    arcAngle: 0.36,
    tiltX: 0.02,
    variant: 5,
    zoneLayout: 0,
    palette: 2,
    seed: 0.11,
    depth: 0.95,
    hasCatwalk: true,
  },
  {
    id: 'duffy_west_pillar',
    lat: 40.75864,
    lon: -73.98566,
    targetLat: 40.75845,
    targetLon: -73.98495,
    y: 54.0,
    width: 19.0,
    height: 31.0,
    arcAngle: 0.42,
    tiltX: 0.02,
    variant: 4,
    zoneLayout: 2,
    palette: 5,
    seed: 0.59,
    depth: 0.9,
    hasCatwalk: false,
  },
  {
    id: 'duffy_west_broadway_marquee',
    lat: 40.75846,
    lon: -73.98576,
    targetLat: 40.75835,
    targetLon: -73.985,
    y: 25.0,
    width: 26.0,
    height: 10.5,
    arcAngle: 0.14,
    tiltX: 0.04,
    variant: 0,
    zoneLayout: 1,
    palette: 1,
    seed: 0.91,
    depth: 0.8,
    hasCatwalk: true,
  },

  // --- NORTH FOCAL STACK: 2 TIMES SQUARE (47th–48th St, facing South down entire bowtie) ---
  {
    id: 'two_tsq_lower_wave',
    lat: 40.75908,
    lon: -73.98502,
    targetLat: 40.7574,
    targetLon: -73.9858,
    y: 36.5,
    width: 27.0,
    height: 18.5,
    arcAngle: 0.5,
    tiltX: 0.03,
    variant: 7,
    zoneLayout: 1,
    palette: 0,
    seed: 0.33,
    depth: 1.0,
    hasCatwalk: true,
  },
  {
    id: 'two_tsq_upper_crown',
    lat: 40.75912,
    lon: -73.985,
    targetLat: 40.7574,
    targetLon: -73.9858,
    y: 64.5,
    width: 24.5,
    height: 24.5,
    arcAngle: 0.38,
    tiltX: 0.04,
    variant: 6,
    zoneLayout: 0,
    palette: 4,
    seed: 0.74,
    depth: 0.95,
    hasCatwalk: true,
  },
];

// Vibrant Times Square kinetic bounce-light palette (linear-friendly RGB)
const NEON_BOUNCE_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.08, 0.88, 1.0], // Electric Cyan
  [1.0, 0.14, 0.62], // Hot Broadway Magenta
  [1.0, 0.76, 0.16], // Champagne Marquee Gold
  [0.08, 0.95, 0.56], // Midtown Emerald
  [1.0, 0.16, 0.28], // Crimson Spectacular
  [0.48, 0.32, 1.0], // Neon Electric Violet
];

// ============================================================================
// Geometry Accumulators (Fast Zero-Overhead Merged BufferGeometry Builders)
// ============================================================================

class ScreenGeometryBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uvs: number[] = [];
  private panelData: number[] = [];
  private panelSize: number[] = [];
  private indices: number[] = [];
  private vertexCount = 0;

  addVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    variant: number,
    seed: number,
    zoneLayout: number,
    heroBoost: number,
    widthM: number,
    heightM: number,
    curvature: number,
    palette: number
  ): number {
    this.positions.push(px, py, pz);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    this.panelData.push(variant, seed, zoneLayout, heroBoost);
    this.panelSize.push(widthM, heightM, curvature, palette);
    return this.vertexCount++;
  }

  addQuad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geo.setAttribute('aPanelData', new THREE.Float32BufferAttribute(this.panelData, 4));
    geo.setAttribute('aPanelSize', new THREE.Float32BufferAttribute(this.panelSize, 4));
    geo.setIndex(this.indices);
    geo.computeBoundingSphere();
    return geo;
  }
}

class StandardGeometryBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uvs: number[] = [];
  private indices: number[] = [];
  private vertexCount = 0;

  addVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number
  ): number {
    this.positions.push(px, py, pz);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    return this.vertexCount++;
  }

  addQuad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  /**
   * Appends a transformed local-space axis-aligned box into the merged world buffer
   * with outward normals and physical-meter UVs for crisp PBR brushed-steel tiling.
   */
  addLocalBox(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    xform: LocalToWorldTransform
  ): void {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const uvScale = 0.35;

    // +Z front
    this.addLocalQuad(
      cx - hx, cy - hy, cz + hz,
      cx + hx, cy - hy, cz + hz,
      cx + hx, cy + hy, cz + hz,
      cx - hx, cy + hy, cz + hz,
      0, 0, 1, sx * uvScale, sy * uvScale, xform
    );
    // -Z back
    this.addLocalQuad(
      cx + hx, cy - hy, cz - hz,
      cx - hx, cy - hy, cz - hz,
      cx - hx, cy + hy, cz - hz,
      cx + hx, cy + hy, cz - hz,
      0, 0, -1, sx * uvScale, sy * uvScale, xform
    );
    // +X right
    this.addLocalQuad(
      cx + hx, cy - hy, cz + hz,
      cx + hx, cy - hy, cz - hz,
      cx + hx, cy + hy, cz - hz,
      cx + hx, cy + hy, cz + hz,
      1, 0, 0, sz * uvScale, sy * uvScale, xform
    );
    // -X left
    this.addLocalQuad(
      cx - hx, cy - hy, cz - hz,
      cx - hx, cy - hy, cz + hz,
      cx - hx, cy + hy, cz + hz,
      cx - hx, cy + hy, cz - hz,
      -1, 0, 0, sz * uvScale, sy * uvScale, xform
    );
    // +Y top
    this.addLocalQuad(
      cx - hx, cy + hy, cz + hz,
      cx + hx, cy + hy, cz + hz,
      cx + hx, cy + hy, cz - hz,
      cx - hx, cy + hy, cz - hz,
      0, 1, 0, sx * uvScale, sz * uvScale, xform
    );
    // -Y bottom
    this.addLocalQuad(
      cx - hx, cy - hy, cz - hz,
      cx + hx, cy - hy, cz - hz,
      cx + hx, cy - hy, cz + hz,
      cx - hx, cy - hy, cz + hz,
      0, -1, 0, sx * uvScale, sz * uvScale, xform
    );
  }

  addLocalQuad(
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    lnx: number, lny: number, lnz: number,
    uMax: number, vMax: number,
    xform: LocalToWorldTransform
  ): void {
    const [wnx, wny, wnz] = xform.transformNormal(lnx, lny, lnz);
    const [wx0, wy0, wz0] = xform.transformPoint(x0, y0, z0);
    const [wx1, wy1, wz1] = xform.transformPoint(x1, y1, z1);
    const [wx2, wy2, wz2] = xform.transformPoint(x2, y2, z2);
    const [wx3, wy3, wz3] = xform.transformPoint(x3, y3, z3);

    const a = this.addVertex(wx0, wy0, wz0, wnx, wny, wnz, 0, 0);
    const b = this.addVertex(wx1, wy1, wz1, wnx, wny, wnz, uMax, 0);
    const c = this.addVertex(wx2, wy2, wz2, wnx, wny, wnz, uMax, vMax);
    const d = this.addVertex(wx3, wy3, wz3, wnx, wny, wnz, 0, vMax);
    this.addQuad(a, b, c, d);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geo.setIndex(this.indices);
    geo.computeBoundingSphere();
    return geo;
  }
}

class TrimGeometryBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uvs: number[] = [];
  private trimData: number[] = [];
  private indices: number[] = [];
  private vertexCount = 0;

  addVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    palette: number,
    seed: number,
    lengthM: number
  ): number {
    this.positions.push(px, py, pz);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    this.trimData.push(palette, seed, lengthM);
    return this.vertexCount++;
  }

  addQuad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geo.setAttribute('aTrimData', new THREE.Float32BufferAttribute(this.trimData, 3));
    geo.setIndex(this.indices);
    geo.computeBoundingSphere();
    return geo;
  }
}

/**
 * Lightweight local->world rigid transform (Euler YXZ with rotY and tiltX)
 * so geometry assembly creates zero Matrix4/Vector3 garbage.
 */
class LocalToWorldTransform {
  private readonly cosY: number;
  private readonly sinY: number;
  private readonly cosX: number;
  private readonly sinX: number;
  private readonly tx: number;
  private readonly ty: number;
  private readonly tz: number;

  constructor(tx: number, ty: number, tz: number, rotY: number, tiltX = 0) {
    this.tx = tx;
    this.ty = ty;
    this.tz = tz;
    this.cosY = Math.cos(rotY);
    this.sinY = Math.sin(rotY);
    this.cosX = Math.cos(tiltX);
    this.sinX = Math.sin(tiltX);
  }

  transformPoint(lx: number, ly: number, lz: number): [number, number, number] {
    // Pitch around local X first
    const y1 = ly * this.cosX - lz * this.sinX;
    const z1 = ly * this.sinX + lz * this.cosX;
    // Yaw around world Y
    const wx = lx * this.cosY + z1 * this.sinY + this.tx;
    const wz = -lx * this.sinY + z1 * this.cosY + this.tz;
    return [wx, y1 + this.ty, wz];
  }

  transformNormal(lnx: number, lny: number, lnz: number): [number, number, number] {
    const ny1 = lny * this.cosX - lnz * this.sinX;
    const nz1 = lny * this.sinX + lnz * this.cosX;
    const wnx = lnx * this.cosY + nz1 * this.sinY;
    const wnz = -lnx * this.sinY + nz1 * this.cosY;
    const invLen = 1 / (Math.hypot(wnx, ny1, wnz) || 1);
    return [wnx * invLen, ny1 * invLen, wnz * invLen];
  }
}

// ============================================================================
// Parametric Arc Sampling (Unified Convex / Concave / Flat Cylindrical Math)
// ============================================================================

interface ArcSample {
  x: number;
  z: number;
  nx: number;
  nz: number;
  tx: number;
  tz: number;
}

function sampleArc(u: number, width: number, arcAngle: number, normalOffset: number): ArcSample {
  if (Math.abs(arcAngle) < 0.002) {
    return {
      x: (u - 0.5) * width,
      z: normalOffset,
      nx: 0,
      nz: 1,
      tx: 1,
      tz: 0,
    };
  }
  const theta = (u - 0.5) * arcAngle;
  const radius = width / arcAngle; // Positive for convex, negative for concave
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const bx = radius * sinT;
  const bz = radius * (cosT - 1.0);
  // Outward normal is always (sinT, 0, cosT) for both convex and concave!
  return {
    x: bx + sinT * normalOffset,
    z: bz + cosT * normalOffset,
    nx: sinT,
    nz: cosT,
    tx: cosT,
    tz: -sinT,
  };
}

/**
 * Emits a curved cylindrical strip quad-band between two profile rings (y0, zOff0) and (y1, zOff1)
 * with smooth analytical normals across all horizontal arc segments.
 */
function appendCurvedChassisBand(
  builder: StandardGeometryBuilder,
  xform: LocalToWorldTransform,
  width: number,
  arcAngle: number,
  segsU: number,
  y0: number,
  zOff0: number,
  y1: number,
  zOff1: number,
  flipWinding: boolean,
  uvScale = 0.35
): void {
  const dy = y1 - y0;
  const dz = zOff1 - zOff0;
  const segLen = Math.hypot(dy, dz) || 1;
  // Local profile normal in (Y, NormalZ) plane: cross((+tangentU), (0, dy, dz))
  // tangentU = (tx, 0, tz), profileDir = (nx*dz, dy, nz*dz)
  // Using right-hand rule: front-facing when going u0->u1, ring0->ring1
  const nOutY = -dz / segLen;
  const nOutN = dy / segLen;
  const sign = flipWinding ? -1 : 1;

  const row0: number[] = new Array(segsU + 1);
  const row1: number[] = new Array(segsU + 1);
  const vMax = segLen * uvScale;

  for (let i = 0; i <= segsU; i++) {
    const u = i / segsU;
    const uCoord = u * width * uvScale;
    const s0 = sampleArc(u, width, arcAngle, zOff0);
    const s1 = sampleArc(u, width, arcAngle, zOff1);

    const lnx = s0.nx * nOutN * sign;
    const lny = nOutY * sign;
    const lnz = s0.nz * nOutN * sign;
    const [wnx, wny, wnz] = xform.transformNormal(lnx, lny, lnz);

    const [wx0, wy0, wz0] = xform.transformPoint(s0.x, y0, s0.z);
    const [wx1, wy1, wz1] = xform.transformPoint(s1.x, y1, s1.z);

    row0[i] = builder.addVertex(wx0, wy0, wz0, wnx, wny, wnz, uCoord, 0);
    row1[i] = builder.addVertex(wx1, wy1, wz1, wnx, wny, wnz, uCoord, vMax);
  }

  for (let i = 0; i < segsU; i++) {
    if (!flipWinding) {
      builder.addQuad(row0[i], row0[i + 1], row1[i + 1], row1[i]);
    } else {
      builder.addQuad(row0[i], row1[i], row1[i + 1], row0[i + 1]);
    }
  }
}

/**
 * Emits a curved architectural LED Jumbotron (screen + chamfered steel cabinet + glare-hood bezel +
 * overhanging coping flanges + rear stiffening I-beams + cantilever mounting trusses + optional catwalk +
 * perimeter LED chaser rim trim).
 */
function buildCurvedHeroBillboard(
  def: HeroBillboardDef,
  x: number,
  z: number,
  rotY: number,
  screenBuilder: ScreenGeometryBuilder,
  chassisBuilder: StandardGeometryBuilder,
  trimBuilder: TrimGeometryBuilder
): void {
  const xform = new LocalToWorldTransform(x, def.y, z, rotY, def.tiltX);
  const w = def.width;
  const h = def.height;
  const halfH = h * 0.5;
  const depth = def.depth;
  const arc = def.arcAngle;

  // >= 24 segments for curved hero Jumbotrons per film-reference geometry standard
  const segsU = Math.abs(arc) > 0.01 ? Math.max(24, Math.min(36, Math.round(w * 0.85))) : 8;
  const segsV = 4;

  const bezelSide = Math.min(0.42, Math.max(0.24, w * 0.016));
  const bezelTop = Math.min(0.48, Math.max(0.28, h * 0.02));
  const screenW = Math.max(1.0, w - bezelSide * 2);
  const screenH = Math.max(1.0, h - bezelTop * 2);
  const screenArc = arc * (screenW / w);
  const screenZ = depth * 0.5 + 0.02;
  const hoodZ = screenZ + 0.22; // Protruding glare hood lip around screen
  const frontBezelZ = screenZ + 0.08;
  const backZ = -depth * 0.5;

  // --- 1. LED Screen Surface ---
  const screenGrid: number[][] = [];
  for (let j = 0; j <= segsV; j++) {
    const v = j / segsV;
    const ly = (v - 0.5) * screenH;
    const row: number[] = new Array(segsU + 1);
    for (let i = 0; i <= segsU; i++) {
      const u = i / segsU;
      const s = sampleArc(u, screenW, screenArc, screenZ);
      const [wx, wy, wz] = xform.transformPoint(s.x, ly, s.z);
      const [wnx, wny, wnz] = xform.transformNormal(s.nx, 0, s.nz);
      row[i] = screenBuilder.addVertex(
        wx, wy, wz,
        wnx, wny, wnz,
        u, v,
        def.variant, def.seed, def.zoneLayout, 1.0,
        screenW, screenH, arc, def.palette
      );
    }
    screenGrid.push(row);
  }
  for (let j = 0; j < segsV; j++) {
    for (let i = 0; i < segsU; i++) {
      screenBuilder.addQuad(
        screenGrid[j][i],
        screenGrid[j][i + 1],
        screenGrid[j + 1][i + 1],
        screenGrid[j + 1][i]
      );
    }
  }

  // --- 2. Curved Rear Cabinet Shell + Chamfered Glare-Hood Bezel + Coping Flanges ---
  const flangeH = 0.34;
  const flangeOverhangZ = hoodZ + 0.14;
  const outerHalfH = halfH + flangeH;

  // Rear cabinet curved back wall (faces -N)
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, -halfH, backZ, halfH, backZ, true);

  // Top beveled glare-hood inner chamfer (screen top -> hood lip)
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, screenH * 0.5, screenZ, halfH, hoodZ, false);
  // Top front face of glare hood + upper coping flange step
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, halfH, hoodZ, halfH + 0.14, flangeOverhangZ, false);
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, halfH + 0.14, flangeOverhangZ, outerHalfH, flangeOverhangZ, false);
  // Top roof coping cap back to rear
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, outerHalfH, flangeOverhangZ, outerHalfH, backZ - 0.12, false);
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, outerHalfH, backZ - 0.12, halfH, backZ, false);

  // Bottom beveled glare-hood inner chamfer (hood lip -> screen bottom)
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, -halfH, hoodZ, -screenH * 0.5, screenZ, false);
  // Bottom front face + lower coping flange step
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, -outerHalfH, flangeOverhangZ, -halfH - 0.14, flangeOverhangZ, false);
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, -halfH - 0.14, flangeOverhangZ, -halfH, hoodZ, false);
  // Bottom soffit cap back to rear
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, -outerHalfH, backZ - 0.12, -outerHalfH, flangeOverhangZ, false);
  appendCurvedChassisBand(chassisBuilder, xform, w, arc, segsU, -halfH, backZ, -outerHalfH, backZ - 0.12, false);

  // Left & Right solid beveled side cheeks & inner glare-hood frame posts
  for (const side of [-1, 1] as const) {
    const uOuter = side < 0 ? 0 : 1;
    const uInner = side < 0 ? bezelSide / w : 1 - bezelSide / w;
    const sOutBack = sampleArc(uOuter, w, arc, backZ);
    const sOutHood = sampleArc(uOuter, w, arc, hoodZ);
    const sInHood = sampleArc(uInner, w, arc, frontBezelZ);
    const sInScreen = sampleArc(uInner, w, arc, screenZ);

    // Outer side cheek (faces +-tangent)
    const cheekNx = sOutHood.tx * side;
    const cheekNz = sOutHood.tz * side;
    if (side > 0) {
      chassisBuilder.addLocalQuad(
        sOutHood.x, -outerHalfH, sOutHood.z,
        sOutBack.x, -outerHalfH, sOutBack.z,
        sOutBack.x, outerHalfH, sOutBack.z,
        sOutHood.x, outerHalfH, sOutHood.z,
        cheekNx, 0, cheekNz, depth * 0.4, h * 0.35, xform
      );
      // Front side frame face
      chassisBuilder.addLocalQuad(
        sInHood.x, -halfH, sInHood.z,
        sOutHood.x, -halfH, sOutHood.z,
        sOutHood.x, halfH, sOutHood.z,
        sInHood.x, halfH, sInHood.z,
        sOutHood.nx, 0, sOutHood.nz, bezelSide * 0.5, h * 0.35, xform
      );
      // Inner recessed chamfer into LED screen
      chassisBuilder.addLocalQuad(
        sInScreen.x, -screenH * 0.5, sInScreen.z,
        sInHood.x, -halfH, sInHood.z,
        sInHood.x, halfH, sInHood.z,
        sInScreen.x, screenH * 0.5, sInScreen.z,
        -sOutHood.tx, 0, -sOutHood.tz, 0.25, h * 0.35, xform
      );
    } else {
      chassisBuilder.addLocalQuad(
        sOutBack.x, -outerHalfH, sOutBack.z,
        sOutHood.x, -outerHalfH, sOutHood.z,
        sOutHood.x, outerHalfH, sOutHood.z,
        sOutBack.x, outerHalfH, sOutBack.z,
        cheekNx, 0, cheekNz, depth * 0.4, h * 0.35, xform
      );
      // Front side frame face
      chassisBuilder.addLocalQuad(
        sOutHood.x, -halfH, sOutHood.z,
        sInHood.x, -halfH, sInHood.z,
        sInHood.x, halfH, sInHood.z,
        sOutHood.x, halfH, sOutHood.z,
        sOutHood.nx, 0, sOutHood.nz, bezelSide * 0.5, h * 0.35, xform
      );
      // Inner recessed chamfer into LED screen
      chassisBuilder.addLocalQuad(
        sInHood.x, -halfH, sInHood.z,
        sInScreen.x, -screenH * 0.5, sInScreen.z,
        sInScreen.x, screenH * 0.5, sInScreen.z,
        sInHood.x, halfH, sInHood.z,
        sOutHood.tx, 0, sOutHood.tz, 0.25, h * 0.35, xform
      );
    }
  }

  // --- 3. Rear Structural Steel Stiffening Ribs & Cantilevered Mounting Trusses ---
  const ribCount = Math.max(3, Math.min(8, Math.round(w / 5.5) + 1));
  const trussReach = 2.1;
  for (let r = 0; r < ribCount; r++) {
    const u = ribCount === 1 ? 0.5 : 0.08 + (r / (ribCount - 1)) * 0.84;
    const s = sampleArc(u, w, arc, backZ - 0.28);
    // Vertical steel spine column along rear of cabinet
    chassisBuilder.addLocalBox(s.x, 0, s.z, 0.34, h * 0.94, 0.48, xform);

    // Cantilevered horizontal mounting arms at upper & lower third points (anchoring to building)
    if (r === 0 || r === ribCount - 1 || r === Math.floor(ribCount / 2)) {
      const armOffsetZ = backZ - trussReach * 0.5;
      const sArm = sampleArc(u, w, arc, armOffsetZ);
      const yAnchor = halfH * 0.58;
      chassisBuilder.addLocalBox(sArm.x, yAnchor, sArm.z, 0.38, 0.42, trussReach, xform);
      chassisBuilder.addLocalBox(sArm.x, -yAnchor, sArm.z, 0.38, 0.42, trussReach, xform);
      // Bolted wall mounting gusset plate at rear end
      const sPlate = sampleArc(u, w, arc, backZ - trussReach);
      chassisBuilder.addLocalBox(sPlate.x, yAnchor, sPlate.z, 0.95, 1.1, 0.16, xform);
      chassisBuilder.addLocalBox(sPlate.x, -yAnchor, sPlate.z, 0.95, 1.1, 0.16, xform);
    }
  }

  // Horizontal rear truss cross-girders connecting vertical spines (closed 4-sided box beams)
  const girderLevels = h > 22 ? [-halfH * 0.55, 0, halfH * 0.55] : [-halfH * 0.45, halfH * 0.45];
  const girderSegs = Math.max(12, segsU >> 1);
  for (const gy of girderLevels) {
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.9, arc * 0.9, girderSegs, gy - 0.18, backZ - 0.54, gy + 0.18, backZ - 0.54, true);
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.9, arc * 0.9, girderSegs, gy - 0.18, backZ - 0.1, gy + 0.18, backZ - 0.1, false);
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.9, arc * 0.9, girderSegs, gy + 0.18, backZ - 0.1, gy + 0.18, backZ - 0.54, false);
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.9, arc * 0.9, girderSegs, gy - 0.18, backZ - 0.54, gy - 0.18, backZ - 0.1, false);
  }

  // --- 4. Maintenance Service Catwalk & Solid Tubular Safety Rails (on large hero Jumbotrons) ---
  if (def.hasCatwalk) {
    const catwalkY = -outerHalfH - 0.08;
    const catwalkFrontZ = flangeOverhangZ + 0.68;
    // Catwalk grated deck top, underside, and front kick-plate
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, catwalkY + 0.08, catwalkFrontZ, catwalkY + 0.08, flangeOverhangZ - 0.1, false);
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, catwalkY - 0.06, flangeOverhangZ - 0.1, catwalkY - 0.06, catwalkFrontZ, false);
    appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, catwalkY - 0.06, catwalkFrontZ, catwalkY + 0.08, catwalkFrontZ, false);
    // Solid 4-sided safety handrail & mid-rail (visible from every 360-deg angle)
    for (const railDy of [0.55, 1.05]) {
      const ry = catwalkY + railDy;
      const rFront = catwalkFrontZ - 0.01;
      const rBack = catwalkFrontZ - 0.08;
      appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, ry - 0.035, rFront, ry + 0.035, rFront, false);
      appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, ry - 0.035, rBack, ry + 0.035, rBack, true);
      appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, ry + 0.035, rFront, ry + 0.035, rBack, false);
      appendCurvedChassisBand(chassisBuilder, xform, w * 0.96, arc * 0.96, segsU, ry - 0.035, rBack, ry - 0.035, rFront, false);
    }
    // Vertical handrail stanchion posts
    const postCount = Math.max(4, Math.round(w / 4.2));
    for (let p = 0; p < postCount; p++) {
      const u = 0.03 + (p / (postCount - 1)) * 0.94;
      const sp = sampleArc(u, w, arc, catwalkFrontZ - 0.045);
      chassisBuilder.addLocalBox(sp.x, catwalkY + 0.56, sp.z, 0.08, 1.12, 0.08, xform);
    }
  }

  // --- 5. Perimeter Glowing LED Rim & Broadway Chaser Trim Bars ---
  const trimZ = flangeOverhangZ + 0.03;
  const trimH = 0.14;
  for (const trimY of [outerHalfH - 0.12, -outerHalfH + 0.12]) {
    const rowB: number[] = new Array(segsU + 1);
    const rowT: number[] = new Array(segsU + 1);
    for (let i = 0; i <= segsU; i++) {
      const u = i / segsU;
      const s = sampleArc(u, w, arc, trimZ);
      const [wnx, wny, wnz] = xform.transformNormal(s.nx, 0, s.nz);
      const [wx0, wy0, wz0] = xform.transformPoint(s.x, trimY - trimH * 0.5, s.z);
      const [wx1, wy1, wz1] = xform.transformPoint(s.x, trimY + trimH * 0.5, s.z);
      rowB[i] = trimBuilder.addVertex(wx0, wy0, wz0, wnx, wny, wnz, u, 0, def.palette, def.seed, w);
      rowT[i] = trimBuilder.addVertex(wx1, wy1, wz1, wnx, wny, wnz, u, 1, def.palette, def.seed, w);
    }
    for (let i = 0; i < segsU; i++) {
      trimBuilder.addQuad(rowB[i], rowB[i + 1], rowT[i + 1], rowT[i]);
    }
  }
}

/**
 * Emits a streamed building-mounted NYC billboard with beveled glare-hood bezel,
 * deep architectural steel cabinet, top/bottom flanges, and rear wall-mount brackets
 * (protruding cleanly along +localZ so it never z-fights with underlying building facades).
 */
function buildTileBillboard(
  spot: BillboardSpot,
  screenBuilder: ScreenGeometryBuilder,
  chassisBuilder: StandardGeometryBuilder
): void {
  const w = Math.max(2.6, Math.min(64.0, spot.width));
  const h = Math.max(2.0, Math.min(64.0, spot.height));
  const halfW = w * 0.5;
  const halfH = h * 0.5;

  // Deterministic hash from world position so streamed tiles stay visually consistent
  const h1 = fract(Math.sin(spot.x * 12.9898 + spot.y * 78.233 + spot.z * 37.719) * 43758.5453);
  const h2 = fract(Math.sin(spot.x * 41.13 + spot.y * 19.71 + spot.z * 93.41) * 29713.173);
  const h3 = fract(Math.sin(spot.x * 7.31 + spot.y * 63.17 + spot.z * 11.97) * 51827.611);

  const variant = Math.floor(h1 * 8.0) % 8;
  const palette = Math.floor(h2 * 6.0) % 6;
  const aspect = w / h;
  const zoneLayout = aspect > 2.1 ? 3 : aspect < 0.72 ? 2 : h3 > 0.45 ? 1 : 0;

  const xform = new LocalToWorldTransform(spot.x, spot.y, spot.z, spot.rotY, 0);

  // Offset cabinet forward from wall plane z=0 so LED face sits proud at z=+0.50m (zero z-fighting!)
  const backZ = 0.04;
  const frontZ = 0.48;
  const hoodZ = 0.62;
  const screenZ = frontZ + 0.02;
  const bezel = Math.min(0.32, Math.max(0.16, Math.min(w, h) * 0.032));
  const sw = Math.max(1.2, w - bezel * 2);
  const sh = Math.max(1.0, h - bezel * 2);
  const hsw = sw * 0.5;
  const hsh = sh * 0.5;

  // --- 1. LED Screen Quad ---
  const [wnx, wny, wnz] = xform.transformNormal(0, 0, 1);
  const [p0x, p0y, p0z] = xform.transformPoint(-hsw, -hsh, screenZ);
  const [p1x, p1y, p1z] = xform.transformPoint(hsw, -hsh, screenZ);
  const [p2x, p2y, p2z] = xform.transformPoint(hsw, hsh, screenZ);
  const [p3x, p3y, p3z] = xform.transformPoint(-hsw, hsh, screenZ);

  const v0 = screenBuilder.addVertex(p0x, p0y, p0z, wnx, wny, wnz, 0, 0, variant, h3, zoneLayout, 0.86, sw, sh, 0, palette);
  const v1 = screenBuilder.addVertex(p1x, p1y, p1z, wnx, wny, wnz, 1, 0, variant, h3, zoneLayout, 0.86, sw, sh, 0, palette);
  const v2 = screenBuilder.addVertex(p2x, p2y, p2z, wnx, wny, wnz, 1, 1, variant, h3, zoneLayout, 0.86, sw, sh, 0, palette);
  const v3 = screenBuilder.addVertex(p3x, p3y, p3z, wnx, wny, wnz, 0, 1, variant, h3, zoneLayout, 0.86, sw, sh, 0, palette);
  screenBuilder.addQuad(v0, v1, v2, v3);

  // --- 2. Architectural Steel Cabinet, Chamfered Bezel & Wall Standoff Brackets ---
  const cabDepth = frontZ - backZ;
  const cabCenterZ = (backZ + frontZ) * 0.5;

  // Main rear steel cabinet body
  chassisBuilder.addLocalBox(0, 0, cabCenterZ, w, h, cabDepth, xform);

  // 4-sided protruding glare-hood perimeter bezel & coping flanges
  const hoodDepth = hoodZ - frontZ;
  const hoodCenterZ = (frontZ + hoodZ) * 0.5;
  const flangeExtra = 0.14;

  // Top coping flange & glare hood
  chassisBuilder.addLocalBox(0, halfH - bezel * 0.4 + flangeExtra * 0.5, hoodCenterZ + 0.03, w + flangeExtra * 2, bezel + flangeExtra, hoodDepth + 0.08, xform);
  // Bottom coping flange & glare hood
  chassisBuilder.addLocalBox(0, -halfH + bezel * 0.4 - flangeExtra * 0.5, hoodCenterZ + 0.03, w + flangeExtra * 2, bezel + flangeExtra, hoodDepth + 0.08, xform);
  // Left & Right bezel frame bars
  chassisBuilder.addLocalBox(-halfW + bezel * 0.5, 0, hoodCenterZ, bezel, sh + bezel * 0.3, hoodDepth, xform);
  chassisBuilder.addLocalBox(halfW - bezel * 0.5, 0, hoodCenterZ, bezel, sh + bezel * 0.3, hoodDepth, xform);

  // Rear structural steel wall-mount standoff brackets (anchoring back to z = -0.24 inside wall edge)
  const bracketX = Math.max(0.6, halfW * 0.65);
  const bracketY = Math.max(0.4, halfH * 0.52);
  chassisBuilder.addLocalBox(-bracketX, bracketY, -0.06, 0.24, 0.28, 0.34, xform);
  chassisBuilder.addLocalBox(bracketX, bracketY, -0.06, 0.24, 0.28, 0.34, xform);
  chassisBuilder.addLocalBox(-bracketX, -bracketY, -0.06, 0.24, 0.28, 0.34, xform);
  chassisBuilder.addLocalBox(bracketX, -bracketY, -0.06, 0.24, 0.28, 0.34, xform);

  // Lower maintenance ledge rail on wider street billboards
  if (w >= 9.0) {
    chassisBuilder.addLocalBox(0, -halfH - flangeExtra - 0.06, hoodZ + 0.22, w * 0.92, 0.09, 0.44, xform);
  }
}

function fract(x: number): number {
  return x - Math.floor(x);
}

// ============================================================================
// Procedural PBR Architectural Steel Texture Generator (Canvas-based, Zero Assets)
// ============================================================================

interface SteelTextureSet {
  albedo: THREE.CanvasTexture | null;
  roughness: THREE.CanvasTexture | null;
  bump: THREE.CanvasTexture | null;
}

function createArchitecturalSteelTextures(): SteelTextureSet {
  if (typeof document === 'undefined') {
    return { albedo: null, roughness: null, bump: null };
  }

  const size = 256;

  // 1. Albedo Canvas: Dark gunmetal anodized architectural steel panels, bolts, louvers
  const albCanvas = document.createElement('canvas');
  albCanvas.width = size;
  albCanvas.height = size;
  const actx = albCanvas.getContext('2d');

  // 2. Roughness Canvas: Brushed steel micro-variation & matte bolted seams
  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rctx = rghCanvas.getContext('2d');

  // 3. Bump Canvas: Sharp industrial seams, flange bevels, louver grooves, bolt heads
  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = size;
  bmpCanvas.height = size;
  const bctx = bmpCanvas.getContext('2d');

  if (!actx || !rctx || !bctx) {
    return { albedo: null, roughness: null, bump: null };
  }

  // Base fill
  actx.fillStyle = '#202630';
  actx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#747474';
  rctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  // Subtle horizontal brushed-metal grain
  for (let y = 0; y < size; y += 2) {
    const n = Math.sin(y * 19.31) * 0.5 + 0.5;
    const tone = Math.round(28 + n * 14);
    actx.fillStyle = `rgba(${tone}, ${tone + 5}, ${tone + 12}, 0.22)`;
    actx.fillRect(0, y, size, 1);

    const rt = Math.round(92 + n * 44);
    rctx.fillStyle = `rgba(${rt}, ${rt}, ${rt}, 0.3)`;
    rctx.fillRect(0, y, size, 1);
  }

  // Architectural steel cladding panel grid (2x2 panels per tile)
  const panels = [0, 128];
  for (const px of panels) {
    for (const py of panels) {
      // Slight panel tonal variation
      const shade = ((px + py) & 128) === 0 ? '#242b36' : '#1d232d';
      actx.fillStyle = shade;
      actx.fillRect(px + 3, py + 3, 122, 122);

      // Recessed panel seam
      actx.strokeStyle = '#10141a';
      actx.lineWidth = 3;
      actx.strokeRect(px + 1.5, py + 1.5, 125, 125);

      rctx.strokeStyle = '#d0d0d0';
      rctx.lineWidth = 3;
      rctx.strokeRect(px + 1.5, py + 1.5, 125, 125);

      bctx.strokeStyle = '#242424';
      bctx.lineWidth = 3;
      bctx.strokeRect(px + 1.5, py + 1.5, 125, 125);

      // Raised inner bevel highlight
      bctx.strokeStyle = '#a8a8a8';
      bctx.lineWidth = 1.5;
      bctx.strokeRect(px + 4, py + 4, 120, 120);

      // Ventilation louver slits across center of cabinet panel
      for (let ly = py + 32; ly <= py + 96; ly += 8) {
        actx.fillStyle = '#12161d';
        actx.fillRect(px + 18, ly, 92, 3);
        bctx.fillStyle = '#383838';
        bctx.fillRect(px + 18, ly, 92, 2);
        bctx.fillStyle = '#b4b4b4';
        bctx.fillRect(px + 18, ly + 2, 92, 1.5);
      }

      // Corner structural hex bolts
      const boltCoords: ReadonlyArray<readonly [number, number]> = [
        [px + 11, py + 11],
        [px + 117, py + 11],
        [px + 11, py + 117],
        [px + 117, py + 117],
        [px + 64, py + 11],
        [px + 64, py + 117],
      ];
      for (const [bx, by] of boltCoords) {
        actx.fillStyle = '#374150';
        actx.beginPath();
        actx.arc(bx, by, 2.6, 0, Math.PI * 2);
        actx.fill();

        rctx.fillStyle = '#505050';
        rctx.beginPath();
        rctx.arc(bx, by, 2.6, 0, Math.PI * 2);
        rctx.fill();

        bctx.fillStyle = '#e0e0e0';
        bctx.beginPath();
        bctx.arc(bx, by, 2.4, 0, Math.PI * 2);
        bctx.fill();
      }
    }
  }

  const configureTex = (canvas: HTMLCanvasElement, isSRGB: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    albedo: configureTex(albCanvas, true),
    roughness: configureTex(rghCanvas, false),
    bump: configureTex(bmpCanvas, false),
  };
}

// ============================================================================
// Photorealistic Multi-Zone Animated LED Jumbotron GLSL Shaders
// ============================================================================

const LED_VERTEX_SHADER = /* glsl */ `
attribute vec4 aPanelData;
attribute vec4 aPanelSize;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vPanelData;
varying vec4 vPanelSize;

void main() {
  vUv = uv;
  vPanelData = aPanelData;
  vPanelSize = aPanelSize;

  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const LED_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uNightEmissive;
uniform float uWetness;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uFogColor;
uniform float uFogDensity;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vPanelData;
varying vec4 vPanelSize;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

// Strictly GLSL-spec compliant inverted smoothstep (guarantees edge0 < edge1 on all GPUs)
float revSmoothstep(float lo, float hi, float x) {
  return 1.0 - smoothstep(lo, hi, x);
}

// Branchless Adreno 740 / GLSL ES safe atan2 preventing atan(0.0, 0.0) UB/NaN
float safeAtan2(float y, float x) {
  float ok = step(1e-6, abs(x) + abs(y));
  return atan(y * ok, mix(1.0, x, ok));
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

// Curated authentic NYC Times Square kinetic color signatures (linear-HDR calibrated)
void getPalette(float idx, out vec3 bg, out vec3 colA, out vec3 colB, out vec3 colC) {
  float k = mod(floor(idx + 0.5), 6.0);
  if (k < 0.5) {
    // 0: Electric Cyan + Hot Magenta + Gold
    bg   = vec3(0.012, 0.018, 0.048);
    colA = vec3(0.02,  0.88,  1.00);
    colB = vec3(1.00,  0.07,  0.54);
    colC = vec3(1.00,  0.80,  0.16);
  } else if (k < 1.5) {
    // 1: Broadway Velvet Crimson + Champagne Gold + Ivory
    bg   = vec3(0.055, 0.006, 0.015);
    colA = vec3(1.00,  0.07,  0.18);
    colB = vec3(1.00,  0.74,  0.12);
    colC = vec3(1.00,  0.94,  0.76);
  } else if (k < 2.5) {
    // 2: Midtown Financial Emerald + Cyber Cyan + Amber
    bg   = vec3(0.008, 0.032, 0.036);
    colA = vec3(0.02,  0.96,  0.48);
    colB = vec3(0.02,  0.78,  1.00);
    colC = vec3(1.00,  0.68,  0.06);
  } else if (k < 3.5) {
    // 3: Luxury Ruby-Magenta + Electric Gold + Cyan
    bg   = vec3(0.028, 0.008, 0.042);
    colA = vec3(0.95,  0.08,  0.44);
    colB = vec3(1.00,  0.66,  0.08);
    colC = vec3(0.10,  0.92,  1.00);
  } else if (k < 4.5) {
    // 4: Electric Coral-Crimson + Blazing Gold + Turquoise
    bg   = vec3(0.024, 0.014, 0.046);
    colA = vec3(1.00,  0.20,  0.22);
    colB = vec3(1.00,  0.84,  0.14);
    colC = vec3(0.04,  0.98,  0.86);
  } else {
    // 5: Neon Emerald + Hot Magenta + Solar Gold
    bg   = vec3(0.010, 0.022, 0.038);
    colA = vec3(0.04,  0.96,  0.62);
    colB = vec3(1.00,  0.12,  0.56);
    colC = vec3(1.00,  0.86,  0.22);
  }
}

// Crisp geometric 5x7 LED dot-matrix abstract ticker glyph (zero brand logos!)
float dotMatrixGlyph(vec2 cellUv, float glyphId) {
  vec2 g = floor(cellUv * vec2(5.0, 7.0));
  vec2 f = fract(cellUv * vec2(5.0, 7.0));
  float dotMask = revSmoothstep(0.24, 0.46, length(f - 0.5));
  float result = 0.0;

  if (g.x >= 0.0 && g.x <= 4.0 && g.y >= 0.0 && g.y <= 6.0) {
    float k = mod(floor(glyphId), 12.0);
    float on = 0.0;

    if (k < 0.5) {
      // Diamond separator
      on = step(abs(g.x - 2.0) + abs(g.y - 3.0), 2.1);
    } else if (k < 1.5) {
      // Forward chevron >>>
      on = step(abs(abs(g.y - 3.0) - (3.5 - g.x)), 0.75);
    } else if (k < 2.5) {
      // Geometric tall bar block (abstract uppercase glyph)
      on = step(g.x, 0.5) + step(3.5, g.x) + step(5.5, g.y) + step(abs(g.y - 3.0), 0.5);
    } else if (k < 3.5) {
      // Horizontal signal stripes
      on = step(0.5, mod(g.y, 2.0)) * step(0.5, g.x) * step(g.x, 3.5);
    } else if (k < 4.5) {
      // Hollow frame block
      float edge = step(g.x, 0.5) + step(3.5, g.x) + step(g.y, 0.5) + step(5.5, g.y);
      on = clamp(edge, 0.0, 1.0);
    } else if (k < 5.5) {
      // Bold diagonal slash glyph
      on = step(abs(g.x * 1.35 - g.y + 0.6), 1.15);
    } else if (k < 6.5) {
      // Plus / broadcast cross
      on = step(abs(g.x - 2.0), 0.5) + step(abs(g.y - 3.0), 0.5);
    } else if (k < 7.5) {
      // T-bar display block
      on = step(5.5, g.y) + step(abs(g.x - 2.0), 0.5);
    } else if (k < 8.5) {
      // Stepped equalizer bar
      on = step(g.y, 2.0 + mod(g.x * 2.0, 4.0));
    } else if (k < 9.5) {
      // Bold E-style geometric bars
      on = step(g.x, 0.5) + step(5.5, g.y) + step(g.y, 0.5) + step(abs(g.y - 3.0), 0.5) * step(g.x, 3.0);
    } else if (k < 10.5) {
      // Blank word spacer
      on = 0.0;
    } else {
      // Double vertical accent pillar
      on = step(abs(g.x - 1.0), 0.45) + step(abs(g.x - 3.0), 0.45);
    }
    result = clamp(on, 0.0, 1.0) * dotMask;
  }

  return result;
}

// Scrolling Broadway Marquee & Midtown Ticker Ribbon
vec3 renderTickerRibbon(
  vec2 rUv,
  float widthM,
  float ribbonHeightM,
  float t,
  float seed,
  float dirSign,
  vec3 bg,
  vec3 colA,
  vec3 colB,
  vec3 colC
) {
  // Border luminous trim lines
  float topEdge = revSmoothstep(0.0, 0.08, abs(rUv.y - 0.94));
  float botEdge = revSmoothstep(0.0, 0.08, abs(rUv.y - 0.06));
  float edgeGlow = max(topEdge, botEdge);

  // Dark rich marquee backing with subtle traveling sheen
  float sweep = 0.5 + 0.5 * sin(rUv.x * 8.0 - t * 2.8 * dirSign + seed * 12.0);
  vec3 baseCol = mix(bg * 0.45, colB * 0.22, 0.35 + 0.35 * sweep);

  // Physical aspect-correct character slots scrolling smoothly at ~3.2 m/s
  float charWidthM = max(0.55, ribbonHeightM * 0.62);
  float scrollMeters = rUv.x * widthM + t * (2.6 + seed * 1.4) * dirSign + seed * 97.0;
  float slotIdx = floor(scrollMeters / charWidthM);
  float slotX = fract(scrollMeters / charWidthM);

  // Inset glyph inside ribbon vertically
  vec2 gUv = vec2((slotX - 0.1) / 0.8, (rUv.y - 0.15) / 0.7);
  float glyphRand = hash11(slotIdx * 1.37 + floor(seed * 41.0) * 19.1);

  // Periodic diamond separator & highlight block color switch
  float isSep = step(0.92, fract(slotIdx / 7.0));
  float glyphId = isSep > 0.5 ? 0.0 : floor(glyphRand * 11.0 + 1.0);
  float glyphMask = dotMatrixGlyph(gUv, glyphId);

  // Alternate vibrant ribbon headline color blocks every 7 characters
  float wordIdx = floor(slotIdx / 7.0);
  float wordTone = mod(wordIdx, 3.0);
  vec3 glyphCol = wordTone < 0.5 ? colC : (wordTone < 1.5 ? colA : mix(colB, vec3(1.0), 0.38));
  if (isSep > 0.5) glyphCol = colB * 1.25;

  // Racing chase bulbs along bottom border
  float bulbCoord = fract(rUv.x * max(8.0, widthM * 0.9) - t * 4.5 * dirSign);
  float bulbPulse = revSmoothstep(0.05, 0.32, abs(bulbCoord - 0.5)) * (botEdge + topEdge * 0.5);

  vec3 outCol = baseCol;
  outCol = mix(outCol, glyphCol * 1.45, glyphMask);
  outCol += mix(colA, colC, 0.5) * edgeGlow * 0.85;
  outCol += colC * bulbPulse * 1.3;
  return outCol;
}

// 8 Distinct High-Resolution Procedural Times Square Broadcast Motion Graphics
vec3 renderProgram(
  float prog,
  vec2 uv,
  float aspect,
  float t,
  float seed,
  vec3 bg,
  vec3 colA,
  vec3 colB,
  vec3 colC
) {
  vec3 outColor = vec3(0.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float r = length(p);
  float ang = safeAtan2(p.y, p.x);
  float k = mod(floor(prog + 0.5), 8.0);

  if (k < 0.5) {
    // --------------------------------------------------------------------------
    // 0: BROADWAY ART-DECO FANBURST & TWIN SEARCHLIGHT SPECTACULAR
    // --------------------------------------------------------------------------
    vec3 col = mix(bg, colA * 0.28, revSmoothstep(0.0, 0.95, r));

    // Rotating Art-Deco sunburst rays
    float rays = max(0.0, 0.5 + 0.5 * cos(ang * 18.0 - t * 0.95 + seed * TAU));
    rays = (rays * rays * rays) * revSmoothstep(0.08, 1.3, r);
    col += colB * rays * 0.82;

    // Stepped golden Art-Deco geometric proscenium arch frames
    vec2 ap = abs(uv - 0.5);
    float frame1 = revSmoothstep(0.004, 0.018, abs(max(ap.x, ap.y) - 0.43));
    float frame2 = revSmoothstep(0.003, 0.014, abs(max(ap.x * 1.08, ap.y * 1.12) - 0.37));
    col += colC * frame1 * 1.15 + colB * frame2 * 0.85;

    // Twin sweeping theater spotlight cones
    vec2 s1 = p - vec2(-0.38 * aspect, -0.55);
    float a1 = safeAtan2(s1.x, s1.y);
    float dBeam1 = (a1 - sin(t * 1.1 + seed * 5.0) * 0.55) * 4.5;
    float beam1 = exp(-(dBeam1 * dBeam1));
    vec2 s2 = p - vec2(0.38 * aspect, -0.55);
    float a2 = safeAtan2(s2.x, s2.y);
    float dBeam2 = (a2 + sin(t * 1.25 + seed * 9.0) * 0.55) * 4.5;
    float beam2 = exp(-(dBeam2 * dBeam2));
    col += colC * (beam1 + beam2) * 0.52;

    // Bold rhythmic geometric center display crest & marquee bars
    vec2 dp = rot2(PI * 0.25) * p;
    float diamond = revSmoothstep(0.004, 0.02, abs(max(abs(dp.x), abs(dp.y)) - (0.20 + 0.025 * sin(t * 3.0))));
    float innerFill = revSmoothstep(0.16, 0.18, max(abs(dp.x), abs(dp.y)));
    col = mix(col, bg * 0.7 + colA * 0.55, innerFill * 0.75);
    col += colC * diamond * 1.5;

    // Kinetic glowing geometric typography-style accent bars
    float barY = revSmoothstep(0.01, 0.026, abs(p.y)) * revSmoothstep(0.26 * aspect, 0.32 * aspect, abs(p.x));
    float barSeg = step(0.16, fract(p.x * 7.5 - t * 1.6));
    col += mix(colC, vec3(1.0), 0.35) * barY * barSeg * 1.35;
    outColor = col;
  } else if (k < 1.5) {
    // --------------------------------------------------------------------------
    // 1: NASDAQ / MIDTOWN FINANCIAL TELEMETRY & LIVE PULSE MATRIX
    // --------------------------------------------------------------------------
    vec3 col = bg * 0.9;

    // Crisp illuminated blueprint coordinate grid
    vec2 gridUv = uv * vec2(max(8.0, aspect * 8.0), 8.0);
    vec2 gf = abs(fract(gridUv - 0.5) - 0.5);
    float gridLine = revSmoothstep(0.01, 0.055, min(gf.x, gf.y));
    col += colB * gridLine * 0.24;

    // Scrolling multi-layer financial pulse waveforms
    float sx = uv.x * 4.5 + t * 0.75 + seed * 10.0;
    float wave1 = 0.54 + 0.18 * sin(sx * 2.1) + 0.09 * sin(sx * 5.7 + 1.2) + 0.04 * cos(sx * 11.0);
    float wave2 = 0.36 + 0.14 * cos(sx * 1.7 - 0.8) + 0.07 * sin(sx * 4.3 + t * 0.5);

    float area1 = revSmoothstep(wave1 - 0.26, wave1 + 0.01, uv.y) * smoothstep(0.12, 0.22, uv.y);
    float line1 = revSmoothstep(0.004, 0.020, abs(uv.y - wave1));
    float line2 = revSmoothstep(0.003, 0.016, abs(uv.y - wave2));
    col += colA * area1 * 0.42;
    col += colA * line1 * 1.55;
    col += colC * line2 * 1.25;

    // Vertical animated candlestick / momentum histogram columns
    float cols = max(14.0, floor(aspect * 16.0));
    float cid = floor(uv.x * cols + floor(t * 2.0));
    float cx = fract(uv.x * cols);
    float barH = 0.15 + 0.32 * hash11(cid * 1.73 + seed * 31.0);
    float barMask = step(0.22, cx) * step(cx, 0.78) * revSmoothstep(barH - 0.01, barH + 0.015, uv.y);
    vec3 barCol = mod(cid, 3.0) < 0.5 ? colC : colB;
    col += barCol * barMask * 0.55;

    // Rotating circular telemetry HUD ring on side
    vec2 hudPos = p - vec2(aspect * 0.26, 0.12);
    float hr = length(hudPos);
    float hang = safeAtan2(hudPos.y, hudPos.x);
    float ring1 = revSmoothstep(0.004, 0.016, abs(hr - 0.22)) * step(0.0, sin(hang * 6.0 + t * 2.4));
    float ring2 = revSmoothstep(0.003, 0.012, abs(hr - 0.14)) * step(-0.2, cos(hang * 3.0 - t * 3.2));
    col += colB * ring1 * 1.35 + colC * ring2 * 1.2;

    // Sweeping laser telemetry scan bar
    float scanX = fract(t * 0.24 + seed);
    float scanBeam = exp(-abs(uv.x - scanX) * 24.0);
    col += mix(colA, vec3(1.0), 0.4) * scanBeam * 0.75;
    outColor = col;
  } else if (k < 2.5) {
    // --------------------------------------------------------------------------
    // 2: HOLOGRAPHIC PRISM & ISOMETRIC CHEVRON CASCADE
    // --------------------------------------------------------------------------
    // Interlocking kinetic diagonal chevron waves
    float chevCoord = abs(p.y) * 5.2 - p.x * 2.6 - t * 2.1;
    float chev = smoothstep(0.15, 0.55, sin(chevCoord * PI));
    float chevThin = smoothstep(0.92, 0.99, sin(chevCoord * PI * 2.0));
    vec3 col = mix(bg, colA * 0.55, chev * 0.62);
    col += colB * chevThin * 1.25;

    // Counter-marching holographic energy ribbons
    float wave = sin(p.x * 4.5 + t * 2.3 + sin(p.y * 6.0 - t * 1.8));
    float ribbon = smoothstep(0.84, 0.98, abs(wave));
    col += mix(colA, colC, 0.5 + 0.5 * wave) * ribbon * 0.95;

    // Rotating luminous wireframe-glow geometric prism centerpiece
    vec2 rp = rot2(t * 0.65 + seed * TAU) * p;
    float hex = max(abs(rp.x) * 0.866025 + abs(rp.y) * 0.5, abs(rp.y));
    float hexRing1 = revSmoothstep(0.004, 0.022, abs(hex - 0.30));
    float hexRing2 = revSmoothstep(0.004, 0.018, abs(hex - 0.20));
    float hexCore = revSmoothstep(0.02, 0.16, hex);

    // Chromatic rim-split glow
    vec2 rpShift = rot2(t * 0.65 + seed * TAU) * (p + vec2(0.022, -0.012));
    float hexShift = max(abs(rpShift.x) * 0.866025 + abs(rpShift.y) * 0.5, abs(rpShift.y));
    float hexGhost = revSmoothstep(0.005, 0.024, abs(hexShift - 0.30));

    col += colB * hexGhost * 0.95;
    col += colA * hexRing1 * 1.55;
    col += colC * hexRing2 * 1.4;
    col += mix(colB, colC, 0.5) * hexCore * (0.55 + 0.3 * sin(t * 4.0));

    // Expanding concentric sonar pulse
    float pulseR = fract(t * 0.42 + seed) * 0.95;
    float pulse = revSmoothstep(0.004, 0.03, abs(r - pulseR)) * (1.0 - pulseR);
    col += colC * pulse * 1.3;
    outColor = col;
  } else if (k < 3.5) {
    // --------------------------------------------------------------------------
    // 3: LUXURY OBSIDIAN & LIQUID-GOLD KINETIC SILK RIBBON
    // --------------------------------------------------------------------------
    vec3 col = bg * 0.65;

    // Interlacing liquid-gold and crimson-magenta silk ribbons with crisp specular ridges
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float freq = 2.2 + fi * 0.85;
      float speed = (1.15 + fi * 0.32) * (mod(fi, 2.0) < 0.5 ? 1.0 : -1.0);
      float yCenter = 0.24 * sin(p.x * freq + t * speed + fi * 2.1 + seed * TAU)
                    + 0.08 * cos(p.x * freq * 2.1 - t * 1.6);
      float d = abs(p.y - yCenter);
      float band = revSmoothstep(0.015, 0.11, d);
      float ridge = revSmoothstep(0.003, 0.024, d);
      vec3 rCol = fi < 0.5 ? colB : (fi < 1.5 ? colA : colC);
      col += rCol * band * 0.58 + mix(rCol, vec3(1.0), 0.55) * ridge * 1.15;
    }

    // Floating geometric Art-Deco twin-diamond luxury emblem
    vec2 ep = rot2(sin(t * 0.55) * 0.25) * p;
    float d1 = abs(ep.x) + abs(ep.y);
    float d2 = max(abs(ep.x), abs(ep.y));
    float emblem = revSmoothstep(0.004, 0.018, abs(d1 - 0.34))
                 + revSmoothstep(0.004, 0.016, abs(d2 - 0.21));
    col += colC * clamp(emblem, 0.0, 1.0) * 1.4;

    // Slow diagonal luxury specular flare sweep
    float flarePos = (fract(t * 0.18 + seed) - 0.5) * (aspect + 1.4);
    float dFlare = (p.x + p.y * 0.7 - flarePos) * 5.2;
    float flare = exp(-(dFlare * dFlare));
    col += mix(colB, vec3(1.0), 0.5) * flare * 0.55;
    outColor = col;
  } else if (k < 4.5) {
    // --------------------------------------------------------------------------
    // 4: SWISS-POSTER ARCHITECTURAL KINETIC COLOR-BLOCK GRID
    // --------------------------------------------------------------------------
    // Dynamic sliding asymmetric Swiss-grid divisions
    float splitX = 0.48 + 0.16 * sin(t * 0.75 + seed * TAU);
    float splitY = 0.50 + 0.14 * cos(t * 0.62 + seed * 5.0);

    float qx = step(splitX, uv.x);
    float qy = step(splitY, uv.y);
    float quadId = qx + qy * 2.0;

    // Distinct bold color-blocked quadrant palettes
    vec3 qCol = bg;
    if (quadId < 0.5) {
      qCol = mix(colA * 0.85, bg, 0.18);
    } else if (quadId < 1.5) {
      qCol = mix(bg, colB * 0.55, 0.65);
    } else if (quadId < 2.5) {
      qCol = mix(colC * 0.82, colB * 0.45, 0.35);
    } else {
      qCol = mix(colB * 0.9, colA * 0.2, 0.25);
    }

    // Crisp Swiss geometric motifs inside quadrants
    if (quadId < 0.5) {
      // Bold concentric quarter-circle arcs
      float qr = length(uv * vec2(aspect, 1.0));
      float arcs = revSmoothstep(0.005, 0.03, abs(fract(qr * 3.8 - t * 0.45) - 0.5) - 0.16);
      qCol = mix(qCol, colC * 1.25, arcs * 0.85);
    } else if (quadId < 1.5) {
      // Diagonal high-fashion kinetic stripes
      float stripe = smoothstep(0.45, 0.55, sin((uv.x * aspect + uv.y) * 24.0 - t * 4.2));
      qCol = mix(qCol, colA * 1.35, stripe * 0.72);
    } else if (quadId < 2.5) {
      // Swiss poster bold geometric circle + vertical bars
      float cr = length((uv - vec2(splitX * 0.5, 0.5 + splitY * 0.5)) * vec2(aspect, 1.0));
      float circle = revSmoothstep(0.20, 0.22, cr);
      qCol = mix(qCol, bg * 0.85, circle * 0.82);
      qCol += colA * revSmoothstep(0.005, 0.02, abs(cr - 0.22)) * 1.3;
    } else {
      // Kinetic dot grid
      vec2 dotCell = fract(uv * vec2(aspect * 10.0, 10.0) - vec2(t * 0.4, 0.0)) - 0.5;
      float dDot = revSmoothstep(0.14, 0.26, length(dotCell));
      qCol = mix(qCol, colC * 1.35, dDot * 0.8);
    }

    // Razor-sharp black/glowing structural divider mullions
    float divLine = min(abs(uv.x - splitX), abs(uv.y - splitY));
    float blackGap = revSmoothstep(0.008, 0.018, divLine);
    float brightLine = revSmoothstep(0.002, 0.007, divLine);
    qCol = mix(qCol, bg * 0.3, blackGap);
    qCol += vec3(1.0) * brightLine * 0.85;
    outColor = qCol;
  } else if (k < 5.5) {
    // --------------------------------------------------------------------------
    // 5: CRIMSON & ELECTRIC MAGENTA EQUALIZER & STARBURST SPECTACULAR
    // --------------------------------------------------------------------------
    vec3 col = mix(bg, colA * 0.34, 1.0 - uv.y * 0.75);

    // Multi-column illuminated LED spectrum equalizer bars
    float barCount = max(10.0, floor(aspect * 11.0));
    float bIdx = floor(uv.x * barCount);
    float bx = fract(uv.x * barCount);
    float hWave = 0.26 + 0.34 * (0.5 + 0.5 * sin(bIdx * 0.85 + t * 3.8 + seed * TAU))
                + 0.22 * (0.5 + 0.5 * cos(bIdx * 1.6 - t * 2.5));
    float segY = step(0.16, fract(uv.y * 16.0));
    float barMask = step(0.14, bx) * step(bx, 0.86) * step(uv.y, hWave) * segY;
    vec3 eqCol = mix(colA, mix(colB, colC, smoothstep(0.45, 0.82, uv.y)), smoothstep(0.12, 0.75, uv.y));
    col += eqCol * barMask * 1.18;

    // Peak-hold floating glowing LED cap above each column
    float capY = hWave + 0.055;
    float capMask = step(0.14, bx) * step(bx, 0.86) * revSmoothstep(0.005, 0.022, abs(uv.y - capY));
    col += colC * capMask * 1.5;

    // Upper theater starburst ring & radial beam burst
    vec2 sp = p - vec2(0.0, 0.16);
    float sr = length(sp);
    float sa = safeAtan2(sp.y, sp.x);
    float burstWave = max(0.0, 0.5 + 0.5 * cos(sa * 12.0 + t * 1.9));
    float burst2 = burstWave * burstWave;
    float burst = (burst2 * burst2) * revSmoothstep(0.05, 0.65, sr);
    col += colC * burst * 0.72;
    col += colB * revSmoothstep(0.004, 0.02, abs(sr - (0.15 + 0.03 * sin(t * 5.0)))) * 1.4;
    outColor = col;
  } else if (k < 6.5) {
    // --------------------------------------------------------------------------
    // 6: PANORAMIC BOWTIE FULL-SPECTRUM AURORA & SYNC-WAVE RIBBON
    // --------------------------------------------------------------------------
    // Rich full-spectrum undulating aurora bands across panoramic Jumbotrons
    float xCoord = uv.x * max(1.5, aspect) * 2.2;
    float w1 = sin(xCoord + t * 1.6 + seed * TAU);
    float w2 = cos(xCoord * 1.45 - t * 2.1 + uv.y * 3.5);
    float w3 = sin((xCoord - uv.y * 2.4) * 0.9 + t * 1.25);

    vec3 waveCol = mix(colA, colB, 0.5 + 0.5 * w1);
    float w2Norm = max(0.0, 0.5 + 0.5 * w2);
    waveCol = mix(waveCol, colC, (w2Norm * w2Norm) * 0.75);
    vec3 col = mix(bg, waveCol, 0.52 + 0.36 * (0.5 + 0.5 * w3));

    // Crisp luminous multi-ribbon wave strands
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float yLine = 0.5 + 0.28 * sin(xCoord * (0.85 + fi * 0.28) + t * (1.5 + fi * 0.35) + fi * 1.6);
      float strand = revSmoothstep(0.004, 0.036, abs(uv.y - yLine));
      vec3 sCol = fi < 1.0 ? colA : (fi < 2.0 ? colB : (fi < 3.0 ? colC : vec3(1.0, 0.96, 0.88)));
      col += sCol * strand * 1.15;
    }

    // High-speed racing horizontal comet light streaks
    float lane = floor(uv.y * 6.0);
    float laneT = fract(uv.x * 1.2 - t * (0.55 + hash11(lane + seed * 17.0) * 0.65) + hash11(lane * 3.1));
    float comet = revSmoothstep(0.0, 0.28, 1.0 - laneT) * revSmoothstep(0.02, 0.18, abs(fract(uv.y * 6.0) - 0.5));
    col += colC * comet * 0.95;

    // Rhythmic vertical light-curtain glass reflections
    float curtainBase = max(0.0, 0.5 + 0.5 * sin(xCoord * 5.0 - t * 3.0));
    float curtain2 = curtainBase * curtainBase;
    float curtain = curtain2 * curtain2 * curtain2;
    col += vec3(1.0) * curtain * 0.22;
    outColor = col;
  } else {
    // --------------------------------------------------------------------------
    // 7: CYBER-MANHATTAN NEON HORIZON & VECTOR SKYLINE GRID
    // --------------------------------------------------------------------------
    vec3 col = mix(bg, mix(colB * 0.45, colA * 0.35, uv.x), smoothstep(0.45, 0.95, uv.y));
    float horizonY = 0.46;

    if (uv.y >= horizonY) {
      // Upper sky: glowing sliced retro-futuristic neon sun disk
      vec2 sunP = (uv - vec2(0.5, horizonY + 0.16)) * vec2(aspect, 1.0);
      float sunR = length(sunP);
      float sunMask = revSmoothstep(0.275, 0.29, sunR);
      float sliceBand = step(0.22, fract((uv.y - horizonY) * 16.0 - t * 0.35));
      float lowerSlices = mix(1.0, sliceBand, revSmoothstep(horizonY + 0.02, horizonY + 0.26, uv.y));
      vec3 sunGrad = mix(colB, colC, clamp((uv.y - horizonY) * 2.5, 0.0, 1.0));
      col = mix(col, sunGrad * 1.45, sunMask * lowerSlices);

      // Abstract geometric skyline silhouette bars along horizon
      float bCols = max(14.0, floor(aspect * 16.0));
      float bId = floor(uv.x * bCols);
      float bH = horizonY + 0.04 + 0.16 * hash11(bId * 2.31 + seed * 19.0);
      float skyMask = step(uv.y, bH);
      float winDot = step(0.45, fract(uv.x * bCols * 3.0)) * step(0.45, fract(uv.y * 32.0));
      col = mix(col, bg * 0.55 + colA * winDot * 0.9, skyMask * 0.92);
    } else {
      // Lower perspective neon floor grid racing toward viewer
      float depth = max(0.04, horizonY - uv.y);
      float perspX = (uv.x - 0.5) * aspect / depth;
      float perspZ = 0.65 / depth + t * 2.4;

      float gx = revSmoothstep(0.015, 0.09, abs(fract(perspX * 0.55) - 0.5));
      float gz = revSmoothstep(0.015, 0.09, abs(fract(perspZ * 0.45) - 0.5));
      float grid = max(gx, gz) * smoothstep(0.02, 0.14, depth);
      col = mix(bg * 0.55, colA * 1.35 + colB * 0.45, grid);
    }

    // Intense glowing neon horizon laser seam
    float hGlow = exp(-abs(uv.y - horizonY) * 32.0);
    col += mix(colC, vec3(1.0), 0.35) * hGlow * 1.45;
    outColor = col;
  }

  return outColor;
}

void main() {
  float variant    = vPanelData.x;
  float seed       = vPanelData.y;
  float zoneLayout = vPanelData.z;
  float heroBoost  = vPanelData.w;

  float widthM     = max(1.0, vPanelSize.x);
  float heightM    = max(1.0, vPanelSize.y);
  float paletteIdx = vPanelSize.w;
  float aspect     = widthM / heightM;
  float animT      = mod(uTime, 7200.0);

  // Live broadcast cycle with smooth luminous diagonal wipe transition every ~9.5s
  float cyclePeriod = 8.5 + seed * 4.5;
  float shiftedT = animT + seed * 37.0;
  float cycleIdx = floor(shiftedT / cyclePeriod);
  float cyclePhase = fract(shiftedT / cyclePeriod);

  float progA = mod(variant + cycleIdx, 8.0);
  float progB = mod(variant + cycleIdx + 1.0, 8.0);
  float palA  = mod(paletteIdx + cycleIdx * 2.0, 6.0);
  float palB  = mod(paletteIdx + (cycleIdx + 1.0) * 2.0, 6.0);

  vec3 bgA, cA1, cA2, cA3;
  getPalette(palA, bgA, cA1, cA2, cA3);

  // Determine multi-zone split: main canvas vs Broadway marquee / news ticker ribbons
  float bottomRibbonH = 0.0;
  float topRibbonH = 0.0;
  if (zoneLayout < 0.5) {
    // 0: Main high-res canvas + bottom ticker ribbon
    bottomRibbonH = 0.145;
  } else if (zoneLayout < 1.5) {
    // 1: Grand Broadway double marquee (top + bottom ribbons)
    topRibbonH = 0.12;
    bottomRibbonH = 0.145;
  } else if (zoneLayout < 2.5) {
    // 2: Tall vertical tower split (upper showcase + mid divider ticker + lower showcase)
    bottomRibbonH = 0.11;
    topRibbonH = 0.095;
  } else {
    // 3: Panoramic mega-ribbon (slim top & bottom high-speed marquee crawlers)
    topRibbonH = 0.115;
    bottomRibbonH = 0.135;
  }

  vec3 screenCol = vec3(0.0);
  if (vUv.y < bottomRibbonH) {
    vec2 rUv = vec2(vUv.x, vUv.y / max(0.001, bottomRibbonH));
    screenCol = renderTickerRibbon(rUv, widthM, heightM * bottomRibbonH, animT, seed, 1.0, bgA, cA1, cA2, cA3);
  } else if (vUv.y > 1.0 - topRibbonH) {
    vec2 rUv = vec2(vUv.x, (vUv.y - (1.0 - topRibbonH)) / max(0.001, topRibbonH));
    screenCol = renderTickerRibbon(rUv, widthM, heightM * topRibbonH, animT, seed + 0.43, -1.0, bgA, cA2, cA1, cA3);
  } else {
    vec2 mainUv = vec2(vUv.x, (vUv.y - bottomRibbonH) / max(0.001, 1.0 - bottomRibbonH - topRibbonH));
    float mainAspect = aspect / max(0.1, 1.0 - bottomRibbonH - topRibbonH);

    // Tall vertical tower (layout 2) splits canvas into 2 stacked energetic zones
    if (zoneLayout > 1.5 && zoneLayout < 2.5 && mainAspect < 0.85) {
      float subZone = step(0.48, mainUv.y);
      vec2 subUv = vec2(mainUv.x, subZone > 0.5 ? (mainUv.y - 0.50) / 0.50 : mainUv.y / 0.46);
      float subAspect = mainAspect * 2.05;
      float sepBand = revSmoothstep(0.005, 0.025, abs(mainUv.y - 0.48));
      float subProg = mod(progA + subZone * 3.0, 8.0);
      screenCol = renderProgram(subProg, clamp(subUv, 0.0, 1.0), subAspect, animT, seed + subZone * 0.31, bgA, cA1, cA2, cA3);
      screenCol = mix(screenCol, cA3 * 1.4, sepBand);
    } else {
      screenCol = renderProgram(progA, mainUv, mainAspect, animT, seed, bgA, cA1, cA2, cA3);

      // Evaluate live diagonal neon wipe transition ONLY during final 9% of cycle!
      if (cyclePhase > 0.91) {
        float wT = (cyclePhase - 0.91) / 0.09;
        float diag = (mainUv.x * 0.78 + mainUv.y * 0.22);
        float wipeEdge = wT * 1.24 - 0.12;
        vec3 bgB, cB1, cB2, cB3;
        getPalette(palB, bgB, cB1, cB2, cB3);
        vec3 nextCol = renderProgram(progB, mainUv, mainAspect, animT, seed + 0.17, bgB, cB1, cB2, cB3);
        float blend = smoothstep(wipeEdge - 0.04, wipeEdge + 0.04, diag);
        float laser = exp(-abs(diag - wipeEdge) * 42.0);
        screenCol = mix(nextCol, screenCol, blend) + mix(cA3, vec3(1.0), 0.5) * laser * 1.8;
      }
    }
  }

  // --- Photorealistic LED Hardware Matrix & Modular 1m Cabinet Grid ---
  vec2 metersUv = vUv * vec2(widthM, heightM);

  // 1. Modular 1m x 1m outdoor LED cabinet seams + subtle 3.5% calibration variance
  vec2 cabId = floor(metersUv);
  vec2 cabFract = fract(metersUv);
  vec2 cabDeriv = max(fwidth(metersUv), vec2(0.0005));
  float cabSeamX = smoothstep(0.006, 0.006 + cabDeriv.x * 1.4, min(cabFract.x, 1.0 - cabFract.x));
  float cabSeamY = smoothstep(0.006, 0.006 + cabDeriv.y * 1.4, min(cabFract.y, 1.0 - cabFract.y));
  float cabSeamMask = mix(0.76, 1.0, cabSeamX * cabSeamY);
  float cabCalib = 0.965 + 0.07 * hash21(cabId + seed * 53.0);
  screenCol *= cabSeamMask * cabCalib;

  // 2. Crisp physical SMD RGB LED pixel pitch grid (anti-aliased via fwidth -> zero moire!)
  float pixelPitchM = 0.055; // ~55mm macro diode pitch reads razor-crisp on NYC mega-screens
  vec2 pxCoord = metersUv / pixelPitchM;
  vec2 pxFw = fwidth(pxCoord);
  float pxDetail = revSmoothstep(0.28, 0.85, max(pxFw.x, pxFw.y));

  if (pxDetail > 0.01) {
    vec2 pxF = fract(pxCoord);
    // Rounded SMD LED diode emitter inside matte black polycarbonate louver matrix
    float diodeDist = length((pxF - 0.5) * vec2(1.0, 1.12));
    float diodeDot = revSmoothstep(0.25, 0.47, diodeDist);
    // Subtle RGB vertical subpixel triad visible only when super close (<16m)
    float subDetail = revSmoothstep(0.06, 0.22, max(pxFw.x, pxFw.y));
    vec3 subRgb = vec3(
      revSmoothstep(0.08, 0.36, abs(pxF.x - 0.24)),
      revSmoothstep(0.08, 0.36, abs(pxF.x - 0.50)),
      revSmoothstep(0.08, 0.36, abs(pxF.x - 0.76))
    );
    vec3 subTint = mix(vec3(1.0), 0.72 + 0.58 * subRgb, subDetail * 0.55);
    // Energy-conserving brightness lift inside diode cores so distance transition stays uniform
    vec3 ledShaded = screenCol * subTint * mix(0.14, 1.62, diodeDot);
    screenCol = mix(screenCol, ledShaded, pxDetail);
  }

  // 3. Soft recessed glare-hood perimeter bezel ambient occlusion
  float edgeX = smoothstep(0.0, 0.025, vUv.x) * revSmoothstep(0.975, 1.0, vUv.x);
  float edgeY = smoothstep(0.0, 0.025, vUv.y) * revSmoothstep(0.975, 1.0, vUv.y);
  float bezelAO = mix(0.62, 1.0, edgeX * edgeY);

  // 4. Physical Day / Golden-Hour / Neon-Rain-Night Luminance Calibration
  // Times Square LED walls are 6500-8000 nits: crisp in daylight, electrifying at night!
  float emissiveGain = mix(1.28, 2.38, uNightEmissive) * heroBoost;
  vec3 finalCol = screenCol * emissiveGain * bezelAO;

  // 5. Physical Louver Acrylic Glass Reflection, Sun Glare & Wet Rain Streaks
  vec3 N = normalize(vWorldNormal);
  vec3 toCam = cameraPosition - vWorldPos;
  float toCamLen = length(toCam);
  vec3 V = toCamLen > 1e-4 ? (toCam / toCamLen) : N;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float oneMinusNdv = max(0.0, 1.0 - ndv);
  float fresnelSq = oneMinusNdv * oneMinusNdv;
  float fresnel = fresnelSq * fresnelSq;

  vec3 hSum = uSunDir + V;
  float hLen = length(hSum);
  vec3 H = hLen > 1e-4 ? (hSum / hLen) : N;
  float sunSpec = pow(max(dot(N, H), 0.0), mix(42.0, 96.0, uWetness)) * uSunIntensity;
  float dayGlare = (1.0 - uNightEmissive * 0.75) * 0.22;
  finalCol += uSunColor * sunSpec * (0.18 + 0.28 * uWetness) + uFogColor * fresnel * (dayGlare + 0.14 * uWetness);

  // Animated rain-wet glistening micro-streaks across curved LED glass when raining
  if (uWetness > 0.05) {
    float rainColId = floor(metersUv.x * 3.5);
    float rainPhase = fract(metersUv.y * 0.35 + animT * (1.2 + hash11(rainColId) * 0.9) + hash11(rainColId * 4.7));
    float streak = revSmoothstep(0.0, 0.22, rainPhase) * revSmoothstep(0.05, 0.45, abs(fract(metersUv.x * 3.5) - 0.5));
    finalCol += (screenCol * 0.35 + vec3(0.12, 0.16, 0.22)) * streak * uWetness * (0.35 + 0.65 * fresnel);
  }

  // 6. Exponential-Squared Manhattan Atmospheric Fog with High-Luminance Neon Scatter Pierce
  float dist = length(cameraPosition - vWorldPos);
  float fogAmount = 1.0 - exp(-dist * dist * uFogDensity * uFogDensity);
  float luma = dot(finalCol, vec3(0.2126, 0.7152, 0.0722));
  float neonPierce = clamp(luma * 0.14, 0.0, 0.34);
  float effectiveFog = clamp(fogAmount * (1.0 - neonPierce), 0.0, 0.965);
  finalCol = mix(finalCol, uFogColor, effectiveFog);

  gl_FragColor = vec4(finalCol, 1.0);

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// Perimeter Broadway LED Chaser Trim Shader (Lightweight Hero Rim Sparkle)
// ============================================================================

const TRIM_VERTEX_SHADER = /* glsl */ `
attribute vec3 aTrimData;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vTrimData;

void main() {
  vUv = uv;
  vTrimData = aTrimData;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const TRIM_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uNightEmissive;
uniform vec3 uFogColor;
uniform float uFogDensity;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vTrimData;

vec3 getAccentColor(float idx) {
  vec3 outColor = vec3(0.18, 0.96, 0.88);
  float k = mod(floor(idx + 0.5), 6.0);
  if (k < 0.5) {
    outColor = vec3(0.05, 0.92, 1.00);
  } else if (k < 1.5) {
    outColor = vec3(1.00, 0.80, 0.22);
  } else if (k < 2.5) {
    outColor = vec3(0.06, 0.98, 0.58);
  } else if (k < 3.5) {
    outColor = vec3(1.00, 0.14, 0.58);
  } else if (k < 4.5) {
    outColor = vec3(1.00, 0.34, 0.20);
  }
  return outColor;
}

void main() {
  float palette = vTrimData.x;
  float seed    = vTrimData.y;
  float lengthM = max(2.0, vTrimData.z);

  vec3 c1 = getAccentColor(palette);
  vec3 c2 = getAccentColor(palette + 2.0);

  // Smooth kinetic sweep + Broadway marquee chaser bulbs along flange edge
  float animT = mod(uTime, 7200.0);
  float sweep = 0.5 + 0.5 * sin(vUv.x * 6.28318 * 1.5 - animT * 2.4 + seed * 18.0);
  float bulbs = 1.0 - smoothstep(0.08, 0.36, abs(fract(vUv.x * lengthM * 1.4 - animT * 3.5 + seed * 7.0) - 0.5));
  float tubeCore = 1.0 - smoothstep(0.08, 0.5, abs(vUv.y - 0.5));

  vec3 col = mix(c1, c2, sweep) * (0.75 + 0.85 * bulbs) * tubeCore;
  col *= mix(1.2, 2.5, uNightEmissive);

  float dist = length(cameraPosition - vWorldPos);
  float fogAmount = 1.0 - exp(-dist * dist * uFogDensity * uFogDensity);
  col = mix(col, uFogColor, clamp(fogAmount * 0.78, 0.0, 0.95));

  gl_FragColor = vec4(col, 1.0);

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// TimesSquareNeonSystem Main Class
// ============================================================================

export class TimesSquareNeonSystem {
  private readonly scene: THREE.Scene;
  private readonly rootGroup: THREE.Group;
  private readonly tilesGroup: THREE.Group;

  // Shared GPU resources (1 ShaderMaterial + 1 PBR Steel Material + 1 Trim Material for entire city!)
  private readonly screenMaterial: THREE.ShaderMaterial;
  private readonly trimMaterial: THREE.ShaderMaterial;
  private readonly chassisMaterial: THREE.MeshStandardMaterial;
  private readonly steelTextures: SteelTextureSet;

  // Hero Times Square bowtie geometries (3 merged meshes = 3 draw calls for all 18 Jumbotrons!)
  private readonly heroGeometries: THREE.BufferGeometry[] = [];
  private readonly heroBounds: HeroBounds[] = [];

  // Streamed tile billboards keyed by tile key ("tx_tz")
  private readonly tileEntries = new Map<string, TileBillboardEntry>();

  // 3 dynamic street-glow bounce lights (active strictly within 450m of Times Square)
  private readonly tsCenterX: number;
  private readonly tsCenterY: number;
  private readonly tsCenterZ: number;
  private readonly bounceLights: PointLightRig[] = [];

  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'TimesSquareNeonSystem';
    this.scene.add(this.rootGroup);

    this.tilesGroup = new THREE.Group();
    this.tilesGroup.name = 'StreamedTileBillboards';
    this.rootGroup.add(this.tilesGroup);

    const [cx, cz] = latLonToXZ(TIMES_SQUARE_CENTER_LAT, TIMES_SQUARE_CENTER_LON);
    this.tsCenterX = cx;
    this.tsCenterY = TIMES_SQUARE_CENTER_Y;
    this.tsCenterZ = cz;

    // 1. Create shared procedural PBR steel material for architectural cabinets & trusses
    this.steelTextures = createArchitecturalSteelTextures();
    this.chassisMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x2c3440),
      map: this.steelTextures.albedo,
      roughnessMap: this.steelTextures.roughness,
      bumpMap: this.steelTextures.bump,
      bumpScale: 0.045,
      metalness: 0.78,
      roughness: 0.44,
    });

    // 2. Create shared multi-zone animated LED Jumbotron ShaderMaterial
    this.screenMaterial = new THREE.ShaderMaterial({
      vertexShader: LED_VERTEX_SHADER,
      fragmentShader: LED_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uNightEmissive: { value: 0.5 },
        uWetness: { value: 0.0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
        uSunColor: { value: new THREE.Color(0xfff1d6) },
        uSunIntensity: { value: 1.5 },
        uFogColor: { value: new THREE.Color(0x162032) },
        uFogDensity: { value: 0.00045 },
      },
      side: THREE.FrontSide,
      toneMapped: true,
    });

    // 3. Create shared perimeter Broadway LED chaser rim trim material
    this.trimMaterial = new THREE.ShaderMaterial({
      vertexShader: TRIM_VERTEX_SHADER,
      fragmentShader: TRIM_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uNightEmissive: { value: 0.5 },
        uFogColor: { value: new THREE.Color(0x162032) },
        uFogDensity: { value: 0.00045 },
      },
      side: THREE.FrontSide,
      toneMapped: true,
    });

    // 4. Construct the iconic 18 curved/angled hero Jumbotrons framing Times Square bowtie
    this.buildHeroTimesSquareRing();

    // 5. Construct 3 dynamic colored street-glow PointLights along the bowtie spine
    this.buildStreetBounceLights();
  }

  private buildHeroTimesSquareRing(): void {
    const screenBuilder = new ScreenGeometryBuilder();
    const chassisBuilder = new StandardGeometryBuilder();
    const trimBuilder = new TrimGeometryBuilder();

    for (const def of HERO_JUMBOTRONS) {
      const [x, z] = latLonToXZ(def.lat, def.lon);
      const [tx, tz] = latLonToXZ(def.targetLat, def.targetLon);
      const rotY = Math.atan2(tx - x, tz - z);

      buildCurvedHeroBillboard(def, x, z, rotY, screenBuilder, chassisBuilder, trimBuilder);

      this.heroBounds.push({
        x,
        y: def.y,
        z,
        radiusXZ: def.width * 0.52 + 4.0,
        halfH: def.height * 0.5 + 3.0,
      });
    }

    const heroScreenGeo = screenBuilder.build();
    const heroChassisGeo = chassisBuilder.build();
    const heroTrimGeo = trimBuilder.build();
    this.heroGeometries.push(heroScreenGeo, heroChassisGeo, heroTrimGeo);

    const screenMesh = new THREE.Mesh(heroScreenGeo, this.screenMaterial);
    screenMesh.name = 'TimesSquareHeroJumbotrons';
    screenMesh.frustumCulled = true;
    screenMesh.castShadow = false;
    screenMesh.receiveShadow = false;
    this.rootGroup.add(screenMesh);

    const chassisMesh = new THREE.Mesh(heroChassisGeo, this.chassisMaterial);
    chassisMesh.name = 'TimesSquareHeroSteelRigging';
    chassisMesh.frustumCulled = true;
    chassisMesh.castShadow = false;
    chassisMesh.receiveShadow = true;
    this.rootGroup.add(chassisMesh);

    const trimMesh = new THREE.Mesh(heroTrimGeo, this.trimMaterial);
    trimMesh.name = 'TimesSquareHeroLedTrim';
    trimMesh.frustumCulled = true;
    trimMesh.castShadow = false;
    trimMesh.receiveShadow = false;
    this.rootGroup.add(trimMesh);
  }

  private buildStreetBounceLights(): void {
    const lightConfigs: ReadonlyArray<{
      name: string;
      lat: number;
      lon: number;
      y: number;
      phaseOffset: number;
      speed: number;
      baseIntensity: number;
    }> = [
      {
        name: 'TimesSquareBounceSouth',
        lat: 40.75705,
        lon: -73.98605,
        y: 34.0,
        phaseOffset: 0.0,
        speed: 0.34,
        baseIntensity: 185.0,
      },
      {
        name: 'TimesSquareBounceCenter',
        lat: 40.7579,
        lon: -73.98552,
        y: 38.0,
        phaseOffset: 2.1,
        speed: 0.29,
        baseIntensity: 225.0,
      },
      {
        name: 'TimesSquareBounceDuffyNorth',
        lat: 40.75868,
        lon: -73.98515,
        y: 35.0,
        phaseOffset: 4.2,
        speed: 0.37,
        baseIntensity: 195.0,
      },
    ];

    for (const cfg of lightConfigs) {
      const [lx, lz] = latLonToXZ(cfg.lat, cfg.lon);
      // Soft physically balanced distance & decay so streets glow richly without blowing out hero suit close-up
      const light = new THREE.PointLight(0x00e5ff, 0, 230, 1.38);
      light.name = cfg.name;
      light.position.set(lx, cfg.y, lz);
      light.castShadow = false;
      light.visible = false;
      this.rootGroup.add(light);

      this.bounceLights.push({
        light,
        phaseOffset: cfg.phaseOffset,
        speed: cfg.speed,
        baseIntensity: cfg.baseIntensity,
      });
    }
  }

  private overlapsHeroJumbotron(spot: BillboardSpot): boolean {
    for (let i = 0; i < this.heroBounds.length; i++) {
      const hb = this.heroBounds[i];
      if (Math.abs(spot.y - hb.y) > hb.halfH + spot.height * 0.45) continue;
      const dx = spot.x - hb.x;
      const dz = spot.z - hb.z;
      const limit = hb.radiusXZ + spot.width * 0.35;
      if (dx * dx + dz * dz < limit * limit) {
        return true;
      }
    }
    return false;
  }

  addTileBillboards(
    key: string,
    spots: Array<{ x: number; y: number; z: number; rotY: number; width: number; height: number }>
  ): void {
    if (this.disposed) return;

    // Cleanly replace if tile key already loaded
    if (this.tileEntries.has(key)) {
      this.removeTileBillboards(key);
    }

    if (!spots || spots.length === 0) return;

    const screenBuilder = new ScreenGeometryBuilder();
    const chassisBuilder = new StandardGeometryBuilder();
    let builtCount = 0;

    for (let i = 0; i < spots.length; i++) {
      const spot = spots[i];
      if (spot.width <= 0.5 || spot.height <= 0.5) continue;
      if (this.overlapsHeroJumbotron(spot)) continue;

      buildTileBillboard(spot, screenBuilder, chassisBuilder);
      builtCount++;
    }

    if (builtCount === 0) return;

    const screenGeo = screenBuilder.build();
    const chassisGeo = chassisBuilder.build();

    const tileGroup = new THREE.Group();
    tileGroup.name = `TileBillboards_${key}`;

    const screenMesh = new THREE.Mesh(screenGeo, this.screenMaterial);
    screenMesh.frustumCulled = true;
    screenMesh.castShadow = false;
    screenMesh.receiveShadow = false;
    tileGroup.add(screenMesh);

    const chassisMesh = new THREE.Mesh(chassisGeo, this.chassisMaterial);
    chassisMesh.frustumCulled = true;
    chassisMesh.castShadow = false;
    chassisMesh.receiveShadow = true;
    tileGroup.add(chassisMesh);

    this.tilesGroup.add(tileGroup);
    this.tileEntries.set(key, {
      group: tileGroup,
      geometries: [screenGeo, chassisGeo],
    });
  }

  removeTileBillboards(key: string): void {
    const entry = this.tileEntries.get(key);
    if (!entry) return;

    this.tilesGroup.remove(entry.group);
    for (let i = 0; i < entry.geometries.length; i++) {
      entry.geometries[i].dispose();
    }
    this.tileEntries.delete(key);
  }

  update(time: number, lighting: LightingState, playerPos: THREE.Vector3): void {
    if (this.disposed) return;

    // 1. Update shared LED Jumbotron & trim shader uniforms (ZERO per-frame allocations!)
    const su = this.screenMaterial.uniforms;
    su.uTime.value = time;
    su.uNightEmissive.value = lighting.nightEmissive;
    su.uWetness.value = lighting.wetness;
    const sunDirUniform = su.uSunDir.value as THREE.Vector3;
    if (lighting.sunDirection.lengthSq() > 1e-6) {
      sunDirUniform.copy(lighting.sunDirection).normalize();
    } else {
      sunDirUniform.set(0, 1, 0);
    }
    (su.uSunColor.value as THREE.Color).copy(lighting.sunColor);
    su.uSunIntensity.value = lighting.sunIntensity;
    (su.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    su.uFogDensity.value = lighting.fogDensity;

    const tu = this.trimMaterial.uniforms;
    tu.uTime.value = time;
    tu.uNightEmissive.value = lighting.nightEmissive;
    (tu.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    tu.uFogDensity.value = lighting.fogDensity;

    // Subtle rain-gloss wetness on structural dark steel cabinets
    this.chassisMaterial.roughness = 0.44 - lighting.wetness * 0.22;

    // 2. Dynamic Times Square street-glow bounce PointLights (strict 450m activation cutoff!)
    const dx = playerPos.x - this.tsCenterX;
    const dy = playerPos.y - this.tsCenterY;
    const dz = playerPos.z - this.tsCenterZ;
    const distSq = dx * dx + dy * dy + dz * dz;

    if (distSq >= POINT_LIGHT_ACTIVE_RADIUS_SQ) {
      for (let i = 0; i < this.bounceLights.length; i++) {
        const light = this.bounceLights[i].light;
        if (light.visible) {
          light.visible = false;
          light.intensity = 0;
        }
      }
      return;
    }

    const dist = Math.sqrt(distSq);
    // Smooth distance fade between 365m..450m so there is zero lighting pop on approach
    let distFade = 1.0;
    if (dist > POINT_LIGHT_FADE_START) {
      const t = (POINT_LIGHT_ACTIVE_RADIUS - dist) / (POINT_LIGHT_ACTIVE_RADIUS - POINT_LIGHT_FADE_START);
      distFade = t * t * (3.0 - 2.0 * t);
    }

    // Vibrant at dusk/night, boosted on wet rain streets, subtle chromatic fill at midday
    const timeGlowFactor = (0.18 + 0.82 * lighting.nightEmissive) * (1.0 + 0.32 * lighting.wetness);
    const paletteLen = NEON_BOUNCE_PALETTE.length;

    for (let i = 0; i < this.bounceLights.length; i++) {
      const rig = this.bounceLights[i];
      const light = rig.light;
      light.visible = true;

      // Smooth zero-allocation cyclic interpolation through Times Square neon palette
      const rawCycle = time * rig.speed + rig.phaseOffset;
      const cyclePos = ((rawCycle % paletteLen) + paletteLen) % paletteLen;
      const idx0 = Math.floor(cyclePos);
      const idx1 = (idx0 + 1) % paletteLen;
      const frac = cyclePos - idx0;
      const smoothFrac = frac * frac * (3.0 - 2.0 * frac);

      const c0 = NEON_BOUNCE_PALETTE[idx0];
      const c1 = NEON_BOUNCE_PALETTE[idx1];
      light.color.setRGB(
        c0[0] + (c1[0] - c0[0]) * smoothFrac,
        c0[1] + (c1[1] - c0[1]) * smoothFrac,
        c0[2] + (c1[2] - c0[2]) * smoothFrac
      );

      // Gentle billboard-flicker / broadcast energy pulse
      const pulse = 0.88 + 0.12 * Math.sin(time * (2.3 + i * 0.7) + rig.phaseOffset);
      light.intensity = rig.baseIntensity * distFade * timeGlowFactor * pulse;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const entry of this.tileEntries.values()) {
      this.tilesGroup.remove(entry.group);
      for (let i = 0; i < entry.geometries.length; i++) {
        entry.geometries[i].dispose();
      }
    }
    this.tileEntries.clear();

    for (let i = 0; i < this.heroGeometries.length; i++) {
      this.heroGeometries[i].dispose();
    }
    this.heroGeometries.length = 0;

    this.screenMaterial.dispose();
    this.trimMaterial.dispose();
    this.chassisMaterial.dispose();

    if (this.steelTextures.albedo) this.steelTextures.albedo.dispose();
    if (this.steelTextures.roughness) this.steelTextures.roughness.dispose();
    if (this.steelTextures.bump) this.steelTextures.bump.dispose();

    this.scene.remove(this.rootGroup);
  }
}
