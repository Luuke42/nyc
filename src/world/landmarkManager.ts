/**
 * Film-Reference Landmark Loader, Dynamic PBR/Lighting Animator & Collider Registrar
 * for Super Hero New York (1:1 Manhattan).
 *
 * Responsibilities:
 *  - Priority-streams all 16 MANHATTAN_LANDMARKS GLBs via GLTFLoader (+ MeshoptDecoder),
 *    sorting by distance to initialPos so nearby Midtown/Downtown icons appear within
 *    milliseconds while remaining landmarks stream in parallel batches of 3.
 *  - Places each GLB at exact latLonToXZ(lm.lat, lm.lon) with terrain-grounded base Y
 *    (y = 0 for river bridges, terrain.getHeight(x, z) - 0.3 for Statue of Liberty on
 *    Liberty Island, terrain.getHeight(x, z) - 0.5 otherwise) and Manhattan grid rotationY.
 *  - Enables castShadow / receiveShadow, tunes glass/metal/stone envMapIntensity & wetness
 *    response dynamically, pulses red FAA aviation obstruction beacons at supertall spires
 *    and bridge towers, and scales landmark architectural floodlights & interior emissives
 *    cleanly with lighting.nightEmissive.
 *  - Registers accurate multi-tier BuildingCollider prisms (including bridge towers, roadways,
 *    and suspended catenary cable swing-anchors) plus high-altitude pointLaunchSpots into
 *    TileStreamManager so players can swing, wall-run, perch, and point-launch off every
 *    single Manhattan landmark from frame 0.
 */

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { BuildingCollider, LightingState, PointLaunchTarget } from '../types';
import { MANHATTAN_LANDMARKS, latLonToXZ, type LandmarkDef } from './worldCoords';
import type { TerrainAndCoast } from './terrainAndCoast';

// ---------------------------------------------------------------------------
// Public & Structural Contracts
// ---------------------------------------------------------------------------

export interface LandmarkPointLaunchSpot {
  position: THREE.Vector3;
  normal: THREE.Vector3;
  kind: PointLaunchTarget['kind'];
}

/**
 * Structural contract matching TileStreamManager.registerExternalColliders
 * regardless of whether the streamer accepts 1 or 2 parameters.
 */
export interface LandmarkColliderRegistrar {
  registerExternalColliders(
    colliders: BuildingCollider[],
    pointLaunchSpots: LandmarkPointLaunchSpot[]
  ): void;
}

// ---------------------------------------------------------------------------
// Internal Types
// ---------------------------------------------------------------------------

type MaterialSurfaceClass = 'glass' | 'metal' | 'masonry';
type EmissiveCategory = 'billboard' | 'hero-crown' | 'crown' | 'window' | 'torch';

interface TunedMaterialEntry {
  material: THREE.MeshStandardMaterial;
  surfaceClass: MaterialSurfaceClass;
  baseEnvMapIntensity: number;
  baseRoughness: number;
}

interface TunedEmissiveEntry {
  material: THREE.MeshStandardMaterial;
  category: EmissiveCategory;
  baseEmissiveIntensity: number;
  currentScale: number;
}

interface TunedBeaconMaterialEntry {
  material: THREE.MeshStandardMaterial;
  baseEmissiveIntensity: number;
  phase: number;
  speed: number;
}

interface ProceduralBeaconRig {
  lensMaterial: THREE.MeshBasicMaterial;
  haloMaterial: THREE.SpriteMaterial;
  haloSprite: THREE.Sprite;
  baseHaloScale: number;
  phase: number;
  speed: number;
}

interface LandmarkFloodlightRig {
  light: THREE.PointLight;
  baseIntensity: number;
  flickerSpeed: number;
  flickerAmount: number;
  phase: number;
}

interface LandmarkHaloRig {
  material: THREE.SpriteMaterial;
  sprite: THREE.Sprite;
  baseOpacity: number;
  baseScale: number;
  flickerSpeed: number;
  flickerAmount: number;
  phase: number;
  dayFloor: number;
}

interface LoadedLandmarkRecord {
  id: string;
  group: THREE.Group;
  x: number;
  z: number;
  shadowCasterMeshes: THREE.Mesh[];
  shadowsActive: boolean;
}

interface LandmarkPlacement {
  def: LandmarkDef;
  index: number;
  x: number;
  y: number;
  z: number;
  cosR: number;
  sinR: number;
}

interface BridgeGeometrySpec {
  totalLength: number;
  deckWidth: number;
  deckY: number;
  deckThickness: number;
  towerHeight: number;
  towerPositions: readonly number[];
  towerAlongLen: number;
  towerLegWidth: number;
  hasSuspensionCables: boolean;
  cableSaddleY: number;
  cableMidSagY: number;
  cableLateralOffset: number;
  isCantilever: boolean;
  spanAxis: 'x' | 'z';
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PARALLEL_BATCH_SIZE = 3;
const LANDMARK_COLLIDER_ID_BASE = 90_000_000;
const LANDMARK_COLLIDER_STRIDE = 200;
const DEFAULT_LANDMARK_DRAW_DISTANCE_M = 16000;
const LANDMARK_SHADOW_CAST_DISTANCE_M = 900;
const LANDMARK_SHADOW_CAST_DISTANCE_SQ =
  LANDMARK_SHADOW_CAST_DISTANCE_M * LANDMARK_SHADOW_CAST_DISTANCE_M;

// PS5 PBR Calibration Constants across all 16 Manhattan Landmarks
const HERO_GLASS_ENVMAP_INTENSITY = 1.85;
const CLASSIC_GLASS_ENVMAP_INTENSITY = 1.74;
const MIN_METALLIC_ROUGHNESS = 0.2;
const MAX_METALLIC_ENVMAP_INTENSITY = 1.28;

const HERO_REFLECTIVE_GLASS_LANDMARKS = new Set<string>([
  'one_wtc',
  'one_vanderbilt',
  'hudson_yards',
  'wtc_oculus',
]);

const HERO_NIGHT_CROWN_LANDMARKS = new Set<string>([
  'empire_state',
  'chrysler_building',
  'one_vanderbilt',
  'one_wtc',
  'statue_of_liberty',
  'wtc_oculus',
]);

// Bitflags matching spatialFormat.ts BuildingRecord.flags
const FLAG_SETBACK = 1;
const FLAG_SPIRE = 4;
const FLAG_NEON = 8;

// Bridges architectural specs (exact 1:1 match to GLB geometry & worldCoords.ts azimuths)
const BRIDGE_SPECS: Record<string, BridgeGeometrySpec> = {
  brooklyn_bridge: {
    totalLength: 1040,
    deckWidth: 26,
    deckY: 38,
    deckThickness: 3.6,
    towerHeight: 84.3,
    towerPositions: [-243, 243],
    towerAlongLen: 14.0,
    towerLegWidth: 6.2,
    hasSuspensionCables: true,
    cableSaddleY: 83.0,
    cableMidSagY: 43.0,
    cableLateralOffset: 12.6,
    isCantilever: false,
    spanAxis: 'x',
  },
  manhattan_bridge: {
    totalLength: 920,
    deckWidth: 36,
    deckY: 40,
    deckThickness: 4.5,
    towerHeight: 102.4,
    towerPositions: [-224, 224],
    towerAlongLen: 13.0,
    towerLegWidth: 7.0,
    hasSuspensionCables: true,
    cableSaddleY: 92.4,
    cableMidSagY: 49.4,
    cableLateralOffset: 14.5,
    isCantilever: false,
    spanAxis: 'x',
  },
  queensboro_bridge: {
    totalLength: 1120,
    deckWidth: 30,
    deckY: 41,
    deckThickness: 5.2,
    towerHeight: 107.0,
    towerPositions: [-360, -120, 120, 360],
    towerAlongLen: 12.0,
    towerLegWidth: 6.5,
    hasSuspensionCables: false,
    cableSaddleY: 88.5,
    cableMidSagY: 62.0,
    cableLateralOffset: 11.4,
    isCantilever: true,
    spanAxis: 'x',
  },
  gw_bridge: {
    totalLength: 1300,
    deckWidth: 36,
    deckY: 64,
    deckThickness: 9.6,
    towerHeight: 184.0,
    towerPositions: [-440, 440],
    towerAlongLen: 20.0,
    towerLegWidth: 9.5,
    hasSuspensionCables: true,
    cableSaddleY: 180.6,
    cableMidSagY: 74.0,
    cableLateralOffset: 16.6,
    isCantilever: false,
    spanAxis: 'x',
  },
};

// Reusable scratch objects (zero per-frame allocations)
const SCRATCH_BOX = new THREE.Box3();
const SCRATCH_SIZE = new THREE.Vector3();
const SCRATCH_VEC = new THREE.Vector3();
const SCRATCH_MAT4 = new THREE.Matrix4();

// ---------------------------------------------------------------------------
// Procedural Radial Glow Texture Synthesis (Shared across all landmarks)
// ---------------------------------------------------------------------------

function createRadialGlowTexture(
  coreRGBA: [number, number, number],
  midRGBA: [number, number, number],
  coreSharpness: number,
  haloFalloff: number
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const half = size * 0.5;

  for (let y = 0; y < size; y++) {
    const dy = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / half;
      const r2 = dx * dx + dy * dy;
      const r = Math.sqrt(r2);
      const idx = (y * size + x) * 4;

      if (r >= 1.0) {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
        continue;
      }

      const edgeFade = Math.max(0, 1 - r);
      const smoothEdge = edgeFade * edgeFade;
      const core = Math.exp(-r2 * coreSharpness);
      const halo = Math.exp(-r2 * haloFalloff) * 0.55;
      const intensity = Math.min(1, (core + halo) * smoothEdge);

      const mixCore = Math.min(1, core * 1.15);
      const cr = midRGBA[0] + (coreRGBA[0] - midRGBA[0]) * mixCore;
      const cg = midRGBA[1] + (coreRGBA[1] - midRGBA[1]) * mixCore;
      const cb = midRGBA[2] + (coreRGBA[2] - midRGBA[2]) * mixCore;

      data[idx] = Math.round(Math.min(255, cr * 255));
      data[idx + 1] = Math.round(Math.min(255, cg * 255));
      data[idx + 2] = Math.round(Math.min(255, cb * 255));
      data[idx + 3] = Math.round(Math.min(255, intensity * 255));
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Collider & Coordinate Transform Helpers
// ---------------------------------------------------------------------------

function localToWorldXZ(
  pl: LandmarkPlacement,
  lx: number,
  lz: number
): [number, number] {
  // Three.js rotation around +Y: x' = x*cos + z*sin, z' = -x*sin + z*cos
  const wx = pl.x + lx * pl.cosR + lz * pl.sinR;
  const wz = pl.z - lx * pl.sinR + lz * pl.cosR;
  return [wx, wz];
}

function localToWorldVec3(
  pl: LandmarkPlacement,
  lx: number,
  ly: number,
  lz: number
): THREE.Vector3 {
  const [wx, wz] = localToWorldXZ(pl, lx, lz);
  return new THREE.Vector3(wx, pl.y + ly, wz);
}

function localDirToWorldNormal(
  pl: LandmarkPlacement,
  nx: number,
  ny: number,
  nz: number
): THREE.Vector3 {
  const wx = nx * pl.cosR + nz * pl.sinR;
  const wz = -nx * pl.sinR + nz * pl.cosR;
  return new THREE.Vector3(wx, ny, wz).normalize();
}

/**
 * Ensures XZ polygon winding matches NYC spatialFormat.ts (signed area2 > 0)
 * so outward wall normals (dz, -dx) always face away from building interior.
 */
function createColliderFromLocalPolygon(
  id: number,
  pl: LandmarkPlacement,
  localPtsXZ: ReadonlyArray<readonly [number, number]>,
  y0Local: number,
  y1Local: number,
  flags: number
): BuildingCollider {
  const n = localPtsXZ.length;
  const worldPts: Array<[number, number]> = new Array(n);
  for (let i = 0; i < n; i++) {
    worldPts[i] = localToWorldXZ(pl, localPtsXZ[i][0], localPtsXZ[i][1]);
  }

  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const [x1, z1] = worldPts[i];
    const [x2, z2] = worldPts[(i + 1) % n];
    area2 += x1 * z2 - x2 * z1;
  }
  if (area2 < 0) {
    worldPts.reverse();
  }

  const ring = new Float32Array(n * 2);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumZ = 0;

  for (let i = 0; i < n; i++) {
    const wx = worldPts[i][0];
    const wz = worldPts[i][1];
    ring[i * 2] = wx;
    ring[i * 2 + 1] = wz;
    sumX += wx;
    sumZ += wz;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wz < minZ) minZ = wz;
    if (wz > maxZ) maxZ = wz;
  }

  const inv = n > 0 ? 1 / n : 0;
  return {
    id,
    minX,
    maxX,
    minZ,
    maxZ,
    groundY: pl.y + y0Local,
    topY: pl.y + y1Local,
    cx: sumX * inv,
    cz: sumZ * inv,
    ring,
    flags,
  };
}

function makeRectPts(
  cx: number,
  cz: number,
  widthX: number,
  depthZ: number,
  localYaw = 0
): Array<[number, number]> {
  const hw = widthX * 0.5;
  const hd = depthZ * 0.5;
  const corners: Array<[number, number]> = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  if (Math.abs(localYaw) < 1e-5) {
    return corners.map(([x, z]) => [cx + x, cz + z]);
  }
  const c = Math.cos(localYaw);
  const s = Math.sin(localYaw);
  return corners.map(([x, z]) => [cx + x * c + z * s, cz - x * s + z * c]);
}

function makeOctagonPts(
  cx: number,
  cz: number,
  rx: number,
  rz: number,
  localYaw = 0
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const cYaw = Math.cos(localYaw);
  const sYaw = Math.sin(localYaw);
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (Math.PI / 4);
    const lx = Math.cos(a) * rx;
    const lz = Math.sin(a) * rz;
    pts.push([cx + lx * cYaw + lz * sYaw, cz - lx * sYaw + lz * cYaw]);
  }
  return pts;
}

function makeParallelogramPts(
  cx: number,
  cz: number,
  hx: number,
  hz: number,
  shearX: number
): Array<[number, number]> {
  // Matches 30 Hudson Yards sheared parallelogram (Blender +Y -> Three.js -Z)
  return [
    [cx - hx - shearX * hz, cz + hz],
    [cx + hx - shearX * hz, cz + hz],
    [cx + hx + shearX * hz, cz - hz],
    [cx - hx + shearX * hz, cz - hz],
  ];
}

function makeOrientedSegmentPts(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfWidth: number
): Array<[number, number]> {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) {
    return makeRectPts(ax, az, halfWidth * 2, halfWidth * 2);
  }
  const nx = (-dz / len) * halfWidth;
  const nz = (dx / len) * halfWidth;
  return [
    [ax - nx, az - nz],
    [bx - nx, bz - nz],
    [bx + nx, bz + nz],
    [ax + nx, az + nz],
  ];
}

// ---------------------------------------------------------------------------
// Material Inspection & Classification
// ---------------------------------------------------------------------------

function isAviationBeaconMaterial(mat: THREE.MeshStandardMaterial): boolean {
  const name = (mat.name || '').toLowerCase();
  if (
    name.includes('tkts') ||
    name.includes('ruby') ||
    name.includes('billboard') ||
    name.includes('led_')
  ) {
    return false;
  }
  if (
    name.includes('aviation') ||
    name.includes('faa') ||
    name.includes('obstruction') ||
    name.includes('beacon_red') ||
    name.includes('warning_red')
  ) {
    return true;
  }
  const e = mat.emissive;
  return (
    mat.emissiveIntensity >= 1.5 &&
    e.r > 0.72 &&
    e.g < 0.22 &&
    e.b < 0.22
  );
}

function classifyEmissiveCategory(
  mat: THREE.MeshStandardMaterial,
  landmarkId: string
): EmissiveCategory | null {
  const hasEmissive =
    mat.emissiveMap !== null ||
    mat.emissive.r > 0.02 ||
    mat.emissive.g > 0.02 ||
    mat.emissive.b > 0.02;
  if (!hasEmissive || mat.emissiveIntensity <= 0.001) return null;

  const name = (mat.name || '').toLowerCase();
  if (
    name.includes('led') ||
    name.includes('billboard') ||
    name.includes('jumbotron') ||
    name.includes('tkts') ||
    name.includes('ruby') ||
    name.includes('crystalball') ||
    name.includes('nye_')
  ) {
    return 'billboard';
  }
  if (
    name.includes('flame') ||
    name.includes('torch') ||
    (landmarkId === 'statue_of_liberty' && name.includes('gold'))
  ) {
    return 'torch';
  }
  if (
    name.includes('crown') ||
    name.includes('sunburst') ||
    name.includes('beacon') ||
    name.includes('sign_') ||
    name.includes('edge_glow') ||
    name.includes('lantern') ||
    name.includes('flood') ||
    name.includes('uplight') ||
    name.includes('spire') ||
    name.includes('whitelit') ||
    name.includes('finial') ||
    name.includes('glow')
  ) {
    if (
      HERO_NIGHT_CROWN_LANDMARKS.has(landmarkId) &&
      !name.includes('ticketwindow')
    ) {
      return 'hero-crown';
    }
    return 'crown';
  }
  return 'window';
}

function classifySurfaceClass(mat: THREE.MeshStandardMaterial): MaterialSurfaceClass {
  const name = (mat.name || '').toLowerCase();
  if (
    mat.transparent ||
    name.includes('glass') ||
    name.includes('glazing') ||
    name.includes('window') ||
    name.includes('atrium') ||
    name.includes('prism') ||
    name.includes('skylight') ||
    name.includes('shimmerwater')
  ) {
    return 'glass';
  }
  if (
    mat.metalness >= 0.55 ||
    name.includes('steel') ||
    name.includes('stainless') ||
    name.includes('nirosta') ||
    name.includes('bronze') ||
    name.includes('copper') ||
    name.includes('metal') ||
    name.includes('aluminum') ||
    name.includes('chrome') ||
    name.includes('silver') ||
    name.includes('titanium') ||
    name.includes('iron') ||
    name.includes('brass') ||
    name.includes('nickel') ||
    name.includes('alloy') ||
    name.includes('cable')
  ) {
    return 'metal';
  }
  return 'masonry';
}

// ---------------------------------------------------------------------------
// LandmarkManager
// ---------------------------------------------------------------------------

export class LandmarkManager {
  readonly group: THREE.Group;

  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainAndCoast;
  private readonly streamer: LandmarkColliderRegistrar;
  private readonly loader: GLTFLoader;

  private readonly loadedRoots: Map<string, THREE.Group> = new Map();
  private readonly loadedLandmarks: LoadedLandmarkRecord[] = [];
  private readonly tunedMaterials: TunedMaterialEntry[] = [];
  private readonly emissiveMaterials: TunedEmissiveEntry[] = [];
  private readonly bakedBeaconMaterials: TunedBeaconMaterialEntry[] = [];
  private readonly proceduralBeacons: ProceduralBeaconRig[] = [];
  private readonly floodlights: LandmarkFloodlightRig[] = [];
  private readonly crownHalos: LandmarkHaloRig[] = [];

  // Shared procedural geometries & textures (minimized GPU memory & draw overhead)
  private readonly beaconLensGeom: THREE.SphereGeometry;
  private readonly beaconCollarGeom: THREE.CylinderGeometry;
  private readonly beaconCollarMat: THREE.MeshStandardMaterial;
  private readonly beaconHaloTex: THREE.CanvasTexture | null;
  private readonly crownHaloTex: THREE.CanvasTexture | null;

  private readonly ownedMaterials: Set<THREE.Material> = new Set();
  private readonly ownedGeometries: Set<THREE.BufferGeometry> = new Set();

  private loadedCount = 0;
  private collidersRegistered = false;
  private loadPromise: Promise<void> | null = null;
  private disposed = false;

  // Dynamic distance visibility & shadow-cast culling budget (Quest 3S vs PC)
  private maxDrawDistanceM = DEFAULT_LANDMARK_DRAW_DISTANCE_M;
  private hasLastPlayerPos = false;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;

  // Cached lighting scalars to avoid redundant material traversal when lighting is static
  private lastNightEmissive = -1;
  private lastWetness = -1;
  private lastSunIntensity = -1;

  constructor(
    scene: THREE.Scene,
    terrain: TerrainAndCoast,
    streamer: LandmarkColliderRegistrar
  ) {
    this.scene = scene;
    this.terrain = terrain;
    this.streamer = streamer;

    this.group = new THREE.Group();
    this.group.name = 'ManhattanLandmarks';
    this.scene.add(this.group);

    this.loader = new GLTFLoader();
    this.loader.setMeshoptDecoder(MeshoptDecoder);

    // High-segment smooth shared aviation beacon housing & glass dome (>= 24 radial segs)
    this.beaconLensGeom = new THREE.SphereGeometry(1, 24, 16);
    this.beaconCollarGeom = new THREE.CylinderGeometry(0.9, 1.15, 0.7, 24);
    this.beaconCollarMat = new THREE.MeshStandardMaterial({
      color: 0x262a31,
      roughness: 0.35,
      metalness: 0.85,
    });
    this.ownedGeometries.add(this.beaconLensGeom);
    this.ownedGeometries.add(this.beaconCollarGeom);
    this.ownedMaterials.add(this.beaconCollarMat);

    // Procedural radial glow textures for FAA aviation beacons and crown floodlight washes
    this.beaconHaloTex = createRadialGlowTexture(
      [1.0, 0.82, 0.72],
      [1.0, 0.08, 0.04],
      14.0,
      2.6
    );
    this.crownHaloTex = createRadialGlowTexture(
      [1.0, 0.98, 0.92],
      [1.0, 0.86, 0.62],
      4.5,
      1.7
    );
  }

  /**
   * Registers all 16 landmarks' exact BuildingCollider prisms and high-altitude
   * pointLaunchSpots immediately, then streams all 16 GLB landmarks sorted by
   * distance from initialPos in parallel batches of 3.
   */
  loadAllPriority(initialPos: THREE.Vector3): Promise<void> {
    if (this.loadPromise) {
      return this.loadPromise;
    }

    const placements = this.computePlacements();

    // Register colliders & point-launch spots immediately before async GLB fetches
    // so hero spawn perches, wall-running, and web-swinging work on frame 0.
    if (!this.collidersRegistered) {
      this.registerAllLandmarkColliders(placements);
      this.collidersRegistered = true;
    }

    // Sort landmarks nearest-first to initialPos so Empire State / Times Square / Chrysler
    // load within milliseconds, then stream the rest in parallel batches of 3.
    const sorted = placements.slice().sort((a, b) => {
      const dax = a.x - initialPos.x;
      const daz = a.z - initialPos.z;
      const dbx = b.x - initialPos.x;
      const dbz = b.z - initialPos.z;
      return dax * dax + daz * daz - (dbx * dbx + dbz * dbz);
    });

    this.loadPromise = this.streamBatches(sorted);
    return this.loadPromise;
  }

  getLoadedCount(): number {
    return this.loadedCount;
  }

  getTotalCount(): number {
    return MANHATTAN_LANDMARKS.length;
  }

  /**
   * Sets the maximum horizontal landmark visibility distance in meters
   * (e.g., 6500–7500m on Quest 3S Mobile VR, 16000–18000m on PC).
   * Immediately updates visibility of already-loaded landmarks if playerPos is known.
   */
  setDrawDistance(maxDistM: number): void {
    this.maxDrawDistanceM = Number.isFinite(maxDistM)
      ? Math.max(250, maxDistM)
      : DEFAULT_LANDMARK_DRAW_DISTANCE_M;
    if (this.hasLastPlayerPos) {
      this.applyDistanceCulling(this.lastPlayerX, this.lastPlayerZ);
    }
  }

  /**
   * Zero-allocation per-frame update:
   *  - Distance-culls landmarks beyond `maxDrawDistanceM` (`group.visible = false`)
   *    and enables `castShadow = true` ONLY on landmarks within 900m of `playerPos`.
   *  - Pulses red FAA aviation obstruction beacons (Empire State, One WTC, Chrysler, GW Bridge, etc.)
   *  - Dynamically tunes glass/metal/stone envMapIntensity & wet-weather roughness
   *  - Scales architectural night floodlights, window emissives, LEDs, and crown halos with lighting.nightEmissive
   */
  update(time: number, lighting: LightingState, playerPos?: THREE.Vector3): void {
    if (this.disposed) return;

    if (playerPos) {
      this.lastPlayerX = playerPos.x;
      this.lastPlayerZ = playerPos.z;
      this.hasLastPlayerPos = true;
      this.applyDistanceCulling(playerPos.x, playerPos.z);
    }

    const night = Math.max(0, Math.min(1, lighting.nightEmissive));
    const wetness = Math.max(0, Math.min(1, lighting.wetness));
    const sunInt = Math.max(0, lighting.sunIntensity);

    const lightingDirty =
      Math.abs(night - this.lastNightEmissive) > 1e-4 ||
      Math.abs(wetness - this.lastWetness) > 1e-4 ||
      Math.abs(sunInt - this.lastSunIntensity) > 1e-4;

    if (lightingDirty) {
      this.lastNightEmissive = night;
      this.lastWetness = wetness;
      this.lastSunIntensity = sunInt;

      // PS5 Dynamic PBR envMapIntensity & wetness calibration across glass, metal, and masonry
      const sunNorm = Math.min(1, sunInt / 3.4);
      const glassEnvScale = 0.84 + 0.22 * sunNorm + 0.18 * wetness;
      const metalEnvScale = 0.78 + 0.32 * sunNorm + 0.12 * wetness;
      const masonryEnvScale = 0.76 + 0.24 * sunNorm + 0.52 * wetness;
      const wetRoughFactor = 1.0 - wetness * 0.28;

      const tuned = this.tunedMaterials;
      for (let i = 0; i < tuned.length; i++) {
        const entry = tuned[i];
        const mat = entry.material;
        if (entry.surfaceClass === 'glass') {
          mat.envMapIntensity = entry.baseEnvMapIntensity * glassEnvScale;
        } else if (entry.surfaceClass === 'metal') {
          // Keep metallic architectural highlights crisp & gleaming without blowing out,
          // while strictly enforcing metallic roughness >= 0.20 across all presets
          mat.envMapIntensity = Math.min(
            MAX_METALLIC_ENVMAP_INTENSITY,
            entry.baseEnvMapIntensity * metalEnvScale
          );
          const minMetalRough = mat.roughnessMap
            ? Math.max(0.92, entry.baseRoughness * 0.92)
            : MIN_METALLIC_ROUGHNESS;
          mat.roughness = Math.max(minMetalRough, entry.baseRoughness * (1.0 - wetness * 0.08));
        } else {
          mat.envMapIntensity = entry.baseEnvMapIntensity * masonryEnvScale;
          mat.roughness = Math.max(0.2, entry.baseRoughness * wetRoughFactor);
        }
      }

      // PS5 Night Illumination Pass: smooth S-curve ramp for iconic NYC skyline crowns,
      // Statue of Liberty torch, Times Square LEDs, and lit interior office windows
      const nightEase = night * night * (3.0 - 2.0 * night);
      const emis = this.emissiveMaterials;
      for (let i = 0; i < emis.length; i++) {
        const entry = emis[i];
        let mult: number;
        switch (entry.category) {
          case 'billboard':
            // Times Square LEDs & TKTS glow brightly all day, supercharged at night
            mult = 0.85 + 0.65 * night;
            break;
          case 'torch':
            // Lady Liberty 24k gilded torch flame glows warmly day & radiantly at dusk/night
            mult = 0.62 + 2.15 * night;
            break;
          case 'hero-crown':
            // Iconic ESB spire/crown, Chrysler sunburst, One Vanderbilt golden lantern,
            // One WTC beacon, Liberty lantern & Oculus interior smoothly ignite with nightEmissive
            mult = 0.1 + 1.55 * nightEase;
            break;
          case 'crown':
            // Secondary architectural accent crowns & bridge necklace lights
            mult = 0.1 + 1.32 * nightEase;
            break;
          case 'window':
          default:
            // Lit interior skyscraper windows
            mult = 0.06 + 1.34 * night;
            break;
        }
        entry.currentScale = mult;
        entry.material.emissiveIntensity = entry.baseEmissiveIntensity * mult;
      }
    }

    // Subtle living organic flame shimmer on Statue of Liberty's 24k gilded torch emissive
    const torchShimmer =
      1.0 + Math.sin(time * 6.8) * 0.065 + Math.sin(time * 11.3 + 1.4) * 0.035;
    const emisAll = this.emissiveMaterials;
    for (let i = 0; i < emisAll.length; i++) {
      const entry = emisAll[i];
      if (entry.category === 'torch') {
        entry.material.emissiveIntensity =
          entry.baseEmissiveIntensity * entry.currentScale * torchShimmer;
      }
    }

    // Animate GLB-baked red FAA aviation obstruction materials (gentle realistic red pulse)
    const beaconNightBoost = 0.55 + 1.15 * night;
    const bakedBeacons = this.bakedBeaconMaterials;
    for (let i = 0; i < bakedBeacons.length; i++) {
      const b = bakedBeacons[i];
      const wave = 0.5 + 0.5 * Math.sin(time * b.speed + b.phase);
      // Shaped smooth FAA beacon pulse (soft glow floor + crisp luminous peak)
      const pulse = 0.18 + 0.82 * wave * wave;
      b.material.emissiveIntensity = b.baseEmissiveIntensity * pulse * beaconNightBoost;
    }

    // Animate procedural red aviation obstruction beacon domes & atmospheric radial halos
    const procBeacons = this.proceduralBeacons;
    const haloNightGain = 0.38 + 0.92 * night;
    for (let i = 0; i < procBeacons.length; i++) {
      const rig = procBeacons[i];
      const wave = 0.5 + 0.5 * Math.sin(time * rig.speed + rig.phase);
      const pulse = 0.16 + 0.84 * wave * wave;
      // Modulate lens brightness via color RGB (MeshBasicMaterial)
      rig.lensMaterial.color.setRGB(
        0.35 + 0.65 * pulse,
        0.03 + 0.08 * pulse * pulse,
        0.02 + 0.04 * pulse * pulse
      );
      rig.haloMaterial.opacity = Math.min(1, pulse * haloNightGain);
      const s = rig.baseHaloScale * (0.72 + 0.42 * pulse) * (0.8 + 0.35 * night);
      rig.haloSprite.scale.set(s, s, 1);
    }

    // Animate curated night landmark architectural floodlights (zero-shadow PointLights)
    // Smooth dusk-to-night S-curve prevents harsh washout at golden hour & dawn while illuminating
    // Empire State, Chrysler, One Vanderbilt, One WTC, Rockefeller, Times Square & Lady Liberty at night.
    const floodT = Math.max(0, Math.min(1, (night - 0.24) / 0.76));
    const floodGain = floodT * floodT * (3.0 - 2.0 * floodT);
    const lights = this.floodlights;
    for (let i = 0; i < lights.length; i++) {
      const fl = lights[i];
      const flicker =
        fl.flickerAmount > 0
          ? 1.0 + Math.sin(time * fl.flickerSpeed + fl.phase) * fl.flickerAmount
          : 1.0;
      const intensity = fl.baseIntensity * floodGain * flicker;
      fl.light.intensity = intensity;
      fl.light.visible = intensity > 0.05;
    }

    // Animate soft additive architectural crown glow halos (ESB, Chrysler, One Vanderbilt, One WTC, Torch, Oculus)
    const haloT = Math.max(0, Math.min(1, (night - 0.18) / 0.82));
    const haloNightCurve = haloT * haloT * (3.0 - 2.0 * haloT);
    const halos = this.crownHalos;
    for (let i = 0; i < halos.length; i++) {
      const h = halos[i];
      const flicker =
        h.flickerAmount > 0
          ? 1.0 + Math.sin(time * h.flickerSpeed + h.phase) * h.flickerAmount
          : 1.0;
      const effectiveGain = h.dayFloor + (1.0 - h.dayFloor) * haloNightCurve;
      const op = h.baseOpacity * effectiveGain * flicker;
      h.material.opacity = op;
      h.sprite.visible = op > 0.015;
      if (h.sprite.visible && h.flickerAmount > 0) {
        const s = h.baseScale * (0.94 + 0.12 * flicker);
        h.sprite.scale.set(s, s, 1);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const visitedGeoms = new Set<THREE.BufferGeometry>();
    const visitedMats = new Set<THREE.Material>();
    const visitedTextures = new Set<THREE.Texture>();

    const disposeMaterialAndTextures = (mat: THREE.Material): void => {
      if (visitedMats.has(mat)) return;
      visitedMats.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        const texList: Array<THREE.Texture | null> = [
          mat.map,
          mat.normalMap,
          mat.roughnessMap,
          mat.metalnessMap,
          mat.emissiveMap,
          mat.aoMap,
          mat.alphaMap,
          mat.bumpMap,
          mat.lightMap,
        ];
        for (const t of texList) {
          if (t && !visitedTextures.has(t)) {
            visitedTextures.add(t);
            t.dispose();
          }
        }
      } else if (mat instanceof THREE.SpriteMaterial && mat.map) {
        if (!visitedTextures.has(mat.map)) {
          visitedTextures.add(mat.map);
          mat.map.dispose();
        }
      }
      mat.dispose();
    };

    for (const root of this.loadedRoots.values()) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry && !visitedGeoms.has(obj.geometry)) {
            visitedGeoms.add(obj.geometry);
            obj.geometry.dispose();
          }
          if (Array.isArray(obj.material)) {
            for (const m of obj.material) disposeMaterialAndTextures(m);
          } else if (obj.material) {
            disposeMaterialAndTextures(obj.material);
          }
        } else if (obj instanceof THREE.Sprite) {
          disposeMaterialAndTextures(obj.material);
        }
      });
    }

    for (const g of this.ownedGeometries) {
      if (!visitedGeoms.has(g)) {
        visitedGeoms.add(g);
        g.dispose();
      }
    }
    for (const m of this.ownedMaterials) {
      disposeMaterialAndTextures(m);
    }
    if (this.beaconHaloTex && !visitedTextures.has(this.beaconHaloTex)) {
      visitedTextures.add(this.beaconHaloTex);
      this.beaconHaloTex.dispose();
    }
    if (this.crownHaloTex && !visitedTextures.has(this.crownHaloTex)) {
      visitedTextures.add(this.crownHaloTex);
      this.crownHaloTex.dispose();
    }

    this.group.clear();
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }

    this.loadedRoots.clear();
    this.loadedLandmarks.length = 0;
    this.tunedMaterials.length = 0;
    this.emissiveMaterials.length = 0;
    this.bakedBeaconMaterials.length = 0;
    this.proceduralBeacons.length = 0;
    this.floodlights.length = 0;
    this.crownHalos.length = 0;
    this.ownedGeometries.clear();
    this.ownedMaterials.clear();
  }

  // -------------------------------------------------------------------------
  // Priority Placement & Parallel Batch Streaming
  // -------------------------------------------------------------------------

  private computePlacements(): LandmarkPlacement[] {
    const out: LandmarkPlacement[] = new Array(MANHATTAN_LANDMARKS.length);
    for (let i = 0; i < MANHATTAN_LANDMARKS.length; i++) {
      const def = MANHATTAN_LANDMARKS[i];
      const [x, z] = latLonToXZ(def.lat, def.lon);
      let y: number;
      if (def.id.includes('bridge')) {
        y = 0;
      } else if (def.id === 'statue_of_liberty') {
        y = this.terrain.getHeight(x, z) - 0.3;
      } else {
        y = this.terrain.getHeight(x, z) - 0.5;
      }
      out[i] = {
        def,
        index: i,
        x,
        y,
        z,
        cosR: Math.cos(def.rotationY),
        sinR: Math.sin(def.rotationY),
      };
    }
    return out;
  }

  private async streamBatches(sorted: LandmarkPlacement[]): Promise<void> {
    for (let i = 0; i < sorted.length; i += PARALLEL_BATCH_SIZE) {
      if (this.disposed) return;
      const batch = sorted.slice(i, i + PARALLEL_BATCH_SIZE);
      await Promise.all(batch.map((pl) => this.loadSingleLandmark(pl)));
    }
  }

  private async loadSingleLandmark(pl: LandmarkPlacement): Promise<void> {
    if (this.disposed) return;
    let gltf: GLTF;
    try {
      gltf = await this.loader.loadAsync(pl.def.glbPath);
    } catch (err) {
      console.warn(
        `[LandmarkManager] Failed to load landmark "${pl.def.id}" (${pl.def.glbPath}):`,
        err
      );
      return;
    }

    if (this.disposed) {
      this.disposeDetachedGLTF(gltf);
      return;
    }

    const modelRoot = gltf.scene;
    modelRoot.name = `${pl.def.id}_glb`;

    // Prepare materials, shadows, anisotropy, and emissive/beacon tracking
    const shadowCasterMeshes = this.configureLandmarkMeshes(modelRoot, pl);

    // Measure actual local bounding box BEFORE attaching to the world-positioned container
    // so modelRoot.matrixWorld and all child mesh matrixWorlds stay strictly in local landmark space.
    modelRoot.updateMatrixWorld(true);
    SCRATCH_BOX.setFromObject(modelRoot);

    const container = new THREE.Group();
    container.name = `Landmark_${pl.def.id}`;
    container.position.set(pl.x, pl.y, pl.z);
    container.rotation.y = pl.def.rotationY;

    this.attachLandmarkLightingAndBeacons(container, modelRoot, pl, SCRATCH_BOX);
    container.add(modelRoot);

    const record: LoadedLandmarkRecord = {
      id: pl.def.id,
      group: container,
      x: pl.x,
      z: pl.z,
      shadowCasterMeshes,
      shadowsActive: true,
    };
    if (this.hasLastPlayerPos) {
      this.applyRecordDistanceCulling(
        record,
        this.lastPlayerX,
        this.lastPlayerZ,
        this.maxDrawDistanceM * this.maxDrawDistanceM
      );
    }

    // Force lighting re-sync on the next update() tick so newly streamed landmarks
    // immediately inherit the current time-of-day preset
    this.lastNightEmissive = -1;

    this.group.add(container);
    this.loadedRoots.set(pl.def.id, container);
    this.loadedLandmarks.push(record);
    this.loadedCount += 1;
  }

  private applyDistanceCulling(px: number, pz: number): void {
    const maxDistSq = this.maxDrawDistanceM * this.maxDrawDistanceM;
    const list = this.loadedLandmarks;
    for (let i = 0; i < list.length; i++) {
      this.applyRecordDistanceCulling(list[i], px, pz, maxDistSq);
    }
  }

  private applyRecordDistanceCulling(
    rec: LoadedLandmarkRecord,
    px: number,
    pz: number,
    maxDistSq: number
  ): void {
    const dx = rec.x - px;
    const dz = rec.z - pz;
    const distSq = dx * dx + dz * dz;

    const visible = distSq <= maxDistSq;
    if (rec.group.visible !== visible) {
      rec.group.visible = visible;
    }

    const shouldCastShadow = visible && distSq <= LANDMARK_SHADOW_CAST_DISTANCE_SQ;
    if (rec.shadowsActive !== shouldCastShadow) {
      rec.shadowsActive = shouldCastShadow;
      const casters = rec.shadowCasterMeshes;
      for (let m = 0; m < casters.length; m++) {
        casters[m].castShadow = shouldCastShadow;
      }
    }
  }

  private configureLandmarkMeshes(
    modelRoot: THREE.Group,
    pl: LandmarkPlacement
  ): THREE.Mesh[] {
    const seenMaterials = new Set<THREE.Material>();
    const shadowCasterMeshes: THREE.Mesh[] = [];

    modelRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      const matList = Array.isArray(obj.material) ? obj.material : [obj.material];
      let isThinTransparent = false;

      for (let i = 0; i < matList.length; i++) {
        const m = matList[i];
        if (!m) continue;
        if (m.transparent && m.opacity < 0.65) {
          isThinTransparent = true;
        }
        if (seenMaterials.has(m)) continue;
        seenMaterials.add(m);

        if (m instanceof THREE.MeshStandardMaterial) {
          this.tuneStandardMaterial(m, pl);
        }
      }

      // Opaque architectural structures cast & receive crisp shadows when within 900m;
      // thin glass balustrades receive only.
      const canCastShadow = !isThinTransparent;
      obj.castShadow = canCastShadow;
      obj.receiveShadow = true;
      obj.frustumCulled = true;
      if (canCastShadow) {
        shadowCasterMeshes.push(obj);
      }

      if (obj.geometry && !obj.geometry.boundingSphere) {
        obj.geometry.computeBoundingSphere();
      }
    });

    return shadowCasterMeshes;
  }

  private tuneStandardMaterial(
    mat: THREE.MeshStandardMaterial,
    pl: LandmarkPlacement
  ): void {
    // Enable crisp anisotropic texture filtering on steep skyscraper facades
    const maps: Array<THREE.Texture | null> = [
      mat.map,
      mat.normalMap,
      mat.roughnessMap,
      mat.emissiveMap,
    ];
    for (let i = 0; i < maps.length; i++) {
      const tex = maps[i];
      if (tex && tex.anisotropy < 4) {
        tex.anisotropy = 4;
      }
    }

    const surfaceClass = classifySurfaceClass(mat);
    const matName = (mat.name || '').toLowerCase();
    let baseEnvMapIntensity: number;
    if (surfaceClass === 'glass') {
      // PS5 Reflective Architectural Glass Calibration:
      // 1.85 envMapIntensity on One WTC, One Vanderbilt, 30 Hudson Yards & Oculus skylight
      // for crisp specular skyscraper reflections; 1.74 on classic landmark glazing.
      if (HERO_REFLECTIVE_GLASS_LANDMARKS.has(pl.def.id)) {
        baseEnvMapIntensity = HERO_GLASS_ENVMAP_INTENSITY;
      } else if (matName.includes('shimmerwater')) {
        baseEnvMapIntensity = 1.68;
      } else {
        baseEnvMapIntensity = CLASSIC_GLASS_ENVMAP_INTENSITY;
      }
      if (!mat.roughnessMap) {
        mat.roughness = Math.max(0.06, Math.min(0.24, mat.roughness));
      }
    } else if (surfaceClass === 'metal') {
      // PS5 Metallic Specular Calibration:
      // Guarantee effective roughness >= 0.20 at both material AND texel level (even with baked
      // roughnessMaps in rain) and cap envMapIntensity <= 1.28 so sun highlights gleam cleanly
      // across Chrysler Nirosta steel, One WTC stainless, Vessel copper & bridge cables without blowing out.
      const isBrushedCrownMetal =
        mat.metalness >= 0.72 ||
        matName.includes('stainless') ||
        matName.includes('chrome') ||
        matName.includes('nirosta') ||
        matName.includes('steel') ||
        matName.includes('aluminum') ||
        matName.includes('silver') ||
        matName.includes('copper') ||
        matName.includes('bronze') ||
        matName.includes('gold');
      if (mat.roughnessMap) {
        mat.roughness = isBrushedCrownMetal
          ? Math.max(1.16, mat.roughness)
          : Math.max(0.96, mat.roughness);
        // Shared zero-uniform GLSL roughness floor clamp (1 cached program variant across all metallic landmarks)
        mat.customProgramCacheKey = () => 'nyc-landmark-metal-rough-floor-v1';
        mat.onBeforeCompile = (shader) => {
          shader.fragmentShader = shader.fragmentShader.replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>\nroughnessFactor = max(roughnessFactor, 0.20);`
          );
        };
      } else {
        mat.roughness = Math.max(MIN_METALLIC_ROUGHNESS, mat.roughness);
      }
      baseEnvMapIntensity = isBrushedCrownMetal ? 1.02 : 0.96;
    } else {
      const isGlazedStone =
        matName.includes('glazed') ||
        matName.includes('marble') ||
        matName.includes('travertine') ||
        matName.includes('granite');
      baseEnvMapIntensity = isGlazedStone ? 0.76 : 0.62;
    }
    mat.envMapIntensity =
      surfaceClass === 'metal'
        ? Math.min(MAX_METALLIC_ENVMAP_INTENSITY, baseEnvMapIntensity)
        : baseEnvMapIntensity;

    this.tunedMaterials.push({
      material: mat,
      surfaceClass,
      baseEnvMapIntensity,
      baseRoughness: mat.roughness,
    });

    // Separate FAA red aviation obstruction beacons from general architectural emissives
    if (isAviationBeaconMaterial(mat)) {
      this.bakedBeaconMaterials.push({
        material: mat,
        baseEmissiveIntensity: Math.max(2.5, mat.emissiveIntensity),
        phase: pl.index * 1.17,
        speed: 2.25,
      });
      return;
    }

    const emissiveCat = classifyEmissiveCategory(mat, pl.def.id);
    if (emissiveCat !== null) {
      this.emissiveMaterials.push({
        material: mat,
        category: emissiveCat,
        baseEmissiveIntensity: mat.emissiveIntensity,
        currentScale: 1.0,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Procedural Aviation Obstruction Beacons & Night Landmark Floodlights
  // -------------------------------------------------------------------------

  private attachLandmarkLightingAndBeacons(
    container: THREE.Group,
    modelRoot: THREE.Group,
    pl: LandmarkPlacement,
    localBox: THREE.Box3
  ): void {
    const id = pl.def.id;
    const maxY = Number.isFinite(localBox.max.y) ? localBox.max.y : pl.def.heightM;

    switch (id) {
      case 'empire_state': {
        // Primary FAA red pulse beacon at exact 443.2m lightning rod tip
        this.addProceduralBeacon(container, 0, Math.max(443.1, maxY) + 0.15, 0, 0.55, 18, 0.0, 2.2);
        // 4 mid-spire ring warning beacons at 428.1m
        this.addProceduralBeacon(container, 1.45, 428.15, 0, 0.24, 7.5, 0.2, 2.2);
        this.addProceduralBeacon(container, -1.45, 428.15, 0, 0.24, 7.5, 0.2, 2.2);
        this.addProceduralBeacon(container, 0, 428.15, 1.45, 0.24, 7.5, 0.2, 2.2);
        this.addProceduralBeacon(container, 0, 428.15, -1.45, 0.24, 7.5, 0.2, 2.2);
        // Iconic ESB warm golden-amber Art Deco crown floodlight + crisp white mooring-mast spire floodlight
        this.addLandmarkFloodlight(container, 0, 374, 0, 0xffcf82, 4400, 175, 0, 0, 0);
        this.addLandmarkFloodlight(container, 0, 404, 0, 0xfff0d4, 3800, 160, 0, 0, 0);
        this.addCrownHalo(container, 0, 372, 0, 0xffc978, 0.44, 92, 0, 0, 0);
        this.addCrownHalo(container, 0, 392, 0, 0xffe8c0, 0.58, 76, 0, 0, 0);
        this.addCrownHalo(container, 0, 414, 0, 0xfff2dc, 0.4, 52, 0, 0, 0);
        break;
      }

      case 'one_wtc': {
        // Primary FAA red pulse beacon at exact 541.3m Freedom Tower pinnacle
        this.addProceduralBeacon(container, 0, Math.max(541.15, maxY) + 0.15, 0, 0.65, 22, 0.85, 2.0);
        // Mid-spire FAA warning lights at 505.6m
        this.addProceduralBeacon(container, 2.55, 505.6, 0, 0.28, 8.5, 1.05, 2.0);
        this.addProceduralBeacon(container, -2.55, 505.6, 0, 0.28, 8.5, 1.05, 2.0);
        // Balanced cyan-white spire lantern & communication ring night illumination
        // (positioned above the comm ring so dawn/close-up rooftop views never blow out to white)
        this.addLandmarkFloodlight(container, 0, 440, 0, 0xb8e8ff, 3400, 165, 0, 0, 0);
        this.addCrownHalo(container, 0, 510, 0, 0xa8e4ff, 0.52, 54, 0, 0, 0);
        this.addCrownHalo(container, 0, 434, 0, 0xc4ecff, 0.26, 68, 0, 0, 0);
        break;
      }

      case 'chrysler_building': {
        // Primary FAA red pulse beacon at exact 318.9m Nirosta needle tip
        this.addProceduralBeacon(container, 0, Math.max(318.8, maxY) + 0.12, 0, 0.45, 15, 1.7, 2.4);
        // Luminous golden-champagne triangular sunburst Art Deco crown floodlight & layered halos
        this.addLandmarkFloodlight(container, 0, 276, 0, 0xffd98a, 4200, 155, 0, 0, 0);
        this.addCrownHalo(container, 0, 266, 0, 0xffd688, 0.48, 74, 0, 0, 0);
        this.addCrownHalo(container, 0, 286, 0, 0xffe5a8, 0.54, 58, 0, 0, 0);
        break;
      }

      case 'one_vanderbilt': {
        this.addProceduralBeacon(container, 0, Math.max(426.9, maxY) + 0.15, 0, 0.48, 16, 2.4, 2.3);
        // Iconic One Vanderbilt golden diagonal glass-fin lantern crown floodlight & warm spire halos
        this.addLandmarkFloodlight(container, 0, 380, 0, 0xffd478, 3900, 155, 0, 0, 0);
        this.addCrownHalo(container, 0, 380, 0, 0xffd880, 0.58, 70, 0, 0, 0);
        this.addCrownHalo(container, 0, 408, 0, 0xfff4dc, 0.36, 44, 0, 0, 0);
        break;
      }

      case 'hudson_yards': {
        // Find exact sloped diamond crown peak from loaded geometry (defaults to NE peak)
        const peak = this.findHighestPointLocal(modelRoot, 42.0, Math.max(387.0, maxY), -27.5);
        this.addProceduralBeacon(container, peak.x, peak.y + 0.25, peak.z, 0.45, 15, 3.1, 2.35);
        // Subtle architectural glow under The Edge cantilever sky deck (X=[25..60], Z=[-29..+7])
        this.addCrownHalo(container, 45, 333, -4, 0xeef5ff, 0.34, 48, 0, 0, 0);
        break;
      }

      case 'rockefeller_center': {
        this.addLandmarkFloodlight(container, 0, 258, 0, 0x90cbff, 2800, 125, 0, 0, 0);
        this.addCrownHalo(container, 0, 254, 0, 0xa8d4ff, 0.40, 60, 0, 0, 0);
        break;
      }

      case 'times_square': {
        // Warm-magenta Broadway ambiance around One Times Square North Jumbotrons & NYE Ball (Z=+11.2m)
        this.addLandmarkFloodlight(container, 0, 48, 22, 0xffc6ee, 4200, 120, 3.2, 0.08, 0.4);
        this.addCrownHalo(container, 0, 122.0, 11.2, 0xfff2d0, 0.50, 26, 2.6, 0.14, 0.8);
        break;
      }

      case 'wtc_oculus': {
        // Soft warm interior skylight radiance rising through Calatrava's translucent spine at night
        this.addCrownHalo(container, 0, 26.0, 0, 0xffe6bc, 0.36, 56, 0, 0, 0);
        break;
      }

      case 'woolworth_building': {
        this.addProceduralBeacon(container, 0, Math.max(241.3, maxY) + 0.15, 10.0, 0.36, 12, 4.1, 2.5);
        this.addCrownHalo(container, 0, 206, 10.0, 0xffe2a8, 0.40, 48, 0, 0, 0);
        break;
      }

      case 'statue_of_liberty': {
        // Radiant warm golden-amber torch flame floodlight, layered living flame halos & subtle crown uplight
        const torchPos = this.findHighestPointLocal(modelRoot, -4.3, Math.max(92.0, maxY), 0.95);
        this.addLandmarkFloodlight(
          container,
          torchPos.x,
          torchPos.y + 0.6,
          torchPos.z,
          0xffb440,
          3400,
          125,
          6.4,
          0.11,
          0.5
        );
        this.addCrownHalo(
          container,
          torchPos.x,
          torchPos.y + 0.35,
          torchPos.z,
          0xffd978,
          0.78,
          18,
          7.2,
          0.11,
          1.1,
          0.22
        );
        this.addCrownHalo(
          container,
          torchPos.x,
          torchPos.y + 0.5,
          torchPos.z,
          0xffa638,
          0.44,
          38,
          5.1,
          0.07,
          2.3,
          0.14
        );
        this.addCrownHalo(container, 0, 79.5, 0, 0xffe2a8, 0.24, 26, 0, 0, 0);
        break;
      }

      case 'gw_bridge':
      case 'brooklyn_bridge':
      case 'manhattan_bridge':
      case 'queensboro_bridge': {
        this.attachBridgeTowerBeacons(container, modelRoot, pl, localBox);
        break;
      }

      default:
        break;
    }
  }

  private attachBridgeTowerBeacons(
    container: THREE.Group,
    modelRoot: THREE.Group,
    pl: LandmarkPlacement,
    localBox: THREE.Box3
  ): void {
    const spec = BRIDGE_SPECS[pl.def.id];
    const isGWB = pl.def.id === 'gw_bridge';
    const radius = isGWB ? 0.62 : 0.42;
    const haloScale = isGWB ? 20.0 : 12.5;
    const speed = isGWB ? 2.05 : 2.35;

    // Detect actual tower peaks from the loaded GLB mesh geometry so beacons land
    // pixel-perfectly on every tower peak regardless of GLB span orientation or scaling.
    const detectedPeaks = this.detectBridgeTowerPeaks(modelRoot, localBox, spec);
    for (let i = 0; i < detectedPeaks.length; i++) {
      const p = detectedPeaks[i];
      this.addProceduralBeacon(
        container,
        p.x,
        p.y + radius * 0.6,
        p.z,
        radius,
        haloScale,
        pl.index * 0.9 + i * 0.45,
        speed
      );
    }
  }

  private detectBridgeTowerPeaks(
    modelRoot: THREE.Group,
    localBox: THREE.Box3,
    spec: BridgeGeometrySpec | undefined
  ): THREE.Vector3[] {
    if (!Number.isFinite(localBox.max.y) || localBox.max.y < 10) {
      if (!spec) return [];
      return spec.towerPositions.map((pos) =>
        spec.spanAxis === 'x'
          ? new THREE.Vector3(pos, spec.towerHeight, 0)
          : new THREE.Vector3(0, spec.towerHeight, pos)
      );
    }

    localBox.getSize(SCRATCH_SIZE);
    const spanAlongX = SCRATCH_SIZE.x >= SCRATCH_SIZE.z;
    const topThreshold = localBox.max.y - Math.max(2.5, localBox.max.y * 0.04);

    // Gather vertices near tower apexes and cluster them along the span axis
    interface PeakCluster {
      sumAxis: number;
      sumCross: number;
      maxY: number;
      count: number;
    }
    const clusters: PeakCluster[] = [];
    const mergeRadius = 42.0;

    modelRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const posAttr = obj.geometry.getAttribute('position');
      if (!posAttr) return;

      // Compute transform relative to modelRoot
      SCRATCH_MAT4.copy(obj.matrixWorld);
      const count = posAttr.count;
      const step = count > 24000 ? 4 : 1;
      for (let i = 0; i < count; i += step) {
        SCRATCH_VEC.fromBufferAttribute(posAttr, i).applyMatrix4(SCRATCH_MAT4);
        if (SCRATCH_VEC.y < topThreshold) continue;

        const axisCoord = spanAlongX ? SCRATCH_VEC.x : SCRATCH_VEC.z;
        const crossCoord = spanAlongX ? SCRATCH_VEC.z : SCRATCH_VEC.x;

        let matched: PeakCluster | null = null;
        for (let c = 0; c < clusters.length; c++) {
          const cl = clusters[c];
          if (Math.abs(axisCoord - cl.sumAxis / cl.count) < mergeRadius) {
            matched = cl;
            break;
          }
        }
        if (matched) {
          matched.sumAxis += axisCoord;
          matched.sumCross += crossCoord;
          if (SCRATCH_VEC.y > matched.maxY) matched.maxY = SCRATCH_VEC.y;
          matched.count += 1;
        } else {
          clusters.push({
            sumAxis: axisCoord,
            sumCross: crossCoord,
            maxY: SCRATCH_VEC.y,
            count: 1,
          });
        }
      }
    });

    if (clusters.length === 0 && spec) {
      return spec.towerPositions.map((pos) =>
        spanAlongX
          ? new THREE.Vector3(pos, localBox.max.y, 0)
          : new THREE.Vector3(0, localBox.max.y, pos)
      );
    }

    const peaks: THREE.Vector3[] = [];
    const latOffset = spec ? Math.min(spec.deckWidth * 0.36, 12.0) : 0;
    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      const axisAvg = cl.sumAxis / cl.count;
      const crossAvg = cl.sumCross / cl.count;
      if (latOffset > 6.0 && clusters.length <= 2) {
        // Place twin red beacons on left & right tower pinnacles (iconic GW & Brooklyn silhouette!)
        if (spanAlongX) {
          peaks.push(new THREE.Vector3(axisAvg, cl.maxY, crossAvg - latOffset));
          peaks.push(new THREE.Vector3(axisAvg, cl.maxY, crossAvg + latOffset));
        } else {
          peaks.push(new THREE.Vector3(crossAvg - latOffset, cl.maxY, axisAvg));
          peaks.push(new THREE.Vector3(crossAvg + latOffset, cl.maxY, axisAvg));
        }
      } else {
        peaks.push(
          spanAlongX
            ? new THREE.Vector3(axisAvg, cl.maxY, crossAvg)
            : new THREE.Vector3(crossAvg, cl.maxY, axisAvg)
        );
      }
    }
    return peaks;
  }

  private findHighestPointLocal(
    modelRoot: THREE.Group,
    fallbackX: number,
    fallbackY: number,
    fallbackZ: number
  ): THREE.Vector3 {
    let bestY = -Infinity;
    let bestX = fallbackX;
    let bestZ = fallbackZ;

    modelRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const posAttr = obj.geometry.getAttribute('position');
      if (!posAttr) return;
      SCRATCH_MAT4.copy(obj.matrixWorld);
      const step = posAttr.count > 20000 ? 4 : 1;
      for (let i = 0; i < posAttr.count; i += step) {
        SCRATCH_VEC.fromBufferAttribute(posAttr, i).applyMatrix4(SCRATCH_MAT4);
        if (SCRATCH_VEC.y > bestY) {
          bestY = SCRATCH_VEC.y;
          bestX = SCRATCH_VEC.x;
          bestZ = SCRATCH_VEC.z;
        }
      }
    });

    return Number.isFinite(bestY)
      ? new THREE.Vector3(bestX, bestY, bestZ)
      : new THREE.Vector3(fallbackX, fallbackY, fallbackZ);
  }

  private addProceduralBeacon(
    parent: THREE.Group,
    lx: number,
    ly: number,
    lz: number,
    radius: number,
    haloScale: number,
    phase: number,
    speed: number
  ): void {
    // Small dark metallic housing collar under the beacon glass dome
    const collar = new THREE.Mesh(this.beaconCollarGeom, this.beaconCollarMat);
    collar.scale.set(radius * 0.78, radius * 0.65, radius * 0.78);
    collar.position.set(lx, ly - radius * 0.55, lz);
    collar.castShadow = false;
    collar.receiveShadow = false;
    parent.add(collar);

    const lensMaterial = new THREE.MeshBasicMaterial({
      color: 0xff1a10,
      toneMapped: false,
    });
    this.ownedMaterials.add(lensMaterial);

    const lens = new THREE.Mesh(this.beaconLensGeom, lensMaterial);
    lens.scale.setScalar(radius);
    lens.position.set(lx, ly, lz);
    lens.castShadow = false;
    lens.receiveShadow = false;
    parent.add(lens);

    const haloMaterial = new THREE.SpriteMaterial({
      map: this.beaconHaloTex ?? undefined,
      color: 0xff2818,
      transparent: true,
      opacity: this.beaconHaloTex ? 0.85 : 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.ownedMaterials.add(haloMaterial);

    const haloSprite = new THREE.Sprite(haloMaterial);
    haloSprite.position.set(lx, ly, lz);
    haloSprite.scale.set(haloScale, haloScale, 1);
    haloSprite.visible = this.beaconHaloTex !== null;
    haloSprite.renderOrder = 4;
    parent.add(haloSprite);

    this.proceduralBeacons.push({
      lensMaterial,
      haloMaterial,
      haloSprite,
      baseHaloScale: haloScale,
      phase,
      speed,
    });
  }

  private addLandmarkFloodlight(
    parent: THREE.Group,
    lx: number,
    ly: number,
    lz: number,
    colorHex: number,
    baseIntensity: number,
    distance: number,
    flickerSpeed: number,
    flickerAmount: number,
    phase: number
  ): void {
    const light = new THREE.PointLight(colorHex, 0, distance, 2.0);
    light.position.set(lx, ly, lz);
    light.castShadow = false;
    light.visible = false;
    parent.add(light);

    this.floodlights.push({
      light,
      baseIntensity,
      flickerSpeed,
      flickerAmount,
      phase,
    });
  }

  private addCrownHalo(
    parent: THREE.Group,
    lx: number,
    ly: number,
    lz: number,
    colorHex: number,
    baseOpacity: number,
    baseScale: number,
    flickerSpeed: number,
    flickerAmount: number,
    phase: number,
    dayFloor = 0
  ): void {
    if (!this.crownHaloTex) return;
    const material = new THREE.SpriteMaterial({
      map: this.crownHaloTex,
      color: colorHex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.ownedMaterials.add(material);

    const sprite = new THREE.Sprite(material);
    sprite.position.set(lx, ly, lz);
    sprite.scale.set(baseScale, baseScale, 1);
    sprite.visible = false;
    sprite.renderOrder = 3;
    parent.add(sprite);

    this.crownHalos.push({
      material,
      sprite,
      baseOpacity,
      baseScale,
      flickerSpeed,
      flickerAmount,
      phase,
      dayFloor,
    });
  }

  // -------------------------------------------------------------------------
  // Exact BuildingCollider & High-Altitude PointLaunchSpot Registration
  // -------------------------------------------------------------------------

  private registerAllLandmarkColliders(placements: LandmarkPlacement[]): void {
    const allColliders: BuildingCollider[] = [];
    const allLaunchSpots: LandmarkPointLaunchSpot[] = [];

    for (let i = 0; i < placements.length; i++) {
      const pl = placements[i];
      const baseId = LANDMARK_COLLIDER_ID_BASE + pl.index * LANDMARK_COLLIDER_STRIDE;
      this.appendLandmarkCollidersAndSpots(pl, baseId, allColliders, allLaunchSpots);
    }

    this.streamer.registerExternalColliders(allColliders, allLaunchSpots);
  }

  private appendLandmarkCollidersAndSpots(
    pl: LandmarkPlacement,
    baseId: number,
    colliders: BuildingCollider[],
    spots: LandmarkPointLaunchSpot[]
  ): void {
    let nextId = baseId;

    const pushRect = (
      cx: number,
      cz: number,
      w: number,
      d: number,
      y0: number,
      y1: number,
      flags = 0,
      localYaw = 0
    ): void => {
      colliders.push(
        createColliderFromLocalPolygon(
          nextId++,
          pl,
          makeRectPts(cx, cz, w, d, localYaw),
          y0,
          y1,
          flags
        )
      );
    };

    const pushOct = (
      cx: number,
      cz: number,
      rx: number,
      rz: number,
      y0: number,
      y1: number,
      flags = 0,
      localYaw = 0
    ): void => {
      colliders.push(
        createColliderFromLocalPolygon(
          nextId++,
          pl,
          makeOctagonPts(cx, cz, rx, rz, localYaw),
          y0,
          y1,
          flags
        )
      );
    };

    const pushPoly = (
      pts: ReadonlyArray<readonly [number, number]>,
      y0: number,
      y1: number,
      flags = 0
    ): void => {
      colliders.push(createColliderFromLocalPolygon(nextId++, pl, pts, y0, y1, flags));
    };

    const pushSpot = (
      lx: number,
      ly: number,
      lz: number,
      kind: PointLaunchTarget['kind'],
      nx = 0,
      ny = 1,
      nz = 0
    ): void => {
      spots.push({
        position: localToWorldVec3(pl, lx, ly, lz),
        normal: localDirToWorldNormal(pl, nx, ny, nz),
        kind,
      });
    };

    switch (pl.def.id) {
      // -----------------------------------------------------------------------
      // 1. EMPIRE STATE BUILDING (443.2m, 5-tier setbacks + 86th/102nd + spire)
      // -----------------------------------------------------------------------
      case 'empire_state': {
        pushRect(0, 0, 125.0, 60.0, 0, 22.0, FLAG_SETBACK); // Podium
        pushRect(0, 0, 102.0, 32.0, 22.0, 68.0, FLAG_SETBACK); // Tier 1A EW Wings
        pushRect(0, 0, 76.0, 44.0, 22.0, 68.0, FLAG_SETBACK); // Tier 1A Core
        pushRect(0, 0, 82.0, 27.5, 68.0, 90.0, FLAG_SETBACK); // Tier 1B EW Wings
        pushRect(0, 0, 64.0, 40.0, 68.0, 90.0, FLAG_SETBACK); // Tier 1B Core
        pushRect(0, 0, 61.5, 23.5, 90.0, 232.0, FLAG_SETBACK); // Tier 2 Lower Wings
        pushRect(0, 0, 56.5, 19.5, 232.0, 295.0, FLAG_SETBACK); // Tier 2 Upper Wings
        pushRect(0, 0, 52.0, 35.5, 90.0, 295.0, FLAG_SETBACK); // Tier 2 Main Shaft
        pushRect(0, 0, 41.0, 29.0, 295.0, 320.0, FLAG_SETBACK); // Tier 3
        pushRect(0, 0, 30.5, 22.5, 320.0, 368.0, FLAG_SETBACK); // Tier 4 Crown Shaft
        pushRect(0, 0, 33.4, 25.4, 367.0, 370.2, FLAG_SETBACK); // 86th Floor Deck Promenade
        pushRect(0, 0, 23.4, 17.4, 368.5, 380.4, FLAG_SETBACK); // 86th Observatory Pavilion
        pushOct(0, 0, 7.2, 7.2, 380.0, 389.2, FLAG_SPIRE); // 102nd Observatory Drum
        pushOct(0, 0, 5.2, 5.2, 389.0, 406.0, FLAG_SPIRE); // Mooring Mast
        pushRect(0, 0, 3.6, 3.6, 406.0, 443.2, FLAG_SPIRE); // Broadcast Lattice Spire

        // Iconic perches & high-altitude point-launch targets
        pushSpot(0, 443.2, 0, 'spire');
        pushSpot(0, 427.2, 0, 'spire');
        pushSpot(7.0, 389.3, 0, 'spire');
        pushSpot(-7.0, 389.3, 0, 'spire');
        pushSpot(0, 389.3, 7.0, 'spire');
        pushSpot(0, 389.3, -7.0, 'spire');
        pushSpot(16.5, 370.3, 12.5, 'rooftop-corner');
        pushSpot(-16.5, 370.3, 12.5, 'rooftop-corner');
        pushSpot(16.5, 370.3, -12.5, 'rooftop-corner');
        pushSpot(-16.5, 370.3, -12.5, 'rooftop-corner');
        pushSpot(26.0, 296.0, 17.8, 'rooftop-corner');
        pushSpot(-26.0, 296.0, 17.8, 'rooftop-corner');
        pushSpot(26.0, 296.0, -17.8, 'rooftop-corner');
        pushSpot(-26.0, 296.0, -17.8, 'rooftop-corner');
        pushSpot(62.0, 22.8, 29.5, 'rooftop-corner');
        pushSpot(-62.0, 22.8, -29.5, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 2. ONE WORLD TRADE CENTER (541.3m, cubic podium + antiprism + comm ring + spire)
      // -----------------------------------------------------------------------
      case 'one_wtc': {
        pushRect(0, 0, 61.4, 61.4, 0, 58.0, FLAG_SETBACK); // Podium Cube
        pushOct(0, 0, 31.8, 31.8, 58.0, 170.0, FLAG_SETBACK); // Lower Antiprism
        pushOct(0, 0, 28.6, 28.6, 170.0, 295.0, FLAG_SETBACK, Math.PI / 8); // Mid Octagon
        pushRect(0, 0, 44.5, 44.5, 295.0, 417.0, FLAG_SETBACK, Math.PI / 4); // 45-deg Rotated Top Crown
        pushOct(0, 0, 14.8, 14.8, 417.0, 425.4, FLAG_SPIRE); // Communication Ring
        pushOct(0, 0, 3.6, 3.6, 425.4, 541.3, FLAG_SPIRE); // Broadcast Spire

        pushSpot(0, 541.3, 0, 'spire');
        pushSpot(0, 514.5, 0, 'spire');
        pushSpot(0, 476.5, 0, 'spire');
        pushSpot(14.5, 425.6, 0, 'spire');
        pushSpot(-14.5, 425.6, 0, 'spire');
        pushSpot(0, 425.6, 14.5, 'spire');
        pushSpot(0, 425.6, -14.5, 'spire');
        pushSpot(30.4, 417.2, 0, 'rooftop-corner');
        pushSpot(-30.4, 417.2, 0, 'rooftop-corner');
        pushSpot(0, 417.2, 30.4, 'rooftop-corner');
        pushSpot(0, 417.2, -30.4, 'rooftop-corner');
        pushSpot(30.5, 58.3, 30.5, 'rooftop-corner');
        pushSpot(-30.5, 58.3, -30.5, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 3. CHRYSLER BUILDING (318.9m, setbacks + 61st eagle gargoyles + sunburst crown)
      // -----------------------------------------------------------------------
      case 'chrysler_building': {
        pushRect(0, 0, 62.0, 52.0, 0, 38.4, FLAG_SETBACK); // Podium
        pushRect(0, 0, 48.0, 42.0, 38.4, 72.2, FLAG_SETBACK); // 24th-fl Setback
        pushRect(0, 0, 38.6, 37.0, 72.2, 110.2, FLAG_SETBACK); // 31st-fl Radiator Cap Setback
        pushRect(0, 0, 31.6, 31.6, 110.2, 248.6, FLAG_SETBACK); // Iconic Square Shaft
        pushOct(0, 0, 13.8, 13.8, 248.6, 274.0, FLAG_SPIRE); // Sunburst Crown Lower
        pushOct(0, 0, 8.2, 8.2, 274.0, 296.0, FLAG_SPIRE); // Sunburst Crown Upper
        pushRect(0, 0, 2.8, 2.8, 296.0, 318.9, FLAG_SPIRE); // Nirosta Needle Spire

        pushSpot(0, 318.9, 0, 'spire');
        pushSpot(0, 294.8, 0, 'spire');
        // All 8 Iconic 61st-Floor Eagle Gargoyles!
        pushSpot(18.8, 249.2, 18.8, 'rooftop-corner');
        pushSpot(-18.8, 249.2, 18.8, 'rooftop-corner');
        pushSpot(18.8, 249.2, -18.8, 'rooftop-corner');
        pushSpot(-18.8, 249.2, -18.8, 'rooftop-corner');
        pushSpot(19.6, 249.2, 0, 'rooftop-corner');
        pushSpot(-19.6, 249.2, 0, 'rooftop-corner');
        pushSpot(0, 249.2, 19.6, 'rooftop-corner');
        pushSpot(0, 249.2, -19.6, 'rooftop-corner');
        pushSpot(19.5, 110.5, 18.5, 'rooftop-corner');
        pushSpot(-19.5, 110.5, -18.5, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 4. FLATIRON BUILDING (86.9m, exact acute triangle + rounded North prow)
      // -----------------------------------------------------------------------
      case 'flatiron_building': {
        // Exact centroid-centered footprint matching flatiron_building.glb (local +Z = rounded prow,
        // rotated by -MANHATTAN_GRID_ANGLE_RAD + Math.PI so the prow points true North up 5th Ave / Broadway)
        const flatironPts: Array<[number, number]> = [
          [-9.0, -20.4], // 22nd St base corner (straight side)
          [18.0, -20.4], // 22nd St base corner (diagonal side)
          [-7.1, 37.0],  // Diagonal tangent of semicircular North prow
          [-8.0, 37.6],  // Iconic rounded North prow nose (23rd St)
          [-9.0, 36.6],  // Straight tangent of semicircular North prow
        ];
        pushPoly(flatironPts, 0, 86.9, FLAG_SETBACK);

        pushSpot(-8.0, 87.1, 37.6, 'rooftop-corner');
        pushSpot(-9.0, 87.1, -20.4, 'rooftop-corner');
        pushSpot(18.0, 87.1, -20.4, 'rooftop-corner');
        pushSpot(0.0, 87.2, 2.0, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 5. ONE VANDERBILT (427.0m, 4 spiraling tapered volumes + SUMMIT + spire)
      // -----------------------------------------------------------------------
      case 'one_vanderbilt': {
        pushRect(0, 0, 64.0, 64.0, 0, 175.0, FLAG_SETBACK);
        pushRect(-5.0, -5.0, 50.0, 50.0, 175.0, 255.0, FLAG_SETBACK);
        pushRect(-4.0, -6.0, 38.0, 38.0, 255.0, 325.0, FLAG_SETBACK);
        pushRect(4.0, -4.0, 26.0, 26.0, 325.0, 397.0, FLAG_SETBACK);
        pushRect(0, 0, 3.6, 3.6, 397.0, 427.0, FLAG_SPIRE);

        pushSpot(0, 427.0, 0, 'spire');
        pushSpot(4.0, 397.5, -4.0, 'rooftop-corner');
        pushSpot(-16.0, 325.5, -16.0, 'rooftop-corner');
        pushSpot(-24.0, 255.5, 16.0, 'rooftop-corner');
        pushSpot(26.0, 175.5, 26.0, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 6. ONE TIMES SQUARE & TKTS RED STEPS (126m flagpole + Broadway wedge)
      // -----------------------------------------------------------------------
      case 'times_square': {
        // Exact trapezoidal One Times Square wedge (local +Z = narrow North Jumbotron prow,
        // rotated by -MANHATTAN_GRID_ANGLE_RAD + Math.PI so prow & TKTS face North into Duffy Square)
        const ts1Pts: Array<[number, number]> = [
          [-11.8, -19.6],
          [11.8, -19.6],
          [4.2, 19.8],
          [-4.2, 19.8],
        ];
        pushPoly(ts1Pts, 0, 111.0, FLAG_NEON);
        // Rooftop NYE Crystal Ball Flagpole at Blender Y=-11.2 -> glTF Z=+11.2m (above North prow)
        pushRect(0, 11.2, 3.2, 3.2, 111.0, 126.0, FLAG_SPIRE | FLAG_NEON);
        // Iconic glowing Red Glass TKTS Amphitheater Steps at glTF Z=+62m (North across bowtie at Duffy Square)
        pushRect(0, 62.0, 18.4, 16.8, 0, 6.2, FLAG_NEON);

        pushSpot(0, 126.2, 11.2, 'spire');
        pushSpot(0, 111.2, 18.8, 'rooftop-corner');
        pushSpot(0, 96.5, 19.8, 'rooftop-corner');
        pushSpot(11.2, 111.2, -19.0, 'rooftop-corner');
        pushSpot(-11.2, 111.2, -19.0, 'rooftop-corner');
        pushSpot(0, 7.2, 70.0, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 7. 30 HUDSON YARDS + THE EDGE SKY DECK + THE VESSEL (387.1m)
      // -----------------------------------------------------------------------
      case 'hudson_yards': {
        // Leaning sheared parallelogram tower (Blender lean (+0.048*dz, +0.036*dz) -> Three.js (+x, -z))
        pushPoly(makeParallelogramPts(2.6, -2.0, 28.0, 20.5, 0.28), 0, 152.0, FLAG_SETBACK);
        pushPoly(makeParallelogramPts(-13.8, 3.7, 13.5, 13.0, 0.28), 44.0, 224.0, FLAG_SETBACK); // West Blade
        pushPoly(makeParallelogramPts(10.2, -7.1, 24.5, 17.8, 0.28), 152.0, 268.0, FLAG_SETBACK);
        pushPoly(makeParallelogramPts(17.6, -12.1, 22.0, 16.0, 0.28), 268.0, 387.1, FLAG_SETBACK);

        // THE EDGE Cantilevered Triangular Sky Deck (exact GLB footprint X=[25..60], Z=[-29..+7], y=335..338)
        const edgeDeckPts: Array<[number, number]> = [
          [25.0, 5.5],   // SE facade anchor root
          [35.0, -29.0], // NE facade anchor root
          [60.0, 7.0],   // Iconic sharp 24m cantilevered sky prow!
        ];
        pushPoly(edgeDeckPts, 329.0, 335.0, FLAG_SETBACK); // Tapered steel cantilever keel hull
        pushPoly(edgeDeckPts, 335.0, 338.0, FLAG_SETBACK); // Sky Deck floor + angled glass windscreens

        // THE VESSEL Honeycomb Chalice at Blender (-65, +18) -> Three.js (-65, -18), height 46m
        pushOct(-65.0, -18.0, 12.0, 12.0, 0, 18.0, 0);
        pushOct(-65.0, -18.0, 22.0, 22.0, 18.0, 46.0, FLAG_SETBACK);

        // Iconic High-Altitude Point Launch Spots!
        pushSpot(59.4, 338.0, 6.0, 'rooftop-corner');   // The Edge Prow Tip!
        pushSpot(42.0, 387.3, -27.5, 'spire');          // 30 HY Diamond Crown Peak!
        pushSpot(-2.0, 353.5, 0.0, 'rooftop-corner');   // Crown West Ridge
        pushSpot(-44.0, 46.4, -18.0, 'rooftop-corner'); // Vessel East Rim
        pushSpot(-86.0, 46.4, -18.0, 'rooftop-corner'); // Vessel West Rim
        pushSpot(-65.0, 46.4, -39.0, 'rooftop-corner'); // Vessel North Rim
        pushSpot(-65.0, 46.4, 3.0, 'rooftop-corner');   // Vessel South Rim
        break;
      }

      // -----------------------------------------------------------------------
      // 8. 30 ROCKEFELLER PLAZA (259.1m, 7-setback Art Deco slab + Top of the Rock)
      // -----------------------------------------------------------------------
      case 'rockefeller_center': {
        pushRect(0, 0, 92.4, 34.4, 0, 40.0, FLAG_SETBACK);
        pushRect(0, 0, 77.0, 30.2, 40.0, 106.0, FLAG_SETBACK);
        pushRect(0, 0, 57.0, 25.0, 106.0, 178.0, FLAG_SETBACK);
        pushRect(0, 0, 38.0, 20.0, 178.0, 238.0, FLAG_SETBACK);
        pushRect(0, 0, 28.0, 16.0, 238.0, 259.1, FLAG_SETBACK); // Top of the Rock

        pushSpot(0, 259.4, 0, 'rooftop-corner');
        pushSpot(13.8, 259.4, 0, 'rooftop-corner');
        pushSpot(-13.8, 259.4, 0, 'rooftop-corner');
        pushSpot(18.5, 238.6, 9.6, 'rooftop-corner');
        pushSpot(-18.5, 238.6, -9.6, 'rooftop-corner');
        pushSpot(38.5, 106.4, 0, 'rooftop-corner');
        pushSpot(-38.5, 106.4, 0, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 9. WTC OCULUS (49.0m, Calatrava 106m x 35m eye podium + splayed dove wings)
      // -----------------------------------------------------------------------
      case 'wtc_oculus': {
        pushOct(0, 0, 52.5, 17.5, 0, 30.5, 0); // Eye Nave & Travertine Podium
        pushRect(0, 13.5, 78.0, 5.2, 24.0, 49.0, FLAG_SETBACK);  // South Wing Ribs
        pushRect(0, -13.5, 78.0, 5.2, 24.0, 49.0, FLAG_SETBACK); // North Wing Ribs

        pushSpot(0, 49.2, 15.5, 'rooftop-corner');
        pushSpot(0, 49.2, -15.5, 'rooftop-corner');
        pushSpot(24.0, 43.0, 14.0, 'rooftop-corner');
        pushSpot(-24.0, 43.0, -14.0, 'rooftop-corner');
        pushSpot(48.0, 19.5, 0, 'rooftop-corner');
        pushSpot(-48.0, 19.5, 0, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 10. STATUE OF LIBERTY (93.0m, Fort Wood + granite pedestal + crown + torch)
      // -----------------------------------------------------------------------
      case 'statue_of_liberty': {
        pushOct(0, 0, 40.0, 40.0, 0, 12.0, 0);             // Liberty Island Fort Wood Star Bastion
        pushRect(0, 0, 20.5, 20.5, 12.0, 47.0, FLAG_SETBACK); // Monumental Granite Pedestal
        pushOct(0, 0, 7.6, 7.6, 47.0, 80.2, 0);            // Copper Statue & Crown
        pushRect(-4.3, 0.95, 4.2, 4.2, 74.0, 93.0, FLAG_SPIRE); // Raised Right Arm & Torch

        pushSpot(-4.3, 93.2, 0.95, 'spire');               // Torch Flame Balcony!
        pushSpot(0, 80.5, 0, 'spire');                     // Seven-Ray Crown!
        pushSpot(10.0, 47.4, 10.0, 'rooftop-corner');
        pushSpot(-10.0, 47.4, -10.0, 'rooftop-corner');
        break;
      }

      // -----------------------------------------------------------------------
      // 11-14. ICONIC NYC BRIDGES (Roadway + Twin/Quad Towers + Catenary Cable Swing Anchors!)
      // -----------------------------------------------------------------------
      case 'brooklyn_bridge':
      case 'manhattan_bridge':
      case 'queensboro_bridge':
      case 'gw_bridge': {
        const spec = BRIDGE_SPECS[pl.def.id];
        if (spec) {
          nextId = this.appendBridgeCollidersAndSpots(pl, spec, nextId, colliders, spots);
        }
        break;
      }

      // -----------------------------------------------------------------------
      // 15. CENTRAL PARK — BETHESDA TERRACE & BOW BRIDGE (12.0m)
      // -----------------------------------------------------------------------
      case 'central_park_bow': {
        // Matches central_park_bethesda.glb (rotated +180° so Terrace sits on south shore,
        // Fountain sits north at Z=+24m, and Bow Bridge reaches out at X=-55, Z=+48m)
        pushRect(0, 0, 44.0, 18.0, 0, 7.5, 0);           // Bethesda Terrace Arcade
        pushOct(0, 24.0, 7.0, 7.0, 0, 8.2, FLAG_SPIRE);  // Angel of the Waters Fountain
        pushRect(-55.0, 48.0, 26.0, 5.2, 0, 4.8, 0);     // Cast-Iron Bow Bridge

        pushSpot(0, 7.8, 0, 'rooftop-corner');
        pushSpot(0, 8.5, 24.0, 'spire');
        pushSpot(-55.0, 5.0, 48.0, 'bridge');
        break;
      }

      // -----------------------------------------------------------------------
      // 16. WOOLWORTH BUILDING (241.4m, U-shaped Neo-Gothic base + tower + copper spire)
      // -----------------------------------------------------------------------
      case 'woolworth_building': {
        // Blender TCY = -10 -> Three.js Z = +10 (Broadway front at +Z)
        pushRect(0, 10.0, 64.0, 26.0, 0, 115.0, FLAG_SETBACK);     // Front Main Block
        pushRect(-23.0, -13.0, 18.0, 20.0, 0, 115.0, FLAG_SETBACK); // West Rear Wing
        pushRect(23.0, -13.0, 18.0, 20.0, 0, 115.0, FLAG_SETBACK);  // East Rear Wing
        pushRect(0, 10.0, 26.0, 26.0, 115.0, 205.0, FLAG_SETBACK);  // Central Neo-Gothic Tower
        pushOct(0, 10.0, 7.5, 7.5, 205.0, 241.4, FLAG_SPIRE);       // Green-Copper Spire

        pushSpot(0, 241.6, 10.0, 'spire');
        pushSpot(13.0, 205.5, 23.0, 'rooftop-corner');
        pushSpot(-13.0, 205.5, 23.0, 'rooftop-corner');
        pushSpot(13.0, 205.5, -3.0, 'rooftop-corner');
        pushSpot(-13.0, 205.5, -3.0, 'rooftop-corner');
        pushSpot(31.5, 115.5, 22.5, 'rooftop-corner');
        pushSpot(-31.5, 115.5, 22.5, 'rooftop-corner');
        break;
      }

      // Generic architectural fallback if new landmarks are added to MANHATTAN_LANDMARKS
      default: {
        const halfExtent = Math.max(12, pl.def.excludeRadiusM * 0.72);
        pushRect(0, 0, halfExtent * 2, halfExtent * 2, 0, pl.def.heightM, FLAG_SETBACK);
        pushSpot(0, pl.def.heightM + 0.3, 0, 'spire');
        break;
      }
    }
  }

  private appendBridgeCollidersAndSpots(
    pl: LandmarkPlacement,
    spec: BridgeGeometrySpec,
    startId: number,
    colliders: BuildingCollider[],
    spots: LandmarkPointLaunchSpot[]
  ): number {
    let nextId = startId;
    const isX = spec.spanAxis === 'x';

    const toLocal = (along: number, cross: number): [number, number] =>
      isX ? [along, cross] : [cross, along];

    const pushBridgeRect = (
      alongC: number,
      crossC: number,
      alongLen: number,
      crossWidth: number,
      y0: number,
      y1: number,
      flags: number
    ): void => {
      const [lx, lz] = toLocal(alongC, crossC);
      const w = isX ? alongLen : crossWidth;
      const d = isX ? crossWidth : alongLen;
      colliders.push(
        createColliderFromLocalPolygon(
          nextId++,
          pl,
          makeRectPts(lx, lz, w, d),
          y0,
          y1,
          flags
        )
      );
    };

    const pushBridgeSpot = (along: number, y: number, cross: number): void => {
      const [lx, lz] = toLocal(along, cross);
      spots.push({
        position: localToWorldVec3(pl, lx, y, lz),
        normal: new THREE.Vector3(0, 1, 0),
        kind: 'bridge',
      });
    };

    // 1. Elevated Bridge Roadway Deck (runnable on top, swingable underneath!)
    pushBridgeRect(
      0,
      0,
      spec.totalLength,
      spec.deckWidth,
      spec.deckY - spec.deckThickness,
      spec.deckY,
      0
    );

    // 2. Monumental Bridge Towers: Left/Right legs (+ center pier on Brooklyn Bridge) + upper crown portal
    const isBrooklynBridge = pl.def.id === 'brooklyn_bridge';
    const legCrossOff = isBrooklynBridge
      ? 14.9
      : spec.deckWidth * 0.5 - spec.towerLegWidth * 0.45;
    const portalBottomY = isBrooklynBridge
      ? 71.7
      : Math.max(spec.deckY + 14.0, spec.towerHeight * 0.72);
    const portalWidth = isBrooklynBridge ? 36.0 : spec.deckWidth + 2.0;

    for (let t = 0; t < spec.towerPositions.length; t++) {
      const tp = spec.towerPositions[t];
      // Outer left & right vertical tower piers (waterline to full tower height)
      pushBridgeRect(tp, -legCrossOff, spec.towerAlongLen, spec.towerLegWidth, 0, spec.towerHeight, FLAG_SETBACK);
      pushBridgeRect(tp, legCrossOff, spec.towerAlongLen, spec.towerLegWidth, 0, spec.towerHeight, FLAG_SETBACK);
      if (isBrooklynBridge) {
        // Authentic 3-pier Brooklyn Bridge center granite monolith (leaves twin 8.4m Gothic arches open!)
        pushBridgeRect(tp, 0, spec.towerAlongLen, 6.8, 0, spec.towerHeight, FLAG_SETBACK);
      }
      // Upper Gothic/steel crown portal lintel bridging the tower piers (reaches exact towerHeight!)
      pushBridgeRect(
        tp,
        0,
        spec.towerAlongLen,
        portalWidth,
        portalBottomY,
        spec.towerHeight,
        FLAG_SPIRE
      );

      // Iconic high-altitude bridge tower point-launch perches
      pushBridgeSpot(tp, spec.towerHeight + 0.4, 0);
      pushBridgeSpot(tp, spec.towerHeight + 0.3, -legCrossOff);
      pushBridgeSpot(tp, spec.towerHeight + 0.3, legCrossOff);
    }

    if (isBrooklynBridge) {
      // Solid Manhattan & Brooklyn granite cable anchorage monoliths (X = +/-492..+/-520m)
      pushBridgeRect(-506, 0, 28, 28, 0, 36.0, FLAG_SETBACK);
      pushBridgeRect(506, 0, 28, 28, 0, 36.0, FLAG_SETBACK);
    }

    // 3. Suspension Catenary Cable Swing-Anchor Colliders (Brooklyn, Manhattan, GW Bridges)
    if (spec.hasSuspensionCables && spec.towerPositions.length === 2) {
      const tLeft = spec.towerPositions[0];
      const tRight = spec.towerPositions[1];
      const halfTotal = spec.totalLength * 0.5;
      const saddleY = spec.cableSaddleY;

      const evalCableY = (
        u: number,
        y0: number,
        y1: number,
        sagMidY: number,
        isApproach: boolean
      ): number => {
        if (isApproach) {
          const lin = y0 + (y1 - y0) * u;
          return lin - 4.0 * 9.5 * u * (1 - u);
        }
        return saddleY - 4.0 * (saddleY - sagMidY) * u * (1 - u);
      };

      const addCatenarySpan = (
        a0: number,
        y0: number,
        a1: number,
        y1: number,
        sagMidY: number,
        segments: number,
        isApproach: boolean
      ): void => {
        for (const side of [-1, 1] as const) {
          const cross = side * spec.cableLateralOffset;
          for (let s = 0; s < segments; s++) {
            const u0 = s / segments;
            const u1 = (s + 1) / segments;
            const p0 = a0 + (a1 - a0) * u0;
            const p1 = a0 + (a1 - a0) * u1;

            const yAt0 = evalCableY(u0, y0, y1, sagMidY, isApproach);
            const yAt1 = evalCableY(u1, y0, y1, sagMidY, isApproach);
            const segLowY = Math.max(spec.deckY + 1.5, Math.min(yAt0, yAt1) - 1.8);
            const segHighY = Math.min(spec.towerHeight, Math.max(yAt0, yAt1) + 1.4);

            const [ax, az] = toLocal(p0, cross);
            const [bx, bz] = toLocal(p1, cross);
            colliders.push(
              createColliderFromLocalPolygon(
                nextId++,
                pl,
                makeOrientedSegmentPts(ax, az, bx, bz, 2.0),
                segLowY,
                Math.max(segLowY + 2.5, segHighY),
                FLAG_SPIRE
              )
            );
          }
        }
      };

      // Main river span catenary cables (16 swing-anchor segments per side reaching up to saddle/tower top!)
      addCatenarySpan(tLeft, saddleY, tRight, saddleY, spec.cableMidSagY, 16, false);
      // West & East approach backstay cables (6 swing-anchor segments per side)
      addCatenarySpan(-halfTotal, spec.deckY + 3.0, tLeft, saddleY, spec.deckY + 10.0, 6, true);
      addCatenarySpan(tRight, saddleY, halfTotal, spec.deckY + 3.0, spec.deckY + 10.0, 6, true);

      // Upper & mid-span cable point-launch / swing-fallback perches for effortless river crossings
      const nearOffset = Math.min(52, (tRight - tLeft) * 0.12);
      const uNear = nearOffset / (tRight - tLeft);
      const nearY = evalCableY(uNear, saddleY, saddleY, spec.cableMidSagY, false);
      pushBridgeSpot(tLeft + nearOffset, nearY + 1.0, -spec.cableLateralOffset);
      pushBridgeSpot(tLeft + nearOffset, nearY + 1.0, spec.cableLateralOffset);
      pushBridgeSpot(tRight - nearOffset, nearY + 1.0, -spec.cableLateralOffset);
      pushBridgeSpot(tRight - nearOffset, nearY + 1.0, spec.cableLateralOffset);

      const qSpan = (tRight - tLeft) * 0.25;
      const qY = saddleY - (saddleY - spec.cableMidSagY) * 0.75;
      pushBridgeSpot(-qSpan, qY + 1.0, -spec.cableLateralOffset);
      pushBridgeSpot(-qSpan, qY + 1.0, spec.cableLateralOffset);
      pushBridgeSpot(qSpan, qY + 1.0, -spec.cableLateralOffset);
      pushBridgeSpot(qSpan, qY + 1.0, spec.cableLateralOffset);
      pushBridgeSpot(0, spec.cableMidSagY + 1.0, 0);
    }

    // 4. Cantilever Truss Upper-Chord Swing-Anchor Colliders (Queensboro Bridge!)
    if (spec.isCantilever && spec.towerPositions.length === 4) {
      const [t0, t1, t2, t3] = spec.towerPositions;
      const spans: ReadonlyArray<readonly [number, number, number]> = [
        [t0, t1, 60.0], // West East River channel
        [t1, t2, 74.0], // Roosevelt Island crossing
        [t2, t3, 62.0], // East East River channel
      ];
      for (const [a0, a1, midY] of spans) {
        const segs = 5;
        for (const side of [-1, 1] as const) {
          const cross = side * spec.cableLateralOffset;
          for (let s = 0; s < segs; s++) {
            const u0 = s / segs;
            const u1 = (s + 1) / segs;
            const um = (u0 + u1) * 0.5;
            const p0 = a0 + (a1 - a0) * u0;
            const p1 = a0 + (a1 - a0) * u1;
            const chordY =
              spec.towerHeight - 4.0 * (spec.towerHeight - midY) * um * (1 - um);
            const [ax, az] = toLocal(p0, cross);
            const [bx, bz] = toLocal(p1, cross);
            colliders.push(
              createColliderFromLocalPolygon(
                nextId++,
                pl,
                makeOrientedSegmentPts(ax, az, bx, bz, 2.2),
                chordY - 3.0,
                chordY + 3.0,
                FLAG_SPIRE
              )
            );
          }
        }
        pushBridgeSpot((a0 + a1) * 0.5, midY + 1.5, 0);
      }
    }

    return nextId;
  }

  private disposeDetachedGLTF(gltf: GLTF): void {
    const geoms = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.geometry && !geoms.has(obj.geometry)) {
        geoms.add(obj.geometry);
        obj.geometry.dispose();
      }
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of list) {
        if (m && !mats.has(m)) {
          mats.add(m);
          if (m instanceof THREE.MeshStandardMaterial) {
            const maps: Array<THREE.Texture | null> = [
              m.map,
              m.normalMap,
              m.roughnessMap,
              m.metalnessMap,
              m.emissiveMap,
              m.aoMap,
              m.alphaMap,
              m.bumpMap,
              m.lightMap,
            ];
            for (const t of maps) {
              if (t && !texs.has(t)) {
                texs.add(t);
                t.dispose();
              }
            }
          }
          m.dispose();
        }
      }
    });
  }
}
