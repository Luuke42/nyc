import * as THREE from 'three';
import type { BuildingCollider, PointLaunchTarget, SpatialWorldQuery } from '../types';
import {
  decodeTileBinary,
  type StreetRecord,
  type TileData,
  type WorldManifest,
} from './spatialFormat';
import { TILE_SIZE, tileKey, worldToTile, xzToLatLon } from './worldCoords';
import type { TerrainAndCoast } from './terrainAndCoast';
import type { ArchitectureMaterialSet } from '../textures/pbrArchitectureAtlas';
import { buildTileGeometry, type BuiltTileAssets } from './tileGeometryBuilder';

export interface TileStreamCallbacks {
  onTileLoaded?: (key: string, tile: TileData, built: BuiltTileAssets) => void;
  onTileUnloaded?: (key: string) => void;
}

export type PointLaunchSpot = {
  position: THREE.Vector3;
  normal: THREE.Vector3;
  kind: PointLaunchTarget['kind'];
};

export type WorldRaycastHit = {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
  buildingId: number;
};

// ---------------------------------------------------------------------------
// Streaming & Spatial Index Constants
// ---------------------------------------------------------------------------

/** Default load radius in Chebyshev tiles (2 = 5x5 ~1050m; Quest 3S uses 1 = 3x3 max 9 tiles). */
const DEFAULT_LOAD_TILE_RADIUS = 2;
/** Default unload radius in Chebyshev tiles (clean hysteresis beyond load radius). */
const DEFAULT_UNLOAD_TILE_RADIUS = 3;

/** Default max tile mesh builds per frame to preserve 60 FPS desktop / 72-90 FPS WebXR budgets. */
const DEFAULT_MAX_BUILDS_PER_FRAME = 2;
/** Max concurrent binary tile HTTP fetches. */
const MAX_CONCURRENT_FETCHES = 6;
/** Backoff before retrying a failed tile fetch (ms). */
const FETCH_RETRY_BACKOFF_MS = 4000;

/** Uniform spatial hash cell size (64m = 512m / 8) for O(1) collision & DDA raycasting. */
const COLLIDER_CELL_SIZE = 64;
const INV_COLLIDER_CELL_SIZE = 1 / COLLIDER_CELL_SIZE;
const CELL_KEY_BIAS = 32768;
const CELL_KEY_STRIDE = 65536;

/** Upper bound for terrain elevation across Manhattan & Palisades cliffs (meters). */
const MAX_TERRAIN_ELEVATION_M = 115;

/** Max point-launch targets returned per query and initial reusable scored-entry pool size. */
const MAX_POINT_LAUNCH_CANDIDATES = 64;
const INITIAL_POINT_CANDIDATE_POOL = 256;

// ---------------------------------------------------------------------------
// Internal Types
// ---------------------------------------------------------------------------

interface IndexedCollider {
  collider: BuildingCollider;
  /** Guaranteed valid closed-loop ring [x0, z0, x1, z1, ...]. */
  ring: Float32Array;
  /** Precomputed unit outward normals [nx0, nz0, nx1, nz1, ...] per polygon edge. */
  edgeNormals: Float32Array;
  /** Lower Y bound for wall hits (sunk slightly for sloped ground buildings, exact for bridges). */
  wallMinY: number;
  isExternal: boolean;
  minGx: number;
  maxGx: number;
  minGz: number;
  maxGz: number;
  lastStamp: number;
}

interface LoadedTileEntry {
  key: string;
  tx: number;
  tz: number;
  centerX: number;
  centerZ: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  tile: TileData;
  built: BuiltTileAssets;
  indexedColliders: IndexedCollider[];
}

interface PendingBuildEntry {
  key: string;
  tx: number;
  tz: number;
  centerX: number;
  centerZ: number;
  tile: TileData;
  priority: number;
}

interface InFlightFetch {
  key: string;
  tx: number;
  tz: number;
  controller: AbortController;
}

interface FetchCandidate {
  key: string;
  tx: number;
  tz: number;
  priority: number;
}

interface PointCandidateScored {
  spot: PointLaunchSpot | null;
  score: number;
}

function comparePendingBuildAsc(a: PendingBuildEntry, b: PendingBuildEntry): number {
  return a.priority - b.priority;
}

function compareFetchCandidateAsc(a: FetchCandidate, b: FetchCandidate): number {
  return a.priority - b.priority;
}

function comparePointCandidateDesc(a: PointCandidateScored, b: PointCandidateScored): number {
  return b.score - a.score;
}

// ---------------------------------------------------------------------------
// Exact 20+ Real Manhattan Neighborhoods (WGS84 Lat/Lon Polygons)
// ---------------------------------------------------------------------------

interface NeighborhoodPoly {
  readonly name: string;
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
  readonly centerLat: number;
  readonly centerLon: number;
  /** Flat [lat0, lon0, lat1, lon1, ...] */
  readonly ring: Float64Array;
}

function makeNeighborhood(
  name: string,
  coords: ReadonlyArray<readonly [number, number]>
): NeighborhoodPoly {
  const n = coords.length;
  const ring = new Float64Array(n * 2);
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let sumLat = 0;
  let sumLon = 0;
  for (let i = 0; i < n; i++) {
    const lat = coords[i][0];
    const lon = coords[i][1];
    ring[i * 2] = lat;
    ring[i * 2 + 1] = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    sumLat += lat;
    sumLon += lon;
  }
  return {
    name,
    minLat,
    maxLat,
    minLon,
    maxLon,
    centerLat: sumLat / n,
    centerLon: sumLon / n,
    ring,
  };
}

// Shared exact WGS84 Manhattan street/avenue intersection anchors so adjacent
// neighborhoods tile the entire 21.6 km island cleanly with zero gaps or overlap.
const P_BAT_SW: readonly [number, number] = [40.6995, -74.0225];
const P_BAT_SE: readonly [number, number] = [40.6995, -74.0065];
const P_CHAMBERS_W: readonly [number, number] = [40.7185, -74.0175];
const P_CHAMBERS_BDWY: readonly [number, number] = [40.7145, -74.0063];
const P_BKBRIDGE_E: readonly [number, number] = [40.7080, -73.9935];
const P_MANBRIDGE_E: readonly [number, number] = [40.7105, -73.9890];
const P_CORLEARS_E: readonly [number, number] = [40.7105, -73.9740];

const P_CANAL_W: readonly [number, number] = [40.7265, -74.0145];
const P_CANAL_BDWY: readonly [number, number] = [40.7196, -74.0018];
const P_CANAL_BOWERY: readonly [number, number] = [40.7158, -73.9960];

const P_HOUSTON_W: readonly [number, number] = [40.7295, -74.0135];
const P_HOUSTON_BDWY: readonly [number, number] = [40.7254, -73.9967];
const P_HOUSTON_BOWERY: readonly [number, number] = [40.7240, -73.9926];
const P_HOUSTON_E: readonly [number, number] = [40.7195, -73.9705];

const P_14_W: readonly [number, number] = [40.7425, -74.0120];
const P_14_6AVE: readonly [number, number] = [40.7374, -73.9967];
const P_14_4AVE: readonly [number, number] = [40.7347, -73.9899];
const P_14_E: readonly [number, number] = [40.7275, -73.9695];

const P_28_6AVE: readonly [number, number] = [40.7462, -73.9903];
const P_28_PARK: readonly [number, number] = [40.7433, -73.9840];

const P_30_W: readonly [number, number] = [40.7540, -74.0105];
const P_30_9AVE: readonly [number, number] = [40.7506, -73.9977];
const P_30_6AVE: readonly [number, number] = [40.7474, -73.9894];

const P_34_PARK: readonly [number, number] = [40.7471, -73.9813];
const P_34_E: readonly [number, number] = [40.7425, -73.9680];

const P_42_W: readonly [number, number] = [40.7625, -74.0045];
const P_42_9AVE: readonly [number, number] = [40.7582, -73.9922];
const P_42_8AVE: readonly [number, number] = [40.7573, -73.9897];
const P_42_6AVE: readonly [number, number] = [40.7549, -73.9840];
const P_42_5AVE: readonly [number, number] = [40.7535, -73.9809];
const P_42_PARK: readonly [number, number] = [40.7520, -73.9776];
const P_42_E: readonly [number, number] = [40.7475, -73.9635];

const P_59_W: readonly [number, number] = [40.7735, -73.9965];
const P_59_8AVE: readonly [number, number] = [40.7681, -73.9819];
const P_59_6AVE: readonly [number, number] = [40.7656, -73.9760];
const P_59_5AVE: readonly [number, number] = [40.7644, -73.9730];
const P_59_E: readonly [number, number] = [40.7580, -73.9555];

const P_96_5AVE: readonly [number, number] = [40.7880, -73.9557];
const P_96_E: readonly [number, number] = [40.7820, -73.9400];

const P_110_W: readonly [number, number] = [40.8055, -73.9730];
const P_110_CPW: readonly [number, number] = [40.8006, -73.9582];
const P_110_5AVE: readonly [number, number] = [40.7968, -73.9493];
const P_110_E: readonly [number, number] = [40.7915, -73.9335];

const P_125_W: readonly [number, number] = [40.8170, -73.9630];
const P_125_MORN: readonly [number, number] = [40.8122, -73.9540];

const P_155_W: readonly [number, number] = [40.8355, -73.9535];
const P_155_E: readonly [number, number] = [40.8275, -73.9315];

const P_181_W: readonly [number, number] = [40.8515, -73.9515];

const P_200_W: readonly [number, number] = [40.8690, -73.9370];
const P_200_E: readonly [number, number] = [40.8610, -73.9155];

const P_INWOOD_NW: readonly [number, number] = [40.8805, -73.9290];
const P_INWOOD_NE: readonly [number, number] = [40.8790, -73.9070];

/**
 * All 23 authentic Manhattan neighborhoods (exceeding the 20 core districts)
 * defined by exact real-world WGS84 lat/lon polygon boundaries.
 */
const MANHATTAN_NEIGHBORHOODS: readonly NeighborhoodPoly[] = [
  // 1. Financial District (Battery Park, Wall St, One WTC, WTC Oculus, Civic Center)
  makeNeighborhood('Financial District', [
    P_BAT_SW,
    P_BAT_SE,
    P_BKBRIDGE_E,
    P_CHAMBERS_BDWY,
    P_CHAMBERS_W,
  ]),
  // 2. Tribeca (Triangle Below Canal, Chambers to Canal west of Broadway)
  makeNeighborhood('Tribeca', [
    P_CHAMBERS_W,
    P_CHAMBERS_BDWY,
    P_CANAL_BDWY,
    P_CANAL_W,
  ]),
  // 3. Chinatown (East of Broadway, Brooklyn Bridge / Two Bridges up to Canal & Bowery)
  makeNeighborhood('Chinatown', [
    P_BKBRIDGE_E,
    P_MANBRIDGE_E,
    P_CANAL_BOWERY,
    P_CANAL_BDWY,
    P_CHAMBERS_BDWY,
  ]),
  // 4. Lower East Side (East of Bowery from Manhattan Bridge / East River to Houston St)
  makeNeighborhood('Lower East Side', [
    P_MANBRIDGE_E,
    P_CORLEARS_E,
    P_HOUSTON_E,
    P_HOUSTON_BOWERY,
    P_CANAL_BOWERY,
  ]),
  // 5. SoHo (Canal St to Houston St, Hudson River to Bowery / Nolita)
  makeNeighborhood('SoHo', [
    P_CANAL_W,
    P_CANAL_BDWY,
    P_CANAL_BOWERY,
    P_HOUSTON_BOWERY,
    P_HOUSTON_BDWY,
    P_HOUSTON_W,
  ]),
  // 6. Greenwich Village (West Village, Washington Square, Houston to 14th, Hudson to 4th Ave)
  makeNeighborhood('Greenwich Village', [
    P_HOUSTON_W,
    P_HOUSTON_BDWY,
    P_HOUSTON_BOWERY,
    P_14_4AVE,
    P_14_6AVE,
    P_14_W,
  ]),
  // 7. East Village (Alphabet City, St. Marks, Houston to 14th, Bowery/4th Ave to East River)
  makeNeighborhood('East Village', [
    P_HOUSTON_BOWERY,
    P_HOUSTON_E,
    P_14_E,
    P_14_4AVE,
  ]),
  // 8. Chelsea (14th St to 30th St, Hudson River to 6th Ave)
  makeNeighborhood('Chelsea', [
    P_14_W,
    P_14_6AVE,
    P_28_6AVE,
    P_30_6AVE,
    P_30_9AVE,
    P_30_W,
  ]),
  // 9. Flatiron District (Flatiron Building, Madison Square, 14th to 28th, 6th Ave to Park Ave S)
  makeNeighborhood('Flatiron District', [
    P_14_6AVE,
    P_14_4AVE,
    P_28_PARK,
    P_28_6AVE,
  ]),
  // 10. Gramercy & Murray Hill (Gramercy Park, Stuyvesant, Kips Bay, 14th to 34th East)
  makeNeighborhood('Gramercy & Murray Hill', [
    P_14_4AVE,
    P_14_E,
    P_34_E,
    P_34_PARK,
    P_28_PARK,
  ]),
  // 11. Hudson Yards (30 Hudson Yards, Vessel, High Line North, 30th to 42nd West of 9th Ave)
  makeNeighborhood('Hudson Yards', [
    P_30_W,
    P_30_9AVE,
    P_42_9AVE,
    P_42_W,
  ]),
  // 12. Midtown South (Empire State Building, Herald Square, Penn Station, Koreatown, NoMad)
  makeNeighborhood('Midtown South', [
    P_30_9AVE,
    P_30_6AVE,
    P_28_6AVE,
    P_28_PARK,
    P_34_PARK,
    P_42_PARK,
    P_42_5AVE,
    P_42_6AVE,
    P_42_8AVE,
    P_42_9AVE,
  ]),
  // 13. Hell's Kitchen (Clinton, 42nd to 59th, Hudson River to 8th Ave)
  makeNeighborhood("Hell's Kitchen", [
    P_42_W,
    P_42_9AVE,
    P_42_8AVE,
    P_59_8AVE,
    P_59_W,
  ]),
  // 14. Theater District (Times Square, Broadway, 42nd to 59th, 8th Ave to 6th Ave)
  makeNeighborhood('Theater District', [
    P_42_8AVE,
    P_42_6AVE,
    P_59_6AVE,
    P_59_8AVE,
  ]),
  // 15. Midtown (30 Rockefeller Plaza, 5th Ave, Billionaires' Row, 42nd to 59th, 6th to 5th Ave)
  makeNeighborhood('Midtown', [
    P_42_6AVE,
    P_42_5AVE,
    P_59_5AVE,
    P_59_6AVE,
  ]),
  // 16. Midtown East (Chrysler Building, One Vanderbilt, Grand Central, UN, Turtle Bay, 59th St)
  makeNeighborhood('Midtown East', [
    P_34_PARK,
    P_34_E,
    P_42_E,
    P_59_E,
    P_59_5AVE,
    P_42_5AVE,
    P_42_PARK,
  ]),
  // 17. Central Park (59th St to 110th St, Central Park West to 5th Ave)
  makeNeighborhood('Central Park', [
    P_59_8AVE,
    P_59_6AVE,
    P_59_5AVE,
    P_110_5AVE,
    P_110_CPW,
  ]),
  // 18. Upper West Side (Lincoln Center, AMNH, Riverside Park, 59th to 110th West)
  makeNeighborhood('Upper West Side', [
    P_59_W,
    P_59_8AVE,
    P_110_CPW,
    P_110_W,
  ]),
  // 19. Upper East Side (Museum Mile, Met, Lenox Hill, Yorkville, 59th to 96th East)
  makeNeighborhood('Upper East Side', [
    P_59_5AVE,
    P_59_E,
    P_96_E,
    P_96_5AVE,
  ]),
  // 20. East Harlem (El Barrio, 96th to 110th East of 5th Ave)
  makeNeighborhood('East Harlem', [
    P_96_5AVE,
    P_96_E,
    P_110_E,
    P_110_5AVE,
  ]),
  // 21. Morningside Heights (Columbia University, Cathedral of St. John, 110th to 125th West)
  makeNeighborhood('Morningside Heights', [
    P_110_W,
    P_110_CPW,
    P_125_MORN,
    P_125_W,
  ]),
  // 22. Harlem (Central Harlem, Hamilton Heights, 110th to 155th St)
  makeNeighborhood('Harlem', [
    P_125_W,
    P_125_MORN,
    P_110_CPW,
    P_110_5AVE,
    P_110_E,
    P_155_E,
    P_155_W,
  ]),
  // 23. Washington Heights (George Washington Bridge, Fort Tryon, Cloisters, 155th to Dyckman)
  makeNeighborhood('Washington Heights', [
    P_155_W,
    P_155_E,
    P_200_E,
    P_200_W,
    P_181_W,
  ]),
  // 24. Inwood (Inwood Hill Park, Northern Tip of Manhattan north of Dyckman St)
  makeNeighborhood('Inwood', [
    P_200_W,
    P_200_E,
    P_INWOOD_NE,
    P_INWOOD_NW,
  ]),
];

// Manhattan's smaller harbor/river islands
const MANHATTAN_ISLANDS: readonly NeighborhoodPoly[] = [
  makeNeighborhood('Roosevelt Island', [
    [40.7495, -73.9615],
    [40.7490, -73.9570],
    [40.7728, -73.9395],
    [40.7740, -73.9445],
  ]),
  makeNeighborhood('Governors Island', [
    [40.6840, -74.0265],
    [40.6840, -74.0095],
    [40.6955, -74.0095],
    [40.6955, -74.0265],
  ]),
  makeNeighborhood('Randalls Island', [
    [40.7830, -73.9335],
    [40.7830, -73.9110],
    [40.8065, -73.9110],
    [40.8065, -73.9335],
  ]),
];

// ---------------------------------------------------------------------------
// Low-Level Zero-Allocation Geometry Helpers
// ---------------------------------------------------------------------------

function cellKey(gx: number, gz: number): number {
  return (gx + CELL_KEY_BIAS) * CELL_KEY_STRIDE + (gz + CELL_KEY_BIAS);
}

/**
 * Ray-casting point-in-polygon test in 2D for flat [a0, b0, a1, b1, ...] arrays.
 * Zero allocations; works for arbitrary concave polygons and either winding order.
 */
function pointInRing2D(px: number, pz: number, ring: Float32Array | Float64Array): boolean {
  const n = ring.length >> 1;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    if (zi > pz !== zj > pz) {
      const denom = zj - zi;
      if (px < ((xj - xi) * (pz - zi)) / denom + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * Signed double-area of a 2D XZ ring: sum(x_i * z_{i+1} - x_{i+1} * z_i).
 * For area2 > 0, outward wall normal for edge (A -> B) is (+dz/len, -dx/len).
 */
function computeRingSignedArea2(ring: Float32Array): number {
  const n = ring.length >> 1;
  let area2 = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area2 += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
  }
  return area2;
}

function buildIndexedCollider(
  collider: BuildingCollider,
  isExternal: boolean
): IndexedCollider | null {
  let ring = collider.ring;
  if (!ring || ring.length < 6) {
    // Synthesize exact AABB polygon if an external collider omitted explicit vertices
    if (
      !Number.isFinite(collider.minX) ||
      !Number.isFinite(collider.maxX) ||
      !Number.isFinite(collider.minZ) ||
      !Number.isFinite(collider.maxZ) ||
      collider.maxX - collider.minX < 0.05 ||
      collider.maxZ - collider.minZ < 0.05
    ) {
      return null;
    }
    ring = new Float32Array([
      collider.minX,
      collider.minZ,
      collider.maxX,
      collider.minZ,
      collider.maxX,
      collider.maxZ,
      collider.minX,
      collider.maxZ,
    ]);
  }

  const n = ring.length >> 1;
  const area2 = computeRingSignedArea2(ring);
  if (Math.abs(area2) < 1e-4) return null;

  // Outward normal orientation sign: +1 for area2 > 0, -1 for area2 < 0
  const sign = area2 > 0 ? 1 : -1;
  const edgeNormals = new Float32Array(n * 2);

  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    const dx = ring[j * 2] - ring[i * 2];
    const dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    const len = Math.hypot(dx, dz);
    if (len > 1e-6) {
      const inv = sign / len;
      edgeNormals[i * 2] = dz * inv;
      edgeNormals[i * 2 + 1] = -dx * inv;
    } else {
      edgeNormals[i * 2] = 0;
      edgeNormals[i * 2 + 1] = 0;
    }
  }

  const minGx = Math.floor(collider.minX * INV_COLLIDER_CELL_SIZE);
  const maxGx = Math.floor(collider.maxX * INV_COLLIDER_CELL_SIZE);
  const minGz = Math.floor(collider.minZ * INV_COLLIDER_CELL_SIZE);
  const maxGz = Math.floor(collider.maxZ * INV_COLLIDER_CELL_SIZE);

  // Sink ground-building wall lower bound slightly to seal downhill sidewalk curbs;
  // keep external colliders (bridges, skywalks, landmarks) exact for under-bridge swinging.
  const wallMinY = isExternal ? collider.groundY : collider.groundY - 1.5;

  return {
    collider,
    ring,
    edgeNormals,
    wallMinY,
    isExternal,
    minGx,
    maxGx,
    minGz,
    maxGz,
    lastStamp: 0,
  };
}

/**
 * Approximate longitude of Manhattan's central spine at a given WGS84 latitude.
 * Used cleanly for river & outer-borough classification outside Manhattan polygons.
 */
function manhattanSpineLonAtLat(lat: number): number {
  // Linear interpolation from Battery Park (40.703, -74.013) to Inwood (40.875, -73.920)
  const t = (lat - 40.703) / (40.875 - 40.703);
  return -74.013 + t * (-73.920 - -74.013);
}

// ---------------------------------------------------------------------------
// TileStreamManager
// ---------------------------------------------------------------------------

export class TileStreamManager implements SpatialWorldQuery {
  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainAndCoast;
  private readonly mats: ArchitectureMaterialSet;
  private readonly callbacks: TileStreamCallbacks;

  private readonly tilesRoot: THREE.Group;
  private readonly boundGetGroundHeight: (x: number, z: number) => number;

  private baseUrl = './world';
  private manifest: WorldManifest | null = null;
  private tileSize = TILE_SIZE;
  private readonly validTileKeys = new Set<string>();

  // Dynamic streaming budget (updated at runtime via setBudget for Quest 3S vs PC tiers)
  private loadTileRadius = DEFAULT_LOAD_TILE_RADIUS;
  private unloadTileRadius = DEFAULT_UNLOAD_TILE_RADIUS;
  private maxBuildsPerFrame = DEFAULT_MAX_BUILDS_PER_FRAME;
  private hasLastPlayerPos = false;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;

  // Streaming state
  private readonly loadedTiles = new Map<string, LoadedTileEntry>();
  private readonly loadedTileList: LoadedTileEntry[] = [];
  private readonly inFlight = new Map<string, InFlightFetch>();
  private readonly pendingBuildMap = new Map<string, PendingBuildEntry>();
  private readonly pendingBuildList: PendingBuildEntry[] = [];
  private readonly failedRetryAt = new Map<string, number>();

  // Global 64m spatial hash holding BOTH tile building colliders AND external colliders
  private readonly cellGrid = new Map<number, IndexedCollider[]>();
  private readonly externalColliders: IndexedCollider[] = [];
  private readonly externalColliderById = new Map<number, IndexedCollider>();
  private readonly externalPointSpots: PointLaunchSpot[] = [];

  // Cached flat street list (rebuilt lazily only on tile load/unload -> zero per-frame alloc)
  private streetsCache: StreetRecord[] = [];
  private streetsDirty = false;

  // Monotonically increasing query/raycast deduplication stamp
  private queryStamp = 1;

  // Pre-allocated zero-GC scratch containers for update()
  private readonly unloadKeysScratch: string[] = [];
  private readonly fetchCandidatePool: FetchCandidate[] = [];
  private readonly fetchCandidatesScratch: FetchCandidate[] = [];

  // Pre-allocated zero-GC scratch state for raycastWorld() (zero per-call closures or Vector3 allocs)
  private rcOx = 0;
  private rcOy = 0;
  private rcOz = 0;
  private rcDx = 0;
  private rcDy = 0;
  private rcDz = 0;
  private rcHasHoriz = false;
  private rcStamp = 0;
  private rcBestDist = 0;
  private rcHitFound = false;
  private rcHitNx = 0;
  private rcHitNy = 1;
  private rcHitNz = 0;
  private rcHitBuildingId = -1;
  private readonly rcHitScratch: WorldRaycastHit = {
    point: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    distance: 0,
    buildingId: -1,
  };

  // Pre-allocated zero-GC scratch pools & state for getPointLaunchCandidates()
  private readonly pointCandidatePool: PointCandidateScored[] = [];
  private readonly pointCandidateScratch: PointCandidateScored[] = [];
  private readonly pointResultScratch: PointLaunchSpot[] = [];
  private pcOx = 0;
  private pcOy = 0;
  private pcOz = 0;
  private pcFx = 0;
  private pcFy = 0;
  private pcFz = -1;
  private pcHasForward = false;
  private pcMaxDist = 0;
  private pcMaxDistSq = 0;
  private pcCount = 0;

  private disposed = false;

  constructor(
    scene: THREE.Scene,
    terrain: TerrainAndCoast,
    mats: ArchitectureMaterialSet,
    callbacks?: TileStreamCallbacks
  ) {
    this.scene = scene;
    this.terrain = terrain;
    this.mats = mats;
    this.callbacks = callbacks ?? {};

    this.tilesRoot = new THREE.Group();
    this.tilesRoot.name = 'ManhattanTileStreamRoot';
    this.tilesRoot.matrixAutoUpdate = false;
    this.tilesRoot.updateMatrix();
    this.scene.add(this.tilesRoot);

    this.boundGetGroundHeight = (x: number, z: number): number => this.getGroundHeight(x, z);

    // Pre-allocate candidate slots for the default streaming window
    const maxWindow =
      (DEFAULT_LOAD_TILE_RADIUS * 2 + 1) * (DEFAULT_LOAD_TILE_RADIUS * 2 + 1);
    for (let i = 0; i < maxWindow; i++) {
      this.fetchCandidatePool.push({ key: '', tx: 0, tz: 0, priority: 0 });
    }

    // Pre-allocate reusable scored point-launch candidate entries
    for (let i = 0; i < INITIAL_POINT_CANDIDATE_POOL; i++) {
      this.pointCandidatePool.push({ spot: null, score: 0 });
    }
  }

  /**
   * Updates the active tile-streaming budget (e.g., loadRadius=1, unloadRadius=2,
   * maxBuildsPerFrame=1 for Quest 3S Mobile VR max 9 tiles; loadRadius=2, unloadRadius=3,
   * maxBuildsPerFrame=2 for PC Balanced/Ultra).
   * Immediately unloads excess distant loaded tiles, aborts out-of-range fetches,
   * and prunes pending tile builds outside the new streaming radius.
   */
  setBudget(loadRadius: number, unloadRadius: number, maxBuildsPerFrame: number): void {
    const nextLoad = Number.isFinite(loadRadius)
      ? Math.max(0, Math.min(4, Math.floor(loadRadius)))
      : DEFAULT_LOAD_TILE_RADIUS;
    const nextUnload = Number.isFinite(unloadRadius)
      ? Math.max(nextLoad, Math.min(6, Math.floor(unloadRadius)))
      : Math.max(nextLoad, DEFAULT_UNLOAD_TILE_RADIUS);
    const nextBuilds = Number.isFinite(maxBuildsPerFrame)
      ? Math.max(1, Math.min(8, Math.floor(maxBuildsPerFrame)))
      : DEFAULT_MAX_BUILDS_PER_FRAME;

    this.loadTileRadius = nextLoad;
    this.unloadTileRadius = nextUnload;
    this.maxBuildsPerFrame = nextBuilds;

    const neededPool = (nextLoad * 2 + 1) * (nextLoad * 2 + 1);
    while (this.fetchCandidatePool.length < neededPool) {
      this.fetchCandidatePool.push({ key: '', tx: 0, tz: 0, priority: 0 });
    }

    if (this.disposed || !this.hasLastPlayerPos) return;

    // Immediately enforce the new load radius so shrinking to Quest 3S (radius 1 -> max 9 tiles)
    // frees excess outer-ring GPU buffers, colliders, and props on the exact same call.
    const ts = this.tileSize;
    const [ptx, ptz] =
      ts === TILE_SIZE
        ? worldToTile(this.lastPlayerX, this.lastPlayerZ)
        : [Math.floor(this.lastPlayerX / ts), Math.floor(this.lastPlayerZ / ts)];

    const pruneKeys = this.unloadKeysScratch;
    pruneKeys.length = 0;

    this.loadedTiles.forEach((entry, key) => {
      const cheb = Math.max(Math.abs(entry.tx - ptx), Math.abs(entry.tz - ptz));
      if (cheb > nextLoad) {
        pruneKeys.push(key);
      }
    });
    for (let i = 0; i < pruneKeys.length; i++) {
      this.unloadTile(pruneKeys[i]);
    }
    pruneKeys.length = 0;

    if (this.inFlight.size > 0) {
      this.inFlight.forEach((req, key) => {
        const cheb = Math.max(Math.abs(req.tx - ptx), Math.abs(req.tz - ptz));
        if (cheb > nextLoad) {
          pruneKeys.push(key);
        }
      });
      for (let i = 0; i < pruneKeys.length; i++) {
        const key = pruneKeys[i];
        const req = this.inFlight.get(key);
        if (req) {
          this.inFlight.delete(key);
          req.controller.abort();
        }
      }
      pruneKeys.length = 0;
    }

    if (this.pendingBuildList.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingBuildList.length; i++) {
        const item = this.pendingBuildList[i];
        const cheb = Math.max(Math.abs(item.tx - ptx), Math.abs(item.tz - ptz));
        if (cheb > nextLoad || this.loadedTiles.has(item.key)) {
          this.pendingBuildMap.delete(item.key);
          continue;
        }
        this.pendingBuildList[writeIdx++] = item;
      }
      this.pendingBuildList.length = writeIdx;
    }
  }

  /**
   * Loads `manifest.json` from `baseUrl` (default `'./world'`) and prepares tile streaming.
   */
  async init(baseUrl = './world'): Promise<WorldManifest> {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    const manifestUrl = `${this.baseUrl}/manifest.json`;

    const response = await fetch(manifestUrl);
    if (!response.ok) {
      throw new Error(
        `TileStreamManager: failed to load manifest at ${manifestUrl} (${response.status} ${response.statusText})`
      );
    }

    const manifest = (await response.json()) as WorldManifest;
    this.manifest = manifest;
    this.tileSize =
      typeof manifest.tileSize === 'number' && manifest.tileSize > 0
        ? manifest.tileSize
        : TILE_SIZE;

    this.validTileKeys.clear();
    if (Array.isArray(manifest.tiles)) {
      for (let i = 0; i < manifest.tiles.length; i++) {
        this.validTileKeys.add(manifest.tiles[i]);
      }
    }

    return manifest;
  }

  /**
   * Registers external landmark, bridge, or custom structure colliders and optional
   * point-launch perches into the spatial collision & raycast acceleration structure.
   */
  registerExternalColliders(
    colliders: BuildingCollider[],
    pointSpots?: PointLaunchSpot[]
  ): void {
    if (this.disposed) return;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!c) continue;

      // Deduplicate by positive/non-zero collider id if re-registered
      if (c.id !== 0) {
        const existing = this.externalColliderById.get(c.id);
        if (existing) {
          this.removeColliderFromGrid(existing);
          const idx = this.externalColliders.indexOf(existing);
          if (idx !== -1) this.externalColliders.splice(idx, 1);
          this.externalColliderById.delete(c.id);
        }
      }

      const indexed = buildIndexedCollider(c, true);
      if (!indexed) continue;

      this.externalColliders.push(indexed);
      if (c.id !== 0) {
        this.externalColliderById.set(c.id, indexed);
      }
      this.insertColliderIntoGrid(indexed);
    }

    if (pointSpots && pointSpots.length > 0) {
      for (let i = 0; i < pointSpots.length; i++) {
        const spot = pointSpots[i];
        if (!spot || !spot.position || !spot.normal) continue;
        this.externalPointSpots.push({
          position: spot.position.clone(),
          normal: spot.normal.clone().normalize(),
          kind: spot.kind,
        });
      }
    }
  }

  /**
   * Per-frame streaming update:
   * - Unloads tiles beyond `unloadTileRadius` cleanly disposing GPU buffers.
   * - Aborts stale in-flight fetches outside unload range.
   * - Schedules prioritized fetches within `loadTileRadius`, favoring `playerVel` heading.
   * - Builds at most `maxBuildsPerFrame` decoded tiles per frame to maintain locked 60/72/90 FPS.
   */
  update(playerPos: THREE.Vector3, playerVel: THREE.Vector3): void {
    if (this.disposed) return;

    const px = playerPos.x;
    const pz = playerPos.z;
    this.lastPlayerX = px;
    this.lastPlayerZ = pz;
    this.hasLastPlayerPos = true;

    if (!this.manifest) return;

    const ts = this.tileSize;
    const halfTs = ts * 0.5;
    const loadRadius = this.loadTileRadius;
    const unloadRadius = this.unloadTileRadius;
    const loadEdgeDistMax = loadRadius * ts + 56;
    const unloadCenterDistMax = Math.max(unloadRadius * ts + 114, loadEdgeDistMax + ts * 0.9);

    const [ptx, ptz] =
      ts === TILE_SIZE ? worldToTile(px, pz) : [Math.floor(px / ts), Math.floor(pz / ts)];

    // Horizontal velocity unit direction for forward lookahead prioritization
    const speedXZ = Math.hypot(playerVel.x, playerVel.z);
    const hasVel = speedXZ > 2.0;
    const velDirX = hasVel ? playerVel.x / speedXZ : 0;
    const velDirZ = hasVel ? playerVel.z / speedXZ : 0;
    const velLeadBonus = hasVel ? Math.min(speedXZ * 8.0, 420.0) : 0;

    // 1. Unload loaded tiles beyond unload radius or center distance cap
    const unloadKeys = this.unloadKeysScratch;
    unloadKeys.length = 0;
    const unloadDistSq = unloadCenterDistMax * unloadCenterDistMax;

    const loadedList = this.loadedTileList;
    for (let i = 0; i < loadedList.length; i++) {
      const entry = loadedList[i];
      const cheb = Math.max(Math.abs(entry.tx - ptx), Math.abs(entry.tz - ptz));
      const dcx = entry.centerX - px;
      const dcz = entry.centerZ - pz;
      if (cheb > unloadRadius || dcx * dcx + dcz * dcz > unloadDistSq) {
        unloadKeys.push(entry.key);
      }
    }

    for (let i = 0; i < unloadKeys.length; i++) {
      this.unloadTile(unloadKeys[i]);
    }
    unloadKeys.length = 0;

    // 2. Abort in-flight fetches that have fallen outside unload range (e.g. landmark teleport)
    if (this.inFlight.size > 0) {
      this.inFlight.forEach((req, key) => {
        const cheb = Math.max(Math.abs(req.tx - ptx), Math.abs(req.tz - ptz));
        const dcx = req.tx * ts + halfTs - px;
        const dcz = req.tz * ts + halfTs - pz;
        if (cheb > unloadRadius || dcx * dcx + dcz * dcz > unloadDistSq) {
          unloadKeys.push(key);
        }
      });
      for (let i = 0; i < unloadKeys.length; i++) {
        const key = unloadKeys[i];
        const req = this.inFlight.get(key);
        if (req) {
          this.inFlight.delete(key);
          req.controller.abort();
        }
      }
      unloadKeys.length = 0;
    }

    // 3. Re-prioritize and prune pending-build queue, then build max `maxBuildsPerFrame` tiles
    if (this.pendingBuildList.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingBuildList.length; i++) {
        const item = this.pendingBuildList[i];
        const cheb = Math.max(Math.abs(item.tx - ptx), Math.abs(item.tz - ptz));
        const dcx = item.centerX - px;
        const dcz = item.centerZ - pz;
        const distSq = dcx * dcx + dcz * dcz;

        if (
          this.loadedTiles.has(item.key) ||
          cheb > unloadRadius ||
          distSq > unloadDistSq
        ) {
          this.pendingBuildMap.delete(item.key);
          continue;
        }

        const dist = Math.sqrt(distSq);
        if (item.tx === ptx && item.tz === ptz) {
          item.priority = -1e6;
        } else if (hasVel && dist > 1e-3) {
          const align = (dcx * velDirX + dcz * velDirZ) / dist;
          item.priority = dist - align * velLeadBonus;
        } else {
          item.priority = dist;
        }

        this.pendingBuildList[writeIdx++] = item;
      }
      this.pendingBuildList.length = writeIdx;

      if (writeIdx > 1) {
        this.pendingBuildList.sort(comparePendingBuildAsc);
      }

      const buildsThisFrame = Math.min(this.maxBuildsPerFrame, this.pendingBuildList.length);
      for (let b = 0; b < buildsThisFrame; b++) {
        const next = this.pendingBuildList.shift();
        if (!next) break;
        this.pendingBuildMap.delete(next.key);
        this.finalizeAndMountTile(next.key, next.tile);
      }
    }

    // 4. Identify missing valid tiles within `loadRadius` and kick off prioritized fetches
    const availableSlots = MAX_CONCURRENT_FETCHES - this.inFlight.size;
    if (availableSlots <= 0) return;

    const nowMs = performance.now();
    const candidates = this.fetchCandidatesScratch;
    candidates.length = 0;
    const loadEdgeSq = loadEdgeDistMax * loadEdgeDistMax;
    let poolIdx = 0;

    for (let dz = -loadRadius; dz <= loadRadius; dz++) {
      const tz = ptz + dz;
      const minZ = tz * ts;
      const maxZ = minZ + ts;
      const edgeDz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;

      for (let dx = -loadRadius; dx <= loadRadius; dx++) {
        const tx = ptx + dx;
        const minX = tx * ts;
        const maxX = minX + ts;
        const edgeDx = px < minX ? minX - px : px > maxX ? px - maxX : 0;

        if (edgeDx * edgeDx + edgeDz * edgeDz > loadEdgeSq) continue;

        const key = tileKey(tx, tz);
        if (!this.validTileKeys.has(key)) continue;
        if (this.loadedTiles.has(key)) continue;
        if (this.inFlight.has(key)) continue;
        if (this.pendingBuildMap.has(key)) continue;

        const retryAt = this.failedRetryAt.get(key);
        if (retryAt !== undefined && nowMs < retryAt) continue;

        const dcx = minX + halfTs - px;
        const dcz = minZ + halfTs - pz;
        const dist = Math.hypot(dcx, dcz);

        let priority: number;
        if (dx === 0 && dz === 0) {
          priority = -1e6;
        } else if (hasVel && dist > 1e-3) {
          const align = (dcx * velDirX + dcz * velDirZ) / dist;
          priority = dist - align * velLeadBonus;
        } else {
          priority = dist;
        }

        let cand: FetchCandidate;
        if (poolIdx < this.fetchCandidatePool.length) {
          cand = this.fetchCandidatePool[poolIdx++];
          cand.key = key;
          cand.tx = tx;
          cand.tz = tz;
          cand.priority = priority;
        } else {
          cand = { key, tx, tz, priority };
        }
        candidates.push(cand);
      }
    }

    if (candidates.length === 0) return;
    if (candidates.length > 1) {
      candidates.sort(compareFetchCandidateAsc);
    }

    const toStart = Math.min(availableSlots, candidates.length);
    for (let i = 0; i < toStart; i++) {
      const c = candidates[i];
      this.startTileFetch(c.key, c.tx, c.tz);
    }
    candidates.length = 0;
  }

  getLoadedTileCount(): number {
    return this.loadedTiles.size;
  }

  getLoadedStreets(): StreetRecord[] {
    if (this.streetsDirty) {
      const streets: StreetRecord[] = [];
      this.loadedTiles.forEach((entry) => {
        const list = entry.tile.streets;
        for (let i = 0; i < list.length; i++) {
          streets.push(list[i]);
        }
      });
      this.streetsCache = streets;
      this.streetsDirty = false;
    }
    return this.streetsCache;
  }

  // -------------------------------------------------------------------------
  // SpatialWorldQuery Implementation
  // -------------------------------------------------------------------------

  getGroundHeight(x: number, z: number): number {
    return this.terrain.getHeight(x, z);
  }

  isOverWater(x: number, z: number): boolean {
    return this.terrain.isOverWater(x, z);
  }

  /**
   * Zero-allocation spatial query returning all building & external colliders
   * whose AABB intersects the horizontal circle (x, z, radius).
   */
  queryBuildingsNear(x: number, z: number, radius: number, out: BuildingCollider[]): number {
    if (radius <= 0) {
      out.length = 0;
      return 0;
    }

    const rSq = radius * radius;
    const minGx = Math.floor((x - radius) * INV_COLLIDER_CELL_SIZE);
    const maxGx = Math.floor((x + radius) * INV_COLLIDER_CELL_SIZE);
    const minGz = Math.floor((z - radius) * INV_COLLIDER_CELL_SIZE);
    const maxGz = Math.floor((z + radius) * INV_COLLIDER_CELL_SIZE);

    const stamp = this.nextQueryStamp();
    let count = 0;

    for (let gz = minGz; gz <= maxGz; gz++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const bucket = this.cellGrid.get(cellKey(gx, gz));
        if (!bucket) continue;

        for (let i = 0; i < bucket.length; i++) {
          const ic = bucket[i];
          if (ic.lastStamp === stamp) continue;
          ic.lastStamp = stamp;

          const c = ic.collider;
          // Exact circle-vs-AABB squared distance check
          const dx = x < c.minX ? c.minX - x : x > c.maxX ? x - c.maxX : 0;
          const dz = z < c.minZ ? c.minZ - z : z > c.maxZ ? z - c.maxZ : 0;
          if (dx * dx + dz * dz <= rSq) {
            out[count++] = c;
          }
        }
      }
    }

    out.length = count;
    return count;
  }

  /**
   * High-speed 3D world raycast against:
   *  1. Exact 2D polygon building walls (with Y bounds check & front-face normals)
   *  2. Exact flat building rooftops (ray-plane + point-in-polygon)
   *  3. Registered external landmark & bridge colliders (including elevated bridge undersides)
   *  4. Exact draped ground terrain & water surface (`buildingId = -1`)
   *
   * Accelerated via 2D Amanatides & Woo DDA across the 64m spatial hash with early-out.
   * Zero-GC: returns a reused internal scratch hit object (copy values before the next raycast).
   */
  raycastWorld(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): WorldRaycastHit | null {
    if (maxDist <= 0) return null;

    const dirLen = Math.hypot(dir.x, dir.y, dir.z);
    if (dirLen < 1e-8) return null;

    const invLen = 1 / dirLen;
    const dx = dir.x * invLen;
    const dy = dir.y * invLen;
    const dz = dir.z * invLen;

    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;

    const hasHoriz = Math.abs(dx) > 1e-9 || Math.abs(dz) > 1e-9;

    this.rcOx = ox;
    this.rcOy = oy;
    this.rcOz = oz;
    this.rcDx = dx;
    this.rcDy = dy;
    this.rcDz = dz;
    this.rcHasHoriz = hasHoriz;
    this.rcStamp = this.nextQueryStamp();
    this.rcBestDist = maxDist;
    this.rcHitFound = false;
    this.rcHitNx = 0;
    this.rcHitNy = 1;
    this.rcHitNz = 0;
    this.rcHitBuildingId = -1;

    // Traverse 64m cells via 2D Amanatides & Woo DDA in strictly increasing t order
    let gx = Math.floor(ox * INV_COLLIDER_CELL_SIZE);
    let gz = Math.floor(oz * INV_COLLIDER_CELL_SIZE);

    if (!hasHoriz) {
      // Purely vertical ray: only one 64m cell can be intersected
      this.testRaycastCell(gx, gz);
    } else {
      const stepX = dx > 1e-9 ? 1 : dx < -1e-9 ? -1 : 0;
      const stepZ = dz > 1e-9 ? 1 : dz < -1e-9 ? -1 : 0;

      const tDeltaX = stepX !== 0 ? Math.abs(COLLIDER_CELL_SIZE / dx) : Infinity;
      const tDeltaZ = stepZ !== 0 ? Math.abs(COLLIDER_CELL_SIZE / dz) : Infinity;

      let tMaxX =
        stepX > 0
          ? ((gx + 1) * COLLIDER_CELL_SIZE - ox) / dx
          : stepX < 0
            ? (gx * COLLIDER_CELL_SIZE - ox) / dx
            : Infinity;

      let tMaxZ =
        stepZ > 0
          ? ((gz + 1) * COLLIDER_CELL_SIZE - oz) / dz
          : stepZ < 0
            ? (gz * COLLIDER_CELL_SIZE - oz) / dz
            : Infinity;

      let tCell = 0;
      const maxSteps = Math.ceil(maxDist * INV_COLLIDER_CELL_SIZE) * 2 + 10;

      for (let step = 0; step < maxSteps && tCell <= this.rcBestDist; step++) {
        this.testRaycastCell(gx, gz);

        if (tMaxX < tMaxZ) {
          tCell = tMaxX;
          gx += stepX;
          tMaxX += tDeltaX;
        } else if (tMaxZ < tMaxX) {
          tCell = tMaxZ;
          gz += stepZ;
          tMaxZ += tDeltaZ;
        } else {
          if (!Number.isFinite(tMaxX)) break;
          // Exact cell corner crossing: test both adjacent edge cells before diagonal step
          tCell = tMaxX;
          if (tCell <= this.rcBestDist) {
            this.testRaycastCell(gx + stepX, gz);
            this.testRaycastCell(gx, gz + stepZ);
          }
          gx += stepX;
          gz += stepZ;
          tMaxX += tDeltaX;
          tMaxZ += tDeltaZ;
        }
      }
    }

    // 5. Ground Terrain & Water Surface Raycast (buildingId = -1)
    const terrainT = this.raycastTerrain(ox, oy, oz, dx, dy, dz, this.rcBestDist);
    if (terrainT !== null && terrainT < this.rcBestDist) {
      this.rcBestDist = terrainT;
      this.rcHitFound = true;
      this.rcHitBuildingId = -1;

      const hx = ox + dx * terrainT;
      const hz = oz + dz * terrainT;
      if (this.terrain.isOverWater(hx, hz)) {
        this.rcHitNx = 0;
        this.rcHitNy = 1;
        this.rcHitNz = 0;
      } else {
        // Smooth central-difference surface normal from exact LiDAR terrain heightmap
        const eps = 2.0;
        const hL = this.terrain.getHeight(hx - eps, hz);
        const hR = this.terrain.getHeight(hx + eps, hz);
        const hD = this.terrain.getHeight(hx, hz - eps);
        const hU = this.terrain.getHeight(hx, hz + eps);
        const dHx = (hR - hL) / (2 * eps);
        const dHz = (hU - hD) / (2 * eps);
        const nLen = Math.hypot(-dHx, 1.0, -dHz);
        this.rcHitNx = -dHx / nLen;
        this.rcHitNy = 1.0 / nLen;
        this.rcHitNz = -dHz / nLen;
      }
    }

    if (!this.rcHitFound) return null;

    const dist = this.rcBestDist;
    const hit = this.rcHitScratch;
    hit.point.set(ox + dx * dist, oy + dy * dist, oz + dz * dist);
    hit.normal.set(this.rcHitNx, this.rcHitNy, this.rcHitNz);
    hit.distance = dist;
    hit.buildingId = this.rcHitBuildingId;
    return hit;
  }

  /**
   * Returns nearby forward-facing point-launch perches (rooftop corners, spires,
   * water towers, avenue lamps, and landmark/bridge targets) sorted by aim desirability.
   * Zero-GC: reuses pre-allocated internal candidate pool and result array.
   */
  getPointLaunchCandidates(
    origin: THREE.Vector3,
    forward: THREE.Vector3,
    maxDist: number
  ): PointLaunchSpot[] {
    const result = this.pointResultScratch;
    result.length = 0;
    if (maxDist <= 4.0) return result;

    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;

    const fLen = Math.hypot(forward.x, forward.y, forward.z);
    const hasForward = fLen > 1e-5;
    const fx = hasForward ? forward.x / fLen : 0;
    const fy = hasForward ? forward.y / fLen : 0;
    const fz = hasForward ? forward.z / fLen : -1;

    const maxDistSq = maxDist * maxDist;

    this.pcOx = ox;
    this.pcOy = oy;
    this.pcOz = oz;
    this.pcFx = fx;
    this.pcFy = fy;
    this.pcFz = fz;
    this.pcHasForward = hasForward;
    this.pcMaxDist = maxDist;
    this.pcMaxDistSq = maxDistSq;
    this.pcCount = 0;

    // 1. Tile-streamed perches with fast tile-AABB distance culling
    const tiles = this.loadedTileList;
    for (let t = 0; t < tiles.length; t++) {
      const entry = tiles[t];
      const ex = ox < entry.minX ? entry.minX - ox : ox > entry.maxX ? ox - entry.maxX : 0;
      const ez = oz < entry.minZ ? entry.minZ - oz : oz > entry.maxZ ? oz - entry.maxZ : 0;
      if (ex * ex + ez * ez > maxDistSq) continue;

      const spots = entry.built.pointLaunchSpots;
      for (let i = 0; i < spots.length; i++) {
        this.considerPointLaunchSpot(spots[i]);
      }
    }

    // 2. Registered external landmark & bridge perches
    const extSpots = this.externalPointSpots;
    for (let i = 0; i < extSpots.length; i++) {
      this.considerPointLaunchSpot(extSpots[i]);
    }

    const count = this.pcCount;
    if (count === 0) return result;

    const scored = this.pointCandidateScratch;
    scored.length = count;
    if (count > 1) {
      scored.sort(comparePointCandidateDesc);
    }

    const limit = count < MAX_POINT_LAUNCH_CANDIDATES ? count : MAX_POINT_LAUNCH_CANDIDATES;
    for (let i = 0; i < limit; i++) {
      result[i] = scored[i].spot!;
    }
    result.length = limit;

    // Clear spot references in temporary scored pool so unloaded tiles never linger
    for (let i = 0; i < count; i++) {
      scored[i].spot = null;
    }
    scored.length = 0;

    return result;
  }

  /**
   * Returns the authentic NYC neighborhood / waterway name for any world (x, z)
   * covering all 20+ real Manhattan neighborhoods by exact WGS84 lat/lon bounds.
   */
  getDistrictName(x: number, z: number): string {
    const [lat, lon] = xzToLatLon(x, z);

    // 1. Waterways (fast O(1) coastline check via TerrainAndCoast)
    if (this.terrain.isOverWater(x, z)) {
      if (lat < 40.703) return 'New York Harbor';
      const spineLon = manhattanSpineLonAtLat(lat);
      if (lon < spineLon) return 'Hudson River';
      if (lat > 40.800) return 'Harlem River';
      return 'East River';
    }

    // 2. Statue of Liberty / Ellis Island in New York Harbor
    if (lat >= 40.684 && lat <= 40.704 && lon >= -74.052 && lon <= -74.034) {
      return 'New York Harbor';
    }

    // 3. Manhattan's river & harbor islands (Roosevelt, Governors, Randalls)
    for (let i = 0; i < MANHATTAN_ISLANDS.length; i++) {
      const isl = MANHATTAN_ISLANDS[i];
      if (
        lat >= isl.minLat &&
        lat <= isl.maxLat &&
        lon >= isl.minLon &&
        lon <= isl.maxLon &&
        pointInRing2D(lat, lon, isl.ring)
      ) {
        return isl.name;
      }
    }

    // 4. All 24 exact WGS84 Manhattan neighborhood polygons
    for (let i = 0; i < MANHATTAN_NEIGHBORHOODS.length; i++) {
      const nb = MANHATTAN_NEIGHBORHOODS[i];
      if (
        lat >= nb.minLat &&
        lat <= nb.maxLat &&
        lon >= nb.minLon &&
        lon <= nb.maxLon &&
        pointInRing2D(lat, lon, nb.ring)
      ) {
        return nb.name;
      }
    }

    // 5. Outer NYC Boroughs & New Jersey shoreline
    if (lat < 40.652 && lon < -74.055) return 'Staten Island';
    const spineLon = manhattanSpineLonAtLat(lat);
    if (lon < spineLon - 0.016) return 'New Jersey';
    if (lat > 40.805 && lon > spineLon + 0.014) return 'The Bronx';
    if (lon > spineLon + 0.018) {
      return lat < 40.735 ? 'Brooklyn' : 'Queens';
    }

    // 6. Seam fallback on Manhattan island shoreline -> nearest neighborhood centroid
    let bestName = 'Manhattan';
    let bestD2 = Infinity;
    for (let i = 0; i < MANHATTAN_NEIGHBORHOODS.length; i++) {
      const nb = MANHATTAN_NEIGHBORHOODS[i];
      const dLat = lat - nb.centerLat;
      const dLon = (lon - nb.centerLon) * 0.76;
      const d2 = dLat * dLat + dLon * dLon;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestName = nb.name;
      }
    }
    return bestName;
  }

  /**
   * Cleanly aborts all in-flight fetches, disposes every loaded tile's GPU buffers,
   * clears spatial indices, and detaches the tile root group from the scene.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Abort all pending HTTP requests
    this.inFlight.forEach((req) => req.controller.abort());
    this.inFlight.clear();

    // Drop pending decoded tiles
    this.pendingBuildMap.clear();
    this.pendingBuildList.length = 0;
    this.failedRetryAt.clear();

    // Unload and dispose all mounted tiles
    const keys = Array.from(this.loadedTiles.keys());
    for (let i = 0; i < keys.length; i++) {
      this.unloadTile(keys[i]);
    }
    this.loadedTiles.clear();
    this.loadedTileList.length = 0;

    // Clear spatial acceleration grid, external data & scratch pools
    this.cellGrid.clear();
    this.externalColliders.length = 0;
    this.externalColliderById.clear();
    this.externalPointSpots.length = 0;
    for (let i = 0; i < this.pointCandidatePool.length; i++) {
      this.pointCandidatePool[i].spot = null;
    }
    this.pointCandidateScratch.length = 0;
    this.pointResultScratch.length = 0;
    this.validTileKeys.clear();
    this.streetsCache = [];
    this.streetsDirty = false;
    this.manifest = null;

    if (this.tilesRoot.parent) {
      this.tilesRoot.parent.remove(this.tilesRoot);
    }
  }

  // -------------------------------------------------------------------------
  // Private Streaming & Spatial Index Internals
  // -------------------------------------------------------------------------

  private startTileFetch(key: string, tx: number, tz: number): void {
    const controller = new AbortController();
    const req: InFlightFetch = { key, tx, tz, controller };
    this.inFlight.set(key, req);

    const url = `${this.baseUrl}/tiles/t_${key}.bin`;

    fetch(url, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} for ${url}`);
        }
        return res.arrayBuffer();
      })
      .then((buffer) => {
        // Ignore if disposed or cancelled mid-flight
        if (this.disposed || this.inFlight.get(key) !== req) return;
        this.inFlight.delete(key);
        this.failedRetryAt.delete(key);

        if (this.loadedTiles.has(key) || this.pendingBuildMap.has(key)) return;

        const tile = decodeTileBinary(buffer);
        const ts = this.tileSize;
        const entry: PendingBuildEntry = {
          key,
          tx,
          tz,
          centerX: tx * ts + ts * 0.5,
          centerZ: tz * ts + ts * 0.5,
          tile,
          priority: 0,
        };
        this.pendingBuildMap.set(key, entry);
        this.pendingBuildList.push(entry);
      })
      .catch((err: unknown) => {
        if (this.inFlight.get(key) === req) {
          this.inFlight.delete(key);
        }
        // Intentional AbortError when player teleports/leaves range is silent
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!this.disposed) {
          this.failedRetryAt.set(key, performance.now() + FETCH_RETRY_BACKOFF_MS);
        }
      });
  }

  private finalizeAndMountTile(key: string, tile: TileData): void {
    if (this.disposed || this.loadedTiles.has(key)) return;

    const built = buildTileGeometry(tile, this.mats, this.boundGetGroundHeight);
    this.applyTileShadowPolicy(built.group);
    this.tilesRoot.add(built.group);

    const indexedColliders: IndexedCollider[] = [];
    for (let i = 0; i < built.colliders.length; i++) {
      const ic = buildIndexedCollider(built.colliders[i], false);
      if (!ic) continue;
      indexedColliders.push(ic);
      this.insertColliderIntoGrid(ic);
    }

    const ts = this.tileSize;
    const minX = tile.tx * ts;
    const minZ = tile.tz * ts;
    const entry: LoadedTileEntry = {
      key,
      tx: tile.tx,
      tz: tile.tz,
      centerX: minX + ts * 0.5,
      centerZ: minZ + ts * 0.5,
      minX,
      maxX: minX + ts,
      minZ,
      maxZ: minZ + ts,
      tile,
      built,
      indexedColliders,
    };

    this.loadedTiles.set(key, entry);
    this.loadedTileList.push(entry);
    this.streetsDirty = true;
    this.callbacks.onTileLoaded?.(key, tile, built);
  }

  /**
   * Cuts directional shadow-pass vertex cost by ensuring road ribbons, markings,
   * parks, and high-poly rooftop spires never cast shadows (only main building
   * shafts, podium bases, and roof caps cast shadows).
   */
  private applyTileShadowPolicy(group: THREE.Group): void {
    group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const name = obj.name.toLowerCase();
      if (
        name.startsWith('streets_') ||
        name.startsWith('parks_') ||
        name.includes('spire') ||
        name.includes('road') ||
        name.includes('park') ||
        name.includes('marking')
      ) {
        obj.castShadow = false;
      }
    });
  }

  private unloadTile(key: string): void {
    const entry = this.loadedTiles.get(key);
    if (!entry) return;

    this.loadedTiles.delete(key);
    const listIdx = this.loadedTileList.indexOf(entry);
    if (listIdx !== -1) {
      const last = this.loadedTileList.length - 1;
      if (listIdx !== last) {
        this.loadedTileList[listIdx] = this.loadedTileList[last];
      }
      this.loadedTileList.length = last;
    }
    this.pointResultScratch.length = 0;

    for (let i = 0; i < entry.indexedColliders.length; i++) {
      this.removeColliderFromGrid(entry.indexedColliders[i]);
    }
    entry.indexedColliders.length = 0;

    if (entry.built.group.parent === this.tilesRoot) {
      this.tilesRoot.remove(entry.built.group);
    }
    entry.built.dispose();

    this.streetsDirty = true;
    this.callbacks.onTileUnloaded?.(key);
  }

  private insertColliderIntoGrid(ic: IndexedCollider): void {
    for (let gz = ic.minGz; gz <= ic.maxGz; gz++) {
      for (let gx = ic.minGx; gx <= ic.maxGx; gx++) {
        const k = cellKey(gx, gz);
        let bucket = this.cellGrid.get(k);
        if (!bucket) {
          bucket = [];
          this.cellGrid.set(k, bucket);
        }
        bucket.push(ic);
      }
    }
  }

  private removeColliderFromGrid(ic: IndexedCollider): void {
    for (let gz = ic.minGz; gz <= ic.maxGz; gz++) {
      for (let gx = ic.minGx; gx <= ic.maxGx; gx++) {
        const k = cellKey(gx, gz);
        const bucket = this.cellGrid.get(k);
        if (!bucket) continue;
        const idx = bucket.indexOf(ic);
        if (idx !== -1) {
          const last = bucket.length - 1;
          if (idx !== last) {
            bucket[idx] = bucket[last];
          }
          bucket.length = last;
          if (last === 0) {
            this.cellGrid.delete(k);
          }
        }
      }
    }
  }

  private nextQueryStamp(): number {
    this.queryStamp += 1;
    // Guard against 32-bit safe-int wraparound after billions of queries
    if (this.queryStamp >= 0x7fffffff) {
      this.queryStamp = 1;
      this.cellGrid.forEach((bucket) => {
        for (let i = 0; i < bucket.length; i++) {
          bucket[i].lastStamp = 0;
        }
      });
    }
    return this.queryStamp;
  }

  /**
   * Zero-GC private helper testing all colliders inside a single 64m spatial hash cell
   * against the active ray state stored in `this.rc*`.
   */
  private testRaycastCell(gx: number, gz: number): void {
    const bucket = this.cellGrid.get(cellKey(gx, gz));
    if (!bucket) return;

    const stamp = this.rcStamp;
    const ox = this.rcOx;
    const oy = this.rcOy;
    const oz = this.rcOz;
    const dx = this.rcDx;
    const dy = this.rcDy;
    const dz = this.rcDz;
    const hasHoriz = this.rcHasHoriz;
    let bestDist = this.rcBestDist;

    for (let i = 0; i < bucket.length; i++) {
      const ic = bucket[i];
      if (ic.lastStamp === stamp) continue;
      ic.lastStamp = stamp;

      const c = ic.collider;
      const wallMinY = ic.wallMinY;

      // 1. Fast 3D AABB slab rejection against current bestDist
      let tMin = 0;
      let tMax = bestDist;

      if (Math.abs(dx) < 1e-9) {
        if (ox < c.minX || ox > c.maxX) continue;
      } else {
        const invX = 1 / dx;
        let t1 = (c.minX - ox) * invX;
        let t2 = (c.maxX - ox) * invX;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) continue;
      }

      if (Math.abs(dz) < 1e-9) {
        if (oz < c.minZ || oz > c.maxZ) continue;
      } else {
        const invZ = 1 / dz;
        let t1 = (c.minZ - oz) * invZ;
        let t2 = (c.maxZ - oz) * invZ;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) continue;
      }

      if (Math.abs(dy) < 1e-9) {
        if (oy < wallMinY || oy > c.topY) continue;
      } else {
        const invY = 1 / dy;
        let t1 = (wallMinY - oy) * invY;
        let t2 = (c.topY - oy) * invY;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) continue;
      }

      const ring = ic.ring;

      // 2. Flat Rooftop test (ray descending onto roof plane y = c.topY)
      if (dy < -1e-7 && oy >= c.topY - 1e-3) {
        const rawRoofT = (c.topY - oy) / dy;
        const tRoof = rawRoofT < 0 && rawRoofT > -1e-2 ? 0 : rawRoofT;
        if (tRoof >= 0 && tRoof < bestDist) {
          const hx = ox + dx * tRoof;
          const hz = oz + dz * tRoof;
          if (
            hx >= c.minX &&
            hx <= c.maxX &&
            hz >= c.minZ &&
            hz <= c.maxZ &&
            pointInRing2D(hx, hz, ring)
          ) {
            bestDist = tRoof;
            this.rcBestDist = tRoof;
            this.rcHitFound = true;
            this.rcHitNx = 0;
            this.rcHitNy = 1;
            this.rcHitNz = 0;
            this.rcHitBuildingId = c.id;
          }
        }
      }

      // 3. Elevated underside test for external structures (e.g. swinging beneath bridge decks)
      if (ic.isExternal && dy > 1e-7 && oy <= c.groundY + 1e-3) {
        const rawBotT = (c.groundY - oy) / dy;
        const tBot = rawBotT < 0 && rawBotT > -1e-2 ? 0 : rawBotT;
        if (tBot >= 0 && tBot < bestDist) {
          const hx = ox + dx * tBot;
          const hz = oz + dz * tBot;
          if (
            hx >= c.minX &&
            hx <= c.maxX &&
            hz >= c.minZ &&
            hz <= c.maxZ &&
            pointInRing2D(hx, hz, ring)
          ) {
            bestDist = tBot;
            this.rcBestDist = tBot;
            this.rcHitFound = true;
            this.rcHitNx = 0;
            this.rcHitNy = -1;
            this.rcHitNz = 0;
            this.rcHitBuildingId = c.id;
          }
        }
      }

      // 4. Exact 2D polygon vertical wall edges + Y height bounds check
      if (hasHoriz) {
        const n = ring.length >> 1;
        const normals = ic.edgeNormals;

        for (let e = 0; e < n; e++) {
          const nx = normals[e * 2];
          const nz = normals[e * 2 + 1];

          // Front-face cull: ray must enter wall from exterior side (dot < 0)
          if (dx * nx + dz * nz >= -1e-7) continue;

          const j = e + 1 < n ? e + 1 : 0;
          const ax = ring[e * 2];
          const az = ring[e * 2 + 1];
          const ex = ring[j * 2] - ax;
          const ez = ring[j * 2 + 1] - az;

          const denom = dx * ez - dz * ex;
          if (Math.abs(denom) < 1e-9) continue;

          const qpx = ax - ox;
          const qpz = az - oz;
          const t = (qpx * ez - qpz * ex) / denom;
          if (t < 0 || t >= bestDist) continue;

          const u = (qpx * dz - qpz * dx) / denom;
          if (u < -1e-5 || u > 1.00001) continue;

          const hy = oy + dy * t;
          if (hy < wallMinY || hy > c.topY + 1e-4) continue;

          bestDist = t;
          this.rcBestDist = t;
          this.rcHitFound = true;
          this.rcHitNx = nx;
          this.rcHitNy = 0;
          this.rcHitNz = nz;
          this.rcHitBuildingId = c.id;
        }
      }
    }
  }

  /**
   * Zero-GC private helper scoring a single candidate perch into the pre-allocated
   * `pointCandidatePool` / `pointCandidateScratch` buffers.
   */
  private considerPointLaunchSpot(spot: PointLaunchSpot): void {
    const dx = spot.position.x - this.pcOx;
    const dy = spot.position.y - this.pcOy;
    const dz = spot.position.z - this.pcOz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < 16.0 || dSq > this.pcMaxDistSq) return;

    const dist = Math.sqrt(dSq);
    let align = 1.0;
    if (this.pcHasForward) {
      align = (dx * this.pcFx + dy * this.pcFy + dz * this.pcFz) / dist;
      if (align < 0.22) return; // outside ~77° forward targeting cone
    }

    // Favor strong forward alignment, iconic spires/bridges/water-towers, and sweet-spot distance
    let kindBonus = 0;
    if (spot.kind === 'spire' || spot.kind === 'bridge') kindBonus = 0.14;
    else if (spot.kind === 'water-tower') kindBonus = 0.08;
    else if (spot.kind === 'rooftop-corner') kindBonus = 0.05;

    const distFactor = 1.0 - (dist / this.pcMaxDist) * 0.45;
    const score = align * 1.45 + distFactor * 0.45 + kindBonus;

    const idx = this.pcCount++;
    let entry: PointCandidateScored;
    if (idx < this.pointCandidatePool.length) {
      entry = this.pointCandidatePool[idx];
      entry.spot = spot;
      entry.score = score;
    } else {
      entry = { spot, score };
      this.pointCandidatePool.push(entry);
    }
    this.pointCandidateScratch[idx] = entry;
  }

  /**
   * Accurate, fast heightfield raymarch + 6-iteration bisection against draped
   * Manhattan terrain & water plane. Returns hit distance t in [0, maxT) or null.
   */
  private raycastTerrain(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxT: number
  ): number | null {
    if (maxT <= 0) return null;

    // Fast reject if ray stays strictly above all NYC terrain
    if (oy > MAX_TERRAIN_ELEVATION_M && dy >= 0) return null;

    // Exact O(1) analytic hit for vertical downward rays (altitude / foot probes)
    if (Math.abs(dx) < 1e-5 && Math.abs(dz) < 1e-5) {
      if (dy >= -1e-7) return null;
      const groundY = this.terrain.getHeight(ox, oz);
      if (oy <= groundY) return 0;
      const t = (groundY - oy) / dy;
      return t >= 0 && t < maxT ? t : null;
    }

    // Advance start distance to where the ray descends into the terrain elevation band
    let tStart = 0;
    if (oy > MAX_TERRAIN_ELEVATION_M) {
      // dy < 0 guaranteed by early reject above
      tStart = (MAX_TERRAIN_ELEVATION_M - oy) / dy;
      if (tStart >= maxT) return null;
    }

    let prevT = tStart;
    let prevY = oy + dy * prevT;
    let prevH = this.terrain.getHeight(ox + dx * prevT, oz + dz * prevT);
    let prevAbove = prevY - prevH;

    // If starting at or slightly beneath terrain while descending, resolve cleanly at tStart
    if (prevAbove <= 0) {
      return dy < 0 ? prevT : null;
    }

    let t = prevT;
    while (t < maxT) {
      // Adaptive step: fine near terrain/hills, wider high up, capped so steep hills never tunnel
      const step = Math.max(2.5, Math.min(t < 80 ? 5.0 : 10.0, prevAbove * 0.45));
      t = Math.min(maxT, t + step);

      const curY = oy + dy * t;
      const curH = this.terrain.getHeight(ox + dx * t, oz + dz * t);
      const curAbove = curY - curH;

      if (curAbove <= 0) {
        // Refine intersection via 6-step binary search (< 8cm accuracy)
        let lo = prevT;
        let hi = t;
        for (let iter = 0; iter < 6; iter++) {
          const mid = (lo + hi) * 0.5;
          const my = oy + dy * mid;
          const mh = this.terrain.getHeight(ox + dx * mid, oz + dz * mid);
          if (my - mh > 0) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const hitT = (lo + hi) * 0.5;
        return hitT < maxT ? hitT : null;
      }

      prevT = t;
      prevAbove = curAbove;
    }

    return null;
  }
}
