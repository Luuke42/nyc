/**
 * CC-BY Sketchfab NYC City Props Integrator (Super Hero New York v2.0.0)
 *
 * Integrates verified CC-BY Sketchfab New York City GLB assets under `public/assets/sketchfab/`
 * into 1:1 Manhattan with full Meta Quest 3S Mobile VR (72-90 FPS) safety and zero per-frame allocations:
 *
 *  1. 8 Towering Manhattan Construction Tower Cranes (`./assets/sketchfab/nyc_tower_crane.glb`):
 *     - Placed atop verified real Midtown / Hudson Yards / FiDi / SoHo high-rises
 *       (Midtown East 43rd, Hudson Yards West, Lower Manhattan WTC North, Herald Square 34th,
 *       Times Square West, Billionaires' Row 57th, Flatiron 23rd, SoHo Canal).
 *     - Registers real swing-anchor & jib-arm BuildingColliders + glowing Point-Launch perches
 *       at every crane's jib tip, mast pinnacle, mid-jib trolley & operator cab via
 *       `streamer.registerExternalColliders(...)`.
 *     - Multi-part 24-segment FAA red aviation obstruction warning beacons (mast apex, jib tip,
 *       counter-jib tail) + glowing work-lamp Point-Launch perch indicators.
 *
 *  2. 16 Authentic NYC Green Subway Entrances (`./assets/sketchfab/nyc_subway_entrance.glb`):
 *     - Grounded cleanly to `terrain.getHeight(x, z)` across 16 iconic Manhattan subway plazas
 *       (Times Square 42nd, Herald Square 34th, Grand Central 42nd, Bryant Park, Union Square 14th,
 *       Flatiron 23rd, Fulton Center, Wall St, Columbus Circle 59th, Penn Station, Astor Place,
 *       Canal St, Spring St, 72nd St, 86th St, 125th St).
 *     - Enhanced with recessed dark subterranean stairwell backing & iconic glowing NYC MTA
 *       emerald-green entrance globe lamps on each front stanchion.
 *
 *  3. Authentic NYC Traffic Lights (`./assets/sketchfab/nyc_traffic_light.glb`) &
 *     FDNY Red Fire Hydrants (`./assets/sketchfab/nyc_fire_hydrant.glb`):
 *     - 72 instanced NYC DOT Type-M2 cast-iron cantilevered mast-arm traffic signal assemblies
 *       mounting scaled Sketchfab signal heads + GPU-animated Red/Amber/Green recessed LED orbs
 *       with opposing avenue/cross-street signal phasing across 36 Midtown, Times Square,
 *       Flatiron & FiDi intersections.
 *     - 72 instanced FDNY red fire hydrants grounded cleanly at matching sidewalk curbs.
 *     - Dynamic distance culling (`420m` PC / `220m` Quest 3S via `setBudget`), `castShadow = false`,
 *       zero per-frame allocations, and 100% deterministic GPU resource disposal.
 */

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingCollider, LightingState, PointLaunchTarget } from '../types';
import { latLonToXZ, MANHATTAN_GRID_ANGLE_RAD } from './worldCoords';
import type { TerrainAndCoast } from './terrainAndCoast';
import type { PointLaunchSpot, TileStreamManager } from './tileStreamManager';

// ---------------------------------------------------------------------------
// Asset Paths & Collider ID Range
// ---------------------------------------------------------------------------

const GLB_TOWER_CRANE = './assets/sketchfab/nyc_tower_crane.glb';
const GLB_SUBWAY_ENTRANCE = './assets/sketchfab/nyc_subway_entrance.glb';
const GLB_TRAFFIC_LIGHT = './assets/sketchfab/nyc_traffic_light.glb';
const GLB_FIRE_HYDRANT = './assets/sketchfab/nyc_fire_hydrant.glb';

/** Non-overlapping external collider ID block (LandmarkManager uses 90_000_000+). */
const CRANE_COLLIDER_ID_BASE = 95_000_000;
const CRANE_COLLIDER_STRIDE = 20;

const FLAG_SETBACK = 1;
const FLAG_SPIRE = 4;

// Exact verified GLB geometry constants derived from raw vertex inspection:
// nyc_tower_crane.glb: mast center at x = -12.84, y = 0..58.0; forward jib to +28.94 (+41.78 from mast);
// counter-jib to -28.94 (-16.10 from mast); cab at (-10.23, 45.5..49.0, -3.09); hook at (+19.83, 45..50.65, 0).
const CRANE_PIVOT_SHIFT_X = 12.84;

// nyc_subway_entrance.glb: sidewalk slab top at y = 1.78, stairwell center at (-0.27, +0.065),
// green entrance arch top at y = 3.20, front stanchions at x = -0.75 / +0.20, z = +1.07.
const SUBWAY_SCALE = 1.5;
const SUBWAY_SHIFT_X = 0.27;
const SUBWAY_SHIFT_Z = -0.065;
const SUBWAY_GROUND_LOCAL_Y = 1.72; // embeds 6cm curb step cleanly above street terrain with zero z-fighting

// nyc_traffic_light.glb: 3-aspect yellow signal head (height 6.40, lenses facing +Z at y = 5.20 / 3.20 / 1.20)
const SIGNAL_HEAD_SCALE = 0.175; // 1.12m authentic NYC DOT 3-section signal head
const SIGNAL_ARM_OUTREACH_X = 3.15;
const SIGNAL_HEAD_BASE_Y = 4.55;

// Distance culling budgets (PC vs Meta Quest 3S Mobile VR)
const PC_CRANE_CULL_DIST = 4400;
const QUEST_CRANE_CULL_DIST = 1900;
const PC_CRANE_GRATE_CULL_DIST = 380;

const PC_SUBWAY_CULL_DIST = 680;
const QUEST_SUBWAY_CULL_DIST = 340;

const PC_TRAFFIC_CULL_DIST = 420;
const QUEST_TRAFFIC_CULL_DIST = 220;

const PC_HYDRANT_CULL_DIST = 260;
const QUEST_HYDRANT_CULL_DIST = 135;

/** Minimum horizontal/3D player travel before recomputing compacted InstancedMesh visibility. */
const CULL_REBUILD_MOVE_DIST_SQ = 16.0 * 16.0;

// Halo animation mode IDs consumed by UNIFIED_HALO_VERTEX_SHADER
const HALO_MODE_FAA_BLINK = 0.0;
const HALO_MODE_PERCH_PULSE = 1.0;
const HALO_MODE_SUBWAY_GLOBE = 2.0;
const HALO_MODE_TRAFFIC_RED = 3.0;
const HALO_MODE_TRAFFIC_AMBER = 4.0;
const HALO_MODE_TRAFFIC_GREEN = 5.0;

// ---------------------------------------------------------------------------
// Curated Real-World 1:1 Manhattan Placement Tables
// ---------------------------------------------------------------------------

interface CraneSiteDef {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** Verified rooftop height above ground of host high-rise in compiled Manhattan tiles. */
  readonly roofHeightM: number;
  readonly scale: number;
  readonly rotY: number;
  readonly beaconPhase: number;
}

/** 8 Iconic Manhattan High-Rise Construction Tower Cranes (verified against real tile rooftops). */
const TOWER_CRANE_SITES: readonly CraneSiteDef[] = [
  {
    id: 'crane_midtown_east_43',
    name: 'Midtown East 43rd',
    lat: 40.752706,
    lon: -73.975852,
    roofHeightM: 118.6,
    scale: 1.25,
    rotY: -0.51,
    beaconPhase: 0.0,
  },
  {
    id: 'crane_hudson_yards_west',
    name: 'Hudson Yards West',
    lat: 40.75288,
    lon: -74.003417,
    roofHeightM: 108.5,
    scale: 1.3,
    rotY: 1.12,
    beaconPhase: 0.85,
  },
  {
    id: 'crane_wtc_north',
    name: 'Lower Manhattan WTC North',
    lat: 40.714279,
    lon: -74.012058,
    roofHeightM: 106.0,
    scale: 1.28,
    rotY: 2.45,
    beaconPhase: 1.7,
  },
  {
    id: 'crane_herald_sq_34',
    name: 'Herald Square 34th',
    lat: 40.749782,
    lon: -73.988902,
    roofHeightM: 102.6,
    scale: 1.2,
    rotY: -1.92,
    beaconPhase: 2.55,
  },
  {
    id: 'crane_times_sq_west',
    name: 'Times Square West',
    lat: 40.757961,
    lon: -73.990235,
    roofHeightM: 116.7,
    scale: 1.22,
    rotY: 0.68,
    beaconPhase: 3.4,
  },
  {
    id: 'crane_billionaires_57',
    name: "Billionaires' Row 57th",
    lat: 40.766181,
    lon: -73.978513,
    roofHeightM: 134.4,
    scale: 1.35,
    rotY: -2.58,
    beaconPhase: 4.25,
  },
  {
    id: 'crane_flatiron_23',
    name: 'Flatiron 23rd',
    lat: 40.741461,
    lon: -73.986492,
    roofHeightM: 134.7,
    scale: 1.18,
    rotY: 0.24,
    beaconPhase: 5.1,
  },
  {
    id: 'crane_soho_canal',
    name: 'SoHo Canal',
    lat: 40.719146,
    lon: -74.000253,
    roofHeightM: 60.9,
    scale: 1.22,
    rotY: -1.08,
    beaconPhase: 5.95,
  },
];

interface SubwaySiteDef {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly rotY: number;
}

/** 16 Iconic NYC Subway Entrances at verified building-clear Manhattan subway plazas. */
const SUBWAY_ENTRANCE_SITES: readonly SubwaySiteDef[] = [
  { name: 'Times Square 42nd St', lat: 40.7559, lon: -73.987, rotY: -MANHATTAN_GRID_ANGLE_RAD },
  { name: 'Herald Square 34th St', lat: 40.7497, lon: -73.9878, rotY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI },
  { name: 'Grand Central 42nd', lat: 40.752238, lon: -73.9773, rotY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI * 0.5 },
  { name: 'Bryant Park', lat: 40.7542, lon: -73.9845, rotY: -MANHATTAN_GRID_ANGLE_RAD - Math.PI * 0.5 },
  { name: 'Union Square 14th', lat: 40.7357, lon: -73.9906, rotY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI },
  { name: 'Flatiron 23rd', lat: 40.7413, lon: -73.9893, rotY: -MANHATTAN_GRID_ANGLE_RAD },
  { name: 'Fulton Center', lat: 40.710206, lon: -74.009371, rotY: -0.55 },
  { name: 'Wall St', lat: 40.70737, lon: -74.011353, rotY: 0.84 },
  { name: 'Columbus Circle 59th', lat: 40.7681, lon: -73.9819, rotY: -MANHATTAN_GRID_ANGLE_RAD + 0.4 },
  { name: 'Penn Station', lat: 40.750546, lon: -73.991077, rotY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI * 0.5 },
  { name: 'Astor Place', lat: 40.7301, lon: -73.9911, rotY: -0.32 },
  { name: 'Canal St', lat: 40.7189, lon: -74.000429, rotY: -0.52 },
  { name: 'Spring St', lat: 40.7224, lon: -73.9971, rotY: -0.52 + Math.PI },
  { name: '72nd St', lat: 40.7785, lon: -73.981793, rotY: -MANHATTAN_GRID_ANGLE_RAD },
  { name: '86th St', lat: 40.7795, lon: -73.9556, rotY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI },
  { name: '125th St', lat: 40.8077, lon: -73.9455, rotY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI * 0.5 },
];

interface IntersectionDef {
  readonly label: string;
  readonly lat: number;
  readonly lon: number;
  readonly yaw: number;
  readonly curbOffset: number;
}

/** 36 Verified Midtown, Times Square, Flatiron & FiDi street intersections with 4 clean sidewalk corners. */
const KEY_INTERSECTIONS: readonly IntersectionDef[] = [
  // Midtown Core (34th - 57th, 5th/6th/7th/Madison/Park/Lex)
  { label: '34th & 5th Ave', lat: 40.748447, lon: -73.984562, yaw: -2.076, curbOffset: 9.7 },
  { label: '34th & 6th Ave', lat: 40.749795, lon: -73.98777, yaw: -2.062, curbOffset: 9.9 },
  { label: '34th & 7th Ave', lat: 40.751, lon: -73.990623, yaw: -2.078, curbOffset: 10.5 },
  { label: '34th & Madison', lat: 40.747772, lon: -73.982958, yaw: 2.637, curbOffset: 9.3 },
  { label: '34th & Park', lat: 40.747087, lon: -73.981342, yaw: 2.635, curbOffset: 8.2 },
  { label: '38th & 5th', lat: 40.750967, lon: -73.982725, yaw: -2.077, curbOffset: 9.7 },
  { label: '40th & 5th', lat: 40.752206, lon: -73.981824, yaw: -2.077, curbOffset: 9.7 },
  { label: '42nd & 5th', lat: 40.75349, lon: -73.980888, yaw: -2.077, curbOffset: 9.8 },
  { label: '42nd & 6th', lat: 40.75485, lon: -73.984119, yaw: -2.079, curbOffset: 10.5 },
  { label: '42nd & Park', lat: 40.752071, lon: -73.977544, yaw: -2.073, curbOffset: 9.8 },
  { label: '42nd & Lex', lat: 40.75145, lon: -73.976049, yaw: -2.072, curbOffset: 9.8 },
  { label: '47th & 5th', lat: 40.756663, lon: -73.978566, yaw: -2.079, curbOffset: 9.7 },
  { label: '50th & 5th', lat: 40.758546, lon: -73.977202, yaw: -0.503, curbOffset: 9.7 },
  { label: '53rd & 5th', lat: 40.760427, lon: -73.975831, yaw: 1.063, curbOffset: 9.7 },
  { label: '57th & 5th', lat: 40.762975, lon: -73.973969, yaw: -0.504, curbOffset: 10.5 },
  // Times Square & Theater District
  { label: '42nd & 7th', lat: 40.756044, lon: -73.98695, yaw: 2.637, curbOffset: 10.5 },
  { label: '42nd & 8th', lat: 40.757241, lon: -73.989792, yaw: -2.077, curbOffset: 10.5 },
  { label: '44th & Bway', lat: 40.757347, lon: -73.986015, yaw: -2.078, curbOffset: 9.0 },
  { label: '45th & 7th', lat: 40.757981, lon: -73.985539, yaw: -2.081, curbOffset: 7.8 },
  { label: '47th & 7th', lat: 40.759208, lon: -73.984621, yaw: -0.481, curbOffset: 10.5 },
  { label: '49th & 7th', lat: 40.760465, lon: -73.983732, yaw: -0.501, curbOffset: 10.5 },
  { label: '50th & Bway', lat: 40.761431, lon: -73.984051, yaw: -2.078, curbOffset: 10.5 },
  // Flatiron / Madison Square / Union Square
  { label: '23rd & 5th', lat: 40.741556, lon: -73.989577, yaw: -2.078, curbOffset: 10.5 },
  { label: '23rd & Madison', lat: 40.740881, lon: -73.987984, yaw: -2.081, curbOffset: 10.5 },
  { label: '23rd & Park S', lat: 40.740168, lon: -73.986304, yaw: -2.067, curbOffset: 10.5 },
  { label: '23rd & 6th', lat: 40.742919, lon: -73.992805, yaw: -2.074, curbOffset: 10.5 },
  { label: '28th & 5th', lat: 40.74469, lon: -73.9873, yaw: 2.635, curbOffset: 9.7 },
  { label: '14th & Bway', lat: 40.7351, lon: -73.990246, yaw: 2.415, curbOffset: 6.5 },
  // Financial District / WTC / Wall St
  { label: 'Fulton & Bway', lat: 40.710895, lon: -74.009064, yaw: -2.118, curbOffset: 9.7 },
  { label: 'Cortlandt & Church', lat: 40.710375, lon: -74.011232, yaw: 2.677, curbOffset: 9.7 },
  { label: 'Vesey & W Bway', lat: 40.713338, lon: -74.011001, yaw: 1.032, curbOffset: 8.4 },
  { label: 'Wall & Bway', lat: 40.707516, lon: -74.011256, yaw: 0.843, curbOffset: 5.5 },
  { label: 'Wall & Nassau', lat: 40.707125, lon: -74.010678, yaw: -2.299, curbOffset: 7.8 },
  { label: 'Wall & Water', lat: 40.704832, lon: -74.006901, yaw: 0.663, curbOffset: 6.5 },
  { label: 'Broad & Exchange', lat: 40.706287, lon: -74.011192, yaw: 2.706, curbOffset: 7.8 },
  { label: 'Chambers & Bway', lat: 40.714174, lon: -74.006311, yaw: -0.569, curbOffset: 9.3 },
];

// ---------------------------------------------------------------------------
// Internal Placement Records & Material Tracking
// ---------------------------------------------------------------------------

interface CranePlacement {
  readonly def: CraneSiteDef;
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly cosR: number;
  readonly sinR: number;
  readonly matrix: THREE.Matrix4;
  // Precomputed world positions for 3 red FAA beacons & 2 glowing Point-Launch perch markers
  readonly faaBeaconPositions: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  readonly perchPositions: readonly [THREE.Vector3, THREE.Vector3];
}

interface SubwayPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly matrix: THREE.Matrix4;
  readonly globePositions: readonly [THREE.Vector3, THREE.Vector3];
  readonly archGlowPos: THREE.Vector3;
}

interface TrafficLightPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly phase: number;
  readonly matrix: THREE.Matrix4;
  readonly redOrbMatrix: THREE.Matrix4;
  readonly amberOrbMatrix: THREE.Matrix4;
  readonly greenOrbMatrix: THREE.Matrix4;
  readonly redPos: THREE.Vector3;
  readonly amberPos: THREE.Vector3;
  readonly greenPos: THREE.Vector3;
}

interface HydrantPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly matrix: THREE.Matrix4;
}

interface SubMeshLayer {
  readonly mesh: THREE.InstancedMesh;
  readonly isHighDetailGrate: boolean;
}

interface TunedPbrEntry {
  readonly material: THREE.MeshStandardMaterial;
  readonly baseRoughness: number;
  readonly baseEnvMapIntensity: number;
  readonly isGlass: boolean;
  readonly isCraneCabGlass: boolean;
}

// Reusable scratch math objects (strictly zero per-frame allocations)
const SCRATCH_POS = new THREE.Vector3();
const SCRATCH_SCALE = new THREE.Vector3();
const SCRATCH_QUAT = new THREE.Quaternion();
const SCRATCH_UP = new THREE.Vector3(0, 1, 0);
const SCRATCH_MAT4 = new THREE.Matrix4();

// ---------------------------------------------------------------------------
// GLSL ES 3.00 / Quest 3S / HLSL-Warning-Free Custom Shaders
// ---------------------------------------------------------------------------

/**
 * GPU-animated 3-aspect NYC Traffic Signal recessed LED lens shader.
 * Evaluates an authentic 18s Green (0..42%) -> Amber (42..53%) -> Red (53..100%) cycle
 * per instance using `aSignalMeta = vec2(cyclePhase01, lensIndex[0=R,1=A,2=G])`.
 * Zero per-frame CPU buffer uploads, zero pow(neg), zero div-by-zero, zero HLSL X4000 warnings.
 */
const TRAFFIC_ORB_VERTEX_SHADER = /* glsl */ `
attribute vec2 aSignalMeta;

uniform float uTime;

varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec3 vLensColor;
varying float vLit;

void main() {
  #ifdef USE_INSTANCING
    mat4 instMat = instanceMatrix;
  #else
    mat4 instMat = mat4(1.0);
  #endif

  vec4 worldPos4 = modelMatrix * instMat * vec4(position, 1.0);
  mat3 normalMat = mat3(modelMatrix) * mat3(instMat);
  vec3 nW = normalMat * normal;
  float nLen = max(length(nW), 0.0001);
  vNormalW = nW / nLen;
  vWorldPos = worldPos4.xyz;

  // Authentic 18.0s NYC signal cycle with smooth 0.14s LED crossfade transitions
  float cyc = fract(uTime * 0.05555556 + aSignalMeta.x);
  float lensIdx = aSignalMeta.y;

  float lit = 0.0;
  vec3 col = vec3(1.0, 0.12, 0.06);

  if (lensIdx < 0.5) {
    // Red (top): active 0.53 .. 1.00
    float onEdge = smoothstep(0.525, 0.535, cyc);
    float offEdge = 1.0 - smoothstep(0.990, 0.999, cyc);
    lit = onEdge * offEdge;
    col = vec3(1.0, 0.11, 0.05);
  } else if (lensIdx < 1.5) {
    // Amber (middle): active 0.42 .. 0.53
    float onEdge = smoothstep(0.415, 0.425, cyc);
    float offEdge = 1.0 - smoothstep(0.525, 0.535, cyc);
    lit = onEdge * offEdge;
    col = vec3(1.0, 0.68, 0.05);
  } else {
    // Green (bottom): active 0.00 .. 0.42
    float onEdge = smoothstep(0.000, 0.009, cyc);
    float offEdge = 1.0 - smoothstep(0.415, 0.425, cyc);
    lit = onEdge * offEdge;
    col = vec3(0.06, 0.96, 0.48);
  }

  vLensColor = col;
  vLit = clamp(lit, 0.0, 1.0);

  gl_Position = projectionMatrix * viewMatrix * worldPos4;
}
`;

const TRAFFIC_ORB_FRAGMENT_SHADER = /* glsl */ `
uniform float uNight;

varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec3 vLensColor;
varying float vLit;

void main() {
  vec3 N = vNormalW / max(length(vNormalW), 0.0001);
  vec3 toCam = cameraPosition - vWorldPos;
  vec3 V = toCam / max(length(toCam), 0.0001);
  float ndv = clamp(dot(N, V), 0.0, 1.0);

  // Convex Fresnel glass optics: bright LED core fading smoothly toward bezel rim
  float fresnelCore = 0.55 + 0.45 * ndv * ndv;
  vec3 unlitGlass = vLensColor * 0.07 + vec3(0.025, 0.028, 0.032);
  float litGain = (1.35 + 0.95 * uNight) * fresnelCore;
  vec3 litColor = mix(vLensColor, vec3(1.0, 0.97, 0.92), 0.28 * ndv * ndv) * litGain;

  vec3 finalRgb = mix(unlitGlass, litColor, vLit);
  gl_FragColor = vec4(finalRgb, 1.0);
}
`;

/**
 * Unified WebXR-stereo-safe view-space additive glow billboard shader.
 * Renders ALL crane FAA red aviation beacons, crane glowing Point-Launch perches,
 * NYC MTA emerald subway entrance globes, and active traffic-signal halos in 1 SINGLE DRAW CALL.
 */
const UNIFIED_HALO_VERTEX_SHADER = /* glsl */ `
attribute vec3 aHaloColor;
attribute vec4 aHaloAnim;

uniform float uTime;
uniform float uNight;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;

void main() {
  #ifdef USE_INSTANCING
    mat4 instMat = instanceMatrix;
  #else
    mat4 instMat = mat4(1.0);
  #endif

  float mode = aHaloAnim.x;
  float phase = aHaloAnim.y;
  float baseInt = aHaloAnim.z;
  float nightBoost = aHaloAnim.w;

  float pulse = 1.0;
  float scaleFactor = 1.0;

  if (mode < 0.5) {
    // 0: Crane Red FAA L-810 Aviation Warning Beacon (~0.75 Hz shaped flash)
    float w = 0.5 + 0.5 * sin(uTime * 2.35 + phase);
    float shaped = w * w * w;
    pulse = 0.14 + 0.86 * shaped;
    scaleFactor = 0.72 + 0.45 * pulse;
  } else if (mode < 1.5) {
    // 1: Crane Glowing Point-Launch Perch Work-Lamp Marker (steady warm pulse)
    float w = 0.5 + 0.5 * sin(uTime * 1.9 + phase);
    pulse = 0.68 + 0.32 * w * w;
    scaleFactor = 0.86 + 0.22 * pulse;
  } else if (mode < 2.5) {
    // 2: NYC MTA Subway Entrance Emerald Globe Lamp (gentle evening/night radiance)
    float w = 0.5 + 0.5 * sin(uTime * 1.2 + phase);
    pulse = (0.34 + 0.66 * uNight) * (0.94 + 0.06 * w);
    scaleFactor = 0.85 + 0.28 * uNight;
  } else {
    // 3=Red, 4=Amber, 5=Green synchronized 18s traffic signal glow halo
    float cyc = fract(uTime * 0.05555556 + phase);
    if (mode < 3.5) {
      pulse = smoothstep(0.525, 0.535, cyc) * (1.0 - smoothstep(0.990, 0.999, cyc));
    } else if (mode < 4.5) {
      pulse = smoothstep(0.415, 0.425, cyc) * (1.0 - smoothstep(0.525, 0.535, cyc));
    } else {
      pulse = smoothstep(0.000, 0.009, cyc) * (1.0 - smoothstep(0.415, 0.425, cyc));
    }
    scaleFactor = 0.65 + 0.55 * pulse * (0.75 + 0.45 * uNight);
  }

  float instScale = max(length(instMat[0].xyz), 0.0001);
  vec4 mvCenter = modelViewMatrix * instMat * vec4(0.0, 0.0, 0.0, 1.0);
  // Collapse completely inactive traffic-light halos cleanly to zero area
  float activeSize = instScale * scaleFactor * step(0.02, pulse);
  mvCenter.xy += position.xy * activeSize;

  vUv = uv;
  vColor = aHaloColor;
  vAlpha = clamp(baseInt * pulse * (1.0 + nightBoost * uNight), 0.0, 1.35);

  gl_Position = projectionMatrix * mvCenter;
}
`;

const UNIFIED_HALO_FRAGMENT_SHADER = /* glsl */ `
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r2 = dot(p, p);
  float r = sqrt(max(r2, 0.0));
  float edgeFade = clamp(1.0 - r, 0.0, 1.0);
  float smoothEdge = edgeFade * edgeFade;

  float core = exp(-r2 * 10.5);
  float bloom = exp(-r2 * 2.9) * 0.54;
  float alpha = clamp((core + bloom) * smoothEdge * vAlpha, 0.0, 1.0);

  vec3 hotRgb = mix(vColor, vec3(1.0, 0.96, 0.90), clamp(core * 0.65, 0.0, 0.65));
  gl_FragColor = vec4(hotRgb * alpha, alpha);
}
`;

// ---------------------------------------------------------------------------
// Geometry & Collider Builders (Film-Reference Multi-Part Hardware)
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function localToWorldXZ(
  ox: number,
  oz: number,
  cosR: number,
  sinR: number,
  lx: number,
  lz: number
): [number, number] {
  // Three.js +Y rotation: x' = x*cos + z*sin, z' = -x*sin + z*cos
  return [ox + lx * cosR + lz * sinR, oz - lx * sinR + lz * cosR];
}

function createOrientedBoxCollider(
  id: number,
  ox: number,
  oy: number,
  oz: number,
  cosR: number,
  sinR: number,
  cxLocal: number,
  czLocal: number,
  sizeX: number,
  sizeZ: number,
  y0Local: number,
  y1Local: number,
  flags: number
): BuildingCollider {
  const hx = sizeX * 0.5;
  const hz = sizeZ * 0.5;
  const localCorners: ReadonlyArray<readonly [number, number]> = [
    [cxLocal - hx, czLocal - hz],
    [cxLocal + hx, czLocal - hz],
    [cxLocal + hx, czLocal + hz],
    [cxLocal - hx, czLocal + hz],
  ];

  const worldPts: Array<[number, number]> = [
    localToWorldXZ(ox, oz, cosR, sinR, localCorners[0][0], localCorners[0][1]),
    localToWorldXZ(ox, oz, cosR, sinR, localCorners[1][0], localCorners[1][1]),
    localToWorldXZ(ox, oz, cosR, sinR, localCorners[2][0], localCorners[2][1]),
    localToWorldXZ(ox, oz, cosR, sinR, localCorners[3][0], localCorners[3][1]),
  ];

  // Guarantee area2 > 0 winding matching TileStreamManager / LandmarkManager
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, z1] = worldPts[i];
    const [x2, z2] = worldPts[(i + 1) & 3];
    area2 += x1 * z2 - x2 * z1;
  }
  if (area2 < 0) {
    worldPts.reverse();
  }

  const ring = new Float32Array(8);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumZ = 0;

  for (let i = 0; i < 4; i++) {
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

  return {
    id,
    minX,
    maxX,
    minZ,
    maxZ,
    groundY: oy + y0Local,
    topY: oy + y1Local,
    cx: sumX * 0.25,
    cz: sumZ * 0.25,
    ring,
    flags,
  };
}

/**
 * Generates seamless tileable cast-iron NYC DOT powder-coated metal PBR textures
 * (albedo + normal + roughness) for traffic light mast-arm poles & beacon hardware.
 */
function createCastIronPbrTextures(): {
  albedo: THREE.CanvasTexture | null;
  normal: THREE.CanvasTexture | null;
  roughness: THREE.CanvasTexture | null;
} {
  if (typeof document === 'undefined') {
    return { albedo: null, normal: null, roughness: null };
  }

  const size = 128;
  const aCanvas = document.createElement('canvas');
  const nCanvas = document.createElement('canvas');
  const rCanvas = document.createElement('canvas');
  aCanvas.width = nCanvas.width = rCanvas.width = size;
  aCanvas.height = nCanvas.height = rCanvas.height = size;

  const aCtx = aCanvas.getContext('2d');
  const nCtx = nCanvas.getContext('2d');
  const rCtx = rCanvas.getContext('2d');
  if (!aCtx || !nCtx || !rCtx) {
    return { albedo: null, normal: null, roughness: null };
  }

  const aImg = aCtx.createImageData(size, size);
  const nImg = nCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const hGrid = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Deterministic micro-pitted weathered cast-iron surface + subtle vertical fluting
      const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const micro = s - Math.floor(s);
      const flute = 0.5 + 0.5 * Math.sin((x / size) * Math.PI * 2.0 * 8.0);
      const streak = 0.5 + 0.5 * Math.sin((y / size) * Math.PI * 2.0 * 3.0 + x * 0.14);
      const h = clamp(0.45 + micro * 0.25 + flute * 0.18 + streak * 0.12, 0, 1);
      hGrid[y * size + x] = h;

      const idx = (y * size + x) * 4;
      // Authentic NYC DOT weathered bronze-charcoal enamel with faint olive cast
      const shade = 0.78 + h * 0.34;
      aImg.data[idx] = clamp(Math.round(52 * shade), 20, 120);
      aImg.data[idx + 1] = clamp(Math.round(57 * shade), 22, 126);
      aImg.data[idx + 2] = clamp(Math.round(54 * shade), 22, 122);
      aImg.data[idx + 3] = 255;

      const rough = clamp(Math.round((0.42 + (1.0 - h) * 0.26) * 255), 80, 225);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }

  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const dx = (hGrid[y * size + xp] - hGrid[y * size + xm]) * 1.6;
      const dy = (hGrid[ym * size + x] - hGrid[yp * size + x]) * 1.6;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const inv = 1.0 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;

      const idx = (y * size + x) * 4;
      nImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const albedo = new THREE.CanvasTexture(aCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
  albedo.repeat.set(2, 4);
  albedo.anisotropy = 4;

  const normal = new THREE.CanvasTexture(nCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.repeat.set(2, 4);
  normal.anisotropy = 4;

  const roughness = new THREE.CanvasTexture(rCanvas);
  roughness.colorSpace = THREE.NoColorSpace;
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(2, 4);
  roughness.anisotropy = 4;

  return { albedo, normal, roughness };
}

/**
 * Strips geometry down to non-indexed {position, normal, uv} so `mergeGeometries`
 * produces a clean single-draw-call merged BufferGeometry with zero attribute mismatch.
 */
function normalizeForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (!g.getAttribute('normal')) {
    g.computeVertexNormals();
  }
  const pos = g.getAttribute('position');
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      g.deleteAttribute(key);
    }
  }
  return g;
}

/**
 * Film-reference NYC DOT Type-M2 Cast-Iron Traffic Signal Mast-Arm Pole (24-segment curves,
 * beveled octagonal base pedestal, decorative cast collars, tapered vertical shaft,
 * cantilevered overhead mast arm with bolted gusset plate, hanger yoke & street-sign blade).
 * Local origin (0, 0, 0) = curb base; mast arm cantilevers out along +X to x = 3.55m at y = 5.75m.
 */
function buildNycTrafficPoleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const addPart = (raw: THREE.BufferGeometry, mat4?: THREE.Matrix4): void => {
    if (mat4) raw.applyMatrix4(mat4);
    parts.push(normalizeForMerge(raw));
    raw.dispose();
  };

  const m = new THREE.Matrix4();

  // 1. Anchored steel base flange & chamfered octagonal NYC DOT cast-iron pedestal
  addPart(new THREE.CylinderGeometry(0.28, 0.31, 0.14, 24), m.makeTranslation(0, -0.01, 0));
  addPart(new THREE.CylinderGeometry(0.21, 0.25, 0.92, 8), m.makeTranslation(0, 0.52, 0));
  addPart(new THREE.CylinderGeometry(0.16, 0.22, 0.18, 24), m.makeTranslation(0, 1.07, 0));
  // Raised decorative collar rings
  addPart(new THREE.CylinderGeometry(0.175, 0.175, 0.07, 24), m.makeTranslation(0, 1.18, 0));
  addPart(new THREE.CylinderGeometry(0.155, 0.155, 0.06, 24), m.makeTranslation(0, 2.75, 0));

  // 2. Main tapered tubular steel vertical shaft (24 radial segments)
  addPart(new THREE.CylinderGeometry(0.095, 0.145, 5.15, 24), m.makeTranslation(0, 3.74, 0));

  // 3. Finial cap dome & upper mast-arm clamp collar
  addPart(new THREE.CylinderGeometry(0.13, 0.13, 0.42, 24), m.makeTranslation(0, 5.75, 0));
  addPart(new THREE.SphereGeometry(0.115, 24, 12), m.makeTranslation(0, 6.32, 0));

  // 4. Sweeping cantilevered overhead mast arm extending along +X (outreach 3.55m at y = 5.75m)
  const armGeom = new THREE.CylinderGeometry(0.052, 0.092, 3.55, 24);
  armGeom.rotateZ(-Math.PI * 0.5);
  armGeom.translate(1.82, 5.76, 0);
  addPart(armGeom);

  // End cap on mast arm tip
  addPart(new THREE.SphereGeometry(0.054, 24, 12), m.makeTranslation(3.6, 5.76, 0));

  // 5. Structural diagonal brace strut & triangular gusset flange under mast arm root
  const strutGeom = new THREE.CylinderGeometry(0.032, 0.036, 1.15, 24);
  strutGeom.rotateZ(-Math.PI * 0.27);
  strutGeom.translate(0.46, 5.34, 0);
  addPart(strutGeom);
  addPart(new THREE.BoxGeometry(0.55, 0.16, 0.045), m.makeTranslation(0.32, 5.66, 0));

  // 6. Bolted hanger clamp & signal head suspension stem at x = SIGNAL_ARM_OUTREACH_X
  addPart(
    new THREE.CylinderGeometry(0.072, 0.072, 0.16, 24),
    m.makeTranslation(SIGNAL_ARM_OUTREACH_X, 5.76, 0).multiply(
      new THREE.Matrix4().makeRotationZ(Math.PI * 0.5)
    )
  );
  addPart(
    new THREE.CylinderGeometry(0.036, 0.036, 0.26, 24),
    m.makeTranslation(SIGNAL_ARM_OUTREACH_X, 5.68, 0)
  );

  // 7. Pedestrian WALK / DON'T WALK control housing on lower shaft + street-sign mounting blade
  addPart(new THREE.BoxGeometry(0.28, 0.36, 0.24), m.makeTranslation(0.21, 3.05, 0.04));
  addPart(new THREE.BoxGeometry(0.95, 0.24, 0.035), m.makeTranslation(1.22, 6.01, 0));

  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  if (!merged) {
    return new THREE.CylinderGeometry(0.1, 0.15, 6.0, 24);
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Film-reference 24-segment FAA Aviation Beacon / Work-Lamp Protective Base Collar & Finial.
 */
function buildBeaconHousingGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const baseFlange = new THREE.CylinderGeometry(0.24, 0.32, 0.14, 24);
  baseFlange.translate(0, 0.07, 0);
  parts.push(normalizeForMerge(baseFlange));
  baseFlange.dispose();

  const body = new THREE.CylinderGeometry(0.19, 0.23, 0.24, 24);
  body.translate(0, 0.26, 0);
  parts.push(normalizeForMerge(body));
  body.dispose();

  const ring = new THREE.TorusGeometry(0.21, 0.032, 12, 24);
  ring.rotateX(Math.PI * 0.5);
  ring.translate(0, 0.38, 0);
  parts.push(normalizeForMerge(ring));
  ring.dispose();

  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  return merged ?? new THREE.CylinderGeometry(0.2, 0.28, 0.35, 24);
}

/**
 * Film-reference 24-segment NYC MTA Subway Globe Lamp Bronze Neck Collar + Finial Ring.
 */
function buildSubwayGlobeCollarGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const neck = new THREE.CylinderGeometry(0.065, 0.095, 0.22, 24);
  neck.translate(0, 0.11, 0);
  parts.push(normalizeForMerge(neck));
  neck.dispose();

  const cup = new THREE.CylinderGeometry(0.13, 0.07, 0.08, 24);
  cup.translate(0, 0.24, 0);
  parts.push(normalizeForMerge(cup));
  cup.dispose();

  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  return merged ?? new THREE.CylinderGeometry(0.08, 0.1, 0.24, 24);
}

// ---------------------------------------------------------------------------
// SketchfabCityProps
// ---------------------------------------------------------------------------

export class SketchfabCityProps {
  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainAndCoast;
  private readonly streamer: TileStreamManager;
  private readonly loader: GLTFLoader;

  private readonly rootGroup: THREE.Group;

  // Deterministic placement tables computed from terrain heights in init()
  private readonly cranePlacements: CranePlacement[] = [];
  private readonly subwayPlacements: SubwayPlacement[] = [];
  private readonly trafficPlacements: TrafficLightPlacement[] = [];
  private readonly hydrantPlacements: HydrantPlacement[] = [];

  // Instanced GLB mesh layers
  private readonly craneLayers: SubMeshLayer[] = [];
  private readonly subwayLayers: SubMeshLayer[] = [];
  private readonly trafficHeadLayers: SubMeshLayer[] = [];
  private readonly hydrantLayers: SubMeshLayer[] = [];

  // Procedural multi-part instanced support hardware & glowing beacon layers
  private trafficPoleMesh: THREE.InstancedMesh | null = null;
  private trafficOrbMesh: THREE.InstancedMesh | null = null;
  private trafficOrbMetaAttr: THREE.InstancedBufferAttribute | null = null;
  private trafficOrbMaterial: THREE.ShaderMaterial | null = null;

  private subwayStairShadowMesh: THREE.InstancedMesh | null = null;
  private subwayGlobeCollarMesh: THREE.InstancedMesh | null = null;
  private subwayGlobeGlassMesh: THREE.InstancedMesh | null = null;
  private subwayGlobeGlassMat: THREE.MeshStandardMaterial | null = null;

  private craneBeaconHousingMesh: THREE.InstancedMesh | null = null;
  private craneFaaLensMesh: THREE.InstancedMesh | null = null;
  private craneFaaLensMat: THREE.MeshBasicMaterial | null = null;
  private cranePerchLensMesh: THREE.InstancedMesh | null = null;
  private cranePerchLensMat: THREE.MeshBasicMaterial | null = null;

  // Unified 1-draw-call GPU halo system (FAA red beacons + crane perches + subway globes + traffic glows)
  private unifiedHaloMesh: THREE.InstancedMesh | null = null;
  private unifiedHaloColorAttr: THREE.InstancedBufferAttribute | null = null;
  private unifiedHaloAnimAttr: THREE.InstancedBufferAttribute | null = null;
  private unifiedHaloMaterial: THREE.ShaderMaterial | null = null;

  // PBR tuning registry for rain wetness & time-of-day response
  private readonly tunedPbr: TunedPbrEntry[] = [];

  // Full GPU resource ownership registries for leak-free dispose()
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly ownedTextures = new Set<THREE.Texture>();

  // Budget & culling state
  private isQuest3S = false;
  private craneCullDist = PC_CRANE_CULL_DIST;
  private subwayCullDist = PC_SUBWAY_CULL_DIST;
  private trafficCullDist = PC_TRAFFIC_CULL_DIST;
  private hydrantCullDist = PC_HYDRANT_CULL_DIST;

  private hasCullAnchor = false;
  private lastCullX = 0;
  private lastCullY = 0;
  private lastCullZ = 0;
  private cullDirty = true;

  // Cached last active masks/counts to avoid redundant GPU instanceMatrix uploads
  private lastCraneMask = -1;
  private lastCraneGrateMask = -1;
  private lastSubwayMask = -1;
  private lastTrafficHash = -1;
  private lastHydrantHash = -1;

  // Cached lighting scalars for dirty-checked PBR wetness updates
  private lastNightEmissive = -1;
  private lastWetness = -1;
  private lastSunIntensity = -1;

  private initPromise: Promise<void> | null = null;
  private collidersRegistered = false;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    terrain: TerrainAndCoast,
    streamer: TileStreamManager
  ) {
    this.scene = scene;
    this.terrain = terrain;
    this.streamer = streamer;

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'SketchfabNycCityProps';
    this.scene.add(this.rootGroup);

    this.loader = new GLTFLoader();
    this.loader.setMeshoptDecoder(MeshoptDecoder);
  }

  /**
   * Computes all grounded Manhattan placements, immediately registers the 8 Tower Cranes'
   * real swing-anchor / jib-arm colliders & Point-Launch perches, constructs procedural
   * cast-iron NYC DOT poles & GPU-animated beacon/orb systems, and streams all 4 verified
   * CC-BY Sketchfab GLB assets gracefully in parallel.
   */
  init(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.runInit();
    return this.initPromise;
  }

  /**
   * Switches distance-culling & high-detail sub-mesh budgets cleanly between
   * Meta Quest 3S Mobile VR (72-90 FPS ultra-lean mode) and PC Balanced/Ultra.
   */
  setBudget(isQuest3S: boolean): void {
    const next = Boolean(isQuest3S);
    this.isQuest3S = next;
    this.craneCullDist = next ? QUEST_CRANE_CULL_DIST : PC_CRANE_CULL_DIST;
    this.subwayCullDist = next ? QUEST_SUBWAY_CULL_DIST : PC_SUBWAY_CULL_DIST;
    this.trafficCullDist = next ? QUEST_TRAFFIC_CULL_DIST : PC_TRAFFIC_CULL_DIST;
    this.hydrantCullDist = next ? QUEST_HYDRANT_CULL_DIST : PC_HYDRANT_CULL_DIST;
    this.cullDirty = true;

    if (this.hasCullAnchor && !this.disposed) {
      this.rebuildCulledInstances(this.lastCullX, this.lastCullY, this.lastCullZ);
    }
  }

  /**
   * Zero-allocation per-frame update:
   *  - Advances GPU uniforms for blinking red FAA aviation beacons, glowing crane Point-Launch
   *    perches, emerald MTA subway globes, and animated Red/Amber/Green traffic signals.
   *  - Distance-culls & compacts instanced props whenever the player travels > 16m or budget changes.
   *  - Updates wet-weather roughness, envMap reflections, and crane cab night emissives lazily.
   */
  update(time: number, lighting: LightingState, playerPos: THREE.Vector3): void {
    if (this.disposed) return;

    const night = clamp(lighting.nightEmissive, 0, 1);
    const wetness = clamp(lighting.wetness, 0, 1);
    const sunInt = Math.max(0, lighting.sunIntensity);

    // 1. Update GPU-driven animated shaders (zero per-frame allocations, zero CPU buffer copies)
    if (this.trafficOrbMaterial) {
      this.trafficOrbMaterial.uniforms.uTime.value = time;
      this.trafficOrbMaterial.uniforms.uNight.value = night;
    }
    if (this.unifiedHaloMaterial) {
      this.unifiedHaloMaterial.uniforms.uTime.value = time;
      this.unifiedHaloMaterial.uniforms.uNight.value = night;
    }

    // Subtle physical dome pulse on crane FAA red lenses & Point-Launch perch glass domes
    if (this.craneFaaLensMat) {
      const wave = 0.5 + 0.5 * Math.sin(time * 2.35);
      const pulse = 0.22 + 0.78 * wave * wave * wave;
      this.craneFaaLensMat.color.setRGB(
        0.38 + 0.62 * pulse,
        0.04 + 0.08 * pulse,
        0.02 + 0.04 * pulse
      );
    }
    if (this.cranePerchLensMat) {
      const w = 0.5 + 0.5 * Math.sin(time * 1.9 + 0.7);
      const glow = 0.74 + 0.26 * w * w;
      this.cranePerchLensMat.color.setRGB(
        0.95 * glow,
        (0.76 + 0.14 * night) * glow,
        (0.28 + 0.16 * night) * glow
      );
    }

    // 2. Hysteresis distance-culling & active instance compaction
    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;
    if (!this.hasCullAnchor || this.cullDirty) {
      this.rebuildCulledInstances(px, py, pz);
    } else {
      const dx = px - this.lastCullX;
      const dy = py - this.lastCullY;
      const dz = pz - this.lastCullZ;
      if (dx * dx + dy * dy + dz * dz >= CULL_REBUILD_MOVE_DIST_SQ) {
        this.rebuildCulledInstances(px, py, pz);
      }
    }

    // 3. Lazy PBR wetness, reflection & dusk/night emissive tuning
    const lightingDirty =
      Math.abs(night - this.lastNightEmissive) > 1e-4 ||
      Math.abs(wetness - this.lastWetness) > 1e-4 ||
      Math.abs(sunInt - this.lastSunIntensity) > 1e-4;

    if (lightingDirty) {
      this.lastNightEmissive = night;
      this.lastWetness = wetness;
      this.lastSunIntensity = sunInt;

      const sunNorm = Math.min(1, sunInt / 3.4);
      const envScale = 0.76 + 0.34 * sunNorm + 0.35 * wetness;
      const wetRough = 1.0 - wetness * 0.28;

      const list = this.tunedPbr;
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        const m = entry.material;
        m.envMapIntensity = Math.min(1.45, entry.baseEnvMapIntensity * envScale);
        if (!entry.isGlass) {
          m.roughness = Math.max(0.18, entry.baseRoughness * wetRough);
        }
        if (entry.isCraneCabGlass) {
          // Warm interior work-lamp glow inside crane operator cabs at dusk/night
          m.emissiveIntensity = 0.08 + 1.15 * night;
        }
      }

      if (this.subwayGlobeGlassMat) {
        // Authentic MTA emerald-green glass globes brighten luminously into evening & neon rain
        this.subwayGlobeGlassMat.emissiveIntensity = 0.45 + 1.65 * night;
      }
    }
  }

  /**
   * Cleanly disposes every owned geometry, material, texture, and removes all meshes from the scene.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const disposedTextures = new Set<THREE.Texture>();
    const disposeTex = (t: THREE.Texture | null | undefined): void => {
      if (t && !disposedTextures.has(t)) {
        disposedTextures.add(t);
        t.dispose();
      }
    };

    for (const mat of this.ownedMaterials) {
      if (mat instanceof THREE.MeshStandardMaterial) {
        disposeTex(mat.map);
        disposeTex(mat.normalMap);
        disposeTex(mat.roughnessMap);
        disposeTex(mat.metalnessMap);
        disposeTex(mat.emissiveMap);
        disposeTex(mat.aoMap);
        disposeTex(mat.alphaMap);
        disposeTex(mat.bumpMap);
        disposeTex(mat.lightMap);
      } else if (mat instanceof THREE.MeshBasicMaterial) {
        disposeTex(mat.map);
        disposeTex(mat.alphaMap);
      }
      mat.dispose();
    }

    for (const tex of this.ownedTextures) {
      disposeTex(tex);
    }

    for (const geom of this.ownedGeometries) {
      geom.dispose();
    }

    this.rootGroup.clear();
    if (this.rootGroup.parent) {
      this.rootGroup.parent.remove(this.rootGroup);
    }

    this.ownedGeometries.clear();
    this.ownedMaterials.clear();
    this.ownedTextures.clear();
    this.craneLayers.length = 0;
    this.subwayLayers.length = 0;
    this.trafficHeadLayers.length = 0;
    this.hydrantLayers.length = 0;
    this.tunedPbr.length = 0;

    this.trafficPoleMesh = null;
    this.trafficOrbMesh = null;
    this.trafficOrbMetaAttr = null;
    this.trafficOrbMaterial = null;
    this.subwayStairShadowMesh = null;
    this.subwayGlobeCollarMesh = null;
    this.subwayGlobeGlassMesh = null;
    this.subwayGlobeGlassMat = null;
    this.craneBeaconHousingMesh = null;
    this.craneFaaLensMesh = null;
    this.craneFaaLensMat = null;
    this.cranePerchLensMesh = null;
    this.cranePerchLensMat = null;
    this.unifiedHaloMesh = null;
    this.unifiedHaloColorAttr = null;
    this.unifiedHaloAnimAttr = null;
    this.unifiedHaloMaterial = null;
  }

  // -------------------------------------------------------------------------
  // Initialization Pipeline
  // -------------------------------------------------------------------------

  private async runInit(): Promise<void> {
    if (this.disposed) return;

    // 1. Compute exact terrain-grounded transforms for all 4 Manhattan prop categories
    this.computeAllPlacements();

    // 2. Register real swing-anchor, jib-arm colliders & Point-Launch perches immediately (frame 0!)
    if (!this.collidersRegistered) {
      this.registerCraneCollidersAndPerches();
      this.collidersRegistered = true;
    }

    // 3. Build procedural cast-iron NYC DOT poles, subway globes, FAA beacons & GPU halo layers
    this.buildProceduralHardwareAndHalos();

    // 4. Stream all 4 verified CC-BY Sketchfab GLB assets gracefully in parallel
    await Promise.allSettled([
      this.loadTowerCraneAsset(),
      this.loadSubwayEntranceAsset(),
      this.loadTrafficLightAsset(),
      this.loadFireHydrantAsset(),
    ]);

    if (this.disposed) return;

    // Force immediate compaction & lighting synchronization on the next update
    this.lastCraneMask = -1;
    this.lastCraneGrateMask = -1;
    this.lastSubwayMask = -1;
    this.lastTrafficHash = -1;
    this.lastHydrantHash = -1;
    this.cullDirty = true;
    this.lastNightEmissive = -1;
    if (this.hasCullAnchor) {
      this.rebuildCulledInstances(this.lastCullX, this.lastCullY, this.lastCullZ);
    }
  }

  private computeAllPlacements(): void {
    // 1. 8 High-Rise Construction Tower Cranes
    this.cranePlacements.length = 0;
    for (let i = 0; i < TOWER_CRANE_SITES.length; i++) {
      const def = TOWER_CRANE_SITES[i];
      const [x, z] = latLonToXZ(def.lat, def.lon);
      const groundY = Math.max(2.0, this.terrain.getHeight(x, z));
      // Embed concrete ballast plinth slightly (-0.35m) into exact rooftop deck for flush grounding
      const y = groundY + def.roofHeightM - 0.35;
      const cosR = Math.cos(def.rotY);
      const sinR = Math.sin(def.rotY);
      const s = def.scale;

      const mat = new THREE.Matrix4();
      SCRATCH_POS.set(x, y, z);
      SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, def.rotY);
      SCRATCH_SCALE.set(s, s, s);
      mat.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);

      const toWorld = (lx: number, ly: number, lz: number): THREE.Vector3 => {
        const [wx, wz] = localToWorldXZ(x, z, cosR, sinR, lx * s, lz * s);
        return new THREE.Vector3(wx, y + ly * s, wz);
      };

      // 3 Red FAA Aviation Warning Beacons: Mast Apex, Forward Jib Tip, Counter-Jib End
      const faaBeaconPositions: [THREE.Vector3, THREE.Vector3, THREE.Vector3] = [
        toWorld(0.0, 58.12, 0.0),
        toWorld(41.72, 53.45, 0.0),
        toWorld(-16.02, 53.45, 0.0),
      ];

      // 2 Glowing Point-Launch Perch Markers: Jib Tip Perch & Operator Cab Roof Perch
      const perchPositions: [THREE.Vector3, THREE.Vector3] = [
        toWorld(40.2, 53.42, 0.0),
        toWorld(2.61, 49.18, -3.09),
      ];

      this.cranePlacements.push({
        def,
        index: i,
        x,
        y,
        z,
        cosR,
        sinR,
        matrix: mat,
        faaBeaconPositions,
        perchPositions,
      });
    }

    // 2. 16 Iconic NYC Green Subway Entrances
    this.subwayPlacements.length = 0;
    for (let i = 0; i < SUBWAY_ENTRANCE_SITES.length; i++) {
      const def = SUBWAY_ENTRANCE_SITES[i];
      const [x, z] = latLonToXZ(def.lat, def.lon);
      const y = Math.max(2.0, this.terrain.getHeight(x, z));
      const cosR = Math.cos(def.rotY);
      const sinR = Math.sin(def.rotY);

      const mat = new THREE.Matrix4();
      SCRATCH_POS.set(x, y, z);
      SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, def.rotY);
      SCRATCH_SCALE.set(1, 1, 1);
      mat.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);

      // Front entrance green stanchion tops in baked local space:
      // raw (-0.75, 3.20, 1.07) & (+0.20, 3.20, 1.07) shifted by (+0.27, -1.72, -0.065) * 1.50
      const gLX0 = (-0.75 + SUBWAY_SHIFT_X) * SUBWAY_SCALE;
      const gLX1 = (0.2 + SUBWAY_SHIFT_X) * SUBWAY_SCALE;
      const gLY = (3.2 - SUBWAY_GROUND_LOCAL_Y) * SUBWAY_SCALE;
      const gLZ = (1.07 + SUBWAY_SHIFT_Z) * SUBWAY_SCALE;

      const [g0x, g0z] = localToWorldXZ(x, z, cosR, sinR, gLX0, gLZ);
      const [g1x, g1z] = localToWorldXZ(x, z, cosR, sinR, gLX1, gLZ);
      const [ax, az] = localToWorldXZ(x, z, cosR, sinR, 0, gLZ - 0.25);

      this.subwayPlacements.push({
        x,
        y,
        z,
        matrix: mat,
        globePositions: [
          new THREE.Vector3(g0x, y + gLY, g0z),
          new THREE.Vector3(g1x, y + gLY, g1z),
        ],
        archGlowPos: new THREE.Vector3(ax, y + gLY - 0.35, az),
      });
    }

    // 3. 72 NYC Traffic Lights & 72 FDNY Fire Hydrants across 36 Midtown / Times Sq / Flatiron / FiDi Intersections
    this.trafficPlacements.length = 0;
    this.hydrantPlacements.length = 0;

    // Exact lens local centers in Traffic Light Assembly space (scaled GLB mounted on mast arm)
    const lensLocalX = SIGNAL_ARM_OUTREACH_X + -0.015 * SIGNAL_HEAD_SCALE;
    const lensLocalZ = 0.16 * SIGNAL_HEAD_SCALE;
    const redLocalY = SIGNAL_HEAD_BASE_Y + 5.2 * SIGNAL_HEAD_SCALE;
    const amberLocalY = SIGNAL_HEAD_BASE_Y + 3.2 * SIGNAL_HEAD_SCALE;
    const greenLocalY = SIGNAL_HEAD_BASE_Y + 1.2 * SIGNAL_HEAD_SCALE;

    for (let i = 0; i < KEY_INTERSECTIONS.length; i++) {
      const inter = KEY_INTERSECTIONS[i];
      const [ix, iz] = latLonToXZ(inter.lat, inter.lon);
      const dirX = Math.sin(inter.yaw);
      const dirZ = Math.cos(inter.yaw);
      const rightX = Math.cos(inter.yaw);
      const rightZ = -Math.sin(inter.yaw);
      const off = inter.curbOffset;

      // Deterministic per-intersection wave offset so Midtown avenues form a realistic green wave
      const basePhase = ((i * 0.137) % 1.0 + 1.0) % 1.0;

      // Two orthogonal sidewalk corners with Traffic Lights (opposite N-S vs E-W signal phases!)
      const tlConfigs: ReadonlyArray<readonly [number, number, number, number]> = [
        // Corner 1: (+right, +dir), mast arm reaches -right, lenses face -dir
        [ix + rightX * off + dirX * off, iz + rightZ * off + dirZ * off, inter.yaw + Math.PI, basePhase],
        // Corner 2: (-right, +dir), mast arm reaches -dir, lenses face +right (orthogonal +0.5 phase!)
        [
          ix - rightX * off + dirX * off,
          iz - rightZ * off + dirZ * off,
          inter.yaw + Math.PI * 0.5,
          (basePhase + 0.5) % 1.0,
        ],
      ];

      for (let c = 0; c < tlConfigs.length; c++) {
        const [tx, tz, rotY, phase] = tlConfigs[c];
        const ty = Math.max(2.0, this.terrain.getHeight(tx, tz));
        const cosR = Math.cos(rotY);
        const sinR = Math.sin(rotY);

        const poleMat = new THREE.Matrix4();
        SCRATCH_POS.set(tx, ty, tz);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, rotY);
        SCRATCH_SCALE.set(1, 1, 1);
        poleMat.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);

        const makeOrbMatAndPos = (ly: number): [THREE.Matrix4, THREE.Vector3] => {
          const [wx, wz] = localToWorldXZ(tx, tz, cosR, sinR, lensLocalX, lensLocalZ);
          const pos = new THREE.Vector3(wx, ty + ly, wz);
          const orbMat = new THREE.Matrix4();
          orbMat.compose(pos, SCRATCH_QUAT, SCRATCH_SCALE);
          // Place glow halo 0.08m in front of recessed lens along facing +Z normal
          const [hx, hz] = localToWorldXZ(tx, tz, cosR, sinR, lensLocalX, lensLocalZ + 0.09);
          return [orbMat, new THREE.Vector3(hx, ty + ly, hz)];
        };

        const [redOrbMatrix, redPos] = makeOrbMatAndPos(redLocalY);
        const [amberOrbMatrix, amberPos] = makeOrbMatAndPos(amberLocalY);
        const [greenOrbMatrix, greenPos] = makeOrbMatAndPos(greenLocalY);

        this.trafficPlacements.push({
          x: tx,
          y: ty,
          z: tz,
          rotY,
          phase,
          matrix: poleMat,
          redOrbMatrix,
          amberOrbMatrix,
          greenOrbMatrix,
          redPos,
          amberPos,
          greenPos,
        });
      }

      // Two remaining diagonal sidewalk corners with authentic FDNY Red Fire Hydrants
      const hydOff = off + 0.45;
      const hydCorners: ReadonlyArray<readonly [number, number, number]> = [
        [
          ix - rightX * hydOff - dirX * (hydOff + 1.6),
          iz - rightZ * hydOff - dirZ * (hydOff + 1.6),
          inter.yaw,
        ],
        [
          ix + rightX * (hydOff + 1.6) - dirX * hydOff,
          iz + rightZ * (hydOff + 1.6) - dirZ * hydOff,
          inter.yaw - Math.PI * 0.5,
        ],
      ];

      for (let h = 0; h < hydCorners.length; h++) {
        const [hx, hz, hRotY] = hydCorners[h];
        const hy = Math.max(2.0, this.terrain.getHeight(hx, hz)) - 0.01;
        const hMat = new THREE.Matrix4();
        SCRATCH_POS.set(hx, hy, hz);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, hRotY);
        SCRATCH_SCALE.set(1.06, 1.06, 1.06);
        hMat.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        this.hydrantPlacements.push({ x: hx, y: hy, z: hz, matrix: hMat });
      }
    }
  }

  /**
   * Registers real climbable/swingable colliders (mast, 3-segment forward jib arm,
   * counter-jib, operator cab, dangling hook block) AND high-altitude Point-Launch perches
   * for all 8 Manhattan Construction Tower Cranes into TileStreamManager.
   */
  private registerCraneCollidersAndPerches(): void {
    const colliders: BuildingCollider[] = [];
    const spots: PointLaunchSpot[] = [];

    for (let i = 0; i < this.cranePlacements.length; i++) {
      const pl = this.cranePlacements[i];
      const s = pl.def.scale;
      let cid = CRANE_COLLIDER_ID_BASE + i * CRANE_COLLIDER_STRIDE;

      const pushBox = (
        cx: number,
        cz: number,
        sx: number,
        sz: number,
        y0: number,
        y1: number,
        flags: number
      ): void => {
        colliders.push(
          createOrientedBoxCollider(
            cid++,
            pl.x,
            pl.y,
            pl.z,
            pl.cosR,
            pl.sinR,
            cx * s,
            cz * s,
            sx * s,
            sz * s,
            y0 * s,
            y1 * s,
            flags
          )
        );
      };

      const pushSpot = (
        lx: number,
        ly: number,
        lz: number,
        kind: PointLaunchTarget['kind']
      ): void => {
        const [wx, wz] = localToWorldXZ(pl.x, pl.z, pl.cosR, pl.sinR, lx * s, lz * s);
        spots.push({
          position: new THREE.Vector3(wx, pl.y + ly * s, wz),
          normal: new THREE.Vector3(0, 1, 0),
          kind,
        });
      };

      // 1. Concrete foundation & full-height vertical steel lattice mast
      pushBox(0.0, 0.5, 3.2, 4.0, 0.0, 58.0, FLAG_SETBACK);

      // 2. Forward jib boom (3 contiguous swing-anchor segments reaching +41.8m out over avenues!)
      pushBox(8.2, 0.0, 13.6, 3.2, 50.1, 53.4, FLAG_SPIRE);
      pushBox(21.6, 0.0, 13.6, 3.2, 50.1, 53.4, FLAG_SPIRE);
      pushBox(35.0, 0.0, 13.6, 3.2, 50.1, 53.4, FLAG_SPIRE);

      // 3. Counter-jib & concrete counterweight tail (-16.1m .. -1.4m)
      pushBox(-8.75, 0.0, 14.8, 3.2, 50.1, 53.4, FLAG_SPIRE);

      // 4. Operator cab (perchable roof & climbable cabin glass/steel housing)
      pushBox(2.61, -3.09, 2.4, 3.1, 45.0, 49.15, FLAG_SETBACK);

      // 5. Dangling crane hook & trolley block swing-anchor
      pushBox(32.67, 0.0, 2.0, 2.0, 44.8, 50.65, FLAG_SPIRE);

      // Iconic Spider-Man Construction Crane Point-Launch Perches!
      pushSpot(41.4, 53.45, 0.0, 'spire');          // Forward Jib Tip Perch!
      pushSpot(0.0, 58.15, 0.0, 'spire');           // Mast Cathead Apex Pinnacle!
      pushSpot(2.61, 49.25, -3.09, 'rooftop-corner'); // Operator Cab Roof Perch!
      pushSpot(32.67, 53.45, 0.0, 'bridge');        // Mid-Jib Trolley Perch!
      pushSpot(-15.5, 53.4, 0.0, 'rooftop-corner'); // Counter-Jib Tail Perch!
    }

    this.streamer.registerExternalColliders(colliders, spots);
  }

  /**
   * Constructs procedural cast-iron NYC DOT traffic poles, GPU-animated traffic signal LED orbs,
   * MTA subway entrance emerald globe lamps, dark subterranean stairwell backs, crane FAA red
   * beacon housings + lenses, crane glowing perch lamps, and the unified 1-draw-call GPU halo mesh.
   */
  private buildProceduralHardwareAndHalos(): void {
    const ironTex = createCastIronPbrTextures();
    if (ironTex.albedo) this.ownedTextures.add(ironTex.albedo);
    if (ironTex.normal) this.ownedTextures.add(ironTex.normal);
    if (ironTex.roughness) this.ownedTextures.add(ironTex.roughness);

    const castIronMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: ironTex.albedo,
      normalMap: ironTex.normal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: ironTex.roughness,
      roughness: 0.54,
      metalness: 0.72,
      envMapIntensity: 0.92,
    });
    this.ownedMaterials.add(castIronMat);
    this.tunedPbr.push({
      material: castIronMat,
      baseRoughness: 0.54,
      baseEnvMapIntensity: 0.92,
      isGlass: false,
      isCraneCabGlass: false,
    });

    // 1. NYC DOT Type-M2 Cast-Iron Traffic Signal Poles (72 max instances, 1 draw call)
    const poleGeom = buildNycTrafficPoleGeometry();
    this.ownedGeometries.add(poleGeom);
    const poleMesh = new THREE.InstancedMesh(poleGeom, castIronMat, this.trafficPlacements.length);
    poleMesh.name = 'SketchfabNycTrafficPoles';
    poleMesh.count = 0;
    poleMesh.castShadow = false;
    poleMesh.receiveShadow = true;
    poleMesh.frustumCulled = false;
    this.rootGroup.add(poleMesh);
    this.trafficPoleMesh = poleMesh;

    // 2. GPU-Animated Traffic Signal Recessed LED Orbs (72 * 3 = 216 max instances, 1 draw call)
    const orbGeom = new THREE.SphereGeometry(0.126, 24, 14);
    orbGeom.scale(1.0, 1.0, 0.38);
    const maxOrbs = this.trafficPlacements.length * 3;
    const orbMetaArr = new Float32Array(maxOrbs * 2);
    const orbMetaAttr = new THREE.InstancedBufferAttribute(orbMetaArr, 2);
    orbGeom.setAttribute('aSignalMeta', orbMetaAttr);
    this.ownedGeometries.add(orbGeom);

    const orbMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uNight: { value: 0 },
      },
      vertexShader: TRAFFIC_ORB_VERTEX_SHADER,
      fragmentShader: TRAFFIC_ORB_FRAGMENT_SHADER,
      depthWrite: true,
      depthTest: true,
    });
    this.ownedMaterials.add(orbMat);

    const orbMesh = new THREE.InstancedMesh(orbGeom, orbMat, maxOrbs);
    orbMesh.name = 'SketchfabNycTrafficSignalOrbs';
    orbMesh.count = 0;
    orbMesh.castShadow = false;
    orbMesh.receiveShadow = false;
    orbMesh.frustumCulled = false;
    this.rootGroup.add(orbMesh);
    this.trafficOrbMesh = orbMesh;
    this.trafficOrbMetaAttr = orbMetaAttr;
    this.trafficOrbMaterial = orbMat;

    // 3. Subway Subterranean Stairwell Shadow Backing (16 max instances, 1 draw call)
    // Prevents bright Manhattan terrain mesh from poking visibly through descending subway stairs
    const stairShadowGeom = new THREE.PlaneGeometry(
      0.86 * SUBWAY_SCALE,
      2.15 * SUBWAY_SCALE
    );
    stairShadowGeom.rotateX(-Math.PI * 0.5);
    stairShadowGeom.translate(0, 0.04, 0);
    this.ownedGeometries.add(stairShadowGeom);

    const stairShadowMat = new THREE.MeshStandardMaterial({
      color: 0x0b0e12,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.ownedMaterials.add(stairShadowMat);

    const stairShadowMesh = new THREE.InstancedMesh(
      stairShadowGeom,
      stairShadowMat,
      this.subwayPlacements.length
    );
    stairShadowMesh.name = 'SketchfabNycSubwayStairwellBackdrop';
    stairShadowMesh.count = 0;
    stairShadowMesh.castShadow = false;
    stairShadowMesh.receiveShadow = true;
    stairShadowMesh.frustumCulled = false;
    this.rootGroup.add(stairShadowMesh);
    this.subwayStairShadowMesh = stairShadowMesh;

    // 4. Iconic NYC MTA Subway Entrance Emerald Globe Lamps (32 max instances, 2 draw calls)
    const maxGlobes = this.subwayPlacements.length * 2;
    const collarGeom = buildSubwayGlobeCollarGeometry();
    this.ownedGeometries.add(collarGeom);
    const globeCollarMesh = new THREE.InstancedMesh(collarGeom, castIronMat, maxGlobes);
    globeCollarMesh.name = 'SketchfabNycSubwayGlobeCollars';
    globeCollarMesh.count = 0;
    globeCollarMesh.castShadow = false;
    globeCollarMesh.receiveShadow = true;
    globeCollarMesh.frustumCulled = false;
    this.rootGroup.add(globeCollarMesh);
    this.subwayGlobeCollarMesh = globeCollarMesh;

    const globeGlassGeom = new THREE.SphereGeometry(0.22, 24, 16);
    globeGlassGeom.translate(0, 0.44, 0);
    this.ownedGeometries.add(globeGlassGeom);

    const globeGlassMat = new THREE.MeshStandardMaterial({
      color: 0x1ea866,
      emissive: new THREE.Color(0x18e07c),
      emissiveIntensity: 0.75,
      roughness: 0.22,
      metalness: 0.05,
      envMapIntensity: 1.1,
    });
    this.ownedMaterials.add(globeGlassMat);
    this.subwayGlobeGlassMat = globeGlassMat;

    const globeGlassMesh = new THREE.InstancedMesh(globeGlassGeom, globeGlassMat, maxGlobes);
    globeGlassMesh.name = 'SketchfabNycSubwayEmeraldGlobes';
    globeGlassMesh.count = 0;
    globeGlassMesh.castShadow = false;
    globeGlassMesh.receiveShadow = false;
    globeGlassMesh.frustumCulled = false;
    this.rootGroup.add(globeGlassMesh);
    this.subwayGlobeGlassMesh = globeGlassMesh;

    // 5. Tower Crane FAA Red Aviation Beacons + Glowing Point-Launch Perch Fixtures
    const maxCraneFixtures = this.cranePlacements.length * 5; // 3 FAA + 2 Perch per crane
    const housingGeom = buildBeaconHousingGeometry();
    this.ownedGeometries.add(housingGeom);
    const housingMesh = new THREE.InstancedMesh(housingGeom, castIronMat, maxCraneFixtures);
    housingMesh.name = 'SketchfabCraneBeaconHousings';
    housingMesh.count = 0;
    housingMesh.castShadow = false;
    housingMesh.receiveShadow = false;
    housingMesh.frustumCulled = false;
    this.rootGroup.add(housingMesh);
    this.craneBeaconHousingMesh = housingMesh;

    const faaLensGeom = new THREE.SphereGeometry(0.24, 24, 16);
    faaLensGeom.translate(0, 0.52, 0);
    this.ownedGeometries.add(faaLensGeom);
    const faaLensMat = new THREE.MeshBasicMaterial({ color: 0xff2211 });
    this.ownedMaterials.add(faaLensMat);
    this.craneFaaLensMat = faaLensMat;

    const faaLensMesh = new THREE.InstancedMesh(
      faaLensGeom,
      faaLensMat,
      this.cranePlacements.length * 3
    );
    faaLensMesh.name = 'SketchfabCraneFaaBeacons';
    faaLensMesh.count = 0;
    faaLensMesh.castShadow = false;
    faaLensMesh.receiveShadow = false;
    faaLensMesh.frustumCulled = false;
    this.rootGroup.add(faaLensMesh);
    this.craneFaaLensMesh = faaLensMesh;

    const perchLensGeom = new THREE.SphereGeometry(0.26, 24, 16);
    perchLensGeom.translate(0, 0.52, 0);
    this.ownedGeometries.add(perchLensGeom);
    const perchLensMat = new THREE.MeshBasicMaterial({ color: 0xffc84a });
    this.ownedMaterials.add(perchLensMat);
    this.cranePerchLensMat = perchLensMat;

    const perchLensMesh = new THREE.InstancedMesh(
      perchLensGeom,
      perchLensMat,
      this.cranePlacements.length * 2
    );
    perchLensMesh.name = 'SketchfabCranePointLaunchPerchLamps';
    perchLensMesh.count = 0;
    perchLensMesh.castShadow = false;
    perchLensMesh.receiveShadow = false;
    perchLensMesh.frustumCulled = false;
    this.rootGroup.add(perchLensMesh);
    this.cranePerchLensMesh = perchLensMesh;

    // 6. Unified 1-Draw-Call GPU View-Space Glow Halo System (FAA + Perch + Subway + Traffic!)
    const maxHalos =
      this.cranePlacements.length * 5 +
      this.subwayPlacements.length * 3 +
      this.trafficPlacements.length * 3;
    const haloGeom = new THREE.PlaneGeometry(2.0, 2.0);
    const haloColors = new Float32Array(maxHalos * 3);
    const haloAnims = new Float32Array(maxHalos * 4);
    const haloColorAttr = new THREE.InstancedBufferAttribute(haloColors, 3);
    const haloAnimAttr = new THREE.InstancedBufferAttribute(haloAnims, 4);
    haloGeom.setAttribute('aHaloColor', haloColorAttr);
    haloGeom.setAttribute('aHaloAnim', haloAnimAttr);
    this.ownedGeometries.add(haloGeom);

    const haloMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uNight: { value: 0 },
      },
      vertexShader: UNIFIED_HALO_VERTEX_SHADER,
      fragmentShader: UNIFIED_HALO_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.ownedMaterials.add(haloMat);

    const haloMesh = new THREE.InstancedMesh(haloGeom, haloMat, maxHalos);
    haloMesh.name = 'SketchfabCityUnifiedGlowHalos';
    haloMesh.count = 0;
    haloMesh.castShadow = false;
    haloMesh.receiveShadow = false;
    haloMesh.frustumCulled = false;
    this.rootGroup.add(haloMesh);

    this.unifiedHaloMesh = haloMesh;
    this.unifiedHaloColorAttr = haloColorAttr;
    this.unifiedHaloAnimAttr = haloAnimAttr;
    this.unifiedHaloMaterial = haloMat;
  }

  // -------------------------------------------------------------------------
  // Graceful Async GLB Loaders -> Shared InstancedMesh Sub-Layers
  // -------------------------------------------------------------------------

  private async loadGlbSafe(url: string, label: string): Promise<GLTF | null> {
    if (this.disposed) return null;
    try {
      const gltf = await this.loader.loadAsync(url);
      if (this.disposed) {
        this.disposeDetachedGLTF(gltf);
        return null;
      }
      return gltf;
    } catch (err) {
      console.warn(`[SketchfabCityProps] Skipping ${label} (${url}):`, err);
      return null;
    }
  }

  private async loadTowerCraneAsset(): Promise<void> {
    const gltf = await this.loadGlbSafe(GLB_TOWER_CRANE, 'NYC Tower Crane');
    if (!gltf) return;

    const bake = new THREE.Matrix4().makeTranslation(CRANE_PIVOT_SHIFT_X, 0, 0);
    this.extractInstancedLayers(
      gltf,
      this.cranePlacements.length,
      'SketchfabCrane',
      bake,
      this.craneLayers,
      (mat, meshIndex) => {
        const name = (mat.name || '').toLowerCase();
        const isGlass = name.includes('glass');
        const isConcrete = name.includes('concrete');
        const isHighDetailGrate = name === 'frame' || meshIndex === 1;

        if (isGlass) {
          mat.roughness = 0.14;
          mat.metalness = 0.18;
          mat.envMapIntensity = 1.35;
          mat.emissive.setRGB(1.0, 0.78, 0.44);
          mat.emissiveIntensity = 0.12;
        } else if (isConcrete) {
          mat.roughness = Math.max(0.84, mat.roughness);
          mat.metalness = Math.min(0.08, mat.metalness);
          mat.envMapIntensity = 0.72;
        } else {
          mat.roughness = clamp(mat.roughness, 0.34, 0.76);
          mat.metalness = Math.max(0.32, mat.metalness);
          mat.envMapIntensity = 0.96;
        }

        this.tunedPbr.push({
          material: mat,
          baseRoughness: mat.roughness,
          baseEnvMapIntensity: mat.envMapIntensity,
          isGlass,
          isCraneCabGlass: isGlass,
        });
        return isHighDetailGrate;
      }
    );
    this.lastCraneMask = -1;
    this.lastCraneGrateMask = -1;
    this.lastNightEmissive = -1;
    this.cullDirty = true;
    if (this.hasCullAnchor && !this.disposed) {
      this.rebuildCulledInstances(this.lastCullX, this.lastCullY, this.lastCullZ);
    }
  }

  private async loadSubwayEntranceAsset(): Promise<void> {
    const gltf = await this.loadGlbSafe(GLB_SUBWAY_ENTRANCE, 'NYC Subway Entrance');
    if (!gltf) return;

    // Center stairwell at (0, 0, 0), ground sidewalk slab flush to y = +0.09m, scale to 1:1 NYC dimensions
    const bake = new THREE.Matrix4()
      .makeScale(SUBWAY_SCALE, SUBWAY_SCALE, SUBWAY_SCALE)
      .multiply(
        new THREE.Matrix4().makeTranslation(
          SUBWAY_SHIFT_X,
          -SUBWAY_GROUND_LOCAL_Y,
          SUBWAY_SHIFT_Z
        )
      );

    this.extractInstancedLayers(
      gltf,
      this.subwayPlacements.length,
      'SketchfabSubway',
      bake,
      this.subwayLayers,
      (mat) => {
        const name = (mat.name || '').toLowerCase();
        if (name.includes('green')) {
          // Authentic NYC MTA heritage forest-green cast-iron enamel finish
          mat.roughness = clamp(mat.roughness, 0.36, 0.62);
          mat.metalness = Math.max(0.22, mat.metalness);
          mat.envMapIntensity = 0.95;
        } else if (name.includes('chrome')) {
          mat.roughness = clamp(mat.roughness, 0.24, 0.45);
          mat.metalness = Math.max(0.72, mat.metalness);
          mat.envMapIntensity = 1.1;
        } else if (name.includes('sidewalk') || name.includes('step')) {
          mat.roughness = Math.max(0.72, mat.roughness);
          mat.metalness = Math.min(0.12, mat.metalness);
          mat.envMapIntensity = 0.78;
        } else {
          mat.envMapIntensity = 0.85;
        }

        this.tunedPbr.push({
          material: mat,
          baseRoughness: mat.roughness,
          baseEnvMapIntensity: mat.envMapIntensity,
          isGlass: false,
          isCraneCabGlass: false,
        });
        return false;
      }
    );
    this.lastSubwayMask = -1;
    this.lastNightEmissive = -1;
    this.cullDirty = true;
    if (this.hasCullAnchor && !this.disposed) {
      this.rebuildCulledInstances(this.lastCullX, this.lastCullY, this.lastCullZ);
    }
  }

  private async loadTrafficLightAsset(): Promise<void> {
    const gltf = await this.loadGlbSafe(GLB_TRAFFIC_LIGHT, 'NYC Traffic Light');
    if (!gltf) return;

    // Scale 6.40m GLB head to exact 1.12m NYC DOT housing and hang under mast arm at (3.15, 4.55, 0)
    const bake = new THREE.Matrix4()
      .makeTranslation(SIGNAL_ARM_OUTREACH_X, SIGNAL_HEAD_BASE_Y, 0)
      .multiply(
        new THREE.Matrix4().makeScale(
          SIGNAL_HEAD_SCALE,
          SIGNAL_HEAD_SCALE,
          SIGNAL_HEAD_SCALE
        )
      );

    this.extractInstancedLayers(
      gltf,
      this.trafficPlacements.length,
      'SketchfabTrafficHead',
      bake,
      this.trafficHeadLayers,
      (mat) => {
        mat.roughness = clamp(mat.roughness, 0.36, 0.62);
        mat.metalness = clamp(mat.metalness, 0.18, 0.55);
        mat.envMapIntensity = 0.96;
        this.tunedPbr.push({
          material: mat,
          baseRoughness: mat.roughness,
          baseEnvMapIntensity: mat.envMapIntensity,
          isGlass: false,
          isCraneCabGlass: false,
        });
        return false;
      }
    );
    this.lastTrafficHash = -1;
    this.lastNightEmissive = -1;
    this.cullDirty = true;
    if (this.hasCullAnchor && !this.disposed) {
      this.rebuildCulledInstances(this.lastCullX, this.lastCullY, this.lastCullZ);
    }
  }

  private async loadFireHydrantAsset(): Promise<void> {
    const gltf = await this.loadGlbSafe(GLB_FIRE_HYDRANT, 'NYC Fire Hydrant');
    if (!gltf) return;

    const bake = new THREE.Matrix4(); // Already exact 1:1 NYC scale (0.92m tall, grounded at y = 0)
    this.extractInstancedLayers(
      gltf,
      this.hydrantPlacements.length,
      'SketchfabHydrant',
      bake,
      this.hydrantLayers,
      (mat) => {
        mat.roughness = clamp(mat.roughness, 0.34, 0.64);
        mat.metalness = Math.max(0.28, mat.metalness);
        mat.envMapIntensity = 0.95;
        this.tunedPbr.push({
          material: mat,
          baseRoughness: mat.roughness,
          baseEnvMapIntensity: mat.envMapIntensity,
          isGlass: false,
          isCraneCabGlass: false,
        });
        return false;
      }
    );
    this.lastHydrantHash = -1;
    this.lastNightEmissive = -1;
    this.cullDirty = true;
    if (this.hasCullAnchor && !this.disposed) {
      this.rebuildCulledInstances(this.lastCullX, this.lastCullY, this.lastCullZ);
    }
  }

  /**
   * Converts every Mesh primitive inside a loaded GLTF into a single ultra-lean InstancedMesh
   * with pre-baked local transform, tuned PBR maps, `castShadow = false` (Quest 3S friendly),
   * and full GPU resource registration for clean disposal.
   */
  private extractInstancedLayers(
    gltf: GLTF,
    maxInstances: number,
    namePrefix: string,
    localBakeMatrix: THREE.Matrix4,
    outLayers: SubMeshLayer[],
    tuneMaterial: (mat: THREE.MeshStandardMaterial, meshIndex: number) => boolean
  ): void {
    gltf.scene.updateMatrixWorld(true);
    let meshIdx = 0;

    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const curIndex = meshIdx++;

      const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!rawMat) return;

      const geom = obj.geometry.clone();
      SCRATCH_MAT4.copy(localBakeMatrix).multiply(obj.matrixWorld);
      geom.applyMatrix4(SCRATCH_MAT4);
      geom.computeBoundingBox();
      geom.computeBoundingSphere();
      this.ownedGeometries.add(geom);

      // Dispose original uncloned geometry so only our baked copy stays resident in VRAM
      obj.geometry.dispose();

      let isHighDetailGrate = false;
      this.ownedMaterials.add(rawMat);
      if (rawMat instanceof THREE.MeshStandardMaterial) {
        this.registerAndTuneMaterialMaps(rawMat);
        isHighDetailGrate = tuneMaterial(rawMat, curIndex);
      }

      const instMesh = new THREE.InstancedMesh(geom, rawMat, Math.max(1, maxInstances));
      instMesh.name = `${namePrefix}_${curIndex}`;
      instMesh.count = 0;
      // Ultra-lean draw calls on Quest 3S & GTX 1650: receive skyline shadows without doubling shadow pass
      instMesh.castShadow = false;
      instMesh.receiveShadow = true;
      instMesh.frustumCulled = false;

      this.rootGroup.add(instMesh);
      outLayers.push({ mesh: instMesh, isHighDetailGrate });
    });
  }

  private registerAndTuneMaterialMaps(mat: THREE.MeshStandardMaterial): void {
    const maps: Array<THREE.Texture | null> = [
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
    for (let i = 0; i < maps.length; i++) {
      const tex = maps[i];
      if (!tex) continue;
      this.ownedTextures.add(tex);
      tex.anisotropy = Math.min(4, Math.max(tex.anisotropy || 1, 4));
    }
  }

  // -------------------------------------------------------------------------
  // Distance Culling & Active InstancedMesh Compaction (Zero Per-Frame GC)
  // -------------------------------------------------------------------------

  private rebuildCulledInstances(px: number, py: number, pz: number): void {
    this.hasCullAnchor = true;
    this.lastCullX = px;
    this.lastCullY = py;
    this.lastCullZ = pz;
    this.cullDirty = false;

    let halosNeedUpdate = false;

    // -----------------------------------------------------------------------
    // 1. Tower Cranes (Horizontal skyline distance culling + high-poly grate LOD)
    // -----------------------------------------------------------------------
    const craneDistSq = this.craneCullDist * this.craneCullDist;
    const grateDistSq = this.isQuest3S
      ? -1 // Skip 16k-tri walkway grate completely on Quest 3S Mobile VR!
      : PC_CRANE_GRATE_CULL_DIST * PC_CRANE_GRATE_CULL_DIST;

    let craneMask = 0;
    let grateMask = 0;
    for (let i = 0; i < this.cranePlacements.length; i++) {
      const pl = this.cranePlacements[i];
      const dx = pl.x - px;
      const dz = pl.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 <= craneDistSq) {
        craneMask |= 1 << i;
        if (d2 <= grateDistSq) {
          grateMask |= 1 << i;
        }
      }
    }

    if (craneMask !== this.lastCraneMask || grateMask !== this.lastCraneGrateMask) {
      this.lastCraneMask = craneMask;
      this.lastCraneGrateMask = grateMask;
      halosNeedUpdate = true;

      for (let li = 0; li < this.craneLayers.length; li++) {
        const layer = this.craneLayers[li];
        const mask = layer.isHighDetailGrate ? grateMask : craneMask;
        let count = 0;
        for (let i = 0; i < this.cranePlacements.length; i++) {
          if ((mask & (1 << i)) === 0) continue;
          layer.mesh.setMatrixAt(count++, this.cranePlacements[i].matrix);
        }
        layer.mesh.count = count;
        layer.mesh.visible = count > 0;
        if (count > 0) layer.mesh.instanceMatrix.needsUpdate = true;
      }

      // Sync crane physical FAA beacon & Point-Launch perch housings/lenses
      if (
        this.craneBeaconHousingMesh &&
        this.craneFaaLensMesh &&
        this.cranePerchLensMesh
      ) {
        let housingCount = 0;
        let faaCount = 0;
        let perchCount = 0;
        SCRATCH_QUAT.identity();
        SCRATCH_SCALE.set(1, 1, 1);

        for (let i = 0; i < this.cranePlacements.length; i++) {
          if ((craneMask & (1 << i)) === 0) continue;
          const pl = this.cranePlacements[i];
          const faaPos = pl.faaBeaconPositions;
          for (let b = 0; b < 3; b++) {
            SCRATCH_MAT4.compose(faaPos[b], SCRATCH_QUAT, SCRATCH_SCALE);
            this.craneBeaconHousingMesh.setMatrixAt(housingCount++, SCRATCH_MAT4);
            this.craneFaaLensMesh.setMatrixAt(faaCount++, SCRATCH_MAT4);
          }
          const perchPos = pl.perchPositions;
          for (let p = 0; p < 2; p++) {
            SCRATCH_MAT4.compose(perchPos[p], SCRATCH_QUAT, SCRATCH_SCALE);
            this.craneBeaconHousingMesh.setMatrixAt(housingCount++, SCRATCH_MAT4);
            this.cranePerchLensMesh.setMatrixAt(perchCount++, SCRATCH_MAT4);
          }
        }

        this.craneBeaconHousingMesh.count = housingCount;
        this.craneBeaconHousingMesh.visible = housingCount > 0;
        if (housingCount > 0) this.craneBeaconHousingMesh.instanceMatrix.needsUpdate = true;

        this.craneFaaLensMesh.count = faaCount;
        this.craneFaaLensMesh.visible = faaCount > 0;
        if (faaCount > 0) this.craneFaaLensMesh.instanceMatrix.needsUpdate = true;

        this.cranePerchLensMesh.count = perchCount;
        this.cranePerchLensMesh.visible = perchCount > 0;
        if (perchCount > 0) this.cranePerchLensMesh.instanceMatrix.needsUpdate = true;
      }
    }

    // -----------------------------------------------------------------------
    // 2. 16 NYC Subway Entrances (3D Euclidean distance culling)
    // -----------------------------------------------------------------------
    const subwayDistSq = this.subwayCullDist * this.subwayCullDist;
    let subwayMask = 0;
    for (let i = 0; i < this.subwayPlacements.length; i++) {
      const pl = this.subwayPlacements[i];
      const dx = pl.x - px;
      const dy = pl.y - py;
      const dz = pl.z - pz;
      if (dx * dx + dy * dy + dz * dz <= subwayDistSq) {
        subwayMask |= 1 << i;
      }
    }

    if (subwayMask !== this.lastSubwayMask) {
      this.lastSubwayMask = subwayMask;
      halosNeedUpdate = true;

      for (let li = 0; li < this.subwayLayers.length; li++) {
        const mesh = this.subwayLayers[li].mesh;
        let count = 0;
        for (let i = 0; i < this.subwayPlacements.length; i++) {
          if ((subwayMask & (1 << i)) === 0) continue;
          mesh.setMatrixAt(count++, this.subwayPlacements[i].matrix);
        }
        mesh.count = count;
        mesh.visible = count > 0;
        if (count > 0) mesh.instanceMatrix.needsUpdate = true;
      }

      if (this.subwayStairShadowMesh) {
        let count = 0;
        for (let i = 0; i < this.subwayPlacements.length; i++) {
          if ((subwayMask & (1 << i)) === 0) continue;
          this.subwayStairShadowMesh.setMatrixAt(count++, this.subwayPlacements[i].matrix);
        }
        this.subwayStairShadowMesh.count = count;
        this.subwayStairShadowMesh.visible = count > 0;
        if (count > 0) this.subwayStairShadowMesh.instanceMatrix.needsUpdate = true;
      }

      if (this.subwayGlobeCollarMesh && this.subwayGlobeGlassMesh) {
        let gCount = 0;
        SCRATCH_QUAT.identity();
        SCRATCH_SCALE.set(1, 1, 1);
        for (let i = 0; i < this.subwayPlacements.length; i++) {
          if ((subwayMask & (1 << i)) === 0) continue;
          const globes = this.subwayPlacements[i].globePositions;
          for (let g = 0; g < 2; g++) {
            SCRATCH_MAT4.compose(globes[g], SCRATCH_QUAT, SCRATCH_SCALE);
            this.subwayGlobeCollarMesh.setMatrixAt(gCount, SCRATCH_MAT4);
            this.subwayGlobeGlassMesh.setMatrixAt(gCount, SCRATCH_MAT4);
            gCount++;
          }
        }
        this.subwayGlobeCollarMesh.count = gCount;
        this.subwayGlobeCollarMesh.visible = gCount > 0;
        if (gCount > 0) this.subwayGlobeCollarMesh.instanceMatrix.needsUpdate = true;

        this.subwayGlobeGlassMesh.count = gCount;
        this.subwayGlobeGlassMesh.visible = gCount > 0;
        if (gCount > 0) this.subwayGlobeGlassMesh.instanceMatrix.needsUpdate = true;
      }
    }

    // -----------------------------------------------------------------------
    // 3. 72 NYC Traffic Lights (3D Euclidean distance culling <= 420m PC / 220m Quest 3S)
    // -----------------------------------------------------------------------
    const trafficDistSq = this.trafficCullDist * this.trafficCullDist;
    let trafficHash = 2166136261;
    let trafficActiveCount = 0;
    for (let i = 0; i < this.trafficPlacements.length; i++) {
      const pl = this.trafficPlacements[i];
      const dx = pl.x - px;
      const dy = pl.y - py;
      const dz = pl.z - pz;
      if (dx * dx + dy * dy + dz * dz <= trafficDistSq) {
        trafficHash = Math.imul(trafficHash ^ (i + 1), 16777619) >>> 0;
        trafficActiveCount++;
      }
    }
    trafficHash = (trafficHash ^ (trafficActiveCount << 16)) >>> 0;

    if (trafficHash !== this.lastTrafficHash) {
      this.lastTrafficHash = trafficHash;
      halosNeedUpdate = true;

      let tlCount = 0;
      let orbCount = 0;
      const orbMetaArr = this.trafficOrbMetaAttr
        ? (this.trafficOrbMetaAttr.array as Float32Array)
        : null;

      for (let i = 0; i < this.trafficPlacements.length; i++) {
        const pl = this.trafficPlacements[i];
        const dx = pl.x - px;
        const dy = pl.y - py;
        const dz = pl.z - pz;
        if (dx * dx + dy * dy + dz * dz > trafficDistSq) continue;

        if (this.trafficPoleMesh) {
          this.trafficPoleMesh.setMatrixAt(tlCount, pl.matrix);
        }
        for (let li = 0; li < this.trafficHeadLayers.length; li++) {
          this.trafficHeadLayers[li].mesh.setMatrixAt(tlCount, pl.matrix);
        }
        tlCount++;

        if (this.trafficOrbMesh && orbMetaArr) {
          // Red (0), Amber (1), Green (2) recessed signal LEDs
          this.trafficOrbMesh.setMatrixAt(orbCount, pl.redOrbMatrix);
          orbMetaArr[orbCount * 2] = pl.phase;
          orbMetaArr[orbCount * 2 + 1] = 0.0;
          orbCount++;

          this.trafficOrbMesh.setMatrixAt(orbCount, pl.amberOrbMatrix);
          orbMetaArr[orbCount * 2] = pl.phase;
          orbMetaArr[orbCount * 2 + 1] = 1.0;
          orbCount++;

          this.trafficOrbMesh.setMatrixAt(orbCount, pl.greenOrbMatrix);
          orbMetaArr[orbCount * 2] = pl.phase;
          orbMetaArr[orbCount * 2 + 1] = 2.0;
          orbCount++;
        }
      }

      if (this.trafficPoleMesh) {
        this.trafficPoleMesh.count = tlCount;
        this.trafficPoleMesh.visible = tlCount > 0;
        if (tlCount > 0) this.trafficPoleMesh.instanceMatrix.needsUpdate = true;
      }
      for (let li = 0; li < this.trafficHeadLayers.length; li++) {
        const mesh = this.trafficHeadLayers[li].mesh;
        mesh.count = tlCount;
        mesh.visible = tlCount > 0;
        if (tlCount > 0) mesh.instanceMatrix.needsUpdate = true;
      }
      if (this.trafficOrbMesh && this.trafficOrbMetaAttr) {
        this.trafficOrbMesh.count = orbCount;
        this.trafficOrbMesh.visible = orbCount > 0;
        if (orbCount > 0) {
          this.trafficOrbMesh.instanceMatrix.needsUpdate = true;
          this.trafficOrbMetaAttr.needsUpdate = true;
        }
      }
    }

    // -----------------------------------------------------------------------
    // 4. 72 FDNY Red Fire Hydrants (3D Euclidean distance culling)
    // -----------------------------------------------------------------------
    const hydrantDistSq = this.hydrantCullDist * this.hydrantCullDist;
    let hydrantHash = 2166136261;
    let hydrantActiveCount = 0;
    for (let i = 0; i < this.hydrantPlacements.length; i++) {
      const pl = this.hydrantPlacements[i];
      const dx = pl.x - px;
      const dy = pl.y - py;
      const dz = pl.z - pz;
      if (dx * dx + dy * dy + dz * dz <= hydrantDistSq) {
        hydrantHash = Math.imul(hydrantHash ^ (i + 1), 16777619) >>> 0;
        hydrantActiveCount++;
      }
    }
    hydrantHash = (hydrantHash ^ (hydrantActiveCount << 16)) >>> 0;

    if (hydrantHash !== this.lastHydrantHash) {
      this.lastHydrantHash = hydrantHash;
      for (let li = 0; li < this.hydrantLayers.length; li++) {
        const mesh = this.hydrantLayers[li].mesh;
        let count = 0;
        for (let i = 0; i < this.hydrantPlacements.length; i++) {
          const pl = this.hydrantPlacements[i];
          const dx = pl.x - px;
          const dy = pl.y - py;
          const dz = pl.z - pz;
          if (dx * dx + dy * dy + dz * dz > hydrantDistSq) continue;
          mesh.setMatrixAt(count++, pl.matrix);
        }
        mesh.count = count;
        mesh.visible = count > 0;
        if (count > 0) mesh.instanceMatrix.needsUpdate = true;
      }
    }

    // -----------------------------------------------------------------------
    // 5. Repack Unified 1-Draw-Call GPU Atmospheric Halos Only When Active Set Changed
    // -----------------------------------------------------------------------
    if (
      halosNeedUpdate &&
      this.unifiedHaloMesh &&
      this.unifiedHaloColorAttr &&
      this.unifiedHaloAnimAttr
    ) {
      const haloMesh = this.unifiedHaloMesh;
      const colArr = this.unifiedHaloColorAttr.array as Float32Array;
      const animArr = this.unifiedHaloAnimAttr.array as Float32Array;
      let hCount = 0;
      SCRATCH_QUAT.identity();

      const pushHalo = (
        x: number,
        y: number,
        z: number,
        radius: number,
        r: number,
        g: number,
        b: number,
        mode: number,
        phase: number,
        baseInt: number,
        nightBoost: number
      ): void => {
        SCRATCH_POS.set(x, y, z);
        SCRATCH_SCALE.set(radius, radius, radius);
        SCRATCH_MAT4.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        haloMesh.setMatrixAt(hCount, SCRATCH_MAT4);
        const cOff = hCount * 3;
        colArr[cOff] = r;
        colArr[cOff + 1] = g;
        colArr[cOff + 2] = b;
        const aOff = hCount * 4;
        animArr[aOff] = mode;
        animArr[aOff + 1] = phase;
        animArr[aOff + 2] = baseInt;
        animArr[aOff + 3] = nightBoost;
        hCount++;
      };

      // A. Visible Tower Cranes -> 3 Blinking Red FAA Beacons + 2 Glowing Point-Launch Perches
      for (let i = 0; i < this.cranePlacements.length; i++) {
        if ((craneMask & (1 << i)) === 0) continue;
        const pl = this.cranePlacements[i];
        const phase = pl.def.beaconPhase;

        const faa = pl.faaBeaconPositions;
        for (let b = 0; b < 3; b++) {
          const radius = b === 0 ? 5.6 : 4.2; // Pinnacle beacon slightly larger for skyline visibility
          pushHalo(
            faa[b].x,
            faa[b].y + 0.55,
            faa[b].z,
            radius,
            1.0,
            0.1,
            0.05,
            HALO_MODE_FAA_BLINK,
            phase + b * 0.55,
            0.72,
            0.65
          );
        }

        const perches = pl.perchPositions;
        for (let p = 0; p < 2; p++) {
          pushHalo(
            perches[p].x,
            perches[p].y + 0.55,
            perches[p].z,
            3.1,
            1.0,
            0.78,
            0.24,
            HALO_MODE_PERCH_PULSE,
            phase + p * 1.4,
            0.52,
            0.58
          );
        }
      }

      // B. Visible NYC Subway Entrances -> 2 Emerald MTA Globe Halos + 1 Warm Stairwell Entrance Glow
      for (let i = 0; i < this.subwayPlacements.length; i++) {
        if ((subwayMask & (1 << i)) === 0) continue;
        const pl = this.subwayPlacements[i];
        const globes = pl.globePositions;
        for (let g = 0; g < 2; g++) {
          pushHalo(
            globes[g].x,
            globes[g].y + 0.44,
            globes[g].z,
            1.55,
            0.14,
            0.96,
            0.54,
            HALO_MODE_SUBWAY_GLOBE,
            i * 0.7 + g * 1.1,
            0.62,
            0.75
          );
        }
        pushHalo(
          pl.archGlowPos.x,
          pl.archGlowPos.y,
          pl.archGlowPos.z,
          2.1,
          1.0,
          0.92,
          0.74,
          HALO_MODE_SUBWAY_GLOBE,
          i * 0.4,
          0.32,
          0.85
        );
      }

      // C. Visible NYC Traffic Lights -> Active Synchronized Signal Glow Halos
      for (let i = 0; i < this.trafficPlacements.length; i++) {
        const pl = this.trafficPlacements[i];
        const dx = pl.x - px;
        const dy = pl.y - py;
        const dz = pl.z - pz;
        if (dx * dx + dy * dy + dz * dz > trafficDistSq) continue;

        pushHalo(
          pl.redPos.x,
          pl.redPos.y,
          pl.redPos.z,
          0.68,
          1.0,
          0.12,
          0.06,
          HALO_MODE_TRAFFIC_RED,
          pl.phase,
          0.54,
          0.75
        );
        pushHalo(
          pl.amberPos.x,
          pl.amberPos.y,
          pl.amberPos.z,
          0.68,
          1.0,
          0.68,
          0.08,
          HALO_MODE_TRAFFIC_AMBER,
          pl.phase,
          0.54,
          0.75
        );
        pushHalo(
          pl.greenPos.x,
          pl.greenPos.y,
          pl.greenPos.z,
          0.68,
          0.08,
          0.98,
          0.48,
          HALO_MODE_TRAFFIC_GREEN,
          pl.phase,
          0.54,
          0.75
        );
      }

      haloMesh.count = hCount;
      haloMesh.visible = hCount > 0;
      if (hCount > 0) {
        haloMesh.instanceMatrix.needsUpdate = true;
        this.unifiedHaloColorAttr.needsUpdate = true;
        this.unifiedHaloAnimAttr.needsUpdate = true;
      }
    }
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
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || mats.has(m)) continue;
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
          for (let k = 0; k < maps.length; k++) {
            const t = maps[k];
            if (t && !texs.has(t)) {
              texs.add(t);
              t.dispose();
            }
          }
        }
        m.dispose();
      }
    });
  }
}
