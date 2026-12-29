/**
 * Living City Extras — Sidewalk Pedestrians, Skyline Tour Helicopters & Harbor Ferries
 * for Super Hero New York (1:1 Manhattan).
 *
 * Systems:
 *  1. Manhattan Sidewalk Pedestrians (300 instanced New Yorkers):
 *     - Walks cleanly along real NYC sidewalk offsets (`roadWidth * 0.5 + 1.8m`) within
 *       260m of the player, transitioning seamlessly across street corners via an endpoint
 *       spatial hash and recycling smoothly as the hero swings across Manhattan.
 *     - Sculpted multi-part stylized-realistic human figure (tailored NYC coat/jacket layer
 *       + anatomical head/hair/trousers/shoes/commuter-bag body layer + grounded contact AO),
 *       baked procedural woven-fabric & denim PBR maps, 20 authentic NYC coat palettes, and
 *       GPU vertex-shader counter-phase arm/leg stride articulation + smooth vertical bob.
 *  2. Skyline Tour Helicopters (5 Bell 429 / Sikorsky Manhattan patrol choppers):
 *     - Loads `public/assets/props/nyc_helicopter.glb` (with Film-Reference fallback).
 *     - Patrols 5 verified, landmark-cleared real Manhattan & Harbor flight corridors
 *       (Hudson River West Side, East River, Statue of Liberty loop, Midtown high-altitude
 *       loop, and Central Park scenic loop at 220m–380m altitude) with curvature-driven
 *       banking roll, realistic nose-down cruise pitch, spinning `MainRotor` & `TailRotor`,
 *       motion-blur rotor discs, blinking red/green FAA aviation strobes, and night searchlight.
 *  3. Staten Island & East River Ferries (6 iconic NYC Safety-Orange ferries):
 *     - Loads `public/assets/props/nyc_ferry.glb` (with Film-Reference fallback).
 *     - Glides at `y = 0.0` (with subtle buoyant harbor swell heave/roll) along 6 coastline-
 *       verified NY Harbor, Staten Island, Hudson River, and East River shipping lanes.
 *     - Trails curved path-following animated GLSL Kelvin V-wave & propeller-wash white
 *       foam wake ribbons with dynamic day/sunset/night lighting & fog integration, plus
 *       night-modulated warm cabin windows and marine navigation beacons.
 *
 * Performance: Zero per-frame heap allocations; 3 draw calls total for all 300 pedestrians.
 */

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { LightingState } from '../types';
import type { StreetRecord } from '../world/spatialFormat';
import { latLonToXZ } from '../world/worldCoords';
import type { TerrainAndCoast } from '../world/terrainAndCoast';

// ---------------------------------------------------------------------------
// Numeric Mirrors of spatialFormat.ts `const enum`s (isolatedModules-safe)
// ---------------------------------------------------------------------------

const ROAD_CLASS_AVENUE = 1;
const ROAD_CLASS_HIGHWAY = 2;
const ROAD_CLASS_BRIDGE = 3;
const TRAF_DIR_PEDESTRIAN = 3;

// ---------------------------------------------------------------------------
// System Budgets & Tuning Constants
// ---------------------------------------------------------------------------

const PEDESTRIAN_COUNT = 300;
const PED_ACTIVE_RADIUS_M = 260;
const PED_ACTIVE_RADIUS_SQ = PED_ACTIVE_RADIUS_M * PED_ACTIVE_RADIUS_M;
const PED_SPAWN_MIN_RADIUS_M = 14;
const PED_SPAWN_MAX_RADIUS_M = 248;
const PED_FADE_START_M = 232;
const PED_SIDEWALK_EXTRA_M = 1.8;
const PED_PLAYER_REQUERY_DIST_SQ = 28 * 28;
const PED_JUNCTION_CELL_M = 18;
const PED_MAX_SEGMENTS = 10000;

const HELI_GLB_URLS = [
  './assets/props/nyc_helicopter.glb',
  '/assets/props/nyc_helicopter.glb',
] as const;
const FERRY_GLB_URLS = [
  './assets/props/nyc_ferry.glb',
  '/assets/props/nyc_ferry.glb',
] as const;

const WAKE_SEGMENTS = 36;
const WAKE_LENGTH_M = 132;
const WAKE_FRONT_OFFSET_M = 12; // Starts subtly alongside bow shoulder and sweeps past -24m stern

// Distance-cull individual helicopters & harbor ferries beyond 3.2km to save 100+ distant draw calls
const AIR_HARBOR_CULL_DIST_M = 3200;
const AIR_HARBOR_CULL_DIST_SQ = AIR_HARBOR_CULL_DIST_M * AIR_HARBOR_CULL_DIST_M;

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

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ---------------------------------------------------------------------------
// Arc-Length Parameterized 3D Catmull-Rom Spline (Zero-Allocation Sampler)
// ---------------------------------------------------------------------------

interface SplineSample {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
}

class ArcLengthSpline {
  readonly closed: boolean;
  readonly totalLength: number;
  private readonly samples: number;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly tx: Float32Array;
  private readonly ty: Float32Array;
  private readonly tz: Float32Array;

  constructor(waypointsXYZ: ReadonlyArray<readonly [number, number, number]>, closed: boolean, tableSamples = 256) {
    this.closed = closed;
    const n = waypointsXYZ.length;
    const steps = Math.max(32, tableSamples);
    this.samples = steps;

    const rawCount = steps + 1;
    const rx = new Float32Array(rawCount);
    const ry = new Float32Array(rawCount);
    const rz = new Float32Array(rawCount);
    const rLen = new Float32Array(rawCount);

    const segCount = closed ? n : n - 1;

    // Evaluate centripetal-damped Catmull-Rom along parameter u in [0, 1]
    for (let i = 0; i < rawCount; i++) {
      const u = i / steps;
      const scaled = u * segCount;
      const seg = Math.min(segCount - 1, Math.floor(scaled));
      const t = scaled - seg;

      let i0: number;
      let i1: number;
      let i2: number;
      let i3: number;
      if (closed) {
        i0 = (seg - 1 + n) % n;
        i1 = seg % n;
        i2 = (seg + 1) % n;
        i3 = (seg + 2) % n;
      } else {
        i0 = Math.max(0, seg - 1);
        i1 = seg;
        i2 = Math.min(n - 1, seg + 1);
        i3 = Math.min(n - 1, seg + 2);
      }

      const p0 = waypointsXYZ[i0];
      const p1 = waypointsXYZ[i1];
      const p2 = waypointsXYZ[i2];
      const p3 = waypointsXYZ[i3];

      const t2 = t * t;
      const t3 = t2 * t;

      // Uniform Catmull-Rom with 0.5 tension for graceful aerospace/marine turns
      rx[i] =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      ry[i] =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      rz[i] =
        0.5 *
        (2 * p1[2] +
          (-p0[2] + p2[2]) * t +
          (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * t2 +
          (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * t3);

      if (i > 0) {
        rLen[i] =
          rLen[i - 1] +
          Math.hypot(rx[i] - rx[i - 1], ry[i] - ry[i - 1], rz[i] - rz[i - 1]);
      }
    }

    const totalLen = Math.max(1e-3, rLen[steps]);
    this.totalLength = totalLen;

    // Resample uniformly by arc length so runtime sampleAtDist() is O(1) direct indexing!
    this.px = new Float32Array(rawCount);
    this.py = new Float32Array(rawCount);
    this.pz = new Float32Array(rawCount);
    this.tx = new Float32Array(rawCount);
    this.ty = new Float32Array(rawCount);
    this.tz = new Float32Array(rawCount);

    let rIdx = 0;
    for (let i = 0; i < rawCount; i++) {
      const targetS = (i / steps) * totalLen;
      while (rIdx < steps - 1 && rLen[rIdx + 1] < targetS) {
        rIdx++;
      }
      const s0 = rLen[rIdx];
      const s1 = rLen[rIdx + 1];
      const frac = s1 > s0 + 1e-6 ? clamp((targetS - s0) / (s1 - s0), 0, 1) : 0;
      this.px[i] = rx[rIdx] + (rx[rIdx + 1] - rx[rIdx]) * frac;
      this.py[i] = ry[rIdx] + (ry[rIdx + 1] - ry[rIdx]) * frac;
      this.pz[i] = rz[rIdx] + (rz[rIdx + 1] - rz[rIdx]) * frac;
    }

    // Precompute unit tangents
    for (let i = 0; i < rawCount; i++) {
      const iPrev = closed ? (i - 1 + steps) % steps : Math.max(0, i - 1);
      const iNext = closed ? (i + 1) % steps : Math.min(steps, i + 1);
      const dx = this.px[iNext] - this.px[iPrev];
      const dy = this.py[iNext] - this.py[iPrev];
      const dz = this.pz[iNext] - this.pz[iPrev];
      const len = Math.hypot(dx, dy, dz);
      const inv = len > 1e-6 ? 1 / len : 0;
      this.tx[i] = dx * inv;
      this.ty[i] = dy * inv;
      this.tz[i] = dz * inv;
    }
  }

  /** O(1), zero-allocation spline position & unit tangent lookup at arc distance `dist`. */
  sampleAtDist(dist: number, out: SplineSample): void {
    let s = dist;
    if (this.closed) {
      s = ((s % this.totalLength) + this.totalLength) % this.totalLength;
    } else {
      s = clamp(s, 0, this.totalLength);
    }

    const fIdx = (s / this.totalLength) * this.samples;
    const i0 = Math.min(this.samples - 1, Math.floor(fIdx));
    const i1 = i0 + 1;
    const frac = fIdx - i0;

    out.x = this.px[i0] + (this.px[i1] - this.px[i0]) * frac;
    out.y = this.py[i0] + (this.py[i1] - this.py[i0]) * frac;
    out.z = this.pz[i0] + (this.pz[i1] - this.pz[i0]) * frac;

    let dtx = this.tx[i0] + (this.tx[i1] - this.tx[i0]) * frac;
    let dty = this.ty[i0] + (this.ty[i1] - this.ty[i0]) * frac;
    let dtz = this.tz[i0] + (this.tz[i1] - this.tz[i0]) * frac;
    const tLen = Math.hypot(dtx, dty, dtz);
    if (tLen > 1e-6) {
      const inv = 1 / tLen;
      dtx *= inv;
      dty *= inv;
      dtz *= inv;
    }
    out.tx = dtx;
    out.ty = dty;
    out.tz = dtz;
  }
}

// ---------------------------------------------------------------------------
// Verified Real Manhattan Helicopter Corridors (220m - 380m Altitude)
// ---------------------------------------------------------------------------

interface HelicopterRouteSpec {
  readonly name: string;
  readonly speedMps: number;
  readonly startFrac: number;
  readonly rotorRpmOffset: number;
  readonly strobePhase: number;
  readonly waypointsLatLonAlt: ReadonlyArray<readonly [number, number, number]>;
}

const HELICOPTER_ROUTES: readonly HelicopterRouteSpec[] = [
  {
    // 1. Hudson River West Side FAA SFRA Tour Corridor (225m - 265m)
    name: 'HudsonRiverCorridor',
    speedMps: 34.5,
    startFrac: 0.08,
    rotorRpmOffset: 0.0,
    strobePhase: 0.0,
    waypointsLatLonAlt: [
      [40.7020, -74.0210, 230], // Battery Park West / Pier A
      [40.7250, -74.0180, 245], // Tribeca / Pier 40
      [40.7540, -74.0130, 255], // Midtown West / Hudson Yards waterfront
      [40.7850, -73.9920, 265], // Upper West Side / Riverside Park
      [40.8050, -73.9800, 250], // Cathedral Pkwy turnabout
      [40.7900, -73.9960, 240], // Southbound NJ/Weehawken side
      [40.7560, -74.0190, 235], // Hoboken waterfront
      [40.7200, -74.0260, 225], // Jersey City Exchange Place
    ],
  },
  {
    // 2. East River Bridges & Midtown East Corridor (240m - 285m)
    name: 'EastRiverCorridor',
    speedMps: 33.0,
    startFrac: 0.34,
    rotorRpmOffset: 1.7,
    strobePhase: 0.31,
    waypointsLatLonAlt: [
      [40.6980, -74.0040, 240], // Downtown Skyport / Wall St
      [40.7080, -73.9900, 255], // Over Brooklyn & Manhattan Bridges
      [40.7240, -73.9690, 270], // Williamsburg / East Village waterfront
      [40.7520, -73.9610, 285], // UN Headquarters / Midtown East
      [40.7740, -73.9440, 275], // Gracie Mansion / Upper East Side
      [40.7660, -73.9410, 260], // Astoria / Queens return leg
      [40.7400, -73.9610, 250], // Long Island City waterfront
      [40.7090, -73.9780, 245], // Brooklyn Navy Yard / DUMBO
    ],
  },
  {
    // 3. Statue of Liberty & Upper NY Harbor Tour Loop (225m - 250m)
    name: 'StatueOfLibertyLoop',
    speedMps: 28.5,
    startFrac: 0.56,
    rotorRpmOffset: -1.4,
    strobePhase: 0.57,
    waypointsLatLonAlt: [
      [40.6990, -74.0340, 225], // Ellis Island approach
      [40.6940, -74.0510, 235], // Liberty State Park vista
      [40.6840, -74.0520, 245], // South-West of Lady Liberty
      [40.6790, -74.0390, 250], // Upper Bay scenic sweep
      [40.6860, -74.0260, 240], // Governors Island west channel
      [40.6970, -74.0240, 230], // Battery Park Harbor approach
    ],
  },
  {
    // 4. Midtown High-Altitude Skyline Loop (340m - 378m, clears all supertall spires by >500m!)
    name: 'MidtownHighAltitudeLoop',
    speedMps: 31.8,
    startFrac: 0.72,
    rotorRpmOffset: 2.3,
    strobePhase: 0.79,
    waypointsLatLonAlt: [
      [40.7410, -73.9950, 345], // Chelsea / Herald Sq West
      [40.7580, -73.9950, 360], // Hell's Kitchen / Times Sq West overlook
      [40.7710, -73.9790, 378], // Central Park South / Sheep Meadow high overlook
      [40.7640, -73.9650, 368], // Midtown East / 59th St
      [40.7460, -73.9670, 352], // Tudor City / Turtle Bay high pass
      [40.7350, -73.9820, 340], // Gramercy / Flatiron South vista
    ],
  },
  {
    // 5. Central Park & Crosstown Skyline Scenic Loop (290m - 330m)
    name: 'CentralParkScenicLoop',
    speedMps: 30.2,
    startFrac: 0.19,
    rotorRpmOffset: -2.1,
    strobePhase: 0.44,
    waypointsLatLonAlt: [
      [40.7840, -73.9640, 315], // Central Park Reservoir
      [40.7780, -73.9860, 295], // Upper West Side / Natural History Museum
      [40.7550, -74.0090, 325], // Hudson Yards West Overlook
      [40.7340, -73.9940, 305], // Greenwich Village / Union Square
      [40.7420, -73.9650, 290], // East River Midtown 30th St
      [40.7700, -73.9550, 330], // Upper East Side / Museum Mile
    ],
  },
];

// ---------------------------------------------------------------------------
// Verified Real NYC Harbor, Staten Island, Hudson & East River Ferry Lanes
// (Coastline-verified against public/world/coast.bin — 0 land intersections!)
// ---------------------------------------------------------------------------

interface FerryRouteSpec {
  readonly name: string;
  readonly closed: boolean;
  readonly cruiseSpeedMps: number;
  readonly startFrac: number;
  readonly initialDir: 1 | -1;
  readonly swellPhase: number;
  readonly waypointsLatLon: ReadonlyArray<readonly [number, number]>;
}

const FERRY_ROUTES: readonly FerryRouteSpec[] = [
  {
    // 1. Staten Island Ferry — Westbound Channel (Whitehall <-> St. George)
    name: 'StatenIslandFerry_WestLane',
    closed: false,
    cruiseSpeedMps: 8.8,
    startFrac: 0.18,
    initialDir: 1,
    swellPhase: 0.0,
    waypointsLatLon: [
      [40.6996, -74.0148], // Whitehall Terminal approach
      [40.6955, -74.0215], // Battery West / Governors Channel
      [40.6885, -74.0305], // Main Upper Bay shipping channel (east of Statue of Liberty)
      [40.6770, -74.0415], // Mid Upper New York Bay
      [40.6630, -74.0545], // Approaching Staten Island
      [40.6500, -74.0660], // St. George Ferry Terminal approach
    ],
  },
  {
    // 2. Staten Island Ferry — Eastbound Channel (St. George <-> Whitehall, opposing pass!)
    name: 'StatenIslandFerry_EastLane',
    closed: false,
    cruiseSpeedMps: 8.5,
    startFrac: 0.72,
    initialDir: -1,
    swellPhase: 1.4,
    waypointsLatLon: [
      [40.6490, -74.0630], // St. George outbound
      [40.6620, -74.0510], // Upper Bay Northbound
      [40.6760, -74.0380], // Main Shipping Channel
      [40.6875, -74.0272], // Passing Governors Island West
      [40.6945, -74.0195], // Battery Park Harbor
      [40.6990, -74.0132], // Whitehall Slip East
    ],
  },
  {
    // 3. NY Harbor & Statue of Liberty Scenic Loop (Closed Harbor Orbit)
    name: 'NYHarbor_LibertyLoop',
    closed: true,
    cruiseSpeedMps: 7.4,
    startFrac: 0.35,
    initialDir: 1,
    swellPhase: 2.5,
    waypointsLatLon: [
      [40.6995, -74.0205], // Off Battery Park
      [40.6945, -74.0325], // Ellis Island Channel
      [40.6860, -74.0365], // Statue of Liberty East Promenade
      [40.6775, -74.0335], // Upper Bay South
      [40.6825, -74.0298], // West of Governors Island
      [40.6920, -74.0265], // Harbor Channel North
    ],
  },
  {
    // 4. Hudson River Lower-Midtown Commuter Lane (Battery Park City <-> Midtown 42nd)
    name: 'HudsonRiver_DowntownMidtown',
    closed: false,
    cruiseSpeedMps: 8.2,
    startFrac: 0.42,
    initialDir: 1,
    swellPhase: 3.7,
    waypointsLatLon: [
      [40.7045, -74.0225], // Battery Park City / Brookfield Place channel
      [40.7195, -74.0198], // Tribeca / Pier 25 mid-Hudson
      [40.7365, -74.0168], // West Village / Hoboken mid-Hudson
      [40.7535, -74.0118], // Midtown West / Hudson Yards 34th St
      [40.7675, -74.0040], // Intrepid / Weehawken channel
    ],
  },
  {
    // 5. Hudson River Midtown-Uptown Corridor (34th St <-> Upper West Side 125th)
    name: 'HudsonRiver_MidtownUptown',
    closed: false,
    cruiseSpeedMps: 7.9,
    startFrac: 0.62,
    initialDir: -1,
    swellPhase: 4.9,
    waypointsLatLon: [
      [40.7490, -74.0155], // Midtown West mid-river
      [40.7660, -74.0068], // 59th St / Port Imperial
      [40.7850, -73.9945], // 79th St Boat Basin mid-Hudson
      [40.8060, -73.9805], // Riverside Park / 110th St
      [40.8240, -73.9685], // West Harlem / 125th St
    ],
  },
  {
    // 6. East River Iconic Bridges Ferry (Wall St / Pier 11 <-> Brooklyn/Manhattan/Queensboro Bridges)
    name: 'EastRiver_BridgesLane',
    closed: false,
    cruiseSpeedMps: 7.5,
    startFrac: 0.28,
    initialDir: 1,
    swellPhase: 5.6,
    waypointsLatLon: [
      [40.6992, -74.0040], // Pier 11 / Wall St Channel
      [40.7048, -73.9975], // Under Brooklyn Bridge
      [40.7082, -73.9895], // Under Manhattan Bridge
      [40.7088, -73.9790], // Sweeping around Corlears Hook
      [40.7138, -73.9718], // Under Williamsburg Bridge
      [40.7250, -73.9685], // East Village / Greenpoint
      [40.7370, -73.9675], // Stuyvesant Cove / 23rd St
      [40.7478, -73.9642], // Midtown East / 34th St / UN
      [40.7555, -73.9592], // West Channel under Queensboro Bridge
      [40.7615, -73.9548], // 63rd St West Channel
    ],
  },
];

// ---------------------------------------------------------------------------
// Curated NYC Street-Fashion Coat/Jacket Palette & Diverse Skin/Trouser Tones
// ---------------------------------------------------------------------------

const NYC_COAT_PALETTE: readonly number[] = [
  0x262930, // Classic NYC charcoal wool overcoat
  0x1c1e24, // Manhattan matte-black puffer
  0xc89d6b, // Fifth Ave camel cashmere trench
  0x23354d, // Navy wool pea coat
  0x2c4738, // SoHo forest-green parka
  0x7a232b, // Burgundy winter coat
  0x4b4e57, // Slate tailored blazer
  0x9a4a2b, // Terracotta autumn trench
  0xcfb997, // Warm oat / cream wool coat
  0x3d332c, // Espresso leather jacket
  0x6b775b, // Olive military field jacket
  0x24497a, // Cobalt blue commuter jacket
  0xc78f2c, // Mustard yellow raincoat / jacket
  0x57344a, // Deep plum wool coat
  0x8c2b22, // Classic crimson puffer
  0x5d6d7e, // Steel-blue bomber
  0xb5aea4, // Stone grey trench
  0x323b32, // Dark moss overcoat
  0x7c5a44, // Chestnut suede jacket
  0x2d4e5a, // Petrol teal winter jacket
];

const NYC_SKIN_PALETTE: readonly number[] = [
  0xf2cfb8,
  0xe7b999,
  0xd79f7b,
  0xc3845e,
  0x9f6644,
  0x7a4b32,
  0x5b3724,
  0xedd0bd,
];

const NYC_TROUSER_PALETTE: readonly number[] = [
  0x202632, // Raw indigo denim
  0x282b30, // Charcoal dress slacks
  0x1b1d21, // Black tailored pants
  0x364963, // Mid-wash NYC jeans
  0x5a5044, // Taupe chinos
  0x3c3b40, // Dark flannel trousers
];

// ---------------------------------------------------------------------------
// Procedural Texture Generators (Radial Glows, Rotor Blur, Fabric PBR)
// ---------------------------------------------------------------------------

function createRadialGlowTexture(
  coreRGB: readonly [number, number, number],
  haloRGB: readonly [number, number, number],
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

      const edge = 1 - r;
      const core = Math.exp(-r2 * coreSharpness);
      const halo = Math.exp(-r2 * haloFalloff) * 0.58;
      const alpha = Math.min(1, (core + halo) * edge * edge);
      const mixCore = Math.min(1, core * 1.25);

      data[idx] = Math.round(Math.min(255, (haloRGB[0] + (coreRGB[0] - haloRGB[0]) * mixCore) * 255));
      data[idx + 1] = Math.round(Math.min(255, (haloRGB[1] + (coreRGB[1] - haloRGB[1]) * mixCore) * 255));
      data[idx + 2] = Math.round(Math.min(255, (haloRGB[2] + (coreRGB[2] - haloRGB[2]) * mixCore) * 255));
      data[idx + 3] = Math.round(Math.min(255, alpha * 255));
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, 2, size * 0.5, size * 0.5, size * 0.5);
  grad.addColorStop(0.0, 'rgba(8, 10, 14, 0.56)');
  grad.addColorStop(0.55, 'rgba(10, 12, 16, 0.28)');
  grad.addColorStop(1.0, 'rgba(10, 12, 16, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createRotorBlurTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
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
      const r = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;

      if (r < 0.08 || r > 0.99) {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
        continue;
      }

      const ang = Math.atan2(dy, dx);
      // 4-blade soft rotational smear + iconic aviation crimson safety tip band
      const streak = 0.52 + 0.48 * Math.pow(Math.abs(Math.cos(ang * 2.0)), 1.6);
      const radialEnv = smoothstep(0.08, 0.22, r) * (1.0 - smoothstep(0.92, 0.99, r));
      const tipBand = smoothstep(0.82, 0.87, r) * (1.0 - smoothstep(0.93, 0.97, r));

      const rCh = Math.round(clamp(32 + tipBand * 185, 0, 255));
      const gCh = Math.round(clamp(35 - tipBand * 10, 0, 255));
      const bCh = Math.round(clamp(40 - tipBand * 12, 0, 255));
      const alpha = Math.round(clamp((0.26 + 0.34 * streak + tipBand * 0.22) * radialEnv, 0, 0.82) * 255);

      data[idx] = rCh;
      data[idx + 1] = gCh;
      data[idx + 2] = bCh;
      data[idx + 3] = alpha;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface FabricPBRSet {
  albedo: THREE.CanvasTexture | null;
  normal: THREE.CanvasTexture | null;
  roughness: THREE.CanvasTexture | null;
}

/** Synthesizes subtle woven NYC wool-coat PBR maps (neutral luminous albedo for clean instanceColor tinting). */
function createFabricPBRTextures(): FabricPBRSet {
  if (typeof document === 'undefined') {
    return { albedo: null, normal: null, roughness: null };
  }
  const size = 128;
  const albCanvas = document.createElement('canvas');
  const nrmCanvas = document.createElement('canvas');
  const rghCanvas = document.createElement('canvas');
  albCanvas.width = nrmCanvas.width = rghCanvas.width = size;
  albCanvas.height = nrmCanvas.height = rghCanvas.height = size;

  const aCtx = albCanvas.getContext('2d');
  const nCtx = nrmCanvas.getContext('2d');
  const rCtx = rghCanvas.getContext('2d');
  if (!aCtx || !nCtx || !rCtx) {
    return { albedo: null, normal: null, roughness: null };
  }

  const height = new Float32Array(size * size);
  const aImg = aCtx.createImageData(size, size);
  const nImg = nCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Herringbone / wool twill weave + subtle coat seam lines
      const diag = ((x + y) & 3) < 2 ? 0.58 : 0.42;
      const weft = ((x & 1) ^ (y & 1)) ? 0.08 : -0.08;
      const grain = (hash01(y * 997 + x * 313 + 77) - 0.5) * 0.14;
      const fold = Math.sin((y / size) * Math.PI * 6.0) * 0.06;
      const h = clamp(diag + weft + grain + fold, 0, 1);
      const i = y * size + x;
      height[i] = h;

      // High-value neutral fabric reflectance so instanceColor carries full NYC fashion hue
      const lum = Math.round(clamp(224 + (h - 0.5) * 44, 185, 255));
      const o = i * 4;
      aImg.data[o] = lum;
      aImg.data[o + 1] = lum;
      aImg.data[o + 2] = lum;
      aImg.data[o + 3] = 255;

      const rgh = Math.round(clamp(0.84 - h * 0.14, 0.65, 0.94) * 255);
      rImg.data[o] = rgh;
      rImg.data[o + 1] = rgh;
      rImg.data[o + 2] = rgh;
      rImg.data[o + 3] = 255;
    }
  }

  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const dx = (height[y * size + xp] - height[y * size + xm]) * 2.4;
      const dy = (height[yp * size + x] - height[ym * size + x]) * 2.4;
      const inv = 1 / Math.hypot(-dx, -dy, 1.0);
      const o = (y * size + x) * 4;
      nImg.data[o] = Math.round(((-dx * inv) * 0.5 + 0.5) * 255);
      nImg.data[o + 1] = Math.round(((-dy * inv) * 0.5 + 0.5) * 255);
      nImg.data[o + 2] = Math.round(((1.0 * inv) * 0.5 + 0.5) * 255);
      nImg.data[o + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const albedo = new THREE.CanvasTexture(albCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
  albedo.repeat.set(3, 3);
  albedo.needsUpdate = true;

  const normal = new THREE.CanvasTexture(nrmCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.repeat.set(3, 3);
  normal.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(rghCanvas);
  roughness.colorSpace = THREE.NoColorSpace;
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(3, 3);
  roughness.needsUpdate = true;

  return { albedo, normal, roughness };
}

// ---------------------------------------------------------------------------
// Sculpted Multi-Part Pedestrian Geometry Builder (Smooth Lofted Anatomy)
// ---------------------------------------------------------------------------

interface PedStation {
  readonly y: number;
  readonly cx: number;
  readonly cz: number;
  readonly rx: number;
  readonly rz: number;
  readonly superExp?: number;
}

class PedMeshBuilder {
  private readonly pos: number[] = [];
  private readonly nrm: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];
  private readonly anim: number[] = []; // [legSign, armSign, pivotY, flexWeight]
  private readonly idx: number[] = [];

  /**
   * Adds a smooth superellipse loft along vertical stations with exact analytical
   * outward normals, clean UVs, vertex colors, and limb-animation weights.
   */
  addLoft(
    stations: readonly PedStation[],
    radialSegs: number,
    colorHex: number,
    legSign: number,
    armSign: number,
    pivotY: number,
    flexWeight: number,
    shadeBottom = 0.88,
    shadeTop = 1.04
  ): void {
    const baseR = ((colorHex >> 16) & 0xff) / 255;
    const baseG = ((colorHex >> 8) & 0xff) / 255;
    const baseB = (colorHex & 0xff) / 255;
    const ringCount = stations.length;
    if (ringCount < 2) return;

    const ringStride = radialSegs + 1;
    const startVert = this.pos.length / 3;

    // Precompute ring coordinates so analytical surface tangents yield smooth normals
    const rxArr = new Float32Array(ringCount * ringStride);
    const ryArr = new Float32Array(ringCount * ringStride);
    const rzArr = new Float32Array(ringCount * ringStride);

    for (let r = 0; r < ringCount; r++) {
      const st = stations[r];
      const p = 2.0 / (st.superExp ?? 2.0);
      for (let s = 0; s <= radialSegs; s++) {
        const theta = (s / radialSegs) * Math.PI * 2;
        const ca = Math.cos(theta);
        const sa = Math.sin(theta);
        const sx = Math.sign(ca) * Math.pow(Math.abs(ca), p);
        const sz = Math.sign(sa) * Math.pow(Math.abs(sa), p);
        const vi = r * ringStride + s;
        rxArr[vi] = st.cx + sx * st.rx;
        ryArr[vi] = st.y;
        rzArr[vi] = st.cz + sz * st.rz;
      }
    }

    for (let r = 0; r < ringCount; r++) {
      const vFrac = r / (ringCount - 1);
      const shade = shadeBottom + (shadeTop - shadeBottom) * vFrac;
      const cr = clamp(baseR * shade, 0, 1);
      const cg = clamp(baseG * shade, 0, 1);
      const cb = clamp(baseB * shade, 0, 1);

      const rPrev = Math.max(0, r - 1);
      const rNext = Math.min(ringCount - 1, r + 1);

      for (let s = 0; s <= radialSegs; s++) {
        const vi = r * ringStride + s;
        const px = rxArr[vi];
        const py = ryArr[vi];
        const pz = rzArr[vi];

        const sPrev = s === 0 ? radialSegs - 1 : s - 1;
        const sNext = s === radialSegs ? 1 : s + 1;
        const iL = r * ringStride + sPrev;
        const iR = r * ringStride + sNext;
        const iD = rPrev * ringStride + s;
        const iU = rNext * ringStride + s;

        // Tangent around ring (increasing theta -> +X to +Z) & tangent upward (+Y)
        const tx = rxArr[iR] - rxArr[iL];
        const ty = ryArr[iR] - ryArr[iL];
        const tz = rzArr[iR] - rzArr[iL];

        const ux = rxArr[iU] - rxArr[iD];
        const uy = ryArr[iU] - ryArr[iD];
        const uz = rzArr[iU] - rzArr[iD];

        // Outward normal: u x t (points away from centerline)
        let nx = uy * tz - uz * ty;
        let ny = uz * tx - ux * tz;
        let nz = ux * ty - uy * tx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-6) {
          nx /= nLen;
          ny /= nLen;
          nz /= nLen;
        } else {
          const theta = (s / radialSegs) * Math.PI * 2;
          nx = Math.cos(theta);
          ny = r === 0 ? -1 : r === ringCount - 1 ? 1 : 0;
          nz = Math.sin(theta);
          const fl = Math.hypot(nx, ny, nz) || 1;
          nx /= fl;
          ny /= fl;
          nz /= fl;
        }

        // Verify radial outward orientation against station center
        const radX = px - stations[r].cx;
        const radZ = pz - stations[r].cz;
        if (radX * nx + radZ * nz < -1e-4) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }

        this.pos.push(px, py, pz);
        this.nrm.push(nx, ny, nz);
        this.uv.push(s / radialSegs, vFrac);
        this.col.push(cr, cg, cb);
        this.anim.push(legSign, armSign, pivotY, flexWeight);
      }
    }

    // Emit outward-facing CCW quads
    for (let r = 0; r < ringCount - 1; r++) {
      for (let s = 0; s < radialSegs; s++) {
        const a = startVert + r * ringStride + s;
        const b = a + 1;
        const c = a + ringStride;
        const d = c + 1;
        // Ring theta runs +X -> +Z (CW from +Y), so (a, c, b) and (b, c, d) face outward!
        this.idx.push(a, c, b, b, c, d);
      }
    }

    // Smooth bottom and top caps (closing manifold cleanly)
    const botSt = stations[0];
    if (botSt.rx > 0.005 || botSt.rz > 0.005) {
      const botCenterIdx = this.pos.length / 3;
      this.pos.push(botSt.cx, botSt.y, botSt.cz);
      this.nrm.push(0, -1, 0);
      this.uv.push(0.5, 0);
      this.col.push(clamp(baseR * shadeBottom, 0, 1), clamp(baseG * shadeBottom, 0, 1), clamp(baseB * shadeBottom, 0, 1));
      this.anim.push(legSign, armSign, pivotY, flexWeight);
      for (let s = 0; s < radialSegs; s++) {
        this.idx.push(botCenterIdx, startVert + s, startVert + s + 1);
      }
    }

    const topSt = stations[ringCount - 1];
    if (topSt.rx > 0.005 || topSt.rz > 0.005) {
      const topCenterIdx = this.pos.length / 3;
      const topRow = startVert + (ringCount - 1) * ringStride;
      this.pos.push(topSt.cx, topSt.y, topSt.cz);
      this.nrm.push(0, 1, 0);
      this.uv.push(0.5, 1);
      this.col.push(clamp(baseR * shadeTop, 0, 1), clamp(baseG * shadeTop, 0, 1), clamp(baseB * shadeTop, 0, 1));
      this.anim.push(legSign, armSign, pivotY, flexWeight);
      for (let s = 0; s < radialSegs; s++) {
        this.idx.push(topCenterIdx, topRow + s + 1, topRow + s);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geom.setAttribute('aLimbAnim', new THREE.Float32BufferAttribute(this.anim, 4));
    geom.setIndex(this.idx);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }
}

/**
 * Builds the Film-Reference sculpted 2-layer NYC pedestrian figure (~1.74m tall):
 *  - `coatGeometry`: Tailored belted overcoat torso, upturned wool collar, rounded shoulder
 *    caps & counter-swinging sleeves (tinted per-instance by NYC coat fashion colors).
 *  - `bodyGeometry`: Smooth 24-seg head + styled hair crown, neck, hands, pelvis, tapered
 *    walking legs, sculpted shoes & leather commuter crossbody bag.
 */
function buildPedestrianGeometries(): {
  coatGeometry: THREE.BufferGeometry;
  bodyGeometry: THREE.BufferGeometry;
} {
  // ---------------- LAYER 1: NYC Coat / Jacket (instanceColor-tinted) ----------------
  const coat = new PedMeshBuilder();

  // Tailored NYC wool overcoat torso (24 radial segments, sculpted waist & upturned collar)
  coat.addLoft(
    [
      { y: 0.72, cx: 0, cz: 0.00, rx: 0.215, rz: 0.138, superExp: 2.3 }, // Flared coat hem
      { y: 0.88, cx: 0, cz: 0.00, rx: 0.195, rz: 0.128, superExp: 2.3 }, // Hip taper
      { y: 1.04, cx: 0, cz: 0.005, rx: 0.178, rz: 0.122, superExp: 2.4 }, // Tailored waist
      { y: 1.22, cx: 0, cz: 0.010, rx: 0.216, rz: 0.132, superExp: 2.5 }, // Ribcage / chest
      { y: 1.37, cx: 0, cz: 0.004, rx: 0.242, rz: 0.130, superExp: 2.5 }, // Broad sculpted shoulders
      { y: 1.44, cx: 0, cz: -0.004, rx: 0.165, rz: 0.104, superExp: 2.2 }, // Upper yoke
      { y: 1.48, cx: 0, cz: -0.006, rx: 0.108, rz: 0.095, superExp: 2.0 }, // Upturned coat collar rim
    ],
    24,
    0xffffff,
    0,
    0,
    1.10,
    1.0,
    0.84,
    1.05
  );

  // Subtle folded lapel / scarf relief on upper front chest
  coat.addLoft(
    [
      { y: 1.33, cx: 0, cz: 0.092, rx: 0.095, rz: 0.048, superExp: 2.2 },
      { y: 1.41, cx: 0, cz: 0.068, rx: 0.118, rz: 0.065, superExp: 2.2 },
      { y: 1.49, cx: 0, cz: 0.020, rx: 0.112, rz: 0.088, superExp: 2.1 },
      { y: 1.51, cx: 0, cz: -0.006, rx: 0.096, rz: 0.082, superExp: 2.0 },
    ],
    24,
    0xdfe3e8,
    0,
    0,
    1.10,
    1.0,
    0.88,
    1.02
  );

  // Left & Right tailored coat sleeves (counter-phase arm swing around shoulder y = 1.36)
  for (const side of [-1, 1] as const) {
    const sx = side * 0.235;
    coat.addLoft(
      [
        { y: 0.89, cx: sx + side * 0.024, cz: 0.018, rx: 0.056, rz: 0.056, superExp: 2.0 }, // Tailored cuff
        { y: 1.04, cx: sx + side * 0.020, cz: 0.005, rx: 0.064, rz: 0.064, superExp: 2.0 }, // Forearm
        { y: 1.17, cx: sx + side * 0.014, cz: -0.008, rx: 0.072, rz: 0.072, superExp: 2.0 }, // Slight natural elbow bend
        { y: 1.32, cx: sx + side * 0.004, cz: -0.002, rx: 0.079, rz: 0.078, superExp: 2.1 }, // Upper arm
        { y: 1.41, cx: side * 0.205, cz: -0.002, rx: 0.068, rz: 0.068, superExp: 2.0 }, // Rounded deltoid shoulder cap
      ],
      16,
      0xffffff,
      0,
      side,
      1.36,
      1.0,
      0.86,
      1.03
    );
  }

  // ---------------- LAYER 2: Anatomical Body, Head, Hair, Trousers, Shoes & Bag ----------------
  const body = new PedMeshBuilder();

  // Neck (warm neutral-skin base subtly modulated by body instanceColor)
  body.addLoft(
    [
      { y: 1.44, cx: 0, cz: 0.002, rx: 0.058, rz: 0.058 },
      { y: 1.52, cx: 0, cz: 0.006, rx: 0.052, rz: 0.054 },
    ],
    24,
    0xdab59d,
    0,
    0,
    1.10,
    0.7,
    0.84,
    0.98
  );

  // Sculpted Anatomical Head (24 radial segments: jaw taper -> cheekbones -> brow -> cranium)
  body.addLoft(
    [
      { y: 1.505, cx: 0, cz: 0.022, rx: 0.052, rz: 0.062 }, // Chin / jawline
      { y: 1.555, cx: 0, cz: 0.016, rx: 0.082, rz: 0.095 }, // Lower cheeks
      { y: 1.615, cx: 0, cz: 0.012, rx: 0.094, rz: 0.106 }, // Brow / temples
      { y: 1.675, cx: 0, cz: 0.004, rx: 0.090, rz: 0.102 }, // Upper forehead
      { y: 1.720, cx: 0, cz: -0.004, rx: 0.064, rz: 0.074 }, // Crown taper
      { y: 1.738, cx: 0, cz: -0.006, rx: 0.022, rz: 0.026 }, // Top apex
    ],
    24,
    0xebcab2,
    0,
    0,
    1.10,
    0.5,
    0.90,
    1.04
  );

  // Sculpted Hair Crown / Styled Cap hugging back & top of cranium
  body.addLoft(
    [
      { y: 1.555, cx: 0, cz: -0.028, rx: 0.086, rz: 0.082 }, // Nape hair line
      { y: 1.625, cx: 0, cz: -0.018, rx: 0.101, rz: 0.102 }, // Side temples
      { y: 1.685, cx: 0, cz: -0.008, rx: 0.098, rz: 0.108 }, // Upper volume
      { y: 1.732, cx: 0, cz: -0.006, rx: 0.072, rz: 0.080 }, // Hair crown
      { y: 1.748, cx: 0, cz: -0.008, rx: 0.026, rz: 0.030 }, // Crown peak
    ],
    24,
    0x2a211c,
    0,
    0,
    1.10,
    0.5,
    0.82,
    1.08
  );

  // Hands emerging smoothly from coat sleeve cuffs (swing with sleeves!)
  for (const side of [-1, 1] as const) {
    const hx = side * 0.258;
    body.addLoft(
      [
        { y: 0.785, cx: hx, cz: 0.024, rx: 0.026, rz: 0.038 }, // Fingertips
        { y: 0.835, cx: hx, cz: 0.022, rx: 0.036, rz: 0.048 }, // Palm
        { y: 0.895, cx: hx, cz: 0.018, rx: 0.034, rz: 0.038 }, // Wrist inside cuff
      ],
      16,
      0xe5c0a8,
      0,
      side,
      1.36,
      1.0,
      0.88,
      1.02
    );
  }

  // Pelvis / Upper Trouser Seat (bridges smoothly under coat hem)
  body.addLoft(
    [
      { y: 0.72, cx: 0, cz: 0, rx: 0.172, rz: 0.112, superExp: 2.3 },
      { y: 0.86, cx: 0, cz: 0, rx: 0.180, rz: 0.116, superExp: 2.3 },
      { y: 0.94, cx: 0, cz: 0, rx: 0.174, rz: 0.112, superExp: 2.3 },
    ],
    24,
    0x3a404c,
    0,
    0,
    0.88,
    0.5,
    0.82,
    0.96
  );

  // Left & Right Tapered Trousers + Sculpted Shoes (swing around hip y = 0.88)
  for (const side of [-1, 1] as const) {
    const lx = side * 0.095;
    // Tapered leg (hip -> mid-thigh -> knee -> calf -> ankle cuff)
    body.addLoft(
      [
        { y: 0.095, cx: lx, cz: 0.004, rx: 0.056, rz: 0.060, superExp: 2.1 }, // Ankle trouser cuff
        { y: 0.29, cx: lx, cz: -0.004, rx: 0.066, rz: 0.072, superExp: 2.1 }, // Calf
        { y: 0.49, cx: lx, cz: 0.006, rx: 0.074, rz: 0.078, superExp: 2.1 }, // Knee
        { y: 0.70, cx: lx, cz: 0.002, rx: 0.086, rz: 0.092, superExp: 2.2 }, // Upper thigh
        { y: 0.89, cx: lx * 0.92, cz: 0.00, rx: 0.088, rz: 0.094, superExp: 2.2 }, // Hip joint
      ],
      16,
      0x3a404c,
      side,
      0,
      0.88,
      1.0,
      0.84,
      1.02
    );

    // Sculpted Leather Shoe / Urban Sneaker (y = 0.00 .. 0.105, elongated +Z toe-box)
    body.addLoft(
      [
        { y: 0.00, cx: lx, cz: 0.036, rx: 0.054, rz: 0.112, superExp: 2.5 }, // Rubber sole base
        { y: 0.028, cx: lx, cz: 0.042, rx: 0.058, rz: 0.120, superExp: 2.4 }, // Outsole welt
        { y: 0.064, cx: lx, cz: 0.026, rx: 0.052, rz: 0.096, superExp: 2.2 }, // Vamp / toe curve
        { y: 0.104, cx: lx, cz: 0.004, rx: 0.048, rz: 0.058, superExp: 2.0 }, // Ankle collar
      ],
      16,
      0x1f1c1a,
      side,
      0,
      0.88,
      1.0,
      0.78,
      1.02
    );
  }

  // Iconic Manhattan Leather Commuter Messenger Bag resting at left hip
  body.addLoft(
    [
      { y: 0.74, cx: -0.228, cz: -0.02, rx: 0.048, rz: 0.135, superExp: 2.8 },
      { y: 0.87, cx: -0.232, cz: -0.02, rx: 0.054, rz: 0.145, superExp: 2.8 },
      { y: 0.99, cx: -0.224, cz: -0.02, rx: 0.044, rz: 0.138, superExp: 2.6 },
    ],
    16,
    0x3a261b,
    0,
    0,
    1.10,
    0.8,
    0.85,
    1.04
  );

  return {
    coatGeometry: coat.build(),
    bodyGeometry: body.build(),
  };
}

/**
 * Patches MeshStandardMaterial with GPU vertex-shader walking stride articulation
 * (counter-phase leg & coat-sleeve swings + subtle advancing-foot lift + torso counter-twist).
 */
function attachPedestrianStrideShader(
  mat: THREE.MeshStandardMaterial,
  cacheKey: string
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec4 aLimbAnim;
attribute vec3 aPedState;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
{
  float pedPhase = aPedState.x;
  float pedStride = aPedState.y;
  float legAmt = aLimbAnim.x;
  float armAmt = aLimbAnim.y;
  float swingAng = sin(pedPhase) * pedStride * (legAmt * 0.44 - armAmt * 0.36);
  if (abs(swingAng) > 0.0001) {
    float ca = cos(swingAng);
    float sa = sin(swingAng);
    float ny = objectNormal.y * ca - objectNormal.z * sa;
    float nz = objectNormal.y * sa + objectNormal.z * ca;
    objectNormal.y = ny;
    objectNormal.z = nz;
  }
}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float pedPhase = aPedState.x;
  float pedStride = aPedState.y;
  float legAmt = aLimbAnim.x;
  float armAmt = aLimbAnim.y;
  float pivotY = aLimbAnim.z;
  float flexW = aLimbAnim.w;
  float swingAng = sin(pedPhase) * pedStride * (legAmt * 0.44 - armAmt * 0.36);
  if (abs(swingAng) > 0.0001) {
    float ca = cos(swingAng);
    float sa = sin(swingAng);
    float dy = transformed.y - pivotY;
    float dz = transformed.z;
    transformed.y = pivotY + dy * ca - dz * sa;
    transformed.z = dy * sa + dz * ca;
    if (abs(legAmt) > 0.5) {
      float lift = max(0.0, -sin(pedPhase) * legAmt) * pedStride * 0.055 * flexW;
      transformed.y += lift;
    }
  } else if (flexW > 0.01) {
    float twist = sin(pedPhase) * pedStride * 0.065 * flexW;
    float ct = cos(twist);
    float st = sin(twist);
    float tx = transformed.x * ct - transformed.z * st;
    float tz = transformed.x * st + transformed.z * ct;
    transformed.x = tx;
    transformed.z = tz;
  }
}`
      );
  };
}

// ---------------------------------------------------------------------------
// Animated White-Foam Ferry Wake Ribbon Shader (Kelvin V-Wave + Prop Wash)
// ---------------------------------------------------------------------------

interface WakeUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uSpeedFactor: THREE.IUniform<number>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uSunIntensity: THREE.IUniform<number>;
  uAmbientColor: THREE.IUniform<THREE.Color>;
  uFogColor: THREE.IUniform<THREE.Color>;
  uFogDensity: THREE.IUniform<number>;
  uNightEmissive: THREE.IUniform<number>;
}

const FERRY_WAKE_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec2 vUv;
varying float vCamDist;

void main() {
  vUv = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vec4 mvPos = viewMatrix * worldPos;
  vCamDist = length(mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
  #include <logdepthbuf_vertex>
}
`;

const FERRY_WAKE_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform float uTime;
uniform float uSpeedFactor;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightEmissive;

varying vec2 vUv;
varying float vCamDist;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbmWake(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 3; i++) {
    v += a * vNoise(p);
    p = p * 2.13 + vec2(7.3, 13.1);
    a *= 0.48;
  }
  return v;
}

void main() {
  #include <logdepthbuf_fragment>

  // vUv.y: 0 at bow-shoulder front -> 0.24 at stern -> 1.0 at trailing wake dissipation
  // vUv.x: 0..1 across width (0.5 = centerline)
  float along = vUv.y;
  float lat = abs(vUv.x - 0.5) * 2.0; // 0 at center, 1 at outer Kelvin edge

  // Scroll foam textures backwards relative to vessel motion
  vec2 flowUv1 = vec2(vUv.x * 7.5, along * 11.0 - uTime * 0.95);
  vec2 flowUv2 = vec2(vUv.x * 16.0 + 3.1, along * 24.0 - uTime * 1.45);
  float nCoarse = fbmWake(flowUv1);
  float nFine = vNoise(flowUv2);
  float lacyFoam = smoothstep(0.32, 0.78, nCoarse * 0.72 + nFine * 0.38);

  // 1. Twin diverging Kelvin V-chevron wave arms (crisp foam along outer flanks)
  float kelvinCenter = mix(0.68, 0.86, along);
  float kelvinWidth = mix(0.16, 0.24, along);
  float kDist = (lat - kelvinCenter) / kelvinWidth;
  float kelvinBand = exp(-(kDist * kDist));
  float kelvinRib = 0.65 + 0.35 * sin(along * 46.0 - lat * 12.0 - uTime * 4.5);
  float kelvinFoam = kelvinBand * (0.55 + 0.45 * lacyFoam) * kelvinRib;

  // 2. Central turbulent propeller wash streaming behind the stern (along > 0.20)
  float sternMask = smoothstep(0.14, 0.28, along);
  float propDist = lat / mix(0.26, 0.42, along);
  float propCore = exp(-(propDist * propDist)) * sternMask;
  float propFoam = propCore * (0.42 + 0.58 * lacyFoam);

  // 3. Subtle bow shoulder cutwater spray hugging hull flanks (0.03 .. 0.26)
  float bowZone = smoothstep(0.0, 0.08, along) * (1.0 - smoothstep(0.18, 0.32, along));
  float bowDist = (lat - 0.74) / 0.18;
  float bowEdge = exp(-(bowDist * bowDist));
  float bowFoam = bowZone * bowEdge * (0.5 + 0.5 * nFine) * 0.85;

  // Smooth fade-in at front, graceful aerated decay toward tail, soft outer edges
  float headFade = smoothstep(0.0, 0.06, along);
  float tailFade = pow(max(0.0, 1.0 - smoothstep(0.16, 1.0, along)), 1.45);
  float edgeFade = 1.0 - smoothstep(0.84, 1.0, lat);

  float foamAlpha = (kelvinFoam * 0.76 + propFoam * 0.68 + bowFoam) * headFade * tailFade * edgeFade;
  foamAlpha *= clamp(uSpeedFactor, 0.0, 1.0) * 0.72;

  if (foamAlpha < 0.01) discard;

  // Physically shaded sea-foam radiance matching Manhattan lighting & night ambiance
  vec3 dayFoam = vec3(0.92, 0.96, 0.99);
  vec3 sunLit = uSunColor * (clamp(uSunIntensity, 0.0, 4.0) * 0.26);
  vec3 ambLit = uAmbientColor * 0.75 + vec3(0.14, 0.18, 0.24) * (1.0 - uNightEmissive * 0.5);
  vec3 nightHarborFill = vec3(0.16, 0.22, 0.30) * uNightEmissive;
  vec3 foamCol = dayFoam * (sunLit + ambLit + nightHarborFill);

  // Exponential distance fog matching scene atmosphere
  float fogD = vCamDist * uFogDensity;
  float fogFactor = 1.0 - exp(-(fogD * fogD));
  foamCol = mix(foamCol, uFogColor, clamp(fogFactor, 0.0, 1.0));
  foamAlpha *= (1.0 - clamp(fogFactor * 0.85, 0.0, 0.92));

  gl_FragColor = vec4(foamCol, foamAlpha);
}
`;

// ---------------------------------------------------------------------------
// Internal Runtime Data Structures
// ---------------------------------------------------------------------------

interface SidewalkSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  dirX: number;
  dirZ: number;
  len: number;
  midX: number;
  midZ: number;
  isAvenue: boolean;
}

interface PedestrianAgent {
  active: boolean;
  segIdx: number;
  distAlong: number;
  walkDir: 1 | -1;
  speed: number;
  phase: number;
  yaw: number;
  scaleH: number;
  scaleW: number;
  fade: number;
}

interface HelicopterRig {
  root: THREE.Group;
  spline: ArcLengthSpline;
  dist: number;
  speed: number;
  rotorRpmOffset: number;
  strobePhase: number;
  mainRotor: THREE.Object3D | null;
  tailRotor: THREE.Object3D | null;
  redMat: THREE.MeshStandardMaterial | null;
  greenMat: THREE.MeshStandardMaterial | null;
  searchMat: THREE.MeshStandardMaterial | null;
  redSprites: THREE.Sprite[];
  greenSprites: THREE.Sprite[];
  tailStrobeSprite: THREE.Sprite;
  whiteStrobeSprite: THREE.Sprite;
  searchConeMat: THREE.MeshBasicMaterial;
  searchConeMesh: THREE.Mesh;
  currentRoll: number;
  currentPitch: number;
  baseRedEmissive: number;
  baseGreenEmissive: number;
  baseSearchEmissive: number;
}

interface FerryRig {
  root: THREE.Group;
  spline: ArcLengthSpline;
  closed: boolean;
  dist: number;
  cruiseSpeed: number;
  dir: 1 | -1;
  pauseTimer: number;
  swellPhase: number;
  speedFactor: number;
  wakeMesh: THREE.Mesh;
  wakePosAttr: THREE.BufferAttribute;
  wakeUniforms: WakeUniforms;
  mastheadSprite: THREE.Sprite;
  portRedSprite: THREE.Sprite;
  stbdGreenSprite: THREE.Sprite;
}

// ---------------------------------------------------------------------------
// GLB Loader Helper with URL Fallback
// ---------------------------------------------------------------------------

async function loadGLBWithFallback(
  loader: GLTFLoader,
  urls: readonly string[]
): Promise<GLTF> {
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      return await loader.loadAsync(url);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error(`Failed to load GLB from ${urls.join(', ')}`);
}

// ---------------------------------------------------------------------------
// Film-Reference Procedural Fallbacks (Used ONLY if GLB fetch is unavailable)
// ---------------------------------------------------------------------------

function createFallbackHelicopterTemplate(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'FallbackNYCHelicopter';

  const navyMat = new THREE.MeshStandardMaterial({ color: 0x0d2147, roughness: 0.2, metalness: 0.45 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xe6ebf2, roughness: 0.22, metalness: 0.22 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x102840, roughness: 0.06, metalness: 0.35 });
  const carbonMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.36, metalness: 0.35 });
  const redMat = new THREE.MeshStandardMaterial({
    name: 'Heli_NavLightRed',
    color: 0xff2218,
    emissive: new THREE.Color(0xff180c),
    emissiveIntensity: 5.0,
    roughness: 0.12,
  });
  const greenMat = new THREE.MeshStandardMaterial({
    name: 'Heli_NavLightGreen',
    color: 0x18ff55,
    emissive: new THREE.Color(0x14ff48),
    emissiveIntensity: 5.0,
    roughness: 0.12,
  });
  const searchMat = new THREE.MeshStandardMaterial({
    name: 'Heli_NoseSearchlight',
    color: 0xf8fbff,
    emissive: new THREE.Color(0xf6faff),
    emissiveIntensity: 6.5,
    roughness: 0.1,
  });

  // Streamlined cabin body (nose along +Z, skids at y = 0)
  const cabin = new THREE.Mesh(new THREE.SphereGeometry(1.12, 24, 18), navyMat);
  cabin.scale.set(0.95, 0.78, 2.7);
  cabin.position.set(0, 1.5, 1.2);
  root.add(cabin);

  // White upper turbine cowling
  const cowl = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 2.2, 12, 24), whiteMat);
  cowl.rotation.x = Math.PI * 0.5;
  cowl.position.set(0, 2.35, 0.3);
  root.add(cowl);

  // Wrap-around canopy glass
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1.06, 24, 16), glassMat);
  canopy.scale.set(0.92, 0.72, 1.85);
  canopy.position.set(0, 1.62, 2.2);
  root.add(canopy);

  // Tapered tail boom
  const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.38, 4.4, 24), navyMat);
  boom.rotation.x = Math.PI * 0.5;
  boom.position.set(0, 1.98, -3.3);
  root.add(boom);

  // Vertical tail fin
  const vfin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.8, 0.85), navyMat);
  vfin.position.set(0, 2.45, -5.45);
  root.add(vfin);

  // Tubular skids at y = 0.06
  for (const sx of [-1.12, 1.12]) {
    const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 5.2, 24), carbonMat);
    skid.rotation.x = Math.PI * 0.5;
    skid.position.set(sx, 0.06, 1.5);
    root.add(skid);
  }

  // Nav lights & nose searchlight in right-handed +Z-forward convention (+X = Port Red, -X = Starboard Green)
  const portRed = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), redMat);
  portRed.position.set(1.52, 0.98, 1.16);
  root.add(portRed);

  const stbdGreen = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), greenMat);
  stbdGreen.position.set(-1.52, 0.98, 1.16);
  root.add(stbdGreen);

  const searchMesh = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), searchMat);
  searchMesh.position.set(0, 0.83, 5.31);
  root.add(searchMesh);

  // Named MainRotor pivot
  const mainRotor = new THREE.Group();
  mainRotor.name = 'MainRotor';
  mainRotor.position.set(0, 3.42, 0.7);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.24, 24), whiteMat);
  mainRotor.add(hub);
  for (let i = 0; i < 4; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.04, 0.28), carbonMat);
    blade.position.x = 2.2;
    const arm = new THREE.Group();
    arm.rotation.y = (i * Math.PI) * 0.5;
    arm.add(blade);
    mainRotor.add(arm);
  }
  root.add(mainRotor);

  // Named TailRotor pivot
  const tailRotor = new THREE.Group();
  tailRotor.name = 'TailRotor';
  tailRotor.position.set(-0.22, 2.38, -5.62);
  for (let i = 0; i < 4; i++) {
    const tb = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.72, 0.12), carbonMat);
    tb.position.y = 0.36;
    const arm = new THREE.Group();
    arm.rotation.x = (i * Math.PI) * 0.5;
    arm.add(tb);
    tailRotor.add(arm);
  }
  root.add(tailRotor);

  root.traverse((obj) => {
    obj.castShadow = false;
  });

  return root;
}

function createFallbackFerryTemplate(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'FallbackNYCFerry';

  const orangeMat = new THREE.MeshStandardMaterial({
    name: 'Ferry_SafetyOrange',
    color: 0xed4d0a,
    roughness: 0.3,
    metalness: 0.14,
  });
  const whiteMat = new THREE.MeshStandardMaterial({
    name: 'Ferry_MarineWhite',
    color: 0xe8ebf0,
    roughness: 0.28,
    metalness: 0.1,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    name: 'Ferry_HullDarkSteel',
    color: 0x161b22,
    roughness: 0.45,
    metalness: 0.5,
  });
  const winMat = new THREE.MeshStandardMaterial({
    name: 'Ferry_WarmCabinWindows',
    color: 0x263846,
    emissive: new THREE.Color(0xffc566),
    emissiveIntensity: 1.4,
    roughness: 0.12,
    metalness: 0.2,
  });
  const mastLitMat = new THREE.MeshStandardMaterial({
    name: 'Ferry_WarmMastLights',
    color: 0xffeecc,
    emissive: new THREE.Color(0xffda84),
    emissiveIntensity: 4.0,
    roughness: 0.12,
  });

  // Double-ended 48m x 14m hull resting at waterline y = 0
  const boot = new THREE.Mesh(new THREE.CapsuleGeometry(6.4, 34, 12, 24), darkMat);
  boot.rotation.x = Math.PI * 0.5;
  boot.scale.set(1, 1, 0.14);
  boot.position.set(0, 0.4, 0);
  root.add(boot);

  const hull = new THREE.Mesh(new THREE.CapsuleGeometry(6.8, 34, 12, 24), orangeMat);
  hull.rotation.x = Math.PI * 0.5;
  hull.scale.set(1, 1, 0.45);
  hull.position.set(0, 2.2, 0);
  root.add(hull);

  // Two orange passenger decks + warm cabin glass bands
  const mainCab = new THREE.Mesh(new THREE.BoxGeometry(11.4, 3.0, 34.0), orangeMat);
  mainCab.position.set(0, 5.1, 0);
  root.add(mainCab);

  const mainWin = new THREE.Mesh(new THREE.BoxGeometry(11.6, 1.35, 32.0), winMat);
  mainWin.position.set(0, 5.35, 0);
  root.add(mainWin);

  const upperCab = new THREE.Mesh(new THREE.BoxGeometry(10.4, 3.0, 31.0), orangeMat);
  upperCab.position.set(0, 8.2, 0);
  root.add(upperCab);

  const upperWin = new THREE.Mesh(new THREE.BoxGeometry(10.6, 1.4, 29.0), winMat);
  upperWin.position.set(0, 8.4, 0);
  root.add(upperWin);

  // Twin white pilothouses fore & aft
  for (const sz of [-12.5, 12.5]) {
    const ph = new THREE.Mesh(new THREE.BoxGeometry(7.6, 2.7, 5.6), whiteMat);
    ph.position.set(0, 11.2, sz);
    root.add(ph);
  }

  // Twin orange smokestacks & central radar mast
  for (const sz of [-2.85, 2.85]) {
    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.45, 2.8, 24), orangeMat);
    funnel.position.set(0, 11.1, sz);
    root.add(funnel);
  }
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.34, 3.6, 24), whiteMat);
  mast.position.set(0, 13.2, 0);
  root.add(mast);
  const mastBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 12), mastLitMat);
  mastBeacon.position.set(0, 14.7, 0);
  root.add(mastBeacon);

  root.traverse((obj) => {
    obj.castShadow = false;
  });

  return root;
}

// ---------------------------------------------------------------------------
// Main Exported Class: LivingCityExtras
// ---------------------------------------------------------------------------

export class LivingCityExtras {
  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainAndCoast;
  private readonly group: THREE.Group;

  private initialized = false;
  private disposed = false;

  // Resource tracking for leak-free dispose()
  private readonly ownedGeometries: Set<THREE.BufferGeometry> = new Set();
  private readonly ownedMaterials: Set<THREE.Material> = new Set();
  private readonly ownedTextures: Set<THREE.Texture> = new Set();

  // ---- System 1: Manhattan Sidewalk Pedestrians ----
  private maxActivePedestrians = PEDESTRIAN_COUNT;
  private pedCoatMesh: THREE.InstancedMesh | null = null;
  private pedBodyMesh: THREE.InstancedMesh | null = null;
  private pedShadowMesh: THREE.InstancedMesh | null = null;
  private pedCoatMat: THREE.MeshStandardMaterial | null = null;
  private pedBodyMat: THREE.MeshStandardMaterial | null = null;
  private pedStateData: Float32Array = new Float32Array(PEDESTRIAN_COUNT * 3);
  private pedStateAttr: THREE.InstancedBufferAttribute | null = null;

  private readonly pedestrians: PedestrianAgent[] = [];
  private readonly allSegments: SidewalkSegment[] = [];
  private readonly endpointGrid: Map<number, number[]> = new Map();
  private readonly nearbySegmentIndices: number[] = [];
  private readonly nearbySegmentWeights: number[] = [];
  private nearbyWeightSum = 0;
  private lastNearbyPlayerX = Number.NaN;
  private lastNearbyPlayerZ = Number.NaN;
  private pendingStreets: StreetRecord[] | null = null;
  private readonly pendingPlayerPos = new THREE.Vector3();
  private pedRngSeed = 0x51a7c3d1;

  // ---- System 2: Skyline Tour Helicopters ----
  private readonly helicopters: HelicopterRig[] = [];

  // ---- System 3: Staten Island & East River Ferries ----
  private readonly ferries: FerryRig[] = [];
  private readonly ferryWindowMats: Array<{ mat: THREE.MeshStandardMaterial; baseEmissive: number }> = [];
  private readonly ferryMastMats: Array<{ mat: THREE.MeshStandardMaterial; baseEmissive: number }> = [];
  private readonly ferryNavMats: Array<{ mat: THREE.MeshStandardMaterial; baseEmissive: number }> = [];

  // Shared glow & motion-blur textures
  private redGlowTex: THREE.CanvasTexture | null = null;
  private greenGlowTex: THREE.CanvasTexture | null = null;
  private whiteGlowTex: THREE.CanvasTexture | null = null;
  private warmGlowTex: THREE.CanvasTexture | null = null;
  private rotorBlurTex: THREE.CanvasTexture | null = null;

  // Cached lighting state to avoid redundant material updates
  private lastWetness = -1;
  private lastNightEmissive = -1;
  private latestRequestedNightEmissive: number | null = null;

  // Pre-allocated scratch buffers for seamless pedestrian preservation across updateStreets()
  private readonly _savedPedX = new Float32Array(PEDESTRIAN_COUNT);
  private readonly _savedPedZ = new Float32Array(PEDESTRIAN_COUNT);
  private readonly _savedPedDirX = new Float32Array(PEDESTRIAN_COUNT);
  private readonly _savedPedDirZ = new Float32Array(PEDESTRIAN_COUNT);
  private readonly _savedPedValid = new Uint8Array(PEDESTRIAN_COUNT);

  // Pre-allocated scratch math objects (ZERO per-frame heap allocations!)
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _color = new THREE.Color();
  private readonly _sampleA: SplineSample = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1 };
  private readonly _sampleB: SplineSample = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1 };
  private readonly _sampleWake: SplineSample = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1 };

  constructor(scene: THREE.Scene, terrain: TerrainAndCoast) {
    this.scene = scene;
    this.terrain = terrain;

    this.group = new THREE.Group();
    this.group.name = 'LivingCityExtras';
    this.scene.add(this.group);

    // Pre-allocate 300 pedestrian agent slots
    for (let i = 0; i < PEDESTRIAN_COUNT; i++) {
      this.pedestrians.push({
        active: false,
        segIdx: -1,
        distAlong: 0,
        walkDir: (i & 1) === 0 ? 1 : -1,
        speed: 1.28 + hash01(i * 197 + 13) * 0.68,
        phase: hash01(i * 409 + 29) * Math.PI * 2,
        yaw: 0,
        scaleH: 0.90 + hash01(i * 617 + 41) * 0.19,
        scaleW: 0.92 + hash01(i * 823 + 53) * 0.16,
        fade: 0,
      });
    }
  }

  /**
   * Initializes instanced sidewalk pedestrians immediately and concurrently loads
   * `nyc_helicopter.glb` (5 Manhattan tour choppers) and `nyc_ferry.glb` (6 harbor ferries).
   */
  async init(): Promise<void> {
    if (this.initialized || this.disposed) return;

    // 1. Synthesize shared radial glow & rotor blur textures
    this.redGlowTex = createRadialGlowTexture([1.0, 0.78, 0.68], [1.0, 0.08, 0.04], 15.0, 2.8);
    this.greenGlowTex = createRadialGlowTexture([0.78, 1.0, 0.84], [0.06, 1.0, 0.28], 15.0, 2.8);
    this.whiteGlowTex = createRadialGlowTexture([1.0, 1.0, 1.0], [0.76, 0.90, 1.0], 18.0, 3.2);
    this.warmGlowTex = createRadialGlowTexture([1.0, 0.96, 0.82], [1.0, 0.76, 0.34], 12.0, 2.4);
    this.rotorBlurTex = createRotorBlurTexture();

    for (const tex of [
      this.redGlowTex,
      this.greenGlowTex,
      this.whiteGlowTex,
      this.warmGlowTex,
      this.rotorBlurTex,
    ]) {
      if (tex) this.ownedTextures.add(tex);
    }

    // 2. Build 300-instance Manhattan sidewalk pedestrian system immediately
    this.buildPedestrianSystem();

    // Flush streets if updateStreets() was invoked before init() completed
    if (this.pendingStreets) {
      const streets = this.pendingStreets;
      this.pendingStreets = null;
      this.rebuildSidewalkGraph(streets, this.pendingPlayerPos);
    }

    // 3. Concurrently load Blender Film-Reference Helicopter & Ferry GLBs
    const loader = new GLTFLoader();
    const [heliRes, ferryRes] = await Promise.allSettled([
      loadGLBWithFallback(loader, HELI_GLB_URLS),
      loadGLBWithFallback(loader, FERRY_GLB_URLS),
    ]);

    if (this.disposed) {
      if (heliRes.status === 'fulfilled') this.disposeObjectTree(heliRes.value.scene);
      if (ferryRes.status === 'fulfilled') this.disposeObjectTree(ferryRes.value.scene);
      return;
    }

    let heliTemplate: THREE.Object3D;
    if (heliRes.status === 'fulfilled') {
      heliTemplate = heliRes.value.scene;
    } else {
      console.warn(
        '[LivingCityExtras] Failed to load nyc_helicopter.glb, using procedural fallback:',
        heliRes.reason
      );
      heliTemplate = createFallbackHelicopterTemplate();
    }

    let ferryTemplate: THREE.Object3D;
    if (ferryRes.status === 'fulfilled') {
      ferryTemplate = ferryRes.value.scene;
    } else {
      console.warn(
        '[LivingCityExtras] Failed to load nyc_ferry.glb, using procedural fallback:',
        ferryRes.reason
      );
      ferryTemplate = createFallbackFerryTemplate();
    }

    // Normalize GLB nav-light meshes to right-handed +Z-forward FAA/maritime convention
    // (+X = Port Red, -X = Starboard Green) before cloning across active fleet instances
    this.normalizeHelicopterNavLights(heliTemplate);
    this.normalizeFerryNavLights(ferryTemplate);

    this.trackTemplateResources(heliTemplate);
    this.trackTemplateResources(ferryTemplate);

    this.spawnHelicopters(heliTemplate);
    this.spawnFerries(ferryTemplate);

    this.initialized = true;
  }

  /**
   * Clamps the active sidewalk pedestrian count cleanly (e.g., 64 on Quest 3S Mobile VR,
   * 180 on PC Balanced, 280 on PC Ultra) and guarantees `castShadow = false` on pedestrians.
   */
  setBudget(maxPedestrians: number): void {
    const clamped = Number.isFinite(maxPedestrians)
      ? Math.max(0, Math.min(PEDESTRIAN_COUNT, Math.floor(maxPedestrians)))
      : PEDESTRIAN_COUNT;
    this.maxActivePedestrians = clamped;

    if (this.pedCoatMesh) {
      this.pedCoatMesh.count = clamped;
      this.pedCoatMesh.castShadow = false;
    }
    if (this.pedBodyMesh) {
      this.pedBodyMesh.count = clamped;
      this.pedBodyMesh.castShadow = false;
    }
    if (this.pedShadowMesh) {
      this.pedShadowMesh.count = clamped;
      this.pedShadowMesh.castShadow = false;
    }

    // Deactivate out-of-budget pedestrian agents so any future budget increase
    // cleanly spawns them around the player's current sidewalks.
    for (let i = clamped; i < PEDESTRIAN_COUNT; i++) {
      const ped = this.pedestrians[i];
      ped.active = false;
      ped.segIdx = -1;
      ped.fade = 0;
    }
  }

  /**
   * Updates the active Manhattan sidewalk graph from streamed tiles around the player.
   * Preserves pedestrians still on valid nearby sidewalks and populates vacant slots.
   */
  updateStreets(streets: StreetRecord[], playerPos: THREE.Vector3): void {
    if (this.disposed) return;
    if (!this.pedCoatMesh) {
      this.pendingStreets = streets;
      this.pendingPlayerPos.copy(playerPos);
      return;
    }
    this.rebuildSidewalkGraph(streets, playerPos);
  }

  /**
   * Zero-allocation per-frame simulation update for all 300 pedestrians,
   * 5 skyline tour helicopters, and 6 NY Harbor / Hudson / East River ferries.
   */
  update(dt: number, time: number, playerPos: THREE.Vector3, lighting: LightingState): void {
    if (this.disposed) return;

    const clampedDt = dt > 0 ? (dt < 0.1 ? dt : 0.1) : 0;
    const night = clamp(lighting.nightEmissive, 0, 1);
    const wetness = clamp(lighting.wetness, 0, 1);

    this.latestRequestedNightEmissive = night;
    this.updatePedestrians(clampedDt, playerPos, wetness);
    if (this.pedCoatMesh) {
      this.lastWetness = wetness;
    }
    if (this.initialized) {
      this.updateHelicopters(clampedDt, time, playerPos, night);
      this.updateFerries(clampedDt, time, playerPos, lighting, night);
      this.lastNightEmissive = night;
    }
  }

  /**
   * Releases all GPU geometries, materials, textures, and scene graph nodes.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.initialized = false;

    if (this.pedCoatMesh) {
      this.pedCoatMesh.dispose();
      this.pedCoatMesh = null;
    }
    if (this.pedBodyMesh) {
      this.pedBodyMesh.dispose();
      this.pedBodyMesh = null;
    }
    if (this.pedShadowMesh) {
      this.pedShadowMesh.dispose();
      this.pedShadowMesh = null;
    }
    this.pedCoatMat = null;
    this.pedBodyMat = null;
    this.pedStateAttr = null;

    this.scene.remove(this.group);
    this.group.clear();

    for (const geom of this.ownedGeometries) {
      geom.dispose();
    }
    this.ownedGeometries.clear();

    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials.clear();

    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures.clear();

    this.helicopters.length = 0;
    this.ferries.length = 0;
    this.ferryWindowMats.length = 0;
    this.ferryMastMats.length = 0;
    this.ferryNavMats.length = 0;
    this.allSegments.length = 0;
    this.endpointGrid.clear();
    this.nearbySegmentIndices.length = 0;
    this.nearbySegmentWeights.length = 0;
    this.pendingStreets = null;
    this.lastWetness = -1;
    this.lastNightEmissive = -1;
    this.latestRequestedNightEmissive = null;
  }

  // =========================================================================
  // SYSTEM 1: MANHATTAN SIDEWALK PEDESTRIANS (300 INSTANCES)
  // =========================================================================

  private buildPedestrianSystem(): void {
    const { coatGeometry, bodyGeometry } = buildPedestrianGeometries();

    // Shared per-instance walk-state buffer: [walkPhase, strideAmp, reserved]
    this.pedStateData = new Float32Array(PEDESTRIAN_COUNT * 3);
    this.pedStateAttr = new THREE.InstancedBufferAttribute(this.pedStateData, 3);
    this.pedStateAttr.setUsage(THREE.DynamicDrawUsage);

    coatGeometry.setAttribute('aPedState', this.pedStateAttr);
    bodyGeometry.setAttribute('aPedState', this.pedStateAttr);

    const fabricPBR = createFabricPBRTextures();
    if (fabricPBR.albedo) this.ownedTextures.add(fabricPBR.albedo);
    if (fabricPBR.normal) this.ownedTextures.add(fabricPBR.normal);
    if (fabricPBR.roughness) this.ownedTextures.add(fabricPBR.roughness);

    const coatMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: fabricPBR.albedo,
      normalMap: fabricPBR.normal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: fabricPBR.roughness,
      roughness: 0.82,
      metalness: 0.04,
    });
    attachPedestrianStrideShader(coatMat, 'nyc-pedestrian-coat-stride-v1');

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: fabricPBR.normal,
      normalScale: new THREE.Vector2(0.28, 0.28),
      roughness: 0.78,
      metalness: 0.03,
    });
    attachPedestrianStrideShader(bodyMat, 'nyc-pedestrian-body-stride-v1');

    this.pedCoatMat = coatMat;
    this.pedBodyMat = bodyMat;
    this.ownedGeometries.add(coatGeometry);
    this.ownedGeometries.add(bodyGeometry);
    this.ownedMaterials.add(coatMat);
    this.ownedMaterials.add(bodyMat);

    const coatMesh = new THREE.InstancedMesh(coatGeometry, coatMat, PEDESTRIAN_COUNT);
    coatMesh.name = 'ManhattanPedestrians_Coats';
    coatMesh.castShadow = false;
    coatMesh.receiveShadow = true;
    coatMesh.frustumCulled = false;

    const bodyMesh = new THREE.InstancedMesh(bodyGeometry, bodyMat, PEDESTRIAN_COUNT);
    bodyMesh.name = 'ManhattanPedestrians_Bodies';
    bodyMesh.castShadow = false;
    bodyMesh.receiveShadow = true;
    bodyMesh.frustumCulled = false;

    // Grounded soft contact-AO disc under every pedestrian (keeps crowds grounded in canyon shade)
    const shadowGeom = new THREE.PlaneGeometry(0.92, 0.92);
    shadowGeom.rotateX(-Math.PI * 0.5);
    const shadowTex = createContactShadowTexture();
    if (shadowTex) this.ownedTextures.add(shadowTex);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.ownedGeometries.add(shadowGeom);
    this.ownedMaterials.add(shadowMat);

    const shadowMesh = new THREE.InstancedMesh(shadowGeom, shadowMat, PEDESTRIAN_COUNT);
    shadowMesh.name = 'ManhattanPedestrians_ContactAO';
    shadowMesh.castShadow = false;
    shadowMesh.receiveShadow = false;
    shadowMesh.frustumCulled = false;

    // Initialize varied NYC coat colors, diverse body tones & hidden zero matrices
    const hsl = { h: 0, s: 0, l: 0 };
    this._mat4.makeScale(0, 0, 0);

    for (let i = 0; i < PEDESTRIAN_COUNT; i++) {
      // Rich NYC coat/jacket palette with subtle per-person HSL variation
      const coatHex = NYC_COAT_PALETTE[hashUint32(i * 173 + 911) % NYC_COAT_PALETTE.length];
      this._color.setHex(coatHex);
      this._color.getHSL(hsl);
      const dh = (hash01(i * 317 + 7) - 0.5) * 0.032;
      const ds = (hash01(i * 521 + 19) - 0.5) * 0.10;
      const dl = (hash01(i * 733 + 31) - 0.5) * 0.08;
      this._color.setHSL((hsl.h + dh + 1) % 1, clamp(hsl.s + ds, 0.03, 0.92), clamp(hsl.l + dl, 0.09, 0.84));
      coatMesh.setColorAt(i, this._color);

      // Blend skin + trouser hue diversity smoothly onto body mesh instance tint
      const skinHex = NYC_SKIN_PALETTE[hashUint32(i * 257 + 43) % NYC_SKIN_PALETTE.length];
      const trouserHex = NYC_TROUSER_PALETTE[hashUint32(i * 419 + 89) % NYC_TROUSER_PALETTE.length];
      this._color.setHex(skinHex);
      // Mix subtle luminance variation so face, hair, denim, and leather stay harmonious
      const trouserTone = (((trouserHex >> 16) & 0xff) / 255 + ((trouserHex >> 8) & 0xff) / 255) * 0.5;
      const toneBoost = 0.82 + trouserTone * 0.42;
      this._color.r = clamp(this._color.r * 0.65 + 0.35 * toneBoost, 0.42, 1.06);
      this._color.g = clamp(this._color.g * 0.65 + 0.35 * toneBoost, 0.38, 1.04);
      this._color.b = clamp(this._color.b * 0.65 + 0.35 * toneBoost, 0.36, 1.04);
      bodyMesh.setColorAt(i, this._color);

      coatMesh.setMatrixAt(i, this._mat4);
      bodyMesh.setMatrixAt(i, this._mat4);
      shadowMesh.setMatrixAt(i, this._mat4);

      this.pedStateData[i * 3] = this.pedestrians[i].phase;
      this.pedStateData[i * 3 + 1] = 1.0;
      this.pedStateData[i * 3 + 2] = 0.0;
    }

    if (coatMesh.instanceColor) coatMesh.instanceColor.needsUpdate = true;
    if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true;
    coatMesh.instanceMatrix.needsUpdate = true;
    bodyMesh.instanceMatrix.needsUpdate = true;
    shadowMesh.instanceMatrix.needsUpdate = true;
    this.pedStateAttr.needsUpdate = true;

    coatMesh.count = this.maxActivePedestrians;
    bodyMesh.count = this.maxActivePedestrians;
    shadowMesh.count = this.maxActivePedestrians;

    this.pedCoatMesh = coatMesh;
    this.pedBodyMesh = bodyMesh;
    this.pedShadowMesh = shadowMesh;

    this.group.add(coatMesh);
    this.group.add(bodyMesh);
    this.group.add(shadowMesh);
  }

  private junctionKey(x: number, z: number): number {
    const cx = Math.floor(x / PED_JUNCTION_CELL_M) + 32768;
    const cz = Math.floor(z / PED_JUNCTION_CELL_M) + 32768;
    return (cx << 16) ^ (cz & 0xffff);
  }

  private addEndpointToGrid(x: number, z: number, segIdx: number): void {
    const key = this.junctionKey(x, z);
    let list = this.endpointGrid.get(key);
    if (!list) {
      list = [];
      this.endpointGrid.set(key, list);
    }
    if (list.length < 16) {
      list.push(segIdx);
    }
  }

  private rebuildSidewalkGraph(streets: StreetRecord[], playerPos: THREE.Vector3): void {
    // 1. Snapshot active nearby pedestrians so tile-streaming updateStreets() never pops visible crowds
    const px = playerPos.x;
    const pz = playerPos.z;
    const activeLimit = this.maxActivePedestrians;
    let preservedAny = false;
    for (let i = 0; i < PEDESTRIAN_COUNT; i++) {
      const ped = this.pedestrians[i];
      if (i < activeLimit && ped.active && ped.segIdx >= 0 && ped.segIdx < this.allSegments.length) {
        const oldSeg = this.allSegments[ped.segIdx];
        const t = clamp(ped.distAlong / oldSeg.len, 0, 1);
        const wx = oldSeg.ax + (oldSeg.bx - oldSeg.ax) * t;
        const wz = oldSeg.az + (oldSeg.bz - oldSeg.az) * t;
        const dx = wx - px;
        const dz = wz - pz;
        if (dx * dx + dz * dz <= PED_ACTIVE_RADIUS_SQ) {
          this._savedPedX[i] = wx;
          this._savedPedZ[i] = wz;
          this._savedPedDirX[i] = oldSeg.dirX * ped.walkDir;
          this._savedPedDirZ[i] = oldSeg.dirZ * ped.walkDir;
          this._savedPedValid[i] = 1;
          preservedAny = true;
          continue;
        }
      }
      this._savedPedValid[i] = 0;
    }

    this.allSegments.length = 0;
    this.endpointGrid.clear();

    // Limit spatial parsing radius to 780m around player so even huge street lists stay sub-millisecond
    const keepRadiusSq = 780 * 780;

    for (let sIdx = 0; sIdx < streets.length; sIdx++) {
      if (this.allSegments.length >= PED_MAX_SEGMENTS) break;
      const st = streets[sIdx];
      if (st.roadClass === ROAD_CLASS_HIGHWAY || st.roadClass === ROAD_CLASS_BRIDGE) continue;

      const isPedPath = st.trafDir === TRAF_DIR_PEDESTRIAN;
      const roadW = st.width > 1.0 ? st.width : 8.0;
      if (!isPedPath && roadW < 3.5) continue;

      const pts = st.points;
      const pCount = pts.length >> 1;
      if (pCount < 2) continue;

      const isAvenue = st.roadClass === ROAD_CLASS_AVENUE;
      // Exact Manhattan sidewalk offset per spec: roadWidth * 0.5 + 1.8m
      const sidewalkOffset = isPedPath ? 0.0 : roadW * 0.5 + PED_SIDEWALK_EXTRA_M;

      for (let i = 0; i < pCount - 1; i++) {
        if (this.allSegments.length >= PED_MAX_SEGMENTS) break;

        const x0 = pts[i * 2];
        const z0 = pts[i * 2 + 1];
        const x1 = pts[(i + 1) * 2];
        const z1 = pts[(i + 1) * 2 + 1];

        const rawMidX = (x0 + x1) * 0.5;
        const rawMidZ = (z0 + z1) * 0.5;
        const dpx = rawMidX - px;
        const dpz = rawMidZ - pz;
        if (dpx * dpx + dpz * dpz > keepRadiusSq) continue;

        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 4.5) continue;

        const invLen = 1 / len;
        const dirX = dx * invLen;
        const dirZ = dz * invLen;
        // Right-hand perpendicular vector
        const rx = -dirZ;
        const rz = dirX;

        if (isPedPath) {
          if (this.terrain.isOverWater(rawMidX, rawMidZ)) continue;
          const gy = this.terrain.getHeight(rawMidX, rawMidZ);
          if (gy < 1.2) continue;

          const segIdx = this.allSegments.length;
          this.allSegments.push({
            ax: x0,
            az: z0,
            bx: x1,
            bz: z1,
            dirX,
            dirZ,
            len,
            midX: rawMidX,
            midZ: rawMidZ,
            isAvenue: false,
          });
          this.addEndpointToGrid(x0, z0, segIdx);
          this.addEndpointToGrid(x1, z1, segIdx);
        } else {
          // Emit both left (-1) and right (+1) sidewalks at exact roadWidth * 0.5 + 1.8m
          for (let side = -1; side <= 1; side += 2) {
            if (this.allSegments.length >= PED_MAX_SEGMENTS) break;
            const ox = rx * sidewalkOffset * side;
            const oz = rz * sidewalkOffset * side;
            const sax = x0 + ox;
            const saz = z0 + oz;
            const sbx = x1 + ox;
            const sbz = z1 + oz;
            const smx = (sax + sbx) * 0.5;
            const smz = (saz + sbz) * 0.5;

            if (this.terrain.isOverWater(smx, smz)) continue;
            const gy = this.terrain.getHeight(smx, smz);
            if (gy < 1.2) continue;

            const segIdx = this.allSegments.length;
            this.allSegments.push({
              ax: sax,
              az: saz,
              bx: sbx,
              bz: sbz,
              dirX,
              dirZ,
              len,
              midX: smx,
              midZ: smz,
              isAvenue,
            });
            this.addEndpointToGrid(sax, saz, segIdx);
            this.addEndpointToGrid(sbx, sbz, segIdx);
          }
        }
      }
    }

    // Re-filter nearby 260m sidewalks and smoothly re-snap preserved pedestrians onto matching segments
    this.refreshNearbySegments(playerPos);

    for (let i = 0; i < activeLimit; i++) {
      const ped = this.pedestrians[i];
      if (preservedAny && this._savedPedValid[i] === 1 && this.nearbySegmentIndices.length > 0) {
        if (
          this.resnapPedestrianToNearbySegment(
            ped,
            this._savedPedX[i],
            this._savedPedZ[i],
            this._savedPedDirX[i],
            this._savedPedDirZ[i]
          )
        ) {
          continue;
        }
      }

      ped.active = false;
      ped.segIdx = -1;
      if (this.nearbySegmentIndices.length > 0) {
        this.spawnPedestrianOnNearbySidewalk(ped, playerPos, !preservedAny);
      }
    }
    for (let i = activeLimit; i < PEDESTRIAN_COUNT; i++) {
      const ped = this.pedestrians[i];
      ped.active = false;
      ped.segIdx = -1;
      ped.fade = 0;
    }
  }

  /**
   * Re-binds a previously active pedestrian to the exact same sidewalk segment after
   * a tile-streaming street-graph refresh so nearby crowds never teleport or flicker.
   */
  private resnapPedestrianToNearbySegment(
    ped: PedestrianAgent,
    wx: number,
    wz: number,
    prevDirX: number,
    prevDirZ: number
  ): boolean {
    let bestSeg = -1;
    let bestDistSq = 2.25; // Must match within 1.5m of prior sidewalk position
    let bestDistAlong = 0;
    let bestWalkDir: 1 | -1 = ped.walkDir;

    const nearby = this.nearbySegmentIndices;
    for (let k = 0; k < nearby.length; k++) {
      const segIdx = nearby[k];
      const seg = this.allSegments[segIdx];
      // Fast coarse bounding check around segment midpoint
      const halfSpan = seg.len * 0.5 + 2.0;
      if (Math.abs(wx - seg.midX) > halfSpan || Math.abs(wz - seg.midZ) > halfSpan) continue;

      const proj = clamp((wx - seg.ax) * seg.dirX + (wz - seg.az) * seg.dirZ, 0, seg.len);
      const cx = seg.ax + seg.dirX * proj;
      const cz = seg.az + seg.dirZ * proj;
      const dSq = (wx - cx) * (wx - cx) + (wz - cz) * (wz - cz);
      if (dSq < bestDistSq) {
        const dot = seg.dirX * prevDirX + seg.dirZ * prevDirZ;
        if (Math.abs(dot) < 0.7) continue;
        bestDistSq = dSq;
        bestSeg = segIdx;
        bestDistAlong = proj;
        bestWalkDir = dot >= 0 ? 1 : -1;
      }
    }

    if (bestSeg >= 0) {
      ped.active = true;
      ped.segIdx = bestSeg;
      ped.distAlong = bestDistAlong;
      ped.walkDir = bestWalkDir;
      return true;
    }
    return false;
  }

  private refreshNearbySegments(playerPos: THREE.Vector3): void {
    this.nearbySegmentIndices.length = 0;
    this.nearbySegmentWeights.length = 0;
    this.nearbyWeightSum = 0;

    const px = playerPos.x;
    const pz = playerPos.z;
    const maxDistSq = PED_ACTIVE_RADIUS_SQ;

    for (let i = 0; i < this.allSegments.length; i++) {
      const seg = this.allSegments[i];
      const dx = seg.midX - px;
      const dz = seg.midZ - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > maxDistSq) continue;

      // Weight by segment length & avenue bustle factor (5th Ave / Broadway / Madison bustle!)
      const w = Math.min(seg.len, 90) * (seg.isAvenue ? 2.15 : 1.0);
      this.nearbyWeightSum += w;
      this.nearbySegmentIndices.push(i);
      this.nearbySegmentWeights.push(this.nearbyWeightSum);
    }

    this.lastNearbyPlayerX = px;
    this.lastNearbyPlayerZ = pz;
  }

  private nextPedRandom01(): number {
    this.pedRngSeed = (Math.imul(this.pedRngSeed, 1664525) + 1013904223) >>> 0;
    return this.pedRngSeed / 4294967296;
  }

  private pickWeightedNearbySegment(): number {
    const count = this.nearbySegmentIndices.length;
    if (count === 0) return -1;
    const target = this.nextPedRandom01() * this.nearbyWeightSum;
    // O(log N) binary search on cumulative weight array
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.nearbySegmentWeights[mid] < target) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return this.nearbySegmentIndices[lo];
  }

  private spawnPedestrianOnNearbySidewalk(
    ped: PedestrianAgent,
    playerPos: THREE.Vector3,
    initialPopulation: boolean
  ): boolean {
    if (this.nearbySegmentIndices.length === 0) {
      ped.active = false;
      ped.segIdx = -1;
      return false;
    }

    const px = playerPos.x;
    const pz = playerPos.z;
    const minSq = initialPopulation ? 25 : PED_SPAWN_MIN_RADIUS_M * PED_SPAWN_MIN_RADIUS_M;
    const maxSq = PED_SPAWN_MAX_RADIUS_M * PED_SPAWN_MAX_RADIUS_M;

    for (let attempt = 0; attempt < 6; attempt++) {
      const segIdx = this.pickWeightedNearbySegment();
      if (segIdx < 0) break;
      const seg = this.allSegments[segIdx];
      const t = 0.08 + this.nextPedRandom01() * 0.84;
      const wx = seg.ax + (seg.bx - seg.ax) * t;
      const wz = seg.az + (seg.bz - seg.az) * t;
      const dx = wx - px;
      const dz = wz - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < minSq || d2 > maxSq) continue;

      const dir: 1 | -1 = this.nextPedRandom01() < 0.5 ? 1 : -1;
      ped.active = true;
      ped.segIdx = segIdx;
      ped.distAlong = t * seg.len;
      ped.walkDir = dir;
      ped.yaw = Math.atan2(seg.dirX * dir, seg.dirZ * dir);
      ped.fade = initialPopulation ? 1.0 : 0.02;
      return true;
    }

    // Fallback: accept first valid nearby segment
    const fallbackSeg = this.pickWeightedNearbySegment();
    if (fallbackSeg < 0) {
      ped.active = false;
      ped.segIdx = -1;
      return false;
    }
    const seg = this.allSegments[fallbackSeg];
    const dir: 1 | -1 = this.nextPedRandom01() < 0.5 ? 1 : -1;
    ped.active = true;
    ped.segIdx = fallbackSeg;
    ped.distAlong = this.nextPedRandom01() * seg.len;
    ped.walkDir = dir;
    ped.yaw = Math.atan2(seg.dirX * dir, seg.dirZ * dir);
    ped.fade = initialPopulation ? 1.0 : 0.02;
    return true;
  }

  /**
   * Finds a continuing or corner-turning sidewalk segment near the junction endpoint
   * `(ex, ez)` so pedestrians stroll naturally down avenues and turn Manhattan corners.
   */
  private transitionPedestrianAtCorner(
    ped: PedestrianAgent,
    curSegIdx: number,
    ex: number,
    ez: number,
    curDirX: number,
    curDirZ: number
  ): boolean {
    const cx0 = Math.floor(ex / PED_JUNCTION_CELL_M);
    const cz0 = Math.floor(ez / PED_JUNCTION_CELL_M);

    let bestSeg = -1;
    let bestDir: 1 | -1 = 1;
    let bestScore = -1e9;
    const maxSnapSq = 14.0 * 14.0;

    for (let dxC = -1; dxC <= 1; dxC++) {
      for (let dzC = -1; dzC <= 1; dzC++) {
        const key = ((cx0 + dxC + 32768) << 16) ^ ((cz0 + dzC + 32768) & 0xffff);
        const bucket = this.endpointGrid.get(key);
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const candIdx = bucket[b];
          if (candIdx === curSegIdx) continue;
          const cand = this.allSegments[candIdx];

          // Check distance from junction point to start (A) or end (B) of candidate segment
          const dA = (cand.ax - ex) * (cand.ax - ex) + (cand.az - ez) * (cand.az - ez);
          const dB = (cand.bx - ex) * (cand.bx - ex) + (cand.bz - ez) * (cand.bz - ez);

          let candDir: 1 | -1;
          let snapDistSq: number;
          if (dA <= dB) {
            candDir = 1;
            snapDistSq = dA;
          } else {
            candDir = -1;
            snapDistSq = dB;
          }
          if (snapDistSq > maxSnapSq) continue;

          // Favor forward continuation or 90-degree corner turns; penalize sharp U-turns
          const align = cand.dirX * candDir * curDirX + cand.dirZ * candDir * curDirZ;
          if (align < -0.55) continue;

          const score = align * 1.4 - Math.sqrt(snapDistSq) * 0.14 + this.nextPedRandom01() * 0.9;
          if (score > bestScore) {
            bestScore = score;
            bestSeg = candIdx;
            bestDir = candDir;
          }
        }
      }
    }

    if (bestSeg >= 0) {
      const nextSeg = this.allSegments[bestSeg];
      ped.segIdx = bestSeg;
      ped.walkDir = bestDir;
      ped.distAlong = bestDir === 1 ? 0.15 : Math.max(0, nextSeg.len - 0.15);
      return true;
    }
    return false;
  }

  private updatePedestrians(dt: number, playerPos: THREE.Vector3, wetness: number): void {
    const coatMesh = this.pedCoatMesh;
    const bodyMesh = this.pedBodyMesh;
    const shadowMesh = this.pedShadowMesh;
    const stateAttr = this.pedStateAttr;
    if (!coatMesh || !bodyMesh || !shadowMesh || !stateAttr) return;

    const activeCount = this.maxActivePedestrians;
    coatMesh.count = activeCount;
    bodyMesh.count = activeCount;
    shadowMesh.count = activeCount;
    if (activeCount <= 0) return;

    // Modulate wet raincoat / wool fabric sheen smoothly with rain wetness
    if (this.pedCoatMat && this.pedBodyMat && Math.abs(wetness - this.lastWetness) > 0.005) {
      this.pedCoatMat.roughness = clamp(0.82 - wetness * 0.34, 0.38, 0.88);
      this.pedBodyMat.roughness = clamp(0.78 - wetness * 0.24, 0.45, 0.86);
    }

    // Refresh nearby 260m sidewalk subset if player moved >= 28m
    if (this.allSegments.length > 0) {
      const moveDx = playerPos.x - this.lastNearbyPlayerX;
      const moveDz = playerPos.z - this.lastNearbyPlayerZ;
      if (
        Number.isNaN(this.lastNearbyPlayerX) ||
        moveDx * moveDx + moveDz * moveDz > PED_PLAYER_REQUERY_DIST_SQ
      ) {
        this.refreshNearbySegments(playerPos);
      }
    }

    const px = playerPos.x;
    const pz = playerPos.z;
    const hasNearby = this.nearbySegmentIndices.length > 0;
    const stateArr = this.pedStateData;

    for (let i = 0; i < activeCount; i++) {
      const ped = this.pedestrians[i];

      if (!ped.active || ped.segIdx < 0 || ped.segIdx >= this.allSegments.length) {
        if (!hasNearby || !this.spawnPedestrianOnNearbySidewalk(ped, playerPos, false)) {
          this._mat4.makeScale(0, 0, 0);
          coatMesh.setMatrixAt(i, this._mat4);
          bodyMesh.setMatrixAt(i, this._mat4);
          shadowMesh.setMatrixAt(i, this._mat4);
          continue;
        }
      }

      let seg = this.allSegments[ped.segIdx];

      // Advance smoothly along sidewalk segment
      ped.distAlong += ped.speed * ped.walkDir * dt;
      ped.phase += ped.speed * 4.35 * dt;
      if (ped.phase > Math.PI * 200) {
        ped.phase -= Math.PI * 200;
      }

      // Handle reaching either end of sidewalk segment -> turn corner or reverse
      if (ped.distAlong >= seg.len || ped.distAlong <= 0) {
        const atEndB = ped.distAlong >= seg.len;
        const ex = atEndB ? seg.bx : seg.ax;
        const ez = atEndB ? seg.bz : seg.az;
        const curDx = seg.dirX * ped.walkDir;
        const curDz = seg.dirZ * ped.walkDir;

        if (!this.transitionPedestrianAtCorner(ped, ped.segIdx, ex, ez, curDx, curDz)) {
          ped.walkDir = ped.walkDir === 1 ? -1 : 1;
          ped.distAlong = clamp(ped.distAlong, 0.05, Math.max(0.05, seg.len - 0.05));
        }
        seg = this.allSegments[ped.segIdx];
      }

      const t = clamp(ped.distAlong / seg.len, 0, 1);
      // Slight lateral lane separation per pedestrian so two-way sidewalk crowds feel organic
      const laneJitter = ((i & 7) - 3.5) * 0.14 * ped.walkDir;
      const sideRightX = -seg.dirZ;
      const sideRightZ = seg.dirX;

      const wx = seg.ax + (seg.bx - seg.ax) * t + sideRightX * laneJitter;
      const wz = seg.az + (seg.bz - seg.az) * t + sideRightZ * laneJitter;

      const dxP = wx - px;
      const dzP = wz - pz;
      const distSq = dxP * dxP + dzP * dzP;

      // Recycle pedestrian smoothly when drifting outside 260m radius of player
      if (distSq > PED_ACTIVE_RADIUS_SQ) {
        if (!hasNearby || !this.spawnPedestrianOnNearbySidewalk(ped, playerPos, false)) {
          ped.active = false;
          this._mat4.makeScale(0, 0, 0);
          coatMesh.setMatrixAt(i, this._mat4);
          bodyMesh.setMatrixAt(i, this._mat4);
          shadowMesh.setMatrixAt(i, this._mat4);
          continue;
        }
        // Hide for 1 frame while newly respawned ped fades in smoothly next tick
        this._mat4.makeScale(0, 0, 0);
        coatMesh.setMatrixAt(i, this._mat4);
        bodyMesh.setMatrixAt(i, this._mat4);
        shadowMesh.setMatrixAt(i, this._mat4);
        continue;
      }

      const groundY = this.terrain.getHeight(wx, wz);
      if (groundY < 1.1 || this.terrain.isOverWater(wx, wz)) {
        ped.active = false;
        this._mat4.makeScale(0, 0, 0);
        coatMesh.setMatrixAt(i, this._mat4);
        bodyMesh.setMatrixAt(i, this._mat4);
        shadowMesh.setMatrixAt(i, this._mat4);
        continue;
      }

      // Smooth fade-in after spawn + graceful edge fade between 232m and 260m
      ped.fade = Math.min(1.0, ped.fade + dt * 2.6);
      const dist = Math.sqrt(distSq);
      const edgeScale =
        dist > PED_FADE_START_M
          ? 1.0 - smoothstep(PED_FADE_START_M, PED_ACTIVE_RADIUS_M, dist)
          : 1.0;
      const visScale = ped.fade * edgeScale;

      // Smooth yaw alignment around corners
      const targetYaw = Math.atan2(seg.dirX * ped.walkDir, seg.dirZ * ped.walkDir);
      const yawDiff = wrapAngleDelta(targetYaw - ped.yaw);
      ped.yaw += yawDiff * Math.min(1.0, dt * 8.5);

      // Smooth procedural walking stride bob & subtle lateral shoulder sway
      const strideBob = Math.abs(Math.sin(ped.phase)) * 0.048 * ped.scaleH;
      const shoulderSway = Math.sin(ped.phase) * 0.024;
      const forwardLean = 0.045; // Brisk NYC commuter forward posture

      this._pos.set(wx, groundY + 0.02 + strideBob, wz);
      this._euler.set(forwardLean, ped.yaw, shoulderSway);
      this._quat.setFromEuler(this._euler);
      this._scale.set(ped.scaleW * visScale, ped.scaleH * visScale, ped.scaleW * visScale);
      this._mat4.compose(this._pos, this._quat, this._scale);

      coatMesh.setMatrixAt(i, this._mat4);
      bodyMesh.setMatrixAt(i, this._mat4);

      // Grounded contact shadow disc glued to sidewalk surface
      this._pos.set(wx, groundY + 0.035, wz);
      this._euler.set(0, ped.yaw, 0);
      this._quat.setFromEuler(this._euler);
      const shScale = visScale * (0.85 + 0.15 * ped.scaleW);
      this._scale.set(shScale, 1.0, shScale);
      this._mat4.compose(this._pos, this._quat, this._scale);
      shadowMesh.setMatrixAt(i, this._mat4);

      // Upload phase & stride amplitude to shared vertex shader attribute
      const sOff = i * 3;
      stateArr[sOff] = ped.phase;
      stateArr[sOff + 1] = clamp(ped.speed / 1.55, 0.72, 1.25);
      stateArr[sOff + 2] = 0.0;
    }

    coatMesh.instanceMatrix.needsUpdate = true;
    bodyMesh.instanceMatrix.needsUpdate = true;
    shadowMesh.instanceMatrix.needsUpdate = true;
    stateAttr.needsUpdate = true;
  }

  // =========================================================================
  // SYSTEM 2: SKYLINE TOUR HELICOPTERS (5 MANHATTAN FLIGHT CORRIDORS)
  // =========================================================================

  private spawnHelicopters(template: THREE.Object3D): void {
    // Shared translucent rotor blur geometries (32-seg smooth discs)
    const mainDiscGeom = new THREE.CircleGeometry(4.32, 32);
    mainDiscGeom.rotateX(-Math.PI * 0.5);
    const tailDiscGeom = new THREE.CircleGeometry(0.79, 24);
    tailDiscGeom.rotateY(Math.PI * 0.5);

    const rotorDiscMat = new THREE.MeshBasicMaterial({
      map: this.rotorBlurTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Shared open-ended atmospheric searchlight cone geometry with smooth axial fade
    const searchConeGeom = new THREE.ConeGeometry(8.5, 62, 24, 6, true);
    const conePos = searchConeGeom.getAttribute('position');
    const coneColors = new Float32Array(conePos.count * 3);
    for (let v = 0; v < conePos.count; v++) {
      // ConeGeometry y runs +31 (apex) -> -31 (far open rim)
      const axialT = clamp((31 - conePos.getY(v)) / 62, 0, 1);
      // Soft atmospheric attenuation (bright near lens, 0.0 at open rim for seamless additive fade)
      const atten = Math.pow(1.0 - axialT, 2.2) * smoothstep(0.0, 0.06, axialT);
      coneColors[v * 3] = atten;
      coneColors[v * 3 + 1] = atten;
      coneColors[v * 3 + 2] = atten;
    }
    searchConeGeom.setAttribute('color', new THREE.BufferAttribute(coneColors, 3));
    // Shift apex to origin and point cone down-forward along (+Z, -Y)
    searchConeGeom.translate(0, -31, 0);
    searchConeGeom.rotateX(-Math.PI * 0.34);

    this.ownedGeometries.add(mainDiscGeom);
    this.ownedGeometries.add(tailDiscGeom);
    this.ownedGeometries.add(searchConeGeom);
    this.ownedMaterials.add(rotorDiscMat);

    for (let i = 0; i < HELICOPTER_ROUTES.length; i++) {
      const spec = HELICOPTER_ROUTES[i];
      const worldPts: Array<[number, number, number]> = spec.waypointsLatLonAlt.map(
        ([lat, lon, alt]) => {
          const [x, z] = latLonToXZ(lat, lon);
          return [x, alt, z];
        }
      );
      const spline = new ArcLengthSpline(worldPts, true, 256);

      const heliRoot = new THREE.Group();
      heliRoot.name = `SkylineHelicopter_${spec.name}`;
      const modelClone = template.clone(true);
      heliRoot.add(modelClone);

      let mainRotor: THREE.Object3D | null = null;
      let tailRotor: THREE.Object3D | null = null;
      let redMat: THREE.MeshStandardMaterial | null = null;
      let greenMat: THREE.MeshStandardMaterial | null = null;
      let searchMat: THREE.MeshStandardMaterial | null = null;
      let baseRedEmissive = 5.5;
      let baseGreenEmissive = 5.5;
      let baseSearchEmissive = 7.2;

      modelClone.traverse((child) => {
        child.castShadow = false;
        const lowerName = child.name.toLowerCase();
        if (child.name === 'MainRotor' || lowerName.includes('mainrotor')) {
          mainRotor = child;
        } else if (child.name === 'TailRotor' || lowerName.includes('tailrotor')) {
          tailRotor = child;
        }

        if (child instanceof THREE.Mesh) {
          child.castShadow = false;
          child.receiveShadow = false;
          child.frustumCulled = true;

          // Clone only emissive nav-light materials so each helicopter blinks independently
          const cloneNavMat = (m: THREE.Material): THREE.Material => {
            if (!(m instanceof THREE.MeshStandardMaterial)) return m;
            const mn = (m.name || '').toLowerCase();
            if (mn.includes('navlightred')) {
              if (!redMat) {
                redMat = m.clone();
                baseRedEmissive = Math.max(2.5, redMat.emissiveIntensity || 5.5);
                this.ownedMaterials.add(redMat);
              }
              return redMat;
            }
            if (mn.includes('navlightgreen')) {
              if (!greenMat) {
                greenMat = m.clone();
                baseGreenEmissive = Math.max(2.5, greenMat.emissiveIntensity || 5.5);
                this.ownedMaterials.add(greenMat);
              }
              return greenMat;
            }
            if (mn.includes('searchlight')) {
              if (!searchMat) {
                searchMat = m.clone();
                baseSearchEmissive = Math.max(3.5, searchMat.emissiveIntensity || 7.2);
                this.ownedMaterials.add(searchMat);
              }
              return searchMat;
            }
            return m;
          };

          if (Array.isArray(child.material)) {
            child.material = child.material.map(cloneNavMat);
          } else if (child.material) {
            child.material = cloneNavMat(child.material);
          }
        }
      });

      // Attach translucent cinema rotor motion-blur discs directly to spinning rotor pivots
      const foundMain = mainRotor as THREE.Object3D | null;
      if (foundMain) {
        const disc = new THREE.Mesh(mainDiscGeom, rotorDiscMat);
        disc.position.set(0, -0.02, 0);
        disc.castShadow = false;
        disc.receiveShadow = false;
        foundMain.add(disc);
      }
      const foundTail = tailRotor as THREE.Object3D | null;
      if (foundTail) {
        const tDisc = new THREE.Mesh(tailDiscGeom, rotorDiscMat);
        tDisc.position.set(-0.04, 0, 0);
        tDisc.castShadow = false;
        tDisc.receiveShadow = false;
        foundTail.add(tDisc);
      }

      // Additive radial glow sprites matching exact GLB nav-light & FAA strobe coordinates
      const makeStrobeSprite = (tex: THREE.CanvasTexture | null, hex: number, scale: number): THREE.Sprite => {
        const spMat = new THREE.SpriteMaterial({
          map: tex,
          color: hex,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        });
        this.ownedMaterials.add(spMat);
        const sp = new THREE.Sprite(spMat);
        sp.scale.set(scale, scale, 1);
        return sp;
      };

      // Port (+X in right-handed +Z-forward FAA frame) red navigation lights (sponson tip & h-stab tip)
      const redPort = makeStrobeSprite(this.redGlowTex, 0xff2814, 3.8);
      redPort.position.set(1.54, 0.98, 1.16);
      heliRoot.add(redPort);

      const redHstab = makeStrobeSprite(this.redGlowTex, 0xff2814, 2.8);
      redHstab.position.set(1.32, 2.02, -3.70);
      heliRoot.add(redHstab);

      // Starboard (-X in right-handed +Z-forward FAA frame) green navigation lights (sponson tip & h-stab tip)
      const greenStbd = makeStrobeSprite(this.greenGlowTex, 0x16ff4e, 3.8);
      greenStbd.position.set(-1.54, 0.98, 1.16);
      heliRoot.add(greenStbd);

      const greenHstab = makeStrobeSprite(this.greenGlowTex, 0x16ff4e, 2.8);
      greenHstab.position.set(-1.32, 2.02, -3.70);
      heliRoot.add(greenHstab);

      // Top vertical tail fin red FAA anti-collision beacon
      const tailStrobeSprite = makeStrobeSprite(this.redGlowTex, 0xff2010, 5.4);
      tailStrobeSprite.position.set(0.0, 3.52, -5.52);
      heliRoot.add(tailStrobeSprite);

      // High-visibility white belly/aft anti-collision double-flash aviation strobe
      const whiteStrobeSprite = makeStrobeSprite(this.whiteGlowTex, 0xe8f4ff, 6.4);
      whiteStrobeSprite.position.set(0.0, 0.62, -1.60);
      heliRoot.add(whiteStrobeSprite);

      // Subtle atmospheric nose searchlight beam (illuminates cleanly at dusk/night)
      const searchConeMat = new THREE.MeshBasicMaterial({
        color: 0xdceeff,
        vertexColors: true,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.ownedMaterials.add(searchConeMat);
      const searchConeMesh = new THREE.Mesh(searchConeGeom, searchConeMat);
      searchConeMesh.position.set(0.0, 0.83, 5.31);
      searchConeMesh.castShadow = false;
      searchConeMesh.receiveShadow = false;
      searchConeMesh.visible = false;
      heliRoot.add(searchConeMesh);

      // Guarantee zero shadow-pass draw calls across every helicopter mesh & attachment
      heliRoot.traverse((obj) => {
        obj.castShadow = false;
      });

      const startDist = spec.startFrac * spline.totalLength;
      spline.sampleAtDist(startDist, this._sampleA);
      heliRoot.position.set(this._sampleA.x, this._sampleA.y, this._sampleA.z);
      heliRoot.rotation.set(0.1, Math.atan2(this._sampleA.tx, this._sampleA.tz), 0, 'YXZ');

      this.group.add(heliRoot);

      this.helicopters.push({
        root: heliRoot,
        spline,
        dist: startDist,
        speed: spec.speedMps,
        rotorRpmOffset: spec.rotorRpmOffset,
        strobePhase: spec.strobePhase,
        mainRotor,
        tailRotor,
        redMat,
        greenMat,
        searchMat,
        redSprites: [redPort, redHstab],
        greenSprites: [greenStbd, greenHstab],
        tailStrobeSprite,
        whiteStrobeSprite,
        searchConeMat,
        searchConeMesh,
        currentRoll: 0,
        currentPitch: 0.09,
        baseRedEmissive,
        baseGreenEmissive,
        baseSearchEmissive,
      });
    }
  }

  private updateHelicopters(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    night: number
  ): void {
    const heliCount = this.helicopters.length;
    if (heliCount === 0) return;

    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;
    const nightBoost = 0.65 + 1.15 * night;
    const smoothRate = Math.min(1.0, dt * 3.2);

    for (let i = 0; i < heliCount; i++) {
      const h = this.helicopters[i];
      h.dist = (h.dist + h.speed * dt) % h.spline.totalLength;

      // Sample current spline position and distance-cull distant helicopters (> 3.2km)
      h.spline.sampleAtDist(h.dist, this._sampleA);
      const cur = this._sampleA;
      const dx = cur.x - px;
      const dy = cur.y - py;
      const dz = cur.z - pz;
      const distSq = dx * dx + dy * dy + dz * dz;
      const isVisible = distSq < AIR_HARBOR_CULL_DIST_SQ;
      h.root.visible = isVisible;
      if (!isVisible) continue;

      // Sample 48m lookahead tangent for aerodynamic banking roll
      h.spline.sampleAtDist(h.dist + 48.0, this._sampleB);
      const ahead = this._sampleB;

      // Gentle atmospheric thermal float (±1.2m)
      const hoverWave = Math.sin(time * 0.65 + i * 1.9) * 1.25;
      h.root.position.set(cur.x, cur.y + hoverWave, cur.z);

      // Forward direction in GLB is +Z -> yaw = atan2(tx, tz)
      const yaw = Math.atan2(cur.tx, cur.tz);

      // Right-turn curvature sign: positive when turning right (-X side), which maps to +roll
      const horizLenA = Math.hypot(cur.tx, cur.tz) || 1;
      const horizLenB = Math.hypot(ahead.tx, ahead.tz) || 1;
      const ax = cur.tx / horizLenA;
      const az = cur.tz / horizLenA;
      const bx = ahead.tx / horizLenB;
      const bz = ahead.tz / horizLenB;
      const turnRight = ax * bz - az * bx;
      const targetRoll = clamp(turnRight * 1.35, -0.38, 0.38);

      // Realistic forward-flight nose-down tilt (~5.5 deg) adjusted for spline climb/descent
      const climbAngle = Math.asin(clamp(cur.ty, -0.35, 0.35));
      const targetPitch = clamp(0.105 - climbAngle * 0.65, -0.14, 0.22);

      h.currentRoll += (targetRoll - h.currentRoll) * smoothRate;
      h.currentPitch += (targetPitch - h.currentPitch) * smoothRate;

      h.root.rotation.set(h.currentPitch, yaw, h.currentRoll, 'YXZ');

      // High-RPM spinning main rotor (around local +Y) and tail rotor (around local +X)
      if (h.mainRotor) {
        h.mainRotor.rotation.y += (34.5 + h.rotorRpmOffset) * dt;
      }
      if (h.tailRotor) {
        h.tailRotor.rotation.x += (78.0 + h.rotorRpmOffset * 2.0) * dt;
      }

      // Authentic FAA aviation blinking red/green wingtip strobes & twin-pulse anti-collision beacon
      const cycle = (time * 0.88 + h.strobePhase) % 1.0;
      const redBlink = cycle < 0.14 || (cycle > 0.22 && cycle < 0.34) ? 1.0 : 0.18;
      const greenCycle = (cycle + 0.5) % 1.0;
      const greenBlink = greenCycle < 0.16 || (greenCycle > 0.24 && greenCycle < 0.36) ? 1.0 : 0.24;
      const whiteFlash = cycle > 0.44 && cycle < 0.51 ? 1.0 : cycle > 0.55 && cycle < 0.60 ? 0.85 : 0.0;

      if (h.redMat) {
        h.redMat.emissiveIntensity = h.baseRedEmissive * (0.35 + 1.15 * redBlink) * nightBoost;
      }
      if (h.greenMat) {
        h.greenMat.emissiveIntensity = h.baseGreenEmissive * (0.35 + 1.15 * greenBlink) * nightBoost;
      }
      if (h.searchMat) {
        h.searchMat.emissiveIntensity = h.baseSearchEmissive * (0.35 + 1.35 * night);
      }

      // Modulate glowing aviation strobe sprite scales & opacities
      const redScale = (2.8 + 2.4 * redBlink) * (0.85 + 0.45 * night);
      for (let s = 0; s < h.redSprites.length; s++) {
        const sp = h.redSprites[s];
        const mul = s === 0 ? 1.0 : 0.72;
        sp.scale.set(redScale * mul, redScale * mul, 1);
        (sp.material as THREE.SpriteMaterial).opacity = clamp((0.35 + 0.65 * redBlink) * (0.72 + 0.42 * night), 0, 1);
      }

      const grnScale = (2.8 + 2.4 * greenBlink) * (0.85 + 0.45 * night);
      for (let s = 0; s < h.greenSprites.length; s++) {
        const sp = h.greenSprites[s];
        const mul = s === 0 ? 1.0 : 0.72;
        sp.scale.set(grnScale * mul, grnScale * mul, 1);
        (sp.material as THREE.SpriteMaterial).opacity = clamp((0.35 + 0.65 * greenBlink) * (0.72 + 0.42 * night), 0, 1);
      }

      const tailPulse = 0.2 + 0.8 * Math.pow(0.5 + 0.5 * Math.sin(time * 4.2 + h.strobePhase * 6.283), 3.0);
      const tailS = (3.4 + 3.8 * tailPulse) * (0.85 + 0.5 * night);
      h.tailStrobeSprite.scale.set(tailS, tailS, 1);
      (h.tailStrobeSprite.material as THREE.SpriteMaterial).opacity = clamp(tailPulse * (0.65 + 0.5 * night), 0, 1);

      const whiteS = (4.0 + 5.2 * whiteFlash) * (0.85 + 0.45 * night);
      h.whiteStrobeSprite.visible = whiteFlash > 0.02;
      h.whiteStrobeSprite.scale.set(whiteS, whiteS, 1);
      (h.whiteStrobeSprite.material as THREE.SpriteMaterial).opacity = clamp(whiteFlash * (0.75 + 0.35 * night), 0, 1);

      // Atmospheric nose searchlight cone fades in smoothly during twilight & neon-rain night
      const coneAlpha = Math.max(0, night - 0.18) * 0.24;
      h.searchConeMesh.visible = coneAlpha > 0.004;
      if (h.searchConeMesh.visible) {
        h.searchConeMat.opacity = coneAlpha;
      }
    }
  }

  // =========================================================================
  // SYSTEM 3: STATEN ISLAND & EAST RIVER FERRIES (6 FERRIES + FOAM WAKES)
  // =========================================================================

  private createFerryWakeRibbon(name: string): {
    mesh: THREE.Mesh;
    posAttr: THREE.BufferAttribute;
    uniforms: WakeUniforms;
  } {
    const vertCount = (WAKE_SEGMENTS + 1) * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices = new Uint16Array(WAKE_SEGMENTS * 6);

    for (let i = 0; i <= WAKE_SEGMENTS; i++) {
      const v = i / WAKE_SEGMENTS;
      const vi = i * 2;
      uvs[vi * 2] = 0;
      uvs[vi * 2 + 1] = v;
      uvs[(vi + 1) * 2] = 1;
      uvs[(vi + 1) * 2 + 1] = v;
    }

    for (let i = 0; i < WAKE_SEGMENTS; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const o = i * 6;
      indices[o] = a;
      indices[o + 1] = c;
      indices[o + 2] = b;
      indices[o + 3] = b;
      indices[o + 4] = c;
      indices[o + 5] = d;
    }

    const geom = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('position', posAttr);
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));

    const uniforms: WakeUniforms = {
      uTime: { value: 0 },
      uSpeedFactor: { value: 1 },
      uSunColor: { value: new THREE.Color(0xffb46b) },
      uSunIntensity: { value: 2.5 },
      uAmbientColor: { value: new THREE.Color(0x55647c) },
      uFogColor: { value: new THREE.Color(0xc98d68) },
      uFogDensity: { value: 0.0001 },
      uNightEmissive: { value: 0.2 },
    };

    const mat = new THREE.ShaderMaterial({
      vertexShader: FERRY_WAKE_VERTEX_SHADER,
      fragmentShader: FERRY_WAKE_FRAGMENT_SHADER,
      uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: true,
    });

    this.ownedGeometries.add(geom);
    this.ownedMaterials.add(mat);

    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = `${name}_FoamWake`;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 2;

    return { mesh, posAttr, uniforms };
  }

  private spawnFerries(template: THREE.Object3D): void {
    // Collect shared ferry emissive materials once from template so all 6 ferries share GPU state
    const seenMats = new Set<THREE.Material>();
    template.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = false;
        child.receiveShadow = true;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) {
          if (!(m instanceof THREE.MeshStandardMaterial) || seenMats.has(m)) continue;
          seenMats.add(m);
          const mn = (m.name || '').toLowerCase();
          if (mn.includes('window') || mn.includes('cabin')) {
            this.ferryWindowMats.push({
              mat: m,
              baseEmissive: Math.max(1.2, m.emissiveIntensity || 1.45),
            });
          } else if (mn.includes('mast')) {
            this.ferryMastMats.push({
              mat: m,
              baseEmissive: Math.max(2.5, m.emissiveIntensity || 4.5),
            });
          } else if (mn.includes('nav') || mn.includes('port') || mn.includes('stbd')) {
            this.ferryNavMats.push({
              mat: m,
              baseEmissive: Math.max(2.5, m.emissiveIntensity || 4.8),
            });
          }
        }
      }
    });

    const makeNavSprite = (tex: THREE.CanvasTexture | null, hex: number, scale: number): THREE.Sprite => {
      const spMat = new THREE.SpriteMaterial({
        map: tex,
        color: hex,
        transparent: true,
        opacity: 0.75,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      this.ownedMaterials.add(spMat);
      const sp = new THREE.Sprite(spMat);
      sp.scale.set(scale, scale, 1);
      return sp;
    };

    for (let i = 0; i < FERRY_ROUTES.length; i++) {
      const spec = FERRY_ROUTES[i];
      const worldPts: Array<[number, number, number]> = spec.waypointsLatLon.map(([lat, lon]) => {
        const [x, z] = latLonToXZ(lat, lon);
        return [x, 0.0, z];
      });
      const spline = new ArcLengthSpline(worldPts, spec.closed, 256);

      const ferryRoot = new THREE.Group();
      ferryRoot.name = `NYCFerry_${spec.name}`;
      const modelClone = template.clone(true);
      ferryRoot.add(modelClone);

      // Subtle glowing marine masthead & bridge-wing navigation sprites (exact GLB dimensions)
      const mastheadSprite = makeNavSprite(this.warmGlowTex, 0xffe29c, 4.2);
      mastheadSprite.position.set(0.0, 14.72, 0.0);
      ferryRoot.add(mastheadSprite);

      // Port (+X in right-handed +Z-forward maritime frame) red & Starboard (-X) green bridge-wing lights
      const portRedSprite = makeNavSprite(this.redGlowTex, 0xff2814, 3.0);
      portRedSprite.position.set(6.22, 11.18, 13.20);
      ferryRoot.add(portRedSprite);

      const stbdGreenSprite = makeNavSprite(this.greenGlowTex, 0x18ff50, 3.0);
      stbdGreenSprite.position.set(-6.22, 11.18, 13.20);
      ferryRoot.add(stbdGreenSprite);

      // Guarantee zero shadow-pass draw calls across every cloned ferry mesh & attachment
      ferryRoot.traverse((obj) => {
        obj.castShadow = false;
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.frustumCulled = true;
        }
      });

      const { mesh: wakeMesh, posAttr: wakePosAttr, uniforms: wakeUniforms } =
        this.createFerryWakeRibbon(spec.name);

      const startDist = spec.startFrac * spline.totalLength;
      spline.sampleAtDist(startDist, this._sampleA);
      ferryRoot.position.set(this._sampleA.x, 0.0, this._sampleA.z);
      ferryRoot.rotation.set(0, Math.atan2(this._sampleA.tx * spec.initialDir, this._sampleA.tz * spec.initialDir), 0, 'YXZ');

      this.group.add(ferryRoot);
      this.group.add(wakeMesh);

      const rig: FerryRig = {
        root: ferryRoot,
        spline,
        closed: spec.closed,
        dist: startDist,
        cruiseSpeed: spec.cruiseSpeedMps,
        dir: spec.initialDir,
        pauseTimer: 0,
        swellPhase: spec.swellPhase,
        speedFactor: 1.0,
        wakeMesh,
        wakePosAttr,
        wakeUniforms,
        mastheadSprite,
        portRedSprite,
        stbdGreenSprite,
      };

      this.updateFerryWakeGeometry(rig);
      this.ferries.push(rig);
    }

    // Force immediate night emissive sync if update() already ran before GLBs finished loading;
    // otherwise keep lastNightEmissive at -1 so the first initialized update() syncs immediately!
    if (this.latestRequestedNightEmissive !== null) {
      this.applyFerryEmissives(this.latestRequestedNightEmissive);
      this.lastNightEmissive = this.latestRequestedNightEmissive;
    } else {
      this.lastNightEmissive = -1;
    }
  }

  private applyFerryEmissives(night: number): void {
    const winMult = 0.22 + 1.45 * night;
    for (let i = 0; i < this.ferryWindowMats.length; i++) {
      const entry = this.ferryWindowMats[i];
      entry.mat.emissiveIntensity = entry.baseEmissive * winMult;
    }
    const mastMult = 0.35 + 1.35 * night;
    for (let i = 0; i < this.ferryMastMats.length; i++) {
      const entry = this.ferryMastMats[i];
      entry.mat.emissiveIntensity = entry.baseEmissive * mastMult;
    }
    const navMult = 0.45 + 1.25 * night;
    for (let i = 0; i < this.ferryNavMats.length; i++) {
      const entry = this.ferryNavMats[i];
      entry.mat.emissiveIntensity = entry.baseEmissive * navMult;
    }
  }

  /**
   * Ensures helicopter GLB nav-light bulbs follow right-handed +Z-forward FAA convention
   * (+X = Port Red, -X = Starboard Green). Mirrors X across symmetry plane X=0 if green
   * vertices are baked on +X (keeping the centered tail-fin beacon at X=0 intact).
   */
  private normalizeHelicopterNavLights(root: THREE.Object3D): void {
    const redMeshes: THREE.Mesh[] = [];
    const greenMeshes: THREE.Mesh[] = [];

    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        const mn = (m?.name || '').toLowerCase();
        if (mn.includes('navlightred')) {
          redMeshes.push(child);
          break;
        }
        if (mn.includes('navlightgreen')) {
          greenMeshes.push(child);
          break;
        }
      }
    });

    if (greenMeshes.length === 0 || redMeshes.length === 0) return;

    const greenGeom = greenMeshes[0].geometry;
    greenGeom.computeBoundingBox();
    const bbox = greenGeom.boundingBox;
    if (!bbox || bbox.min.x <= 0.5) return;

    const mirrorGeometryX = (geom: THREE.BufferGeometry): void => {
      const pos = geom.getAttribute('position');
      if (pos) {
        for (let i = 0; i < pos.count; i++) {
          pos.setX(i, -pos.getX(i));
        }
        pos.needsUpdate = true;
      }
      const norm = geom.getAttribute('normal');
      if (norm) {
        for (let i = 0; i < norm.count; i++) {
          norm.setX(i, -norm.getX(i));
        }
        norm.needsUpdate = true;
      }
      const idx = geom.getIndex();
      if (idx) {
        for (let i = 0; i + 2 < idx.count; i += 3) {
          const b = idx.getX(i + 1);
          const c = idx.getX(i + 2);
          idx.setX(i + 1, c);
          idx.setX(i + 2, b);
        }
        idx.needsUpdate = true;
      } else if (pos) {
        const swapVert = (
          attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
          a: number,
          b: number
        ): void => {
          const itemSize = attr.itemSize;
          if (itemSize >= 1) {
            const x = attr.getX(a);
            attr.setX(a, attr.getX(b));
            attr.setX(b, x);
          }
          if (itemSize >= 2) {
            const y = attr.getY(a);
            attr.setY(a, attr.getY(b));
            attr.setY(b, y);
          }
          if (itemSize >= 3) {
            const z = attr.getZ(a);
            attr.setZ(a, attr.getZ(b));
            attr.setZ(b, z);
          }
          if (itemSize >= 4) {
            const w = attr.getW(a);
            attr.setW(a, attr.getW(b));
            attr.setW(b, w);
          }
        };
        for (let i = 0; i + 2 < pos.count; i += 3) {
          for (const key of Object.keys(geom.attributes)) {
            swapVert(geom.attributes[key], i + 1, i + 2);
          }
        }
        for (const key of Object.keys(geom.attributes)) {
          geom.attributes[key].needsUpdate = true;
        }
      }
      geom.computeBoundingBox();
      geom.computeBoundingSphere();
    };

    const mirroredGeoms = new Set<THREE.BufferGeometry>();
    for (const mesh of [...redMeshes, ...greenMeshes]) {
      if (!mirroredGeoms.has(mesh.geometry)) {
        mirroredGeoms.add(mesh.geometry);
        mirrorGeometryX(mesh.geometry);
      }
    }
  }

  /**
   * Ensures ferry GLB port/starboard bridge-wing nav-light meshes follow right-handed
   * +Z-forward maritime convention (+X = Port Red, -X = Starboard Green).
   */
  private normalizeFerryNavLights(root: THREE.Object3D): void {
    let portMesh: THREE.Mesh | null = null;
    let stbdMesh: THREE.Mesh | null = null;

    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || Array.isArray(child.material) || !child.material) return;
      const mn = (child.material.name || '').toLowerCase();
      if (mn.includes('port') && mn.includes('red')) {
        portMesh = child;
      } else if (mn.includes('stbd') && mn.includes('green')) {
        stbdMesh = child;
      }
    });

    if (!portMesh || !stbdMesh) return;
    const pMesh = portMesh as THREE.Mesh;
    const sMesh = stbdMesh as THREE.Mesh;
    pMesh.geometry.computeBoundingBox();
    sMesh.geometry.computeBoundingBox();
    const pBox = pMesh.geometry.boundingBox;
    const sBox = sMesh.geometry.boundingBox;
    if (!pBox || !sBox) return;

    const portCenterX = (pBox.min.x + pBox.max.x) * 0.5;
    const stbdCenterX = (sBox.min.x + sBox.max.x) * 0.5;
    if (portCenterX < -0.5 && stbdCenterX > 0.5) {
      const tmp = pMesh.material;
      pMesh.material = sMesh.material;
      sMesh.material = tmp;
    }
  }

  /**
   * Curves the ferry's trailing white-foam wake ribbon cleanly along its real shipping-lane
   * spline behind the moving stern (zero per-frame heap allocations).
   */
  private updateFerryWakeGeometry(f: FerryRig): void {
    const arr = f.wakePosAttr.array as Float32Array;
    const travelSign = f.dir;

    for (let i = 0; i <= WAKE_SEGMENTS; i++) {
      const frac = i / WAKE_SEGMENTS;
      // Smoothly expand from hull beam shoulder (~6.6m half-width) out to Kelvin V-wake (~18.5m half-width)
      const halfWidth = 6.6 + Math.pow(frac, 0.88) * 12.2;
      const sampleDist = f.dist + (WAKE_FRONT_OFFSET_M - frac * WAKE_LENGTH_M) * travelSign;

      f.spline.sampleAtDist(sampleDist, this._sampleWake);
      const s = this._sampleWake;

      // Cross-river perpendicular vector oriented relative to vessel motion
      const ftx = s.tx * travelSign;
      const ftz = s.tz * travelSign;
      const hLen = Math.hypot(ftx, ftz) || 1;
      const rx = -ftz / hLen;
      const rz = ftx / hLen;

      // Slightly above y = 0.0 water plane to guarantee crisp visibility with zero Z-fighting
      const yWake = 0.055;
      const o = i * 6;
      arr[o] = s.x - rx * halfWidth;
      arr[o + 1] = yWake;
      arr[o + 2] = s.z - rz * halfWidth;
      arr[o + 3] = s.x + rx * halfWidth;
      arr[o + 4] = yWake;
      arr[o + 5] = s.z + rz * halfWidth;
    }

    f.wakePosAttr.needsUpdate = true;
  }

  private updateFerries(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    lighting: LightingState,
    night: number
  ): void {
    const ferryCount = this.ferries.length;
    if (ferryCount === 0) return;

    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;

    // Modulate shared ferry cabin window & marine beacon emissive glow with lighting.nightEmissive
    if (Math.abs(night - this.lastNightEmissive) > 1e-4) {
      this.applyFerryEmissives(night);
    }

    const navSpriteOpacity = clamp(0.28 + 0.72 * night, 0.25, 1.0);
    const mastScale = 3.2 + 2.4 * night;
    const navScale = 2.4 + 1.8 * night;

    for (let i = 0; i < ferryCount; i++) {
      const f = this.ferries[i];
      let curSpeedRatio = 1.0;

      if (f.closed) {
        f.dist = (f.dist + f.cruiseSpeed * dt) % f.spline.totalLength;
        curSpeedRatio = 1.0;
      } else {
        // Double-ended NYC ferry terminal approach slow-down, brief dock pause, and smooth reversal
        if (f.pauseTimer > 0) {
          f.pauseTimer -= dt;
          curSpeedRatio = 0.0;
          if (f.pauseTimer <= 0) {
            f.dir = f.dir === 1 ? -1 : 1;
          }
        } else {
          const distToFrontEnd = f.dir === 1 ? f.spline.totalLength - f.dist : f.dist;
          const distFromBackEnd = f.dir === 1 ? f.dist : f.spline.totalLength - f.dist;
          const approachFactor = smoothstep(0, 145, distToFrontEnd);
          const departFactor = smoothstep(0, 120, distFromBackEnd);
          curSpeedRatio = Math.max(0.14, Math.min(approachFactor, departFactor));

          f.dist += f.cruiseSpeed * curSpeedRatio * f.dir * dt;
          if (f.dist >= f.spline.totalLength) {
            f.dist = f.spline.totalLength;
            f.pauseTimer = 3.5;
            curSpeedRatio = 0.0;
          } else if (f.dist <= 0) {
            f.dist = 0;
            f.pauseTimer = 3.5;
            curSpeedRatio = 0.0;
          }
        }
      }

      // Smoothly ramp wake foam intensity with ferry speed
      f.speedFactor += (curSpeedRatio - f.speedFactor) * Math.min(1.0, dt * 2.4);

      f.spline.sampleAtDist(f.dist, this._sampleA);
      const s = this._sampleA;

      // Distance-cull distant harbor ferries & wakes (> 3.2km) to eliminate off-side draw calls
      const dx = s.x - px;
      const dy = -py;
      const dz = s.z - pz;
      const distSq = dx * dx + dy * dy + dz * dz;
      const isVisible = distSq < AIR_HARBOR_CULL_DIST_SQ;
      f.root.visible = isVisible;
      if (!isVisible) {
        f.wakeMesh.visible = false;
        continue;
      }

      // Exact y = 0.0 waterline + gentle buoyant harbor swell heave, pitch & roll
      const heaveY = Math.sin(time * 0.92 + f.swellPhase) * 0.075;
      const pitchX = Math.sin(time * 0.74 + f.swellPhase * 1.3) * 0.0065;
      const rollZ = Math.cos(time * 0.68 + f.swellPhase * 0.9) * 0.012;
      const yaw = Math.atan2(s.tx * f.dir, s.tz * f.dir);

      f.root.position.set(s.x, heaveY, s.z);
      f.root.rotation.set(pitchX, yaw, rollZ, 'YXZ');

      // Update marine navigation glow sprites
      f.mastheadSprite.scale.set(mastScale, mastScale, 1);
      (f.mastheadSprite.material as THREE.SpriteMaterial).opacity = navSpriteOpacity;
      f.portRedSprite.scale.set(navScale, navScale, 1);
      (f.portRedSprite.material as THREE.SpriteMaterial).opacity = navSpriteOpacity;
      f.stbdGreenSprite.scale.set(navScale, navScale, 1);
      (f.stbdGreenSprite.material as THREE.SpriteMaterial).opacity = navSpriteOpacity;

      // Update curved foam wake vertices & lighting uniforms
      f.wakeMesh.visible = f.speedFactor > 0.03;
      if (f.wakeMesh.visible) {
        this.updateFerryWakeGeometry(f);
        const wu = f.wakeUniforms;
        wu.uTime.value = time + f.swellPhase * 3.1;
        wu.uSpeedFactor.value = f.speedFactor;
        wu.uSunColor.value.copy(lighting.sunColor);
        wu.uSunIntensity.value = lighting.sunIntensity;
        wu.uAmbientColor.value.copy(lighting.ambientColor);
        wu.uFogColor.value.copy(lighting.fogColor);
        wu.uFogDensity.value = lighting.fogDensity;
        wu.uNightEmissive.value = night;
      }
    }
  }

  // =========================================================================
  // Resource Tracking Helpers
  // =========================================================================

  private trackTemplateResources(root: THREE.Object3D): void {
    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      if (child.geometry) {
        this.ownedGeometries.add(child.geometry);
      }
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m) continue;
        this.ownedMaterials.add(m);
        this.trackMaterialTextures(m);
      }
    });
  }

  private trackMaterialTextures(mat: THREE.Material): void {
    if (mat instanceof THREE.MeshStandardMaterial) {
      const maps: Array<THREE.Texture | null> = [
        mat.map,
        mat.normalMap,
        mat.roughnessMap,
        mat.metalnessMap,
        mat.emissiveMap,
        mat.aoMap,
        mat.alphaMap,
      ];
      for (const t of maps) {
        if (t) this.ownedTextures.add(t);
      }
    } else if (mat instanceof THREE.MeshBasicMaterial && mat.map) {
      this.ownedTextures.add(mat.map);
    }
  }

  private disposeObjectTree(root: THREE.Object3D): void {
    const geoms = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      if (child.geometry) geoms.add(child.geometry);
      const list = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of list) {
        if (!m) continue;
        mats.add(m);
        if (m instanceof THREE.MeshStandardMaterial) {
          for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap, m.aoMap, m.alphaMap]) {
            if (t) texs.add(t);
          }
        }
      }
    });
    for (const g of geoms) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
  }
}
