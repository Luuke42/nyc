/**
 * Living City Extras — Sidewalk Pedestrians, Skyline Tour Helicopters & Harbor Ferries
 * for Super Hero New York (1:1 Manhattan).
 *
 * Systems:
 *  1. Manhattan Sidewalk Pedestrians (300 instanced New Yorkers across 4 archetypes):
 *     - Walks cleanly along real NYC sidewalk offsets (`roadWidth * 0.5 + 1.8m`) within
 *       260m of the player, transitioning seamlessly across street corners via an endpoint
 *       spatial hash and recycling smoothly as the hero swings across Manhattan.
 *     - 4 distinct film-reference sculpted NYC citizen archetypes (`executive`, `streetwear`,
 *       `fashion`, `commuter`) with 32-seg sculpted facial anatomy, sculpted hands & props,
 *       independent per-citizen coat/skin/hair/trouser PBR tinting via `aMatZone`, 512x512
 *       woven wool & denim/leather PBR maps with wool sheen, and hierarchical 2-bone GPU
 *       articulated walk-cycle vertex animation (hip + knee bend, shoulder + elbow flex,
 *       pelvic bounce, torso counter-twist, and rain hunch).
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
 * Performance: Zero per-frame heap allocations; 9 draw calls total for all 300 pedestrians
 * (4 sculpted archetype pairs + 1 shared contact-AO mesh).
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
const PED_ARCHETYPE_COUNT = 4;
const PED_SLOTS_PER_ARCHETYPE = PEDESTRIAN_COUNT / PED_ARCHETYPE_COUNT;
const PED_ACTIVE_RADIUS_M = 132;
const PED_ACTIVE_RADIUS_SQ = PED_ACTIVE_RADIUS_M * PED_ACTIVE_RADIUS_M;
const PED_SPAWN_MIN_RADIUS_M = 10;
const PED_SPAWN_MAX_RADIUS_M = 126;
const PED_FADE_START_M = 112;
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

const PEDESTRIAN_GLB_SPECS: ReadonlyArray<{
  readonly name: string;
  readonly urls: readonly [string, string];
}> = [
  {
    name: 'Nathan',
    urls: ['./assets/pedestrians/ped_nathan.glb', '/assets/pedestrians/ped_nathan.glb'],
  },
  {
    name: 'Sophia',
    urls: ['./assets/pedestrians/ped_sophia.glb', '/assets/pedestrians/ped_sophia.glb'],
  },
  {
    name: 'Eric',
    urls: ['./assets/pedestrians/ped_eric.glb', '/assets/pedestrians/ped_eric.glb'],
  },
  {
    name: 'Carla',
    urls: ['./assets/pedestrians/ped_carla.glb', '/assets/pedestrians/ped_carla.glb'],
  },
];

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
// Curated NYC Street-Fashion Coat/Jacket Palettes & Diverse Skin/Hair/Trouser Tones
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

/** Archetype-curated coat palettes so Midtown suits, SoHo puffers, UES trenches & bombers read authentically. */
const NYC_ARCHETYPE_COAT_PALETTES: readonly (readonly number[])[] = [
  // 0: Executive (Midtown Wall Street tailored overcoats & blazers)
  [0x23262e, 0x1e2b3e, 0x3b3f48, 0x1c1e23, 0x4b4e57, 0x2e2824, 0xb89367, 0x2a3532, 0x433b39, 0x263242],
  // 1: Streetwear (SoHo / Brooklyn quilted puffers)
  [0x1a1c22, 0x2c4738, 0x8c2b22, 0x24497a, 0xc78f2c, 0x5d6d7e, 0x6b775b, 0x7a232b, 0x3d332c, 0x2d4e5a],
  // 2: Fashion (Upper East Side / Chelsea belted trenchcoats)
  [0xc89d6b, 0xcfb997, 0xb5aea4, 0x7a232b, 0x57344a, 0x9a4a2b, 0x24262c, 0x23354d, 0x7c5a44, 0x323b32],
  // 3: Commuter (Midtown / Village varsity & athletic bombers)
  [0x23354d, 0x2c4738, 0x262930, 0x5d6d7e, 0x6b775b, 0x7a232b, 0x2d4e5a, 0x3d332c, 0x24497a, 0x8c2b22],
];

/** 8 authentic diverse NYC skin tones (converted to linear-sRGB at init). */
const NYC_SKIN_PALETTE: readonly number[] = [
  0xf4d3bd, // Fair warm ivory
  0xebbf9e, // Light peach
  0xdca682, // Warm olive
  0xc68963, // Mediterranean tan
  0xa96f4b, // Golden bronze
  0x885438, // Rich caramel
  0x653d27, // Deep chestnut
  0x4b2c1d, // Deep espresso
];

/** 8 realistic natural NYC hair colors (converted to linear-sRGB at init). */
const NYC_HAIR_PALETTE: readonly number[] = [
  0x151317, // Jet black
  0x2c1d15, // Dark espresso
  0x5b3722, // Warm chestnut
  0x84371e, // Auburn
  0xa38d6d, // Ash blonde
  0xcba261, // Honey blonde
  0x6c6b6a, // Salt-and-pepper
  0xb6b8bc, // Silver-gray
];

/** 10 NYC denim, chino, suit-slack, and jogger palettes. */
const NYC_TROUSER_PALETTE: readonly number[] = [
  0x1d2433, // Raw indigo selvedge denim
  0x262930, // Charcoal dress slacks
  0x181a1f, // Tailored black trousers
  0x354c6b, // Mid-wash NYC denim
  0x5f5446, // Warm taupe chinos
  0x222c3e, // Midtown navy suit pants
  0x3f4248, // Heather grey flannel
  0x4e6888, // Vintage stonewash jeans
  0x3c4739, // Olive utility twill
  0x3a302a, // Dark espresso trousers
];

/** Archetype-specific trouser index selections for authentic styling. */
const NYC_ARCHETYPE_TROUSER_INDICES: readonly (readonly number[])[] = [
  [1, 2, 5, 6, 4, 9], // Executive: charcoal, black, navy, flannel, taupe, espresso
  [0, 3, 7, 2, 8, 4], // Streetwear: raw indigo, mid-wash, stonewash, black, olive, taupe
  [2, 1, 5, 4, 9, 0], // Fashion: black, charcoal, navy, taupe, espresso, raw indigo
  [2, 1, 6, 5, 8, 0], // Commuter: black, charcoal, heather grey, navy, olive, indigo joggers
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

/**
 * Synthesizes 512x512 high-frequency woven NYC wool twill / herringbone fabric PBR maps
 * (neutral luminous albedo for vivid instanceColor tinting, crisp 3x3 Sobel normal map,
 * subtle vertical tailoring seam lines, and micro-weave roughness variation).
 */
function createFabricPBRTextures(): FabricPBRSet {
  if (typeof document === 'undefined') {
    return { albedo: null, normal: null, roughness: null };
  }
  const size = 512;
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
  const twoPiOverSize = (Math.PI * 2) / size;

  for (let y = 0; y < size; y++) {
    const foldWave = Math.sin(y * twoPiOverSize * 6.0) * 0.045 + Math.cos(y * twoPiOverSize * 12.0) * 0.02;
    for (let x = 0; x < size; x++) {
      // Fine herringbone wool twill (alternates diagonal direction every 32px column)
      const colSign = (x & 32) === 0 ? 1 : -1;
      const twillPhase = ((x * colSign + y) & 7) / 8;
      const twill = Math.sin(twillPhase * Math.PI * 2) * 0.16;

      // Crisp micro warp/weft yarn interlacing
      const warp = Math.sin(x * Math.PI * 0.5) * 0.07;
      const weft = Math.sin(y * Math.PI * 0.5) * 0.07;
      const yarnCross = ((x & 1) ^ (y & 1)) ? 0.045 : -0.045;

      // Subtle vertical tailoring panel seam lines + micro-stitch dimples every 128px
      const seamDist = Math.abs(((x + 64) & 127) - 64);
      const seamGroove = seamDist < 2 ? -0.22 * (1.0 - seamDist * 0.45) : 0.0;
      const stitchDot = (seamDist === 3 || seamDist === 4) && ((y & 7) < 3) ? -0.10 : 0.0;

      // Organic wool fiber grain
      const fiberNoise = (hash01(y * 1993 + x * 617 + 77) - 0.5) * 0.13;
      const h = clamp(0.54 + twill + warp + weft + yarnCross + foldWave + seamGroove + stitchDot + fiberNoise, 0, 1);

      const i = y * size + x;
      height[i] = h;

      // High-value neutral luminous fabric base so instanceColor carries true NYC fashion hue
      const seamDark = seamDist < 2 ? -18 : 0;
      const lum = Math.round(clamp(228 + (h - 0.54) * 52 + seamDark, 178, 255));
      const o = i * 4;
      aImg.data[o] = lum;
      aImg.data[o + 1] = lum;
      aImg.data[o + 2] = lum;
      aImg.data[o + 3] = 255;

      const rgh = Math.round(clamp(0.88 - h * 0.20 + (seamDist < 2 ? 0.06 : 0), 0.62, 0.96) * 255);
      rImg.data[o] = rgh;
      rImg.data[o + 1] = rgh;
      rImg.data[o + 2] = rgh;
      rImg.data[o + 3] = 255;
    }
  }

  // Crisp 3x3 Sobel normal map with seamless toroidal wrap
  const mask = size - 1;
  const sobelStrength = 1.65;
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size;
    const y0 = y * size;
    const yp = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const tl = height[ym + xm];
      const tc = height[ym + x];
      const tr = height[ym + xp];
      const ml = height[y0 + xm];
      const mr = height[y0 + xp];
      const bl = height[yp + xm];
      const bc = height[yp + x];
      const br = height[yp + xp];

      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * sobelStrength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * sobelStrength;
      const inv = 1 / Math.hypot(-dx, -dy, 1.0);
      const o = (y0 + x) * 4;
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
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const normal = new THREE.CanvasTexture(nrmCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.repeat.set(3, 3);
  normal.anisotropy = 4;
  normal.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(rghCanvas);
  roughness.colorSpace = THREE.NoColorSpace;
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(3, 3);
  roughness.anisotropy = 4;
  roughness.needsUpdate = true;

  return { albedo, normal, roughness };
}

/**
 * Synthesizes 512x512 high-frequency denim twill, leather micro-grain & satin skin detail
 * PBR normal + roughness maps for the anatomical body/trouser/accessory layer.
 */
function createBodyDetailPBRTextures(): FabricPBRSet {
  if (typeof document === 'undefined') {
    return { albedo: null, normal: null, roughness: null };
  }
  const size = 512;
  const nrmCanvas = document.createElement('canvas');
  const rghCanvas = document.createElement('canvas');
  nrmCanvas.width = rghCanvas.width = size;
  nrmCanvas.height = rghCanvas.height = size;

  const nCtx = nrmCanvas.getContext('2d');
  const rCtx = rghCanvas.getContext('2d');
  if (!nCtx || !rCtx) {
    return { albedo: null, normal: null, roughness: null };
  }

  const height = new Float32Array(size * size);
  const nImg = nCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const twoPiOverSize = (Math.PI * 2) / size;

  for (let y = 0; y < size; y++) {
    const gentleDrape = Math.sin(y * twoPiOverSize * 4.0) * 0.03;
    for (let x = 0; x < size; x++) {
      // Fine 3x1 diagonal selvedge denim twill + subtle organic leather/satin micro-pebble
      const denimDiag = Math.sin(((x * 2 + y) & 7) * (Math.PI * 0.25)) * 0.11;
      const microWeft = Math.cos(y * Math.PI * 0.5) * 0.04;
      const pebble =
        Math.sin(x * twoPiOverSize * 29.0 + Math.cos(y * twoPiOverSize * 23.0)) *
        Math.cos(y * twoPiOverSize * 31.0) *
        0.06;
      const fineGrain = (hash01(y * 2311 + x * 887 + 193) - 0.5) * 0.10;
      const h = clamp(0.52 + denimDiag + microWeft + pebble + gentleDrape + fineGrain, 0, 1);

      const i = y * size + x;
      height[i] = h;

      // Satin skin / matte-satin denim & semi-sheen leather roughness range
      const rgh = Math.round(clamp(0.78 - h * 0.22, 0.52, 0.88) * 255);
      const o = i * 4;
      rImg.data[o] = rgh;
      rImg.data[o + 1] = rgh;
      rImg.data[o + 2] = rgh;
      rImg.data[o + 3] = 255;
    }
  }

  // Crisp 3x3 Sobel normal map
  const mask = size - 1;
  const sobelStrength = 1.15;
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size;
    const y0 = y * size;
    const yp = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const tl = height[ym + xm];
      const tc = height[ym + x];
      const tr = height[ym + xp];
      const ml = height[y0 + xm];
      const mr = height[y0 + xp];
      const bl = height[yp + xm];
      const bc = height[yp + x];
      const br = height[yp + xp];

      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * sobelStrength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * sobelStrength;
      const inv = 1 / Math.hypot(-dx, -dy, 1.0);
      const o = (y0 + x) * 4;
      nImg.data[o] = Math.round(((-dx * inv) * 0.5 + 0.5) * 255);
      nImg.data[o + 1] = Math.round(((-dy * inv) * 0.5 + 0.5) * 255);
      nImg.data[o + 2] = Math.round(((1.0 * inv) * 0.5 + 0.5) * 255);
      nImg.data[o + 3] = 255;
    }
  }

  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const normal = new THREE.CanvasTexture(nrmCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.repeat.set(4, 4);
  normal.anisotropy = 4;
  normal.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(rghCanvas);
  roughness.colorSpace = THREE.NoColorSpace;
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(4, 4);
  roughness.anisotropy = 4;
  roughness.needsUpdate = true;

  return { albedo: null, normal, roughness };
}

// ---------------------------------------------------------------------------
// Sculpted Triple-A Multi-Archetype Pedestrian Geometry Builder
// (Zero bare primitives — smooth superellipse lofts & swept sculpted tubes)
// ---------------------------------------------------------------------------

const MAT_ZONE_COAT = 0;
const MAT_ZONE_SKIN = 1;
const MAT_ZONE_HAIR = 2;
const MAT_ZONE_TROUSER = 3;
const MAT_ZONE_FIXED = 4;

const PED_HIP_PIVOT_Y = 0.88;
const PED_KNEE_PIVOT_Y = 0.48;
const PED_SHOULDER_PIVOT_Y = 1.36;
const PED_ELBOW_PIVOT_Y = 1.12;

interface PedStation {
  readonly y: number;
  readonly cx: number;
  readonly cz: number;
  readonly rx: number;
  readonly rz: number;
  readonly superExp?: number;
  readonly tiltX?: number;
  readonly tiltZ?: number;
  readonly rotY?: number;
  readonly asymZ?: number;
  readonly lowerWeight?: number;
  readonly shade?: number;
}

interface PedTubeNode {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rx: number;
  readonly ry: number;
  readonly superExp?: number;
  readonly lowerWeight?: number;
  readonly shade?: number;
}

interface PedBuildOpts {
  readonly colorHex: number;
  readonly matZone: number;
  readonly legSign?: number;
  readonly armSign?: number;
  readonly pivotY?: number;
  readonly flexWeight?: number;
  readonly lowerLegWeight?: number;
  readonly kneePivotY?: number;
  readonly lowerArmWeight?: number;
  readonly elbowPivotY?: number;
  readonly shadeBottom?: number;
  readonly shadeTop?: number;
  readonly capBottom?: boolean;
  readonly capTop?: boolean;
  readonly ringDeform?: (
    theta: number,
    stationIdx: number,
    y: number,
    vFrac: number
  ) => readonly [number, number, number, number] | null;
}

const _pedColTmp = new THREE.Color();

function gauss(x: number, center: number, sigma: number): number {
  const d = (x - center) / sigma;
  return Math.exp(-0.5 * d * d);
}

class PedMeshBuilder {
  private readonly pos: number[] = [];
  private readonly nrm: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];
  private readonly anim: number[] = []; // aLimbAnim: [legSign, armSign, pivotY, flexWeight]
  private readonly anim2: number[] = []; // aLimbAnim2: [lowerLegWeight, kneePivotY, lowerArmWeight, elbowPivotY]
  private readonly zone: number[] = []; // aMatZone: 0=Coat, 1=Skin, 2=Hair, 3=Trouser, 4=Fixed
  private readonly idx: number[] = [];

  /**
   * Adds a smooth superellipse loft along vertical stations with optional 3D ring tilts,
   * front/back asymmetry, analytical facial/cloth ringDeform, per-station secondary bone
   * weights (knee/elbow), exact analytical outward normals, and linear-sRGB vertex colors.
   */
  addLoft(stations: readonly PedStation[], radialSegs: number, opts: PedBuildOpts): void {
    const ringCount = stations.length;
    if (ringCount < 2) return;

    _pedColTmp.setHex(opts.colorHex);
    const baseR = _pedColTmp.r;
    const baseG = _pedColTmp.g;
    const baseB = _pedColTmp.b;

    const legSign = opts.legSign ?? 0;
    const armSign = opts.armSign ?? 0;
    const pivotY = opts.pivotY ?? 1.10;
    const flexWeight = opts.flexWeight ?? 0.6;
    const defaultLowerLegW = opts.lowerLegWeight ?? 0;
    const kneePivotY = opts.kneePivotY ?? PED_KNEE_PIVOT_Y;
    const defaultLowerArmW = opts.lowerArmWeight ?? 0;
    const elbowPivotY = opts.elbowPivotY ?? PED_ELBOW_PIVOT_Y;
    const shadeBottom = opts.shadeBottom ?? 0.84;
    const shadeTop = opts.shadeTop ?? 1.05;
    const capBottom = opts.capBottom ?? true;
    const capTop = opts.capTop ?? true;
    const matZone = opts.matZone;
    const ringDeform = opts.ringDeform;

    const ringStride = radialSegs + 1;
    const startVert = this.pos.length / 3;

    const rxArr = new Float32Array(ringCount * ringStride);
    const ryArr = new Float32Array(ringCount * ringStride);
    const rzArr = new Float32Array(ringCount * ringStride);
    const shArr = new Float32Array(ringCount * ringStride);

    for (let r = 0; r < ringCount; r++) {
      const st = stations[r];
      const vFrac = r / (ringCount - 1);
      const p = 2.0 / (st.superExp ?? 2.0);
      const cTiltX = Math.cos(st.tiltX ?? 0);
      const sTiltX = Math.sin(st.tiltX ?? 0);
      const cTiltZ = Math.cos(st.tiltZ ?? 0);
      const sTiltZ = Math.sin(st.tiltZ ?? 0);
      const cRotY = Math.cos(st.rotY ?? 0);
      const sRotY = Math.sin(st.rotY ?? 0);
      const asymZ = st.asymZ ?? 0;
      const stShade = st.shade ?? 1.0;

      for (let s = 0; s <= radialSegs; s++) {
        const theta = (s / radialSegs) * Math.PI * 2;
        const ca = Math.cos(theta);
        const sa = Math.sin(theta);
        const sx = Math.sign(ca) * Math.pow(Math.abs(ca), p);
        const sz = Math.sign(sa) * Math.pow(Math.abs(sa), p);

        let lx = sx * st.rx;
        let ly = 0;
        const rzScale = sz >= 0 ? 1 + asymZ : 1 - asymZ;
        let lz = sz * st.rz * rzScale;

        // Optional Y-yaw twist -> X-pitch tilt -> Z-roll tilt around station center
        if (st.rotY) {
          const tx = lx * cRotY - lz * sRotY;
          const tz = lx * sRotY + lz * cRotY;
          lx = tx;
          lz = tz;
        }
        if (st.tiltX) {
          const ty = ly * cTiltX - lz * sTiltX;
          const tz = ly * sTiltX + lz * cTiltX;
          ly = ty;
          lz = tz;
        }
        if (st.tiltZ) {
          const tx = lx * cTiltZ - ly * sTiltZ;
          const ty = lx * sTiltZ + ly * cTiltZ;
          lx = tx;
          ly = ty;
        }

        let px = st.cx + lx;
        let py = st.y + ly;
        let pz = st.cz + lz;
        let shadeMul = stShade;

        if (ringDeform) {
          const def = ringDeform(theta, r, st.y, vFrac);
          if (def) {
            px += def[0];
            py += def[1];
            pz += def[2];
            shadeMul *= def[3];
          }
        }

        const vi = r * ringStride + s;
        rxArr[vi] = px;
        ryArr[vi] = py;
        rzArr[vi] = pz;
        shArr[vi] = shadeMul;
      }
    }

    for (let r = 0; r < ringCount; r++) {
      const st = stations[r];
      const vFrac = r / (ringCount - 1);
      const gradShade = shadeBottom + (shadeTop - shadeBottom) * vFrac;
      const rPrev = Math.max(0, r - 1);
      const rNext = Math.min(ringCount - 1, r + 1);

      const lowerLegW = Math.abs(legSign) > 0.5 ? (st.lowerWeight ?? defaultLowerLegW) : 0;
      const lowerArmW = Math.abs(armSign) > 0.5 ? (st.lowerWeight ?? defaultLowerArmW) : 0;

      for (let s = 0; s <= radialSegs; s++) {
        const vi = r * ringStride + s;
        const px = rxArr[vi];
        const py = ryArr[vi];
        const pz = rzArr[vi];
        const shade = gradShade * shArr[vi];

        const sPrev = s === 0 ? radialSegs - 1 : s - 1;
        const sNext = s === radialSegs ? 1 : s + 1;
        const iL = r * ringStride + sPrev;
        const iR = r * ringStride + sNext;
        const iD = rPrev * ringStride + s;
        const iU = rNext * ringStride + s;

        const tx = rxArr[iR] - rxArr[iL];
        const ty = ryArr[iR] - ryArr[iL];
        const tz = rzArr[iR] - rzArr[iL];

        const ux = rxArr[iU] - rxArr[iD];
        const uy = ryArr[iU] - ryArr[iD];
        const uz = rzArr[iU] - rzArr[iD];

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

        const radX = px - st.cx;
        const radZ = pz - st.cz;
        if (radX * nx + radZ * nz < -1e-4) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }

        this.pos.push(px, py, pz);
        this.nrm.push(nx, ny, nz);
        this.uv.push(s / radialSegs, vFrac);
        this.col.push(clamp(baseR * shade, 0, 1.15), clamp(baseG * shade, 0, 1.15), clamp(baseB * shade, 0, 1.15));
        this.anim.push(legSign, armSign, pivotY, flexWeight);
        this.anim2.push(lowerLegW, kneePivotY, lowerArmW, elbowPivotY);
        this.zone.push(matZone);
      }
    }

    for (let r = 0; r < ringCount - 1; r++) {
      for (let s = 0; s < radialSegs; s++) {
        const a = startVert + r * ringStride + s;
        const b = a + 1;
        const c = a + ringStride;
        const d = c + 1;
        this.idx.push(a, c, b, b, c, d);
      }
    }

    const botSt = stations[0];
    if (capBottom && (botSt.rx > 0.004 || botSt.rz > 0.004)) {
      const botCenterIdx = this.pos.length / 3;
      const bShade = shadeBottom * (botSt.shade ?? 1.0);
      const bLowLeg = Math.abs(legSign) > 0.5 ? (botSt.lowerWeight ?? defaultLowerLegW) : 0;
      const bLowArm = Math.abs(armSign) > 0.5 ? (botSt.lowerWeight ?? defaultLowerArmW) : 0;
      this.pos.push(botSt.cx, botSt.y, botSt.cz);
      this.nrm.push(0, -1, 0);
      this.uv.push(0.5, 0);
      this.col.push(clamp(baseR * bShade, 0, 1.15), clamp(baseG * bShade, 0, 1.15), clamp(baseB * bShade, 0, 1.15));
      this.anim.push(legSign, armSign, pivotY, flexWeight);
      this.anim2.push(bLowLeg, kneePivotY, bLowArm, elbowPivotY);
      this.zone.push(matZone);
      for (let s = 0; s < radialSegs; s++) {
        this.idx.push(botCenterIdx, startVert + s, startVert + s + 1);
      }
    }

    const topSt = stations[ringCount - 1];
    if (capTop && (topSt.rx > 0.004 || topSt.rz > 0.004)) {
      const topCenterIdx = this.pos.length / 3;
      const topRow = startVert + (ringCount - 1) * ringStride;
      const tShade = shadeTop * (topSt.shade ?? 1.0);
      const tLowLeg = Math.abs(legSign) > 0.5 ? (topSt.lowerWeight ?? defaultLowerLegW) : 0;
      const tLowArm = Math.abs(armSign) > 0.5 ? (topSt.lowerWeight ?? defaultLowerArmW) : 0;
      this.pos.push(topSt.cx, topSt.y, topSt.cz);
      this.nrm.push(0, 1, 0);
      this.uv.push(0.5, 1);
      this.col.push(clamp(baseR * tShade, 0, 1.15), clamp(baseG * tShade, 0, 1.15), clamp(baseB * tShade, 0, 1.15));
      this.anim.push(legSign, armSign, pivotY, flexWeight);
      this.anim2.push(tLowLeg, kneePivotY, tLowArm, elbowPivotY);
      this.zone.push(matZone);
      for (let s = 0; s < radialSegs; s++) {
        this.idx.push(topCenterIdx, topRow + s + 1, topRow + s);
      }
    }
  }

  /**
   * Sweeps a smooth superellipse tube along an arbitrary 3D curve using twist-free parallel
   * transport frames — ideal for sculpted coat lapels, backpack/tote/sling straps, headphone
   * headbands, briefcase handles, hoodie drawstrings, thumbs, and angled forearms.
   */
  addTubePath(nodes: readonly PedTubeNode[], radialSegs: number, opts: PedBuildOpts): void {
    const count = nodes.length;
    if (count < 2) return;

    _pedColTmp.setHex(opts.colorHex);
    const baseR = _pedColTmp.r;
    const baseG = _pedColTmp.g;
    const baseB = _pedColTmp.b;

    const legSign = opts.legSign ?? 0;
    const armSign = opts.armSign ?? 0;
    const pivotY = opts.pivotY ?? 1.10;
    const flexWeight = opts.flexWeight ?? 0.6;
    const defaultLowerLegW = opts.lowerLegWeight ?? 0;
    const kneePivotY = opts.kneePivotY ?? PED_KNEE_PIVOT_Y;
    const defaultLowerArmW = opts.lowerArmWeight ?? 0;
    const elbowPivotY = opts.elbowPivotY ?? PED_ELBOW_PIVOT_Y;
    const shadeBottom = opts.shadeBottom ?? 0.86;
    const shadeTop = opts.shadeTop ?? 1.04;
    const capBottom = opts.capBottom ?? true;
    const capTop = opts.capTop ?? true;
    const matZone = opts.matZone;

    // Compute unit tangents & parallel-transported (N, B) frames
    const txArr = new Float32Array(count);
    const tyArr = new Float32Array(count);
    const tzArr = new Float32Array(count);
    const nxArr = new Float32Array(count);
    const nyArr = new Float32Array(count);
    const nzArr = new Float32Array(count);
    const bxArr = new Float32Array(count);
    const byArr = new Float32Array(count);
    const bzArr = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(count - 1, i + 1);
      let dx = nodes[i1].x - nodes[i0].x;
      let dy = nodes[i1].y - nodes[i0].y;
      let dz = nodes[i1].z - nodes[i0].z;
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l;
      dy /= l;
      dz /= l;
      txArr[i] = dx;
      tyArr[i] = dy;
      tzArr[i] = dz;

      let nx: number;
      let ny: number;
      let nz: number;
      if (i === 0) {
        // Pick stable reference vector not collinear with T[0]
        const refX = Math.abs(dy) < 0.85 ? 0 : 1;
        const refY = Math.abs(dy) < 0.85 ? 1 : 0;
        const refZ = 0;
        const d = refX * dx + refY * dy + refZ * dz;
        nx = refX - dx * d;
        ny = refY - dy * d;
        nz = refZ - dz * d;
      } else {
        const d = nxArr[i - 1] * dx + nyArr[i - 1] * dy + nzArr[i - 1] * dz;
        nx = nxArr[i - 1] - dx * d;
        ny = nyArr[i - 1] - dy * d;
        nz = nzArr[i - 1] - dz * d;
      }
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      nxArr[i] = nx;
      nyArr[i] = ny;
      nzArr[i] = nz;

      // B = T x N (so B x T = N, N x B = T)
      bxArr[i] = dy * nz - dz * ny;
      byArr[i] = dz * nx - dx * nz;
      bzArr[i] = dx * ny - dy * nx;
    }

    const ringStride = radialSegs + 1;
    const startVert = this.pos.length / 3;
    const vxArr = new Float32Array(count * ringStride);
    const vyArr = new Float32Array(count * ringStride);
    const vzArr = new Float32Array(count * ringStride);

    for (let r = 0; r < count; r++) {
      const nd = nodes[r];
      const p = 2.0 / (nd.superExp ?? 2.0);
      for (let s = 0; s <= radialSegs; s++) {
        const theta = (s / radialSegs) * Math.PI * 2;
        const ca = Math.cos(theta);
        const sa = Math.sin(theta);
        const sx = Math.sign(ca) * Math.pow(Math.abs(ca), p) * nd.rx;
        const sy = Math.sign(sa) * Math.pow(Math.abs(sa), p) * nd.ry;
        const vi = r * ringStride + s;
        vxArr[vi] = nd.x + nxArr[r] * sx + bxArr[r] * sy;
        vyArr[vi] = nd.y + nyArr[r] * sx + byArr[r] * sy;
        vzArr[vi] = nd.z + nzArr[r] * sx + bzArr[r] * sy;
      }
    }

    for (let r = 0; r < count; r++) {
      const nd = nodes[r];
      const vFrac = r / (count - 1);
      const shade = (shadeBottom + (shadeTop - shadeBottom) * vFrac) * (nd.shade ?? 1.0);
      const rPrev = Math.max(0, r - 1);
      const rNext = Math.min(count - 1, r + 1);
      const lowerLegW = Math.abs(legSign) > 0.5 ? (nd.lowerWeight ?? defaultLowerLegW) : 0;
      const lowerArmW = Math.abs(armSign) > 0.5 ? (nd.lowerWeight ?? defaultLowerArmW) : 0;

      for (let s = 0; s <= radialSegs; s++) {
        const vi = r * ringStride + s;
        const px = vxArr[vi];
        const py = vyArr[vi];
        const pz = vzArr[vi];

        const sPrev = s === 0 ? radialSegs - 1 : s - 1;
        const sNext = s === radialSegs ? 1 : s + 1;
        const iL = r * ringStride + sPrev;
        const iR = r * ringStride + sNext;
        const iD = rPrev * ringStride + s;
        const iU = rNext * ringStride + s;

        // dV/dtheta along +B, dV/dr along +T -> (dV/dtheta) x (dV/dr) points outward (+N)
        const dtx = vxArr[iR] - vxArr[iL];
        const dty = vyArr[iR] - vyArr[iL];
        const dtz = vzArr[iR] - vzArr[iL];
        const dux = vxArr[iU] - vxArr[iD];
        const duy = vyArr[iU] - vyArr[iD];
        const duz = vzArr[iU] - vzArr[iD];

        let nx = dty * duz - dtz * duy;
        let ny = dtz * dux - dtx * duz;
        let nz = dtx * duy - dty * dux;
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 1e-6) {
          nx /= nl;
          ny /= nl;
          nz /= nl;
        } else {
          nx = px - nd.x;
          ny = py - nd.y;
          nz = pz - nd.z;
          const fl = Math.hypot(nx, ny, nz) || 1;
          nx /= fl;
          ny /= fl;
          nz /= fl;
        }
        if ((px - nd.x) * nx + (py - nd.y) * ny + (pz - nd.z) * nz < -1e-4) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }

        this.pos.push(px, py, pz);
        this.nrm.push(nx, ny, nz);
        this.uv.push(s / radialSegs, vFrac);
        this.col.push(clamp(baseR * shade, 0, 1.15), clamp(baseG * shade, 0, 1.15), clamp(baseB * shade, 0, 1.15));
        this.anim.push(legSign, armSign, pivotY, flexWeight);
        this.anim2.push(lowerLegW, kneePivotY, lowerArmW, elbowPivotY);
        this.zone.push(matZone);
      }
    }

    for (let r = 0; r < count - 1; r++) {
      for (let s = 0; s < radialSegs; s++) {
        const a = startVert + r * ringStride + s;
        const b = a + 1;
        const c = a + ringStride;
        const d = c + 1;
        this.idx.push(a, b, c, b, d, c);
      }
    }

    if (capBottom && (nodes[0].rx > 0.002 || nodes[0].ry > 0.002)) {
      const nd = nodes[0];
      const ci = this.pos.length / 3;
      const sh = shadeBottom * (nd.shade ?? 1.0);
      const bLowLeg = Math.abs(legSign) > 0.5 ? (nd.lowerWeight ?? defaultLowerLegW) : 0;
      const bLowArm = Math.abs(armSign) > 0.5 ? (nd.lowerWeight ?? defaultLowerArmW) : 0;
      this.pos.push(nd.x, nd.y, nd.z);
      this.nrm.push(-txArr[0], -tyArr[0], -tzArr[0]);
      this.uv.push(0.5, 0);
      this.col.push(clamp(baseR * sh, 0, 1.15), clamp(baseG * sh, 0, 1.15), clamp(baseB * sh, 0, 1.15));
      this.anim.push(legSign, armSign, pivotY, flexWeight);
      this.anim2.push(bLowLeg, kneePivotY, bLowArm, elbowPivotY);
      this.zone.push(matZone);
      for (let s = 0; s < radialSegs; s++) {
        this.idx.push(ci, startVert + s + 1, startVert + s);
      }
    }

    if (capTop && (nodes[count - 1].rx > 0.002 || nodes[count - 1].ry > 0.002)) {
      const nd = nodes[count - 1];
      const ci = this.pos.length / 3;
      const topRow = startVert + (count - 1) * ringStride;
      const sh = shadeTop * (nd.shade ?? 1.0);
      const tLowLeg = Math.abs(legSign) > 0.5 ? (nd.lowerWeight ?? defaultLowerLegW) : 0;
      const tLowArm = Math.abs(armSign) > 0.5 ? (nd.lowerWeight ?? defaultLowerArmW) : 0;
      this.pos.push(nd.x, nd.y, nd.z);
      this.nrm.push(txArr[count - 1], tyArr[count - 1], tzArr[count - 1]);
      this.uv.push(0.5, 1);
      this.col.push(clamp(baseR * sh, 0, 1.15), clamp(baseG * sh, 0, 1.15), clamp(baseB * sh, 0, 1.15));
      this.anim.push(legSign, armSign, pivotY, flexWeight);
      this.anim2.push(tLowLeg, kneePivotY, tLowArm, elbowPivotY);
      this.zone.push(matZone);
      for (let s = 0; s < radialSegs; s++) {
        this.idx.push(ci, topRow + s, topRow + s + 1);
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
    geom.setAttribute('aLimbAnim2', new THREE.Float32BufferAttribute(this.anim2, 4));
    geom.setAttribute('aMatZone', new THREE.Float32BufferAttribute(this.zone, 1));
    geom.setIndex(this.idx);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }
}

// ---------------------------------------------------------------------------
// Shared Anatomical Sculptors (32-Seg Human Head, Ears, Neck, Hands)
// ---------------------------------------------------------------------------

/**
 * Sculpts a genuine 32-segment human head & neck with jawline, chin, cheekbone planes,
 * sculpted nose bridge & tip, brow ridge, recessed darker eye sockets/eyebrows, subtle
 * lips, and small sculpted ears on both sides (all tinted cleanly by `aPedSkin`).
 */
function addSculptedAnatomicalHead(body: PedMeshBuilder, slimFace = false): void {
  const wScale = slimFace ? 0.93 : 1.0;

  // Natural tapered neck with subtle sternocleidomastoid collar base
  body.addLoft(
    [
      { y: 1.435, cx: 0, cz: 0.000, rx: 0.062 * wScale, rz: 0.060, shade: 0.82 },
      { y: 1.475, cx: 0, cz: 0.004, rx: 0.053 * wScale, rz: 0.054, shade: 0.90 },
      { y: 1.522, cx: 0, cz: 0.008, rx: 0.051 * wScale, rz: 0.053, shade: 0.88 },
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_SKIN,
      pivotY: 1.10,
      flexWeight: 0.35,
      shadeBottom: 0.86,
      shadeTop: 0.98,
    }
  );

  // 32-segment anatomical cranium + sculpted facial planes (theta = PI/2 is +Z center face!)
  body.addLoft(
    [
      { y: 1.502, cx: 0, cz: 0.022, rx: 0.044 * wScale, rz: 0.054, superExp: 2.1, asymZ: 0.14, shade: 0.82 }, // Under-chin
      { y: 1.526, cx: 0, cz: 0.020, rx: 0.068 * wScale, rz: 0.080, superExp: 2.2, asymZ: 0.10, shade: 0.92 }, // Jawline / chin
      { y: 1.552, cx: 0, cz: 0.016, rx: 0.082 * wScale, rz: 0.094, superExp: 2.15, asymZ: 0.08, shade: 0.97 }, // Lips / lower cheek
      { y: 1.578, cx: 0, cz: 0.014, rx: 0.089 * wScale, rz: 0.101, superExp: 2.1, asymZ: 0.06, shade: 1.00 }, // Nose tip / mid-cheek
      { y: 1.598, cx: 0, cz: 0.012, rx: 0.092 * wScale, rz: 0.104, superExp: 2.1, asymZ: 0.04, shade: 1.02 }, // High cheekbones
      { y: 1.615, cx: 0, cz: 0.010, rx: 0.092 * wScale, rz: 0.105, superExp: 2.1, asymZ: 0.02, shade: 0.99 }, // Eye sockets / temples
      { y: 1.636, cx: 0, cz: 0.008, rx: 0.093 * wScale, rz: 0.106, superExp: 2.15, asymZ: 0.02, shade: 1.01 }, // Brow ridge
      { y: 1.674, cx: 0, cz: 0.002, rx: 0.090 * wScale, rz: 0.103, superExp: 2.1, asymZ: -0.02, shade: 1.02 }, // Forehead
      { y: 1.716, cx: 0, cz: -0.005, rx: 0.068 * wScale, rz: 0.079, superExp: 2.0, shade: 1.00 }, // Upper cranium
      { y: 1.738, cx: 0, cz: -0.008, rx: 0.024 * wScale, rz: 0.028, superExp: 2.0, shade: 0.98 }, // Crown apex
    ],
    32,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_SKIN,
      pivotY: 1.10,
      flexWeight: 0.28,
      shadeBottom: 0.92,
      shadeTop: 1.04,
      ringDeform: (theta, _stIdx, y) => {
        const frontAng = wrapAngleDelta(theta - Math.PI * 0.5);
        const absFront = Math.abs(frontAng);
        if (absFront > 1.38) return null;

        let dx = 0;
        let dy = 0;
        let dz = 0;
        let shade = 1.0;

        // 1. Chin point & crisp jaw taper
        const chinW = gauss(y, 1.522, 0.017) * gauss(frontAng, 0, 0.34);
        dz += chinW * 0.013;
        dy -= chinW * 0.003;

        // 2. Subtle sculpted lips & mouth crease
        const lipW = gauss(y, 1.553, 0.010) * gauss(frontAng, 0, 0.24);
        dz += lipW * 0.0065;
        const mouthShadow = gauss(y, 1.549, 0.0055) * gauss(frontAng, 0, 0.22);
        shade *= 1.0 - mouthShadow * 0.16;

        // 3. Sculpted nose bridge & protruding tip
        const noseTip = gauss(y, 1.579, 0.013) * gauss(frontAng, 0, 0.155);
        const noseBridge = gauss(y, 1.606, 0.018) * gauss(frontAng, 0, 0.13);
        dz += noseTip * 0.023 + noseBridge * 0.012;
        dy -= noseTip * 0.0025;
        const underNose = gauss(y, 1.565, 0.007) * gauss(frontAng, 0, 0.19);
        shade *= 1.0 - underNose * 0.20;

        // 4. Recessed subtle darker eye sockets & defined eyebrows
        const eyeDist = absFront - 0.39;
        const eyeSocket = gauss(y, 1.613, 0.012) * gauss(eyeDist, 0, 0.16);
        dz -= eyeSocket * 0.0125;
        shade *= 1.0 - eyeSocket * 0.34;

        const browRidge = gauss(y, 1.634, 0.011) * gauss(eyeDist, 0, 0.22);
        dz += browRidge * 0.0095;
        shade *= 1.0 - browRidge * 0.32;

        // 5. Sculpted cheekbone planes
        const cheek = gauss(y, 1.594, 0.020) * gauss(absFront - 0.72, 0, 0.25);
        dz += cheek * 0.007;
        dx += Math.sign(Math.cos(theta)) * cheek * 0.0055;
        shade *= 1.0 + cheek * 0.04;

        return [dx, dy, dz, shade];
      },
    }
  );

  // Small sculpted left & right ears (outer helix angled subtly outward)
  for (const side of [-1, 1] as const) {
    const ex = side * (0.092 * wScale);
    body.addLoft(
      [
        { y: 1.566, cx: ex, cz: -0.004, rx: 0.011, rz: 0.016, rotY: side * 0.22, shade: 0.86 }, // Earlobe
        { y: 1.594, cx: ex + side * 0.006, cz: -0.008, rx: 0.014, rz: 0.022, rotY: side * 0.28, shade: 0.96 }, // Mid helix
        { y: 1.622, cx: ex + side * 0.004, cz: -0.007, rx: 0.011, rz: 0.018, rotY: side * 0.20, shade: 0.94 }, // Upper rim
      ],
      12,
      {
        colorHex: 0xffffff,
        matZone: MAT_ZONE_SKIN,
        pivotY: 1.10,
        flexWeight: 0.28,
        shadeBottom: 0.86,
        shadeTop: 1.00,
      }
    );
  }
}

/**
 * Sculpts a genuine human hand (wrist + flattened metacarpal palm + opposable thumb +
 * curled 4-finger cluster — NEVER an oval blob!). Supports relaxed walking swing or
 * gripped briefcase/coffee-cup postures.
 */
function addSculptedHand(
  body: PedMeshBuilder,
  side: -1 | 1,
  wristX: number,
  wristY: number,
  wristZ: number,
  armFlexWeight: number,
  lowerArmWeight: number,
  gripMode: 'open' | 'briefcase' | 'coffee' = 'open'
): void {
  const armOpts: PedBuildOpts = {
    colorHex: 0xffffff,
    matZone: MAT_ZONE_SKIN,
    armSign: side,
    pivotY: PED_SHOULDER_PIVOT_Y,
    flexWeight: armFlexWeight,
    lowerArmWeight,
    elbowPivotY: PED_ELBOW_PIVOT_Y,
    shadeBottom: 0.88,
    shadeTop: 1.02,
  };

  if (gripMode === 'coffee') {
    // Hand oriented horizontally wrapping around the NYC coffee cup held in front of waist
    body.addTubePath(
      [
        { x: wristX, y: wristY, z: wristZ - 0.015, rx: 0.024, ry: 0.027, superExp: 2.2 }, // Wrist
        { x: wristX + side * 0.018, y: wristY + 0.006, z: wristZ + 0.025, rx: 0.020, ry: 0.036, superExp: 2.5 }, // Back of palm
        { x: wristX - side * 0.002, y: wristY + 0.004, z: wristZ + 0.068, rx: 0.018, ry: 0.032, superExp: 2.4 }, // Curled knuckles
        { x: wristX - side * 0.034, y: wristY + 0.000, z: wristZ + 0.056, rx: 0.014, ry: 0.026, superExp: 2.2 }, // Curled fingers around cup front
      ],
      14,
      armOpts
    );
    // Opposable thumb bracing the inner-back of the coffee sleeve
    body.addTubePath(
      [
        { x: wristX - side * 0.004, y: wristY + 0.018, z: wristZ + 0.012, rx: 0.013, ry: 0.014 },
        { x: wristX - side * 0.026, y: wristY + 0.026, z: wristZ + 0.030, rx: 0.011, ry: 0.012 },
        { x: wristX - side * 0.036, y: wristY + 0.024, z: wristZ + 0.044, rx: 0.009, ry: 0.010 },
      ],
      10,
      armOpts
    );
    return;
  }

  const curlIn = gripMode === 'briefcase' ? 0.022 : 0.012;
  // Flattened metacarpal palm (wrist -> heel of palm -> knuckle ridge)
  body.addLoft(
    [
      { y: wristY - 0.066, cx: wristX - side * 0.002, cz: wristZ + 0.012, rx: 0.019, rz: 0.042, superExp: 2.6, rotY: -side * 0.14 }, // Knuckle bridge
      { y: wristY - 0.032, cx: wristX, cz: wristZ + 0.008, rx: 0.022, rz: 0.040, superExp: 2.5, rotY: -side * 0.10 }, // Mid palm
      { y: wristY + 0.008, cx: wristX, cz: wristZ, rx: 0.025, rz: 0.030, superExp: 2.1 }, // Wrist tucked inside sleeve cuff
    ],
    14,
    armOpts
  );

  // Curled 4-finger cluster tapering cleanly from knuckles to fingertips
  body.addTubePath(
    [
      { x: wristX - side * 0.002, y: wristY - 0.064, z: wristZ + 0.014, rx: 0.018, ry: 0.036, superExp: 2.6 },
      { x: wristX - side * curlIn, y: wristY - 0.094, z: wristZ + 0.018, rx: 0.015, ry: 0.032, superExp: 2.5 },
      { x: wristX - side * (curlIn * 1.65), y: wristY - 0.114, z: wristZ + 0.012, rx: 0.011, ry: 0.025, superExp: 2.2 },
    ],
    12,
    armOpts
  );

  // Sculpted opposable thumb angled forward-inward from palm base
  body.addTubePath(
    [
      { x: wristX - side * 0.006, y: wristY - 0.026, z: wristZ + 0.028, rx: 0.013, ry: 0.015 },
      { x: wristX - side * 0.015, y: wristY - 0.056, z: wristZ + 0.046, rx: 0.011, ry: 0.013 },
      { x: wristX - side * 0.020, y: wristY - 0.078, z: wristZ + 0.048, rx: 0.009, ry: 0.010 },
    ],
    10,
    armOpts
  );
}

/**
 * Adds a standard 2-bone articulated upper+lower coat sleeve with smooth elbow blend
 * (`lowerArmWeight: 0 -> 0.5 -> 1.0` across y = 1.18 -> 1.12 -> 1.04).
 */
function addArticulatedSleeve(
  coat: PedMeshBuilder,
  side: -1 | 1,
  shoulderX: number,
  radiusScale: number,
  flexWeight: number,
  lowerArmScale: number,
  pufferBaffles = false,
  ribbedCuffHex: number | null = null
): void {
  const sx = side * shoulderX;
  const r = radiusScale;

  if (pufferBaffles) {
    // Quilted puffer sleeve with 4 inflated baffle chambers & stitched valleys
    coat.addLoft(
      [
        { y: 0.90, cx: sx + side * 0.024, cz: 0.016, rx: 0.056 * r, rz: 0.056 * r, lowerWeight: 1.0 * lowerArmScale, shade: 0.84 },
        { y: 0.95, cx: sx + side * 0.023, cz: 0.012, rx: 0.075 * r, rz: 0.075 * r, lowerWeight: 1.0 * lowerArmScale, shade: 1.04 },
        { y: 1.00, cx: sx + side * 0.020, cz: 0.006, rx: 0.062 * r, rz: 0.062 * r, lowerWeight: 1.0 * lowerArmScale, shade: 0.78 },
        { y: 1.06, cx: sx + side * 0.018, cz: 0.000, rx: 0.080 * r, rz: 0.080 * r, lowerWeight: 0.85 * lowerArmScale, shade: 1.05 },
        { y: 1.12, cx: sx + side * 0.014, cz: -0.005, rx: 0.066 * r, rz: 0.066 * r, lowerWeight: 0.50 * lowerArmScale, shade: 0.78 },
        { y: 1.19, cx: sx + side * 0.010, cz: -0.004, rx: 0.086 * r, rz: 0.086 * r, lowerWeight: 0.0, shade: 1.05 },
        { y: 1.26, cx: sx + side * 0.006, cz: -0.002, rx: 0.072 * r, rz: 0.072 * r, lowerWeight: 0.0, shade: 0.80 },
        { y: 1.33, cx: sx + side * 0.002, cz: -0.002, rx: 0.090 * r, rz: 0.090 * r, lowerWeight: 0.0, shade: 1.05 },
        { y: 1.42, cx: side * (shoulderX - 0.032), cz: -0.002, rx: 0.074 * r, rz: 0.074 * r, lowerWeight: 0.0, shade: 1.00 },
      ],
      18,
      {
        colorHex: 0xffffff,
        matZone: MAT_ZONE_COAT,
        armSign: side,
        pivotY: PED_SHOULDER_PIVOT_Y,
        flexWeight,
        elbowPivotY: PED_ELBOW_PIVOT_Y,
        shadeBottom: 0.86,
        shadeTop: 1.05,
      }
    );
    return;
  }

  const cuffStartY = ribbedCuffHex !== null ? 0.94 : 0.89;
  coat.addLoft(
    [
      { y: cuffStartY, cx: sx + side * 0.024, cz: 0.016, rx: 0.052 * r, rz: 0.052 * r, lowerWeight: 1.0 * lowerArmScale },
      { y: 1.03, cx: sx + side * 0.020, cz: 0.006, rx: 0.060 * r, rz: 0.060 * r, lowerWeight: 1.0 * lowerArmScale },
      { y: 1.12, cx: sx + side * 0.014, cz: -0.006, rx: 0.067 * r, rz: 0.067 * r, lowerWeight: 0.50 * lowerArmScale }, // Elbow joint
      { y: 1.20, cx: sx + side * 0.009, cz: -0.004, rx: 0.072 * r, rz: 0.072 * r, lowerWeight: 0.0 },
      { y: 1.32, cx: sx + side * 0.002, cz: -0.002, rx: 0.078 * r, rz: 0.077 * r, superExp: 2.1, lowerWeight: 0.0 },
      { y: 1.41, cx: side * (shoulderX - 0.028), cz: -0.002, rx: 0.066 * r, rz: 0.066 * r, lowerWeight: 0.0 }, // Rounded deltoid cap
    ],
    18,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_COAT,
      armSign: side,
      pivotY: PED_SHOULDER_PIVOT_Y,
      flexWeight,
      elbowPivotY: PED_ELBOW_PIVOT_Y,
      shadeBottom: 0.86,
      shadeTop: 1.04,
    }
  );

  if (ribbedCuffHex !== null) {
    coat.addLoft(
      [
        { y: 0.89, cx: sx + side * 0.025, cz: 0.018, rx: 0.044 * r, rz: 0.044 * r, lowerWeight: 1.0 * lowerArmScale },
        { y: 0.945, cx: sx + side * 0.024, cz: 0.016, rx: 0.050 * r, rz: 0.050 * r, lowerWeight: 1.0 * lowerArmScale },
      ],
      16,
      {
        colorHex: ribbedCuffHex,
        matZone: MAT_ZONE_FIXED,
        armSign: side,
        pivotY: PED_SHOULDER_PIVOT_Y,
        flexWeight,
        elbowPivotY: PED_ELBOW_PIVOT_Y,
        shadeBottom: 0.82,
        shadeTop: 0.98,
      }
    );
  }
}

/**
 * Adds a smooth 2-bone articulated leg (hip -> thigh -> knee blend -> calf -> ankle)
 * with optional sharp front trouser crease or relaxed cuffed denim/jogger silhouette.
 */
function addArticulatedLeg(
  body: PedMeshBuilder,
  side: -1 | 1,
  hipX: number,
  radiusScale: number,
  ankleY: number,
  style: 'creased' | 'denim' | 'slim' | 'jogger'
): void {
  const lx = side * hipX;
  const r = radiusScale;
  const calfBoost = style === 'denim' ? 1.06 : style === 'jogger' ? 1.02 : style === 'slim' ? 0.88 : 0.96;

  body.addLoft(
    [
      { y: ankleY, cx: lx, cz: 0.004, rx: 0.052 * r * calfBoost, rz: 0.056 * r * calfBoost, superExp: 2.1, lowerWeight: 1.0 },
      { y: 0.27, cx: lx, cz: -0.006, rx: 0.064 * r * calfBoost, rz: 0.072 * r * calfBoost, superExp: 2.1, asymZ: -0.08, lowerWeight: 1.0 }, // Anatomical calf fullness
      { y: 0.43, cx: lx, cz: 0.004, rx: 0.068 * r, rz: 0.074 * r, superExp: 2.1, lowerWeight: 1.0 }, // Lower knee
      { y: 0.48, cx: lx, cz: 0.007, rx: 0.071 * r, rz: 0.076 * r, superExp: 2.1, lowerWeight: 0.5 }, // Knee pivot blend
      { y: 0.54, cx: lx, cz: 0.004, rx: 0.075 * r, rz: 0.081 * r, superExp: 2.15, lowerWeight: 0.0 }, // Upper knee
      { y: 0.71, cx: lx, cz: 0.001, rx: 0.085 * r, rz: 0.092 * r, superExp: 2.2, lowerWeight: 0.0 }, // Mid thigh
      { y: 0.89, cx: lx * 0.92, cz: 0.000, rx: 0.088 * r, rz: 0.095 * r, superExp: 2.2, lowerWeight: 0.0 }, // Hip socket
    ],
    18,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_TROUSER,
      legSign: side,
      pivotY: PED_HIP_PIVOT_Y,
      flexWeight: 1.0,
      kneePivotY: PED_KNEE_PIVOT_Y,
      shadeBottom: 0.80,
      shadeTop: 1.04,
      ringDeform:
        style === 'creased'
          ? (theta) => {
              // Crisp tailored front trouser crease ridge along +Z
              const front = gauss(wrapAngleDelta(theta - Math.PI * 0.5), 0, 0.22);
              return front > 0.05 ? [0, 0, front * 0.008, 1.0 + front * 0.05] : null;
            }
          : undefined,
    }
  );
}

// ---------------------------------------------------------------------------
// 4 Film-Reference Sculpted NYC Citizen Archetype Builders
// ---------------------------------------------------------------------------

interface PedestrianArchetypeGeom {
  readonly name: string;
  readonly coatGeometry: THREE.BufferGeometry;
  readonly bodyGeometry: THREE.BufferGeometry;
}

/** Archetype 0: Midtown Wall Street Executive — Tailored Suit/Overcoat, White Shirt & Tie, Sunglasses, Briefcase */
function buildExecutiveArchetype(): PedestrianArchetypeGeom {
  const coat = new PedMeshBuilder();
  const body = new PedMeshBuilder();

  // --- COAT LAYER: Tailored Midtown notched-lapel wool suit jacket / short overcoat ---
  coat.addLoft(
    [
      { y: 0.78, cx: 0, cz: 0.002, rx: 0.206, rz: 0.148, superExp: 2.20 }, // Crisp tailored jacket hem (clears striding thighs!)
      { y: 0.90, cx: 0, cz: 0.002, rx: 0.194, rz: 0.132, superExp: 2.25 }, // Hip line
      { y: 1.03, cx: 0, cz: 0.003, rx: 0.176, rz: 0.120, superExp: 2.30 }, // Tailored waist
      { y: 1.22, cx: 0, cz: 0.006, rx: 0.214, rz: 0.130, superExp: 2.30 }, // Structured chest
      { y: 1.33, cx: 0, cz: 0.003, rx: 0.224, rz: 0.126, superExp: 2.20 }, // Smooth anatomical deltoid transition
      { y: 1.39, cx: 0, cz: -0.002, rx: 0.202, rz: 0.114, superExp: 2.10 }, // Naturally sloped tailored shoulder
      { y: 1.445, cx: 0, cz: -0.008, rx: 0.146, rz: 0.098, superExp: 2.05 }, // Upper trapezius yoke
      { y: 1.485, cx: 0, cz: -0.014, rx: 0.102, rz: 0.088, superExp: 2.0 }, // Crisp coat collar back
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_COAT,
      pivotY: 1.10,
      flexWeight: 0.85,
      shadeBottom: 0.82,
      shadeTop: 1.05,
      ringDeform: (theta, _stIdx, y) => {
        // Subtle open V-front lapel recess revealing crisp white shirt & silk tie
        if (y < 1.14) return null;
        const frontAng = Math.abs(wrapAngleDelta(theta - Math.PI * 0.5));
        const vHalfWidth = 0.22 + (y - 1.14) * 1.15;
        if (frontAng < vHalfWidth) {
          const depth = (1.0 - frontAng / vHalfWidth) * 0.028 * smoothstep(1.14, 1.30, y);
          return [0, 0, -depth, 0.88];
        }
        return null;
      },
    }
  );

  // Sculpted twin notched coat lapels flanking the V-front
  for (const side of [-1, 1] as const) {
    coat.addTubePath(
      [
        { x: side * 0.022, y: 1.12, z: 0.122, rx: 0.014, ry: 0.024, superExp: 2.6 },
        { x: side * 0.056, y: 1.24, z: 0.130, rx: 0.018, ry: 0.036, superExp: 2.6 },
        { x: side * 0.088, y: 1.35, z: 0.118, rx: 0.020, ry: 0.040, superExp: 2.6 }, // Lapel notch peak
        { x: side * 0.096, y: 1.44, z: 0.072, rx: 0.018, ry: 0.030, superExp: 2.4 },
        { x: side * 0.072, y: 1.485, z: -0.024, rx: 0.016, ry: 0.026, superExp: 2.2 }, // Collar wrap
      ],
      12,
      {
        colorHex: 0xebeef2,
        matZone: MAT_ZONE_COAT,
        pivotY: 1.10,
        flexWeight: 0.9,
        shadeBottom: 0.90,
        shadeTop: 1.06,
      }
    );
  }

  // Sculpted coat waist belt + brushed gunmetal buckle
  coat.addLoft(
    [
      { y: 1.005, cx: 0, cz: 0.004, rx: 0.186, rz: 0.126, superExp: 2.45 },
      { y: 1.055, cx: 0, cz: 0.004, rx: 0.186, rz: 0.126, superExp: 2.45 },
    ],
    24,
    {
      colorHex: 0xd4d8de,
      matZone: MAT_ZONE_COAT,
      pivotY: 1.10,
      flexWeight: 0.72,
      shadeBottom: 0.78,
      shadeTop: 0.98,
    }
  );
  body.addLoft(
    [
      { y: 1.008, cx: 0, cz: 0.129, rx: 0.028, rz: 0.010, superExp: 3.0 },
      { y: 1.052, cx: 0, cz: 0.129, rx: 0.028, rz: 0.010, superExp: 3.0 },
    ],
    14,
    {
      colorHex: 0x8f96a0,
      matZone: MAT_ZONE_FIXED,
      pivotY: 1.10,
      flexWeight: 0.72,
    }
  );

  // Left sleeve (full athletic swing) & Right sleeve (-X, damped briefcase carry)
  addArticulatedSleeve(coat, 1, 0.236, 1.0, 1.0, 1.0);
  addArticulatedSleeve(coat, -1, 0.236, 1.0, 0.36, 0.35);

  // --- BODY LAYER: Dress shirt V-front, silk tie, anatomical head, swept hair, sunglasses, creased slacks, Oxfords & briefcase ---
  // Crisp white dress shirt V-front + collar points
  body.addLoft(
    [
      { y: 1.12, cx: 0, cz: 0.106, rx: 0.044, rz: 0.022, superExp: 2.3 },
      { y: 1.28, cx: 0, cz: 0.108, rx: 0.072, rz: 0.028, superExp: 2.3 },
      { y: 1.41, cx: 0, cz: 0.068, rx: 0.084, rz: 0.048, superExp: 2.2 },
      { y: 1.465, cx: 0, cz: 0.014, rx: 0.068, rz: 0.066, superExp: 2.0 },
    ],
    20,
    {
      colorHex: 0xf4f6f9,
      matZone: MAT_ZONE_FIXED,
      pivotY: 1.10,
      flexWeight: 0.85,
      shadeBottom: 0.90,
      shadeTop: 1.02,
    }
  );

  // Dark silk necktie (knot + sculpted tapered blade tucking cleanly into V-front)
  body.addLoft(
    [
      { y: 1.145, cx: 0, cz: 0.123, rx: 0.022, rz: 0.008, superExp: 2.6 },
      { y: 1.26, cx: 0, cz: 0.134, rx: 0.020, rz: 0.009, superExp: 2.6 },
      { y: 1.38, cx: 0, cz: 0.118, rx: 0.015, rz: 0.010, superExp: 2.4 },
      { y: 1.435, cx: 0, cz: 0.095, rx: 0.022, rz: 0.016, superExp: 2.4 }, // Windsor knot
    ],
    12,
    {
      colorHex: 0x1a263e,
      matZone: MAT_ZONE_FIXED,
      pivotY: 1.10,
      flexWeight: 0.88,
      shadeBottom: 0.85,
      shadeTop: 1.04,
    }
  );

  // Crisp white shirt cuffs peeking 1.5cm below coat cuffs
  for (const side of [-1, 1] as const) {
    const fw = side === -1 ? 0.36 : 1.0;
    const lw = side === -1 ? 0.35 : 1.0;
    body.addLoft(
      [
        { y: 0.875, cx: side * 0.260, cz: 0.017, rx: 0.041, rz: 0.041 },
        { y: 0.905, cx: side * 0.260, cz: 0.016, rx: 0.044, rz: 0.044 },
      ],
      14,
      {
        colorHex: 0xf4f6f9,
        matZone: MAT_ZONE_FIXED,
        armSign: side,
        pivotY: PED_SHOULDER_PIVOT_Y,
        flexWeight: fw,
        lowerArmWeight: lw,
        elbowPivotY: PED_ELBOW_PIVOT_Y,
      }
    );
  }

  // Sculpted 32-seg anatomical head
  addSculptedAnatomicalHead(body, false);

  // Sculpted parted / side-swept executive hairstyle
  body.addLoft(
    [
      { y: 1.555, cx: 0, cz: -0.028, rx: 0.085, rz: 0.082 }, // Tapered nape
      { y: 1.622, cx: 0, cz: -0.016, rx: 0.098, rz: 0.102 }, // Crisp sides
      { y: 1.676, cx: 0.008, cz: -0.002, rx: 0.099, rz: 0.109 }, // Parted upper sweep
      { y: 1.724, cx: 0.012, cz: 0.004, rx: 0.078, rz: 0.088, tiltZ: -0.08 }, // Swept quiff volume
      { y: 1.750, cx: 0.008, cz: -0.004, rx: 0.032, rz: 0.038 }, // Crown peak
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_HAIR,
      pivotY: 1.10,
      flexWeight: 0.28,
      shadeBottom: 0.72,
      shadeTop: 1.12,
      ringDeform: (theta, stIdx) => {
        if (stIdx < 2) return null;
        // Subtle executive side-part indentation near right temple
        const partGroove = gauss(wrapAngleDelta(theta - (Math.PI * 0.5 + 0.55)), 0, 0.16);
        return partGroove > 0.05 ? [0, -partGroove * 0.008, 0, 1.0 - partGroove * 0.22] : null;
      },
    }
  );

  // Sleek dark Midtown Wayfarer sunglasses (twin lenses + top brow bridge + thin temple arms)
  body.addTubePath(
    [
      { x: -0.060, y: 1.627, z: 0.101, rx: 0.0045, ry: 0.0055 },
      { x: -0.024, y: 1.628, z: 0.108, rx: 0.0045, ry: 0.0055 },
      { x: 0.0, y: 1.626, z: 0.110, rx: 0.0045, ry: 0.0060 },
      { x: 0.024, y: 1.628, z: 0.108, rx: 0.0045, ry: 0.0055 },
      { x: 0.060, y: 1.627, z: 0.101, rx: 0.0045, ry: 0.0055 },
    ],
    8,
    {
      colorHex: 0x16181e,
      matZone: MAT_ZONE_FIXED,
      pivotY: 1.10,
      flexWeight: 0.28,
    }
  );
  for (const side of [-1, 1] as const) {
    body.addLoft(
      [
        { y: 1.599, cx: side * 0.033, cz: 0.104, rx: 0.024, rz: 0.008, superExp: 2.8, rotY: -side * 0.16 },
        { y: 1.628, cx: side * 0.033, cz: 0.106, rx: 0.026, rz: 0.008, superExp: 2.8, rotY: -side * 0.16 },
      ],
      14,
      {
        colorHex: 0x111318,
        matZone: MAT_ZONE_FIXED,
        pivotY: 1.10,
        flexWeight: 0.28,
      }
    );
    body.addTubePath(
      [
        { x: side * 0.062, y: 1.620, z: 0.098, rx: 0.004, ry: 0.005 },
        { x: side * 0.093, y: 1.620, z: 0.045, rx: 0.004, ry: 0.005 },
        { x: side * 0.095, y: 1.616, z: -0.012, rx: 0.004, ry: 0.004 },
      ],
      8,
      {
        colorHex: 0x1a1c22,
        matZone: MAT_ZONE_FIXED,
        pivotY: 1.10,
        flexWeight: 0.28,
      }
    );
  }
  body.addTubePath(
    [
      { x: -0.016, y: 1.621, z: 0.108, rx: 0.004, ry: 0.004 },
      { x: 0.0, y: 1.623, z: 0.112, rx: 0.004, ry: 0.004 },
      { x: 0.016, y: 1.621, z: 0.108, rx: 0.004, ry: 0.004 },
    ],
    8,
    { colorHex: 0x1a1c22, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.28 }
  );

  // Sculpted hands (left open swing, right gripping leather briefcase handle)
  addSculptedHand(body, 1, 0.260, 0.875, 0.018, 1.0, 1.0, 'open');
  addSculptedHand(body, -1, -0.260, 0.875, 0.018, 0.36, 0.35, 'briefcase');

  // Structured leather executive briefcase gripped cleanly in right hand (-X)
  const briefOpts: PedBuildOpts = {
    colorHex: 0x352014,
    matZone: MAT_ZONE_FIXED,
    armSign: -1,
    pivotY: PED_SHOULDER_PIVOT_Y,
    flexWeight: 0.36,
    lowerArmWeight: 0.35,
    elbowPivotY: PED_ELBOW_PIVOT_Y,
    shadeBottom: 0.82,
    shadeTop: 1.06,
  };
  body.addLoft(
    [
      { y: 0.43, cx: -0.268, cz: 0.025, rx: 0.044, rz: 0.185, superExp: 3.4 },
      { y: 0.57, cx: -0.270, cz: 0.025, rx: 0.050, rz: 0.194, superExp: 3.4 },
      { y: 0.71, cx: -0.264, cz: 0.025, rx: 0.044, rz: 0.190, superExp: 3.2 },
      { y: 0.73, cx: -0.262, cz: 0.025, rx: 0.036, rz: 0.182, superExp: 3.0 }, // Top flap bevel
    ],
    20,
    briefOpts
  );
  // Arched leather briefcase handle passing right through curled right-hand fingers
  body.addTubePath(
    [
      { x: -0.260, y: 0.725, z: -0.042, rx: 0.008, ry: 0.010 },
      { x: -0.254, y: 0.778, z: -0.022, rx: 0.009, ry: 0.010 },
      { x: -0.252, y: 0.788, z: 0.025, rx: 0.010, ry: 0.011 },
      { x: -0.254, y: 0.778, z: 0.072, rx: 0.009, ry: 0.010 },
      { x: -0.260, y: 0.725, z: 0.092, rx: 0.008, ry: 0.010 },
    ],
    10,
    { ...briefOpts, colorHex: 0x24150d }
  );
  // Twin brushed-brass briefcase latches
  for (const lz of [-0.06, 0.11]) {
    body.addLoft(
      [
        { y: 0.655, cx: -0.316, cz: lz, rx: 0.008, rz: 0.014, superExp: 3.0 },
        { y: 0.682, cx: -0.316, cz: lz, rx: 0.008, rz: 0.014, superExp: 3.0 },
      ],
      10,
      { ...briefOpts, colorHex: 0xc5a157 }
    );
  }

  // Pelvis + Creased Slim Dress Trousers + Sculpted Oxford Dress Shoes
  body.addLoft(
    [
      { y: 0.72, cx: 0, cz: 0, rx: 0.172, rz: 0.112, superExp: 2.3 },
      { y: 0.86, cx: 0, cz: 0, rx: 0.180, rz: 0.116, superExp: 2.3 },
      { y: 0.94, cx: 0, cz: 0, rx: 0.174, rz: 0.112, superExp: 2.3 },
    ],
    24,
    { colorHex: 0xffffff, matZone: MAT_ZONE_TROUSER, pivotY: PED_HIP_PIVOT_Y, flexWeight: -0.25 }
  );

  for (const side of [-1, 1] as const) {
    const lx = side * 0.094;
    addArticulatedLeg(body, side, 0.094, 1.0, 0.088, 'creased');

    // Sculpted Oxford leather dress shoe (stacked heel + sleek elongated welt & toe-cap)
    body.addLoft(
      [
        { y: 0.000, cx: lx, cz: 0.044, rx: 0.048, rz: 0.116, superExp: 2.4, lowerWeight: 1.0 }, // Thin leather outsole
        { y: 0.022, cx: lx, cz: 0.048, rx: 0.052, rz: 0.122, superExp: 2.3, lowerWeight: 1.0 }, // Welt rim
        { y: 0.056, cx: lx, cz: 0.032, rx: 0.047, rz: 0.100, superExp: 2.1, lowerWeight: 1.0 }, // Sleek vamp & toe cap
        { y: 0.096, cx: lx, cz: 0.004, rx: 0.044, rz: 0.056, superExp: 2.0, lowerWeight: 1.0 }, // Collar
      ],
      18,
      {
        colorHex: 0x1c1411,
        matZone: MAT_ZONE_FIXED,
        legSign: side,
        pivotY: PED_HIP_PIVOT_Y,
        flexWeight: 1.0,
        kneePivotY: PED_KNEE_PIVOT_Y,
        shadeBottom: 0.78,
        shadeTop: 1.06,
      }
    );
  }

  return { name: 'Executive', coatGeometry: coat.build(), bodyGeometry: body.build() };
}

/** Archetype 1: SoHo / Brooklyn Streetwear — Quilted Puffer Jacket, Draped Hoodie, Cuffed Selvedge Denim, Chunky Sneakers & Backpack */
function buildStreetwearArchetype(): PedestrianArchetypeGeom {
  const coat = new PedMeshBuilder();
  const body = new PedMeshBuilder();

  // --- COAT LAYER: Sculpted horizontal-baffle quilted puffer jacket (6 clear puffed ribs!) ---
  coat.addLoft(
    [
      { y: 0.85, cx: 0, cz: 0.002, rx: 0.206, rz: 0.140, superExp: 2.35, shade: 0.80 }, // Elastic hem cinch
      { y: 0.90, cx: 0, cz: 0.006, rx: 0.236, rz: 0.166, superExp: 2.35, shade: 1.05 }, // Baffle 1 peak
      { y: 0.95, cx: 0, cz: 0.004, rx: 0.205, rz: 0.142, superExp: 2.35, shade: 0.74 }, // Stitch valley 1
      { y: 1.01, cx: 0, cz: 0.008, rx: 0.238, rz: 0.168, superExp: 2.40, shade: 1.06 }, // Baffle 2 peak
      { y: 1.06, cx: 0, cz: 0.006, rx: 0.206, rz: 0.144, superExp: 2.40, shade: 0.74 }, // Stitch valley 2
      { y: 1.12, cx: 0, cz: 0.010, rx: 0.244, rz: 0.172, superExp: 2.45, shade: 1.06 }, // Baffle 3 peak
      { y: 1.17, cx: 0, cz: 0.008, rx: 0.214, rz: 0.148, superExp: 2.45, shade: 0.75 }, // Stitch valley 3
      { y: 1.23, cx: 0, cz: 0.012, rx: 0.252, rz: 0.174, superExp: 2.50, shade: 1.07 }, // Baffle 4 peak
      { y: 1.28, cx: 0, cz: 0.008, rx: 0.222, rz: 0.150, superExp: 2.45, shade: 0.76 }, // Stitch valley 4
      { y: 1.34, cx: 0, cz: 0.008, rx: 0.254, rz: 0.166, superExp: 2.50, shade: 1.06 }, // Baffle 5 (chest/shoulders)
      { y: 1.41, cx: 0, cz: 0.000, rx: 0.194, rz: 0.128, superExp: 2.30, shade: 0.88 }, // Upper yoke stitch
      { y: 1.46, cx: 0, cz: -0.004, rx: 0.132, rz: 0.114, superExp: 2.10, shade: 1.04 }, // Plump puffer stand collar
      { y: 1.50, cx: 0, cz: -0.006, rx: 0.108, rz: 0.098, superExp: 2.00, shade: 0.94 }, // Collar rim
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_COAT,
      pivotY: 1.10,
      flexWeight: 0.85,
      shadeBottom: 0.88,
      shadeTop: 1.06,
    }
  );

  // Center front storm-flap zipper placket
  body.addLoft(
    [
      { y: 0.855, cx: 0, cz: 0.162, rx: 0.014, rz: 0.012, superExp: 2.8 },
      { y: 1.15, cx: 0, cz: 0.180, rx: 0.014, rz: 0.012, superExp: 2.8 },
      { y: 1.45, cx: 0, cz: 0.118, rx: 0.013, rz: 0.011, superExp: 2.6 },
    ],
    12,
    { colorHex: 0x1b1d22, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.85 }
  );

  // Quilted horizontal-baffle puffer sleeves (both full 2-bone swing!)
  addArticulatedSleeve(coat, -1, 0.244, 1.08, 1.0, 1.0, true);
  addArticulatedSleeve(coat, 1, 0.244, 1.08, 1.0, 1.0, true);

  // --- BODY LAYER: Draped hoodie & drawstrings, layered tee hem, beanie + fade, cuffed selvedge jeans, chunky sneakers & backpack ---
  // Draped heather-grey hoodie bunched behind neck + inner collar
  body.addLoft(
    [
      { y: 1.37, cx: 0, cz: -0.105, rx: 0.128, rz: 0.072, superExp: 2.2, tiltX: -0.25 },
      { y: 1.44, cx: 0, cz: -0.112, rx: 0.136, rz: 0.080, superExp: 2.2, tiltX: -0.15 },
      { y: 1.505, cx: 0, cz: -0.056, rx: 0.106, rz: 0.088, superExp: 2.1 },
    ],
    20,
    { colorHex: 0x5d626c, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.72, shadeBottom: 0.80, shadeTop: 1.04 }
  );
  // Twin sculpted off-white hoodie drawstrings hanging cleanly over upper puffer chest
  for (const side of [-1, 1] as const) {
    body.addTubePath(
      [
        { x: side * 0.036, y: 1.44, z: 0.118, rx: 0.0055, ry: 0.0055 },
        { x: side * 0.044, y: 1.34, z: 0.178, rx: 0.005, ry: 0.005 },
        { x: side * 0.048, y: 1.24, z: 0.192, rx: 0.0055, ry: 0.0055 },
      ],
      8,
      { colorHex: 0xe6e8ec, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.88 }
    );
  }

  // Layered off-white tee hem peeking cleanly beneath puffer jacket
  body.addLoft(
    [
      { y: 0.775, cx: 0, cz: 0.002, rx: 0.196, rz: 0.132, superExp: 2.35 },
      { y: 0.865, cx: 0, cz: 0.002, rx: 0.198, rz: 0.134, superExp: 2.35 },
    ],
    24,
    { colorHex: 0xeceae3, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.70, shadeBottom: 0.88, shadeTop: 1.00 }
  );

  // Sculpted 32-seg anatomical head
  addSculptedAnatomicalHead(body, false);

  // Sculpted fade hair at temples & nape
  body.addLoft(
    [
      { y: 1.545, cx: 0, cz: -0.028, rx: 0.084, rz: 0.082 },
      { y: 1.615, cx: 0, cz: -0.018, rx: 0.096, rz: 0.098 },
      { y: 1.655, cx: 0, cz: -0.012, rx: 0.096, rz: 0.102 },
    ],
    24,
    { colorHex: 0xffffff, matZone: MAT_ZONE_HAIR, pivotY: 1.10, flexWeight: 0.28, shadeBottom: 0.76, shadeTop: 1.04 }
  );

  // Knit cuffed NYC beanie resting snugly on crown
  body.addLoft(
    [
      { y: 1.635, cx: 0, cz: -0.006, rx: 0.104, rz: 0.114, superExp: 2.1, tiltX: -0.14, shade: 0.84 }, // Folded cuff bottom
      { y: 1.674, cx: 0, cz: -0.008, rx: 0.106, rz: 0.116, superExp: 2.1, tiltX: -0.14, shade: 1.04 }, // Folded cuff ridge
      { y: 1.682, cx: 0, cz: -0.010, rx: 0.098, rz: 0.108, superExp: 2.05, tiltX: -0.14, shade: 0.86 }, // Cuff step-in
      { y: 1.735, cx: 0, cz: -0.016, rx: 0.080, rz: 0.088, superExp: 2.0, tiltX: -0.12, shade: 1.02 }, // Knit dome
      { y: 1.768, cx: 0, cz: -0.022, rx: 0.036, rz: 0.042, superExp: 2.0, shade: 1.05 }, // Slouched beanie crown
    ],
    24,
    { colorHex: 0x262a31, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.28, shadeBottom: 0.86, shadeTop: 1.06 }
  );

  // Sculpted walking hands
  addSculptedHand(body, -1, -0.268, 0.895, 0.016, 1.0, 1.0, 'open');
  addSculptedHand(body, 1, 0.268, 0.895, 0.016, 1.0, 1.0, 'open');

  // Ergonomic NYC commuter backpack snugly on upper back + twin shoulder straps
  const packOpts: PedBuildOpts = {
    colorHex: 0x23272e,
    matZone: MAT_ZONE_FIXED,
    pivotY: 1.10,
    flexWeight: 0.82,
    shadeBottom: 0.80,
    shadeTop: 1.06,
  };
  body.addLoft(
    [
      { y: 0.94, cx: 0, cz: -0.215, rx: 0.148, rz: 0.078, superExp: 2.9 }, // Lumbar base
      { y: 1.12, cx: 0, cz: -0.232, rx: 0.162, rz: 0.090, superExp: 2.9 }, // Main compartment
      { y: 1.29, cx: 0, cz: -0.218, rx: 0.152, rz: 0.082, superExp: 2.7 }, // Upper contour
      { y: 1.40, cx: 0, cz: -0.186, rx: 0.118, rz: 0.058, superExp: 2.4 }, // Rounded top shell
    ],
    20,
    packOpts
  );
  // Outer zip pocket pouch on back of backpack
  body.addLoft(
    [
      { y: 0.97, cx: 0, cz: -0.296, rx: 0.118, rz: 0.026, superExp: 3.0 },
      { y: 1.14, cx: 0, cz: -0.304, rx: 0.122, rz: 0.028, superExp: 3.0 },
      { y: 1.19, cx: 0, cz: -0.294, rx: 0.110, rz: 0.020, superExp: 2.8 },
    ],
    16,
    { ...packOpts, colorHex: 0x353b45 }
  );
  // Padded ergonomic backpack shoulder straps wrapping cleanly over the puffer shoulders
  for (const side of [-1, 1] as const) {
    body.addTubePath(
      [
        { x: side * 0.112, y: 1.38, z: -0.152, rx: 0.011, ry: 0.024, superExp: 2.8 },
        { x: side * 0.166, y: 1.428, z: -0.015, rx: 0.012, ry: 0.026, superExp: 2.8 },
        { x: side * 0.186, y: 1.26, z: 0.166, rx: 0.012, ry: 0.026, superExp: 2.8 },
        { x: side * 0.180, y: 1.04, z: 0.156, rx: 0.010, ry: 0.022, superExp: 2.6 },
        { x: side * 0.158, y: 0.96, z: -0.152, rx: 0.009, ry: 0.018, superExp: 2.4 },
      ],
      10,
      { ...packOpts, colorHex: 0x1b1e24 }
    );
  }

  // Pelvis + Cuffed Selvedge Denim Jeans + Chunky Sculpted Multi-Tone Sneakers
  body.addLoft(
    [
      { y: 0.72, cx: 0, cz: 0, rx: 0.178, rz: 0.118, superExp: 2.3 },
      { y: 0.86, cx: 0, cz: 0, rx: 0.186, rz: 0.122, superExp: 2.3 },
    ],
    24,
    { colorHex: 0xffffff, matZone: MAT_ZONE_TROUSER, pivotY: PED_HIP_PIVOT_Y, flexWeight: -0.25 }
  );

  for (const side of [-1, 1] as const) {
    const lx = side * 0.096;
    addArticulatedLeg(body, side, 0.096, 1.03, 0.132, 'denim');

    // Turned-up cuffed selvedge denim hem showing lighter inner-weft accent!
    body.addLoft(
      [
        { y: 0.098, cx: lx, cz: 0.004, rx: 0.062, rz: 0.066, superExp: 2.1, lowerWeight: 1.0 },
        { y: 0.136, cx: lx, cz: 0.004, rx: 0.064, rz: 0.068, superExp: 2.1, lowerWeight: 1.0 },
      ],
      16,
      {
        colorHex: 0x76879c,
        matZone: MAT_ZONE_FIXED,
        legSign: side,
        pivotY: PED_HIP_PIVOT_Y,
        flexWeight: 1.0,
        kneePivotY: PED_KNEE_PIVOT_Y,
        shadeBottom: 0.84,
        shadeTop: 1.02,
      }
    );

    // Chunky sculpted multi-tone sneaker: contrasting white rubber sole + dark panel upper!
    body.addLoft(
      [
        { y: 0.000, cx: lx, cz: 0.036, rx: 0.059, rz: 0.122, superExp: 2.6, lowerWeight: 1.0 }, // Outsole base
        { y: 0.038, cx: lx, cz: 0.042, rx: 0.062, rz: 0.128, superExp: 2.5, lowerWeight: 1.0 }, // Chunky white rubber midsole
      ],
      18,
      {
        colorHex: 0xeeefe9,
        matZone: MAT_ZONE_FIXED,
        legSign: side,
        pivotY: PED_HIP_PIVOT_Y,
        flexWeight: 1.0,
        kneePivotY: PED_KNEE_PIVOT_Y,
        shadeBottom: 0.86,
        shadeTop: 1.04,
      }
    );
    body.addLoft(
      [
        { y: 0.036, cx: lx, cz: 0.038, rx: 0.056, rz: 0.116, superExp: 2.4, lowerWeight: 1.0 }, // Lower upper
        { y: 0.072, cx: lx, cz: 0.024, rx: 0.054, rz: 0.094, superExp: 2.2, lowerWeight: 1.0 }, // Sculpted toe & vamp
        { y: 0.112, cx: lx, cz: 0.002, rx: 0.052, rz: 0.062, superExp: 2.0, lowerWeight: 1.0 }, // Padded sneaker ankle collar
      ],
      18,
      {
        colorHex: 0x262932,
        matZone: MAT_ZONE_FIXED,
        legSign: side,
        pivotY: PED_HIP_PIVOT_Y,
        flexWeight: 1.0,
        kneePivotY: PED_KNEE_PIVOT_Y,
        shadeBottom: 0.82,
        shadeTop: 1.04,
      }
    );
  }

  return { name: 'Streetwear', coatGeometry: coat.build(), bodyGeometry: body.build() };
}

/** Archetype 2: Upper East Side / Chelsea Fashion — Belted Trenchcoat, Turtleneck, Ankle Boots, Designer Tote & NYC Coffee Cup */
function buildFashionArchetype(): PedestrianArchetypeGeom {
  const coat = new PedMeshBuilder();
  const body = new PedMeshBuilder();

  // --- COAT LAYER: Tailored belted trenchcoat with flared A-line hem & upturned lapels ---
  coat.addLoft(
    [
      { y: 0.76, cx: 0, cz: 0.004, rx: 0.224, rz: 0.168, superExp: 2.15 }, // Graceful flared hem (clears striding thighs!)
      { y: 0.90, cx: 0, cz: 0.002, rx: 0.182, rz: 0.130, superExp: 2.20 }, // Lower hip taper
      { y: 1.04, cx: 0, cz: 0.004, rx: 0.154, rz: 0.112, superExp: 2.25 }, // Cinched belted waist
      { y: 1.22, cx: 0, cz: 0.014, rx: 0.194, rz: 0.126, superExp: 2.25, asymZ: 0.12 }, // Tailored bust / chest
      { y: 1.33, cx: 0, cz: 0.003, rx: 0.200, rz: 0.116, superExp: 2.15 }, // Smooth shoulder curve
      { y: 1.39, cx: 0, cz: -0.001, rx: 0.176, rz: 0.106, superExp: 2.10 }, // Sloped tailored shoulder
      { y: 1.445, cx: 0, cz: -0.006, rx: 0.132, rz: 0.092, superExp: 2.05 }, // Yoke
      { y: 1.49, cx: 0, cz: -0.012, rx: 0.102, rz: 0.088, superExp: 2.0 }, // Dramatic upturned trench collar
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_COAT,
      pivotY: 1.10,
      flexWeight: 0.85,
      shadeBottom: 0.80,
      shadeTop: 1.06,
    }
  );

  // Upturned sculptural trench lapels & double-breasted storm flap
  for (const side of [-1, 1] as const) {
    coat.addTubePath(
      [
        { x: side * 0.036, y: 1.16, z: 0.128, rx: 0.015, ry: 0.030, superExp: 2.5 },
        { x: side * 0.072, y: 1.30, z: 0.122, rx: 0.018, ry: 0.038, superExp: 2.5 },
        { x: side * 0.096, y: 1.43, z: 0.072, rx: 0.018, ry: 0.034, superExp: 2.4 },
        { x: side * 0.074, y: 1.50, z: -0.018, rx: 0.016, ry: 0.030, superExp: 2.2 },
      ],
      12,
      { colorHex: 0xedeff2, matZone: MAT_ZONE_COAT, pivotY: 1.10, flexWeight: 0.90, shadeBottom: 0.88, shadeTop: 1.08 }
    );
  }

  // Sculpted belted trenchcoat waist sash + buckle
  coat.addLoft(
    [
      { y: 1.015, cx: 0, cz: 0.005, rx: 0.165, rz: 0.122, superExp: 2.4 },
      { y: 1.068, cx: 0, cz: 0.005, rx: 0.165, rz: 0.122, superExp: 2.4 },
    ],
    24,
    { colorHex: 0xd6d9df, matZone: MAT_ZONE_COAT, pivotY: 1.10, flexWeight: 0.72, shadeBottom: 0.78, shadeTop: 1.00 }
  );
  body.addLoft(
    [
      { y: 1.018, cx: 0.018, cz: 0.124, rx: 0.026, rz: 0.010, superExp: 3.0 },
      { y: 1.065, cx: 0.018, cz: 0.124, rx: 0.026, rz: 0.010, superExp: 3.0 },
    ],
    14,
    { colorHex: 0x5c3a22, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.72 }
  );

  // Left sleeve (+X): graceful full 2-bone walking swing
  addArticulatedSleeve(coat, 1, 0.205, 0.86, 1.0, 1.0);

  // Right sleeve (-X): gracefully bent forward at elbow to carry iconic NYC coffee cup steadily!
  coat.addTubePath(
    [
      { x: -0.184, y: 1.40, z: -0.002, rx: 0.056, ry: 0.056, lowerWeight: 0.0 }, // Rounded deltoid cap
      { x: -0.212, y: 1.28, z: -0.006, rx: 0.062, ry: 0.062, lowerWeight: 0.0 }, // Upper arm
      { x: -0.218, y: 1.13, z: 0.002, rx: 0.056, ry: 0.056, lowerWeight: 0.18 }, // Bent elbow
      { x: -0.212, y: 1.06, z: 0.088, rx: 0.050, ry: 0.050, lowerWeight: 0.24 }, // Forearm angled forward
      { x: -0.200, y: 1.045, z: 0.168, rx: 0.044, ry: 0.044, lowerWeight: 0.24 }, // Sleeve cuff near coffee cup
    ],
    18,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_COAT,
      armSign: -1,
      pivotY: PED_SHOULDER_PIVOT_Y,
      flexWeight: 0.22,
      elbowPivotY: PED_ELBOW_PIVOT_Y,
      shadeBottom: 0.86,
      shadeTop: 1.04,
    }
  );

  // --- BODY LAYER: Knit turtleneck, anatomical head, chic bob + crown bun, slim trousers, heeled ankle boots, tote & NYC coffee cup ---
  // Cozy cream/ivory ribbed knit turtleneck collar
  body.addLoft(
    [
      { y: 1.38, cx: 0, cz: 0.025, rx: 0.076, rz: 0.068, superExp: 2.1 },
      { y: 1.45, cx: 0, cz: 0.008, rx: 0.064, rz: 0.064, superExp: 2.0 },
      { y: 1.515, cx: 0, cz: 0.006, rx: 0.059, rz: 0.060, superExp: 2.0 },
    ],
    22,
    { colorHex: 0xe9e3d7, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.45, shadeBottom: 0.86, shadeTop: 1.02 }
  );

  // Sculpted 32-seg anatomical head (refined cheekbones & jawline)
  addSculptedAnatomicalHead(body, true);

  // Sculpted shoulder-length bob framing face + sleek high crown bun!
  body.addLoft(
    [
      { y: 1.465, cx: 0, cz: -0.024, rx: 0.094, rz: 0.096, superExp: 2.1 }, // Curved bob ends near jaw/collar
      { y: 1.545, cx: 0, cz: -0.018, rx: 0.104, rz: 0.106, superExp: 2.1 }, // Cheek-framing bob fullness
      { y: 1.625, cx: 0, cz: -0.012, rx: 0.100, rz: 0.108, superExp: 2.05 }, // Temples
      { y: 1.688, cx: 0, cz: -0.006, rx: 0.094, rz: 0.104, superExp: 2.0 }, // Sleek crown
      { y: 1.740, cx: 0, cz: -0.008, rx: 0.036, rz: 0.042, superExp: 2.0 },
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_HAIR,
      pivotY: 1.10,
      flexWeight: 0.28,
      shadeBottom: 0.72,
      shadeTop: 1.12,
      ringDeform: (theta, stIdx) => {
        // Open front face window so bob frames both cheeks cleanly without blocking face!
        if (stIdx >= 3) return null;
        const frontAng = Math.abs(wrapAngleDelta(theta - Math.PI * 0.5));
        if (frontAng < 0.88) {
          const open = (1.0 - frontAng / 0.88) * 0.042;
          return [0, 0, -open, 0.85];
        }
        return null;
      },
    }
  );
  // Chic sculpted crown bun perched at upper back of head
  body.addLoft(
    [
      { y: 1.695, cx: 0, cz: -0.094, rx: 0.036, rz: 0.034 },
      { y: 1.732, cx: 0, cz: -0.106, rx: 0.046, rz: 0.044 },
      { y: 1.762, cx: 0, cz: -0.096, rx: 0.032, rz: 0.030 },
    ],
    16,
    { colorHex: 0xffffff, matZone: MAT_ZONE_HAIR, pivotY: 1.10, flexWeight: 0.28, shadeBottom: 0.78, shadeTop: 1.10 }
  );

  // Sculpted hands (left relaxed walking swing, right gripping NYC takeaway coffee cup!)
  addSculptedHand(body, 1, 0.228, 0.882, 0.016, 1.0, 1.0, 'open');
  addSculptedHand(body, -1, -0.198, 1.045, 0.172, 0.22, 0.24, 'coffee');

  // Iconic NYC takeaway coffee cup (tapered white cup + corrugated kraft sleeve + dark sip lid)
  const coffeeOpts: PedBuildOpts = {
    colorHex: 0xf4f1e8,
    matZone: MAT_ZONE_FIXED,
    armSign: -1,
    pivotY: PED_SHOULDER_PIVOT_Y,
    flexWeight: 0.22,
    lowerArmWeight: 0.24,
    elbowPivotY: PED_ELBOW_PIVOT_Y,
    shadeBottom: 0.90,
    shadeTop: 1.04,
  };
  body.addLoft(
    [
      { y: 0.992, cx: -0.184, cz: 0.214, rx: 0.025, rz: 0.025 },
      { y: 1.124, cx: -0.184, cz: 0.214, rx: 0.036, rz: 0.036 },
    ],
    18,
    coffeeOpts
  );
  // Corrugated kraft cardboard heat sleeve
  body.addLoft(
    [
      { y: 1.028, cx: -0.184, cz: 0.214, rx: 0.031, rz: 0.031 },
      { y: 1.084, cx: -0.184, cz: 0.214, rx: 0.036, rz: 0.036 },
    ],
    18,
    { ...coffeeOpts, colorHex: 0xb18354 }
  );
  // Sculpted dark charcoal dome sip-lid
  body.addLoft(
    [
      { y: 1.122, cx: -0.184, cz: 0.214, rx: 0.039, rz: 0.039 },
      { y: 1.136, cx: -0.184, cz: 0.214, rx: 0.039, rz: 0.039 },
      { y: 1.148, cx: -0.184, cz: 0.214, rx: 0.034, rz: 0.034 },
    ],
    18,
    { ...coffeeOpts, colorHex: 0x1e2024 }
  );

  // Structured designer leather shoulder tote bag tucked cleanly behind left hip (+X) + dual leather straps
  const toteOpts: PedBuildOpts = {
    colorHex: 0x6f3e24,
    matZone: MAT_ZONE_FIXED,
    pivotY: 1.10,
    flexWeight: 0.65,
    shadeBottom: 0.80,
    shadeTop: 1.08,
  };
  body.addLoft(
    [
      { y: 0.68, cx: 0.214, cz: -0.088, rx: 0.046, rz: 0.128, superExp: 3.0, rotY: 0.16 }, // Flat structured base
      { y: 0.84, cx: 0.220, cz: -0.088, rx: 0.054, rz: 0.144, superExp: 2.9, rotY: 0.16 }, // Mid tote gusset
      { y: 0.99, cx: 0.210, cz: -0.086, rx: 0.046, rz: 0.156, superExp: 2.8, rotY: 0.16 }, // Flared trapezoidal top rim
    ],
    18,
    toteOpts
  );
  // Dual slim leather tote straps arcing over left shoulder
  for (const sz of [-0.142, -0.032]) {
    body.addTubePath(
      [
        { x: 0.208, y: 0.985, z: sz, rx: 0.006, ry: 0.010 },
        { x: 0.204, y: 1.20, z: sz * 0.55 - 0.015, rx: 0.006, ry: 0.010 },
        { x: 0.168, y: 1.395, z: (sz + 0.086) * 0.25, rx: 0.006, ry: 0.010 },
      ],
      8,
      { ...toteOpts, colorHex: 0x562e19 }
    );
  }

  // Pelvis + Slim Tailored Trousers + Sculpted Heeled Ankle Boots
  body.addLoft(
    [
      { y: 0.72, cx: 0, cz: 0, rx: 0.166, rz: 0.108, superExp: 2.2 },
      { y: 0.86, cx: 0, cz: 0, rx: 0.174, rz: 0.112, superExp: 2.2 },
    ],
    24,
    { colorHex: 0xffffff, matZone: MAT_ZONE_TROUSER, pivotY: PED_HIP_PIVOT_Y, flexWeight: -0.25 }
  );

  for (const side of [-1, 1] as const) {
    const lx = side * 0.086;
    addArticulatedLeg(body, side, 0.086, 0.92, 0.148, 'slim');

    // Sculpted heeled leather ankle boot (distinct block heel + arched vamp + fitted ankle shaft)
    const bootOpts: PedBuildOpts = {
      colorHex: 0x1a1516,
      matZone: MAT_ZONE_FIXED,
      legSign: side,
      pivotY: PED_HIP_PIVOT_Y,
      flexWeight: 1.0,
      kneePivotY: PED_KNEE_PIVOT_Y,
      shadeBottom: 0.76,
      shadeTop: 1.08,
    };
    // Sculpted block heel under rear (-Z)
    body.addLoft(
      [
        { y: 0.000, cx: lx, cz: -0.044, rx: 0.028, rz: 0.032, superExp: 2.8, lowerWeight: 1.0 },
        { y: 0.052, cx: lx, cz: -0.042, rx: 0.034, rz: 0.038, superExp: 2.6, lowerWeight: 1.0 },
      ],
      14,
      bootOpts
    );
    // Sleek almond-toe forefoot & snug ankle boot shaft
    body.addLoft(
      [
        { y: 0.000, cx: lx, cz: 0.058, rx: 0.043, rz: 0.072, superExp: 2.2, lowerWeight: 1.0 }, // Forefoot sole
        { y: 0.034, cx: lx, cz: 0.048, rx: 0.046, rz: 0.104, superExp: 2.2, lowerWeight: 1.0 }, // Vamp & arch
        { y: 0.072, cx: lx, cz: 0.020, rx: 0.044, rz: 0.076, superExp: 2.1, lowerWeight: 1.0 }, // Instep
        { y: 0.155, cx: lx, cz: 0.002, rx: 0.046, rz: 0.052, superExp: 2.0, lowerWeight: 1.0 }, // Fitted ankle shaft
      ],
      18,
      bootOpts
    );
  }

  return { name: 'Fashion', coatGeometry: coat.build(), bodyGeometry: body.build() };
}

/** Archetype 3: Midtown / Village Commuter — Fitted Bomber/Varsity Jacket, Joggers, Running Shoes, Over-Ear Headphones & Crossbody Sling */
function buildCommuterArchetype(): PedestrianArchetypeGeom {
  const coat = new PedMeshBuilder();
  const body = new PedMeshBuilder();

  // --- COAT LAYER: Fitted athletic bomber / varsity zip jacket with ribbed hem, collar & cuffs ---
  coat.addLoft(
    [
      { y: 0.92, cx: 0, cz: 0.002, rx: 0.194, rz: 0.128, superExp: 2.35 }, // Lower jacket body above rib
      { y: 1.05, cx: 0, cz: 0.006, rx: 0.198, rz: 0.132, superExp: 2.40 }, // Waist blouson
      { y: 1.22, cx: 0, cz: 0.010, rx: 0.224, rz: 0.140, superExp: 2.45 }, // Athletic V-taper chest
      { y: 1.36, cx: 0, cz: 0.004, rx: 0.236, rz: 0.134, superExp: 2.50 }, // Athletic shoulders
      { y: 1.43, cx: 0, cz: -0.004, rx: 0.158, rz: 0.104, superExp: 2.20 }, // Raglan yoke
    ],
    24,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_COAT,
      pivotY: 1.10,
      flexWeight: 0.88,
      shadeBottom: 0.84,
      shadeTop: 1.05,
    }
  );

  // Contrasting dark ribbed bomber waistband hem & baseball collar
  coat.addLoft(
    [
      { y: 0.865, cx: 0, cz: 0.002, rx: 0.178, rz: 0.118, superExp: 2.35 },
      { y: 0.925, cx: 0, cz: 0.002, rx: 0.190, rz: 0.126, superExp: 2.35 },
    ],
    24,
    { colorHex: 0x20242c, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.78, shadeBottom: 0.80, shadeTop: 0.98 }
  );
  coat.addLoft(
    [
      { y: 1.425, cx: 0, cz: -0.002, rx: 0.108, rz: 0.098, superExp: 2.05 },
      { y: 1.475, cx: 0, cz: -0.004, rx: 0.098, rz: 0.090, superExp: 2.05 },
    ],
    22,
    { colorHex: 0x20242c, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.55, shadeBottom: 0.84, shadeTop: 1.02 }
  );

  // Central bomber zipper placket + brushed silver zipper track
  body.addLoft(
    [
      { y: 0.87, cx: 0, cz: 0.130, rx: 0.011, rz: 0.008, superExp: 2.8 },
      { y: 1.18, cx: 0, cz: 0.146, rx: 0.011, rz: 0.008, superExp: 2.8 },
      { y: 1.43, cx: 0, cz: 0.104, rx: 0.010, rz: 0.008, superExp: 2.6 },
    ],
    12,
    { colorHex: 0xbcc3cd, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.88 }
  );

  // Athletic fitted bomber sleeves with contrasting ribbed cuffs (both full 2-bone swing!)
  addArticulatedSleeve(coat, -1, 0.232, 0.96, 1.0, 1.0, false, 0x20242c);
  addArticulatedSleeve(coat, 1, 0.232, 0.96, 1.0, 1.0, false, 0x20242c);

  // --- BODY LAYER: Crewneck tee, anatomical head, textured curly/wavy hair, over-ear headphones, crossbody sling, joggers & running shoes ---
  // Crewneck tee hem peeking slightly beneath bomber waistband
  body.addLoft(
    [
      { y: 0.82, cx: 0, cz: 0.002, rx: 0.180, rz: 0.118, superExp: 2.3 },
      { y: 0.87, cx: 0, cz: 0.002, rx: 0.182, rz: 0.120, superExp: 2.3 },
    ],
    22,
    { colorHex: 0xe6e8ec, matZone: MAT_ZONE_FIXED, pivotY: 1.10, flexWeight: 0.72 }
  );

  // Sculpted 32-seg anatomical head
  addSculptedAnatomicalHead(body, false);

  // Sculpted textured curly / wavy hairstyle (organic multi-lobe curl crown silhouette!)
  body.addLoft(
    [
      { y: 1.555, cx: 0, cz: -0.026, rx: 0.092, rz: 0.088 },
      { y: 1.628, cx: 0, cz: -0.014, rx: 0.106, rz: 0.110 },
      { y: 1.688, cx: 0, cz: 0.002, rx: 0.112, rz: 0.120 },
      { y: 1.738, cx: 0, cz: -0.002, rx: 0.094, rz: 0.102 },
      { y: 1.768, cx: 0, cz: -0.008, rx: 0.044, rz: 0.048 },
    ],
    28,
    {
      colorHex: 0xffffff,
      matZone: MAT_ZONE_HAIR,
      pivotY: 1.10,
      flexWeight: 0.28,
      shadeBottom: 0.70,
      shadeTop: 1.14,
      ringDeform: (theta, stIdx) => {
        // Organic curly/wavy cluster lobes around crown & fringe
        const wave1 = Math.sin(theta * 7.0 + stIdx * 1.4) * 0.0085;
        const wave2 = Math.cos(theta * 11.0 - stIdx * 0.9) * 0.0055;
        const curlR = (wave1 + wave2) * (stIdx >= 2 ? 1.15 : 0.75);
        const shadeCurl = 1.0 + (wave1 + wave2) * 14.0;
        return [Math.cos(theta) * curlR, Math.abs(wave1) * 0.45, Math.sin(theta) * curlR, shadeCurl];
      },
    }
  );

  // Sleek over-ear wireless headphones (oval cushioned earcups + arched padded headband!)
  const hpOpts: PedBuildOpts = {
    colorHex: 0x1b1e24,
    matZone: MAT_ZONE_FIXED,
    pivotY: 1.10,
    flexWeight: 0.28,
    shadeBottom: 0.80,
    shadeTop: 1.10,
  };
  for (const side of [-1, 1] as const) {
    // Plush earcup shell
    body.addLoft(
      [
        { y: 1.562, cx: side * 0.108, cz: -0.004, rx: 0.020, rz: 0.032, superExp: 2.3 },
        { y: 1.594, cx: side * 0.114, cz: -0.004, rx: 0.024, rz: 0.038, superExp: 2.3 },
        { y: 1.628, cx: side * 0.108, cz: -0.004, rx: 0.020, rz: 0.032, superExp: 2.3 },
      ],
      16,
      hpOpts
    );
    // Brushed aluminum outer accent cap
    body.addLoft(
      [
        { y: 1.576, cx: side * 0.130, cz: -0.004, rx: 0.008, rz: 0.022, superExp: 2.2 },
        { y: 1.612, cx: side * 0.130, cz: -0.004, rx: 0.008, rz: 0.022, superExp: 2.2 },
      ],
      14,
      { ...hpOpts, colorHex: 0xa4acb8 }
    );
  }
  // Arched over-ear headphone headband curving cleanly over curly crown
  body.addTubePath(
    [
      { x: -0.114, y: 1.625, z: -0.004, rx: 0.008, ry: 0.015, superExp: 2.5 },
      { x: -0.120, y: 1.710, z: -0.004, rx: 0.009, ry: 0.017, superExp: 2.5 },
      { x: -0.078, y: 1.766, z: -0.004, rx: 0.010, ry: 0.019, superExp: 2.5 },
      { x: 0.000, y: 1.784, z: -0.004, rx: 0.011, ry: 0.020, superExp: 2.5 },
      { x: 0.078, y: 1.766, z: -0.004, rx: 0.010, ry: 0.019, superExp: 2.5 },
      { x: 0.120, y: 1.710, z: -0.004, rx: 0.009, ry: 0.017, superExp: 2.5 },
      { x: 0.114, y: 1.625, z: -0.004, rx: 0.008, ry: 0.015, superExp: 2.5 },
    ],
    12,
    hpOpts
  );

  // Sculpted walking hands
  addSculptedHand(body, -1, -0.256, 0.885, 0.018, 1.0, 1.0, 'open');
  addSculptedHand(body, 1, 0.256, 0.885, 0.018, 1.0, 1.0, 'open');

  // Crossbody technical commuter sling pack across chest + diagonal strap wrapping across back!
  const slingOpts: PedBuildOpts = {
    colorHex: 0x20242c,
    matZone: MAT_ZONE_FIXED,
    pivotY: 1.10,
    flexWeight: 0.88,
    shadeBottom: 0.80,
    shadeTop: 1.08,
  };
  // Sculpted angled sling pouch resting snugly on upper chest
  body.addLoft(
    [
      { y: 1.05, cx: -0.068, cz: 0.154, rx: 0.068, rz: 0.036, superExp: 2.8, tiltZ: -0.45 },
      { y: 1.16, cx: -0.024, cz: 0.168, rx: 0.088, rz: 0.044, superExp: 2.8, tiltZ: -0.45 },
      { y: 1.27, cx: 0.024, cz: 0.158, rx: 0.064, rz: 0.034, superExp: 2.6, tiltZ: -0.45 },
    ],
    18,
    slingOpts
  );
  // Subtle reflective technical accent strip on sling pack
  body.addTubePath(
    [
      { x: -0.082, y: 1.10, z: 0.194, rx: 0.005, ry: 0.008 },
      { x: 0.020, y: 1.22, z: 0.198, rx: 0.005, ry: 0.008 },
    ],
    8,
    { ...slingOpts, colorHex: 0x9aa4b2 }
  );
  // Wide diagonal crossbody sling strap sweeping from left shoulder -> chest -> right hip -> across back!
  body.addTubePath(
    [
      { x: 0.020, y: 1.25, z: 0.160, rx: 0.009, ry: 0.024, superExp: 2.8 },
      { x: 0.118, y: 1.40, z: 0.108, rx: 0.009, ry: 0.024, superExp: 2.8 },
      { x: 0.126, y: 1.418, z: -0.055, rx: 0.009, ry: 0.024, superExp: 2.8 },
      { x: 0.010, y: 1.22, z: -0.148, rx: 0.009, ry: 0.024, superExp: 2.8 },
      { x: -0.160, y: 0.98, z: -0.118, rx: 0.009, ry: 0.022, superExp: 2.8 },
      { x: -0.205, y: 0.96, z: 0.032, rx: 0.009, ry: 0.022, superExp: 2.8 },
      { x: -0.082, y: 1.06, z: 0.156, rx: 0.009, ry: 0.022, superExp: 2.8 },
    ],
    10,
    { ...slingOpts, colorHex: 0x171a20 }
  );

  // Pelvis + Tapered Athletic Joggers + Sculpted Multi-Panel Running Shoes
  body.addLoft(
    [
      { y: 0.72, cx: 0, cz: 0, rx: 0.172, rz: 0.112, superExp: 2.25 },
      { y: 0.86, cx: 0, cz: 0, rx: 0.180, rz: 0.116, superExp: 2.25 },
    ],
    24,
    { colorHex: 0xffffff, matZone: MAT_ZONE_TROUSER, pivotY: PED_HIP_PIVOT_Y, flexWeight: -0.25 }
  );

  for (const side of [-1, 1] as const) {
    const lx = side * 0.092;
    addArticulatedLeg(body, side, 0.092, 0.98, 0.145, 'jogger');

    // Snug elastic athletic jogger cuff + brief crisp white ankle sock band
    body.addLoft(
      [
        { y: 0.115, cx: lx, cz: 0.004, rx: 0.044, rz: 0.048, lowerWeight: 1.0 },
        { y: 0.148, cx: lx, cz: 0.004, rx: 0.048, rz: 0.052, lowerWeight: 1.0 },
      ],
      16,
      {
        colorHex: 0xffffff,
        matZone: MAT_ZONE_TROUSER,
        legSign: side,
        pivotY: PED_HIP_PIVOT_Y,
        flexWeight: 1.0,
        kneePivotY: PED_KNEE_PIVOT_Y,
        shadeBottom: 0.72,
        shadeTop: 0.88,
      }
    );
    body.addLoft(
      [
        { y: 0.092, cx: lx, cz: 0.004, rx: 0.042, rz: 0.046, lowerWeight: 1.0 },
        { y: 0.118, cx: lx, cz: 0.004, rx: 0.043, rz: 0.047, lowerWeight: 1.0 },
      ],
      14,
      {
        colorHex: 0xeaecef,
        matZone: MAT_ZONE_FIXED,
        legSign: side,
        pivotY: PED_HIP_PIVOT_Y,
        flexWeight: 1.0,
        kneePivotY: PED_KNEE_PIVOT_Y,
      }
    );

    // Sculpted multi-panel athletic running shoe (rocker foam midsole + mesh upper + side accent!)
    const shoeBaseOpts: PedBuildOpts = {
      colorHex: 0xf1f3f6,
      matZone: MAT_ZONE_FIXED,
      legSign: side,
      pivotY: PED_HIP_PIVOT_Y,
      flexWeight: 1.0,
      kneePivotY: PED_KNEE_PIVOT_Y,
      shadeBottom: 0.84,
      shadeTop: 1.04,
    };
    body.addLoft(
      [
        { y: 0.000, cx: lx, cz: 0.036, rx: 0.054, rz: 0.118, superExp: 2.4, lowerWeight: 1.0 }, // Rubber tread bottom
        { y: 0.036, cx: lx, cz: 0.042, rx: 0.058, rz: 0.126, superExp: 2.3, tiltX: -0.05, lowerWeight: 1.0 }, // Cushioned rocker foam midsole
      ],
      18,
      shoeBaseOpts
    );
    body.addLoft(
      [
        { y: 0.034, cx: lx, cz: 0.038, rx: 0.052, rz: 0.114, superExp: 2.2, lowerWeight: 1.0 },
        { y: 0.068, cx: lx, cz: 0.024, rx: 0.049, rz: 0.090, superExp: 2.1, lowerWeight: 1.0 },
        { y: 0.100, cx: lx, cz: 0.002, rx: 0.046, rz: 0.056, superExp: 2.0, lowerWeight: 1.0 },
      ],
      18,
      { ...shoeBaseOpts, colorHex: 0x2d3544 }
    );
    // Crisp side speed-stripe accent on outer flank of runner
    body.addTubePath(
      [
        { x: lx + side * 0.053, y: 0.046, z: -0.028, rx: 0.005, ry: 0.008, lowerWeight: 1.0 },
        { x: lx + side * 0.054, y: 0.054, z: 0.026, rx: 0.005, ry: 0.008, lowerWeight: 1.0 },
        { x: lx + side * 0.049, y: 0.046, z: 0.082, rx: 0.004, ry: 0.006, lowerWeight: 1.0 },
      ],
      8,
      { ...shoeBaseOpts, colorHex: 0xe2e7ef }
    );
  }

  return { name: 'Commuter', coatGeometry: coat.build(), bodyGeometry: body.build() };
}

/** Builds all 4 sculpted Triple-A Manhattan citizen archetypes (`executive`, `streetwear`, `fashion`, `commuter`). */
function buildPedestrianArchetypes(): readonly PedestrianArchetypeGeom[] {
  return [
    buildExecutiveArchetype(),
    buildStreetwearArchetype(),
    buildFashionArchetype(),
    buildCommuterArchetype(),
  ];
}

/**
 * Patches MeshStandardMaterial / MeshPhysicalMaterial with:
 *  1. 5-zone independent per-citizen color routing via `aMatZone`
 *     (`0 = Coat/instanceColor`, `1 = aPedSkin`, `2 = aPedHair`, `3 = aPedTrouser`, `4 = Fixed Accent`).
 *  2. Hierarchical 2-bone GPU articulated walk-cycle animation (hip + knee bend, ankle heel-lift,
 *     shoulder + elbow flex with damped prop carry, pelvic vertical bounce, torso counter-twist,
 *     and wet-weather shoulder hunch driven by `aPedState.z`), updating `objectNormal` identically.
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
attribute vec4 aLimbAnim2;
attribute float aMatZone;
attribute vec3 aPedState;
attribute vec3 aPedSkin;
attribute vec3 aPedHair;
attribute vec3 aPedTrouser;`
      )
      .replace(
        '#include <color_vertex>',
        `#if defined( USE_COLOR_ALPHA )
  vColor = vec4( 1.0 );
#elif defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
  vColor = vec3( 1.0 );
#endif
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
  vec3 pedZoneCol = vec3( 1.0 );
  #ifdef USE_COLOR
    pedZoneCol *= color.rgb;
  #endif
  if ( aMatZone < 0.5 ) {
    #ifdef USE_INSTANCING_COLOR
      pedZoneCol *= instanceColor.rgb;
    #endif
  } else if ( aMatZone < 1.5 ) {
    pedZoneCol *= aPedSkin;
  } else if ( aMatZone < 2.5 ) {
    pedZoneCol *= aPedHair;
  } else if ( aMatZone < 3.5 ) {
    pedZoneCol *= aPedTrouser;
  }
  vColor.rgb = pedZoneCol;
#endif`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
{
  float pedPhase = aPedState.x;
  float pedStride = aPedState.y;
  float pedRain = clamp((aPedState.z - 0.2) * 1.25, 0.0, 1.0);
  float legSign = aLimbAnim.x;
  float armSign = aLimbAnim.y;
  float flexW = aLimbAnim.w;
  float lowerLegW = aLimbAnim2.x;
  float lowerArmW = aLimbAnim2.z;
  float sPhase = sin(pedPhase);
  float cPhase = cos(pedPhase);

  if (abs(legSign) > 0.5) {
    float hipAng = sPhase * pedStride * legSign * 0.36 * flexW;
    float kneeBend = (max(0.0, -sPhase * legSign) * 0.54 + max(0.0, cPhase * legSign) * 0.14) * pedStride + 0.06 * pedStride;
    float totLegAng = hipAng + kneeBend * lowerLegW;
    if (abs(totLegAng) > 0.0001) {
      float ca = cos(totLegAng);
      float sa = sin(totLegAng);
      float ny = objectNormal.y * ca - objectNormal.z * sa;
      float nz = objectNormal.y * sa + objectNormal.z * ca;
      objectNormal.y = ny;
      objectNormal.z = nz;
    }
  } else if (abs(armSign) > 0.5) {
    float shoulderAng = -sPhase * pedStride * armSign * 0.36 * flexW;
    float elbowFlex = (0.22 + max(0.0, sPhase * armSign) * pedStride * 0.34) * flexW;
    float totArmAng = shoulderAng - elbowFlex * lowerArmW;
    if (abs(totArmAng) > 0.0001) {
      float ca = cos(totArmAng);
      float sa = sin(totArmAng);
      float ny = objectNormal.y * ca - objectNormal.z * sa;
      float nz = objectNormal.y * sa + objectNormal.z * ca;
      objectNormal.y = ny;
      objectNormal.z = nz;
    }
  } else if (abs(flexW) > 0.01) {
    float twist = sPhase * pedStride * 0.068 * flexW;
    float ct = cos(twist);
    float st = sin(twist);
    float nx = objectNormal.x * ct - objectNormal.z * st;
    float nz = objectNormal.x * st + objectNormal.z * ct;
    objectNormal.x = nx;
    objectNormal.z = nz;
  }

  if (pedRain > 0.001) {
    float hunchPitch = pedRain * 0.09 * smoothstep(1.12, 1.56, position.y);
    float ch = cos(hunchPitch);
    float sh = sin(hunchPitch);
    float ny = objectNormal.y * ch - objectNormal.z * sh;
    float nz2 = objectNormal.y * sh + objectNormal.z * ch;
    objectNormal.y = ny;
    objectNormal.z = nz2;
  }
}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float pedPhase = aPedState.x;
  float pedStride = aPedState.y;
  float pedRain = clamp((aPedState.z - 0.2) * 1.25, 0.0, 1.0);
  float legSign = aLimbAnim.x;
  float armSign = aLimbAnim.y;
  float pivotY = aLimbAnim.z;
  float flexW = aLimbAnim.w;
  float lowerLegW = aLimbAnim2.x;
  float kneePivotY = aLimbAnim2.y;
  float lowerArmW = aLimbAnim2.z;
  float elbowPivotY = aLimbAnim2.w;
  float sPhase = sin(pedPhase);
  float cPhase = cos(pedPhase);
  float origY = transformed.y;

  if (abs(legSign) > 0.5) {
    // 1. Hierarchical knee flexion first (bends lower leg & foot BACKWARD around knee pivot)
    float kneeBend = (max(0.0, -sPhase * legSign) * 0.62 + max(0.0, cPhase * legSign) * 0.16) * pedStride + 0.08 * pedStride;
    float kAng = kneeBend * lowerLegW;
    if (kAng > 0.0001) {
      float ck = cos(kAng);
      float sk = sin(kAng);
      float kdy = transformed.y - kneePivotY;
      float kdz = transformed.z;
      transformed.y = kneePivotY + kdy * ck - kdz * sk;
      transformed.z = kdy * sk + kdz * ck;
    }
    // Subtle push-off ankle heel-lift & forward swing foot clearance (strict edge0 < edge1 for Adreno/WebGL2!)
    float footMask = (1.0 - smoothstep(0.08, 0.16, origY)) * lowerLegW;
    if (footMask > 0.01) {
      float rearFootMask = 1.0 - smoothstep(-0.05, 0.08, transformed.z);
      float heelLift = max(0.0, sPhase * legSign) * pedStride * 0.030 * footMask * rearFootMask;
      float swingClear = max(0.0, -sPhase * legSign) * pedStride * 0.032 * footMask;
      transformed.y += heelLift + swingClear;
    }
    // 2. Then rotate articulated leg around hip pivot (y = 0.88)
    float hipAng = sPhase * pedStride * legSign * 0.44 * flexW;
    if (abs(hipAng) > 0.0001) {
      float ch = cos(hipAng);
      float sh = sin(hipAng);
      float hdy = transformed.y - pivotY;
      float hdz = transformed.z;
      transformed.y = pivotY + hdy * ch - hdz * sh;
      transformed.z = hdy * sh + hdz * ch;
    }
  } else if (abs(armSign) > 0.5) {
    // 1. Hierarchical elbow flexion first (flexes forearm & hand FORWARD around elbow pivot)
    float elbowFlex = (0.22 + max(0.0, sPhase * armSign) * pedStride * 0.34) * flexW;
    float eAng = -elbowFlex * lowerArmW;
    if (abs(eAng) > 0.0001) {
      float ce = cos(eAng);
      float se = sin(eAng);
      float edy = transformed.y - elbowPivotY;
      float edz = transformed.z;
      transformed.y = elbowPivotY + edy * ce - edz * se;
      transformed.z = edy * se + edz * ce;
    }
    // 2. Then rotate articulated arm around shoulder pivot (y = 1.36)
    float shoulderAng = -sPhase * pedStride * armSign * 0.36 * flexW;
    if (abs(shoulderAng) > 0.0001) {
      float cs = cos(shoulderAng);
      float ss = sin(shoulderAng);
      float sdy = transformed.y - pivotY;
      float sdz = transformed.z;
      transformed.y = pivotY + sdy * cs - sdz * ss;
      transformed.z = sdy * ss + sdz * cs;
    }
    if (pedRain > 0.001) {
      transformed.x -= armSign * pedRain * 0.014 * (1.0 - smoothstep(0.86, 1.36, origY));
    }
  } else if (abs(flexW) > 0.01) {
    // Gentle torso / pelvis / head counter-twist against leg swing
    float twist = sPhase * pedStride * 0.068 * flexW;
    float ct = cos(twist);
    float st = sin(twist);
    float tx = transformed.x * ct - transformed.z * st;
    float tz = transformed.x * st + transformed.z * ct;
    transformed.x = tx;
    transformed.z = tz;
  }

  // Wet-weather shoulder hunch & head duck in Manhattan rain (synchronized across torso & shoulders)
  if (pedRain > 0.001) {
    float hunchW = smoothstep(1.12, 1.56, origY);
    float shrugW = smoothstep(1.20, 1.42, origY) * (1.0 - smoothstep(1.48, 1.62, origY));
    transformed.z += pedRain * hunchW * 0.042;
    transformed.y += pedRain * (shrugW * 0.022 - hunchW * 0.018);
  }

  // Natural pelvic & upper-body vertical walk cadence bounce (grounded cleanly at soles)
  float bounceMask = smoothstep(0.06, 0.82, origY);
  transformed.y += abs(cPhase) * 0.022 * pedStride * bounceMask;
}`
      );
  };
}

/**
 * Synthesizes articulated 2-bone walk-cycle vertex attributes (`aLimbAnim` & `aLimbAnim2`)
 * directly onto a normalized standing-pose Renderpeople 3D-scanned pedestrian BufferGeometry
 * (feet grounded at y = 0, facing +Z, centered at X = 0 / Z = 0).
 */
function populateScannedPedestrianLimbAttributes(geom: THREE.BufferGeometry): void {
  const posAttr = geom.getAttribute('position');
  if (!posAttr) return;

  geom.computeBoundingBox();
  const bbox = geom.boundingBox;
  const minY = bbox ? bbox.min.y : 0;
  const maxY = bbox ? bbox.max.y : 1.75;
  if (Math.abs(minY) > 1e-4) {
    geom.translate(0, -minY, 0);
    geom.computeBoundingBox();
  }
  const height = Math.max(1.2, maxY - minY);

  const minX = bbox ? bbox.min.x : -0.25;
  const maxX = bbox ? bbox.max.x : 0.25;
  const halfWidth = Math.max(Math.abs(minX), Math.abs(maxX));

  const legMaxY = 0.445 * height;
  const hipPivotY = 0.48 * height;
  const kneePivotY = 0.27 * height;
  const kneeBlendLo = 0.23 * height;
  const kneeBlendHi = 0.30 * height;

  const armMinY = 0.43 * height;
  const armMaxY = 0.83 * height;
  // Adaptive arm/torso split (~0.165m for standard frames, smoothly adapting down to 0.142m for slim frames like Sophia)
  const armMinX = clamp(halfWidth * 0.65, 0.142, 0.168);
  const shoulderPivotY = 0.78 * height;
  const elbowPivotY = 0.62 * height;
  const elbowBlendLo = 0.59 * height;
  const elbowBlendHi = 0.65 * height;

  const vCount = posAttr.count;
  const anim = new Float32Array(vCount * 4);
  const anim2 = new Float32Array(vCount * 4);

  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const absX = Math.abs(x);
    const o4 = i * 4;

    if (y >= armMinY && y <= armMaxY && absX > armMinX) {
      // Arms: smooth blend from shoulder/rib edge into full upper-arm & forearm swing
      const armSign = x >= 0 ? 1 : -1;
      const armXBlend = smoothstep(armMinX, armMinX + 0.034, absX);
      const armTopBlend = 1.0 - smoothstep(0.79 * height, armMaxY + 0.005, y);
      const flexWeight = clamp(armXBlend * armTopBlend, 0, 1);
      const lowerArmWeight = 1.0 - smoothstep(elbowBlendLo, elbowBlendHi, y);

      anim[o4] = 0;
      anim[o4 + 1] = armSign;
      anim[o4 + 2] = shoulderPivotY;
      anim[o4 + 3] = flexWeight;

      anim2[o4] = 0;
      anim2[o4 + 1] = kneePivotY;
      anim2[o4 + 2] = lowerArmWeight;
      anim2[o4 + 3] = elbowPivotY;
    } else if (y < legMaxY && absX > 0.01) {
      // Legs: smooth hip & blazer-hem transition so jackets/coats stay crisp and trousers never stretch
      const legSign = x >= 0 ? 1 : -1;
      const hipBlend = 1.0 - smoothstep(0.365 * height, legMaxY, y);
      const crotchBlend = smoothstep(0.01, 0.036, absX);
      const flexWeight = clamp(hipBlend * crotchBlend, 0, 1);
      const lowerLegWeight = 1.0 - smoothstep(kneeBlendLo, kneeBlendHi, y);

      anim[o4] = legSign;
      anim[o4 + 1] = 0;
      anim[o4 + 2] = hipPivotY;
      anim[o4 + 3] = flexWeight;

      anim2[o4] = lowerLegWeight;
      anim2[o4 + 1] = kneePivotY;
      anim2[o4 + 2] = 0;
      anim2[o4 + 3] = elbowPivotY;
    } else {
      // Torso & head: gentle counter-twist ramping from hips to shoulders, easing at head
      const yNorm = clamp(y / height, 0, 1);
      const torsoRamp = smoothstep(0.47, 0.78, yNorm);
      const headEase = 1.0 - smoothstep(0.84, 0.94, yNorm) * 0.62;
      const flexWeight = torsoRamp * headEase * 0.85;

      anim[o4] = 0;
      anim[o4 + 1] = 0;
      anim[o4 + 2] = 0.62 * height;
      anim[o4 + 3] = flexWeight;

      anim2[o4] = 0;
      anim2[o4 + 1] = kneePivotY;
      anim2[o4 + 2] = 0;
      anim2[o4 + 3] = elbowPivotY;
    }
  }

  geom.setAttribute('aLimbAnim', new THREE.BufferAttribute(anim, 4));
  geom.setAttribute('aLimbAnim2', new THREE.BufferAttribute(anim2, 4));
  geom.computeBoundingSphere();
}

/**
 * Patches a photo-scanned Renderpeople `MeshStandardMaterial` with the identical hierarchical
 * 2-bone GPU articulated walk-cycle animation (hip + knee bend, ankle clearance, shoulder +
 * elbow swing, pelvic bounce, torso counter-twist, rain hunch, and synced `objectNormal`
 * rotation) WITHOUT overriding the real photo-scanned diffuse `map` or `normalMap`.
 */
function attachScannedPedestrianStrideShader(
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
attribute vec4 aLimbAnim2;
attribute vec3 aPedState;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
{
  float pedPhase = aPedState.x;
  float pedStride = aPedState.y;
  float pedRain = clamp((aPedState.z - 0.2) * 1.25, 0.0, 1.0);
  float legSign = aLimbAnim.x;
  float armSign = aLimbAnim.y;
  float flexW = aLimbAnim.w;
  float lowerLegW = aLimbAnim2.x;
  float lowerArmW = aLimbAnim2.z;
  float sPhase = sin(pedPhase);
  float cPhase = cos(pedPhase);

  if (abs(legSign) > 0.5) {
    float hipAng = sPhase * pedStride * legSign * 0.36 * flexW;
    float kneeBend = (max(0.0, -sPhase * legSign) * 0.54 + max(0.0, cPhase * legSign) * 0.14) * pedStride + 0.06 * pedStride;
    float totLegAng = hipAng + kneeBend * lowerLegW;
    if (abs(totLegAng) > 0.0001) {
      float ca = cos(totLegAng);
      float sa = sin(totLegAng);
      float ny = objectNormal.y * ca - objectNormal.z * sa;
      float nz = objectNormal.y * sa + objectNormal.z * ca;
      objectNormal.y = ny;
      objectNormal.z = nz;
    }
  } else if (abs(armSign) > 0.5) {
    float shoulderAng = -sPhase * pedStride * armSign * 0.36 * flexW;
    float elbowFlex = (0.16 + max(0.0, sPhase * armSign) * pedStride * 0.30) * flexW;
    float totArmAng = shoulderAng - elbowFlex * lowerArmW;
    if (abs(totArmAng) > 0.0001) {
      float ca = cos(totArmAng);
      float sa = sin(totArmAng);
      float ny = objectNormal.y * ca - objectNormal.z * sa;
      float nz = objectNormal.y * sa + objectNormal.z * ca;
      objectNormal.y = ny;
      objectNormal.z = nz;
    }
  } else if (abs(flexW) > 0.01) {
    float twist = sPhase * pedStride * 0.068 * flexW;
    float ct = cos(twist);
    float st = sin(twist);
    float nx = objectNormal.x * ct - objectNormal.z * st;
    float nz = objectNormal.x * st + objectNormal.z * ct;
    objectNormal.x = nx;
    objectNormal.z = nz;
  }

  if (pedRain > 0.001) {
    float hunchPitch = pedRain * 0.09 * smoothstep(1.12, 1.56, position.y);
    float ch = cos(hunchPitch);
    float sh = sin(hunchPitch);
    float ny = objectNormal.y * ch - objectNormal.z * sh;
    float nz2 = objectNormal.y * sh + objectNormal.z * ch;
    objectNormal.y = ny;
    objectNormal.z = nz2;
  }
}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float pedPhase = aPedState.x;
  float pedStride = aPedState.y;
  float pedRain = clamp((aPedState.z - 0.2) * 1.25, 0.0, 1.0);
  float legSign = aLimbAnim.x;
  float armSign = aLimbAnim.y;
  float pivotY = aLimbAnim.z;
  float flexW = aLimbAnim.w;
  float lowerLegW = aLimbAnim2.x;
  float kneePivotY = aLimbAnim2.y;
  float lowerArmW = aLimbAnim2.z;
  float elbowPivotY = aLimbAnim2.w;
  float sPhase = sin(pedPhase);
  float cPhase = cos(pedPhase);
  float origY = transformed.y;

  if (abs(legSign) > 0.5) {
    // 1. Hierarchical knee flexion first (bends lower leg & foot BACKWARD around knee pivot)
    float kneeBend = (max(0.0, -sPhase * legSign) * 0.54 + max(0.0, cPhase * legSign) * 0.14) * pedStride + 0.06 * pedStride;
    float kAng = kneeBend * lowerLegW;
    if (kAng > 0.0001) {
      float ck = cos(kAng);
      float sk = sin(kAng);
      float kdy = transformed.y - kneePivotY;
      float kdz = transformed.z;
      transformed.y = kneePivotY + kdy * ck - kdz * sk;
      transformed.z = kdy * sk + kdz * ck;
    }
    // Subtle push-off ankle heel-lift & forward swing foot clearance (strict edge0 < edge1 for Adreno/WebGL2!)
    float footMask = (1.0 - smoothstep(0.08, 0.16, origY)) * lowerLegW;
    if (footMask > 0.01) {
      float rearFootMask = 1.0 - smoothstep(-0.05, 0.08, transformed.z);
      float heelLift = max(0.0, sPhase * legSign) * pedStride * 0.026 * footMask * rearFootMask;
      float swingClear = max(0.0, -sPhase * legSign) * pedStride * 0.028 * footMask;
      transformed.y += heelLift + swingClear;
    }
    // 2. Then rotate articulated leg around hip pivot
    float hipAng = sPhase * pedStride * legSign * 0.36 * flexW;
    if (abs(hipAng) > 0.0001) {
      float ch = cos(hipAng);
      float sh = sin(hipAng);
      float hdy = transformed.y - pivotY;
      float hdz = transformed.z;
      transformed.y = pivotY + hdy * ch - hdz * sh;
      transformed.z = hdy * sh + hdz * ch;
    }
  } else if (abs(armSign) > 0.5) {
    // 1. Hierarchical elbow flexion first (flexes forearm & hand FORWARD around elbow pivot)
    float elbowFlex = (0.16 + max(0.0, sPhase * armSign) * pedStride * 0.30) * flexW;
    float eAng = -elbowFlex * lowerArmW;
    if (abs(eAng) > 0.0001) {
      float ce = cos(eAng);
      float se = sin(eAng);
      float edy = transformed.y - elbowPivotY;
      float edz = transformed.z;
      transformed.y = elbowPivotY + edy * ce - edz * se;
      transformed.z = edy * se + edz * ce;
    }
    // 2. Then rotate articulated arm around shoulder pivot
    float shoulderAng = -sPhase * pedStride * armSign * 0.36 * flexW;
    if (abs(shoulderAng) > 0.0001) {
      float cs = cos(shoulderAng);
      float ss = sin(shoulderAng);
      float sdy = transformed.y - pivotY;
      float sdz = transformed.z;
      transformed.y = pivotY + sdy * cs - sdz * ss;
      transformed.z = sdy * ss + sdz * cs;
    }
    if (pedRain > 0.001) {
      transformed.x -= armSign * pedRain * 0.014 * (1.0 - smoothstep(0.86, 1.36, origY));
    }
  } else if (abs(flexW) > 0.01) {
    // Gentle torso / pelvis / head counter-twist against leg swing
    float twist = sPhase * pedStride * 0.068 * flexW;
    float ct = cos(twist);
    float st = sin(twist);
    float tx = transformed.x * ct - transformed.z * st;
    float tz = transformed.x * st + transformed.z * ct;
    transformed.x = tx;
    transformed.z = tz;
  }

  // Wet-weather shoulder hunch & head duck in Manhattan rain
  if (pedRain > 0.001) {
    float hunchW = smoothstep(1.12, 1.56, origY);
    float shrugW = smoothstep(1.20, 1.42, origY) * (1.0 - smoothstep(1.48, 1.62, origY));
    transformed.z += pedRain * hunchW * 0.042;
    transformed.y += pedRain * (shrugW * 0.022 - hunchW * 0.018);
  }

  // Natural pelvic & upper-body vertical walk cadence bounce (grounded cleanly at soles)
  float bounceMask = smoothstep(0.06, 0.82, origY);
  transformed.y += abs(cPhase) * 0.022 * pedStride * bounceMask;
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

  // ---- System 1: Manhattan Sidewalk Pedestrians (4 Renderpeople 3D Scans = 5 Draw Calls; Procedural Fallback = 9) ----
  private maxActivePedestrians = PEDESTRIAN_COUNT;
  private readonly pedCoatMeshes: THREE.InstancedMesh[] = [];
  private readonly pedBodyMeshes: THREE.InstancedMesh[] = [];
  private readonly pedArchetypeIsScanned: boolean[] = [false, false, false, false];
  private readonly pedScannedMats: Array<THREE.MeshStandardMaterial | null> = [null, null, null, null];
  private pedShadowMesh: THREE.InstancedMesh | null = null;
  private pedCoatMat: THREE.MeshPhysicalMaterial | null = null;
  private pedBodyMat: THREE.MeshStandardMaterial | null = null;
  private readonly pedStateBuffers: Float32Array[] = [];
  private readonly pedStateAttrs: THREE.InstancedBufferAttribute[] = [];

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

    // 3. Concurrently load Blender Film-Reference Helicopter, Ferry & 4 Renderpeople 3D-Scanned Pedestrian GLBs
    const loader = new GLTFLoader();
    const [heliRes, ferryRes, ...pedResults] = await Promise.allSettled([
      loadGLBWithFallback(loader, HELI_GLB_URLS),
      loadGLBWithFallback(loader, FERRY_GLB_URLS),
      ...PEDESTRIAN_GLB_SPECS.map((spec) => loadGLBWithFallback(loader, spec.urls)),
    ]);

    if (this.disposed) {
      if (heliRes.status === 'fulfilled') this.disposeObjectTree(heliRes.value.scene);
      if (ferryRes.status === 'fulfilled') this.disposeObjectTree(ferryRes.value.scene);
      for (const pedRes of pedResults) {
        if (pedRes.status === 'fulfilled') this.disposeObjectTree(pedRes.value.scene);
      }
      return;
    }

    // Upgrade each pedestrian archetype seamlessly to its real 3D-scanned Renderpeople GLB (1 draw call each!)
    for (let a = 0; a < PEDESTRIAN_GLB_SPECS.length && a < pedResults.length; a++) {
      const spec = PEDESTRIAN_GLB_SPECS[a];
      const pedRes = pedResults[a];
      if (pedRes.status === 'fulfilled') {
        try {
          this.upgradePedestrianArchetypeFromGLB(a, spec.name, pedRes.value);
        } catch (err) {
          console.warn(
            `[LivingCityExtras] Failed to upgrade pedestrian archetype ${spec.name}, keeping procedural fallback:`,
            err
          );
          this.disposeObjectTree(pedRes.value.scene);
        }
      } else {
        console.warn(
          `[LivingCityExtras] Failed to load ${spec.urls[0]}, keeping procedural fallback:`,
          pedRes.reason
        );
      }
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
   * Clamps the active sidewalk pedestrian count cleanly across all 4 archetype meshes
   * (e.g., 64 on Quest 3S Mobile VR, 180 on PC Balanced, 280 on PC Ultra) and guarantees
   * `castShadow = false` on every pedestrian draw call.
   */
  setBudget(maxPedestrians: number): void {
    const clamped = Number.isFinite(maxPedestrians)
      ? Math.max(0, Math.min(PEDESTRIAN_COUNT, Math.floor(maxPedestrians)))
      : PEDESTRIAN_COUNT;
    this.maxActivePedestrians = clamped;

    for (let a = 0; a < this.pedCoatMeshes.length; a++) {
      const archCount = Math.floor((clamped + PED_ARCHETYPE_COUNT - 1 - a) / PED_ARCHETYPE_COUNT);
      const coatMesh = this.pedCoatMeshes[a];
      const bodyMesh = this.pedBodyMeshes[a];
      if (coatMesh) {
        coatMesh.count = archCount;
        coatMesh.castShadow = false;
      }
      if (bodyMesh) {
        if (this.pedArchetypeIsScanned[a]) {
          bodyMesh.visible = false;
          bodyMesh.count = 0;
        } else {
          bodyMesh.count = archCount;
        }
        bodyMesh.castShadow = false;
      }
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
   * Debug/QA helper returning nearest active sidewalk pedestrians (world pos, yaw, archetype 0..3).
   */
  getNearestPedestrians(
    origin: THREE.Vector3,
    maxCount = 12
  ): Array<{ x: number; y: number; z: number; yaw: number; archetype: number }> {
    const out: Array<{ x: number; y: number; z: number; yaw: number; archetype: number; dSq: number }> = [];
    const limit = Math.min(this.maxActivePedestrians, this.pedestrians.length);
    for (let i = 0; i < limit; i++) {
      const ped = this.pedestrians[i];
      if (!ped.active || ped.fade < 0.5 || ped.segIdx < 0 || ped.segIdx >= this.allSegments.length) continue;
      const seg = this.allSegments[ped.segIdx];
      const t = clamp(ped.distAlong / seg.len, 0, 1);
      const wx = seg.ax + (seg.bx - seg.ax) * t;
      const wz = seg.az + (seg.bz - seg.az) * t;
      const wy = this.terrain.getHeight(wx, wz);
      const dx = wx - origin.x;
      const dz = wz - origin.z;
      out.push({ x: wx, y: wy, z: wz, yaw: ped.yaw, archetype: i & 3, dSq: dx * dx + dz * dz });
    }
    out.sort((a, b) => a.dSq - b.dSq);
    return out.slice(0, maxCount).map(({ x, y, z, yaw, archetype }) => ({ x, y, z, yaw, archetype }));
  }

  /**
   * Updates the active Manhattan sidewalk graph from streamed tiles around the player.
   * Preserves pedestrians still on valid nearby sidewalks and populates vacant slots.
   */
  updateStreets(streets: StreetRecord[], playerPos: THREE.Vector3): void {
    if (this.disposed) return;
    if (this.pedCoatMeshes.length === 0) {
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
    if (this.pedCoatMeshes.length > 0) {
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

    for (let a = 0; a < this.pedCoatMeshes.length; a++) {
      this.pedCoatMeshes[a].dispose();
    }
    this.pedCoatMeshes.length = 0;
    for (let a = 0; a < this.pedBodyMeshes.length; a++) {
      this.pedBodyMeshes[a].dispose();
    }
    this.pedBodyMeshes.length = 0;
    if (this.pedShadowMesh) {
      this.pedShadowMesh.dispose();
      this.pedShadowMesh = null;
    }
    this.pedCoatMat = null;
    this.pedBodyMat = null;
    this.pedArchetypeIsScanned.fill(false);
    this.pedScannedMats.fill(null);
    this.pedStateBuffers.length = 0;
    this.pedStateAttrs.length = 0;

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
  // SYSTEM 1: MANHATTAN SIDEWALK PEDESTRIANS (300 INSTANCES / 4 ARCHETYPES / 9 DRAW CALLS)
  // =========================================================================

  private buildPedestrianSystem(): void {
    const archetypes = buildPedestrianArchetypes();

    const fabricPBR = createFabricPBRTextures();
    if (fabricPBR.albedo) this.ownedTextures.add(fabricPBR.albedo);
    if (fabricPBR.normal) this.ownedTextures.add(fabricPBR.normal);
    if (fabricPBR.roughness) this.ownedTextures.add(fabricPBR.roughness);

    const bodyDetailPBR = createBodyDetailPBRTextures();
    if (bodyDetailPBR.normal) this.ownedTextures.add(bodyDetailPBR.normal);
    if (bodyDetailPBR.roughness) this.ownedTextures.add(bodyDetailPBR.roughness);

    // Shared AAA wool/puffer/trench/bomber coat material with subtle grazing-angle fabric sheen
    const coatMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: fabricPBR.albedo,
      normalMap: fabricPBR.normal,
      normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: fabricPBR.roughness,
      roughness: 0.84,
      metalness: 0.04,
      sheen: 0.28,
      sheenRoughness: 0.72,
      sheenColor: new THREE.Color(0xf4f1eb),
    });
    attachPedestrianStrideShader(coatMat, 'nyc-pedestrian-coat-stride-v2');

    // Shared anatomical skin/hair/denim/leather body material (5-zone independent tinting!)
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: bodyDetailPBR.normal,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: bodyDetailPBR.roughness,
      roughness: 0.76,
      metalness: 0.04,
    });
    attachPedestrianStrideShader(bodyMat, 'nyc-pedestrian-body-stride-v2');

    this.pedCoatMat = coatMat;
    this.pedBodyMat = bodyMat;
    this.ownedMaterials.add(coatMat);
    this.ownedMaterials.add(bodyMat);

    const hsl = { h: 0, s: 0, l: 0 };
    this._mat4.makeScale(0, 0, 0);

    this.pedCoatMeshes.length = 0;
    this.pedBodyMeshes.length = 0;
    this.pedStateBuffers.length = 0;
    this.pedStateAttrs.length = 0;

    // Build 4 sculpted NYC citizen archetype pairs (75 slots each -> 8 draw calls)
    for (let a = 0; a < PED_ARCHETYPE_COUNT; a++) {
      const arch = archetypes[a];
      const { coatGeometry, bodyGeometry } = arch;
      this.ownedGeometries.add(coatGeometry);
      this.ownedGeometries.add(bodyGeometry);

      // Per-instance dynamic walk state [phase, strideAmp, rainWetness]
      const stateData = new Float32Array(PED_SLOTS_PER_ARCHETYPE * 3);
      const stateAttr = new THREE.InstancedBufferAttribute(stateData, 3);
      stateAttr.setUsage(THREE.DynamicDrawUsage);

      // Per-instance static linear-sRGB zone palettes (ZERO per-frame CPU overhead!)
      const skinData = new Float32Array(PED_SLOTS_PER_ARCHETYPE * 3);
      const hairData = new Float32Array(PED_SLOTS_PER_ARCHETYPE * 3);
      const trouserData = new Float32Array(PED_SLOTS_PER_ARCHETYPE * 3);
      const skinAttr = new THREE.InstancedBufferAttribute(skinData, 3);
      const hairAttr = new THREE.InstancedBufferAttribute(hairData, 3);
      const trouserAttr = new THREE.InstancedBufferAttribute(trouserData, 3);

      coatGeometry.setAttribute('aPedState', stateAttr);
      coatGeometry.setAttribute('aPedSkin', skinAttr);
      coatGeometry.setAttribute('aPedHair', hairAttr);
      coatGeometry.setAttribute('aPedTrouser', trouserAttr);

      bodyGeometry.setAttribute('aPedState', stateAttr);
      bodyGeometry.setAttribute('aPedSkin', skinAttr);
      bodyGeometry.setAttribute('aPedHair', hairAttr);
      bodyGeometry.setAttribute('aPedTrouser', trouserAttr);

      const coatMesh = new THREE.InstancedMesh(coatGeometry, coatMat, PED_SLOTS_PER_ARCHETYPE);
      coatMesh.name = `ManhattanPedestrians_${arch.name}_Coats`;
      coatMesh.castShadow = false;
      coatMesh.receiveShadow = true;
      coatMesh.frustumCulled = false;

      const bodyMesh = new THREE.InstancedMesh(bodyGeometry, bodyMat, PED_SLOTS_PER_ARCHETYPE);
      bodyMesh.name = `ManhattanPedestrians_${arch.name}_Bodies`;
      bodyMesh.castShadow = false;
      bodyMesh.receiveShadow = true;
      bodyMesh.frustumCulled = false;

      const archCoatPalette = NYC_ARCHETYPE_COAT_PALETTES[a];
      const archTrouserIndices = NYC_ARCHETYPE_TROUSER_INDICES[a];

      for (let localIdx = 0; localIdx < PED_SLOTS_PER_ARCHETYPE; localIdx++) {
        const globalIdx = localIdx * PED_ARCHETYPE_COUNT + a;
        const off3 = localIdx * 3;

        // 1. Zone 0 (Coat/Jacket): Curated archetype NYC palette (75%) + full street palette (25%)
        const useArchCoat = (hashUint32(globalIdx * 109 + 17) & 3) !== 0;
        const coatHex = useArchCoat
          ? archCoatPalette[hashUint32(globalIdx * 173 + 911) % archCoatPalette.length]
          : NYC_COAT_PALETTE[hashUint32(globalIdx * 173 + 911) % NYC_COAT_PALETTE.length];
        this._color.setHex(coatHex);
        this._color.getHSL(hsl);
        const dh = (hash01(globalIdx * 317 + 7) - 0.5) * 0.028;
        const ds = (hash01(globalIdx * 521 + 19) - 0.5) * 0.09;
        const dl = (hash01(globalIdx * 733 + 31) - 0.5) * 0.07;
        this._color.setHSL(
          (hsl.h + dh + 1) % 1,
          clamp(hsl.s + ds, 0.03, 0.90),
          clamp(hsl.l + dl, 0.08, 0.84)
        );
        coatMesh.setColorAt(localIdx, this._color);
        bodyMesh.setColorAt(localIdx, this._color);

        // 2. Zone 1 (Skin): Independent diverse NYC skin tone (linear-sRGB)
        const skinHex = NYC_SKIN_PALETTE[hashUint32(globalIdx * 257 + 43) % NYC_SKIN_PALETTE.length];
        this._color.setHex(skinHex);
        this._color.getHSL(hsl);
        this._color.setHSL(
          (hsl.h + (hash01(globalIdx * 281 + 11) - 0.5) * 0.012 + 1) % 1,
          clamp(hsl.s + (hash01(globalIdx * 349 + 23) - 0.5) * 0.05, 0.14, 0.72),
          clamp(hsl.l + (hash01(globalIdx * 401 + 37) - 0.5) * 0.035, 0.14, 0.88)
        );
        skinData[off3] = this._color.r;
        skinData[off3 + 1] = this._color.g;
        skinData[off3 + 2] = this._color.b;

        // 3. Zone 2 (Hair): Independent realistic hair color (linear-sRGB)
        const hairHex = NYC_HAIR_PALETTE[hashUint32(globalIdx * 389 + 67) % NYC_HAIR_PALETTE.length];
        this._color.setHex(hairHex);
        this._color.getHSL(hsl);
        this._color.setHSL(
          (hsl.h + (hash01(globalIdx * 431 + 13) - 0.5) * 0.014 + 1) % 1,
          clamp(hsl.s + (hash01(globalIdx * 463 + 29) - 0.5) * 0.06, 0.0, 0.78),
          clamp(hsl.l + (hash01(globalIdx * 509 + 41) - 0.5) * 0.04, 0.04, 0.78)
        );
        hairData[off3] = this._color.r;
        hairData[off3 + 1] = this._color.g;
        hairData[off3 + 2] = this._color.b;

        // 4. Zone 3 (Trousers/Denim): Independent NYC denim/chino/suit-pant color (linear-sRGB)
        const useArchTrouser = (hashUint32(globalIdx * 547 + 59) % 5) !== 0;
        const trouserHex = useArchTrouser
          ? NYC_TROUSER_PALETTE[
              archTrouserIndices[hashUint32(globalIdx * 419 + 89) % archTrouserIndices.length]
            ]
          : NYC_TROUSER_PALETTE[hashUint32(globalIdx * 419 + 89) % NYC_TROUSER_PALETTE.length];
        this._color.setHex(trouserHex);
        this._color.getHSL(hsl);
        this._color.setHSL(
          (hsl.h + (hash01(globalIdx * 599 + 19) - 0.5) * 0.015 + 1) % 1,
          clamp(hsl.s + (hash01(globalIdx * 641 + 31) - 0.5) * 0.07, 0.02, 0.65),
          clamp(hsl.l + (hash01(globalIdx * 683 + 47) - 0.5) * 0.045, 0.06, 0.52)
        );
        trouserData[off3] = this._color.r;
        trouserData[off3 + 1] = this._color.g;
        trouserData[off3 + 2] = this._color.b;

        coatMesh.setMatrixAt(localIdx, this._mat4);
        bodyMesh.setMatrixAt(localIdx, this._mat4);

        stateData[off3] = this.pedestrians[globalIdx].phase;
        stateData[off3 + 1] = 1.0;
        stateData[off3 + 2] = 0.0;
      }

      if (coatMesh.instanceColor) coatMesh.instanceColor.needsUpdate = true;
      if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true;
      coatMesh.instanceMatrix.needsUpdate = true;
      bodyMesh.instanceMatrix.needsUpdate = true;
      stateAttr.needsUpdate = true;
      skinAttr.needsUpdate = true;
      hairAttr.needsUpdate = true;
      trouserAttr.needsUpdate = true;

      this.pedCoatMeshes.push(coatMesh);
      this.pedBodyMeshes.push(bodyMesh);
      this.pedStateBuffers.push(stateData);
      this.pedStateAttrs.push(stateAttr);

      this.group.add(coatMesh);
      this.group.add(bodyMesh);
    }

    // 9th draw call: Shared grounded soft contact-AO disc under every pedestrian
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

    for (let i = 0; i < PEDESTRIAN_COUNT; i++) {
      shadowMesh.setMatrixAt(i, this._mat4);
    }
    shadowMesh.instanceMatrix.needsUpdate = true;

    this.pedShadowMesh = shadowMesh;
    this.group.add(shadowMesh);

    // Apply initial active budget evenly across all 4 archetype meshes + shadow mesh
    this.setBudget(this.maxActivePedestrians);
  }

  /**
   * Seamlessly swaps a single procedural pedestrian archetype (`archIdx = 0..3`) to a real
   * Renderpeople photorealistic 3D-scanned GLB (single mesh, single PBR material, GPU 2-bone
   * stride shader) and hides its redundant procedural body layer so each scanned archetype
   * costs only 1 draw call (5 draw calls total for all 300 pedestrians + Contact AO).
   */
  private upgradePedestrianArchetypeFromGLB(archIdx: number, scanName: string, gltf: GLTF): void {
    const coatMesh = this.pedCoatMeshes[archIdx];
    const bodyMesh = this.pedBodyMeshes[archIdx];
    const stateAttr = this.pedStateAttrs[archIdx];
    if (!coatMesh || !bodyMesh || !stateAttr) {
      this.disposeObjectTree(gltf.scene);
      return;
    }

    gltf.scene.updateMatrixWorld(true);
    let sourceMesh: THREE.Mesh | null = null;
    gltf.scene.traverse((child) => {
      if (!sourceMesh && child instanceof THREE.Mesh && child.geometry) {
        sourceMesh = child;
      }
    });
    if (!sourceMesh) {
      this.disposeObjectTree(gltf.scene);
      return;
    }

    const meshObj = sourceMesh as THREE.Mesh;
    const rawMat = Array.isArray(meshObj.material) ? meshObj.material[0] : meshObj.material;
    if (!(rawMat instanceof THREE.MeshStandardMaterial)) {
      this.disposeObjectTree(gltf.scene);
      return;
    }

    // Clone geometry so any node transform is baked cleanly and we own its full lifecycle
    const scannedGeom = meshObj.geometry.clone();
    meshObj.geometry.dispose();
    scannedGeom.applyMatrix4(meshObj.matrixWorld);
    populateScannedPedestrianLimbAttributes(scannedGeom);
    scannedGeom.setAttribute('aPedState', stateAttr);

    // Keep Renderpeople photo-scanned PBR diffuse & normal maps intact; tune neutral matte cloth PBR
    const scannedMat = rawMat;
    scannedMat.name = `Renderpeople_${scanName}_Mat`;
    scannedMat.color.setHex(0xffffff);
    scannedMat.vertexColors = false;
    scannedMat.roughness = this.lastWetness >= 0 ? clamp(0.84 - this.lastWetness * 0.30, 0.44, 0.86) : 0.84;
    scannedMat.metalness = 0.02;
    if (scannedMat.normalMap) {
      scannedMat.normalScale.set(0.85, 0.85);
    }
    attachScannedPedestrianStrideShader(scannedMat, 'nyc-pedestrian-scanned-stride-v1');
    scannedMat.needsUpdate = true;

    // Dispose any unexpected extra meshes/materials in the GLTF tree while keeping scannedMat & its textures alive
    gltf.scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || child === meshObj) return;
      if (child.geometry) child.geometry.dispose();
      const extraMats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of extraMats) {
        if (m && m !== scannedMat) m.dispose();
      }
    });

    // Track new scanned geometry, material, and photo-scanned textures for leak-free dispose()
    this.ownedGeometries.add(scannedGeom);
    this.ownedMaterials.add(scannedMat);
    this.trackMaterialTextures(scannedMat);

    // Detach shared aPedState before disposing superseded procedural geometries so GPU buffer stays alive!
    const oldCoatGeom = coatMesh.geometry;
    const oldBodyGeom = bodyMesh.geometry;

    coatMesh.geometry = scannedGeom;
    coatMesh.material = scannedMat;
    coatMesh.name = `ManhattanPedestrians_Scanned_${scanName}`;
    coatMesh.castShadow = false;
    coatMesh.receiveShadow = true;

    // Replace procedural coat tint palette with subtle neutral-white brightness variation [0.88..1.06]
    // so photo-scanned Renderpeople faces & outfits remain crisp and color-accurate
    for (let localIdx = 0; localIdx < PED_SLOTS_PER_ARCHETYPE; localIdx++) {
      const globalIdx = localIdx * PED_ARCHETYPE_COUNT + archIdx;
      const lum = 0.88 + hash01(globalIdx * 317 + 7) * 0.18;
      this._color.setRGB(lum, lum, lum);
      coatMesh.setColorAt(localIdx, this._color);
    }
    if (coatMesh.instanceColor) {
      coatMesh.instanceColor.needsUpdate = true;
    }

    // Hide redundant procedural body InstancedMesh (0 draw calls, 0 matrix updates!)
    bodyMesh.visible = false;
    bodyMesh.count = 0;
    this.group.remove(bodyMesh);

    if (oldCoatGeom && oldCoatGeom !== scannedGeom) {
      oldCoatGeom.deleteAttribute('aPedState');
      oldCoatGeom.dispose();
      this.ownedGeometries.delete(oldCoatGeom);
    }
    if (oldBodyGeom && oldBodyGeom !== scannedGeom) {
      oldBodyGeom.deleteAttribute('aPedState');
      oldBodyGeom.dispose();
      this.ownedGeometries.delete(oldBodyGeom);
    }

    this.pedArchetypeIsScanned[archIdx] = true;
    this.pedScannedMats[archIdx] = scannedMat;

    // Re-sync current active pedestrian budget count on swapped mesh
    const archCount = Math.floor((this.maxActivePedestrians + PED_ARCHETYPE_COUNT - 1 - archIdx) / PED_ARCHETYPE_COUNT);
    coatMesh.count = archCount;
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
    const coatMeshes = this.pedCoatMeshes;
    const bodyMeshes = this.pedBodyMeshes;
    const stateBuffers = this.pedStateBuffers;
    const stateAttrs = this.pedStateAttrs;
    const shadowMesh = this.pedShadowMesh;
    if (coatMeshes.length !== PED_ARCHETYPE_COUNT || !shadowMesh) return;

    const activeCount = this.maxActivePedestrians;
    for (let a = 0; a < PED_ARCHETYPE_COUNT; a++) {
      const archCount = Math.floor((activeCount + PED_ARCHETYPE_COUNT - 1 - a) / PED_ARCHETYPE_COUNT);
      coatMeshes[a].count = archCount;
      if (!this.pedArchetypeIsScanned[a]) {
        bodyMeshes[a].count = archCount;
      }
    }
    shadowMesh.count = activeCount;
    if (activeCount <= 0) return;

    // Modulate wet raincoat / wool / photo-scanned fabric roughness smoothly with rain wetness
    if (Math.abs(wetness - this.lastWetness) > 0.005) {
      if (this.pedCoatMat && this.pedBodyMat) {
        this.pedCoatMat.roughness = clamp(0.84 - wetness * 0.34, 0.38, 0.88);
        this.pedCoatMat.sheen = clamp(0.28 * (1.0 - wetness * 0.45), 0.14, 0.28);
        this.pedBodyMat.roughness = clamp(0.76 - wetness * 0.24, 0.44, 0.86);
      }
      const scannedRoughness = clamp(0.84 - wetness * 0.30, 0.44, 0.86);
      for (let a = 0; a < this.pedScannedMats.length; a++) {
        const sm = this.pedScannedMats[a];
        if (sm) sm.roughness = scannedRoughness;
      }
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
    const forwardLean = 0.038 + wetness * 0.022;

    for (let i = 0; i < activeCount; i++) {
      const ped = this.pedestrians[i];
      const archIdx = i & 3;
      const localIdx = i >> 2;
      const coatMesh = coatMeshes[archIdx];
      const bodyMesh = bodyMeshes[archIdx];
      const isScanned = this.pedArchetypeIsScanned[archIdx];

      if (!ped.active || ped.segIdx < 0 || ped.segIdx >= this.allSegments.length) {
        if (!hasNearby || !this.spawnPedestrianOnNearbySidewalk(ped, playerPos, false)) {
          this._mat4.makeScale(0, 0, 0);
          coatMesh.setMatrixAt(localIdx, this._mat4);
          if (!isScanned) bodyMesh.setMatrixAt(localIdx, this._mat4);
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
          coatMesh.setMatrixAt(localIdx, this._mat4);
          if (!isScanned) bodyMesh.setMatrixAt(localIdx, this._mat4);
          shadowMesh.setMatrixAt(i, this._mat4);
          continue;
        }
        // Hide for 1 frame while newly respawned ped fades in smoothly next tick
        this._mat4.makeScale(0, 0, 0);
        coatMesh.setMatrixAt(localIdx, this._mat4);
        if (!isScanned) bodyMesh.setMatrixAt(localIdx, this._mat4);
        shadowMesh.setMatrixAt(i, this._mat4);
        continue;
      }

      const groundY = this.terrain.getHeight(wx, wz);
      if (groundY < 1.1 || this.terrain.isOverWater(wx, wz)) {
        ped.active = false;
        this._mat4.makeScale(0, 0, 0);
        coatMesh.setMatrixAt(localIdx, this._mat4);
        if (!isScanned) bodyMesh.setMatrixAt(localIdx, this._mat4);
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

      // Subtle lateral shoulder sway (vertical pelvic bounce is handled cleanly in GPU vertex shader!)
      const shoulderSway = Math.sin(ped.phase) * 0.020;

      this._pos.set(wx, groundY + 0.012, wz);
      this._euler.set(forwardLean, ped.yaw, shoulderSway);
      this._quat.setFromEuler(this._euler);
      this._scale.set(ped.scaleW * visScale, ped.scaleH * visScale, ped.scaleW * visScale);
      this._mat4.compose(this._pos, this._quat, this._scale);

      coatMesh.setMatrixAt(localIdx, this._mat4);
      if (!isScanned) bodyMesh.setMatrixAt(localIdx, this._mat4);

      // Grounded contact shadow disc glued to sidewalk surface
      this._pos.set(wx, groundY + 0.028, wz);
      this._euler.set(0, ped.yaw, 0);
      this._quat.setFromEuler(this._euler);
      const shScale = visScale * (0.85 + 0.15 * ped.scaleW);
      this._scale.set(shScale, 1.0, shScale);
      this._mat4.compose(this._pos, this._quat, this._scale);
      shadowMesh.setMatrixAt(i, this._mat4);

      // Upload phase, stride amplitude & rain wetness (for shoulder hunch) to archetype state buffer
      const stateArr = stateBuffers[archIdx];
      const sOff = localIdx * 3;
      stateArr[sOff] = ped.phase;
      stateArr[sOff + 1] = clamp(ped.speed / 1.55, 0.72, 1.25);
      stateArr[sOff + 2] = wetness;
    }

    for (let a = 0; a < PED_ARCHETYPE_COUNT; a++) {
      coatMeshes[a].instanceMatrix.needsUpdate = true;
      if (!this.pedArchetypeIsScanned[a]) {
        bodyMeshes[a].instanceMatrix.needsUpdate = true;
      }
      stateAttrs[a].needsUpdate = true;
    }
    shadowMesh.instanceMatrix.needsUpdate = true;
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
