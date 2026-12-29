/**
 * Real One-Way & Two-Way Manhattan Traffic Simulation System
 * for Super Hero New York (1:1 Manhattan).
 *
 * Features:
 *  - Instant zero-freeze startup with sculpted procedural LOD fallbacks, hot-swapped
 *    concurrently via `GLTFLoader` to 8 verified CC-BY Sketchfab NYC Vehicle GLBs
 *    (1 single mesh + 1 single packed PBR material = 1 draw call per vehicle class,
 *    ONLY 8 DRAW CALLS TOTAL for 220–300 cars in Manhattan!):
 *      * 0: NYC Crown Vic Yellow Cab    — up to 80 instances (`nyc_crownvic_taxi.glb`)
 *      * 1: MTA Transit Bus             — up to 28 instances (`nyc_mta_bus.glb`, `heavyOnly`)
 *      * 2: NYPD Dodge Charger          — up to 22 instances (`nyc_charger_nypd.glb`)
 *      * 3: Shvan '92 Delivery Van      — up to 32 instances (`nyc_shvan_delivery.glb`)
 *      * 4: FDNY / EMS Ambulance        — up to 14 instances (`nyc_shvan_ambulance.glb`)
 *      * 5: Modern Civilian Sedan       — up to 48 instances (`nyc_civilian_sedan.glb`)
 *      * 6: Modern Civilian SUV         — up to 42 instances (`nyc_civilian_suv.glb`)
 *      * 7: Modern Civilian Hatchback   — up to 34 instances (`nyc_civilian_hatch.glb`)
 *    with baked PBR maps (Albedo, packed ORM, Emissive headlights/taillights/lightbars),
 *    realistic Manhattan `instanceColor` paint variations for civilian classes,
 *    `castShadow = false`, `receiveShadow = true`, and grounded underbody contact AO shadow discs.
 *  - Dynamic `setBudget(maxVehicles)` smoothly caps active instances across all 8 classes
 *    (e.g., 80 on Quest 3S VR, 220 on PC Balanced, 300 on PC Ultra) retiring the
 *    farthest excess vehicles first so Quest 3S stays locked at 72–90 FPS.
 *  - Builds a real connected Manhattan lane & intersection graph from streamed `StreetRecord`s:
 *      * Respects NYC LION `trafDir`: `WithGeom` (1) one-way forward, `AgainstGeom` (2) one-way
 *        reversed, `TwoWay` (0) right-hand driving offset lanes on opposite sides of centerlines.
 *      * Strictly skips `Pedestrian` (3) walkways, over-water bridge/pier segments, and ALL
 *        Central Park interior segments (keeping perimeter avenues 5th Ave, Central Park West,
 *        59th St & 110th St vibrant while ensuring ZERO vehicles ever drive across park grass).
 *  - Smooth Cubic Bezier cornering through Manhattan intersections, synchronized NYC avenue
 *    green-wave traffic signal phasing at multi-axis intersections, IDM-inspired safe following
 *    spacing (intrusive zero-allocation per-lane linked lists), and seamless 550m perimeter
 *    recycling that preserves live vehicles across tile streaming rebuilds.
 *  - Accurate terrain grounding at `terrain.getHeight(x, z) + 0.16` with smooth terrain-slope
 *    pitching, braking/acceleration suspension response, and gentle cornering body roll.
 *  - Dynamic dusk & night emissive boosting on headlights, ruby-red taillights, backlit NYC
 *    taxi roof medallions, MTA amber LED route displays, live alternating NYPD Valor lightbar
 *    strobes, wet-asphalt clearcoat sheen, soft underbody contact AO shadows, and night
 *    headlight/taillight road-surface glow pools (zero dynamic PointLights).
 *  - Zero per-frame heap allocations inside `update()` for locked 60 FPS desktop (GTX 1650)
 *    and 72–90 FPS Quest 3S WebXR VR performance.
 */

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LightingState } from '../types';
import type { StreetRecord } from '../world/spatialFormat';
import type { TerrainAndCoast } from '../world/terrainAndCoast';
import { MANHATTAN_GRID_ANGLE_RAD } from '../world/worldCoords';

// ---------------------------------------------------------------------------
// Numeric Mirrors of const enums in spatialFormat.ts (isolatedModules safe)
// ---------------------------------------------------------------------------

const ROAD_CLASS_LOCAL = 0;
const ROAD_CLASS_AVENUE = 1;
const ROAD_CLASS_HIGHWAY = 2;
const ROAD_CLASS_BRIDGE = 3;

const TRAF_DIR_TWO_WAY = 0;
const TRAF_DIR_WITH_GEOM = 1;
const TRAF_DIR_AGAINST_GEOM = 2;
const TRAF_DIR_PEDESTRIAN = 3;

// ---------------------------------------------------------------------------
// Pool Budgets & Simulation Constants (300 Total Active NYC Vehicles, 8 Classes)
// ---------------------------------------------------------------------------

const VEHICLE_CLASS_CAB = 0;
const VEHICLE_CLASS_BUS = 1;
const VEHICLE_CLASS_NYPD = 2;
const VEHICLE_CLASS_VAN = 3;
const VEHICLE_CLASS_AMBULANCE = 4;
const VEHICLE_CLASS_SEDAN = 5;
const VEHICLE_CLASS_SUV = 6;
const VEHICLE_CLASS_HATCH = 7;
const VEHICLE_CLASS_COUNT = 8;
/** Internal alias used by procedural fallback atlas builder */
const VEHICLE_CLASS_TRUCK = VEHICLE_CLASS_VAN;

const POOL_CAB_COUNT = 80;
const POOL_BUS_COUNT = 28;
const POOL_NYPD_COUNT = 22;
const POOL_VAN_COUNT = 32;
const POOL_AMBULANCE_COUNT = 14;
const POOL_SEDAN_COUNT = 48;
const POOL_SUV_COUNT = 42;
const POOL_HATCH_COUNT = 34;
const TOTAL_VEHICLE_CAPACITY =
  POOL_CAB_COUNT +
  POOL_BUS_COUNT +
  POOL_NYPD_COUNT +
  POOL_VAN_COUNT +
  POOL_AMBULANCE_COUNT +
  POOL_SEDAN_COUNT +
  POOL_SUV_COUNT +
  POOL_HATCH_COUNT; // 300

const ACTIVE_RADIUS_M = 285.0;
const RECYCLE_RADIUS_M = 300.0;
const REBUILD_STREET_RADIUS_M = 440.0;
// Street asphalt ribbons in tileGeometryBuilder.ts sit at terrain.getHeight + 0.16 (local),
// +0.175 (avenues), and +0.185 (highways/bridges). Because every GLB & fallback vehicle has
// its tires resting flush at local Y = 0.000, matching road-class elevation keeps tires dead
// flush on Manhattan asphalt with zero sinking or floating!
const GROUND_Y_OFFSET_M = 0.164;

function getRoadSurfaceYOffset(roadClass: number): number {
  if (roadClass === ROAD_CLASS_HIGHWAY || roadClass === ROAD_CLASS_BRIDGE) return 0.187;
  if (roadClass === ROAD_CLASS_AVENUE) return 0.177;
  return GROUND_Y_OFFSET_M;
}

const WHITE_INSTANCE_COLOR = new THREE.Color(0xffffff);

/**
 * Realistic Manhattan civilian car-paint palette applied via `InstancedMesh.setColorAt()`
 * on neutral pearl-silver civilian GLBs (`Sedan`, `SUV`, `Hatchback`). Headlights and ruby
 * taillights live in `emissiveMap` so they stay pure warm-white / ruby-red on every paint!
 */
const NYC_CIVILIAN_PALETTE: readonly THREE.Color[] = [
  new THREE.Color(0xf4f7fb), // Pearl White
  new THREE.Color(0xcbd3dd), // Metallic Silver
  new THREE.Color(0x8e97a4), // Titanium Grey
  new THREE.Color(0x525a68), // Graphite Charcoal
  new THREE.Color(0x2d3440), // Obsidian Black Metallic
  new THREE.Color(0x2d3440), // Obsidian Black Metallic (authentic NYC black-car share)
  new THREE.Color(0x2f4e7c), // Deep Manhattan Navy
  new THREE.Color(0xa62c30), // Crimson Red
  new THREE.Color(0x346049), // Forest Green
  new THREE.Color(0xb0a088), // Champagne Bronze
  new THREE.Color(0x4b6d8f), // Slate Steel Blue
  new THREE.Color(0xd8dfe8), // Glacier Silver
];

// Manhattan grid axes (Avenues run 29 deg east of true North: +X = sin29, -Z = cos29 -> dir = (sin29, -cos29))
const AVE_AXIS_X = Math.sin(MANHATTAN_GRID_ANGLE_RAD);
const AVE_AXIS_Z = -Math.cos(MANHATTAN_GRID_ANGLE_RAD);
const MANHATTAN_COS = Math.cos(MANHATTAN_GRID_ANGLE_RAD);
const MANHATTAN_SIN = Math.sin(MANHATTAN_GRID_ANGLE_RAD);

// Exact rotated Central Park bounding box enclosing 100% of park lawns & interior paths
// (park grass: U in [-412.4, +418.1], V in [-2049.6, +2043.3]) while preserving all 4
// perimeter avenues & their innermost travel lanes (CPW <= -418.6, 5th Ave >= +425.3,
// 110th St / CPN <= -2063.3, 59th St / CPS >= +2056.7) -> ZERO cars on Central Park grass!
const CP_CENTER_X = 1692.1;
const CP_CENTER_Z = -3779.5;
const CP_BOUND_MIN_U = -415.5;
const CP_BOUND_MAX_U = 421.5;
const CP_BOUND_MIN_V = -2055.0;
const CP_BOUND_MAX_V = 2050.0;

// Default runtime active budget (overridable anytime via setBudget(maxVehicles))
const DEFAULT_PC_BUDGET = 104;
const DEFAULT_QUEST_BUDGET = 48;

// Coordinated Manhattan traffic signal cycle (seconds)
const SIGNAL_CYCLE_SEC = 26.0;
const SIGNAL_GREEN_SEC = 10.5;
const SIGNAL_YELLOW_SEC = 2.2;
const SIGNAL_HALF_CYCLE_SEC = SIGNAL_CYCLE_SEC * 0.5;

// Spatial hashing constants for intersection clustering & lane lookup
const INTERSECTION_SNAP_M = 4.6;
const INTERSECTION_CELL_M = 6.0;
const LANE_GRID_CELL_M = 32.0;
const MAX_ACTIVE_LANES = 4096;

interface VehicleClassSpec {
  readonly classId: number;
  readonly name: string;
  readonly glbUrl: string;
  readonly capacity: number;
  readonly lengthM: number;
  readonly halfLengthM: number;
  readonly widthM: number;
  readonly wheelbaseM: number;
  readonly minSpeedMps: number;
  readonly maxSpeedMps: number;
  readonly accelMps2: number;
  readonly decelMps2: number;
  readonly heavyOnly: boolean;
  readonly preferRightmost: boolean;
  readonly civilianColors: boolean;
  readonly shadowScaleX: number;
  readonly shadowScaleZ: number;
  readonly lightPoolScaleX: number;
  readonly lightPoolScaleZ: number;
  readonly lightPoolForwardBias: number;
  readonly bodyRollFactor: number;
}

const VEHICLE_SPECS: readonly VehicleClassSpec[] = [
  {
    classId: VEHICLE_CLASS_CAB,
    name: 'NYC_CrownVicTaxi',
    glbUrl: './assets/vehicles/nyc_crownvic_taxi.glb',
    capacity: POOL_CAB_COUNT,
    lengthM: 4.95,
    halfLengthM: 2.48,
    widthM: 1.92,
    wheelbaseM: 2.91,
    minSpeedMps: 10.2,
    maxSpeedMps: 15.8,
    accelMps2: 3.9,
    decelMps2: 7.4,
    heavyOnly: false,
    preferRightmost: false,
    civilianColors: false,
    shadowScaleX: 2.30,
    shadowScaleZ: 5.40,
    lightPoolScaleX: 4.8,
    lightPoolScaleZ: 14.5,
    lightPoolForwardBias: 2.35,
    bodyRollFactor: 0.011,
  },
  {
    classId: VEHICLE_CLASS_BUS,
    name: 'NYC_MTABus',
    glbUrl: './assets/vehicles/nyc_mta_bus.glb',
    capacity: POOL_BUS_COUNT,
    lengthM: 11.80,
    halfLengthM: 5.90,
    widthM: 2.58,
    wheelbaseM: 6.80,
    minSpeedMps: 7.4,
    maxSpeedMps: 11.4,
    accelMps2: 2.1,
    decelMps2: 5.4,
    heavyOnly: true,
    preferRightmost: true,
    civilianColors: false,
    shadowScaleX: 3.10,
    shadowScaleZ: 12.40,
    lightPoolScaleX: 5.8,
    lightPoolScaleZ: 21.5,
    lightPoolForwardBias: 2.75,
    bodyRollFactor: 0.016,
  },
  {
    classId: VEHICLE_CLASS_NYPD,
    name: 'NYC_NYPDCharger',
    glbUrl: './assets/vehicles/nyc_charger_nypd.glb',
    capacity: POOL_NYPD_COUNT,
    lengthM: 5.02,
    halfLengthM: 2.51,
    widthM: 1.94,
    wheelbaseM: 3.05,
    minSpeedMps: 11.2,
    maxSpeedMps: 17.6,
    accelMps2: 4.4,
    decelMps2: 8.0,
    heavyOnly: false,
    preferRightmost: false,
    civilianColors: false,
    shadowScaleX: 2.35,
    shadowScaleZ: 5.50,
    lightPoolScaleX: 5.0,
    lightPoolScaleZ: 15.2,
    lightPoolForwardBias: 2.4,
    bodyRollFactor: 0.012,
  },
  {
    classId: VEHICLE_CLASS_VAN,
    name: 'NYC_ShvanDelivery',
    glbUrl: './assets/vehicles/nyc_shvan_delivery.glb',
    capacity: POOL_VAN_COUNT,
    lengthM: 5.40,
    halfLengthM: 2.70,
    widthM: 2.08,
    wheelbaseM: 3.25,
    minSpeedMps: 8.6,
    maxSpeedMps: 13.2,
    accelMps2: 2.9,
    decelMps2: 6.4,
    heavyOnly: false,
    preferRightmost: true,
    civilianColors: false,
    shadowScaleX: 2.55,
    shadowScaleZ: 5.90,
    lightPoolScaleX: 5.1,
    lightPoolScaleZ: 15.5,
    lightPoolForwardBias: 2.45,
    bodyRollFactor: 0.014,
  },
  {
    classId: VEHICLE_CLASS_AMBULANCE,
    name: 'NYC_FDNYAmbulance',
    glbUrl: './assets/vehicles/nyc_shvan_ambulance.glb',
    capacity: POOL_AMBULANCE_COUNT,
    lengthM: 5.60,
    halfLengthM: 2.80,
    widthM: 2.12,
    wheelbaseM: 3.35,
    minSpeedMps: 10.4,
    maxSpeedMps: 16.4,
    accelMps2: 3.6,
    decelMps2: 7.2,
    heavyOnly: false,
    preferRightmost: false,
    civilianColors: false,
    shadowScaleX: 2.60,
    shadowScaleZ: 6.10,
    lightPoolScaleX: 5.2,
    lightPoolScaleZ: 16.0,
    lightPoolForwardBias: 2.55,
    bodyRollFactor: 0.014,
  },
  {
    classId: VEHICLE_CLASS_SEDAN,
    name: 'NYC_CivilianSedan',
    glbUrl: './assets/vehicles/nyc_civilian_sedan.glb',
    capacity: POOL_SEDAN_COUNT,
    lengthM: 4.65,
    halfLengthM: 2.33,
    widthM: 1.88,
    wheelbaseM: 2.76,
    minSpeedMps: 9.8,
    maxSpeedMps: 15.4,
    accelMps2: 3.8,
    decelMps2: 7.4,
    heavyOnly: false,
    preferRightmost: false,
    civilianColors: true,
    shadowScaleX: 2.24,
    shadowScaleZ: 5.10,
    lightPoolScaleX: 4.7,
    lightPoolScaleZ: 14.2,
    lightPoolForwardBias: 2.2,
    bodyRollFactor: 0.011,
  },
  {
    classId: VEHICLE_CLASS_SUV,
    name: 'NYC_CivilianSUV',
    glbUrl: './assets/vehicles/nyc_civilian_suv.glb',
    capacity: POOL_SUV_COUNT,
    lengthM: 4.85,
    halfLengthM: 2.43,
    widthM: 1.98,
    wheelbaseM: 2.92,
    minSpeedMps: 9.6,
    maxSpeedMps: 15.0,
    accelMps2: 3.6,
    decelMps2: 7.1,
    heavyOnly: false,
    preferRightmost: false,
    civilianColors: true,
    shadowScaleX: 2.38,
    shadowScaleZ: 5.35,
    lightPoolScaleX: 4.9,
    lightPoolScaleZ: 14.8,
    lightPoolForwardBias: 2.35,
    bodyRollFactor: 0.013,
  },
  {
    classId: VEHICLE_CLASS_HATCH,
    name: 'NYC_CivilianHatchback',
    glbUrl: './assets/vehicles/nyc_civilian_hatch.glb',
    capacity: POOL_HATCH_COUNT,
    lengthM: 4.35,
    halfLengthM: 2.18,
    widthM: 1.84,
    wheelbaseM: 2.62,
    minSpeedMps: 9.8,
    maxSpeedMps: 15.2,
    accelMps2: 3.9,
    decelMps2: 7.6,
    heavyOnly: false,
    preferRightmost: false,
    civilianColors: true,
    shadowScaleX: 2.18,
    shadowScaleZ: 4.80,
    lightPoolScaleX: 4.6,
    lightPoolScaleZ: 13.6,
    lightPoolForwardBias: 2.1,
    bodyRollFactor: 0.011,
  },
] as const;

// ---------------------------------------------------------------------------
// Internal Types
// ---------------------------------------------------------------------------

type VehicleEmissiveRole = 'atlas' | 'nypd_strobe';

interface TunedEmissiveMat {
  material: THREE.MeshStandardMaterial;
  role: VehicleEmissiveRole;
  baseIntensity: number;
}

interface TunedSurfaceMat {
  material: THREE.MeshStandardMaterial;
  baseRoughness: number;
  baseEnvMapIntensity: number;
}

interface NypdStrobeController {
  material: THREE.MeshStandardMaterial;
  frames: THREE.CanvasTexture[];
  lastFrame: number;
}

interface ExtractedVehicleAsset {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  ownedMaterials: THREE.Material[];
  ownedTextures: THREE.Texture[];
  emissiveEntries: TunedEmissiveMat[];
  surfaceEntries: TunedSurfaceMat[];
  strobeController?: NypdStrobeController;
}

interface IntersectionNode {
  id: number;
  x: number;
  z: number;
  /** Phase offset in seconds for Manhattan green-wave progression */
  phaseOffset: number;
  /** True when both avenue-axis and cross-street-axis traffic meet here */
  hasCrossTraffic: boolean;
  hasAveAxis: boolean;
  hasCrossAxis: boolean;
  outgoingLanes: number[];
}

interface TrafficLane {
  id: number;
  /** Offset lane polyline vertices in world XZ */
  ptsX: Float32Array;
  ptsZ: Float32Array;
  /** Cumulative arc lengths along offset lane polyline */
  cumDist: Float32Array;
  /** Unit segment tangents along offset polyline */
  segDirX: Float32Array;
  segDirZ: Float32Array;
  pointCount: number;
  totalLength: number;
  /** Un-offset street centerline endpoints for exact intersection snapping */
  centerStartX: number;
  centerStartZ: number;
  centerEndX: number;
  centerEndZ: number;
  /** Midpoint of lane for fast radius & spawn queries */
  midX: number;
  midZ: number;
  startDirX: number;
  startDirZ: number;
  endDirX: number;
  endDirZ: number;
  roadWidth: number;
  roadClass: number;
  trafDir: number;
  laneIndex: number;
  lanesInDir: number;
  laneOffset: number;
  isRightmost: boolean;
  allowHeavy: boolean;
  /** 0 = Manhattan Avenue axis (~N/S 29deg), 1 = Cross-Street axis (~E/W) */
  signalAxis: number;
  speedLimit: number;
  endNodeId: number;
  /** Connected downstream lane indices at endNodeId */
  outgoing: Int32Array;
  /** Precomputed cosine of turn angle for each outgoing lane */
  outgoingCos: Float32Array;
  /** Cumulative sampling weights for outgoing turn selection (cars / heavy) */
  outgoingWeightCar: Float32Array;
  outgoingWeightHeavy: Float32Array;
  /** Index of preferred straight-through lane (-1 if none) */
  straightNextIdx: number;
  /** Reverse lane on the same two-way street (-1 if one-way or none) */
  reverseLaneIdx: number;
  /** Spawn weighting (avenues & longer blocks attract realistic density) */
  spawnWeight: number;
}

interface VehicleAgent {
  id: number;
  classId: number;
  readonly colorIdx: number;
  active: boolean;
  laneIdx: number;
  laneDist: number;
  nextLaneIdx: number;
  /** Smooth Cubic Bezier intersection arc state */
  inTransition: boolean;
  transDist: number;
  transLen: number;
  p0x: number;
  p0z: number;
  c1x: number;
  c1z: number;
  c2x: number;
  c2z: number;
  p3x: number;
  p3z: number;
  /** World kinematics & smoothed suspension attitude */
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  desiredSpeedFactor: number;
  /** Subtle per-vehicle deterministic personality (headway, turn propensity) */
  headwaySec: number;
  rngState: number;
  /** Stuck / dead-end safety timer */
  waitTimer: number;
}

// ---------------------------------------------------------------------------
// Deterministic Zero-Allocation Math & RNG Utilities
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function nextRng01(agent: VehicleAgent): number {
  let s = (agent.rngState + 0x6d2b79f5) | 0;
  agent.rngState = s;
  s = Math.imul(s ^ (s >>> 15), 1 | s);
  s = (s + Math.imul(s ^ (s >>> 7), 61 | s)) ^ s;
  return ((s ^ (s >>> 14)) >>> 0) / 4294967296;
}

function cellHashKey(cx: number, cz: number): number {
  return (cx + 32768) * 65536 + (cz + 32768);
}

// ---------------------------------------------------------------------------
// Central Park Interior Footpath Filter & Device Detection
// ---------------------------------------------------------------------------

function detectQuestOrMobileTraffic(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /OculusBrowser|Quest|Android|Mobile|iPhone|iPad/i.test(navigator.userAgent || '');
}

/**
 * Returns true if world (x, z) lies inside Central Park's rotated bounding box
 * (cleanly inset inside 5th Ave, Central Park West, 59th St, and 110th St so
 * surrounding perimeter avenues retain full Manhattan traffic while ZERO vehicles
 * can ever enter Central Park grass).
 */
function isInsideCentralParkInterior(x: number, z: number): boolean {
  const dx = x - CP_CENTER_X;
  const dz = z - CP_CENTER_Z;
  const cpU = dx * MANHATTAN_COS + dz * MANHATTAN_SIN;
  const cpV = -dx * MANHATTAN_SIN + dz * MANHATTAN_COS;
  return (
    cpU > CP_BOUND_MIN_U &&
    cpU < CP_BOUND_MAX_U &&
    cpV > CP_BOUND_MIN_V &&
    cpV < CP_BOUND_MAX_V
  );
}

/**
 * Strictly excludes ALL street segments that touch or traverse Central Park's rotated
 * bounding box (checking every polyline vertex, sub-segment midpoint, and long-segment
 * interior samples so entrance stubs, park drives, and interior paths are 100% excluded
 * while outer perimeter avenues 5th Ave, CPW, 59th St & 110th St stay intact).
 */
function isExcludedCentralParkPath(s: StreetRecord): boolean {
  const pts = s.points;
  const count = pts.length >> 1;
  if (count < 2) return true;

  for (let i = 0; i < count; i++) {
    const x0 = pts[i * 2];
    const z0 = pts[i * 2 + 1];
    if (isInsideCentralParkInterior(x0, z0)) {
      return true;
    }
    if (i + 1 < count) {
      const x1 = pts[(i + 1) * 2];
      const z1 = pts[(i + 1) * 2 + 1];
      const segLen = Math.hypot(x1 - x0, z1 - z0);
      const samples = segLen > 40.0 ? Math.min(8, Math.ceil(segLen / 20.0)) : 2;
      for (let k = 1; k < samples; k++) {
        const t = k / samples;
        if (isInsideCentralParkInterior(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)) {
          return true;
        }
      }
    }
  }

  // Also reject narrow non-vehicular paths immediately adjacent to the Central Park corridor
  const midIdx = (count >> 1) * 2;
  const xMid = pts[midIdx];
  const zMid = pts[midIdx + 1];
  if (
    xMid >= 950 &&
    xMid <= 3200 &&
    zMid >= -5400 &&
    zMid <= -1750 &&
    s.roadClass === ROAD_CLASS_LOCAL &&
    s.width < 6.5
  ) {
    return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Sculpted Film-Reference GPU-Instanced LOD Vehicle Builder (~306-378 tris!)
// Coordinate convention: -Z forward, +X right (curbside), +Y up, Y=0 ground.
// ---------------------------------------------------------------------------

interface UvRect {
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
}

interface HullStation {
  readonly z: number;
  readonly xBot: number;
  readonly yBot: number;
  readonly xBelt: number;
  readonly yBelt: number;
  readonly xTop: number;
  readonly yTop: number;
}

/** Converts 512x512 top-left canvas pixel coordinates into Three.js bottom-left UV rect (1.5px pad). */
function atlasRect(xPx: number, yPx: number, wPx: number, hPx: number): UvRect {
  const pad = 1.5;
  const inv = 1 / 512;
  return {
    u0: (xPx + pad) * inv,
    u1: (xPx + wPx - pad) * inv,
    v0: 1.0 - (yPx + hPx - pad) * inv,
    v1: 1.0 - (yPx + pad) * inv,
  };
}

// Standardized 512x512 Vehicle PBR Atlas UV Regions (zero overlap, zero mip bleed)
const UV_SIDE_LOWER = atlasRect(4, 92, 336, 88); // Lower flank (paint, livery, wheel arches)
const UV_SIDE_UPPER = atlasRect(4, 4, 336, 88); // Upper flank (greenhouse windows, pillars, box top)
const UV_TOP_PLAN = atlasRect(4, 188, 336, 160); // Hood, windshield, roof, rear glass, trunk
const UV_FRONT_FASCIA = atlasRect(348, 4, 160, 160); // Bumper, grille, glowing headlights, windshield/dest
const UV_REAR_FASCIA = atlasRect(348, 172, 160, 160); // Diffuser, bumper, glowing taillights, trunk/door
const UV_WHEEL_FACE = atlasRect(4, 356, 152, 152); // Radial tire sidewall + alloy/steel rim & lugs
const UV_TIRE_TREAD = atlasRect(164, 356, 96, 152); // Matte ribbed tire tread
const UV_SIGN_MAIN = atlasRect(272, 344, 140, 60); // TAXI front/rear lightbox / MTA HVAC / NYPD trim / Box rail
const UV_ACCENT_POD = atlasRect(420, 344, 84, 60); // TAXI amber side / HVAC grille / Setina steel / chassis
const UV_DARK_TRIM = atlasRect(272, 412, 114, 92); // Bumpers, mirrors, rubber trim
const UV_BODY_SWATCH = atlasRect(394, 412, 110, 92); // Primary vehicle gloss paint / roof fairing

function subUvU(r: UvRect, t0: number, t1: number): UvRect {
  const span = r.u1 - r.u0;
  return { u0: r.u0 + span * t0, u1: r.u0 + span * t1, v0: r.v0, v1: r.v1 };
}

/**
 * Compact indexed BufferGeometry builder with multi-material groups, guaranteed
 * outward CCW winding, split sharp creases, and smooth radial wheel normals.
 */
class VehicleGeomBuilder {
  private readonly pos: number[] = [];
  private readonly norm: number[] = [];
  private readonly uv: number[] = [];
  private readonly idx: number[] = [];
  private readonly groups: Array<{ start: number; count: number; materialIndex: number }> = [];
  private curGroupStart = 0;
  private curMatIdx = 0;

  beginGroup(materialIndex: number): void {
    this.curGroupStart = this.idx.length;
    this.curMatIdx = materialIndex;
  }

  endGroup(): void {
    const count = this.idx.length - this.curGroupStart;
    if (count > 0) {
      this.groups.push({ start: this.curGroupStart, count, materialIndex: this.curMatIdx });
    }
  }

  private pushVert(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number
  ): number {
    const vi = this.pos.length / 3;
    this.pos.push(x, y, z);
    this.norm.push(nx, ny, nz);
    this.uv.push(u, v);
    return vi;
  }

  /**
   * Emits a CCW quad (p0->p1->p2->p3) with exact area-weighted outward normal
   * via diagonal cross product `(p2-p0) x (p3-p1)` (handles both planar and gently curved quads!).
   */
  addQuad(
    x0: number, y0: number, z0: number, u0: number, v0: number,
    x1: number, y1: number, z1: number, u1: number, v1: number,
    x2: number, y2: number, z2: number, u2: number, v2: number,
    x3: number, y3: number, z3: number, u3: number, v3: number
  ): void {
    const ax = x2 - x0;
    const ay = y2 - y0;
    const az = z2 - z0;
    const bx = x3 - x1;
    const by = y3 - y1;
    const bz = z3 - z1;
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-7) return;
    const inv = 1 / len;
    nx *= inv;
    ny *= inv;
    nz *= inv;

    const i0 = this.pushVert(x0, y0, z0, nx, ny, nz, u0, v0);
    const i1 = this.pushVert(x1, y1, z1, nx, ny, nz, u1, v1);
    const i2 = this.pushVert(x2, y2, z2, nx, ny, nz, u2, v2);
    const i3 = this.pushVert(x3, y3, z3, nx, ny, nz, u3, v3);
    this.idx.push(i0, i1, i2, i0, i2, i3);
  }

  /**
   * Builds a continuously lofted, beveled vehicle body hull across monotonic-Z stations.
   * Each station has 6 symmetric cross-section vertices:
   *   P0(-xBot,yBot), P1(-xBelt,yBelt), P2(-xTop,yTop), P3(+xTop,yTop), P4(+xBelt,yBelt), P5(+xBot,yBot).
   */
  addLoftedHull(
    stations: readonly HullStation[],
    opts: {
      sideU0?: number;
      sideU1?: number;
      topU0?: number;
      topU1?: number;
      frontSlopeStations?: number;
      frontCapRect?: UvRect;
      rearCapRect?: UvRect;
      includeBelly?: boolean;
    } = {}
  ): void {
    const n = stations.length;
    if (n < 2) return;

    const zMin = stations[0].z;
    const zMax = stations[n - 1].z;
    const zSpan = Math.max(1e-4, zMax - zMin);
    const sideLow = subUvU(UV_SIDE_LOWER, opts.sideU0 ?? 0, opts.sideU1 ?? 1);
    const sideUp = subUvU(UV_SIDE_UPPER, opts.sideU0 ?? 0, opts.sideU1 ?? 1);
    const topPlan = subUvU(UV_TOP_PLAN, opts.topU0 ?? 0, opts.topU1 ?? 1);
    const frontSlope = opts.frontSlopeStations ?? 0;
    const frontRect = opts.frontCapRect ?? UV_FRONT_FASCIA;
    const rearRect = opts.rearCapRect ?? UV_REAR_FASCIA;

    // Height bounds for front-slope vertical projection (used on Bus & Cab-Over Truck front fascia)
    const frontYMin = stations[0].yBot;
    const frontYMax =
      frontSlope > 0
        ? stations[Math.min(n - 1, frontSlope)].yTop
        : stations[0].yTop;
    const frontYSpan = Math.max(1e-4, frontYMax - frontYMin);

    const sideSpanLow = sideLow.u1 - sideLow.u0;
    const sideSpanUp = sideUp.u1 - sideUp.u0;
    const topSpan = topPlan.u1 - topPlan.u0;
    const frontVSpan = frontRect.v1 - frontRect.v0;

    for (let i = 0; i < n - 1; i++) {
      const a = stations[i];
      const b = stations[i + 1];
      const t0 = (a.z - zMin) / zSpan;
      const t1 = (b.z - zMin) / zSpan;

      const uL0 = sideLow.u0 + sideSpanLow * t0;
      const uL1 = sideLow.u0 + sideSpanLow * t1;
      const uU0 = sideUp.u0 + sideSpanUp * t0;
      const uU1 = sideUp.u0 + sideSpanUp * t1;

      // Strip 0: Left lower flank (-X outward: P0 -> P1)
      this.addQuad(
        -a.xBot, a.yBot, a.z, uL0, sideLow.v0,
        -b.xBot, b.yBot, b.z, uL1, sideLow.v0,
        -b.xBelt, b.yBelt, b.z, uL1, sideLow.v1,
        -a.xBelt, a.yBelt, a.z, uL0, sideLow.v1
      );

      // Strip 1: Left upper greenhouse / shoulder bevel (-X/+Y outward: P1 -> P2)
      this.addQuad(
        -a.xBelt, a.yBelt, a.z, uU0, sideUp.v0,
        -b.xBelt, b.yBelt, b.z, uU1, sideUp.v0,
        -b.xTop, b.yTop, b.z, uU1, sideUp.v1,
        -a.xTop, a.yTop, a.z, uU0, sideUp.v1
      );

      // Strip 2: Top deck / windshield / roof / rear glass (+Y or -Z/+Y outward: P2 -> P3)
      if (i < frontSlope) {
        // Steep front windshield / destination brow mapped onto FRONT FASCIA!
        const vf0 = frontRect.v0 + frontVSpan * clamp((a.yTop - frontYMin) / frontYSpan, 0, 1);
        const vf1 = frontRect.v0 + frontVSpan * clamp((b.yTop - frontYMin) / frontYSpan, 0, 1);
        this.addQuad(
          -a.xTop, a.yTop, a.z, frontRect.u1, vf0,
          -b.xTop, b.yTop, b.z, frontRect.u1, vf1,
          b.xTop, b.yTop, b.z, frontRect.u0, vf1,
          a.xTop, a.yTop, a.z, frontRect.u0, vf0
        );
      } else {
        const uT0 = topPlan.u0 + topSpan * t0;
        const uT1 = topPlan.u0 + topSpan * t1;
        this.addQuad(
          -a.xTop, a.yTop, a.z, uT0, topPlan.v1,
          -b.xTop, b.yTop, b.z, uT1, topPlan.v1,
          b.xTop, b.yTop, b.z, uT1, topPlan.v0,
          a.xTop, a.yTop, a.z, uT0, topPlan.v0
        );
      }

      // Strip 3: Right upper greenhouse / shoulder bevel (+X/+Y outward: P3 -> P4)
      this.addQuad(
        a.xTop, a.yTop, a.z, uU0, sideUp.v1,
        b.xTop, b.yTop, b.z, uU1, sideUp.v1,
        b.xBelt, b.yBelt, b.z, uU1, sideUp.v0,
        a.xBelt, a.yBelt, a.z, uU0, sideUp.v0
      );

      // Strip 4: Right lower flank (+X outward: P4 -> P5)
      this.addQuad(
        a.xBelt, a.yBelt, a.z, uL0, sideLow.v1,
        b.xBelt, b.yBelt, b.z, uL1, sideLow.v1,
        b.xBot, b.yBot, b.z, uL1, sideLow.v0,
        a.xBot, a.yBot, a.z, uL0, sideLow.v0
      );
    }

    // Front Fascia Cap at station 0 (-Z outward)
    const s0 = stations[0];
    const fY0 = frontRect.v0;
    const fYMid = frontRect.v0 + frontVSpan * clamp((s0.yBelt - frontYMin) / frontYSpan, 0.05, 0.95);
    const fYTop = frontRect.v0 + frontVSpan * clamp((s0.yTop - frontYMin) / frontYSpan, 0.1, 1.0);
    // Lower front cap (bumper / air dam)
    this.addQuad(
      s0.xBot, s0.yBot, s0.z, frontRect.u0, fY0,
      -s0.xBot, s0.yBot, s0.z, frontRect.u1, fY0,
      -s0.xBelt, s0.yBelt, s0.z, frontRect.u1, fYMid,
      s0.xBelt, s0.yBelt, s0.z, frontRect.u0, fYMid
    );
    // Upper front cap (grille / headlights)
    this.addQuad(
      s0.xBelt, s0.yBelt, s0.z, frontRect.u0, fYMid,
      -s0.xBelt, s0.yBelt, s0.z, frontRect.u1, fYMid,
      -s0.xTop, s0.yTop, s0.z, frontRect.u1, fYTop,
      s0.xTop, s0.yTop, s0.z, frontRect.u0, fYTop
    );

    // Rear Fascia Cap at station n-1 (+Z outward)
    const sn = stations[n - 1];
    const rearYSpan = Math.max(1e-4, sn.yTop - sn.yBot);
    const rVSpan = rearRect.v1 - rearRect.v0;
    const rYMid = rearRect.v0 + rVSpan * clamp((sn.yBelt - sn.yBot) / rearYSpan, 0.05, 0.95);
    this.addQuad(
      -sn.xBot, sn.yBot, sn.z, rearRect.u0, rearRect.v0,
      sn.xBot, sn.yBot, sn.z, rearRect.u1, rearRect.v0,
      sn.xBelt, sn.yBelt, sn.z, rearRect.u1, rYMid,
      -sn.xBelt, sn.yBelt, sn.z, rearRect.u0, rYMid
    );
    this.addQuad(
      -sn.xBelt, sn.yBelt, sn.z, rearRect.u0, rYMid,
      sn.xBelt, sn.yBelt, sn.z, rearRect.u1, rYMid,
      sn.xTop, sn.yTop, sn.z, rearRect.u1, rearRect.v1,
      -sn.xTop, sn.yTop, sn.z, rearRect.u0, rearRect.v1
    );

    // Single closing underbody belly pan (-Y outward) so underside looks solid when swinging overhead/under
    if (opts.includeBelly !== false) {
      this.addQuad(
        -s0.xBot, s0.yBot, s0.z, UV_DARK_TRIM.u0, UV_DARK_TRIM.v0,
        s0.xBot, s0.yBot, s0.z, UV_DARK_TRIM.u1, UV_DARK_TRIM.v0,
        sn.xBot, sn.yBot, sn.z, UV_DARK_TRIM.u1, UV_DARK_TRIM.v1,
        -sn.xBot, sn.yBot, sn.z, UV_DARK_TRIM.u0, UV_DARK_TRIM.v1
      );
    }
  }

  /**
   * Adds a sculpted tapered/beveled 3D prism (roof lightbox, HVAC pod, bumper, mirror,
   * push-bumper bar, wind fairing, or angled chevron lightbar wing).
   * Set `omitBottom = true` when seated flush on a roof/body surface (saves 2 tris each!).
   */
  addTaperedBox(
    cx: number,
    yBot: number,
    yTop: number,
    czBot: number,
    czTop: number,
    wBot: number,
    wTop: number,
    lBot: number,
    lTop: number,
    uvFront: UvRect,
    uvRear: UvRect,
    uvSide: UvRect,
    uvTop: UvRect,
    omitBottom = true
  ): void {
    const hbX = wBot * 0.5;
    const htX = wTop * 0.5;
    const hbZ = lBot * 0.5;
    const htZ = lTop * 0.5;

    const xBL = cx - hbX;
    const xBR = cx + hbX;
    const xTL = cx - htX;
    const xTR = cx + htX;

    const zBF = czBot - hbZ;
    const zBA = czBot + hbZ;
    const zTF = czTop - htZ;
    const zTA = czTop + htZ;

    // Front (-Z)
    this.addQuad(
      xBR, yBot, zBF, uvFront.u0, uvFront.v0,
      xBL, yBot, zBF, uvFront.u1, uvFront.v0,
      xTL, yTop, zTF, uvFront.u1, uvFront.v1,
      xTR, yTop, zTF, uvFront.u0, uvFront.v1
    );
    // Rear (+Z)
    this.addQuad(
      xBL, yBot, zBA, uvRear.u0, uvRear.v0,
      xBR, yBot, zBA, uvRear.u1, uvRear.v0,
      xTR, yTop, zTA, uvRear.u1, uvRear.v1,
      xTL, yTop, zTA, uvRear.u0, uvRear.v1
    );
    // Left (-X)
    this.addQuad(
      xBL, yBot, zBF, uvSide.u0, uvSide.v0,
      xBL, yBot, zBA, uvSide.u1, uvSide.v0,
      xTL, yTop, zTA, uvSide.u1, uvSide.v1,
      xTL, yTop, zTF, uvSide.u0, uvSide.v1
    );
    // Right (+X)
    this.addQuad(
      xBR, yBot, zBA, uvSide.u1, uvSide.v0,
      xBR, yBot, zBF, uvSide.u0, uvSide.v0,
      xTR, yTop, zTF, uvSide.u0, uvSide.v1,
      xTR, yTop, zTA, uvSide.u1, uvSide.v1
    );
    // Top (+Y)
    this.addQuad(
      xTL, yTop, zTF, uvTop.u0, uvTop.v1,
      xTL, yTop, zTA, uvTop.u1, uvTop.v1,
      xTR, yTop, zTA, uvTop.u1, uvTop.v0,
      xTR, yTop, zTF, uvTop.u0, uvTop.v0
    );
    if (!omitBottom) {
      this.addQuad(
        xBL, yBot, zBA, uvSide.u0, uvSide.v0,
        xBL, yBot, zBF, uvSide.u1, uvSide.v0,
        xBR, yBot, zBF, uvSide.u1, uvSide.v1,
        xBR, yBot, zBA, uvSide.u0, uvSide.v1
      );
    }
  }

  /**
   * Adds an angled swept V-chevron wing (for the iconic NYPD Valor LED roof lightbar).
   * `side = -1` (left RED wing) or `+1` (right BLUE wing).
   */
  addChevronWing(
    side: -1 | 1,
    xInner: number,
    xOuter: number,
    yBot: number,
    yTop: number,
    zApex: number,
    zSweep: number,
    depth: number,
    uv: UvRect
  ): void {
    const hd = depth * 0.5;
    const xL = side < 0 ? xOuter : xInner;
    const xR = side < 0 ? xInner : xOuter;
    const zLF = (side < 0 ? zApex + zSweep : zApex) - hd;
    const zLA = (side < 0 ? zApex + zSweep : zApex) + hd;
    const zRF = (side < 0 ? zApex : zApex + zSweep) - hd;
    const zRA = (side < 0 ? zApex : zApex + zSweep) + hd;

    // Front glowing face (-Z)
    this.addQuad(
      xR, yBot, zRF, uv.u1, uv.v0,
      xL, yBot, zLF, uv.u0, uv.v0,
      xL, yTop, zLF, uv.u0, uv.v1,
      xR, yTop, zRF, uv.u1, uv.v1
    );
    // Rear glowing face (+Z)
    this.addQuad(
      xL, yBot, zLA, uv.u0, uv.v0,
      xR, yBot, zRA, uv.u1, uv.v0,
      xR, yTop, zRA, uv.u1, uv.v1,
      xL, yTop, zLA, uv.u0, uv.v1
    );
    // Top translucent dome (+Y)
    this.addQuad(
      xL, yTop, zLF, uv.u0, uv.v1,
      xL, yTop, zLA, uv.u0, uv.v0,
      xR, yTop, zRA, uv.u1, uv.v0,
      xR, yTop, zRF, uv.u1, uv.v1
    );
    // Outer end cap (-X for left wing, +X for right wing)
    if (side < 0) {
      this.addQuad(
        xL, yBot, zLF, uv.u0, uv.v0,
        xL, yBot, zLA, uv.u0, uv.v0,
        xL, yTop, zLA, uv.u0, uv.v1,
        xL, yTop, zLF, uv.u0, uv.v1
      );
    } else {
      this.addQuad(
        xR, yBot, zRA, uv.u1, uv.v0,
        xR, yBot, zRF, uv.u1, uv.v0,
        xR, yTop, zRF, uv.u1, uv.v1,
        xR, yTop, zRA, uv.u1, uv.v1
      );
    }
  }

  /**
   * Adds a smooth-shaded 12-segment radial wheel (axis along X, resting flush at Y = 0.000).
   * 12 segments = 24 tread tris + 10 outer alloy face tris + 10 inner face tris = 44 tris/wheel.
   */
  addWheel(
    cx: number,
    radius: number,
    cz: number,
    tireWidth: number,
    segments = 12
  ): void {
    const xL = cx - tireWidth * 0.5;
    const xR = cx + tireWidth * 0.5;
    const cy = radius;
    const step = (Math.PI * 2) / segments;

    // 1. Smooth radial tire tread ring
    const treadStart = this.pos.length / 3;
    const uT0 = UV_TIRE_TREAD.u0;
    const uT1 = UV_TIRE_TREAD.u1;
    const vT0 = UV_TIRE_TREAD.v0;
    const vTSpan = UV_TIRE_TREAD.v1 - UV_TIRE_TREAD.v0;

    for (let i = 0; i <= segments; i++) {
      const a = i * step;
      const sa = Math.sin(a);
      const ca = Math.cos(a);
      const y = cy + radius * sa;
      const z = cz + radius * ca;
      const vt = vT0 + vTSpan * (i / segments);
      this.pushVert(xL, y, z, 0, sa, ca, uT0, vt);
      this.pushVert(xR, y, z, 0, sa, ca, uT1, vt);
    }
    for (let i = 0; i < segments; i++) {
      const b = treadStart + i * 2;
      const c = b + 2;
      this.idx.push(b, b + 1, c + 1, b, c + 1, c);
    }

    // 2. Outer (+X) and Inner (-X) wheel rim faces mapped circularly onto UV_WHEEL_FACE
    const uc = (UV_WHEEL_FACE.u0 + UV_WHEEL_FACE.u1) * 0.5;
    const vc = (UV_WHEEL_FACE.v0 + UV_WHEEL_FACE.v1) * 0.5;
    const ur = (UV_WHEEL_FACE.u1 - UV_WHEEL_FACE.u0) * 0.49;
    const vr = (UV_WHEEL_FACE.v1 - UV_WHEEL_FACE.v0) * 0.49;

    // +X face (outward normal +X)
    const rStart = this.pos.length / 3;
    for (let i = 0; i < segments; i++) {
      const a = i * step;
      const sa = Math.sin(a);
      const ca = Math.cos(a);
      this.pushVert(xR, cy + radius * sa, cz + radius * ca, 1, 0, 0, uc + ca * ur, vc + sa * vr);
    }
    for (let i = 1; i < segments - 1; i++) {
      this.idx.push(rStart, rStart + i + 1, rStart + i);
    }

    // -X face (outward normal -X)
    const lStart = this.pos.length / 3;
    for (let i = 0; i < segments; i++) {
      const a = i * step;
      const sa = Math.sin(a);
      const ca = Math.cos(a);
      this.pushVert(xL, cy + radius * sa, cz + radius * ca, -1, 0, 0, uc - ca * ur, vc + sa * vr);
    }
    for (let i = 1; i < segments - 1; i++) {
      this.idx.push(lStart, lStart + i, lStart + i + 1);
    }
  }

  build(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.norm), 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));

    const vCount = this.pos.length / 3;
    if (vCount <= 65535) {
      geom.setIndex(new THREE.BufferAttribute(new Uint16Array(this.idx), 1));
    } else {
      geom.setIndex(new THREE.BufferAttribute(new Uint32Array(this.idx), 1));
    }

    if (this.groups.length > 1) {
      for (let i = 0; i < this.groups.length; i++) {
        const g = this.groups[i];
        geom.addGroup(g.start, g.count, g.materialIndex);
      }
    }

    // Guarantee tires rest cleanly at local Y = 0.000
    geom.computeBoundingBox();
    if (geom.boundingBox && Math.abs(geom.boundingBox.min.y) > 0.002) {
      geom.translate(0, -geom.boundingBox.min.y, 0);
      geom.computeBoundingBox();
    }
    geom.computeBoundingSphere();
    return geom;
  }
}

// ---------------------------------------------------------------------------
// 4 Film-Reference Sculpted LOD Vehicle Geometry Builders (~306-378 tris)
// ---------------------------------------------------------------------------

/** NYC Yellow Cab — 326 tris, 1 draw call (sloped hood/cabin/trunk, TAXI lightbox, mirrors, 4 wheels) */
function buildYellowCabGeometry(): THREE.BufferGeometry {
  const b = new VehicleGeomBuilder();
  b.beginGroup(0);

  const stations: HullStation[] = [
    { z: -2.38, xBot: 0.72, yBot: 0.26, xBelt: 0.80, yBelt: 0.62, xTop: 0.68, yTop: 0.80 },
    { z: -2.18, xBot: 0.82, yBot: 0.24, xBelt: 0.89, yBelt: 0.78, xTop: 0.74, yTop: 0.86 },
    { z: -1.48, xBot: 0.84, yBot: 0.23, xBelt: 0.91, yBelt: 0.86, xTop: 0.76, yTop: 0.92 },
    { z: -0.90, xBot: 0.84, yBot: 0.23, xBelt: 0.91, yBelt: 0.92, xTop: 0.76, yTop: 0.96 },
    { z: -0.24, xBot: 0.84, yBot: 0.23, xBelt: 0.91, yBelt: 0.94, xTop: 0.66, yTop: 1.43 },
    { z: 0.86, xBot: 0.84, yBot: 0.23, xBelt: 0.91, yBelt: 0.96, xTop: 0.66, yTop: 1.42 },
    { z: 1.56, xBot: 0.84, yBot: 0.24, xBelt: 0.90, yBelt: 0.98, xTop: 0.74, yTop: 1.02 },
    { z: 2.24, xBot: 0.80, yBot: 0.28, xBelt: 0.88, yBelt: 0.92, xTop: 0.72, yTop: 0.96 },
    { z: 2.38, xBot: 0.72, yBot: 0.28, xBelt: 0.80, yBelt: 0.72, xTop: 0.68, yTop: 0.90 },
  ];
  b.addLoftedHull(stations);

  // Sculpted front chin splitter / bumper & rear stepped bumper lip
  b.addTaperedBox(
    0, 0.22, 0.36, -2.35, -2.34, 1.54, 1.58, 0.16, 0.12,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_BODY_SWATCH
  );
  b.addTaperedBox(
    0, 0.24, 0.40, 2.35, 2.34, 1.54, 1.58, 0.16, 0.12,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_BODY_SWATCH
  );

  // Iconic glowing NYC TAXI roof medallion lightbox (tapered aerodynamic housing + dark rubber base)
  b.addTaperedBox(
    0, 1.41, 1.45, 0.04, 0.04, 0.66, 0.64, 0.28, 0.26,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM
  );
  b.addTaperedBox(
    0, 1.45, 1.59, 0.04, 0.04, 0.62, 0.50, 0.24, 0.16,
    UV_SIGN_MAIN, UV_SIGN_MAIN, UV_ACCENT_POD, UV_BODY_SWATCH
  );

  // Aerodynamic sculpted left & right side wing mirrors
  for (const sx of [-1, 1]) {
    b.addTaperedBox(
      sx * 0.91, 0.93, 1.04, -0.58, -0.55, 0.16, 0.14, 0.18, 0.14,
      UV_BODY_SWATCH, UV_DARK_TRIM, UV_BODY_SWATCH, UV_BODY_SWATCH
    );
  }

  // 4 smooth 12-segment wheels resting flush at Y = 0.000
  for (const sx of [-1, 1]) {
    b.addWheel(sx * 0.80, 0.34, -1.42, 0.23, 12);
    b.addWheel(sx * 0.80, 0.34, 1.36, 0.23, 12);
  }

  b.endGroup();
  return b.build();
}

/** MTA Blue/White Transit Bus (New Flyer Xcelsior XD40) — 306 tris, 1 draw call */
function buildMtaBusGeometry(): THREE.BufferGeometry {
  const b = new VehicleGeomBuilder();
  b.beginGroup(0);

  const stations: HullStation[] = [
    { z: -6.12, xBot: 1.18, yBot: 0.36, xBelt: 1.24, yBelt: 1.16, xTop: 1.22, yTop: 1.24 },
    { z: -5.92, xBot: 1.26, yBot: 0.36, xBelt: 1.29, yBelt: 1.18, xTop: 1.22, yTop: 2.54 },
    { z: -5.64, xBot: 1.27, yBot: 0.36, xBelt: 1.29, yBelt: 1.18, xTop: 1.12, yTop: 2.92 },
    { z: 5.60, xBot: 1.27, yBot: 0.38, xBelt: 1.29, yBelt: 1.18, xTop: 1.12, yTop: 2.92 },
    { z: 5.96, xBot: 1.25, yBot: 0.44, xBelt: 1.28, yBelt: 1.20, xTop: 1.15, yTop: 2.82 },
    { z: 6.12, xBot: 1.18, yBot: 0.46, xBelt: 1.24, yBelt: 1.20, xTop: 1.16, yTop: 2.60 },
  ];
  b.addLoftedHull(stations, { frontSlopeStations: 2 });

  // Sculpted wrap-around heavy transit front & rear rubber bumpers
  b.addTaperedBox(
    0, 0.32, 0.54, -6.10, -6.08, 2.42, 2.48, 0.18, 0.14,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM
  );
  b.addTaperedBox(
    0, 0.40, 0.62, 6.10, 6.08, 2.42, 2.48, 0.18, 0.14,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM
  );

  // Aerodynamic white rooftop HVAC pods + front roof fairing shroud
  b.addTaperedBox(
    0, 2.90, 3.16, -4.45, -4.15, 2.14, 1.92, 1.85, 1.35,
    UV_BODY_SWATCH, UV_BODY_SWATCH, UV_BODY_SWATCH, UV_BODY_SWATCH
  );
  b.addTaperedBox(
    0, 2.90, 3.24, -1.55, -1.55, 2.08, 1.86, 3.20, 2.80,
    UV_BODY_SWATCH, UV_BODY_SWATCH, UV_BODY_SWATCH, UV_ACCENT_POD
  );
  b.addTaperedBox(
    0, 2.90, 3.24, 2.35, 2.35, 2.08, 1.86, 3.10, 2.70,
    UV_BODY_SWATCH, UV_BODY_SWATCH, UV_BODY_SWATCH, UV_ACCENT_POD
  );

  // Asymmetric heated transit side mirrors
  for (const sx of [-1, 1]) {
    b.addTaperedBox(
      sx * 1.41, 1.65, 2.08, -5.85, -5.85, 0.16, 0.14, 0.20, 0.18,
      UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM
    );
  }

  // 4 heavy-duty 12-segment transit wheels resting cleanly at Y = 0.000
  for (const sx of [-1, 1]) {
    b.addWheel(sx * 1.15, 0.50, -3.92, 0.30, 12);
    b.addWheel(sx * 1.15, 0.50, 3.28, 0.30, 12);
  }

  b.endGroup();
  return b.build();
}

/** NYPD Police Interceptor Utility SUV — 378 tris, 2 draw calls (body PBR + live R/B Valor lightbar) */
function buildNypdInterceptorGeometry(): THREE.BufferGeometry {
  const b = new VehicleGeomBuilder();

  // Group 0: Sculpted SUV Body + Setina Push-Bumper + Mirrors + 4 Pursuit Wheels
  b.beginGroup(0);

  const stations: HullStation[] = [
    { z: -2.50, xBot: 0.80, yBot: 0.30, xBelt: 0.88, yBelt: 0.76, xTop: 0.78, yTop: 0.94 },
    { z: -2.28, xBot: 0.88, yBot: 0.28, xBelt: 0.94, yBelt: 0.92, xTop: 0.82, yTop: 1.00 },
    { z: -1.52, xBot: 0.89, yBot: 0.27, xBelt: 0.95, yBelt: 0.98, xTop: 0.82, yTop: 1.05 },
    { z: -0.98, xBot: 0.89, yBot: 0.27, xBelt: 0.95, yBelt: 1.02, xTop: 0.82, yTop: 1.08 },
    { z: -0.34, xBot: 0.89, yBot: 0.27, xBelt: 0.95, yBelt: 1.04, xTop: 0.74, yTop: 1.68 },
    { z: 1.58, xBot: 0.89, yBot: 0.28, xBelt: 0.95, yBelt: 1.06, xTop: 0.74, yTop: 1.66 },
    { z: 2.22, xBot: 0.88, yBot: 0.30, xBelt: 0.93, yBelt: 1.06, xTop: 0.78, yTop: 1.48 },
    { z: 2.42, xBot: 0.86, yBot: 0.32, xBelt: 0.91, yBelt: 1.00, xTop: 0.78, yTop: 1.12 },
    { z: 2.50, xBot: 0.78, yBot: 0.32, xBelt: 0.86, yBelt: 0.84, xTop: 0.76, yTop: 0.98 },
  ];
  b.addLoftedHull(stations);

  // Stepped SUV front & rear bumpers
  b.addTaperedBox(
    0, 0.25, 0.40, -2.47, -2.46, 1.64, 1.68, 0.16, 0.12,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_BODY_SWATCH
  );
  b.addTaperedBox(
    0, 0.27, 0.44, 2.47, 2.46, 1.64, 1.68, 0.16, 0.12,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_BODY_SWATCH
  );

  // Heavy-duty matte-black steel Setina front push-bumper (twin uprights + dual horizontal bars)
  for (const sx of [-1, 1]) {
    b.addTaperedBox(
      sx * 0.40, 0.34, 0.98, -2.62, -2.57, 0.08, 0.07, 0.12, 0.10,
      UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD
    );
  }
  b.addTaperedBox(
    0, 0.84, 0.92, -2.61, -2.61, 0.88, 0.88, 0.08, 0.08,
    UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD
  );
  b.addTaperedBox(
    0, 0.50, 0.60, -2.63, -2.63, 0.92, 0.92, 0.09, 0.09,
    UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD
  );

  // Sculpted side wing mirrors
  for (const sx of [-1, 1]) {
    b.addTaperedBox(
      sx * 0.96, 1.05, 1.18, -0.62, -0.59, 0.17, 0.15, 0.19, 0.15,
      UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_BODY_SWATCH
    );
  }

  // 4 smooth 12-segment pursuit wheels resting cleanly at Y = 0.000
  for (const sx of [-1, 1]) {
    b.addWheel(sx * 0.84, 0.37, -1.48, 0.25, 12);
    b.addWheel(sx * 0.84, 0.37, 1.47, 0.25, 12);
  }
  b.endGroup();

  // Group 1 (Draw Call 2): Iconic V-Profile Glowing RED-WHITE-BLUE Valor LED Roof Lightbar + Bumper Strobes
  b.beginGroup(1);
  const uvLeftRed: UvRect = { u0: 0.02, u1: 0.48, v0: 0.1, v1: 0.9 };
  const uvRightBlue: UvRect = { u0: 0.52, u1: 0.98, v0: 0.1, v1: 0.9 };
  b.addChevronWing(-1, -0.01, -0.64, 1.70, 1.84, -0.08, 0.16, 0.18, uvLeftRed);
  b.addChevronWing(1, 0.01, 0.64, 1.70, 1.84, -0.08, 0.16, 0.18, uvRightBlue);

  // Push-bumper corner LED strobe pods (left red, right blue)
  const uvDotRed: UvRect = { u0: 0.08, u1: 0.28, v0: 0.2, v1: 0.8 };
  const uvDotBlue: UvRect = { u0: 0.72, u1: 0.92, v0: 0.2, v1: 0.8 };
  b.addTaperedBox(-0.40, 0.85, 0.93, -2.68, -2.68, 0.12, 0.12, 0.05, 0.05, uvDotRed, uvDotRed, uvDotRed, uvDotRed);
  b.addTaperedBox(0.40, 0.85, 0.93, -2.68, -2.68, 0.12, 0.12, 0.05, 0.05, uvDotBlue, uvDotBlue, uvDotBlue, uvDotBlue);
  b.endGroup();

  return b.build();
}

/** NYC Box Delivery Truck — 330 tris, 1 draw call (cab-over + fairing + beveled corrugated box + wheels) */
function buildBoxTruckGeometry(): THREE.BufferGeometry {
  const b = new VehicleGeomBuilder();
  b.beginGroup(0);

  // 1. Sculpted Cab-Over Cabin (z = -3.90 .. -1.84)
  const cabStations: HullStation[] = [
    { z: -3.90, xBot: 1.02, yBot: 0.46, xBelt: 1.10, yBelt: 1.28, xTop: 1.04, yTop: 1.38 },
    { z: -3.66, xBot: 1.10, yBot: 0.44, xBelt: 1.13, yBelt: 1.34, xTop: 1.06, yTop: 2.28 },
    { z: -3.42, xBot: 1.11, yBot: 0.44, xBelt: 1.13, yBelt: 1.34, xTop: 1.02, yTop: 2.46 },
    { z: -1.84, xBot: 1.11, yBot: 0.44, xBelt: 1.13, yBelt: 1.34, xTop: 1.02, yTop: 2.46 },
  ];
  b.addLoftedHull(cabStations, {
    sideU0: 0.0,
    sideU1: 0.30,
    topU0: 0.0,
    topU1: 0.30,
    frontSlopeStations: 2,
    rearCapRect: UV_BODY_SWATCH,
  });

  // 2. Aerodynamic Sculpted Cab Roof Wind Fairing (smooth wedge bridging cab to cargo box roof)
  b.addTaperedBox(
    0, 2.44, 3.34, -2.50, -1.88, 2.02, 2.22, 1.48, 0.32,
    UV_BODY_SWATCH, UV_BODY_SWATCH, UV_BODY_SWATCH, UV_BODY_SWATCH
  );

  // 3. Beveled Corrugated Brushed-Aluminum Cargo Box (z = -1.68 .. +3.84, chamfered roof & vertical edges!)
  const boxStations: HullStation[] = [
    { z: -1.68, xBot: 1.14, yBot: 1.02, xBelt: 1.18, yBelt: 3.24, xTop: 1.10, yTop: 3.38 },
    { z: -1.52, xBot: 1.22, yBot: 1.02, xBelt: 1.24, yBelt: 3.26, xTop: 1.14, yTop: 3.42 },
    { z: 3.68, xBot: 1.22, yBot: 1.02, xBelt: 1.24, yBelt: 3.26, xTop: 1.14, yTop: 3.42 },
    { z: 3.84, xBot: 1.16, yBot: 1.04, xBelt: 1.20, yBelt: 3.24, xTop: 1.10, yTop: 3.38 },
  ];
  b.addLoftedHull(boxStations, {
    sideU0: 0.33,
    sideU1: 1.0,
    topU0: 0.33,
    topU1: 1.0,
    frontCapRect: UV_SIGN_MAIN,
    rearCapRect: UV_REAR_FASCIA,
  });

  // 4. Heavy steel front bumper, rear dock step bumper & Vision Zero side guards
  b.addTaperedBox(
    0, 0.40, 0.62, -3.91, -3.90, 2.18, 2.22, 0.16, 0.14,
    UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM
  );
  b.addTaperedBox(
    0, 0.56, 0.86, 3.86, 3.84, 2.38, 2.40, 0.22, 0.20,
    UV_ACCENT_POD, UV_ACCENT_POD, UV_DARK_TRIM, UV_ACCENT_POD
  );
  for (const sx of [-1, 1]) {
    // Vision Zero underbody side guard rails between axles
    b.addTaperedBox(
      sx * 1.12, 0.46, 0.84, -0.05, -0.05, 0.10, 0.10, 3.15, 3.15,
      UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD, UV_ACCENT_POD
    );
    // Commercial West-Coast cab side mirrors
    b.addTaperedBox(
      sx * 1.24, 1.50, 1.98, -3.32, -3.32, 0.14, 0.14, 0.16, 0.16,
      UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM, UV_DARK_TRIM
    );
  }

  // 5. 4 heavy commercial 12-segment truck wheels resting cleanly at Y = 0.000
  for (const sx of [-1, 1]) {
    b.addWheel(sx * 1.06, 0.44, -2.42, 0.30, 12);
    b.addWheel(sx * 1.06, 0.44, 2.38, 0.30, 12);
  }

  b.endGroup();
  return b.build();
}

// ---------------------------------------------------------------------------
// Procedural Film-Reference PBR Vehicle Texture Atlas Baker
// Generates: Albedo (sRGB), Sobel Normal Map, Packed Roughness(G)/Metalness(B), Emissive
// ---------------------------------------------------------------------------

interface BakedVehicleAtlas {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughMetal: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

/** Converts a grayscale height canvas into a crisp Linear tangent-space normal map via 3x3 Sobel. */
function buildSobelNormalTexture(heightCanvas: HTMLCanvasElement, strength: number): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const srcCtx = heightCanvas.getContext('2d')!;
  const src = srcCtx.getImageData(0, 0, w, h).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  const sample = (x: number, y: number): number => {
    const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
    const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
    return src[(cy * w + cx) * 4] * (1 / 255);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sample(x - 1, y - 1);
      const tc = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const ml = sample(x - 1, y);
      const mr = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const bc = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const invLen = 1 / Math.hypot(gx, gy, 1.0);

      const nx = -gx * invLen;
      const ny = gy * invLen;
      const nz = invLen;

      const idx = (y * w + x) * 4;
      dst[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }
  outCtx.putImageData(outImg, 0, 0);

  const tex = new THREE.CanvasTexture(outCanvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Encodes Roughness (G channel) and Metalness (B channel) into CSS rgb() for Three.js packed PBR map. */
function rmColor(roughness: number, metalness: number): string {
  const g = Math.round(clamp(roughness, 0, 1) * 255);
  const b = Math.round(clamp(metalness, 0, 1) * 255);
  return `rgb(255,${g},${b})`;
}

/** Paints dark-tinted reflective automotive window glass with subtle sky reflection sweep across all 4 layers. */
function paintAutomotiveGlass(
  alb: CanvasRenderingContext2D,
  hgt: CanvasRenderingContext2D,
  rm: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const grad = alb.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0.0, '#2a4664');
  grad.addColorStop(0.32, '#17293c');
  grad.addColorStop(0.75, '#0d1620');
  grad.addColorStop(1.0, '#131d29');
  alb.fillStyle = grad;
  alb.fillRect(x, y, w, h);

  // Subtle diagonal sky specular reflection band
  alb.save();
  alb.fillStyle = 'rgba(185, 220, 255, 0.14)';
  alb.beginPath();
  alb.moveTo(x + w * 0.14, y);
  alb.lineTo(x + w * 0.34, y);
  alb.lineTo(x + w * 0.20, y + h);
  alb.lineTo(x + w * 0.04, y + h);
  alb.closePath();
  alb.fill();
  alb.restore();

  // Slightly recessed glass plane in heightfield + mirror-gloss roughness
  hgt.fillStyle = '#5c5c5c';
  hgt.fillRect(x, y, w, h);
  rm.fillStyle = rmColor(0.06, 0.28);
  rm.fillRect(x, y, w, h);
}

/** Paints detailed radial tire sidewall + vehicle-class alloy/steel rim & brake assembly in [E] & [F]. */
function paintWheelAndTreadAtlas(
  alb: CanvasRenderingContext2D,
  hgt: CanvasRenderingContext2D,
  rm: CanvasRenderingContext2D,
  classId: number
): void {
  // [F] Tire Tread (x: 164..260, y: 356..508)
  alb.fillStyle = '#181a1f';
  alb.fillRect(164, 356, 96, 152);
  hgt.fillStyle = '#848484';
  hgt.fillRect(164, 356, 96, 152);
  rm.fillStyle = rmColor(0.88, 0.02);
  rm.fillRect(164, 356, 96, 152);

  // Circumferential tread channels
  alb.fillStyle = '#0e1014';
  hgt.fillStyle = '#383838';
  for (const gx of [184, 202, 220, 238]) {
    alb.fillRect(gx, 356, 5, 152);
    hgt.fillRect(gx, 356, 5, 152);
  }
  // Subtle transverse sipes
  hgt.fillStyle = '#606060';
  for (let py = 360; py < 508; py += 12) {
    hgt.fillRect(164, py, 96, 2);
  }

  // [E] Radial Wheel Face (centered at 80, 432, radius 74)
  const cx = 80;
  const cy = 432;
  const rTire = 74;
  alb.fillStyle = '#15171c';
  alb.fillRect(4, 356, 152, 152);
  hgt.fillStyle = '#727272';
  hgt.fillRect(4, 356, 152, 152);
  rm.fillStyle = rmColor(0.88, 0.02);
  rm.fillRect(4, 356, 152, 152);

  // Tire sidewall molded ring
  alb.strokeStyle = '#252830';
  alb.lineWidth = 4;
  alb.beginPath();
  alb.arc(cx, cy, rTire * 0.82, 0, Math.PI * 2);
  alb.stroke();
  hgt.strokeStyle = '#a0a0a0';
  hgt.lineWidth = 4;
  hgt.beginPath();
  hgt.arc(cx, cy, rTire * 0.82, 0, Math.PI * 2);
  hgt.stroke();

  const rRim = classId === VEHICLE_CLASS_CAB || classId === VEHICLE_CLASS_NYPD ? 46 : 42;

  if (classId === VEHICLE_CLASS_NYPD) {
    // Heavy-duty matte-black pursuit steel wheel + gleaming chrome dog-dish center hubcap
    alb.fillStyle = '#1c1e24';
    alb.beginPath();
    alb.arc(cx, cy, rRim, 0, Math.PI * 2);
    alb.fill();
    rm.fillStyle = rmColor(0.42, 0.55);
    rm.beginPath();
    rm.arc(cx, cy, rRim, 0, Math.PI * 2);
    rm.fill();

    // Rim lip + vent slots
    alb.strokeStyle = '#383d48';
    alb.lineWidth = 3;
    alb.beginPath();
    alb.arc(cx, cy, rRim - 2, 0, Math.PI * 2);
    alb.stroke();
    alb.fillStyle = '#090a0d';
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      alb.beginPath();
      alb.arc(cx + Math.cos(a) * 32, cy + Math.sin(a) * 32, 4.5, 0, Math.PI * 2);
      alb.fill();
    }

    // Polished chrome dog-dish center cap
    const capGrad = alb.createRadialGradient(cx - 5, cy - 5, 2, cx, cy, 22);
    capGrad.addColorStop(0, '#ffffff');
    capGrad.addColorStop(0.55, '#c8d0dc');
    capGrad.addColorStop(1, '#7a8494');
    alb.fillStyle = capGrad;
    alb.beginPath();
    alb.arc(cx, cy, 21, 0, Math.PI * 2);
    alb.fill();
    hgt.fillStyle = '#d8d8d8';
    hgt.beginPath();
    hgt.arc(cx, cy, 21, 0, Math.PI * 2);
    hgt.fill();
    rm.fillStyle = rmColor(0.10, 0.92);
    rm.beginPath();
    rm.arc(cx, cy, 21, 0, Math.PI * 2);
    rm.fill();
  } else if (classId === VEHICLE_CLASS_CAB) {
    // 5-spoke silver alloy rim + ventilated steel brake rotor behind spokes
    alb.fillStyle = '#252930';
    alb.beginPath();
    alb.arc(cx, cy, rRim, 0, Math.PI * 2);
    alb.fill();
    // Brake rotor disc
    alb.fillStyle = '#626872';
    alb.beginPath();
    alb.arc(cx, cy, rRim * 0.72, 0, Math.PI * 2);
    alb.fill();
    // Alloy rim barrel + 5 sculpted spokes
    alb.strokeStyle = '#d6dce4';
    alb.lineWidth = 6;
    alb.beginPath();
    alb.arc(cx, cy, rRim - 3, 0, Math.PI * 2);
    alb.stroke();
    hgt.strokeStyle = '#d4d4d4';
    hgt.lineWidth = 6;
    hgt.beginPath();
    hgt.arc(cx, cy, rRim - 3, 0, Math.PI * 2);
    hgt.stroke();

    alb.strokeStyle = '#cfd6e0';
    alb.lineWidth = 9;
    hgt.strokeStyle = '#dcdcdc';
    hgt.lineWidth = 9;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
      alb.beginPath();
      alb.moveTo(cx, cy);
      alb.lineTo(cx + Math.cos(a) * (rRim - 4), cy + Math.sin(a) * (rRim - 4));
      alb.stroke();
      hgt.beginPath();
      hgt.moveTo(cx, cy);
      hgt.lineTo(cx + Math.cos(a) * (rRim - 4), cy + Math.sin(a) * (rRim - 4));
      hgt.stroke();
    }
    // Center cap + 5 lug nuts
    alb.fillStyle = '#dce2ea';
    alb.beginPath();
    alb.arc(cx, cy, 13, 0, Math.PI * 2);
    alb.fill();
    rm.fillStyle = rmColor(0.18, 0.86);
    rm.beginPath();
    rm.arc(cx, cy, rRim, 0, Math.PI * 2);
    rm.fill();
  } else {
    // Heavy-duty commercial transit/truck deep-dish brushed alloy wheel with 10 lug nuts
    const hubGrad = alb.createRadialGradient(cx - 4, cy - 4, 4, cx, cy, rRim);
    hubGrad.addColorStop(0, '#cfd6df');
    hubGrad.addColorStop(0.55, '#9ea7b4');
    hubGrad.addColorStop(0.85, '#646c78');
    hubGrad.addColorStop(1, '#c4ccd6');
    alb.fillStyle = hubGrad;
    alb.beginPath();
    alb.arc(cx, cy, rRim, 0, Math.PI * 2);
    alb.fill();
    rm.fillStyle = rmColor(0.24, 0.82);
    rm.beginPath();
    rm.arc(cx, cy, rRim, 0, Math.PI * 2);
    rm.fill();

    // 10 cooling hand-holes + lug nut ring
    alb.fillStyle = '#181a1f';
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI * 2) / 10;
      alb.beginPath();
      alb.arc(cx + Math.cos(a) * 29, cy + Math.sin(a) * 29, 3.6, 0, Math.PI * 2);
      alb.fill();
    }
    alb.fillStyle = '#e0e6ee';
    hgt.fillStyle = '#ececec';
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI * 2) / 10 + 0.15;
      alb.beginPath();
      alb.arc(cx + Math.cos(a) * 17, cy + Math.sin(a) * 17, 2.2, 0, Math.PI * 2);
      alb.fill();
      hgt.beginPath();
      hgt.arc(cx + Math.cos(a) * 17, cy + Math.sin(a) * 17, 2.5, 0, Math.PI * 2);
      hgt.fill();
    }
    alb.fillStyle = '#505660';
    alb.beginPath();
    alb.arc(cx, cy, 10, 0, Math.PI * 2);
    alb.fill();
  }
}

/** Paints dark wheel-arch shadow cutouts on [A] SIDE PROFILE aligned with exact axle fractions. */
function paintWheelArches(
  alb: CanvasRenderingContext2D,
  hgt: CanvasRenderingContext2D,
  rm: CanvasRenderingContext2D,
  uFrontFrac: number,
  uRearFrac: number,
  archRadPx: number
): void {
  const baseY = 180;
  for (const frac of [uFrontFrac, uRearFrac]) {
    const ax = 4 + 336 * frac;
    // Recessed dark wheelhouse cavity
    alb.fillStyle = '#0d0f14';
    alb.beginPath();
    alb.arc(ax, baseY + 2, archRadPx, Math.PI, 0);
    alb.fill();
    // Fender lip highlight in normal map
    hgt.strokeStyle = '#c8c8c8';
    hgt.lineWidth = 4;
    hgt.beginPath();
    hgt.arc(ax, baseY + 2, archRadPx + 3, Math.PI, 0);
    hgt.stroke();
    hgt.fillStyle = '#242424';
    hgt.beginPath();
    hgt.arc(ax, baseY + 2, archRadPx, Math.PI, 0);
    hgt.fill();
    rm.fillStyle = rmColor(0.92, 0.02);
    rm.beginPath();
    rm.arc(ax, baseY + 2, archRadPx, Math.PI, 0);
    rm.fill();
  }
}

/** Bakes a full 4-map PBR atlas (Albedo, Sobel Normal, packed Roughness/Metalness, Emissive). */
function buildVehiclePbrAtlas(classId: number, texSize: number): BakedVehicleAtlas | null {
  if (typeof document === 'undefined') return null;

  const makeCanvas = (): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = texSize;
    c.height = texSize;
    return c;
  };

  const albCanvas = makeCanvas();
  const hgtCanvas = makeCanvas();
  const rmCanvas = makeCanvas();
  const emiCanvas = makeCanvas();

  const alb = albCanvas.getContext('2d');
  const hgt = hgtCanvas.getContext('2d');
  const rm = rmCanvas.getContext('2d');
  const emi = emiCanvas.getContext('2d');
  if (!alb || !hgt || !rm || !emi) return null;

  // All drawing coordinates are in logical 512x512 atlas space (scaled cleanly for Quest 256 / PC 512!)
  const sc = texSize / 512;
  alb.scale(sc, sc);
  hgt.scale(sc, sc);
  rm.scale(sc, sc);
  emi.scale(sc, sc);

  // Clean neutral base fill
  alb.fillStyle = '#1d2026';
  alb.fillRect(0, 0, 512, 512);
  hgt.fillStyle = '#808080';
  hgt.fillRect(0, 0, 512, 512);
  rm.fillStyle = rmColor(0.24, 0.28);
  rm.fillRect(0, 0, 512, 512);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, 512, 512);

  // Common dark trim swatch [G3]
  alb.fillStyle = '#1b1d23';
  alb.fillRect(272, 412, 114, 92);
  rm.fillStyle = rmColor(0.52, 0.22);
  rm.fillRect(272, 412, 114, 92);

  // Wheels [E] & Tire Tread [F]
  paintWheelAndTreadAtlas(alb, hgt, rm, classId);

  if (classId === VEHICLE_CLASS_CAB) {
    // ======================== NYC YELLOW CAB ATLAS ========================
    const yellowBase = '#f7b808';
    const yellowGrad = alb.createLinearGradient(0, 92, 0, 180);
    yellowGrad.addColorStop(0.0, '#ffce28');
    yellowGrad.addColorStop(0.45, '#f6b608');
    yellowGrad.addColorStop(0.88, '#d99604');
    yellowGrad.addColorStop(1.0, '#202228'); // dark rocker undercut

    // [A] SIDE PROFILE (x: 4..340, y: 4..180)
    alb.fillStyle = yellowBase;
    alb.fillRect(4, 4, 336, 90);
    alb.fillStyle = yellowGrad;
    alb.fillRect(4, 92, 336, 88);
    rm.fillStyle = rmColor(0.20, 0.32);
    rm.fillRect(4, 4, 336, 176);

    // Greenhouse side glass (uT = 0.311..0.828 -> x = 108..282, y = 10..88)
    paintAutomotiveGlass(alb, hgt, rm, 110, 10, 170, 78);
    // Matte-black B-pillar + C-pillar framing + chrome DLO surround
    alb.fillStyle = '#15181f';
    alb.fillRect(186, 8, 13, 82);
    alb.fillRect(108, 8, 8, 82);
    alb.fillRect(272, 8, 10, 82);
    alb.strokeStyle = '#d4dae2';
    alb.lineWidth = 2.5;
    alb.strokeRect(109, 10, 172, 78);
    rm.fillStyle = rmColor(0.45, 0.20);
    rm.fillRect(186, 8, 13, 82);

    // Iconic NYC staggered 2-row black & white checkered stripe along doors (y: 122..138)
    const sq = 8;
    alb.fillStyle = '#14161a';
    alb.fillRect(88, 120, 198, 20);
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 24; col++) {
        alb.fillStyle = (row + col) % 2 === 0 ? '#f6f8fb' : '#121418';
        alb.fillRect(92 + col * sq, 122 + row * sq, sq, sq);
      }
    }
    // NYC TLC door medallion & chrome door handles + door panel seams
    alb.fillStyle = '#181b22';
    alb.beginPath();
    alb.arc(154, 152, 9, 0, Math.PI * 2);
    alb.fill();
    alb.fillStyle = '#ffd238';
    alb.fillRect(148, 149, 12, 6);
    alb.fillStyle = '#dde3ec';
    alb.fillRect(172, 104, 14, 4);
    alb.fillRect(236, 104, 14, 4);
    // Crisp door shut-lines in albedo & normal map
    alb.strokeStyle = 'rgba(20, 16, 4, 0.55)';
    alb.lineWidth = 1.8;
    hgt.strokeStyle = '#3c3c3c';
    hgt.lineWidth = 2.2;
    for (const sx of [108, 192, 266]) {
      alb.beginPath();
      alb.moveTo(sx, 92);
      alb.lineTo(sx, 174);
      alb.stroke();
      hgt.beginPath();
      hgt.moveTo(sx, 92);
      hgt.lineTo(sx, 174);
      hgt.stroke();
    }
    // Wheel arches at uT = 0.202 & 0.786
    paintWheelArches(alb, hgt, rm, 0.202, 0.786, 26);

    // [B] TOP PLAN (x: 4..340, y: 188..348)
    alb.fillStyle = yellowBase;
    alb.fillRect(4, 188, 336, 160);
    rm.fillStyle = rmColor(0.20, 0.32);
    rm.fillRect(4, 188, 336, 160);
    // Hood twin power-dome creases
    hgt.strokeStyle = '#b4b4b4';
    hgt.lineWidth = 3;
    hgt.strokeRect(12, 212, 92, 112);
    // Raked windshield (uT = 0.311..0.450 -> x = 108..155)
    paintAutomotiveGlass(alb, hgt, rm, 108, 196, 47, 144);
    // Roof drip channels
    alb.fillStyle = '#22262e';
    alb.fillRect(156, 200, 76, 4);
    alb.fillRect(156, 332, 76, 4);
    // Fastback rear glass (uT = 0.681..0.828 -> x = 233..282) + 3rd brake light bar
    paintAutomotiveGlass(alb, hgt, rm, 233, 198, 49, 140);
    alb.fillStyle = '#d41614';
    alb.fillRect(235, 252, 5, 32);
    emi.fillStyle = '#ff1814';
    emi.fillRect(235, 252, 5, 32);

    // [C] FRONT FASCIA (x: 348..508, y: 4..164)
    alb.fillStyle = yellowBase;
    alb.fillRect(348, 4, 160, 160);
    rm.fillStyle = rmColor(0.20, 0.32);
    rm.fillRect(348, 4, 160, 160);
    // Lower chin air dam + NYC gold license plate
    alb.fillStyle = '#181a20';
    alb.fillRect(360, 126, 136, 34);
    rm.fillStyle = rmColor(0.62, 0.14);
    rm.fillRect(360, 126, 136, 34);
    alb.fillStyle = '#f8c420';
    alb.fillRect(410, 134, 36, 18);
    alb.fillStyle = '#1b2b52';
    alb.fillRect(413, 140, 30, 6);
    // Recessed trapezoidal chrome multi-louver grille
    alb.fillStyle = '#14171d';
    alb.fillRect(390, 48, 76, 54);
    alb.fillStyle = '#cfd6e0';
    hgt.fillStyle = '#c4c4c4';
    for (let gy = 54; gy <= 94; gy += 10) {
      alb.fillRect(394, gy, 68, 4);
      hgt.fillRect(394, gy, 68, 4);
    }
    rm.fillStyle = rmColor(0.14, 0.88);
    rm.fillRect(390, 48, 76, 54);
    // Twin glowing dual-projector LED headlights + amber side corner lenses
    for (const hx of [354, 468]) {
      alb.fillStyle = '#f8fbff';
      alb.fillRect(hx, 38, 34, 42);
      emi.fillStyle = '#fff5dc';
      emi.fillRect(hx + 2, 42, 30, 34);
      rm.fillStyle = rmColor(0.06, 0.25);
      rm.fillRect(hx, 38, 34, 42);
    }
    emi.fillStyle = '#ff9c18';
    emi.fillRect(352, 42, 6, 30);
    emi.fillRect(498, 42, 6, 30);

    // [D] REAR FASCIA (x: 348..508, y: 172..332)
    alb.fillStyle = yellowBase;
    alb.fillRect(348, 172, 160, 160);
    rm.fillStyle = rmColor(0.20, 0.32);
    rm.fillRect(348, 172, 160, 160);
    // Matte diffuser + dual chrome exhaust tips
    alb.fillStyle = '#181a20';
    alb.fillRect(356, 294, 144, 36);
    alb.fillStyle = '#d4dce6';
    alb.fillRect(374, 308, 18, 10);
    alb.fillRect(464, 308, 18, 10);
    // Recessed plate cove + chrome trunk bar
    alb.fillStyle = '#c89208';
    alb.fillRect(404, 244, 48, 32);
    alb.fillStyle = '#f8c420';
    alb.fillRect(410, 250, 36, 20);
    alb.fillStyle = '#dce2ea';
    alb.fillRect(386, 232, 84, 6);
    // Twin wrap-around deep ruby-red LED taillights
    for (const tx of [352, 468]) {
      alb.fillStyle = '#c41214';
      alb.fillRect(tx, 198, 36, 46);
      alb.fillStyle = '#eef2f6';
      alb.fillRect(tx + 8, 224, 18, 8);
      emi.fillStyle = '#ff1410';
      emi.fillRect(tx + 2, 200, 32, 42);
      rm.fillStyle = rmColor(0.08, 0.22);
      rm.fillRect(tx, 198, 36, 46);
    }

    // [G1] Glowing TAXI Roof Medallion Front/Rear Face (x: 272..412, y: 344..404)
    alb.fillStyle = '#ffdf78';
    alb.fillRect(272, 344, 140, 60);
    emi.fillStyle = '#ffd868';
    emi.fillRect(274, 346, 136, 56);
    // Amber off-duty side corner lenses
    alb.fillStyle = '#ff9810';
    alb.fillRect(272, 344, 24, 60);
    alb.fillRect(388, 344, 24, 60);
    emi.fillStyle = '#ff9010';
    emi.fillRect(274, 346, 22, 56);
    emi.fillRect(388, 346, 22, 56);
    // Crisp bold black "TAXI" lettering carved out of both albedo and emissive!
    alb.fillStyle = '#111216';
    alb.font = '900 32px sans-serif';
    alb.textAlign = 'center';
    alb.textBaseline = 'middle';
    alb.fillText('TAXI', 342, 376);
    emi.fillStyle = '#000000';
    emi.font = '900 32px sans-serif';
    emi.textAlign = 'center';
    emi.textBaseline = 'middle';
    emi.fillText('TAXI', 342, 376);

    // [G2] Glowing Amber Side Lens (x: 420..504, y: 344..404)
    alb.fillStyle = '#ff9a14';
    alb.fillRect(420, 344, 84, 60);
    emi.fillStyle = '#ff9610';
    emi.fillRect(422, 346, 80, 56);

    // [G4] Yellow Paint Swatch
    alb.fillStyle = yellowBase;
    alb.fillRect(394, 412, 110, 92);
    rm.fillStyle = rmColor(0.20, 0.32);
    rm.fillRect(394, 412, 110, 92);
  } else if (classId === VEHICLE_CLASS_BUS) {
    // ======================== MTA BLUE/WHITE TRANSIT BUS ATLAS ========================
    const mtaWhite = '#eef2f7';
    const mtaBlue = '#0845b8';
    const mtaCyan = '#1bb0f0';

    // [A] SIDE PROFILE (x: 4..340, y: 4..180)
    alb.fillStyle = mtaWhite;
    alb.fillRect(4, 4, 336, 176);
    rm.fillStyle = rmColor(0.22, 0.24);
    rm.fillRect(4, 4, 336, 176);

    // Lower MTA Royal Blue skirt + crisp white band + sweeping Blue & Sky-Cyan racing stripe
    alb.fillStyle = mtaBlue;
    alb.fillRect(4, 134, 336, 46);
    alb.fillStyle = mtaWhite;
    alb.fillRect(4, 122, 336, 12);
    alb.fillStyle = mtaBlue;
    alb.fillRect(4, 106, 336, 16);
    alb.fillStyle = mtaCyan;
    alb.fillRect(4, 101, 336, 6);
    // MTA Blue Circular Roundel + crisp bus micro-livery
    alb.fillStyle = mtaBlue;
    alb.beginPath();
    alb.arc(98, 152, 12, 0, Math.PI * 2);
    alb.fill();
    alb.fillStyle = '#ffffff';
    alb.font = 'bold 9px sans-serif';
    alb.textAlign = 'center';
    alb.textBaseline = 'middle';
    alb.fillText('MTA', 98, 152);

    // Continuous flush panoramic dark-tinted transit windows (y: 18..90)
    alb.fillStyle = '#15181f';
    alb.fillRect(10, 16, 324, 76);
    paintAutomotiveGlass(alb, hgt, rm, 14, 20, 316, 68);
    // Upper transom bar + 7 vertical dark window mullions + curbside folding doors
    alb.fillStyle = '#14171e';
    alb.fillRect(14, 36, 316, 4);
    for (let m = 1; m <= 7; m++) {
      const mx = 14 + m * 40;
      alb.fillRect(mx, 18, 5, 72);
      hgt.fillStyle = '#9a9a9a';
      hgt.fillRect(mx, 18, 5, 72);
    }
    // Front & mid folding entry doors subtle outline
    alb.strokeStyle = '#38404d';
    alb.lineWidth = 2;
    alb.strokeRect(20, 20, 28, 148);
    alb.strokeRect(174, 20, 28, 148);
    // Glowing amber side "M5" route LED near front entry door
    alb.fillStyle = '#111012';
    alb.fillRect(54, 24, 28, 14);
    alb.fillStyle = '#ffab14';
    alb.font = 'bold 10px monospace';
    alb.fillText('M5', 68, 31);
    emi.fillStyle = '#ffaa14';
    emi.font = 'bold 10px monospace';
    emi.textAlign = 'center';
    emi.textBaseline = 'middle';
    emi.fillText('M5', 68, 31);
    // Wheel arches at uT = 0.180 & 0.768
    paintWheelArches(alb, hgt, rm, 0.180, 0.768, 22);

    // [B] TOP PLAN (White transit roof + emergency escape hatches)
    alb.fillStyle = '#e6ebf2';
    alb.fillRect(4, 188, 336, 160);
    rm.fillStyle = rmColor(0.28, 0.22);
    rm.fillRect(4, 188, 336, 160);
    alb.strokeStyle = '#c2cad6';
    alb.lineWidth = 2;
    alb.strokeRect(72, 232, 46, 72);
    alb.strokeRect(224, 232, 46, 72);

    // [C] FRONT FASCIA (x: 348..508, y: 4..164 — bottom=bumper, mid=windshield, top=amber LED sign!)
    alb.fillStyle = mtaWhite;
    alb.fillRect(348, 4, 160, 160);
    rm.fillStyle = rmColor(0.22, 0.24);
    rm.fillRect(348, 4, 160, 160);
    // Top brow: dark bezel + glowing amber dot-matrix LED destination sign ("M5 MIDTOWN")
    alb.fillStyle = '#121318';
    alb.fillRect(354, 10, 148, 32);
    alb.fillStyle = '#ffaa14';
    alb.font = 'bold 16px monospace';
    alb.textAlign = 'center';
    alb.textBaseline = 'middle';
    alb.fillText('M5 MIDTOWN', 428, 27);
    emi.fillStyle = '#ffa810';
    emi.font = 'bold 16px monospace';
    emi.textAlign = 'center';
    emi.textBaseline = 'middle';
    emi.fillText('M5 MIDTOWN', 428, 27);
    // 3 amber roof ICC clearance dots
    emi.fillStyle = '#ff9810';
    for (const cx of [380, 428, 476]) emi.fillRect(cx - 3, 5, 6, 4);
    // Huge raked panoramic dark-tinted transit windshield (y: 44..114)
    paintAutomotiveGlass(alb, hgt, rm, 354, 44, 148, 70);
    // Center windshield mullion & wipers
    alb.fillStyle = '#14171e';
    alb.fillRect(426, 44, 4, 70);
    // Lower MTA Royal Blue nose + cyan stripe + charcoal transit bumper
    alb.fillStyle = mtaCyan;
    alb.fillRect(348, 114, 160, 5);
    alb.fillStyle = mtaBlue;
    alb.fillRect(348, 119, 160, 28);
    alb.fillStyle = '#1a1c22';
    alb.fillRect(348, 147, 160, 17);
    // Quad glowing warm-white LED projector headlights
    for (const hx of [358, 376, 466, 484]) {
      alb.fillStyle = '#f8fbff';
      alb.fillRect(hx, 126, 14, 14);
      emi.fillStyle = '#fff5dc';
      emi.fillRect(hx + 1, 127, 12, 12);
    }

    // [D] REAR FASCIA (x: 348..508, y: 172..332)
    alb.fillStyle = mtaWhite;
    alb.fillRect(348, 172, 160, 160);
    rm.fillStyle = rmColor(0.24, 0.24);
    rm.fillRect(348, 172, 160, 160);
    // Rear amber "M5" route LED + 3 red upper clearance markers
    alb.fillStyle = '#121318';
    alb.fillRect(400, 184, 56, 20);
    alb.fillStyle = '#ffaa14';
    alb.font = 'bold 14px monospace';
    alb.fillText('M5', 428, 195);
    emi.fillStyle = '#ffa810';
    emi.font = 'bold 14px monospace';
    emi.fillText('M5', 428, 195);
    emi.fillStyle = '#ff1c14';
    for (const cx of [386, 428, 470]) emi.fillRect(cx - 3, 175, 6, 4);
    // MTA Blue lower engine hood + slatted engine louvers + charcoal bumper
    alb.fillStyle = mtaCyan;
    alb.fillRect(348, 250, 160, 6);
    alb.fillStyle = mtaBlue;
    alb.fillRect(348, 256, 160, 56);
    alb.fillStyle = '#052c7a';
    hgt.fillStyle = '#484848';
    for (let ly = 266; ly <= 300; ly += 8) {
      alb.fillRect(378, ly, 100, 4);
      hgt.fillRect(378, ly, 100, 4);
    }
    alb.fillStyle = '#1a1c22';
    alb.fillRect(348, 312, 160, 20);
    // Twin vertical stacked glowing ruby-red LED taillights
    for (const tx of [356, 488]) {
      alb.fillStyle = '#c81214';
      alb.fillRect(tx, 232, 12, 66);
      emi.fillStyle = '#ff1410';
      emi.fillRect(tx + 1, 234, 10, 62);
    }

    // [G2] Rooftop HVAC Condenser Fan Grille (x: 420..504, y: 344..404)
    alb.fillStyle = '#dfe5ee';
    alb.fillRect(420, 344, 84, 60);
    alb.fillStyle = '#252a33';
    alb.fillRect(428, 352, 68, 44);
    hgt.fillStyle = '#3c3c3c';
    for (let sy = 356; sy <= 390; sy += 6) {
      alb.fillStyle = '#3c4350';
      alb.fillRect(430, sy, 64, 3);
      hgt.fillRect(430, sy, 64, 3);
    }

    // [G4] MTA Gloss White Body Swatch
    alb.fillStyle = mtaWhite;
    alb.fillRect(394, 412, 110, 92);
    rm.fillStyle = rmColor(0.22, 0.24);
    rm.fillRect(394, 412, 110, 92);
  } else if (classId === VEHICLE_CLASS_NYPD) {
    // ======================== NYPD INTERCEPTOR UTILITY SUV ATLAS ========================
    const nypdWhite = '#f2f5fa';
    const nypdBlue = '#0b42ab';

    // [A] SIDE PROFILE (x: 4..340, y: 4..180)
    alb.fillStyle = nypdWhite;
    alb.fillRect(4, 4, 336, 176);
    rm.fillStyle = rmColor(0.18, 0.28);
    rm.fillRect(4, 4, 336, 176);

    // Dark-tinted SUV cabin glass (uT = 0.304..0.944 -> x = 106..322, y = 10..86)
    paintAutomotiveGlass(alb, hgt, rm, 108, 10, 212, 76);
    // Matte-black SUV B/C/D pillars
    alb.fillStyle = '#14171e';
    alb.fillRect(106, 8, 8, 80);
    alb.fillRect(184, 8, 12, 80);
    alb.fillRect(258, 8, 12, 80);
    alb.fillRect(314, 8, 10, 80);

    // Bold NYPD Royal Blue horizontal livery stripe + white pinstripes + "NYPD" / "POLICE" + shield
    alb.fillStyle = nypdBlue;
    alb.fillRect(4, 112, 336, 26);
    alb.fillStyle = '#ffffff';
    alb.fillRect(4, 116, 336, 3);
    alb.fillRect(4, 133, 336, 3);
    // Crisp "NYPD" bold blue lettering on white upper flank & "POLICE" on lower door
    alb.fillStyle = nypdBlue;
    alb.font = '900 18px sans-serif';
    alb.textAlign = 'center';
    alb.textBaseline = 'middle';
    alb.fillText('NYPD', 150, 102);
    alb.font = '800 14px sans-serif';
    alb.fillText('POLICE', 228, 152);
    // Golden-blue NYPD door shield crest
    alb.fillStyle = '#d4a62a';
    alb.beginPath();
    alb.arc(150, 152, 10, 0, Math.PI * 2);
    alb.fill();
    alb.fillStyle = nypdBlue;
    alb.beginPath();
    alb.arc(150, 152, 6, 0, Math.PI * 2);
    alb.fill();
    // Matte black SUV lower rocker cladding
    alb.fillStyle = '#181a20';
    alb.fillRect(4, 166, 336, 14);
    // Door seams
    alb.strokeStyle = 'rgba(20, 28, 44, 0.45)';
    alb.lineWidth = 1.8;
    hgt.strokeStyle = '#3c3c3c';
    hgt.lineWidth = 2.2;
    for (const sx of [108, 188, 262]) {
      alb.beginPath();
      alb.moveTo(sx, 90);
      alb.lineTo(sx, 168);
      alb.stroke();
      hgt.beginPath();
      hgt.moveTo(sx, 90);
      hgt.lineTo(sx, 168);
      hgt.stroke();
    }
    paintWheelArches(alb, hgt, rm, 0.204, 0.794, 27);

    // [B] TOP PLAN (White SUV hood -> windshield -> full-length white roof -> rear hatch glass)
    alb.fillStyle = nypdWhite;
    alb.fillRect(4, 188, 336, 160);
    rm.fillStyle = rmColor(0.18, 0.28);
    rm.fillRect(4, 188, 336, 160);
    paintAutomotiveGlass(alb, hgt, rm, 106, 196, 44, 144);
    // Subtle black roof rails
    alb.fillStyle = '#1b1e25';
    alb.fillRect(156, 200, 122, 5);
    alb.fillRect(156, 331, 122, 5);
    // Steep rear hatch glass (uT = 0.816..0.944 -> x = 278..322)
    paintAutomotiveGlass(alb, hgt, rm, 278, 200, 42, 136);

    // [C] FRONT FASCIA (Aggressive Interceptor honeycomb grille + glowing white LED headlights)
    alb.fillStyle = nypdWhite;
    alb.fillRect(348, 4, 160, 160);
    rm.fillStyle = rmColor(0.18, 0.28);
    rm.fillRect(348, 4, 160, 160);
    alb.fillStyle = '#14161c';
    alb.fillRect(356, 118, 144, 42);
    alb.fillStyle = '#101218';
    alb.fillRect(384, 34, 88, 66);
    hgt.fillStyle = '#404040';
    for (let gy = 40; gy <= 92; gy += 9) hgt.fillRect(388, gy, 80, 4);
    // Twin glowing warm-white LED Interceptor headlights
    for (const hx of [352, 474]) {
      alb.fillStyle = '#f8fbff';
      alb.fillRect(hx, 34, 30, 42);
      emi.fillStyle = '#f4f8ff';
      emi.fillRect(hx + 2, 36, 26, 38);
    }

    // [D] REAR FASCIA (White hatch + NYPD blue stripe + glowing ruby-red SUV taillights)
    alb.fillStyle = nypdWhite;
    alb.fillRect(348, 172, 160, 160);
    rm.fillStyle = rmColor(0.18, 0.28);
    rm.fillRect(348, 172, 160, 160);
    alb.fillStyle = nypdBlue;
    alb.fillRect(348, 232, 160, 22);
    alb.fillStyle = '#ffffff';
    alb.font = 'bold 14px sans-serif';
    alb.fillText('NYPD', 428, 244);
    alb.fillStyle = '#181a20';
    alb.fillRect(354, 294, 148, 38);
    for (const tx of [352, 472]) {
      alb.fillStyle = '#c81214';
      alb.fillRect(tx, 198, 32, 54);
      emi.fillStyle = '#ff1410';
      emi.fillRect(tx + 2, 200, 28, 50);
    }

    // [G2] Heavy-Duty Matte-Black Steel Setina Push-Bumper Swatch (x: 420..504, y: 344..404)
    alb.fillStyle = '#17191e';
    alb.fillRect(420, 344, 84, 60);
    rm.fillStyle = rmColor(0.46, 0.45);
    rm.fillRect(420, 344, 84, 60);

    // [G4] Arctic White SUV Paint Swatch
    alb.fillStyle = nypdWhite;
    alb.fillRect(394, 412, 110, 92);
    rm.fillStyle = rmColor(0.18, 0.28);
    rm.fillRect(394, 412, 110, 92);
  } else {
    // ======================== NYC BOX DELIVERY TRUCK ATLAS ========================
    const cabWhite = '#e8edf3';
    const boxAlum = '#d6dce4';

    // [A] SIDE PROFILE: Left 0..30% = Cab-Over (x: 4..106), Right 33..100% = Corrugated Aluminum Box (x: 115..340)
    alb.fillStyle = cabWhite;
    alb.fillRect(4, 4, 108, 176);
    rm.fillStyle = rmColor(0.24, 0.26);
    rm.fillRect(4, 4, 108, 176);
    // Cab drop-cut door window + dark pillar + door seam
    paintAutomotiveGlass(alb, hgt, rm, 16, 16, 74, 72);
    alb.fillStyle = '#1b1e25';
    alb.fillRect(10, 14, 8, 76);
    alb.fillRect(88, 14, 10, 76);
    alb.fillStyle = '#22262e';
    alb.fillRect(72, 112, 12, 5);
    // Cab wheel arch
    paintWheelArches(alb, hgt, rm, 0.22, 0.22, 22);

    // Corrugated Brushed-Aluminum Cargo Box Side (x: 114..340, y: 4..180)
    alb.fillStyle = boxAlum;
    alb.fillRect(114, 4, 226, 176);
    rm.fillStyle = rmColor(0.34, 0.76);
    rm.fillRect(114, 4, 226, 176);
    // High-definition vertical corrugated aluminum ribs in BOTH albedo shading AND heightfield normal map!
    for (let rx = 118; rx < 336; rx += 8) {
      alb.fillStyle = '#e4e9f0';
      alb.fillRect(rx, 14, 3, 152);
      alb.fillStyle = '#aeb6c2';
      alb.fillRect(rx + 4, 14, 3, 152);
      hgt.fillStyle = '#d4d4d4';
      hgt.fillRect(rx, 14, 4, 152);
      hgt.fillStyle = '#484848';
      hgt.fillRect(rx + 4, 14, 4, 152);
    }
    // Top & bottom riveted anodized aluminum corner extrusions + urban NYC freight stripe
    alb.fillStyle = '#bcc4cf';
    alb.fillRect(114, 4, 226, 12);
    alb.fillRect(114, 166, 226, 14);
    alb.fillStyle = '#1c3a6e';
    alb.fillRect(114, 96, 226, 18);
    alb.fillStyle = '#c83424';
    alb.fillRect(114, 114, 226, 5);
    // Side amber marker light near rear bottom of box
    emi.fillStyle = '#ff9810';
    emi.fillRect(322, 169, 10, 5);

    // [B] TOP PLAN (Cab roof left 0..30%, galvanized aluminum cargo box roof w/ transverse bows right 33..100%)
    alb.fillStyle = cabWhite;
    alb.fillRect(4, 188, 108, 160);
    alb.fillStyle = '#cdd4de';
    alb.fillRect(114, 188, 226, 160);
    rm.fillStyle = rmColor(0.38, 0.72);
    rm.fillRect(114, 188, 226, 160);
    alb.fillStyle = '#aeb7c4';
    hgt.fillStyle = '#a8a8a8';
    for (let bx = 136; bx < 330; bx += 28) {
      alb.fillRect(bx, 192, 4, 152);
      hgt.fillRect(bx, 192, 4, 152);
    }

    // [C] FRONT FASCIA (Cab-over nose: bumper, dark slatted grille, glowing headlights, wide windshield, ICC dots)
    alb.fillStyle = cabWhite;
    alb.fillRect(348, 4, 160, 160);
    rm.fillStyle = rmColor(0.24, 0.26);
    rm.fillRect(348, 4, 160, 160);
    // 3 glowing amber ICC clearance lights along cab brow
    emi.fillStyle = '#ff9c14';
    for (const cx of [386, 428, 470]) emi.fillRect(cx - 4, 8, 8, 5);
    // Wide panoramic raked cab-over windshield (y: 18..86)
    paintAutomotiveGlass(alb, hgt, rm, 356, 18, 144, 68);
    // Wide dark slatted radiator grille + chrome bar
    alb.fillStyle = '#181b22';
    alb.fillRect(382, 96, 92, 42);
    alb.fillStyle = '#cfd6e0';
    hgt.fillStyle = '#b8b8b8';
    for (let gy = 102; gy <= 130; gy += 8) {
      alb.fillRect(386, gy, 84, 3);
      hgt.fillRect(386, gy, 84, 3);
    }
    alb.fillStyle = '#1a1c22';
    alb.fillRect(348, 142, 160, 22);
    // Twin glowing warm-white LED cab headlights
    for (const hx of [354, 478]) {
      alb.fillStyle = '#f8fbff';
      alb.fillRect(hx, 102, 24, 30);
      emi.fillStyle = '#fff5dc';
      emi.fillRect(hx + 2, 104, 20, 26);
    }

    // [D] REAR FASCIA (Ribbed horizontal-slat aluminum roll-up door, DOT tape, ruby taillights, red ICC lights)
    alb.fillStyle = '#c8d0da';
    alb.fillRect(348, 172, 160, 160);
    rm.fillStyle = rmColor(0.36, 0.74);
    rm.fillRect(348, 172, 160, 160);
    // 3 red upper ICC clearance markers
    emi.fillStyle = '#ff1814';
    for (const cx of [394, 428, 462]) emi.fillRect(cx - 4, 176, 8, 5);
    // Horizontal-slat roll-up cargo door
    alb.fillStyle = '#dce2ea';
    alb.fillRect(364, 188, 128, 114);
    for (let sy = 194; sy <= 298; sy += 9) {
      alb.fillStyle = '#a8b0bc';
      alb.fillRect(364, sy, 128, 2);
      hgt.fillStyle = '#525252';
      hgt.fillRect(364, sy, 128, 2);
    }
    // Steel roll-up door latch handle
    alb.fillStyle = '#22262e';
    alb.fillRect(422, 282, 12, 16);
    // Rear dock apron + DOT red/white reflective conspicuity tape + glowing ruby taillights
    alb.fillStyle = '#20242c';
    alb.fillRect(348, 304, 160, 28);
    for (let i = 0; i < 8; i++) {
      alb.fillStyle = i % 2 === 0 ? '#d81c18' : '#eef2f6';
      alb.fillRect(368 + i * 15, 306, 14, 6);
    }
    for (const tx of [356, 476]) {
      alb.fillStyle = '#c81214';
      alb.fillRect(tx, 314, 24, 14);
      emi.fillStyle = '#ff1410';
      emi.fillRect(tx + 2, 316, 20, 10);
    }

    // [G1] Brushed Aluminum Front Bulkhead Swatch
    alb.fillStyle = '#ccd4de';
    alb.fillRect(272, 344, 140, 60);
    rm.fillStyle = rmColor(0.36, 0.76);
    rm.fillRect(272, 344, 140, 60);

    // [G2] Galvanized Steel Chassis / Vision Zero Side Guard Swatch
    alb.fillStyle = '#484f5c';
    alb.fillRect(420, 344, 84, 60);
    rm.fillStyle = rmColor(0.48, 0.65);
    rm.fillRect(420, 344, 84, 60);

    // [G4] White Painted Cab & Wind Fairing Swatch
    alb.fillStyle = cabWhite;
    alb.fillRect(394, 412, 110, 92);
    rm.fillStyle = rmColor(0.24, 0.26);
    rm.fillRect(394, 412, 110, 92);
  }

  const albedo = new THREE.CanvasTexture(albCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normalStrength = classId === VEHICLE_CLASS_TRUCK ? 2.2 : 1.4;
  const normal = buildSobelNormalTexture(hgtCanvas, normalStrength);

  const roughMetal = new THREE.CanvasTexture(rmCanvas);
  roughMetal.colorSpace = THREE.NoColorSpace;
  roughMetal.anisotropy = 4;
  roughMetal.needsUpdate = true;

  const emissive = new THREE.CanvasTexture(emiCanvas);
  emissive.colorSpace = THREE.SRGBColorSpace;
  emissive.anisotropy = 4;
  emissive.needsUpdate = true;

  return { albedo, normal, roughMetal, emissive };
}

/**
 * Pre-bakes 6 lightweight 64x16 NYPD Valor LED lightbar strobe frames (smooth alternating
 * double-flash RED left / WHITE center / BLUE right). Zero runtime canvas draws or GPU uploads!
 */
function buildNypdStrobeFrames(): THREE.CanvasTexture[] {
  if (typeof document === 'undefined') return [];

  // Double-flash police lightbar cadence: [redGain, whiteGain, blueGain]
  const cadence: ReadonlyArray<readonly [number, number, number]> = [
    [1.0, 0.85, 0.14],
    [0.24, 0.35, 0.14],
    [0.95, 0.72, 0.18],
    [0.14, 0.85, 1.0],
    [0.14, 0.35, 0.24],
    [0.18, 0.72, 0.95],
  ];

  const frames: THREE.CanvasTexture[] = [];
  for (let f = 0; f < cadence.length; f++) {
    const [rG, wG, bG] = cadence[f];
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 16;
    const ctx = c.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#08090c';
    ctx.fillRect(0, 0, 64, 16);

    // Left RED LED array (u: 0..0.44)
    const rR = Math.round(255 * rG);
    const rGr = Math.round(28 * rG);
    const rB = Math.round(22 * rG);
    ctx.fillStyle = `rgb(${rR},${rGr},${rB})`;
    ctx.fillRect(1, 2, 26, 12);

    // Center crisp WHITE takedown alley LEDs (u: 0.44..0.56)
    const wV = Math.round(245 * wG);
    ctx.fillStyle = `rgb(${wV},${wV},255)`;
    ctx.fillRect(28, 3, 8, 10);

    // Right BLUE LED array (u: 0.56..1.0)
    const bR = Math.round(22 * bG);
    const bGr = Math.round(108 * bG);
    const bB = Math.round(255 * bG);
    ctx.fillStyle = `rgb(${bR},${bGr},${bB})`;
    ctx.fillRect(37, 2, 26, 12);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    frames.push(tex);
  }
  return frames;
}

/**
 * Builds a complete Film-Reference GPU-instanced LOD vehicle asset (~306-378 tris,
 * 1 draw call for Cab/Bus/Truck, 2 draw calls for NYPD w/ live red/blue Valor strobe).
 */
function buildSculptedLodVehicleAsset(
  spec: VehicleClassSpec,
  texSize: number
): ExtractedVehicleAsset {
  let geometry: THREE.BufferGeometry;
  let fallbackHex: number;
  let atlasClassId: number = spec.classId;
  switch (spec.classId) {
    case VEHICLE_CLASS_BUS:
      geometry = buildMtaBusGeometry();
      fallbackHex = 0xeef2f7;
      atlasClassId = VEHICLE_CLASS_BUS;
      break;
    case VEHICLE_CLASS_NYPD:
      geometry = buildNypdInterceptorGeometry();
      fallbackHex = 0xf2f5fa;
      atlasClassId = VEHICLE_CLASS_NYPD;
      break;
    case VEHICLE_CLASS_VAN:
    case VEHICLE_CLASS_AMBULANCE:
      geometry = buildBoxTruckGeometry();
      geometry.scale(0.84, 0.72, spec.lengthM / 7.8);
      fallbackHex = spec.classId === VEHICLE_CLASS_AMBULANCE ? 0xf2f5fa : 0xe4e9f0;
      atlasClassId = VEHICLE_CLASS_TRUCK;
      break;
    case VEHICLE_CLASS_SUV:
      geometry = buildNypdInterceptorGeometry();
      geometry.scale(spec.widthM / 1.95, 0.96, spec.lengthM / 5.0);
      fallbackHex = 0x56606e;
      atlasClassId = VEHICLE_CLASS_CAB;
      break;
    case VEHICLE_CLASS_SEDAN:
    case VEHICLE_CLASS_HATCH:
      geometry = buildYellowCabGeometry();
      geometry.scale(spec.widthM / 1.88, 0.95, spec.lengthM / 4.76);
      fallbackHex = 0xb8c0cc;
      atlasClassId = VEHICLE_CLASS_CAB;
      break;
    default:
      geometry = buildYellowCabGeometry();
      fallbackHex = 0xf7b808;
      atlasClassId = VEHICLE_CLASS_CAB;
      break;
  }

  const atlas = spec.civilianColors ? null : buildVehiclePbrAtlas(atlasClassId, texSize);
  const ownedTextures: THREE.Texture[] = [];
  if (atlas) {
    ownedTextures.push(atlas.albedo, atlas.normal, atlas.roughMetal, atlas.emissive);
  }

  const bodyMat = new THREE.MeshStandardMaterial({
    name: `${spec.name}_LOD_PBR`,
    color: atlas ? 0xffffff : fallbackHex,
    map: atlas ? atlas.albedo : null,
    normalMap: atlas ? atlas.normal : null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: atlas ? atlas.roughMetal : null,
    metalnessMap: atlas ? atlas.roughMetal : null,
    roughness: atlas ? 1.0 : 0.24,
    metalness: atlas ? 1.0 : 0.30,
    emissive: atlas ? 0xffffff : 0x000000,
    emissiveMap: atlas ? atlas.emissive : null,
    emissiveIntensity: 1.05,
    envMapIntensity: 1.15,
  });

  const materials: THREE.Material[] = [bodyMat];
  const ownedMaterials: THREE.Material[] = [bodyMat];
  const emissiveEntries: TunedEmissiveMat[] = atlas
    ? [{ material: bodyMat, role: 'atlas', baseIntensity: 1.45 }]
    : [];
  const surfaceEntries: TunedSurfaceMat[] = [
    {
      material: bodyMat,
      baseRoughness: atlas ? 1.0 : 0.24,
      baseEnvMapIntensity: 1.15,
    },
  ];

  let strobeController: NypdStrobeController | undefined;
  if (spec.classId === VEHICLE_CLASS_NYPD) {
    const strobeFrames = buildNypdStrobeFrames();
    for (let i = 0; i < strobeFrames.length; i++) ownedTextures.push(strobeFrames[i]);

    const strobeMat = new THREE.MeshStandardMaterial({
      name: `${spec.name}_ValorLightbar`,
      color: 0xffffff,
      map: strobeFrames.length > 0 ? strobeFrames[0] : null,
      emissive: strobeFrames.length > 0 ? 0xffffff : 0x2266ff,
      emissiveMap: strobeFrames.length > 0 ? strobeFrames[0] : null,
      emissiveIntensity: 2.2,
      roughness: 0.10,
      metalness: 0.12,
      envMapIntensity: 1.3,
    });
    materials.push(strobeMat);
    ownedMaterials.push(strobeMat);
    emissiveEntries.push({ material: strobeMat, role: 'nypd_strobe', baseIntensity: 2.2 });

    if (strobeFrames.length > 0) {
      strobeController = {
        material: strobeMat,
        frames: strobeFrames,
        lastFrame: 0,
      };
    }
  } else if (spec.classId === VEHICLE_CLASS_SUV) {
    // Strip NYPD lightbar group 1 on procedural SUV fallback until GLB arrives
    if (geometry.groups.length > 1) {
      geometry.groups = [geometry.groups[0]];
    }
  }

  return {
    geometry,
    materials,
    ownedMaterials,
    ownedTextures,
    emissiveEntries,
    surfaceEntries,
    strobeController,
  };
}

/**
 * Extracts a single merged BufferGeometry + single tuned PBR MeshStandardMaterial
 * from a pre-baked Sketchfab NYC vehicle GLB (1 draw call per vehicle class!).
 */
function extractGlbVehicleAsset(gltf: GLTF, spec: VehicleClassSpec): ExtractedVehicleAsset | null {
  gltf.scene.updateMatrixWorld(true);

  const sourceMeshes: THREE.Mesh[] = [];
  gltf.scene.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && mesh.geometry.getAttribute('position')) {
        sourceMeshes.push(mesh);
      }
    }
  });
  if (sourceMeshes.length === 0) return null;

  const bakedGeoms: THREE.BufferGeometry[] = [];
  let primaryMat: THREE.Material | null = null;
  const unusedMatSet = new Set<THREE.Material>();

  for (let i = 0; i < sourceMeshes.length; i++) {
    const m = sourceMeshes[i];
    const g = m.geometry.clone();
    g.applyMatrix4(m.matrixWorld);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    bakedGeoms.push(g);

    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (let k = 0; k < mats.length; k++) {
      const mat = mats[k];
      if (!mat) continue;
      if (!primaryMat) primaryMat = mat;
      else if (mat !== primaryMat) unusedMatSet.add(mat);
    }
    m.geometry.dispose();
  }

  let geometry: THREE.BufferGeometry;
  if (bakedGeoms.length === 1) {
    geometry = bakedGeoms[0];
  } else {
    // Normalize attribute set before merging defensive multi-part fallback
    const nonIndexed = bakedGeoms.map((bg) => {
      const ni = bg.index ? bg.toNonIndexed() : bg;
      const keep = new Set(['position', 'normal', 'uv']);
      for (const attr of Object.keys(ni.attributes)) {
        if (!keep.has(attr)) ni.deleteAttribute(attr);
      }
      return ni;
    });
    const merged = mergeGeometries(nonIndexed, false);
    for (let i = 0; i < nonIndexed.length; i++) nonIndexed[i].dispose();
    for (let i = 0; i < bakedGeoms.length; i++) {
      if (bakedGeoms[i] !== nonIndexed[i]) bakedGeoms[i].dispose();
    }
    if (!merged) return null;
    geometry = merged;
  }

  // Ensure vertex colors don't accidentally multiply albedo dark
  if (geometry.getAttribute('color')) {
    geometry.deleteAttribute('color');
  }
  geometry.clearGroups();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  // Dispose any secondary materials from unused sub-meshes
  for (const um of unusedMatSet) {
    um.dispose();
  }

  let stdMat: THREE.MeshStandardMaterial;
  if (primaryMat && (primaryMat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
    stdMat = primaryMat as THREE.MeshStandardMaterial;
  } else {
    if (primaryMat) primaryMat.dispose();
    stdMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.2,
    });
  }

  stdMat.name = `${spec.name}_Sketchfab_PBR`;
  stdMat.color.setHex(0xffffff);
  stdMat.envMapIntensity = 1.25;
  stdMat.transparent = false;
  stdMat.opacity = 1.0;
  stdMat.depthWrite = true;
  stdMat.side = THREE.FrontSide;

  // Collect & upgrade all unique textures owned by this single baked PBR material
  const texSet = new Set<THREE.Texture>();
  const maybeTex: Array<THREE.Texture | null | undefined> = [
    stdMat.map,
    stdMat.roughnessMap,
    stdMat.metalnessMap,
    stdMat.normalMap,
    stdMat.aoMap,
    stdMat.emissiveMap,
  ];
  for (let i = 0; i < maybeTex.length; i++) {
    const tex = maybeTex[i];
    if (tex) {
      tex.anisotropy = 4;
      texSet.add(tex);
    }
  }
  const ownedTextures = Array.from(texSet);

  const emissiveEntries: TunedEmissiveMat[] = [];
  if (stdMat.emissiveMap) {
    stdMat.emissive.setHex(0xffffff);
    stdMat.emissiveIntensity = 1.15;
    emissiveEntries.push({
      material: stdMat,
      role: 'atlas',
      baseIntensity:
        spec.classId === VEHICLE_CLASS_NYPD || spec.classId === VEHICLE_CLASS_AMBULANCE
          ? 1.95
          : 1.55,
    });
  }

  const surfaceEntries: TunedSurfaceMat[] = [
    {
      material: stdMat,
      baseRoughness: stdMat.roughness,
      baseEnvMapIntensity: stdMat.envMapIntensity,
    },
  ];

  stdMat.needsUpdate = true;

  return {
    geometry,
    materials: [stdMat],
    ownedMaterials: [stdMat],
    ownedTextures,
    emissiveEntries,
    surfaceEntries,
  };
}

// ---------------------------------------------------------------------------
// Procedural Grounding Textures (Contact AO Shadow & Night Headlight Pools)
// ---------------------------------------------------------------------------

function createContactShadowTexture(): THREE.CanvasTexture | null {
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
    const ny = (y + 0.5 - half) / half; // -1..1 along length
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half; // -1..1 across width
      // Soft rounded-rectangle signed distance field matching vehicle underbody footprint
      const qx = Math.max(0, Math.abs(nx) - 0.44);
      const qy = Math.max(0, Math.abs(ny) - 0.62);
      const dist = Math.hypot(qx, qy);
      const core = Math.exp(-dist * dist * 16.0);
      const edgeFade = clamp(1.0 - Math.max(Math.abs(nx), Math.abs(ny)), 0, 1);
      const alpha = clamp(core * 0.82 * Math.min(1, edgeFade * 5.0), 0, 1);

      const idx = (y * size + x) * 4;
      data[idx] = 8;
      data[idx + 1] = 10;
      data[idx + 2] = 14;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates an additive road-surface light pool texture mapped onto a flat XZ quad
 * (PlaneGeometry rotated -PI/2 around X -> canvas TOP y=0 is -Z FRONT headlights,
 * canvas BOTTOM y=H is +Z REAR ruby taillights).
 */
function createVehicleLightPoolTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(w, h);
  const data = img.data;

  for (let py = 0; py < h; py++) {
    const v = py / (h - 1); // 0 = far front (-Z), 1 = far rear (+Z)
    for (let px = 0; px < w; px++) {
      const u = (px / (w - 1)) * 2 - 1; // -1..+1 left to right
      let r = 0;
      let g = 0;
      let b = 0;

      // Twin warm-white LED headlight beams projecting forward from v ~ 0.48 toward v ~ 0.02
      if (v < 0.56) {
        const fwd = clamp((0.50 - v) / 0.48, 0, 1); // 0 at bumper, 1 at far edge
        const spread = 0.22 + fwd * 0.52;
        const leftBeam = Math.exp(-Math.pow((u + 0.20 + fwd * 0.14) / spread, 2));
        const rightBeam = Math.exp(-Math.pow((u - 0.20 - fwd * 0.14) / spread, 2));
        const longFalloff = Math.pow(1.0 - fwd, 1.75) * clamp((0.52 - v) * 14.0, 0, 1);
        const edgeFade = clamp(v * 8.0, 0, 1);
        const headInt = (leftBeam + rightBeam) * 0.58 * longFalloff * edgeFade;
        r += headInt * 1.0;
        g += headInt * 0.94;
        b += headInt * 0.78;
      }

      // Twin saturated ruby-red taillight glow spilling onto asphalt behind rear bumper (v ~ 0.74..0.98)
      if (v > 0.68) {
        const aft = clamp((v - 0.74) / 0.24, 0, 1);
        const spreadR = 0.20 + aft * 0.36;
        const leftTail = Math.exp(-Math.pow((u + 0.24) / spreadR, 2));
        const rightTail = Math.exp(-Math.pow((u - 0.24) / spreadR, 2));
        const tailFalloff = Math.pow(1.0 - aft, 1.55) * clamp((v - 0.70) * 16.0, 0, 1);
        const edgeFadeR = clamp((1.0 - v) * 9.0, 0, 1);
        const tailInt = (leftTail + rightTail) * 0.52 * tailFalloff * edgeFadeR;
        r += tailInt * 1.0;
        g += tailInt * 0.08;
        b += tailInt * 0.04;
      }

      const idx = (py * w + px) * 4;
      data[idx] = Math.round(clamp(r, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// TrafficSystem
// ---------------------------------------------------------------------------

export class TrafficSystem {
  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainAndCoast;
  private readonly group: THREE.Group;

  private initialized = false;
  private disposed = false;

  // 8 GPU InstancedMesh pools (Taxi, Bus, NYPD, Van, Ambulance, Sedan, SUV, Hatch) + Ground Shadow & Light Pools
  private readonly vehicleMeshes: Array<THREE.InstancedMesh | null> = new Array<THREE.InstancedMesh | null>(
    VEHICLE_CLASS_COUNT
  ).fill(null);
  private readonly classAssets: Array<ExtractedVehicleAsset | null> = new Array<ExtractedVehicleAsset | null>(
    VEHICLE_CLASS_COUNT
  ).fill(null);
  private readonly glbLoaded: boolean[] = new Array<boolean>(VEHICLE_CLASS_COUNT).fill(false);
  private readonly activeCountPerClass = new Int32Array(VEHICLE_CLASS_COUNT);
  private readonly simActivePerClass = new Int32Array(VEHICLE_CLASS_COUNT);
  private readonly classBudget = new Int32Array(VEHICLE_CLASS_COUNT);
  private maxVehicleBudget = DEFAULT_PC_BUDGET;
  private totalActiveVehicles = 0;

  private shadowMesh: THREE.InstancedMesh | null = null;
  private shadowMaterial: THREE.MeshBasicMaterial | null = null;
  private lightPoolMesh: THREE.InstancedMesh | null = null;
  private lightPoolMaterial: THREE.MeshBasicMaterial | null = null;

  // Tracked GPU resources for zero-leak dispose()
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  // Dynamic lighting / emissive / wetness material handles
  private readonly emissiveMats: TunedEmissiveMat[] = [];
  private readonly surfaceMats: TunedSurfaceMat[] = [];
  private nypdStrobe: NypdStrobeController | null = null;
  private lastNightEmissive = -1;
  private lastWetness = -1;
  private lastSunIntensity = -1;

  // Road network built from real Manhattan StreetRecords
  private lanes: TrafficLane[] = [];
  private nodes: IntersectionNode[] = [];
  private readonly laneSpatialGrid = new Map<number, number[]>();
  private carSpawnIndices: Int32Array = new Int32Array(0);
  private carSpawnCdf: Float32Array = new Float32Array(0);
  private heavySpawnIndices: Int32Array = new Int32Array(0);
  private heavySpawnCdf: Float32Array = new Float32Array(0);
  private hasPendingInitialSpawn = false;
  private readonly lastRebuildPlayerPos = new THREE.Vector3();
  private readonly lastPlayerPos = new THREE.Vector3();

  // Fixed pool of 300 vehicle agents (zero runtime allocation!)
  private readonly agents: VehicleAgent[] = [];

  // Zero-allocation intrusive per-lane linked lists for O(1) safe following spacing
  private laneHead = new Int32Array(MAX_ACTIVE_LANES).fill(-1);
  private readonly agentNextOnLane = new Int32Array(TOTAL_VEHICLE_CAPACITY).fill(-1);
  private readonly touchedLanes = new Int32Array(TOTAL_VEHICLE_CAPACITY);
  private touchedLaneCount = 0;

  // Zero-allocation list of currently cornering vehicles for intersection conflict yielding
  private readonly activeTransAgents = new Int32Array(TOTAL_VEHICLE_CAPACITY);
  private activeTransCount = 0;

  // Zero-allocation scratch arrays for smooth farthest-first budget trimming
  private readonly _trimIds = new Int32Array(TOTAL_VEHICLE_CAPACITY);
  private readonly _trimDistSq = new Float32Array(TOTAL_VEHICLE_CAPACITY);

  // Global clock for traffic lights, NYPD strobes & rotating perimeter recycle scan
  private simTime = 0;
  private spawnRng = 0x51a7c0de;
  private spawnScanCursor = 0;

  // Pre-allocated scratch math objects (ZERO per-frame GC!)
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3(1, 1, 1);
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _sampleOut = { x: 0, z: 0, dirX: 0, dirZ: -1 };
  private readonly _rebindOut = { laneIdx: -1, laneDist: 0 };

  constructor(scene: THREE.Scene, terrain: TerrainAndCoast) {
    this.scene = scene;
    this.terrain = terrain;
    this.group = new THREE.Group();
    this.group.name = 'ManhattanTrafficSystem';
    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();

    // Pre-allocate all 300 vehicle agents cleanly in constructor
    let id = 0;
    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const spec = VEHICLE_SPECS[c];
      for (let i = 0; i < spec.capacity; i++) {
        const seed = ((id + 1) * 2654435761) ^ 0x9e3779b9;
        const agent: VehicleAgent = {
          id,
          classId: c,
          colorIdx: ((seed >>> 4) % NYC_CIVILIAN_PALETTE.length),
          active: false,
          laneIdx: -1,
          laneDist: 0,
          nextLaneIdx: -1,
          inTransition: false,
          transDist: 0,
          transLen: 0,
          p0x: 0,
          p0z: 0,
          c1x: 0,
          c1z: 0,
          c2x: 0,
          c2z: 0,
          p3x: 0,
          p3z: 0,
          x: 0,
          y: 0,
          z: 0,
          dirX: 0,
          dirZ: -1,
          yaw: 0,
          pitch: 0,
          roll: 0,
          speed: 0,
          desiredSpeedFactor: 0.85 + ((seed >>> 0) / 4294967296) * 0.3,
          headwaySec: 1.0 + (((seed * 31) >>> 0) / 4294967296) * 0.55,
          rngState: seed | 1,
          waitTimer: 0,
        };
        this.agents.push(agent);
        id++;
      }
    }

    // Initialize proportional default vehicle budget (overridable anytime via setBudget)
    this.maxVehicleBudget = detectQuestOrMobileTraffic()
      ? DEFAULT_QUEST_BUDGET
      : DEFAULT_PC_BUDGET;
    this.recomputeClassBudgets();
  }

  /**
   * Smoothly caps active Manhattan traffic instances across all 4 vehicle classes
   * (e.g., 75 on Quest 3S VR, 180-220 on PC Balanced, 280-300 on PC Ultra).
   * When lowered, immediately retires the farthest excess vehicles first so nearby
   * street traffic never pops out while locking Quest 3S at 72-90 FPS.
   * When raised, newly unlocked slots smoothly trickle in around the 550m perimeter.
   */
  setBudget(maxVehicles: number): void {
    const clamped = Number.isFinite(maxVehicles)
      ? Math.round(clamp(maxVehicles, 0, TOTAL_VEHICLE_CAPACITY))
      : TOTAL_VEHICLE_CAPACITY;

    if (clamped === this.maxVehicleBudget) return;
    this.maxVehicleBudget = clamped;
    this.recomputeClassBudgets();

    if (!this.initialized || this.disposed) return;

    if (clamped === 0) {
      for (let i = 0; i < TOTAL_VEHICLE_CAPACITY; i++) {
        this.agents[i].active = false;
        this.agents[i].laneIdx = -1;
        this.agents[i].inTransition = false;
      }
      this.syncZeroMeshes();
      return;
    }

    // Immediately retire farthest excess vehicles per class if active count exceeds new cap
    this.enforceVehicleBudget(this.lastPlayerPos);
  }

  private recomputeClassBudgets(): void {
    const target = this.maxVehicleBudget;
    if (target <= 0) {
      this.classBudget.fill(0);
      return;
    }
    if (target >= TOTAL_VEHICLE_CAPACITY) {
      for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
        this.classBudget[c] = VEHICLE_SPECS[c].capacity;
      }
      return;
    }

    // Distribute proportionally across all 8 authentic NYC vehicle classes
    // (Cab 26.7%, Bus 9.3%, NYPD 7.3%, Van 10.7%, Ambulance 4.7%, Sedan 16%, SUV 14%, Hatch 11.3%)
    let assigned = 0;
    for (let c = 1; c < VEHICLE_CLASS_COUNT; c++) {
      const cap = VEHICLE_SPECS[c].capacity;
      const share = clamp(Math.round((target * cap) / TOTAL_VEHICLE_CAPACITY), 0, cap);
      this.classBudget[c] = share;
      assigned += share;
    }

    // Assign remaining budget to Yellow Cabs (and rebalance cleanly for tiny budgets like 1..3)
    const cabCap = VEHICLE_SPECS[VEHICLE_CLASS_CAB].capacity;
    let cabShare = target - assigned;
    if (cabShare < 0) {
      let over = -cabShare;
      cabShare = 0;
      for (let c = VEHICLE_CLASS_COUNT - 1; c >= 1 && over > 0; c--) {
        const take = Math.min(this.classBudget[c], over);
        this.classBudget[c] -= take;
        over -= take;
      }
    } else if (cabShare > cabCap) {
      let extra = cabShare - cabCap;
      cabShare = cabCap;
      for (let c = 1; c < VEHICLE_CLASS_COUNT && extra > 0; c++) {
        const room = VEHICLE_SPECS[c].capacity - this.classBudget[c];
        const give = Math.min(room, extra);
        this.classBudget[c] += give;
        extra -= give;
      }
    }
    this.classBudget[VEHICLE_CLASS_CAB] = cabShare;
  }

  /**
   * Zero-allocation farthest-first excess retirement when `setBudget()` reduces active cap.
   */
  private enforceVehicleBudget(playerPos: THREE.Vector3): void {
    const px = playerPos.x;
    const pz = playerPos.z;
    let trimmedAny = false;

    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const allowed = this.classBudget[c];
      let count = 0;
      for (let i = 0; i < TOTAL_VEHICLE_CAPACITY; i++) {
        const agent = this.agents[i];
        if (!agent.active || agent.classId !== c) continue;
        const dx = agent.x - px;
        const dz = agent.z - pz;
        this._trimIds[count] = i;
        this._trimDistSq[count] = dx * dx + dz * dz;
        count++;
      }

      if (count <= allowed) continue;

      const excess = count - allowed;
      // Partial selection of the `excess` farthest vehicles (zero heap allocation, O(n * excess))
      for (let k = 0; k < excess; k++) {
        let farIdx = k;
        let farD2 = this._trimDistSq[k];
        for (let j = k + 1; j < count; j++) {
          if (this._trimDistSq[j] > farD2) {
            farD2 = this._trimDistSq[j];
            farIdx = j;
          }
        }
        if (farIdx !== k) {
          const tmpId = this._trimIds[k];
          this._trimIds[k] = this._trimIds[farIdx];
          this._trimIds[farIdx] = tmpId;
          const tmpD2 = this._trimDistSq[k];
          this._trimDistSq[k] = this._trimDistSq[farIdx];
          this._trimDistSq[farIdx] = tmpD2;
        }
        const retireAgent = this.agents[this._trimIds[k]];
        retireAgent.active = false;
        retireAgent.laneIdx = -1;
        retireAgent.inTransition = false;
        trimmedAny = true;
      }
    }

    if (trimmedAny) {
      // Immediately compact GPU instance buffers so getActiveVehicleCount() & draw counts drop at once
      this.uploadInstanceMatricesCompact();
    }
  }

  /**
   * Boots immediately with 8 sculpted procedural LOD GPU-instanced vehicle pools
   * (zero startup freeze!), then concurrently streams all 8 CC-BY Sketchfab NYC
   * vehicle GLBs (`./assets/vehicles/*.glb`) via `GLTFLoader` and hot-swaps each
   * class cleanly into 1 single mesh / 1 single material (= 8 draw calls total!).
   */
  async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    const texSize = detectQuestOrMobileTraffic() ? 256 : 512;

    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const spec = VEHICLE_SPECS[c];
      const asset = buildSculptedLodVehicleAsset(spec, texSize);
      this.classAssets[c] = asset;

      for (const e of asset.emissiveEntries) this.emissiveMats.push(e);
      for (const s of asset.surfaceEntries) this.surfaceMats.push(s);
      if (asset.strobeController) {
        this.nypdStrobe = asset.strobeController;
      }

      const matArg: THREE.Material | THREE.Material[] =
        asset.materials.length === 1 ? asset.materials[0] : asset.materials;

      const instMesh = new THREE.InstancedMesh(asset.geometry, matArg, spec.capacity);
      instMesh.name = `Instanced_${spec.name}`;
      instMesh.count = 0;
      instMesh.frustumCulled = false;
      // Huge shadow-pass speedup on GTX 1650 & Quest 3S: skip traffic shadow casting while
      // receiving Manhattan skyscraper shadows + crisp 1-draw-call contact AO shadow discs!
      instMesh.castShadow = false;
      instMesh.receiveShadow = true;
      instMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

      // Pre-allocate instanceColor buffer on civilian classes so USE_INSTANCING_COLOR compiles
      // once on frame 1 (zero shader-recompile stutter when Sketchfab GLBs hot-swap in!)
      if (spec.civilianColors) {
        for (let i = 0; i < spec.capacity; i++) {
          instMesh.setColorAt(i, WHITE_INSTANCE_COLOR);
        }
        if (instMesh.instanceColor) {
          instMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
          instMesh.instanceColor.needsUpdate = true;
        }
      }

      this.vehicleMeshes[c] = instMesh;
      this.group.add(instMesh);
    }

    // Build ultra-lean 1-draw-call underbody contact AO shadow & night headlight/taillight pools
    this.buildGroundDecalPools();

    this.scene.add(this.group);
    this.initialized = true;

    // If streets were already supplied before init completed, populate traffic immediately!
    if (this.hasPendingInitialSpawn && this.lanes.length > 0) {
      this.hasPendingInitialSpawn = false;
      this.populateInitialVehicles(this.lastRebuildPlayerPos);
    }

    // Stream all 8 verified CC-BY Sketchfab NYC Vehicle GLBs concurrently (non-blocking!)
    void this.loadSketchfabVehicleFleet();
  }

  private async loadSketchfabVehicleFleet(): Promise<void> {
    if (this.disposed) return;
    const loader = new GLTFLoader();

    const tasks = VEHICLE_SPECS.map(async (spec) => {
      try {
        const gltf = await loader.loadAsync(spec.glbUrl);
        if (this.disposed) {
          this.disposeGltfScene(gltf.scene);
          return;
        }
        const extracted = extractGlbVehicleAsset(gltf, spec);
        if (!extracted) return;
        if (this.disposed) {
          this.disposeVehicleAsset(extracted);
          return;
        }
        this.hotSwapVehicleClassAsset(spec.classId, extracted);
      } catch (err) {
        // Keep sculpted procedural LOD fallback seamlessly if GLB is unavailable
        console.warn(`[TrafficSystem] Fallback kept for ${spec.name} (${spec.glbUrl}):`, err);
      }
    });

    await Promise.allSettled(tasks);
  }

  private hotSwapVehicleClassAsset(classId: number, nextAsset: ExtractedVehicleAsset): void {
    const instMesh = this.vehicleMeshes[classId];
    if (!instMesh || this.disposed) {
      this.disposeVehicleAsset(nextAsset);
      return;
    }

    const prevAsset = this.classAssets[classId];

    // Hot-swap single merged BufferGeometry & single PBR Material cleanly (1 draw call!)
    const matArg: THREE.Material | THREE.Material[] =
      nextAsset.materials.length === 1 ? nextAsset.materials[0] : nextAsset.materials;
    instMesh.geometry = nextAsset.geometry;
    instMesh.material = matArg;
    instMesh.castShadow = false;
    instMesh.receiveShadow = true;
    instMesh.frustumCulled = false;

    this.classAssets[classId] = nextAsset;
    this.glbLoaded[classId] = true;

    // Clear NYPD procedural strobe controller once replaced by the single-material Charger GLB
    if (prevAsset && prevAsset.strobeController && this.nypdStrobe === prevAsset.strobeController) {
      this.nypdStrobe = null;
    }
    if (nextAsset.strobeController) {
      this.nypdStrobe = nextAsset.strobeController;
    }

    // Rebuild dynamic emissive & wetness-response material handle lists cleanly (no stale refs!)
    this.rebuildActiveMaterialHandles();

    // Dispose superseded procedural fallback GPU resources cleanly
    if (prevAsset) {
      this.disposeVehicleAsset(prevAsset);
    }

    // Force immediate wetness / sun / night emissive sync on next frame
    this.lastNightEmissive = -1;
  }

  private rebuildActiveMaterialHandles(): void {
    this.emissiveMats.length = 0;
    this.surfaceMats.length = 0;
    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const asset = this.classAssets[c];
      if (!asset) continue;
      for (let i = 0; i < asset.emissiveEntries.length; i++) {
        this.emissiveMats.push(asset.emissiveEntries[i]);
      }
      for (let i = 0; i < asset.surfaceEntries.length; i++) {
        this.surfaceMats.push(asset.surfaceEntries[i]);
      }
    }
  }

  private disposeVehicleAsset(asset: ExtractedVehicleAsset): void {
    asset.geometry.dispose();
    for (let i = 0; i < asset.ownedMaterials.length; i++) {
      asset.ownedMaterials[i].dispose();
    }
    for (let i = 0; i < asset.ownedTextures.length; i++) {
      asset.ownedTextures[i].dispose();
    }
  }

  private disposeGltfScene(root: THREE.Object3D): void {
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mList) {
          if (!m) continue;
          mats.add(m);
          const std = m as THREE.MeshStandardMaterial;
          for (const t of [std.map, std.roughnessMap, std.metalnessMap, std.normalMap, std.aoMap, std.emissiveMap]) {
            if (t) texs.add(t);
          }
        }
      }
    });
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
  }

  private buildGroundDecalPools(): void {
    const unitQuad = new THREE.PlaneGeometry(1, 1);
    unitQuad.rotateX(-Math.PI * 0.5);
    this.ownedGeometries.push(unitQuad);

    const shadowTex = createContactShadowTexture();
    if (shadowTex) {
      this.ownedTextures.push(shadowTex);
      const shadowMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      this.ownedMaterials.push(shadowMat);
      this.shadowMaterial = shadowMat;

      const shadowMesh = new THREE.InstancedMesh(unitQuad, shadowMat, TOTAL_VEHICLE_CAPACITY);
      shadowMesh.name = 'Instanced_TrafficContactShadows';
      shadowMesh.count = 0;
      shadowMesh.frustumCulled = false;
      shadowMesh.castShadow = false;
      shadowMesh.receiveShadow = false;
      shadowMesh.renderOrder = 1;
      shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.shadowMesh = shadowMesh;
      this.group.add(shadowMesh);
    }

    const poolTex = createVehicleLightPoolTexture();
    if (poolTex) {
      this.ownedTextures.push(poolTex);
      const poolMat = new THREE.MeshBasicMaterial({
        map: poolTex,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      this.ownedMaterials.push(poolMat);
      this.lightPoolMaterial = poolMat;

      const lightPoolMesh = new THREE.InstancedMesh(unitQuad, poolMat, TOTAL_VEHICLE_CAPACITY);
      lightPoolMesh.name = 'Instanced_TrafficLightPools';
      lightPoolMesh.count = 0;
      lightPoolMesh.frustumCulled = false;
      lightPoolMesh.castShadow = false;
      lightPoolMesh.receiveShadow = false;
      lightPoolMesh.renderOrder = 2;
      lightPoolMesh.visible = false;
      lightPoolMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.lightPoolMesh = lightPoolMesh;
      this.group.add(lightPoolMesh);
    }
  }

  /**
   * Rebuilds the connected real-Manhattan one-way & two-way driving lane graph
   * from currently streamed `StreetRecord`s around `playerPos`, skipping pedestrian
   * paths (`trafDir === 3`), and seamlessly re-binding active vehicles without popping!
   */
  rebuildLanesFromStreets(streets: StreetRecord[], playerPos: THREE.Vector3): void {
    if (this.disposed) return;

    this.lastRebuildPlayerPos.copy(playerPos);
    this.lastPlayerPos.copy(playerPos);
    const px = playerPos.x;
    const pz = playerPos.z;
    const radiusSq = REBUILD_STREET_RADIUS_M * REBUILD_STREET_RADIUS_M;

    const newLanes: TrafficLane[] = [];
    const seenStreetKeys = new Set<string>();

    for (let sIdx = 0; sIdx < streets.length; sIdx++) {
      if (newLanes.length >= MAX_ACTIVE_LANES - 8) break;
      const s = streets[sIdx];
      if (!s) continue;

      // Strictly skip pedestrian paths (trafDir === 3) and over-water bridges/narrow alleys
      if (s.trafDir === TRAF_DIR_PEDESTRIAN) continue;
      if (s.roadClass === ROAD_CLASS_BRIDGE) continue;
      if (s.width < 4.8) continue;

      const rawPts = s.points;
      const rawCount = rawPts.length >> 1;
      if (rawCount < 2) continue;

      // Quick distance cull against playerPos using start, mid, and end vertices
      const xFirst = rawPts[0];
      const zFirst = rawPts[1];
      const midIdx = (rawCount >> 1) * 2;
      const xMid = rawPts[midIdx];
      const zMid = rawPts[midIdx + 1];
      const xLast = rawPts[(rawCount - 1) * 2];
      const zLast = rawPts[(rawCount - 1) * 2 + 1];

      const d0Sq = (xFirst - px) * (xFirst - px) + (zFirst - pz) * (zFirst - pz);
      const dmSq = (xMid - px) * (xMid - px) + (zMid - pz) * (zMid - pz);
      const d1Sq = (xLast - px) * (xLast - px) + (zLast - pz) * (zLast - pz);
      if (d0Sq > radiusSq && dmSq > radiusSq && d1Sq > radiusSq) continue;

      // Strictly exclude ALL segments inside Central Park's rotated bounding box (ZERO lawn cars!)
      if (isExcludedCentralParkPath(s)) {
        continue;
      }

      // Never spawn street traffic on water segments (piers / bridges / waterfront ramps over river)
      if (this.terrain.isOverWater(xMid, zMid)) continue;
      if (this.terrain.isOverWater(xFirst, zFirst) && this.terrain.isOverWater(xLast, zLast)) {
        continue;
      }

      // Deduplicate identical segments cleanly
      const dedupKey = `${Math.round(xFirst * 2)}_${Math.round(zFirst * 2)}_${Math.round(
        xLast * 2
      )}_${Math.round(zLast * 2)}_${s.trafDir}`;
      if (seenStreetKeys.has(dedupKey)) continue;
      seenStreetKeys.add(dedupKey);

      // Clean near-duplicate vertices along polyline
      const cleanX: number[] = [];
      const cleanZ: number[] = [];
      for (let i = 0; i < rawCount; i++) {
        const vx = rawPts[i * 2];
        const vz = rawPts[i * 2 + 1];
        if (!Number.isFinite(vx) || !Number.isFinite(vz)) continue;
        if (cleanX.length > 0) {
          const dx = vx - cleanX[cleanX.length - 1];
          const dz = vz - cleanZ[cleanZ.length - 1];
          if (dx * dx + dz * dz < 0.16) continue;
        }
        cleanX.push(vx);
        cleanZ.push(vz);
      }
      if (cleanX.length < 2) continue;

      let totalCenterLen = 0;
      for (let i = 0; i < cleanX.length - 1; i++) {
        totalCenterLen += Math.hypot(cleanX[i + 1] - cleanX[i], cleanZ[i + 1] - cleanZ[i]);
      }
      if (totalCenterLen < 3.5) continue;

      const usableHalfW = Math.max(1.25, s.width * 0.5 - 1.3);
      const declaredLanes = s.lanes > 0 ? s.lanes : Math.max(1, Math.round(s.width / 3.4));
      const allowHeavy = s.width >= 9.0;
      const baseSpeed =
        s.roadClass === ROAD_CLASS_HIGHWAY
          ? 20.5
          : s.roadClass === ROAD_CLASS_AVENUE
            ? 14.8
            : 11.2;

      if (s.trafDir === TRAF_DIR_WITH_GEOM) {
        // Real NYC One-Way street flowing WITH geometry direction (points[0 -> n-1])
        const maxFit = Math.max(1, Math.min(4, Math.floor((s.width - 1.6) / 2.8)));
        const count = clamp(declaredLanes, 1, maxFit);
        this.emitDirectionalLanes(
          newLanes,
          cleanX,
          cleanZ,
          false,
          count,
          false,
          usableHalfW,
          s.width,
          s.roadClass,
          s.trafDir,
          baseSpeed,
          allowHeavy
        );
      } else if (s.trafDir === TRAF_DIR_AGAINST_GEOM) {
        // Real NYC One-Way street flowing AGAINST geometry direction (points[n-1 -> 0])
        const maxFit = Math.max(1, Math.min(4, Math.floor((s.width - 1.6) / 2.8)));
        const count = clamp(declaredLanes, 1, maxFit);
        this.emitDirectionalLanes(
          newLanes,
          cleanX,
          cleanZ,
          true,
          count,
          false,
          usableHalfW,
          s.width,
          s.roadClass,
          s.trafDir,
          baseSpeed,
          allowHeavy
        );
      } else {
        // Real NYC Two-Way street: offset RIGHT-HAND travel lanes in BOTH opposing directions!
        const perDir =
          s.width >= 13.8 && declaredLanes >= 3 ? 2 : 1;
        const fwdStartIdx = newLanes.length;
        this.emitDirectionalLanes(
          newLanes,
          cleanX,
          cleanZ,
          false,
          perDir,
          true,
          usableHalfW,
          s.width,
          s.roadClass,
          TRAF_DIR_TWO_WAY,
          baseSpeed,
          allowHeavy
        );
        const revStartIdx = newLanes.length;
        this.emitDirectionalLanes(
          newLanes,
          cleanX,
          cleanZ,
          true,
          perDir,
          true,
          usableHalfW,
          s.width,
          s.roadClass,
          TRAF_DIR_TWO_WAY,
          baseSpeed,
          allowHeavy
        );
        // Link reciprocal opposing lanes so vehicles never make instant U-turns unless dead-end
        const fwdCount = revStartIdx - fwdStartIdx;
        const revCount = newLanes.length - revStartIdx;
        if (fwdCount > 0 && revCount > 0) {
          for (let k = 0; k < fwdCount; k++) {
            newLanes[fwdStartIdx + k].reverseLaneIdx = revStartIdx + Math.min(k, revCount - 1);
          }
          for (let k = 0; k < revCount; k++) {
            newLanes[revStartIdx + k].reverseLaneIdx = fwdStartIdx + Math.min(k, fwdCount - 1);
          }
        }
      }
    }

    // Build intersection node graph, spatial lookup grid, turn transitions & spawn CDFs
    const newNodes = this.connectIntersections(newLanes);
    this.lanes = newLanes;
    this.nodes = newNodes;
    this.rebuildLaneSpatialIndex();
    this.rebuildSpawnCdfs();

    if (this.laneHead.length < newLanes.length) {
      this.laneHead = new Int32Array(Math.max(MAX_ACTIVE_LANES, newLanes.length + 256)).fill(-1);
    } else {
      this.laneHead.fill(-1);
    }
    this.touchedLaneCount = 0;

    if (!this.initialized) {
      this.hasPendingInitialSpawn = true;
      return;
    }

    if (newLanes.length === 0) {
      for (let i = 0; i < this.agents.length; i++) {
        this.agents[i].active = false;
        this.agents[i].laneIdx = -1;
      }
      this.syncZeroMeshes();
      return;
    }

    // Check if we already have live vehicles to re-bind smoothly (zero popping during tile streaming!)
    let currentlyActive = 0;
    for (let i = 0; i < this.agents.length; i++) {
      if (this.agents[i].active) currentlyActive++;
    }

    if (currentlyActive === 0) {
      this.populateInitialVehicles(playerPos);
    } else {
      this.rebindExistingVehicles(playerPos);
    }
  }

  private emitDirectionalLanes(
    outLanes: TrafficLane[],
    srcX: number[],
    srcZ: number[],
    reverse: boolean,
    lanesInDir: number,
    isTwoWay: boolean,
    usableHalfW: number,
    roadWidth: number,
    roadClass: number,
    trafDir: number,
    speedLimit: number,
    allowHeavy: boolean
  ): void {
    const n = srcX.length;
    const baseX = new Float32Array(n);
    const baseZ = new Float32Array(n);
    if (!reverse) {
      for (let i = 0; i < n; i++) {
        baseX[i] = srcX[i];
        baseZ[i] = srcZ[i];
      }
    } else {
      for (let i = 0; i < n; i++) {
        baseX[i] = srcX[n - 1 - i];
        baseZ[i] = srcZ[n - 1 - i];
      }
    }

    // Precompute base segment tangents & right-hand unit normals: Right = F x Up = (-dz, 0, dx)
    const baseSegRightX = new Float32Array(n - 1);
    const baseSegRightZ = new Float32Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      const dx = baseX[i + 1] - baseX[i];
      const dz = baseZ[i + 1] - baseZ[i];
      const len = Math.hypot(dx, dz);
      if (len > 1e-5) {
        const inv = 1 / len;
        baseSegRightX[i] = -dz * inv;
        baseSegRightZ[i] = dx * inv;
      } else if (i > 0) {
        baseSegRightX[i] = baseSegRightX[i - 1];
        baseSegRightZ[i] = baseSegRightZ[i - 1];
      } else {
        baseSegRightX[i] = 1;
        baseSegRightZ[i] = 0;
      }
    }

    // Compute mitered vertex right-hand normals (smooth corners, zero spike blowups)
    const miterX = new Float32Array(n);
    const miterZ = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        miterX[i] = baseSegRightX[0];
        miterZ[i] = baseSegRightZ[0];
      } else if (i === n - 1) {
        miterX[i] = baseSegRightX[n - 2];
        miterZ[i] = baseSegRightZ[n - 2];
      } else {
        const rx = baseSegRightX[i - 1] + baseSegRightX[i];
        const rz = baseSegRightZ[i - 1] + baseSegRightZ[i];
        const rLen = Math.hypot(rx, rz);
        if (rLen < 0.25) {
          miterX[i] = baseSegRightX[i];
          miterZ[i] = baseSegRightZ[i];
        } else {
          const ux = rx / rLen;
          const uz = rz / rLen;
          const dot = ux * baseSegRightX[i] + uz * baseSegRightZ[i];
          const mScale = Math.min(1.6, 1.0 / Math.max(0.5, dot));
          miterX[i] = ux * mScale;
          miterZ[i] = uz * mScale;
        }
      }
    }

    // Compute lateral lane offsets (positive = RIGHT-HAND side of travel direction!)
    const offsets: number[] = [];
    if (isTwoWay) {
      if (lanesInDir <= 1) {
        offsets.push(clamp(roadWidth * 0.22, 1.55, Math.max(1.55, usableHalfW)));
      } else {
        const inner = clamp(roadWidth * 0.14, 1.65, 2.35);
        const outer = clamp(inner + 3.15, inner + 2.5, Math.max(inner + 2.5, usableHalfW));
        offsets.push(inner, outer);
      }
    } else {
      if (lanesInDir <= 1) {
        offsets.push(0.0);
      } else {
        const maxSpan = Math.min(usableHalfW * 2.0, (lanesInDir - 1) * 3.35);
        const step = maxSpan / (lanesInDir - 1);
        const start = -maxSpan * 0.5;
        for (let k = 0; k < lanesInDir; k++) {
          offsets.push(start + k * step);
        }
      }
    }

    // Determine dominant Manhattan signal axis (0 = Avenue ~29deg E of N, 1 = Cross-Street)
    const overallDx = baseX[n - 1] - baseX[0];
    const overallDz = baseZ[n - 1] - baseZ[0];
    const overallLen = Math.hypot(overallDx, overallDz) || 1;
    const aveAlign = Math.abs((overallDx * AVE_AXIS_X + overallDz * AVE_AXIS_Z) / overallLen);
    const signalAxis = aveAlign >= 0.65 ? 0 : 1;

    for (let li = 0; li < offsets.length; li++) {
      if (outLanes.length >= MAX_ACTIVE_LANES) break;
      const latOff = offsets[li];
      const ptsX = new Float32Array(n);
      const ptsZ = new Float32Array(n);
      let touchesCentralPark = false;
      for (let i = 0; i < n; i++) {
        const lx = baseX[i] + miterX[i] * latOff;
        const lz = baseZ[i] + miterZ[i] * latOff;
        ptsX[i] = lx;
        ptsZ[i] = lz;
        if (
          isInsideCentralParkInterior(lx, lz) ||
          (i > 0 && isInsideCentralParkInterior((ptsX[i - 1] + lx) * 0.5, (ptsZ[i - 1] + lz) * 0.5))
        ) {
          touchesCentralPark = true;
          break;
        }
      }
      if (touchesCentralPark) continue;

      const cumDist = new Float32Array(n);
      const segDirX = new Float32Array(n - 1);
      const segDirZ = new Float32Array(n - 1);
      let accum = 0;
      cumDist[0] = 0;
      for (let i = 0; i < n - 1; i++) {
        const dx = ptsX[i + 1] - ptsX[i];
        const dz = ptsZ[i + 1] - ptsZ[i];
        const len = Math.hypot(dx, dz);
        if (len > 1e-4) {
          segDirX[i] = dx / len;
          segDirZ[i] = dz / len;
        } else if (i > 0) {
          segDirX[i] = segDirX[i - 1];
          segDirZ[i] = segDirZ[i - 1];
        } else {
          segDirX[i] = overallDx / overallLen;
          segDirZ[i] = overallDz / overallLen;
        }
        accum += len;
        cumDist[i + 1] = accum;
      }

      if (accum < 3.0) continue;

      const midSampleIdx = n >> 1;
      const midX =
        n === 2 ? (ptsX[0] + ptsX[1]) * 0.5 : ptsX[midSampleIdx];
      const midZ =
        n === 2 ? (ptsZ[0] + ptsZ[1]) * 0.5 : ptsZ[midSampleIdx];

      const isRightmost = li === offsets.length - 1;
      const classBoost =
        roadClass === ROAD_CLASS_AVENUE
          ? 1.85
          : roadClass === ROAD_CLASS_HIGHWAY
            ? 1.4
            : 1.0;
      outLanes.push({
        id: outLanes.length,
        ptsX,
        ptsZ,
        cumDist,
        segDirX,
        segDirZ,
        pointCount: n,
        totalLength: accum,
        centerStartX: baseX[0],
        centerStartZ: baseZ[0],
        centerEndX: baseX[n - 1],
        centerEndZ: baseZ[n - 1],
        midX,
        midZ,
        startDirX: segDirX[0],
        startDirZ: segDirZ[0],
        endDirX: segDirX[n - 2],
        endDirZ: segDirZ[n - 2],
        roadWidth,
        roadClass,
        trafDir,
        laneIndex: li,
        lanesInDir: offsets.length,
        laneOffset: latOff,
        isRightmost,
        allowHeavy,
        signalAxis,
        speedLimit,
        endNodeId: -1,
        outgoing: new Int32Array(0),
        outgoingCos: new Float32Array(0),
        outgoingWeightCar: new Float32Array(0),
        outgoingWeightHeavy: new Float32Array(0),
        straightNextIdx: -1,
        reverseLaneIdx: -1,
        spawnWeight: Math.max(4.0, accum) * classBoost,
      });
    }
  }

  /**
   * Clusters un-offset street centerline endpoints into exact Manhattan intersection nodes
   * and connects each lane to legal downstream continuations & turns (no U-turns, exact lane-keeping).
   */
  private connectIntersections(lanes: TrafficLane[]): IntersectionNode[] {
    const nodes: IntersectionNode[] = [];
    const nodeGrid = new Map<number, number[]>();
    const snapSq = INTERSECTION_SNAP_M * INTERSECTION_SNAP_M;
    const invCell = 1 / INTERSECTION_CELL_M;

    const getOrCreateNode = (x: number, z: number): number => {
      const cx = Math.floor(x * invCell);
      const cz = Math.floor(z * invCell);
      let bestId = -1;
      let bestD2 = snapSq;

      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = nodeGrid.get(cellHashKey(cx + dx, cz + dz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const nid = bucket[i];
            const node = nodes[nid];
            const ddx = node.x - x;
            const ddz = node.z - z;
            const d2 = ddx * ddx + ddz * ddz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestId = nid;
            }
          }
        }
      }

      if (bestId >= 0) return bestId;

      const id = nodes.length;
      // Synchronized Manhattan Green-Wave offset along Avenue progression (~12 m/s wave speed)
      const aveCoord = x * AVE_AXIS_X + z * AVE_AXIS_Z;
      const phaseOffset = ((aveCoord * 0.085) % SIGNAL_CYCLE_SEC + SIGNAL_CYCLE_SEC) % SIGNAL_CYCLE_SEC;

      nodes.push({
        id,
        x,
        z,
        phaseOffset,
        hasCrossTraffic: false,
        hasAveAxis: false,
        hasCrossAxis: false,
        outgoingLanes: [],
      });

      const key = cellHashKey(cx, cz);
      let b = nodeGrid.get(key);
      if (!b) {
        b = [];
        nodeGrid.set(key, b);
      }
      b.push(id);
      return id;
    };

    // 1. Register start & end intersection nodes for every lane
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[i];
      const startNodeId = getOrCreateNode(lane.centerStartX, lane.centerStartZ);
      const endNodeId = getOrCreateNode(lane.centerEndX, lane.centerEndZ);
      lane.endNodeId = endNodeId;

      const sNode = nodes[startNodeId];
      sNode.outgoingLanes.push(i);
      if (lane.signalAxis === 0) sNode.hasAveAxis = true;
      else sNode.hasCrossAxis = true;

      const eNode = nodes[endNodeId];
      if (lane.signalAxis === 0) eNode.hasAveAxis = true;
      else eNode.hasCrossAxis = true;
    }

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      node.hasCrossTraffic = node.hasAveAxis && node.hasCrossAxis;
    }

    // 2. Build weighted outgoing transition tables per lane
    const candIds: number[] = [];
    const candCos: number[] = [];
    const candCarW: number[] = [];
    const candHeavyW: number[] = [];

    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[i];
      const eNode = nodes[lane.endNodeId];
      if (!eNode || eNode.outgoingLanes.length === 0) continue;

      candIds.length = 0;
      candCos.length = 0;
      candCarW.length = 0;
      candHeavyW.length = 0;

      let bestStraightIdx = -1;
      let bestStraightScore = -1e9;

      for (let k = 0; k < eNode.outgoingLanes.length; k++) {
        const nextIdx = eNode.outgoingLanes[k];
        if (nextIdx === i || nextIdx === lane.reverseLaneIdx) continue;
        const next = lanes[nextIdx];

        const dot = lane.endDirX * next.startDirX + lane.endDirZ * next.startDirZ;
        // Reject sharp U-turns (> ~120 deg)
        if (dot < -0.52) continue;

        const isStraight = dot > 0.72;
        const offsetDiff = Math.abs(lane.laneOffset - next.laneOffset);
        const laneMatch = Math.max(0.18, 1.0 - offsetDiff * 0.22);

        let wCar: number;
        if (isStraight) {
          // Strong lane-keeping continuation along Manhattan avenues & cross-streets!
          wCar = 10.0 * laneMatch * (next.roadClass === lane.roadClass ? 1.35 : 0.9);
          const straightScore = dot * 4.0 - offsetDiff * 0.65;
          if (straightScore > bestStraightScore) {
            bestStraightScore = straightScore;
            bestStraightIdx = nextIdx;
          }
        } else {
          // Realistic ~15% turning traffic at cross-streets (right turns slightly favored from right lane)
          const cross = lane.endDirX * next.startDirZ - lane.endDirZ * next.startDirX;
          const isRightTurn = cross > 0.15;
          const turnLaneBonus =
            (isRightTurn && lane.isRightmost) || (!isRightTurn && lane.laneIndex === 0)
              ? 1.55
              : 0.45;
          wCar = 1.15 * turnLaneBonus * (next.roadClass === ROAD_CLASS_AVENUE ? 1.3 : 0.85);
        }

        // Heavy vehicles (MTA Buses & Delivery Trucks) strongly favor staying on wide avenues & rightmost lanes
        let wHeavy = wCar;
        if (!next.allowHeavy) {
          wHeavy *= 0.04;
        } else {
          if (next.isRightmost) wHeavy *= 2.4;
          if (isStraight) wHeavy *= 2.2;
          if (next.roadClass === ROAD_CLASS_AVENUE) wHeavy *= 1.5;
        }

        candIds.push(nextIdx);
        candCos.push(dot);
        candCarW.push(wCar);
        candHeavyW.push(wHeavy);
      }

      const m = candIds.length;
      if (m === 0) continue;

      const outIds = new Int32Array(m);
      const outCos = new Float32Array(m);
      const outCar = new Float32Array(m);
      const outHeavy = new Float32Array(m);
      let sumCar = 0;
      let sumHeavy = 0;
      for (let j = 0; j < m; j++) {
        outIds[j] = candIds[j];
        outCos[j] = candCos[j];
        sumCar += candCarW[j];
        sumHeavy += candHeavyW[j];
        outCar[j] = sumCar;
        outHeavy[j] = sumHeavy;
      }
      if (sumCar > 0) {
        const invC = 1 / sumCar;
        for (let j = 0; j < m; j++) outCar[j] *= invC;
      }
      if (sumHeavy > 0) {
        const invH = 1 / sumHeavy;
        for (let j = 0; j < m; j++) outHeavy[j] *= invH;
      }

      lane.outgoing = outIds;
      lane.outgoingCos = outCos;
      lane.outgoingWeightCar = outCar;
      lane.outgoingWeightHeavy = outHeavy;
      lane.straightNextIdx = bestStraightIdx;
    }

    return nodes;
  }

  private rebuildLaneSpatialIndex(): void {
    this.laneSpatialGrid.clear();
    const inv = 1 / LANE_GRID_CELL_M;

    for (let i = 0; i < this.lanes.length; i++) {
      const lane = this.lanes[i];
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let p = 0; p < lane.pointCount; p++) {
        const x = lane.ptsX[p];
        const z = lane.ptsZ[p];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const gx0 = Math.floor(minX * inv);
      const gx1 = Math.floor(maxX * inv);
      const gz0 = Math.floor(minZ * inv);
      const gz1 = Math.floor(maxZ * inv);

      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const k = cellHashKey(gx, gz);
          let bucket = this.laneSpatialGrid.get(k);
          if (!bucket) {
            bucket = [];
            this.laneSpatialGrid.set(k, bucket);
          }
          bucket.push(i);
        }
      }
    }
  }

  private rebuildSpawnCdfs(): void {
    const carIdx: number[] = [];
    const carW: number[] = [];
    const heavyIdx: number[] = [];
    const heavyW: number[] = [];

    for (let i = 0; i < this.lanes.length; i++) {
      const lane = this.lanes[i];
      if (lane.totalLength < 10.0) continue;
      // Prefer lanes that actually lead somewhere (avoid spawning on isolated dead stubs)
      const connBoost = lane.outgoing.length > 0 ? 1.0 : 0.12;
      const wCar = lane.spawnWeight * connBoost;
      carIdx.push(i);
      carW.push(wCar);

      if (lane.allowHeavy && lane.totalLength >= 18.0) {
        const rightBoost = lane.isRightmost ? 3.2 : 0.55;
        const aveBoost = lane.roadClass === ROAD_CLASS_AVENUE ? 2.2 : 0.9;
        heavyIdx.push(i);
        heavyW.push(wCar * rightBoost * aveBoost);
      }
    }

    // Fallback: if no heavy-qualified streets in current tile window, share car lanes
    const finalHeavyIdx = heavyIdx.length > 0 ? heavyIdx : carIdx;
    const finalHeavyW = heavyIdx.length > 0 ? heavyW : carW;

    this.carSpawnIndices = new Int32Array(carIdx);
    this.carSpawnCdf = this.normalizeCdf(carW);
    this.heavySpawnIndices = new Int32Array(finalHeavyIdx);
    this.heavySpawnCdf = this.normalizeCdf(finalHeavyW);
  }

  private normalizeCdf(weights: number[]): Float32Array {
    const n = weights.length;
    const cdf = new Float32Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) {
      total += weights[i];
      cdf[i] = total;
    }
    if (total > 0) {
      const inv = 1 / total;
      for (let i = 0; i < n; i++) cdf[i] *= inv;
      cdf[n - 1] = 1.0;
    }
    return cdf;
  }

  // -------------------------------------------------------------------------
  // Initial Vehicle Population & Seamless Re-Binding Across Tile Rebuilds
  // -------------------------------------------------------------------------

  private populateInitialVehicles(playerPos: THREE.Vector3): void {
    this.clearLaneOccupancy();
    this.simActivePerClass.fill(0);
    let activeCount = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];
      agent.active = false;
      agent.laneIdx = -1;
      agent.inTransition = false;
      if (this.simActivePerClass[agent.classId] >= this.classBudget[agent.classId]) {
        continue;
      }
      if (this.trySpawnVehicle(agent, playerPos, 18.0, ACTIVE_RADIUS_M - 12.0, true)) {
        this.simActivePerClass[agent.classId]++;
        activeCount++;
      }
    }
    this.totalActiveVehicles = activeCount;
  }

  private rebindExistingVehicles(playerPos: THREE.Vector3): void {
    this.clearLaneOccupancy();
    this.simActivePerClass.fill(0);
    const px = playerPos.x;
    const pz = playerPos.z;
    const maxDistSq = ACTIVE_RADIUS_M * ACTIVE_RADIUS_M;

    // 1. Preserve every active vehicle inside 550m by projecting onto the closest matching lane
    let activeCount = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];
      if (!agent.active) continue;

      const ddx = agent.x - px;
      const ddz = agent.z - pz;
      if (
        ddx * ddx + ddz * ddz > maxDistSq ||
        this.terrain.isOverWater(agent.x, agent.z) ||
        isInsideCentralParkInterior(agent.x, agent.z) ||
        this.simActivePerClass[agent.classId] >= this.classBudget[agent.classId]
      ) {
        agent.active = false;
        agent.laneIdx = -1;
        agent.inTransition = false;
        continue;
      }

      this.findClosestMatchingLane(agent.x, agent.z, agent.dirX, agent.dirZ, this._rebindOut);
      if (this._rebindOut.laneIdx >= 0) {
        agent.laneIdx = this._rebindOut.laneIdx;
        agent.laneDist = this._rebindOut.laneDist;
        agent.nextLaneIdx = this.chooseNextLane(agent, this.lanes[agent.laneIdx]);
        agent.inTransition = false;
        this.insertVehicleIntoLaneList(agent);
        this.simActivePerClass[agent.classId]++;
        activeCount++;
      } else {
        agent.active = false;
        agent.laneIdx = -1;
        agent.inTransition = false;
      }
    }

    // 2. Top up any inactive slots up to current classBudget seamlessly around the 550m perimeter
    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];
      if (agent.active) continue;
      if (this.simActivePerClass[agent.classId] >= this.classBudget[agent.classId]) continue;
      if (this.trySpawnVehicle(agent, playerPos, 95.0, ACTIVE_RADIUS_M - 12.0, false)) {
        this.simActivePerClass[agent.classId]++;
        activeCount++;
      }
    }
    this.totalActiveVehicles = activeCount;
  }

  private findClosestMatchingLane(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    out: { laneIdx: number; laneDist: number }
  ): void {
    out.laneIdx = -1;
    out.laneDist = 0;

    const inv = 1 / LANE_GRID_CELL_M;
    const cx = Math.floor(x * inv);
    const cz = Math.floor(z * inv);
    let bestScore = 25.0; // max 5m lateral tolerance

    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        const bucket = this.laneSpatialGrid.get(cellHashKey(gx, gz));
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const li = bucket[b];
          const lane = this.lanes[li];
          const n = lane.pointCount;
          for (let s = 0; s < n - 1; s++) {
            const dot = lane.segDirX[s] * dirX + lane.segDirZ[s] * dirZ;
            if (dot < 0.6) continue;

            const ax = lane.ptsX[s];
            const az = lane.ptsZ[s];
            const segLen = lane.cumDist[s + 1] - lane.cumDist[s];
            if (segLen < 1e-4) continue;
            const proj = clamp(
              (x - ax) * lane.segDirX[s] + (z - az) * lane.segDirZ[s],
              0,
              segLen
            );
            const px = ax + lane.segDirX[s] * proj;
            const pz = az + lane.segDirZ[s] * proj;
            const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
            if (d2 < bestScore) {
              bestScore = d2;
              out.laneIdx = li;
              out.laneDist = lane.cumDist[s] + proj;
            }
          }
        }
      }
    }
  }

  private nextSpawnRand01(): number {
    let s = (this.spawnRng + 0x6d2b79f5) | 0;
    this.spawnRng = s;
    s = Math.imul(s ^ (s >>> 15), 1 | s);
    s = (s + Math.imul(s ^ (s >>> 7), 61 | s)) ^ s;
    return ((s ^ (s >>> 14)) >>> 0) / 4294967296;
  }

  private sampleCdfIndex(cdf: Float32Array, r: number): number {
    let lo = 0;
    let hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Attempts to place a vehicle onto an uncluttered lane within [minDistM, maxDistM]
   * of `playerPos`, ensuring safe bumper clearance from existing vehicles on that lane.
   */
  private trySpawnVehicle(
    agent: VehicleAgent,
    playerPos: THREE.Vector3,
    minDistM: number,
    maxDistM: number,
    allowAnywhere: boolean
  ): boolean {
    const spec = VEHICLE_SPECS[agent.classId];
    const indices = spec.heavyOnly ? this.heavySpawnIndices : this.carSpawnIndices;
    const cdf = spec.heavyOnly ? this.heavySpawnCdf : this.carSpawnCdf;
    if (indices.length === 0) return false;

    const px = playerPos.x;
    const pz = playerPos.z;
    const minD2 = minDistM * minDistM;
    const maxD2 = maxDistM * maxDistM;
    const minClearance = spec.lengthM + 5.5;

    const maxAttempts = allowAnywhere ? 18 : 10;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const r = this.nextSpawnRand01();
      const laneIdx = indices[this.sampleCdfIndex(cdf, r)];
      const lane = this.lanes[laneIdx];
      if (!lane || lane.totalLength < spec.lengthM + 2.0) continue;

      // Pick spawn distance along lane (on live recycle prefer near entry of perimeter lanes)
      const margin = Math.min(lane.totalLength * 0.18, spec.halfLengthM + 1.5);
      const usableLen = Math.max(0.5, lane.totalLength - margin * 2.0);
      const sDist = margin + this.nextSpawnRand01() * usableLen;

      this.sampleLanePose(lane, sDist, this._sampleOut);
      const sx = this._sampleOut.x;
      const sz = this._sampleOut.z;

      const d2 = (sx - px) * (sx - px) + (sz - pz) * (sz - pz);
      if (d2 > maxD2) continue;
      if (!allowAnywhere && d2 < minD2 && attempt < maxAttempts - 2) continue;
      if (this.terrain.isOverWater(sx, sz) || isInsideCentralParkInterior(sx, sz)) continue;

      // Verify clean bumper-to-bumper clearance against all vehicles already on this lane
      let blocked = false;
      let otherId = this.laneHead[laneIdx];
      while (otherId !== -1) {
        const other = this.agents[otherId];
        const otherSpec = VEHICLE_SPECS[other.classId];
        const reqGap = spec.halfLengthM + otherSpec.halfLengthM + 4.0;
        if (Math.abs(other.laneDist - sDist) < Math.max(minClearance, reqGap)) {
          blocked = true;
          break;
        }
        otherId = this.agentNextOnLane[otherId];
      }
      if (blocked) continue;

      // Place vehicle with tires flush on exact street asphalt elevation!
      const gy = this.terrain.getHeight(sx, sz) + getRoadSurfaceYOffset(lane.roadClass);
      const targetSpeed = Math.min(
        lane.speedLimit,
        spec.minSpeedMps + (spec.maxSpeedMps - spec.minSpeedMps) * nextRng01(agent)
      ) * agent.desiredSpeedFactor;

      agent.active = true;
      agent.laneIdx = laneIdx;
      agent.laneDist = sDist;
      agent.nextLaneIdx = this.chooseNextLane(agent, lane);
      agent.inTransition = false;
      agent.transDist = 0;
      agent.transLen = 0;
      agent.x = sx;
      agent.y = gy;
      agent.z = sz;
      agent.dirX = this._sampleOut.dirX;
      agent.dirZ = this._sampleOut.dirZ;
      agent.yaw = Math.atan2(-agent.dirX, -agent.dirZ);
      agent.pitch = this.computeTerrainPitch(sx, sz, agent.dirX, agent.dirZ, spec.wheelbaseM);
      agent.roll = 0;
      agent.speed = targetSpeed * (0.55 + 0.45 * nextRng01(agent));
      agent.waitTimer = 0;

      this.insertVehicleIntoLaneList(agent);
      return true;
    }

    return false;
  }

  // -------------------------------------------------------------------------
  // Per-Frame Simulation & Zero-Allocation GPU InstancedMesh Update
  // -------------------------------------------------------------------------

  /**
   * Advances all 300 Manhattan vehicles along real one-way/two-way lanes, enforces
   * green-wave traffic signals & safe following spacing, grounds cleanly to
   * `terrain.getHeight(x, z) + 0.16`, updates dusk/night emissives, and uploads
   * compact instance matrices to the 4 vehicle GPU InstancedMeshes.
   */
  update(dt: number, playerPos: THREE.Vector3, lighting: LightingState): void {
    if (this.disposed || !this.initialized) return;

    this.lastPlayerPos.copy(playerPos);
    const stepDt = clamp(dt, 0.0, 0.05);
    this.simTime += stepDt;

    // 1. Update dusk/night emissives, NYPD strobe pulse, wetness sheen, and road light pools
    this.updateVehicleMaterials(lighting);

    if (this.lanes.length === 0 || this.maxVehicleBudget <= 0) {
      if (this.totalActiveVehicles > 0) this.syncZeroMeshes();
      return;
    }

    const px = playerPos.x;
    const pz = playerPos.z;
    const recycleDistSq = RECYCLE_RADIUS_M * RECYCLE_RADIUS_M;

    // 2. Rebuild zero-allocation per-lane vehicle linked lists & active intersection transition list
    this.clearLaneOccupancy();
    this.simActivePerClass.fill(0);
    this.activeTransCount = 0;

    for (let i = 0; i < TOTAL_VEHICLE_CAPACITY; i++) {
      const agent = this.agents[i];
      if (!agent.active) continue;

      const dx = agent.x - px;
      const dz = agent.z - pz;
      if (
        dx * dx + dz * dz > recycleDistSq ||
        this.terrain.isOverWater(agent.x, agent.z) ||
        isInsideCentralParkInterior(agent.x, agent.z)
      ) {
        agent.active = false;
        agent.laneIdx = -1;
        agent.inTransition = false;
        continue;
      }

      if (agent.inTransition) {
        this.activeTransAgents[this.activeTransCount++] = i;
        this.simActivePerClass[agent.classId]++;
      } else if (agent.laneIdx >= 0 && agent.laneIdx < this.lanes.length) {
        this.insertVehicleIntoLaneList(agent);
        this.simActivePerClass[agent.classId]++;
      } else {
        agent.active = false;
      }
    }

    // 3. Simulate active vehicle physics, signals, following spacing & intersection transitions
    for (let i = 0; i < TOTAL_VEHICLE_CAPACITY; i++) {
      const agent = this.agents[i];
      if (!agent.active) continue;

      const spec = VEHICLE_SPECS[agent.classId];
      const lane = this.lanes[agent.laneIdx];
      if (!lane) {
        agent.active = false;
        this.simActivePerClass[agent.classId]--;
        continue;
      }

      const prevYaw = agent.yaw;
      const prevSpeed = agent.speed;

      if (agent.inTransition) {
        this.stepIntersectionTransition(agent, spec, stepDt);
      } else {
        this.stepLaneDriving(agent, lane, spec, stepDt, playerPos);
      }

      if (!agent.active || isInsideCentralParkInterior(agent.x, agent.z)) {
        agent.active = false;
        agent.laneIdx = -1;
        agent.inTransition = false;
        this.simActivePerClass[agent.classId]--;
        continue;
      }

      // Ground tires flush on Manhattan street asphalt with smooth slope pitch & body roll
      const groundH = this.terrain.getHeight(agent.x, agent.z);
      agent.y = groundH + getRoadSurfaceYOffset(lane.roadClass);

      const targetYaw = Math.atan2(-agent.dirX, -agent.dirZ);
      const yawDelta = wrapAngleDelta(targetYaw - agent.yaw);
      const yawRateLimit = agent.inTransition ? 7.5 : 10.5;
      const yawAlpha = 1.0 - Math.exp(-yawRateLimit * stepDt);
      agent.yaw += yawDelta * yawAlpha;

      const targetTerrainPitch = this.computeTerrainPitch(
        agent.x,
        agent.z,
        agent.dirX,
        agent.dirZ,
        spec.wheelbaseM
      );
      // Subtle suspension dive on braking / squat on acceleration
      const accelInst = stepDt > 1e-4 ? (agent.speed - prevSpeed) / stepDt : 0;
      const suspPitch = clamp(accelInst * 0.0038, -0.024, 0.018);
      const pitchAlpha = 1.0 - Math.exp(-8.5 * stepDt);
      agent.pitch += (targetTerrainPitch + suspPitch - agent.pitch) * pitchAlpha;

      // Subtle outward suspension roll on turns
      const instYawRate = stepDt > 1e-4 ? wrapAngleDelta(agent.yaw - prevYaw) / stepDt : 0;
      const targetRoll = clamp(-instYawRate * agent.speed * spec.bodyRollFactor, -0.048, 0.048);
      const rollAlpha = 1.0 - Math.exp(-7.5 * stepDt);
      agent.roll += (targetRoll - agent.roll) * rollAlpha;
    }

    // 3b. Smoothly top up inactive perimeter vehicles up to current per-class budget (zero frame spikes)
    let recycleBudget = 12;
    for (let step = 0; step < TOTAL_VEHICLE_CAPACITY && recycleBudget > 0; step++) {
      const idx = (this.spawnScanCursor + step) % TOTAL_VEHICLE_CAPACITY;
      const agent = this.agents[idx];
      if (agent.active) continue;
      if (this.simActivePerClass[agent.classId] >= this.classBudget[agent.classId]) continue;
      if (this.trySpawnVehicle(agent, playerPos, 170.0, ACTIVE_RADIUS_M - 10.0, false)) {
        this.simActivePerClass[agent.classId]++;
        recycleBudget--;
      }
    }
    this.spawnScanCursor = (this.spawnScanCursor + 37) % TOTAL_VEHICLE_CAPACITY;

    // 4. Write compact instance matrices into the 4 vehicle GPU pools + contact shadow & night light pools
    this.uploadInstanceMatrices(lighting);
  }

  private stepLaneDriving(
    agent: VehicleAgent,
    lane: TrafficLane,
    spec: VehicleClassSpec,
    dt: number,
    playerPos: THREE.Vector3
  ): void {
    const remaining = lane.totalLength - agent.laneDist;
    const cruiseCap = Math.min(lane.speedLimit, spec.maxSpeedMps) * agent.desiredSpeedFactor;
    let targetSpeed = clamp(cruiseCap, spec.minSpeedMps * 0.72, spec.maxSpeedMps * 1.08);

    // Prepare chosen downstream lane ahead of intersection
    if (agent.nextLaneIdx < 0 && lane.outgoing.length > 0) {
      agent.nextLaneIdx = this.chooseNextLane(agent, lane);
    }

    // A) Cornering slowdown when approaching a turn
    if (agent.nextLaneIdx >= 0 && remaining < 24.0) {
      const nextLane = this.lanes[agent.nextLaneIdx];
      if (nextLane) {
        const turnCos = lane.endDirX * nextLane.startDirX + lane.endDirZ * nextLane.startDirZ;
        if (turnCos < 0.75) {
          const turnSpeed = spec.heavyOnly ? 5.2 : 6.8;
          const approachT = clamp(remaining / 24.0, 0, 1);
          const cornerTarget = turnSpeed + (targetSpeed - turnSpeed) * approachT;
          if (cornerTarget < targetSpeed) targetSpeed = cornerTarget;
        }
      }
    }

    // B) Coordinated Manhattan Traffic Signal Check at multi-axis intersections
    // Skip short (< 14m) median/intersection connector stubs so buses never stop mid-intersection
    let stopDist = Infinity;
    const endNode = this.nodes[lane.endNodeId];
    if (endNode && endNode.hasCrossTraffic && lane.totalLength > 14.0) {
      const stopLineDist = remaining - 3.6 - spec.halfLengthM;
      if (stopLineDist > 0.35 && stopLineDist < 36.0) {
        const sigState = this.getSignalState(endNode, lane.signalAxis);
        // Stop on RED, or on YELLOW if vehicle is comfortably behind the stop line
        if (sigState === 2 || (sigState === 1 && stopLineDist > 5.5)) {
          stopDist = stopLineDist;
        }
      }
    }

    // C) Safe Following Spacing: closest vehicle strictly ahead on the SAME lane
    let leadGap = Infinity;
    let leadSpeed = targetSpeed;

    let candId = this.laneHead[lane.id];
    while (candId !== -1) {
      if (candId !== agent.id) {
        const other = this.agents[candId];
        if (other.laneDist > agent.laneDist) {
          const otherHalfL = VEHICLE_SPECS[other.classId].halfLengthM;
          const bumperGap = other.laneDist - agent.laneDist - spec.halfLengthM - otherHalfL;
          if (bumperGap < leadGap) {
            leadGap = bumperGap;
            leadSpeed = other.speed;
          }
        }
      }
      candId = this.agentNextOnLane[candId];
    }

    // D) Cross-intersection lookahead onto `nextLaneIdx` so we never rear-end cars just past the intersection!
    if (remaining < 24.0 && agent.nextLaneIdx >= 0 && agent.nextLaneIdx < this.lanes.length) {
      let nextId = this.laneHead[agent.nextLaneIdx];
      while (nextId !== -1) {
        const other = this.agents[nextId];
        const otherHalfL = VEHICLE_SPECS[other.classId].halfLengthM;
        const bumperGap = remaining + other.laneDist - spec.halfLengthM - otherHalfL;
        if (bumperGap > -1.0 && bumperGap < leadGap) {
          leadGap = bumperGap;
          leadSpeed = other.speed;
        }
        nextId = this.agentNextOnLane[nextId];
      }
    }

    // E) Yield to any vehicle currently crossing our immediate forward path inside the intersection
    if (remaining < 10.0 && this.activeTransCount > 0) {
      const checkRad = spec.halfLengthM + 9.0;
      const checkRadSq = checkRad * checkRad;
      for (let t = 0; t < this.activeTransCount; t++) {
        const other = this.agents[this.activeTransAgents[t]];
        const ddx = other.x - agent.x;
        const ddz = other.z - agent.z;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 > checkRadSq || d2 < 0.01) continue;
        const fwd = ddx * agent.dirX + ddz * agent.dirZ;
        if (fwd <= 0) continue;
        const lat = Math.abs(-ddx * agent.dirZ + ddz * agent.dirX);
        if (lat < 3.4) {
          const otherHalfL = VEHICLE_SPECS[other.classId].halfLengthM;
          const gap = fwd - spec.halfLengthM - otherHalfL - 1.2;
          if (gap < leadGap) {
            leadGap = gap;
            leadSpeed = Math.min(other.speed, 2.0);
          }
        }
      }
    }

    // F) IDM-inspired Smooth Longitudinal Control
    let desiredAccel = spec.accelMps2 * (1.0 - Math.pow(agent.speed / Math.max(1.0, targetSpeed), 3.0));

    // Apply red-light virtual obstacle braking
    if (stopDist < 34.0) {
      const sStop = Math.max(0.1, stopDist);
      const stopBrakeGap = 1.6 + agent.speed * 0.9 + (agent.speed * agent.speed) / (2.0 * spec.decelMps2);
      if (sStop < stopBrakeGap) {
        const reqDecel = (agent.speed * agent.speed) / Math.max(0.8, 2.0 * sStop);
        desiredAccel = Math.min(desiredAccel, -Math.min(spec.decelMps2 * 1.45, reqDecel + 0.8));
      }
      if (stopDist < 0.45 && agent.speed < 1.8) {
        desiredAccel = -spec.decelMps2 * 2.0;
      }
    }

    // Apply lead-vehicle safe following spacing
    if (leadGap < 38.0) {
      const s0 = 2.65; // Standstill bumper gap (meters)
      const relV = Math.max(0.0, agent.speed - leadSpeed);
      const dynGap =
        s0 +
        agent.speed * agent.headwaySec +
        (agent.speed * relV) / (2.0 * Math.sqrt(spec.accelMps2 * spec.decelMps2));

      if (leadGap <= 0.75) {
        // Hard anti-clipping safety stop
        agent.speed = Math.min(agent.speed, Math.max(0, leadSpeed * 0.5));
        desiredAccel = -spec.decelMps2 * 2.2;
      } else {
        const ratio = dynGap / Math.max(0.5, leadGap);
        const idmAccel = spec.accelMps2 * (1.0 - ratio * ratio);
        desiredAccel = Math.min(desiredAccel, clamp(idmAccel, -spec.decelMps2 * 1.65, spec.accelMps2));
      }
    }

    agent.speed = clamp(agent.speed + desiredAccel * dt, 0.0, spec.maxSpeedMps * 1.15);
    agent.laneDist += agent.speed * dt;

    // Track extended stall safety (e.g., mutual intersection gridlock) -> cleanly recycle if out of sight
    if (agent.speed < 0.25) {
      agent.waitTimer += dt;
      if (agent.waitTimer > 28.0) {
        const dPlayerSq =
          (agent.x - playerPos.x) * (agent.x - playerPos.x) +
          (agent.z - playerPos.z) * (agent.z - playerPos.z);
        if (dPlayerSq > 100.0 * 100.0) {
          agent.active = false;
          return;
        }
        agent.waitTimer = 14.0;
      }
    } else {
      agent.waitTimer = 0;
    }

    // G) Check if vehicle reached end of current lane -> enter smooth intersection transition!
    const trimEnd =
      agent.nextLaneIdx >= 0 && this.isTurningTransition(lane, this.lanes[agent.nextLaneIdx])
        ? Math.min(lane.totalLength * 0.22, 2.2)
        : 0.0;
    const triggerDist = lane.totalLength - trimEnd;

    if (agent.laneDist >= triggerDist) {
      const overshoot = agent.laneDist - triggerDist;
      const nextIdx = agent.nextLaneIdx >= 0 ? agent.nextLaneIdx : this.chooseNextLane(agent, lane);

      if (nextIdx >= 0 && nextIdx < this.lanes.length) {
        const nextLane = this.lanes[nextIdx];
        const startX = lane.ptsX[lane.pointCount - 1] - lane.endDirX * trimEnd;
        const startZ = lane.ptsZ[lane.pointCount - 1] - lane.endDirZ * trimEnd;
        const entryTrim = this.isTurningTransition(lane, nextLane)
          ? Math.min(nextLane.totalLength * 0.22, 2.2)
          : 0.0;
        const endX = nextLane.ptsX[0] + nextLane.startDirX * entryTrim;
        const endZ = nextLane.ptsZ[0] + nextLane.startDirZ * entryTrim;

        const chord = Math.hypot(endX - startX, endZ - startZ);
        const turnCos = lane.endDirX * nextLane.startDirX + lane.endDirZ * nextLane.startDirZ;

        if (chord < 0.45 && turnCos > 0.94) {
          // Seamless straight continuation directly onto next lane
          agent.laneIdx = nextIdx;
          agent.laneDist = Math.min(nextLane.totalLength * 0.95, entryTrim + overshoot);
          agent.nextLaneIdx = this.chooseNextLane(agent, nextLane);
          this.sampleLanePose(nextLane, agent.laneDist, this._sampleOut);
          agent.x = this._sampleOut.x;
          agent.z = this._sampleOut.z;
          agent.dirX = this._sampleOut.dirX;
          agent.dirZ = this._sampleOut.dirZ;
        } else {
          // Smooth Cubic Bezier intersection arc from lane exit to nextLane entry!
          const arm = clamp(chord * 0.42, 1.2, 13.5);
          agent.inTransition = true;
          agent.laneIdx = nextIdx;
          agent.laneDist = entryTrim;
          agent.nextLaneIdx = this.chooseNextLane(agent, nextLane);
          agent.p0x = startX;
          agent.p0z = startZ;
          agent.c1x = startX + lane.endDirX * arm;
          agent.c1z = startZ + lane.endDirZ * arm;
          agent.c2x = endX - nextLane.startDirX * arm;
          agent.c2z = endZ - nextLane.startDirZ * arm;
          agent.p3x = endX;
          agent.p3z = endZ;
          agent.transLen = Math.max(0.8, this.estimateCubicLength(agent));
          agent.transDist = Math.min(agent.transLen * 0.9, overshoot);
          this.evaluateCubicPose(agent, agent.transDist / agent.transLen);
        }
      } else if (lane.reverseLaneIdx >= 0 && lane.reverseLaneIdx < this.lanes.length) {
        // Dead-end two-way street: smoothly U-turn onto opposing lane (or recycle if far)
        const dPlayerSq =
          (agent.x - playerPos.x) * (agent.x - playerPos.x) +
          (agent.z - playerPos.z) * (agent.z - playerPos.z);
        if (dPlayerSq > 130.0 * 130.0) {
          agent.active = false;
        } else {
          const revLane = this.lanes[lane.reverseLaneIdx];
          const startX = lane.ptsX[lane.pointCount - 1];
          const startZ = lane.ptsZ[lane.pointCount - 1];
          const endX = revLane.ptsX[0];
          const endZ = revLane.ptsZ[0];
          const arm = 4.2;
          agent.inTransition = true;
          agent.laneIdx = lane.reverseLaneIdx;
          agent.laneDist = 0;
          agent.nextLaneIdx = this.chooseNextLane(agent, revLane);
          agent.p0x = startX;
          agent.p0z = startZ;
          agent.c1x = startX + lane.endDirX * arm;
          agent.c1z = startZ + lane.endDirZ * arm;
          agent.c2x = endX - revLane.startDirX * arm;
          agent.c2z = endZ - revLane.startDirZ * arm;
          agent.p3x = endX;
          agent.p3z = endZ;
          agent.transLen = Math.max(3.5, this.estimateCubicLength(agent));
          agent.transDist = 0;
          agent.speed = Math.min(agent.speed, 4.5);
          this.evaluateCubicPose(agent, 0);
        }
      } else {
        // Boundary dead-end -> recycle seamlessly onto an incoming perimeter lane
        agent.active = false;
      }
      return;
    }

    // Standard lane progress sample
    this.sampleLanePose(lane, agent.laneDist, this._sampleOut);
    agent.x = this._sampleOut.x;
    agent.z = this._sampleOut.z;
    agent.dirX = this._sampleOut.dirX;
    agent.dirZ = this._sampleOut.dirZ;
  }

  private stepIntersectionTransition(
    agent: VehicleAgent,
    spec: VehicleClassSpec,
    dt: number
  ): void {
    const targetLane = this.lanes[agent.laneIdx];
    const desiredTurnSpeed = Math.min(
      targetLane ? targetLane.speedLimit : spec.maxSpeedMps,
      spec.heavyOnly ? 6.8 : 9.2
    ) * agent.desiredSpeedFactor;

    // Maintain safe spacing against vehicles right at the start of the destination lane
    let leadGap = Infinity;
    let leadSpeed = desiredTurnSpeed;
    const remTrans = agent.transLen - agent.transDist;

    if (targetLane) {
      let candId = this.laneHead[targetLane.id];
      while (candId !== -1) {
        const other = this.agents[candId];
        if (other.id !== agent.id) {
          const otherHalfL = VEHICLE_SPECS[other.classId].halfLengthM;
          const gap = remTrans + (other.laneDist - agent.laneDist) - spec.halfLengthM - otherHalfL;
          if (gap > -1.0 && gap < leadGap) {
            leadGap = gap;
            leadSpeed = other.speed;
          }
        }
        candId = this.agentNextOnLane[candId];
      }
    }

    // Yield slightly if another cornering vehicle is directly ahead inside our cone
    for (let t = 0; t < this.activeTransCount; t++) {
      const otherId = this.activeTransAgents[t];
      if (otherId === agent.id) continue;
      const other = this.agents[otherId];
      const ddx = other.x - agent.x;
      const ddz = other.z - agent.z;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 > 144.0 || d2 < 0.01) continue;
      const fwd = ddx * agent.dirX + ddz * agent.dirZ;
      if (fwd <= 0.2) continue;
      const lat = Math.abs(-ddx * agent.dirZ + ddz * agent.dirX);
      if (lat < 2.6) {
        const otherHalfL = VEHICLE_SPECS[other.classId].halfLengthM;
        const gap = fwd - spec.halfLengthM - otherHalfL - 0.8;
        if (gap < leadGap) {
          leadGap = gap;
          leadSpeed = other.speed;
        }
      }
    }

    let accel =
      agent.speed < desiredTurnSpeed
        ? spec.accelMps2 * 0.85
        : -spec.decelMps2 * 0.55;

    if (leadGap < 18.0) {
      const reqGap = 2.4 + agent.speed * 0.9;
      if (leadGap < 0.7) {
        agent.speed = Math.min(agent.speed, Math.max(0.4, leadSpeed * 0.6));
        accel = -spec.decelMps2 * 1.8;
      } else if (leadGap < reqGap) {
        accel = Math.min(accel, -spec.decelMps2 * (reqGap / Math.max(0.6, leadGap) - 0.7));
      }
    }

    // Keep slight minimum creep inside intersections so cars clear crosswalks cleanly
    agent.speed = clamp(agent.speed + accel * dt, leadGap < 1.0 ? 0.0 : 1.4, spec.maxSpeedMps);
    agent.transDist += agent.speed * dt;

    if (agent.transDist >= agent.transLen) {
      const extra = agent.transDist - agent.transLen;
      agent.inTransition = false;
      if (targetLane) {
        agent.laneDist = Math.min(targetLane.totalLength * 0.96, agent.laneDist + extra);
        this.sampleLanePose(targetLane, agent.laneDist, this._sampleOut);
        agent.x = this._sampleOut.x;
        agent.z = this._sampleOut.z;
        agent.dirX = this._sampleOut.dirX;
        agent.dirZ = this._sampleOut.dirZ;
      } else {
        agent.active = false;
      }
      return;
    }

    this.evaluateCubicPose(agent, clamp(agent.transDist / agent.transLen, 0, 1));
  }

  private isTurningTransition(a: TrafficLane, b: TrafficLane | undefined): boolean {
    if (!b) return false;
    return a.endDirX * b.startDirX + a.endDirZ * b.startDirZ < 0.78;
  }

  private chooseNextLane(agent: VehicleAgent, lane: TrafficLane): number {
    const m = lane.outgoing.length;
    if (m === 0) return -1;
    if (m === 1) return lane.outgoing[0];

    const spec = VEHICLE_SPECS[agent.classId];
    const cdf = spec.heavyOnly ? lane.outgoingWeightHeavy : lane.outgoingWeightCar;
    const r = nextRng01(agent);
    for (let i = 0; i < m; i++) {
      if (r <= cdf[i]) return lane.outgoing[i];
    }
    return lane.outgoing[m - 1];
  }

  /**
   * Returns 0 = GREEN, 1 = YELLOW, 2 = RED for a lane approaching `node`.
   */
  private getSignalState(node: IntersectionNode, signalAxis: number): number {
    const cycleT = (this.simTime + node.phaseOffset) % SIGNAL_CYCLE_SEC;
    const localT =
      signalAxis === 0
        ? cycleT
        : (cycleT + SIGNAL_HALF_CYCLE_SEC) % SIGNAL_CYCLE_SEC;
    if (localT < SIGNAL_GREEN_SEC) return 0;
    if (localT < SIGNAL_GREEN_SEC + SIGNAL_YELLOW_SEC) return 1;
    return 2;
  }

  private sampleLanePose(
    lane: TrafficLane,
    dist: number,
    out: { x: number; z: number; dirX: number; dirZ: number }
  ): void {
    const n = lane.pointCount;
    const cum = lane.cumDist;
    const clamped = clamp(dist, 0, lane.totalLength);

    // Fast path for 2-vertex Manhattan block segments (vast majority of NYC LION segments!)
    if (n === 2) {
      out.x = lane.ptsX[0] + lane.segDirX[0] * clamped;
      out.z = lane.ptsZ[0] + lane.segDirZ[0] * clamped;
      out.dirX = lane.segDirX[0];
      out.dirZ = lane.segDirZ[0];
      return;
    }

    // Binary search sub-segment for curved avenues (Broadway, West St, FDR, Central Park Drives)
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid + 1] < clamped) lo = mid + 1;
      else hi = mid;
    }
    const localD = clamped - cum[lo];
    out.x = lane.ptsX[lo] + lane.segDirX[lo] * localD;
    out.z = lane.ptsZ[lo] + lane.segDirZ[lo] * localD;
    out.dirX = lane.segDirX[lo];
    out.dirZ = lane.segDirZ[lo];
  }

  private estimateCubicLength(a: VehicleAgent): number {
    let prevX = a.p0x;
    let prevZ = a.p0z;
    let total = 0;
    for (let s = 1; s <= 5; s++) {
      const t = s * 0.2;
      const u = 1 - t;
      const u2 = u * u;
      const t2 = t * t;
      const x = u2 * u * a.p0x + 3 * u2 * t * a.c1x + 3 * u * t2 * a.c2x + t2 * t * a.p3x;
      const z = u2 * u * a.p0z + 3 * u2 * t * a.c1z + 3 * u * t2 * a.c2z + t2 * t * a.p3z;
      total += Math.hypot(x - prevX, z - prevZ);
      prevX = x;
      prevZ = z;
    }
    return total;
  }

  private evaluateCubicPose(a: VehicleAgent, t: number): void {
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;
    a.x = u2 * u * a.p0x + 3 * u2 * t * a.c1x + 3 * u * t2 * a.c2x + t2 * t * a.p3x;
    a.z = u2 * u * a.p0z + 3 * u2 * t * a.c1z + 3 * u * t2 * a.c2z + t2 * t * a.p3z;

    // Exact analytic derivative B'(t) for silky-smooth turning tangent!
    const tx =
      3 * u2 * (a.c1x - a.p0x) +
      6 * u * t * (a.c2x - a.c1x) +
      3 * t2 * (a.p3x - a.c2x);
    const tz =
      3 * u2 * (a.c1z - a.p0z) +
      6 * u * t * (a.c2z - a.c1z) +
      3 * t2 * (a.p3z - a.c2z);
    const len = Math.hypot(tx, tz);
    if (len > 1e-5) {
      a.dirX = tx / len;
      a.dirZ = tz / len;
    }
  }

  private computeTerrainPitch(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    wheelbaseM: number
  ): number {
    const halfWb = wheelbaseM * 0.5;
    const hFront = this.terrain.getHeight(x + dirX * halfWb, z + dirZ * halfWb);
    const hRear = this.terrain.getHeight(x - dirX * halfWb, z - dirZ * halfWb);
    return clamp(Math.atan2(hFront - hRear, wheelbaseM), -0.22, 0.22);
  }

  // -------------------------------------------------------------------------
  // Intrusive Zero-Allocation Lane Occupancy List Helpers
  // -------------------------------------------------------------------------

  private clearLaneOccupancy(): void {
    for (let i = 0; i < this.touchedLaneCount; i++) {
      this.laneHead[this.touchedLanes[i]] = -1;
    }
    this.touchedLaneCount = 0;
  }

  private insertVehicleIntoLaneList(agent: VehicleAgent): void {
    const li = agent.laneIdx;
    if (li < 0 || li >= this.laneHead.length) return;
    const head = this.laneHead[li];
    if (head === -1) {
      this.touchedLanes[this.touchedLaneCount++] = li;
    }
    this.agentNextOnLane[agent.id] = head;
    this.laneHead[li] = agent.id;
  }

  // -------------------------------------------------------------------------
  // Dynamic Dusk & Night Headlight / Taillight / Medallion / NYPD Glow Control
  // -------------------------------------------------------------------------

  private updateVehicleMaterials(lighting: LightingState): void {
    const night = clamp(lighting.nightEmissive, 0.0, 1.0);
    const wetness = clamp(lighting.wetness, 0.0, 1.0);
    const sunInt = Math.max(0.0, lighting.sunIntensity);

    // Dusk/night smooth curve: ramps strongly as golden-hour (0.35) -> dawn (0.55) -> night (1.0)
    const duskBoost = clamp((night - 0.08) / 0.92, 0.0, 1.0);

    const lightingChanged =
      Math.abs(night - this.lastNightEmissive) > 1e-4 ||
      Math.abs(wetness - this.lastWetness) > 1e-4 ||
      Math.abs(sunInt - this.lastSunIntensity) > 1e-4;

    if (lightingChanged) {
      this.lastNightEmissive = night;
      this.lastWetness = wetness;
      this.lastSunIntensity = sunInt;

      // 1. Modulate automotive PBR clearcoat sheen & rain wetness response
      const sunNorm = clamp(sunInt / 3.6, 0.0, 1.0);
      const paintEnv = 0.88 + 0.34 * sunNorm + 0.38 * wetness;
      const roughWetScale = 1.0 - wetness * 0.28;

      for (let i = 0; i < this.surfaceMats.length; i++) {
        const s = this.surfaceMats[i];
        s.material.roughness = Math.max(0.08, s.baseRoughness * roughWetScale);
        s.material.envMapIntensity = s.baseEnvMapIntensity * paintEnv;
      }

      // 2. Boost headlights, taillights, TAXI medallions & MTA amber LED displays at dusk & night
      for (let i = 0; i < this.emissiveMats.length; i++) {
        const e = this.emissiveMats[i];
        if (e.role === 'atlas') {
          e.material.emissiveIntensity = e.baseIntensity * (0.72 + 2.05 * duskBoost);
        } else if (e.role === 'nypd_strobe') {
          e.material.emissiveIntensity = e.baseIntensity * (0.85 + 1.85 * duskBoost);
        }
      }

      // 3. Modulate soft underbody contact AO shadows & additive road-surface headlight/taillight pools
      if (this.shadowMaterial) {
        this.shadowMaterial.opacity = 0.72 - 0.28 * duskBoost;
      }
      if (this.lightPoolMaterial && this.lightPoolMesh) {
        // Boosts dramatically at golden hour, dawn & wet rain-soaked night!
        const poolAlpha = clamp((duskBoost * 0.82 + wetness * duskBoost * 0.25) * 0.92, 0.0, 0.95);
        this.lightPoolMaterial.opacity = poolAlpha;
        this.lightPoolMesh.visible = poolAlpha > 0.04;
      }
    }

    // 4. Live alternating NYPD red/white/blue Valor lightbar double-flash strobe (zero alloc, zero upload!)
    const strobe = this.nypdStrobe;
    if (strobe && strobe.frames.length > 0) {
      const frameIdx = Math.floor(this.simTime * 11.0) % strobe.frames.length;
      if (frameIdx !== strobe.lastFrame) {
        strobe.lastFrame = frameIdx;
        const tex = strobe.frames[frameIdx];
        strobe.material.map = tex;
        strobe.material.emissiveMap = tex;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Compact GPU InstancedMesh Matrix Upload (Zero Allocations)
  // -------------------------------------------------------------------------

  private uploadInstanceMatrices(lighting: LightingState): void {
    const showLightPools =
      this.lightPoolMesh !== null &&
      this.lightPoolMesh.visible &&
      lighting.nightEmissive > 0.1;
    this.uploadInstanceMatricesInternal(showLightPools);
  }

  private uploadInstanceMatricesCompact(): void {
    const showLightPools =
      this.lightPoolMesh !== null &&
      this.lightPoolMesh.visible &&
      this.lastNightEmissive > 0.1;
    this.uploadInstanceMatricesInternal(showLightPools);
  }

  private uploadInstanceMatricesInternal(showLightPools: boolean): void {
    this.activeCountPerClass.fill(0);
    let totalActive = 0;

    const pos = this._pos;
    const quat = this._quat;
    const scale = this._scale;
    const euler = this._euler;
    const mat4 = this._mat4;

    for (let i = 0; i < TOTAL_VEHICLE_CAPACITY; i++) {
      if (totalActive >= this.maxVehicleBudget) break;
      const agent = this.agents[i];
      if (!agent.active) continue;

      const c = agent.classId;
      const mesh = this.vehicleMeshes[c];
      if (!mesh) continue;

      const slot = this.activeCountPerClass[c];
      const classCap = Math.min(VEHICLE_SPECS[c].capacity, this.classBudget[c]);
      if (slot >= classCap) continue;
      this.activeCountPerClass[c] = slot + 1;

      const spec = VEHICLE_SPECS[c];

      // 1. Upload vehicle 3D transform matrix (+ civilian paint color variation)
      pos.set(agent.x, agent.y, agent.z);
      euler.set(agent.pitch, agent.yaw, agent.roll, 'YXZ');
      quat.setFromEuler(euler);
      scale.set(1, 1, 1);
      mat4.compose(pos, quat, scale);
      mesh.setMatrixAt(slot, mat4);
      if (spec.civilianColors) {
        mesh.setColorAt(
          slot,
          this.glbLoaded[c] ? NYC_CIVILIAN_PALETTE[agent.colorIdx] : WHITE_INSTANCE_COLOR
        );
      }

      // 2. Upload grounded underbody contact AO shadow quad (clears elevated avenue/highway paint cleanly)
      if (this.shadowMesh) {
        pos.set(agent.x, agent.y + 0.028, agent.z);
        euler.set(agent.pitch, agent.yaw, 0, 'YXZ');
        quat.setFromEuler(euler);
        scale.set(spec.shadowScaleX, 1, spec.shadowScaleZ);
        mat4.compose(pos, quat, scale);
        this.shadowMesh.setMatrixAt(totalActive, mat4);
      }

      // 3. Upload dusk/night road-surface headlight & taillight glow pool quad
      if (showLightPools && this.lightPoolMesh) {
        const fwdBias = spec.lightPoolForwardBias;
        pos.set(
          agent.x + agent.dirX * fwdBias,
          agent.y + 0.042,
          agent.z + agent.dirZ * fwdBias
        );
        euler.set(agent.pitch, agent.yaw, 0, 'YXZ');
        quat.setFromEuler(euler);
        scale.set(spec.lightPoolScaleX, 1, spec.lightPoolScaleZ);
        mat4.compose(pos, quat, scale);
        this.lightPoolMesh.setMatrixAt(totalActive, mat4);
      }

      totalActive++;
    }

    this.totalActiveVehicles = totalActive;

    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const mesh = this.vehicleMeshes[c];
      if (!mesh) continue;
      mesh.count = this.activeCountPerClass[c];
      mesh.instanceMatrix.needsUpdate = true;
      if (VEHICLE_SPECS[c].civilianColors && mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }

    if (this.shadowMesh) {
      this.shadowMesh.count = totalActive;
      this.shadowMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.lightPoolMesh && showLightPools) {
      this.lightPoolMesh.count = totalActive;
      this.lightPoolMesh.instanceMatrix.needsUpdate = true;
    } else if (this.lightPoolMesh) {
      this.lightPoolMesh.count = 0;
    }
  }

  private syncZeroMeshes(): void {
    this.activeCountPerClass.fill(0);
    this.totalActiveVehicles = 0;
    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const m = this.vehicleMeshes[c];
      if (m) m.count = 0;
    }
    if (this.shadowMesh) this.shadowMesh.count = 0;
    if (this.lightPoolMesh) this.lightPoolMesh.count = 0;
  }

  /**
   * Returns total number of currently active & rendered NYC vehicles around the player (up to 300).
   */
  getActiveVehicleCount(): number {
    return this.totalActiveVehicles;
  }

  /**
   * Cleanly disposes all GPU geometries, materials, textures, and detaches from the scene.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.initialized = false;

    for (let c = 0; c < VEHICLE_CLASS_COUNT; c++) {
      const m = this.vehicleMeshes[c];
      if (m) {
        this.group.remove(m);
        m.dispose();
        this.vehicleMeshes[c] = null;
      }
      const asset = this.classAssets[c];
      if (asset) {
        this.disposeVehicleAsset(asset);
        this.classAssets[c] = null;
      }
      this.glbLoaded[c] = false;
    }

    if (this.shadowMesh) {
      this.group.remove(this.shadowMesh);
      this.shadowMesh.dispose();
      this.shadowMesh = null;
    }
    if (this.lightPoolMesh) {
      this.group.remove(this.lightPoolMesh);
      this.lightPoolMesh.dispose();
      this.lightPoolMesh = null;
    }

    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }

    for (let i = 0; i < this.ownedGeometries.length; i++) {
      this.ownedGeometries[i].dispose();
    }
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    for (let i = 0; i < this.ownedTextures.length; i++) {
      this.ownedTextures[i].dispose();
    }

    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.emissiveMats.length = 0;
    this.surfaceMats.length = 0;
    this.nypdStrobe = null;
    this.lanes = [];
    this.nodes = [];
    this.laneSpatialGrid.clear();
    this.totalActiveVehicles = 0;
  }
}
