/**
 * Dynamic Manhattan Street & Rooftop Enemy Spawner, Articulated AI State Machine,
 * and Dual Desktop + Meta Quest 3S VR Combat Engine for Super Hero New York.
 *
 * Design & Engineering Guarantees:
 *  - ZERO trick banners, trick-name overlays, or combo-counter text lines over the viewport.
 *    100% diegetic 3D feedback: glowing Spider-Sense arc/rim, 3D laser sight, overhead
 *    telegraph rings, sculpted braided-silk web-cocoons, plasma bolts, hit sparks, shockwaves,
 *    and audio/haptic event callbacks.
 *  - FILM-REFERENCE AAA 3D QUALITY: Zero bare primitive boxes/cylinders/spheres/cones.
 *    All custom runtime projectiles & sparks use >= 24 radial segment sculpted LatheGeometry
 *    or >= 36 segment RingGeometry shaders; all enemy rigs & crime heist props use shared
 *    multi-layer PBR resources from `enemyModels.ts`.
 *  - ZERO PER-FRAME HEAP ALLOCATIONS inside `update()`, radar getters, and spatial queries
 *    for locked 60 FPS PC (GTX 1650) and 72/90 FPS Meta Quest 3S Mobile VR.
 *  - COMFORT-SAFE VR: Never hijacks VR camera rotation; supports physical VR punches
 *    (hand speed > 2.15 m/s with uppercut launches), wrist-aimed Impact Web-Shots,
 *    VR Web-Yank pulls, and physical VR head-duck dodging.
 */

import * as THREE from 'three';
import type {
  BuildingCollider,
  BuildingPenthouseOBB,
  CameraMode,
  EncounterLocationKind,
  EnemyArchetype,
  HandSide,
  HeroPhysicsState,
  InputSnapshot,
  RadarEncounterMarker,
  RadarEnemyBlip,
} from '../types';
import type { TileStreamManager } from '../world/tileStreamManager';
import {
  buildArticulatedEnemyRig,
  buildCrimeObjectiveProp,
  buildSpiderSenseVisual,
  createEnemyArchetypeResources,
  disposeEnemyRig,
  type CrimeObjectiveVisual,
  type EnemyModelResources,
  type EnemyRig,
  type SpiderSenseVisual,
} from './enemyModels';

// ============================================================================
// Public Interfaces & Types
// ============================================================================

export type HeroCombatPoseKind =
  | 'punch-left'
  | 'punch-right'
  | 'kick'
  | 'web-shot-left'
  | 'web-shot-right'
  | 'dodge';

export type EnemyState =
  | 'patrol'
  | 'alert'
  | 'telegraph'
  | 'attack'
  | 'stagger'
  | 'launched'
  | 'webbed'
  | 'cocooned'
  | 'defeated';

export interface CombatEvents {
  onPunchHit?: (
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    heavy: boolean,
    comboStep: number,
    handSide?: 'left' | 'right'
  ) => void;
  onWebShotFired?: (side: 'left' | 'right', origin: THREE.Vector3, target: THREE.Vector3) => void;
  onWebShotHit?: (pos: THREE.Vector3, normal: THREE.Vector3, cocooned: boolean) => void;
  onEnemyDefeated?: (pos: THREE.Vector3, archetype: EnemyArchetype) => void;
  onSpiderSense?: (threatDir: THREE.Vector3, urgency: number) => void;
  onPerfectDodge?: (pos: THREE.Vector3) => void;
  onEnemyBlasterShot?: (origin: THREE.Vector3) => void;
  onHeroDamaged?: (damage: number, knockDir: THREE.Vector3) => void;
  onEncounterSpawned?: (kind: EncounterLocationKind, pos: THREE.Vector3, count: number) => void;
  onEncounterCleared?: (kind: EncounterLocationKind, pos: THREE.Vector3) => void;
  onHeroCombatPose?: (kind: HeroCombatPoseKind, targetPos?: THREE.Vector3) => void;
}

export interface CombatTelemetry {
  encounterActive: boolean;
  encounterKind: EncounterLocationKind | null;
  encounterPos: [number, number, number] | null;
  encounterDistanceM: number;
  encounterTotal: number;
  enemiesAlive: number;
  enemiesWebbed: number;
  enemiesCocooned: number;
  enemiesDefeatedTotal: number;
  encountersCleared: number;
  spiderSenseActive: boolean;
  spiderSenseUrgency: number;
  heroHealth: number;
  heroMaxHealth: number;
  perfectDodges: number;
  meleeHits: number;
  vrPunchHits: number;
  webShotsHit: number;
  wallSplats: number;
  activeEnemies: Array<{
    id: number;
    archetype: EnemyArchetype;
    state: EnemyState;
    x: number;
    y: number;
    z: number;
    webbed: number;
  }>;
}

export interface CombatFrameResult {
  spiderSenseUrgency: number;
  spiderSenseActive: boolean;
  threatDirection: THREE.Vector3;
  consumedLeftSwing: boolean;
  consumedRightSwing: boolean;
  vrLeftTargetLocked: boolean;
  vrLeftTargetPos: THREE.Vector3;
  vrRightTargetLocked: boolean;
  vrRightTargetPos: THREE.Vector3;
  heroDodging: boolean;
  heroCounterBoost: number;
  inCombat: boolean;
  enemiesAlive: number;
  encounterActive: boolean;
  encounterKind: EncounterLocationKind | null;
}

// ============================================================================
// Constants & Tuning Parameters
// ============================================================================

// Numeric mirrors of const enum RoadClass in spatialFormat.ts (isolatedModules safe)
const ROAD_CLASS_LOCAL = 0;
const ROAD_CLASS_AVENUE = 1;
const ROAD_CLASS_HIGHWAY = 2;
const ROAD_CLASS_BRIDGE = 3;

const TWO_PI = Math.PI * 2;
const ENEMY_GRAVITY = 23.5;

// Encounter spawner timings & Manhattan geometry constraints
const INITIAL_SPAWN_DELAY_S = 4.0;
const POST_CLEAR_RESPAWN_DELAY_S = 6.5;
const SPAWN_RETRY_DELAY_S = 1.6;
const AUTO_SPAWN_MIN_DIST_M = 75.0;
const AUTO_SPAWN_MAX_DIST_M = 195.0;
const FORCE_SPAWN_MIN_DIST_M = 32.0;
const FORCE_SPAWN_MAX_DIST_M = 130.0;
const UNENGAGED_RECYCLE_DIST_M = 390.0;
const ENGAGED_RECYCLE_DIST_M = 540.0;

const ROOFTOP_MIN_TOP_Y = 24.0;
const ROOFTOP_MAX_TOP_Y = 185.0;
const ROOFTOP_MIN_SPAN_M = 14.0;
const ROOFTOP_SLOT_INSET_M = 2.6;
const ROOFTOP_AI_MARGIN_M = 1.35;

// Combat ranges & timings
const DESKTOP_CLOSE_MELEE_SWING_CONSUME_M = 6.5;
const DESKTOP_MELEE_TARGET_MAX_M = 16.0;
const DESKTOP_MELEE_DIRECT_RANGE_M = 2.55;
const DESKTOP_MELEE_COOLDOWN_S = 0.27;
const COMBO_RESET_WINDOW_S = 1.4;

const WEB_SHOT_SPEED_MPS = 62.0;
const WEB_SHOT_MAX_RANGE_M = 48.0;
const WEB_SHOT_COOLDOWN_S = 0.16;
const WEB_AIM_MAX_DIST_M = 45.0;
const VR_AIM_COS_CONE = Math.cos(THREE.MathUtils.degToRad(10.0));
const DESKTOP_AIM_COS_CONE = Math.cos(THREE.MathUtils.degToRad(14.0));
const VR_WEB_YANK_WINDOW_S = 1.65;
const VR_WEB_YANK_SPEED_MPS = 2.0;

const VR_PUNCH_MIN_SPEED_MPS = 2.15;
const VR_PUNCH_MAX_SPEED_MPS = 8.0;
const VR_PUNCH_HEAVY_SPEED_MPS = 4.4;
const VR_PUNCH_HIT_RADIUS_M = 1.55;
const VR_PUNCH_COOLDOWN_S = 0.24;

const PLASMA_BOLT_SPEED_MPS = 36.0;
const PLASMA_BOLT_MAX_LIFE_S = 2.4;
const PLASMA_SENSE_RANGE_M = 14.0;

const DODGE_IFRAME_DURATION_S = 0.34;
const DODGE_COOLDOWN_S = 0.56;
const PERFECT_DODGE_URGENCY_MIN = 0.35;
const COUNTER_BOOST_DURATION_S = 2.6;
const SPIDER_SENSE_SFX_COOLDOWN_S = 0.65;

const HERO_MAX_HEALTH = 100.0;
const HERO_REGEN_DELAY_S = 5.0;
const HERO_REGEN_RATE_PER_S = 9.0;
const HERO_HIT_INVULN_S = 0.55;

// Fixed pools (zero runtime Three.js allocations!)
const MAX_IMPACT_WEBS = 18;
const MAX_PLASMA_BOLTS = 14;
const MAX_SPARK_INSTANCES = 56;
const MAX_SHOCKWAVES = 4;
const MAX_SIMULTANEOUS_MELEE_ATTACKERS = 2;

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const UNIT_Z = new THREE.Vector3(0, 0, 1);

interface ArchetypeStats {
  readonly maxHp: number;
  readonly moveSpeed: number;
  readonly patrolSpeed: number;
  readonly attackRange: number;
  readonly preferredMinDist: number;
  readonly preferredMaxDist: number;
  readonly maxFireRange: number;
  readonly telegraphDuration: number;
  readonly attackDuration: number;
  readonly attackHitTime: number;
  readonly attackCooldown: number;
  readonly damage: number;
  readonly webGainPerShot: number;
  readonly bodyRadius: number;
  readonly centerOffsetY: number;
  readonly headOffsetY: number;
  readonly hipY: number;
  readonly headTopY: number;
  readonly weaponRestPitchX: number;
  readonly baseVisorIntensity: number;
}

const ARCHETYPE_STATS: Record<EnemyArchetype, ArchetypeStats> = {
  brawler: {
    maxHp: 100,
    moveSpeed: 6.4,
    patrolSpeed: 1.9,
    attackRange: 2.4,
    preferredMinDist: 1.8,
    preferredMaxDist: 2.4,
    maxFireRange: 0,
    telegraphDuration: 0.78,
    attackDuration: 0.38,
    attackHitTime: 0.12,
    attackCooldown: 1.35,
    damage: 14,
    webGainPerShot: 0.4,
    bodyRadius: 0.42,
    centerOffsetY: 1.12,
    headOffsetY: 1.66,
    hipY: 0.94,
    headTopY: 1.8,
    weaponRestPitchX: 0.72,
    baseVisorIntensity: 2.2,
  },
  marksman: {
    maxHp: 80,
    moveSpeed: 4.9,
    patrolSpeed: 1.6,
    attackRange: 34.0,
    preferredMinDist: 12.0,
    preferredMaxDist: 34.0,
    maxFireRange: 54.0,
    telegraphDuration: 0.95,
    attackDuration: 0.34,
    attackHitTime: 0.05,
    attackCooldown: 2.15,
    damage: 16,
    webGainPerShot: 0.4,
    bodyRadius: 0.38,
    centerOffsetY: 1.12,
    headOffsetY: 1.66,
    hipY: 0.94,
    headTopY: 1.8,
    weaponRestPitchX: 1.12,
    baseVisorIntensity: 2.5,
  },
  heavy: {
    maxHp: 185,
    moveSpeed: 4.2,
    patrolSpeed: 1.3,
    attackRange: 3.1,
    preferredMinDist: 2.3,
    preferredMaxDist: 3.1,
    maxFireRange: 0,
    telegraphDuration: 1.05,
    attackDuration: 0.52,
    attackHitTime: 0.17,
    attackCooldown: 2.05,
    damage: 26,
    webGainPerShot: 0.28,
    bodyRadius: 0.56,
    centerOffsetY: 1.28,
    headOffsetY: 1.92,
    hipY: 1.06,
    headTopY: 2.1,
    weaponRestPitchX: 0.0,
    baseVisorIntensity: 2.4,
  },
};

// Pre-warmed pool archetypes: 3 brawlers + 3 marksmen + 1 heavy = 7 slots
// Covers every PC 5-enemy and Quest 3S 4-enemy street/rooftop composition with zero runtime allocs!
const POOL_ARCHETYPES: readonly EnemyArchetype[] = [
  'brawler',
  'brawler',
  'brawler',
  'marksman',
  'marksman',
  'marksman',
  'heavy',
];

// ============================================================================
// Internal Pooled Runtime Structs
// ============================================================================

interface EnemyEntity {
  readonly id: number;
  readonly archetype: EnemyArchetype;
  readonly stats: ArchetypeStats;
  readonly rig: EnemyRig;
  readonly baseVisorColor: THREE.Color;
  readonly secondaryShadowMeshes: THREE.Mesh[];

  active: boolean;
  state: EnemyState;
  stateTime: number;
  staggerDuration: number;

  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  grounded: boolean;
  onEncounterRoof: boolean;

  hp: number;
  maxHp: number;
  webbed: number; // 0..1
  wallSplatted: boolean;
  wallNormal: THREE.Vector3;

  patrolAnchor: THREE.Vector3;
  patrolAngle: number;
  patrolDir: number;
  strafeDir: number;

  attackCooldown: number;
  attackDidTrigger: boolean;
  lockedAimTarget: THREE.Vector3;

  // Juice / animation state
  animPhase: number;
  stridePhase: number;
  hitFlashTimer: number;
  hitShakeTimer: number;
  hitShakeDirX: number;
  hitShakeDirZ: number;
  fallSideSign: number;

  // VR Web-Yank tracking
  lastWebbedSide: HandSide;
  lastWebbedTime: number;
  yankConsumed: boolean;
}

interface EncounterRuntime {
  active: boolean;
  kind: EncounterLocationKind;
  center: THREE.Vector3;
  spawnTime: number;
  engaged: boolean;
  cleared: boolean;
  clearTimer: number;
  totalSpawned: number;
  alertLevel: number;
  // Rooftop containment snapshot (zero dangling references)
  hasRoofBounds: boolean;
  roofTopY: number;
  roofMinX: number;
  roofMaxX: number;
  roofMinZ: number;
  roofMaxZ: number;
  roofRing: Float32Array | null;
  roofBuildingId: number;
  penthouse: BuildingPenthouseOBB | null;
}

interface ImpactWebProjectile {
  active: boolean;
  side: HandSide;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  distanceTraveled: number;
  targetEnemyId: number;
  mesh: THREE.Mesh;
}

interface PlasmaBoltProjectile {
  active: boolean;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  damage: number;
  mesh: THREE.Mesh;
}

interface CombatSparkParticle {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
  r: number;
  g: number;
  b: number;
}

interface ShockwaveRingSlot {
  active: boolean;
  age: number;
  duration: number;
  maxRadius: number;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

interface ZipLungeState {
  active: boolean;
  targetEnemyId: number;
  elapsed: number;
  maxDuration: number;
  comboStep: number;
  heavy: boolean;
}

// ============================================================================
// Pure Zero-Allocation Math & Polygon Geometry Helpers
// ============================================================================

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function wrapAngle(a: number): number {
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  else if (r < -Math.PI) r += TWO_PI;
  return r;
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const delta = wrapAngle(target - current);
  return wrapAngle(current + delta * (1 - Math.exp(-lambda * dt)));
}

function pointInRing2D(px: number, pz: number, ring: Float32Array): boolean {
  const n = ring.length >> 1;
  if (n < 3) return false;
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

function distSqToRingBoundary2D(px: number, pz: number, ring: Float32Array): number {
  const n = ring.length >> 1;
  if (n < 3) return Infinity;
  let bestDistSq = Infinity;
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    const ax = ring[i * 2];
    const az = ring[i * 2 + 1];
    const ex = ring[j * 2] - ax;
    const ez = ring[j * 2 + 1] - az;
    const lenSq = ex * ex + ez * ez;
    let t = 0;
    if (lenSq > 1e-8) {
      t = clamp(((px - ax) * ex + (pz - az) * ez) / lenSq, 0, 1);
    }
    const dx = px - (ax + ex * t);
    const dz = pz - (az + ez * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) bestDistSq = dSq;
  }
  return bestDistSq;
}

function resolveBuildingRing(
  b: BuildingCollider,
  fallbackBuf: Float32Array
): Float32Array | null {
  if (b.ring && b.ring.length >= 6) {
    return b.ring;
  }
  if (
    !Number.isFinite(b.minX) ||
    !Number.isFinite(b.maxX) ||
    !Number.isFinite(b.minZ) ||
    !Number.isFinite(b.maxZ) ||
    b.maxX - b.minX < 0.5 ||
    b.maxZ - b.minZ < 0.5
  ) {
    return null;
  }
  fallbackBuf[0] = b.minX;
  fallbackBuf[1] = b.minZ;
  fallbackBuf[2] = b.maxX;
  fallbackBuf[3] = b.minZ;
  fallbackBuf[4] = b.maxX;
  fallbackBuf[5] = b.maxZ;
  fallbackBuf[6] = b.minX;
  fallbackBuf[7] = b.maxZ;
  return fallbackBuf;
}

function resolveBuildingRoofRing(
  b: BuildingCollider,
  fallbackBuf: Float32Array
): Float32Array | null {
  if (b.topRing && b.topRing.length >= 6) return b.topRing;
  return resolveBuildingRing(b, fallbackBuf);
}

/**
 * Exact OBB containment check matching `tileGeometryBuilder.ts` rooftop mechanical penthouses
 * (`lu = dx * cosA - dz * sinA`, `lv = dx * sinA + dz * cosA`).
 */
function isInsidePenthouseOBB(
  x: number,
  z: number,
  ph: BuildingPenthouseOBB | null | undefined,
  margin: number
): boolean {
  if (!ph) return false;
  const dx = x - ph.cx;
  const dz = z - ph.cz;
  const lu = Math.abs(dx * ph.cosA - dz * ph.sinA);
  const lv = Math.abs(dx * ph.sinA + dz * ph.cosA);
  return lu < ph.halfW + margin && lv < ph.halfD + margin;
}

/**
 * Pushes `(x, z)` cleanly out to the nearest exterior face of a rooftop mechanical penthouse OBB.
 * Writes result into `out2` (`[x, z]`) with zero heap allocation; returns true if pushed.
 */
function pushOutOfPenthouseOBB(
  x: number,
  z: number,
  ph: BuildingPenthouseOBB | null | undefined,
  margin: number,
  out2: Float32Array
): boolean {
  out2[0] = x;
  out2[1] = z;
  if (!ph) return false;
  const dx = x - ph.cx;
  const dz = z - ph.cz;
  const u = dx * ph.cosA - dz * ph.sinA;
  const v = dx * ph.sinA + dz * ph.cosA;
  const limU = ph.halfW + margin;
  const limV = ph.halfD + margin;
  const penU = limU - Math.abs(u);
  const penV = limV - Math.abs(v);
  if (penU <= 0 || penV <= 0) return false;

  let nu = u;
  let nv = v;
  if (penU < penV) {
    nu = u >= 0 ? limU : -limU;
  } else {
    nv = v >= 0 ? limV : -limV;
  }
  // Exact inverse OBB transform matching `tileGeometryBuilder.ts`
  out2[0] = ph.cx + nu * ph.cosA + nv * ph.sinA;
  out2[1] = ph.cz - nu * ph.sinA + nv * ph.cosA;
  return true;
}

/**
 * Closest squared distance from segment AB to vertical capsule segment (cx, y0..y1, cz).
 * Zero allocations. Writes closest point on AB into `outHit`.
 */
function segmentToVerticalCapsuleDistSq(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  y0: number,
  y1: number,
  cz: number,
  outHit: THREE.Vector3
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const midY = (y0 + y1) * 0.5;

  let t = 0;
  if (abLenSq > 1e-8) {
    t = clamp(((cx - ax) * abx + (midY - ay) * aby + (cz - az) * abz) / abLenSq, 0, 1);
  }
  const px = ax + abx * t;
  const py = ay + aby * t;
  const pz = az + abz * t;
  const clampedY = clamp(py, y0, y1);

  outHit.set(px, py, pz);
  const dx = px - cx;
  const dy = py - clampedY;
  const dz = pz - cz;
  return dx * dx + dy * dy + dz * dz;
}

// ============================================================================
// Film-Reference >= 24-Segment Combat Projectile & VFX Geometries
// (ZERO bare Box/Cylinder/Sphere/Cone primitives!)
// ============================================================================

function buildLatheAlongZ(
  profile: ReadonlyArray<readonly [number, number]>,
  segments = 24
): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < profile.length; i++) {
    pts.push(new THREE.Vector2(Math.max(0.0005, profile[i][0]), profile[i][1]));
  }
  const geo = new THREE.LatheGeometry(pts, segments);
  // Lathe revolves around +Y; rotate +PI/2 around X so axis points cleanly along +Z!
  geo.rotateX(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 24-segment aerodynamic sculpted braided-silk Impact Web bolus + tapered trailing wake.
 */
function buildImpactWebProjectileGeometry(): THREE.BufferGeometry {
  return buildLatheAlongZ(
    [
      [0.003, -0.44],
      [0.014, -0.30],
      [0.026, -0.15],
      [0.048, -0.04],
      [0.074, 0.03],
      [0.082, 0.09],
      [0.068, 0.15],
      [0.036, 0.19],
      [0.004, 0.21],
    ],
    24
  );
}

/**
 * 24-segment sleek crimson-orange plasma tracer bolt elongated along +Z.
 */
function buildPlasmaBoltGeometry(): THREE.BufferGeometry {
  return buildLatheAlongZ(
    [
      [0.003, -0.68],
      [0.018, -0.46],
      [0.034, -0.18],
      [0.046, 0.12],
      [0.044, 0.34],
      [0.026, 0.46],
      [0.004, 0.52],
    ],
    24
  );
}

/**
 * 24-segment tapered kinetic spark dart for GPU-instanced combat impact bursts.
 */
function buildSparkShardGeometry(): THREE.BufferGeometry {
  return buildLatheAlongZ(
    [
      [0.002, -0.14],
      [0.016, -0.04],
      [0.024, 0.02],
      [0.014, 0.08],
      [0.002, 0.13],
    ],
    24
  );
}

function createPlasmaBoltMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uCoreColor: { value: new THREE.Color(0xfff1cc) },
      uRimColor: { value: new THREE.Color(0xff2836) },
    },
    vertexShader: /* glsl */ `
      varying float vZ;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vZ = clamp((position.z + 0.68) / 1.20, 0.0, 1.0);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uCoreColor;
      uniform vec3 uRimColor;
      varying float vZ;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float core = pow(facing, 1.5);
        float tailFade = smoothstep(0.0, 0.35, vZ);
        vec3 col = mix(uRimColor, uCoreColor, clamp(core * 0.8 + vZ * 0.35, 0.0, 1.0));
        gl_FragColor = vec4(col * 1.9, clamp(tailFade * (0.55 + 0.45 * core), 0.0, 1.0));
      }
    `,
  });
}

function createShockwaveRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color(0xff6b22) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vLocalXZ;
      void main() {
        vLocalXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uProgress;
      uniform vec3 uColor;
      varying vec2 vLocalXZ;
      void main() {
        float r = length(vLocalXZ);
        float ring = exp(-pow((r - 0.82) / 0.11, 2.0));
        float inner = exp(-pow((r - 0.58) / 0.08, 2.0)) * 0.45;
        float fade = (1.0 - uProgress) * (1.0 - uProgress);
        float alpha = (ring + inner) * fade * 0.92;
        if (alpha < 0.01) discard;
        vec3 hot = mix(uColor, vec3(1.0, 0.95, 0.82), ring * 0.55);
        gl_FragColor = vec4(hot * 1.65, alpha);
      }
    `,
  });
}

// ============================================================================
// EnemyManager — Complete Manhattan Combat & Encounter Engine
// ============================================================================

export class EnemyManager {
  private readonly scene: THREE.Scene;
  private readonly streamer: TileStreamManager;
  private readonly events: CombatEvents;

  private readonly root: THREE.Group;
  private readonly resources: EnemyModelResources;
  private readonly spiderSense: SpiderSenseVisual;
  private readonly streetObjective: CrimeObjectiveVisual;
  private readonly rooftopObjective: CrimeObjectiveVisual;

  // Pre-warmed character pool
  private readonly enemies: EnemyEntity[] = [];

  // Shared projectile, shockwave, and spark pools (zero runtime allocations!)
  private readonly impactWebGeo: THREE.BufferGeometry;
  private readonly impactWebMat: THREE.MeshStandardMaterial;
  private readonly impactWebs: ImpactWebProjectile[] = [];

  private readonly plasmaBoltGeo: THREE.BufferGeometry;
  private readonly plasmaBoltMat: THREE.ShaderMaterial;
  private readonly plasmaBolts: PlasmaBoltProjectile[] = [];

  private readonly shockwaveGeo: THREE.BufferGeometry;
  private readonly shockwaves: ShockwaveRingSlot[] = [];

  private readonly sparkGeo: THREE.BufferGeometry;
  private readonly sparkMat: THREE.MeshBasicMaterial;
  private readonly sparkInstanced: THREE.InstancedMesh;
  private readonly sparks: CombatSparkParticle[] = [];
  private sparkCursor = 0;

  // Hardware budget
  private isQuestMobile = false;
  private maxSquadSize = 5;

  // Encounter director state
  private readonly encounter: EncounterRuntime = {
    active: false,
    kind: 'street',
    center: new THREE.Vector3(),
    spawnTime: 0,
    engaged: false,
    cleared: false,
    clearTimer: 0,
    totalSpawned: 0,
    alertLevel: 0,
    hasRoofBounds: false,
    roofTopY: 0,
    roofMinX: 0,
    roofMaxX: 0,
    roofMinZ: 0,
    roofMaxZ: 0,
    roofRing: null,
    roofBuildingId: -1,
    penthouse: null,
  };
  private lastEncounterKind: EncounterLocationKind | null = null;
  private nextSpawnDelay = INITIAL_SPAWN_DELAY_S;
  private rngState = 0x51a7c3d9;

  // Hero combat state
  private heroHealth = HERO_MAX_HEALTH;
  private timeSinceHeroDamaged = HERO_REGEN_DELAY_S;
  private heroHitInvulnTimer = 0;

  private meleeCooldown = 0;
  private comboStep = 0;
  private comboResetTimer = 0;
  private leftWebCooldown = 0;
  private rightWebCooldown = 0;
  private lastWebShotSide: HandSide = 'right';

  private vrLeftPunchCooldown = 0;
  private vrRightPunchCooldown = 0;

  private dodgeIFrameTimer = 0;
  private dodgeCooldown = 0;
  private dodgeSideSign = 1;
  private counterBoostTimer = 0;
  private prevVrHeadRelY = 1.62;
  private hasPrevVrHeadRelY = false;

  private spiderSenseUrgency = 0;
  private spiderSenseVisualIntensity = 0;
  private spiderSenseSfxCooldown = 0;
  private readonly spiderSenseThreatDir = new THREE.Vector3(0, 0, -1);

  private readonly zipLunge: ZipLungeState = {
    active: false,
    targetEnemyId: -1,
    elapsed: 0,
    maxDuration: 0.28,
    comboStep: 1,
    heavy: false,
  };

  // Last known hero pose (used as fallback if forceSpawnEncounter omits heroPos/heroFwd)
  private readonly lastHeroPos = new THREE.Vector3();
  private readonly lastHeroFwd = new THREE.Vector3(0, 0, -1);
  private hasLastHeroPose = false;

  // Session counters for telemetry
  private enemiesDefeatedTotal = 0;
  private encountersCleared = 0;
  private perfectDodges = 0;
  private meleeHits = 0;
  private vrPunchHits = 0;
  private webShotsHit = 0;
  private wallSplats = 0;

  // Zero-allocation reusable outputs & scratch buffers
  private readonly frameResult: CombatFrameResult = {
    spiderSenseUrgency: 0,
    spiderSenseActive: false,
    threatDirection: new THREE.Vector3(0, 0, -1),
    consumedLeftSwing: false,
    consumedRightSwing: false,
    vrLeftTargetLocked: false,
    vrLeftTargetPos: new THREE.Vector3(),
    vrRightTargetLocked: false,
    vrRightTargetPos: new THREE.Vector3(),
    heroDodging: false,
    heroCounterBoost: 0,
    inCombat: false,
    enemiesAlive: 0,
    encounterActive: false,
    encounterKind: null,
  };

  private readonly radarEncounterScratch: RadarEncounterMarker = {
    x: 0,
    y: 0,
    z: 0,
    kind: 'street',
    remaining: 0,
  };
  private readonly radarEnemiesPool: RadarEnemyBlip[] = [];
  private readonly radarEnemiesOut: RadarEnemyBlip[] = [];

  private readonly telemetryPosScratch: [number, number, number] = [0, 0, 0];
  private readonly telemetryScratch: CombatTelemetry = {
    encounterActive: false,
    encounterKind: null,
    encounterPos: null,
    encounterDistanceM: 0,
    encounterTotal: 0,
    enemiesAlive: 0,
    enemiesWebbed: 0,
    enemiesCocooned: 0,
    enemiesDefeatedTotal: 0,
    encountersCleared: 0,
    spiderSenseActive: false,
    spiderSenseUrgency: 0,
    heroHealth: HERO_MAX_HEALTH,
    heroMaxHealth: HERO_MAX_HEALTH,
    perfectDodges: 0,
    meleeHits: 0,
    vrPunchHits: 0,
    webShotsHit: 0,
    wallSplats: 0,
    activeEnemies: [],
  };

  private readonly penthousePushScratch = new Float32Array(2);
  private readonly roofCandX = new Float32Array(12);
  private readonly roofCandZ = new Float32Array(12);

  private readonly buildingScratch: BuildingCollider[] = [];
  private readonly overlapScratch: BuildingCollider[] = [];
  private readonly fallbackRingA = new Float32Array(8);
  private readonly fallbackRingB = new Float32Array(8);
  private readonly spawnSlotX = new Float32Array(8);
  private readonly spawnSlotZ = new Float32Array(8);
  private readonly spawnSlotY = new Float32Array(8);
  private readonly spawnCenterScratch = new THREE.Vector3();
  private readonly spawnTangentScratch = new THREE.Vector3();

  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();
  private readonly _v4 = new THREE.Vector3();
  private readonly _v5 = new THREE.Vector3();
  private readonly _v6 = new THREE.Vector3();
  private readonly _vFallbackPos = new THREE.Vector3(0, 14, 0);
  private readonly _vFallbackFwd = new THREE.Vector3(0, 0, -1);
  private readonly _vHeroHead = new THREE.Vector3();
  private readonly _vHeroChest = new THREE.Vector3();
  private readonly _vCamPos = new THREE.Vector3();
  private readonly _vCamFwd = new THREE.Vector3();
  private readonly _vCamRight = new THREE.Vector3();
  private readonly _q1 = new THREE.Quaternion();
  private readonly _q2 = new THREE.Quaternion();
  private readonly _qCam = new THREE.Quaternion();
  private readonly _qInvRoot = new THREE.Quaternion();
  private readonly _m1 = new THREE.Matrix4();
  private readonly _scaleScratch = new THREE.Vector3(1, 1, 1);
  private readonly _colorScratch = new THREE.Color();
  private readonly _colorWhiteFlash = new THREE.Color(0xffffff);
  private readonly _colorWebFlash = new THREE.Color(0x9ee8ff);

  private disposed = false;

  constructor(scene: THREE.Scene, streamer: TileStreamManager, events?: CombatEvents) {
    this.scene = scene;
    this.streamer = streamer;
    this.events = events ?? {};

    this.root = new THREE.Group();
    this.root.name = 'ManhattanCombatRoot';
    this.scene.add(this.root);

    // 1. Build shared film-reference enemy resources & diegetic 3D visuals once
    this.resources = createEnemyArchetypeResources();
    this.spiderSense = buildSpiderSenseVisual();
    this.root.add(this.spiderSense.root);

    this.streetObjective = buildCrimeObjectiveProp(this.resources, 'street');
    this.streetObjective.root.visible = false;
    this.root.add(this.streetObjective.root);

    this.rooftopObjective = buildCrimeObjectiveProp(this.resources, 'rooftop');
    this.rooftopObjective.root.visible = false;
    this.root.add(this.rooftopObjective.root);

    // 2. Pre-warm articulated enemy rig pool (zero mid-swing allocation or shader hitches!)
    for (let i = 0; i < POOL_ARCHETYPES.length; i++) {
      const archetype = POOL_ARCHETYPES[i];
      const stats = ARCHETYPE_STATS[archetype];
      const rig = buildArticulatedEnemyRig(archetype, this.resources);
      rig.root.visible = false;
      this.root.add(rig.root);

      const secondaryShadowMeshes: THREE.Mesh[] = [rig.secondaryShadowMesh];

      this.enemies.push({
        id: i + 1,
        archetype,
        stats,
        rig,
        baseVisorColor: rig.visorMaterial.emissive.clone(),
        secondaryShadowMeshes,
        active: false,
        state: 'patrol',
        stateTime: 0,
        staggerDuration: 0.45,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        yaw: 0,
        grounded: true,
        onEncounterRoof: false,
        hp: stats.maxHp,
        maxHp: stats.maxHp,
        webbed: 0,
        wallSplatted: false,
        wallNormal: new THREE.Vector3(0, 0, 1),
        patrolAnchor: new THREE.Vector3(),
        patrolAngle: (i / POOL_ARCHETYPES.length) * TWO_PI,
        patrolDir: i % 2 === 0 ? 1 : -1,
        strafeDir: i % 2 === 0 ? 1 : -1,
        attackCooldown: 0.8 + i * 0.25,
        attackDidTrigger: false,
        lockedAimTarget: new THREE.Vector3(),
        animPhase: i * 1.37,
        stridePhase: 0,
        hitFlashTimer: 0,
        hitShakeTimer: 0,
        hitShakeDirX: 0,
        hitShakeDirZ: 0,
        fallSideSign: i % 2 === 0 ? 1 : -1,
        lastWebbedSide: 'right',
        lastWebbedTime: -10,
        yankConsumed: true,
      });

      this.radarEnemiesPool.push({
        x: 0,
        z: 0,
        archetype,
        telegraphing: false,
      });
    }

    // 3. Pooled 24-segment Sculpted Impact Web-Shot Projectiles
    this.impactWebGeo = buildImpactWebProjectileGeometry();
    this.impactWebMat = this.resources.sharedMaterials.webCocoon.clone();
    this.impactWebMat.emissive.setHex(0x88ccff);
    this.impactWebMat.emissiveIntensity = 0.72;

    for (let i = 0; i < MAX_IMPACT_WEBS; i++) {
      const mesh = new THREE.Mesh(this.impactWebGeo, this.impactWebMat);
      mesh.name = 'ImpactWebProjectile';
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      this.root.add(mesh);
      this.impactWebs.push({
        active: false,
        side: 'right',
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        distanceTraveled: 0,
        targetEnemyId: -1,
        mesh,
      });
    }

    // 4. Pooled 24-segment Crimson-Orange Enemy Plasma Tracer Bolts
    this.plasmaBoltGeo = buildPlasmaBoltGeometry();
    this.plasmaBoltMat = createPlasmaBoltMaterial();
    for (let i = 0; i < MAX_PLASMA_BOLTS; i++) {
      const mesh = new THREE.Mesh(this.plasmaBoltGeo, this.plasmaBoltMat);
      mesh.name = 'EnemyPlasmaBolt';
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      mesh.renderOrder = 24;
      this.root.add(mesh);
      this.plasmaBolts.push({
        active: false,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        damage: 16,
        mesh,
      });
    }

    // 5. Pooled 36-segment Expanding Shockwave Rings (Heavy Slam & Perfect Dodge)
    this.shockwaveGeo = new THREE.RingGeometry(0.32, 1.0, 36, 1);
    this.shockwaveGeo.rotateX(-Math.PI * 0.5);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const mat = createShockwaveRingMaterial();
      const mesh = new THREE.Mesh(this.shockwaveGeo, mat);
      mesh.name = 'CombatShockwaveRing';
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 26;
      this.root.add(mesh);
      this.shockwaves.push({
        active: false,
        age: 0,
        duration: 0.45,
        maxRadius: 4.0,
        mesh,
        material: mat,
      });
    }

    // 6. Single-Draw-Call Instanced 24-Segment Kinetic Hit Spark Pool
    this.sparkGeo = buildSparkShardGeometry();
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkInstanced = new THREE.InstancedMesh(
      this.sparkGeo,
      this.sparkMat,
      MAX_SPARK_INSTANCES
    );
    this.sparkInstanced.name = 'CombatHitSparks';
    this.sparkInstanced.castShadow = false;
    this.sparkInstanced.receiveShadow = false;
    this.sparkInstanced.frustumCulled = false;
    this.sparkInstanced.renderOrder = 30;
    this.sparkInstanced.count = 0;

    // Initialize instance color buffer once so setColorAt never allocates at runtime
    this._colorScratch.setRGB(1, 0.85, 0.35);
    this._m1.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SPARK_INSTANCES; i++) {
      this.sparkInstanced.setMatrixAt(i, this._m1);
      this.sparkInstanced.setColorAt(i, this._colorScratch);
      this.sparks.push({
        active: false,
        age: 0,
        maxAge: 0.28,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        scale: 1,
        r: 1,
        g: 0.85,
        b: 0.35,
      });
    }
    this.sparkInstanced.instanceMatrix.needsUpdate = true;
    if (this.sparkInstanced.instanceColor) {
      this.sparkInstanced.instanceColor.needsUpdate = true;
    }
    this.root.add(this.sparkInstanced);
  }

  // ==========================================================================
  // Public Budget, Queries & On-Demand Spawner API
  // ==========================================================================

  /**
   * Adapts enemy squad size & limb shadow casting for Meta Quest 3S Mobile VR (4 max)
   * versus PC Balanced/Ultra (5 max).
   */
  public setBudget(isQuestMobile: boolean): void {
    this.isQuestMobile = Boolean(isQuestMobile);
    this.maxSquadSize = this.isQuestMobile ? 4 : 5;

    const castSecondaryShadows = !this.isQuestMobile;
    let activeSeen = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      const list = e.secondaryShadowMeshes;
      for (let j = 0; j < list.length; j++) {
        list[j].castShadow = castSecondaryShadows;
      }
      // Enforce mobile VR active squad cap immediately if quality tier drops mid-encounter
      if (e.active) {
        activeSeen++;
        if (activeSeen > this.maxSquadSize) {
          e.active = false;
          e.rig.root.visible = false;
          e.rig.laserSight.visible = false;
          e.rig.telegraphRing.visible = false;
          e.rig.healthBarBg.visible = false;
          e.rig.webCocoon.visible = false;
        }
      }
    }
  }

  /**
   * Returns true if a press on `LMB` / VR Trigger should be consumed by combat
   * instead of shooting a building web-swing:
   *  - Desktop (3P/1P): grounded & not currently swinging & a living enemy is within 6.5m.
   *  - VR: either hand is pressing swing while wrist-aimed at an enemy within 45m.
   */
  public shouldConsumeSwingForCombat(
    input: InputSnapshot,
    heroState: HeroPhysicsState,
    cameraMode: CameraMode
  ): boolean {
    if (this.disposed || !this.encounter.active || this.encounter.cleared) {
      return false;
    }

    if (cameraMode === 'vr') {
      if (
        input.swingPressed &&
        input.vrRightAimOrigin &&
        input.vrRightAimDir &&
        this.findVrEnemyTarget(
          input.vrRightAimOrigin,
          input.vrRightAimDir,
          WEB_AIM_MAX_DIST_M,
          this._v1
        )
      ) {
        return true;
      }
      if (
        input.swingLeftPressed &&
        input.vrLeftAimOrigin &&
        input.vrLeftAimDir &&
        this.findVrEnemyTarget(
          input.vrLeftAimOrigin,
          input.vrLeftAimDir,
          WEB_AIM_MAX_DIST_M,
          this._v1
        )
      ) {
        return true;
      }
      return false;
    }

    // Desktop close-range grounded LMB melee takeover
    if (!input.swingPressed) return false;
    if (!heroState.grounded) return false;
    if (heroState.leftWeb.active || heroState.rightWeb.active) return false;

    const maxSq = DESKTOP_CLOSE_MELEE_SWING_CONSUME_M * DESKTOP_CLOSE_MELEE_SWING_CONSUME_M;
    const hx = heroState.position.x;
    const hy = heroState.position.y;
    const hz = heroState.position.z;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;
      const dx = e.pos.x - hx;
      const dy = e.pos.y - hy;
      const dz = e.pos.z - hz;
      if (Math.abs(dy) > 3.2) continue;
      if (dx * dx + dz * dz <= maxSq) {
        return true;
      }
    }
    return false;
  }

  /**
   * Generous VR wrist aim-assist cone (10°) query against all living enemies up to `maxDist`.
   * Writes the enemy's world-space torso lock position into `outPos`. Zero allocations.
   */
  public findVrEnemyTarget(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    outPos: THREE.Vector3
  ): boolean {
    const enemy = this.findAimAssistedEnemy(origin, dir, maxDist, VR_AIM_COS_CONE, 0.85, outPos);
    return enemy !== null;
  }

  /**
   * Fires an Impact Web-Shot directly from the specified VR wrist (for callers that
   * consume `swingPressed` / `swingLeftPressed` before stepping `HeroTraversalController`).
   */
  public fireVrWebShot(side: HandSide, input: InputSnapshot): boolean {
    if (this.disposed) return false;
    const cd = side === 'left' ? this.leftWebCooldown : this.rightWebCooldown;
    if (cd > 0) return false;

    const orig =
      side === 'left'
        ? input.vrLeftAimOrigin ?? input.vrLeftHandPos ?? this._vHeroChest
        : input.vrRightAimOrigin ?? input.vrRightHandPos ?? this._vHeroChest;
    const dir =
      side === 'left'
        ? input.vrLeftAimDir ?? this._vCamFwd
        : input.vrRightAimDir ?? this._vCamFwd;

    this.fireImpactWebShot(side, orig, dir, 'vr', VR_AIM_COS_CONE);
    return true;
  }

  /**
   * Immediately locates the best nearby Manhattan Street or Rooftop spot (32-130m)
   * and spawns a fresh enemy squad + crime heist beacon right there.
   */
  public forceSpawnEncounter(
    kind?: EncounterLocationKind,
    heroPos?: THREE.Vector3,
    heroFwd?: THREE.Vector3
  ): boolean {
    if (this.disposed) return false;

    const refPos =
      heroPos ?? (this.hasLastHeroPose ? this.lastHeroPos : this._vFallbackPos.set(0, 14, 0));
    const refFwd =
      heroFwd ?? (this.hasLastHeroPose ? this.lastHeroFwd : this._vFallbackFwd.set(0, 0, -1));

    const chosen: EncounterLocationKind =
      kind ??
      (this.lastEncounterKind === null
        ? this.rand() < 0.5
          ? 'street'
          : 'rooftop'
        : this.lastEncounterKind === 'street'
          ? 'rooftop'
          : 'street');

    // Tight nearby search first (32-130m), then widen cleanly if e.g. near Central Park / coast
    if (this.trySpawnEncounter(chosen, refPos, refFwd, FORCE_SPAWN_MIN_DIST_M, FORCE_SPAWN_MAX_DIST_M)) {
      return true;
    }
    if (this.trySpawnEncounter(chosen, refPos, refFwd, 16.0, 235.0)) {
      return true;
    }
    if (!kind) {
      const alt: EncounterLocationKind = chosen === 'street' ? 'rooftop' : 'street';
      if (this.trySpawnEncounter(alt, refPos, refFwd, 18.0, 220.0)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Cleanly clears the active encounter and returns all enemies to the hidden pool.
   */
  public clearEncounter(): void {
    this.encounter.active = false;
    this.encounter.cleared = false;
    this.encounter.engaged = false;
    this.encounter.hasRoofBounds = false;
    this.encounter.roofRing = null;
    this.encounter.roofBuildingId = -1;
    this.encounter.penthouse = null;
    this.encounter.totalSpawned = 0;
    this.encounter.alertLevel = 0;

    this.streetObjective.root.visible = false;
    this.rooftopObjective.root.visible = false;
    this.zipLunge.active = false;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      e.active = false;
      e.rig.root.visible = false;
      e.rig.laserSight.visible = false;
      e.rig.telegraphRing.visible = false;
      e.rig.healthBarBg.visible = false;
      e.rig.webCocoon.visible = false;
    }
    for (let i = 0; i < this.plasmaBolts.length; i++) {
      this.plasmaBolts[i].active = false;
      this.plasmaBolts[i].mesh.visible = false;
    }
    this.radarEnemiesOut.length = 0;
  }

  // ==========================================================================
  // Main Per-Frame Update Loop (Strict Zero-GC!)
  // ==========================================================================

  public update(
    dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState,
    input: InputSnapshot,
    camera: THREE.Camera,
    cameraMode: CameraMode,
    playing = true,
    leftHandPos?: THREE.Vector3,
    rightHandPos?: THREE.Vector3
  ): CombatFrameResult {
    const res = this.frameResult;
    res.consumedLeftSwing = false;
    res.consumedRightSwing = false;
    res.vrLeftTargetLocked = false;
    res.vrRightTargetLocked = false;

    if (this.disposed) {
      res.spiderSenseUrgency = 0;
      res.spiderSenseActive = false;
      res.inCombat = false;
      res.enemiesAlive = 0;
      res.encounterActive = false;
      res.encounterKind = null;
      return res;
    }

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 1 / 60;

    // Cache camera world axes once per frame (zero allocations)
    camera.getWorldPosition(this._vCamPos);
    camera.getWorldQuaternion(this._qCam);
    this._vCamFwd.set(0, 0, -1).applyQuaternion(this._qCam).normalize();
    this._vCamRight.set(1, 0, 0).applyQuaternion(this._qCam).normalize();

    this.lastHeroPos.copy(heroState.position);
    const speedXZ = Math.hypot(heroState.velocity.x, heroState.velocity.z);
    if (speedXZ > 4.0) {
      this.lastHeroFwd.set(heroState.velocity.x / speedXZ, 0, heroState.velocity.z / speedXZ);
    } else {
      const cfLen = Math.hypot(this._vCamFwd.x, this._vCamFwd.z);
      if (cfLen > 1e-4) {
        this.lastHeroFwd.set(this._vCamFwd.x / cfLen, 0, this._vCamFwd.z / cfLen);
      }
    }
    this.hasLastHeroPose = true;

    // Compute hero chest & head world positions cleanly (heroState.position = feet)
    this._vHeroChest.set(heroState.position.x, heroState.position.y + 1.15, heroState.position.z);
    if (cameraMode === 'vr') {
      this._vHeroHead.copy(this._vCamPos);
    } else {
      this._vHeroHead.set(heroState.position.x, heroState.position.y + 1.66, heroState.position.z);
    }

    // Tick hero combat cooldowns & passive health regeneration
    this.meleeCooldown = Math.max(0, this.meleeCooldown - safeDt);
    this.leftWebCooldown = Math.max(0, this.leftWebCooldown - safeDt);
    this.rightWebCooldown = Math.max(0, this.rightWebCooldown - safeDt);
    this.vrLeftPunchCooldown = Math.max(0, this.vrLeftPunchCooldown - safeDt);
    this.vrRightPunchCooldown = Math.max(0, this.vrRightPunchCooldown - safeDt);
    this.dodgeIFrameTimer = Math.max(0, this.dodgeIFrameTimer - safeDt);
    this.dodgeCooldown = Math.max(0, this.dodgeCooldown - safeDt);
    this.counterBoostTimer = Math.max(0, this.counterBoostTimer - safeDt);
    this.heroHitInvulnTimer = Math.max(0, this.heroHitInvulnTimer - safeDt);
    this.spiderSenseSfxCooldown = Math.max(0, this.spiderSenseSfxCooldown - safeDt);

    if (this.comboResetTimer > 0) {
      this.comboResetTimer -= safeDt;
      if (this.comboResetTimer <= 0) {
        this.comboStep = 0;
      }
    }

    this.timeSinceHeroDamaged += safeDt;
    if (this.timeSinceHeroDamaged >= HERO_REGEN_DELAY_S && this.heroHealth < HERO_MAX_HEALTH) {
      this.heroHealth = Math.min(HERO_MAX_HEALTH, this.heroHealth + HERO_REGEN_RATE_PER_S * safeDt);
    }

    // 1. Dynamic Manhattan Street & Rooftop Encounter Spawner / Lifecycle
    if (playing) {
      this.updateEncounterDirector(safeDt, elapsedSec, heroState);
    }

    // 2. VR Aim-Assist Target Lock Queries (for crimson-gold wrist reticle + web-shot takeover)
    if (cameraMode === 'vr' && this.encounter.active && !this.encounter.cleared) {
      if (input.vrLeftAimOrigin && input.vrLeftAimDir) {
        res.vrLeftTargetLocked = this.findVrEnemyTarget(
          input.vrLeftAimOrigin,
          input.vrLeftAimDir,
          WEB_AIM_MAX_DIST_M,
          res.vrLeftTargetPos
        );
      }
      if (input.vrRightAimOrigin && input.vrRightAimDir) {
        res.vrRightTargetLocked = this.findVrEnemyTarget(
          input.vrRightAimOrigin,
          input.vrRightAimDir,
          WEB_AIM_MAX_DIST_M,
          res.vrRightTargetPos
        );
      }
    }

    // 3. Process Player Combat Actions (Desktop Melee / Web-Strike / Web-Shots / Dodge + VR Punches & Yank)
    if (playing) {
      this.updateDodgeAndVrDuck(safeDt, heroState, input, cameraMode);
      this.updateHeroAttacksAndWebShots(
        safeDt,
        elapsedSec,
        heroState,
        input,
        cameraMode,
        leftHandPos,
        rightHandPos,
        res
      );
      this.updateActiveZipLunge(safeDt, elapsedSec, heroState, cameraMode);
      if (cameraMode === 'vr') {
        this.updateVrPhysicalPunches(elapsedSec, heroState, input);
        this.updateVrWebYank(elapsedSec, heroState, input);
      }
    }

    // 4. Update Articulated Enemies (AI State Machine, Physics, Wall-Splats & Procedural Animation)
    const aliveCount = this.updateEnemies(safeDt, elapsedSec, heroState, playing);

    // 5. Update Impact Web Projectiles, Enemy Plasma Bolts, Shockwave Rings & Hit Sparks
    this.updateImpactWebs(safeDt, elapsedSec);
    this.updatePlasmaBolts(safeDt, heroState, cameraMode);
    this.updateShockwaves(safeDt);
    this.updateSparks(safeDt);

    // 6. Compute Spider-Sense Threat Urgency & Drive 3D Diegetic Warning Halo / Peripheral Rim
    this.updateSpiderSense(safeDt, elapsedSec, heroState, camera, cameraMode);

    // 7. Update Crime Objective Heist Crate / 28-Seg Dish / 140m Hologram Beacon
    this.updateCrimeObjective(safeDt, elapsedSec, heroState, aliveCount);

    // 8. Refresh Zero-Allocation Radar Blips
    this.refreshRadarEnemies();

    // Populate frame result (zero allocations)
    res.spiderSenseUrgency = this.spiderSenseUrgency;
    res.spiderSenseActive = this.spiderSenseUrgency > 0.15;
    res.threatDirection.copy(this.spiderSenseThreatDir);
    res.heroDodging = this.dodgeIFrameTimer > 0;
    res.heroCounterBoost = clamp(this.counterBoostTimer / COUNTER_BOOST_DURATION_S, 0, 1);
    res.inCombat = this.encounter.active && !this.encounter.cleared && this.encounter.engaged;
    res.enemiesAlive = aliveCount;
    res.encounterActive = this.encounter.active && !this.encounter.cleared;
    res.encounterKind = res.encounterActive ? this.encounter.kind : null;
    return res;
  }

  // ==========================================================================
  // Zero-Allocation Radar & Telemetry Accessors
  // ==========================================================================

  public getRadarEncounter(): RadarEncounterMarker | null {
    if (!this.encounter.active || this.encounter.cleared) {
      return null;
    }
    let remaining = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.active && e.state !== 'cocooned' && e.state !== 'defeated') {
        remaining++;
      }
    }
    if (remaining === 0) return null;

    this.radarEncounterScratch.x = this.encounter.center.x;
    this.radarEncounterScratch.y = this.encounter.center.y;
    this.radarEncounterScratch.z = this.encounter.center.z;
    this.radarEncounterScratch.kind = this.encounter.kind;
    this.radarEncounterScratch.remaining = remaining;
    return this.radarEncounterScratch;
  }

  public getRadarEnemies(): ReadonlyArray<RadarEnemyBlip> {
    return this.radarEnemiesOut;
  }

  public getCombatTelemetry(): CombatTelemetry {
    let alive = 0;
    let webbed = 0;
    let cocooned = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active) continue;
      if (e.state === 'cocooned') {
        cocooned++;
      } else if (e.state !== 'defeated') {
        alive++;
        if (e.webbed >= 0.25) webbed++;
      }
    }

    const t = this.telemetryScratch;
    const isActive = this.encounter.active && !this.encounter.cleared;
    t.encounterActive = isActive;
    t.encounterKind = isActive ? this.encounter.kind : null;
    if (isActive) {
      this.telemetryPosScratch[0] = this.encounter.center.x;
      this.telemetryPosScratch[1] = this.encounter.center.y;
      this.telemetryPosScratch[2] = this.encounter.center.z;
      t.encounterPos = this.telemetryPosScratch;
      t.encounterDistanceM = this.hasLastHeroPose
        ? Math.hypot(
            this.encounter.center.x - this.lastHeroPos.x,
            this.encounter.center.z - this.lastHeroPos.z
          )
        : 0;
    } else {
      t.encounterPos = null;
      t.encounterDistanceM = 0;
    }

    t.encounterTotal = this.encounter.active ? this.encounter.totalSpawned : 0;
    t.enemiesAlive = alive;
    t.enemiesWebbed = webbed;
    t.enemiesCocooned = cocooned;
    t.enemiesDefeatedTotal = this.enemiesDefeatedTotal;
    t.encountersCleared = this.encountersCleared;
    t.spiderSenseActive = this.spiderSenseUrgency > 0.15;
    t.spiderSenseUrgency = this.spiderSenseUrgency;
    t.heroHealth = Math.round(this.heroHealth);
    t.heroMaxHealth = HERO_MAX_HEALTH;
    t.perfectDodges = this.perfectDodges;
    t.meleeHits = this.meleeHits;
    t.vrPunchHits = this.vrPunchHits;
    t.webShotsHit = this.webShotsHit;
    t.wallSplats = this.wallSplats;
    t.activeEnemies.length = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active) continue;
      t.activeEnemies.push({
        id: e.id,
        archetype: e.archetype,
        state: e.state,
        x: e.pos.x,
        y: e.pos.y,
        z: e.pos.z,
        webbed: e.webbed,
      });
    }
    return t;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (let i = 0; i < this.enemies.length; i++) {
      disposeEnemyRig(this.enemies[i].rig);
    }
    this.enemies.length = 0;

    this.streetObjective.dispose();
    this.rooftopObjective.dispose();
    this.spiderSense.dispose();

    this.impactWebGeo.dispose();
    this.impactWebMat.dispose();
    this.plasmaBoltGeo.dispose();
    this.plasmaBoltMat.dispose();
    this.shockwaveGeo.dispose();
    for (let i = 0; i < this.shockwaves.length; i++) {
      this.shockwaves[i].material.dispose();
    }
    this.sparkGeo.dispose();
    this.sparkMat.dispose();

    this.resources.dispose();
    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  // ==========================================================================
  // 1. Dynamic Real-World Manhattan Street & Rooftop Encounter Spawner
  // ==========================================================================

  private rand(): number {
    let a = (this.rngState + 0x6d2b79f5) | 0;
    this.rngState = a;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private updateEncounterDirector(
    dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState
  ): void {
    if (this.encounter.active) {
      if (this.encounter.cleared) {
        this.encounter.clearTimer -= dt;
        if (this.encounter.clearTimer <= 0) {
          this.clearEncounter();
          this.nextSpawnDelay = 0.25;
        }
        return;
      }

      // Check far-away auto-recycle so swinging across Manhattan always brings fresh action ahead!
      const distXZ = Math.hypot(
        this.encounter.center.x - heroState.position.x,
        this.encounter.center.z - heroState.position.z
      );
      const recycleLimit = this.encounter.engaged
        ? ENGAGED_RECYCLE_DIST_M
        : UNENGAGED_RECYCLE_DIST_M;
      if (distXZ > recycleLimit) {
        this.clearEncounter();
        this.nextSpawnDelay = 0.85;
      }
      return;
    }

    // Wait for initial 4.0s or post-clear 6.5s delay before spawning next encounter
    this.nextSpawnDelay -= dt;
    if (this.nextSpawnDelay > 0) return;

    // 50/50 on first encounter; 70% alternating bias afterwards for thrilling Street + Rooftop variety!
    let preferred: EncounterLocationKind;
    if (this.lastEncounterKind === null) {
      preferred = this.rand() < 0.5 ? 'street' : 'rooftop';
    } else {
      preferred =
        this.rand() < 0.7
          ? this.lastEncounterKind === 'street'
            ? 'rooftop'
            : 'street'
          : this.lastEncounterKind;
    }

    const spawned =
      this.trySpawnEncounter(
        preferred,
        heroState.position,
        this.lastHeroFwd,
        AUTO_SPAWN_MIN_DIST_M,
        AUTO_SPAWN_MAX_DIST_M
      ) ||
      this.trySpawnEncounter(
        preferred === 'street' ? 'rooftop' : 'street',
        heroState.position,
        this.lastHeroFwd,
        AUTO_SPAWN_MIN_DIST_M,
        AUTO_SPAWN_MAX_DIST_M
      );

    if (spawned) {
      this.encounter.spawnTime = elapsedSec;
    } else {
      this.nextSpawnDelay = SPAWN_RETRY_DELAY_S;
    }
  }

  private trySpawnEncounter(
    kind: EncounterLocationKind,
    heroPos: THREE.Vector3,
    heroFwd: THREE.Vector3,
    minDist: number,
    maxDist: number
  ): boolean {
    if (kind === 'rooftop') {
      const roof = this.findRooftopSpawnSpot(heroPos, heroFwd, minDist, maxDist);
      if (!roof) return false;
      this.mountEncounter('rooftop', roof);
      return true;
    }

    const ok = this.findStreetSpawnSpot(
      heroPos,
      heroFwd,
      minDist,
      maxDist,
      this.spawnCenterScratch,
      this.spawnTangentScratch
    );
    if (!ok) return false;
    this.mountEncounter('street', null);
    return true;
  }

  /**
   * Samples real loaded Manhattan street polylines (`minDist..maxDist` ahead of Spider-Man),
   * verifies open asphalt outside every building polygon & off water, and prepares grounded slots.
   */
  private findStreetSpawnSpot(
    heroPos: THREE.Vector3,
    heroFwd: THREE.Vector3,
    minDist: number,
    maxDist: number,
    outCenter: THREE.Vector3,
    outTangent: THREE.Vector3
  ): boolean {
    const streets = this.streamer.getLoadedStreets();
    const sCount = streets.length;
    if (sCount === 0) return false;

    const hx = heroPos.x;
    const hz = heroPos.z;
    const fLen = Math.hypot(heroFwd.x, heroFwd.z);
    const fx = fLen > 1e-4 ? heroFwd.x / fLen : 0;
    const fz = fLen > 1e-4 ? heroFwd.z / fLen : -1;

    const minSq = minDist * minDist;
    const maxSq = maxDist * maxDist;
    const idealDist = (minDist + maxDist) * 0.5;

    let bestScore = -Infinity;
    let bestX = 0;
    let bestZ = 0;
    let bestTx = 1;
    let bestTz = 0;
    let found = false;

    // Randomized start + stride keeps search fast (<0.3ms) and non-repetitive across Manhattan
    const maxSamples = Math.min(sCount, 340);
    const stride = sCount > maxSamples ? Math.max(1, Math.floor(sCount / maxSamples)) : 1;
    const startIdx = Math.floor(this.rand() * sCount);

    for (let step = 0; step < maxSamples; step++) {
      const st = streets[(startIdx + step * stride) % sCount];
      if (!st || st.roadClass === ROAD_CLASS_BRIDGE) continue;
      if (st.width < 6.0) continue;

      const pts = st.points;
      const vCount = pts.length >> 1;
      if (vCount < 2) continue;

      // Test midpoint of middle segment (or every 2nd segment on long avenues)
      const segStep = vCount > 6 ? 2 : 1;
      for (let v = 0; v + 1 < vCount; v += segStep) {
        const x0 = pts[v * 2];
        const z0 = pts[v * 2 + 1];
        const x1 = pts[(v + 1) * 2];
        const z1 = pts[(v + 1) * 2 + 1];
        const segLenSq = (x1 - x0) * (x1 - x0) + (z1 - z0) * (z1 - z0);
        if (segLenSq < 25.0) continue; // skip tiny <5m intersection stubs

        const mx = (x0 + x1) * 0.5;
        const mz = (z0 + z1) * 0.5;
        const dx = mx - hx;
        const dz = mz - hz;
        const dSq = dx * dx + dz * dz;
        if (dSq < minSq || dSq > maxSq) continue;

        if (this.streamer.isOverWater(mx, mz)) continue;

        const dist = Math.sqrt(dSq);
        const align = (dx * fx + dz * fz) / dist;
        const distScore = 1.0 - Math.abs(dist - idealDist) / Math.max(1, maxDist - minDist);
        const roadBonus =
          st.roadClass === ROAD_CLASS_AVENUE
            ? 0.42
            : st.roadClass === ROAD_CLASS_LOCAL
              ? 0.28
              : -0.35; // avoid highways unless needed
        const widthBonus = st.width >= 10.5 ? 0.25 : 0;
        const candidateScore =
          align * 1.45 + distScore * 0.75 + roadBonus + widthBonus + this.rand() * 0.25;

        if (candidateScore <= bestScore) continue;

        // Verify strictly OUTSIDE every nearby building polygon with >= 2.1m clearance!
        if (!this.isOpenStreetPoint(mx, mz, 2.1)) continue;

        const gy = this.streamer.getGroundHeight(mx, mz);
        if (!Number.isFinite(gy) || gy < -0.5) continue;

        const segLen = Math.sqrt(segLenSq);
        bestScore = candidateScore;
        bestX = mx;
        bestZ = mz;
        bestTx = (x1 - x0) / segLen;
        bestTz = (z1 - z0) / segLen;
        found = true;
      }
    }

    if (!found) return false;

    const centerY = this.streamer.getGroundHeight(bestX, bestZ);
    outCenter.set(bestX, centerY, bestZ);
    outTangent.set(bestTx, 0, bestTz);

    // Precompute verified open-street squad spawn slots around heist crate
    const squadCount = this.maxSquadSize;
    const perpX = -bestTz;
    const perpZ = bestTx;

    for (let s = 0; s < squadCount; s++) {
      let placed = false;
      const baseAngle = (s / squadCount) * TWO_PI + 0.35;
      const baseRad = 3.1 + (s % 2) * 1.15;

      // Try radial circle around heist crate first
      for (let attempt = 0; attempt < 8; attempt++) {
        const ang = baseAngle + attempt * (Math.PI * 0.25);
        const rad = attempt < 4 ? baseRad : 2.4;
        const sx = bestX + Math.cos(ang) * rad;
        const sz = bestZ + Math.sin(ang) * rad;
        if (!this.streamer.isOverWater(sx, sz) && this.isOpenStreetPoint(sx, sz, 1.05)) {
          this.spawnSlotX[s] = sx;
          this.spawnSlotZ[s] = sz;
          this.spawnSlotY[s] = this.streamer.getGroundHeight(sx, sz);
          placed = true;
          break;
        }
      }

      // Fallback along street centerline tangent (guaranteed open asphalt corridor!)
      if (!placed) {
        const along = (s - (squadCount - 1) * 0.5) * 2.2;
        const side = (s % 2 === 0 ? 1 : -1) * 1.25;
        const sx = bestX + bestTx * along + perpX * side;
        const sz = bestZ + bestTz * along + perpZ * side;
        const safe = !this.streamer.isOverWater(sx, sz) && this.isOpenStreetPoint(sx, sz, 0.75);
        this.spawnSlotX[s] = safe ? sx : bestX + bestTx * along * 0.65;
        this.spawnSlotZ[s] = safe ? sz : bestZ + bestTz * along * 0.65;
        this.spawnSlotY[s] = this.streamer.getGroundHeight(this.spawnSlotX[s], this.spawnSlotZ[s]);
      }
    }

    return true;
  }

  private isOpenStreetPoint(x: number, z: number, minWallClearance: number): boolean {
    const queryR = Math.max(8.0, minWallClearance + 4.0);
    const count = this.streamer.queryBuildingsNear(x, z, queryR, this.buildingScratch);
    const clearSq = minWallClearance * minWallClearance;

    for (let i = 0; i < count; i++) {
      const b = this.buildingScratch[i];
      if (
        x < b.minX - minWallClearance ||
        x > b.maxX + minWallClearance ||
        z < b.minZ - minWallClearance ||
        z > b.maxZ + minWallClearance
      ) {
        continue;
      }
      const ring = resolveBuildingRing(b, this.fallbackRingA);
      if (!ring) continue;
      if (pointInRing2D(x, z, ring)) return false;
      if (distSqToRingBoundary2D(x, z, ring) < clearSq) return false;
    }
    return true;
  }

  /**
   * Queries nearby Manhattan skyscrapers (`topY in [24, 185]`, span >= 14x14m) and validates
   * exact polygon containment + setback clearance for the crate AND every squad slot so ZERO
   * enemies ever float off ledges or clip into upper tower setbacks!
   */
  private findRooftopSpawnSpot(
    heroPos: THREE.Vector3,
    heroFwd: THREE.Vector3,
    minDist: number,
    maxDist: number
  ): BuildingCollider | null {
    const hx = heroPos.x;
    const hz = heroPos.z;
    const fLen = Math.hypot(heroFwd.x, heroFwd.z);
    const fx = fLen > 1e-4 ? heroFwd.x / fLen : 0;
    const fz = fLen > 1e-4 ? heroFwd.z / fLen : -1;

    const forwardBias = minDist < 50 ? 28.0 : (minDist + maxDist) * 0.42;
    const searchX = hx + fx * forwardBias;
    const searchZ = hz + fz * forwardBias;
    const searchRadius = Math.max(210.0, maxDist);

    const count = this.streamer.queryBuildingsNear(
      searchX,
      searchZ,
      searchRadius,
      this.buildingScratch
    );
    if (count === 0) return null;

    const minSq = minDist * minDist;
    const maxSq = maxDist * maxDist;
    const idealDist = (minDist + maxDist) * 0.5;
    const squadCount = this.maxSquadSize;

    let bestBuilding: BuildingCollider | null = null;
    let bestScore = -Infinity;
    let bestCenterX = 0;
    let bestCenterZ = 0;

    for (let i = 0; i < count; i++) {
      const b = this.buildingScratch[i];
      if (!b) continue;
      if (b.topY < ROOFTOP_MIN_TOP_Y || b.topY > ROOFTOP_MAX_TOP_Y) continue;

      const spanX = b.maxX - b.minX;
      const spanZ = b.maxZ - b.minZ;
      if (spanX < ROOFTOP_MIN_SPAN_M || spanZ < ROOFTOP_MIN_SPAN_M) continue;

      const cx = b.cx;
      const cz = b.cz;
      const dx = cx - hx;
      const dz = cz - hz;
      const dSq = dx * dx + dz * dz;
      if (dSq < minSq || dSq > maxSq) continue;
      if (this.streamer.isOverWater(cx, cz)) continue;

      const dist = Math.sqrt(dSq);
      const align = (dx * fx + dz * fz) / dist;
      const distScore = 1.0 - Math.abs(dist - idealDist) / Math.max(1, maxDist - minDist);
      const areaBonus = clamp((Math.min(spanX, spanZ) - 14.0) / 28.0, 0, 0.55);
      const heightBonus = b.topY >= 40 && b.topY <= 140 ? 0.3 : 0.08;
      const score = align * 1.4 + distScore * 0.75 + areaBonus + heightBonus + this.rand() * 0.22;
      if (score <= bestScore) continue;

      const ring = resolveBuildingRoofRing(b, this.fallbackRingA);
      if (!ring) continue;

      // Compute exact bounds of the actual upper rooftop polygon (important on NYC setback towers!)
      let rMinX = Infinity;
      let rMaxX = -Infinity;
      let rMinZ = Infinity;
      let rMaxZ = -Infinity;
      for (let k = 0; k < ring.length; k += 2) {
        const vx = ring[k];
        const vz = ring[k + 1];
        if (vx < rMinX) rMinX = vx;
        if (vx > rMaxX) rMaxX = vx;
        if (vz < rMinZ) rMinZ = vz;
        if (vz > rMaxZ) rMaxZ = vz;
      }

      const safeMinX = rMinX + 1.85;
      const safeMaxX = rMaxX - 1.85;
      const safeMinZ = rMinZ + 1.85;
      const safeMaxZ = rMaxZ - 1.85;
      if (safeMaxX - safeMinX < 6.0 || safeMaxZ - safeMinZ < 6.0) continue;

      // Build open-sky terrace center candidates STRICTLY OUTSIDE any mechanical penthouse OBB!
      const ph = b.penthouse;
      let candCount = 0;
      if (!ph) {
        this.roofCandX[candCount] = (rMinX + rMaxX) * 0.5;
        this.roofCandZ[candCount] = (rMinZ + rMaxZ) * 0.5;
        candCount++;
      } else {
        const offU1 = ph.halfW + 4.0;
        const offV1 = ph.halfD + 4.0;
        const offU2 = ph.halfW + 5.6;
        const offV2 = ph.halfD + 5.6;
        const addObbCand = (u: number, v: number): void => {
          if (candCount >= 12) return;
          this.roofCandX[candCount] = ph.cx + u * ph.cosA + v * ph.sinA;
          this.roofCandZ[candCount] = ph.cz - u * ph.sinA + v * ph.cosA;
          candCount++;
        };
        // Primary open terrace flanks (+U, -U, +V, -V) + wide terrace flanks + diagonal corners
        addObbCand(offU1, 0);
        addObbCand(-offU1, 0);
        addObbCand(0, offV1);
        addObbCand(0, -offV1);
        addObbCand(offU2, 0);
        addObbCand(-offU2, 0);
        addObbCand(0, offV2);
        addObbCand(0, -offV2);
        addObbCand(ph.halfW + 3.0, ph.halfD + 3.0);
        addObbCand(-(ph.halfW + 3.0), ph.halfD + 3.0);
        addObbCand(ph.halfW + 3.0, -(ph.halfD + 3.0));
        addObbCand(-(ph.halfW + 3.0), -(ph.halfD + 3.0));
      }

      let foundOpenCenter = false;
      let chosenCx = 0;
      let chosenCz = 0;

      for (let ci = 0; ci < candCount; ci++) {
        const candX = this.roofCandX[ci];
        const candZ = this.roofCandZ[ci];
        if (!pointInRing2D(candX, candZ, ring)) continue;
        if (distSqToRingBoundary2D(candX, candZ, ring) < 2.1 * 2.1) continue;
        if (isInsidePenthouseOBB(candX, candZ, ph, 1.35)) continue;
        if (this.isCoveredByTallerBuilding(candX, candZ, b.topY, b.id)) continue;

        let allValid = true;
        for (let s = 0; s < squadCount; s++) {
          const ang = (s / squadCount) * TWO_PI + 0.4;
          const rad = 2.45 + (s % 2) * 0.95; // Compact 2.45..3.4m terrace ring around crate!
          let sx = clamp(candX + Math.cos(ang) * rad, safeMinX, safeMaxX);
          let sz = clamp(candZ + Math.sin(ang) * rad, safeMinZ, safeMaxZ);

          if (ph && pushOutOfPenthouseOBB(sx, sz, ph, 1.05, this.penthousePushScratch)) {
            sx = clamp(this.penthousePushScratch[0], safeMinX, safeMaxX);
            sz = clamp(this.penthousePushScratch[1], safeMinZ, safeMaxZ);
          }

          if (
            !pointInRing2D(sx, sz, ring) ||
            distSqToRingBoundary2D(sx, sz, ring) < 1.35 * 1.35 ||
            isInsidePenthouseOBB(sx, sz, ph, 0.95) ||
            this.isCoveredByTallerBuilding(sx, sz, b.topY, b.id)
          ) {
            // Pull inward toward validated open-sky terrace center
            sx = lerp(candX, sx, 0.5);
            sz = lerp(candZ, sz, 0.5);
            if (ph && pushOutOfPenthouseOBB(sx, sz, ph, 1.0, this.penthousePushScratch)) {
              sx = this.penthousePushScratch[0];
              sz = this.penthousePushScratch[1];
            }
            if (
              !pointInRing2D(sx, sz, ring) ||
              distSqToRingBoundary2D(sx, sz, ring) < 1.25 * 1.25 ||
              isInsidePenthouseOBB(sx, sz, ph, 0.9) ||
              this.isCoveredByTallerBuilding(sx, sz, b.topY, b.id)
            ) {
              allValid = false;
              break;
            }
          }
        }
        if (allValid) {
          foundOpenCenter = true;
          chosenCx = candX;
          chosenCz = candZ;
          break;
        }
      }

      if (!foundOpenCenter) continue;

      bestScore = score;
      bestBuilding = b;
      bestCenterX = chosenCx;
      bestCenterZ = chosenCz;
    }

    if (!bestBuilding) return null;

    // Populate final verified open-sky rooftop squad slots
    const ring = resolveBuildingRoofRing(bestBuilding, this.fallbackRingA)!;
    let rMinX = Infinity;
    let rMaxX = -Infinity;
    let rMinZ = Infinity;
    let rMaxZ = -Infinity;
    for (let k = 0; k < ring.length; k += 2) {
      const vx = ring[k];
      const vz = ring[k + 1];
      if (vx < rMinX) rMinX = vx;
      if (vx > rMaxX) rMaxX = vx;
      if (vz < rMinZ) rMinZ = vz;
      if (vz > rMaxZ) rMaxZ = vz;
    }
    const safeMinX = rMinX + 1.85;
    const safeMaxX = rMaxX - 1.85;
    const safeMinZ = rMinZ + 1.85;
    const safeMaxZ = rMaxZ - 1.85;
    const ph = bestBuilding.penthouse;

    this.spawnCenterScratch.set(bestCenterX, bestBuilding.topY, bestCenterZ);

    for (let s = 0; s < squadCount; s++) {
      const ang = (s / squadCount) * TWO_PI + 0.4;
      const rad = 2.45 + (s % 2) * 0.95;
      let sx = clamp(bestCenterX + Math.cos(ang) * rad, safeMinX, safeMaxX);
      let sz = clamp(bestCenterZ + Math.sin(ang) * rad, safeMinZ, safeMaxZ);
      if (ph && pushOutOfPenthouseOBB(sx, sz, ph, 1.05, this.penthousePushScratch)) {
        sx = clamp(this.penthousePushScratch[0], safeMinX, safeMaxX);
        sz = clamp(this.penthousePushScratch[1], safeMinZ, safeMaxZ);
      }
      if (
        !pointInRing2D(sx, sz, ring) ||
        distSqToRingBoundary2D(sx, sz, ring) < 1.35 * 1.35 ||
        isInsidePenthouseOBB(sx, sz, ph, 0.95) ||
        this.isCoveredByTallerBuilding(sx, sz, bestBuilding.topY, bestBuilding.id)
      ) {
        sx = lerp(bestCenterX, sx, 0.5);
        sz = lerp(bestCenterZ, sz, 0.5);
        if (ph && pushOutOfPenthouseOBB(sx, sz, ph, 1.0, this.penthousePushScratch)) {
          sx = this.penthousePushScratch[0];
          sz = this.penthousePushScratch[1];
        }
      }
      this.spawnSlotX[s] = sx;
      this.spawnSlotZ[s] = sz;
      this.spawnSlotY[s] = bestBuilding.topY;
    }

    return bestBuilding;
  }

  private isCoveredByTallerBuilding(
    x: number,
    z: number,
    roofTopY: number,
    selfBuildingId: number
  ): boolean {
    const n = this.streamer.queryBuildingsNear(x, z, 2.0, this.overlapScratch);
    for (let i = 0; i < n; i++) {
      const other = this.overlapScratch[i];
      if (!other || other.id === selfBuildingId) continue;
      if (other.topY <= roofTopY + 1.4) continue;
      const ring = resolveBuildingRing(other, this.fallbackRingB);
      if (ring && pointInRing2D(x, z, ring)) {
        return true;
      }
    }
    return false;
  }

  private mountEncounter(kind: EncounterLocationKind, roofBuilding: BuildingCollider | null): void {
    this.clearEncounter();

    const enc = this.encounter;
    enc.active = true;
    enc.kind = kind;
    enc.center.copy(this.spawnCenterScratch);
    enc.engaged = false;
    enc.cleared = false;
    enc.clearTimer = 0;
    enc.alertLevel = 1.0;

    if (kind === 'rooftop' && roofBuilding) {
      enc.hasRoofBounds = true;
      enc.roofTopY = roofBuilding.topY;
      const activeRing =
        roofBuilding.topRing && roofBuilding.topRing.length >= 6
          ? roofBuilding.topRing
          : roofBuilding.ring && roofBuilding.ring.length >= 6
            ? roofBuilding.ring
            : null;
      enc.roofRing = activeRing;
      if (activeRing) {
        let rMinX = Infinity;
        let rMaxX = -Infinity;
        let rMinZ = Infinity;
        let rMaxZ = -Infinity;
        for (let k = 0; k < activeRing.length; k += 2) {
          const vx = activeRing[k];
          const vz = activeRing[k + 1];
          if (vx < rMinX) rMinX = vx;
          if (vx > rMaxX) rMaxX = vx;
          if (vz < rMinZ) rMinZ = vz;
          if (vz > rMaxZ) rMaxZ = vz;
        }
        enc.roofMinX = rMinX;
        enc.roofMaxX = rMaxX;
        enc.roofMinZ = rMinZ;
        enc.roofMaxZ = rMaxZ;
      } else {
        enc.roofMinX = roofBuilding.minX;
        enc.roofMaxX = roofBuilding.maxX;
        enc.roofMinZ = roofBuilding.minZ;
        enc.roofMaxZ = roofBuilding.maxZ;
      }
      enc.roofBuildingId = roofBuilding.id;
      enc.penthouse = roofBuilding.penthouse ?? null;
    } else {
      enc.hasRoofBounds = false;
      enc.roofRing = null;
      enc.roofBuildingId = -1;
      enc.penthouse = null;
    }

    // Mount pooled crime heist crate + 28-seg dish + 140m holographic skyline beacon
    const obj = kind === 'rooftop' ? this.rooftopObjective : this.streetObjective;
    obj.root.position.copy(enc.center);
    obj.root.rotation.y = this.rand() * TWO_PI;
    obj.root.visible = true;

    // Select tactical squad mix (4 on Quest 3S, 5 on PC — always includes brawlers, marksmen & 1 heavy!)
    const isPC = this.maxSquadSize >= 5;
    let desiredBrawlers: number;
    let desiredMarksmen: number;
    const desiredHeavies = 1;

    if (kind === 'rooftop') {
      // Rooftop raids shine with laser-sight snipers + enforcer + heavy exo-brute!
      desiredBrawlers = isPC ? 2 : 1;
      desiredMarksmen = 2;
    } else {
      // Street heists shine with aggressive shock-baton brawlers + ranged cover + exo-brute!
      desiredBrawlers = 2;
      desiredMarksmen = isPC ? 2 : 1;
    }

    let bUsed = 0;
    let mUsed = 0;
    let hUsed = 0;
    let slotIdx = 0;

    for (let i = 0; i < this.enemies.length && slotIdx < this.maxSquadSize; i++) {
      const e = this.enemies[i];
      let take = false;
      if (e.archetype === 'brawler' && bUsed < desiredBrawlers) {
        bUsed++;
        take = true;
      } else if (e.archetype === 'marksman' && mUsed < desiredMarksmen) {
        mUsed++;
        take = true;
      } else if (e.archetype === 'heavy' && hUsed < desiredHeavies) {
        hUsed++;
        take = true;
      }
      if (!take) continue;

      const sx = this.spawnSlotX[slotIdx];
      const sy = this.spawnSlotY[slotIdx];
      const sz = this.spawnSlotZ[slotIdx];

      this.activateEnemySlot(e, sx, sy, sz, kind === 'rooftop', slotIdx);
      slotIdx++;
    }

    enc.totalSpawned = slotIdx;
    this.lastEncounterKind = kind;
    this.events.onEncounterSpawned?.(kind, enc.center, slotIdx);
  }

  private activateEnemySlot(
    e: EnemyEntity,
    x: number,
    y: number,
    z: number,
    onRoof: boolean,
    slotIdx: number
  ): void {
    e.active = true;
    e.state = 'patrol';
    e.stateTime = 0;
    e.staggerDuration = 0.45;
    e.pos.set(x, y, z);
    e.vel.set(0, 0, 0);
    e.grounded = true;
    e.onEncounterRoof = onRoof;

    // Face outward from heist crate initially
    const outX = x - this.encounter.center.x;
    const outZ = z - this.encounter.center.z;
    e.yaw = Math.hypot(outX, outZ) > 0.1 ? Math.atan2(outX, outZ) : slotIdx * 1.25;

    e.hp = e.stats.maxHp;
    e.maxHp = e.stats.maxHp;
    e.webbed = 0;
    e.wallSplatted = false;
    e.wallNormal.set(0, 0, 1);

    e.patrolAnchor.set(x, y, z);
    e.patrolAngle = (slotIdx / Math.max(1, this.maxSquadSize)) * TWO_PI;
    e.patrolDir = slotIdx % 2 === 0 ? 1 : -1;
    e.strafeDir = slotIdx % 2 === 0 ? 1 : -1;

    e.attackCooldown = 0.75 + slotIdx * 0.35;
    e.attackDidTrigger = false;
    e.hitFlashTimer = 0;
    e.hitShakeTimer = 0;
    e.stridePhase = slotIdx * 1.1;
    e.lastWebbedTime = -10;
    e.yankConsumed = true;

    const rig = e.rig;
    rig.root.position.set(x, y, z);
    rig.root.rotation.set(0, e.yaw, 0);
    rig.root.visible = true;

    rig.hips.position.set(0, e.stats.hipY, 0);
    rig.hips.rotation.set(0, 0, 0);
    rig.torso.rotation.set(0, 0, 0);
    rig.head.rotation.set(0, 0, 0);
    rig.leftUpperArm.rotation.set(0, 0, 0);
    rig.leftForearm.rotation.set(0, 0, 0);
    rig.rightUpperArm.rotation.set(0, 0, 0);
    rig.rightForearm.rotation.set(0, 0, 0);
    rig.leftThigh.rotation.set(0, 0, 0);
    rig.leftShin.rotation.set(0, 0, 0);
    rig.rightThigh.rotation.set(0, 0, 0);
    rig.rightShin.rotation.set(0, 0, 0);
    rig.weaponGroup.rotation.set(e.stats.weaponRestPitchX, 0, 0);

    rig.webCocoon.visible = false;
    rig.webCocoon.scale.set(1, 1, 1);
    rig.laserSight.visible = false;
    rig.telegraphRing.visible = false;
    rig.healthBarBg.visible = false;
    rig.healthBarFill.scale.x = 1;
    rig.webBarFill.scale.x = 0.0001;
    rig.visorMaterial.emissive.copy(e.baseVisorColor);
    rig.visorMaterial.emissiveIntensity = e.stats.baseVisorIntensity;
  }

  // ==========================================================================
  // 2. Dual Desktop + Meta Quest 3S VR Combat Mechanics
  // ==========================================================================

  private updateDodgeAndVrDuck(
    dt: number,
    heroState: HeroPhysicsState,
    input: InputSnapshot,
    cameraMode: CameraMode
  ): void {
    // Check VR Physical Head Duck during imminent danger!
    let vrPhysicalDuck = false;
    if (cameraMode === 'vr') {
      const headRelY = this._vCamPos.y - heroState.position.y;
      if (this.hasPrevVrHeadRelY) {
        const headVelY = (headRelY - this.prevVrHeadRelY) / Math.max(0.004, dt);
        if (
          this.spiderSenseUrgency > PERFECT_DODGE_URGENCY_MIN &&
          this.dodgeCooldown <= 0 &&
          (headVelY < -1.1 || headRelY < 1.24)
        ) {
          vrPhysicalDuck = true;
        }
      }
      this.prevVrHeadRelY = headRelY;
      this.hasPrevVrHeadRelY = true;
    } else {
      this.hasPrevVrHeadRelY = false;
    }

    const wantDodge = Boolean(input.dodgePressed) || vrPhysicalDuck;
    if (!wantDodge || this.dodgeCooldown > 0) return;

    this.dodgeIFrameTimer = DODGE_IFRAME_DURATION_S;
    this.dodgeCooldown = DODGE_COOLDOWN_S;

    // Cancel active zip-lunge cleanly if player dodges mid-lunge
    this.zipLunge.active = false;

    const isPerfect = this.spiderSenseUrgency >= PERFECT_DODGE_URGENCY_MIN;

    // Compute lateral evade vector perpendicular to active threat (or camera right)
    const tx = this.spiderSenseThreatDir.x;
    const tz = this.spiderSenseThreatDir.z;
    const tLen = Math.hypot(tx, tz);
    let sideX: number;
    let sideZ: number;
    if (tLen > 0.1 && this.spiderSenseUrgency > 0.1) {
      sideX = -tz / tLen;
      sideZ = tx / tLen;
    } else {
      const rLen = Math.hypot(this._vCamRight.x, this._vCamRight.z);
      sideX = rLen > 1e-4 ? this._vCamRight.x / rLen : 1;
      sideZ = rLen > 1e-4 ? this._vCamRight.z / rLen : 0;
    }

    if (Math.abs(input.moveX) > 0.25) {
      this.dodgeSideSign = input.moveX > 0 ? 1 : -1;
    } else {
      this.dodgeSideSign = -this.dodgeSideSign;
    }
    sideX *= this.dodgeSideSign;
    sideZ *= this.dodgeSideSign;

    // Apply dodge velocity (comfort-safe gentle step in VR; NEVER touches VR camera rotation!)
    if (vrPhysicalDuck) {
      // Physical head duck keeps player's roomscale position rock-solid with zero unexpected motion!
    } else if (cameraMode === 'vr') {
      heroState.velocity.x = sideX * 7.5;
      heroState.velocity.z = sideZ * 7.5;
    } else {
      heroState.velocity.x = sideX * 14.5;
      heroState.velocity.z = sideZ * 14.5;
      if (heroState.grounded) {
        heroState.velocity.y = Math.max(heroState.velocity.y, 2.8);
      }
      this._v1.set(
        heroState.position.x + sideX * 3.5,
        heroState.position.y + 1.1,
        heroState.position.z + sideZ * 3.5
      );
      this.events.onHeroCombatPose?.('dodge', this._v1);
    }

    if (isPerfect) {
      this.perfectDodges++;
      this.counterBoostTimer = COUNTER_BOOST_DURATION_S;

      // Opening stagger on nearest threatening enemy within 6.5m!
      let nearestAttacker: EnemyEntity | null = null;
      let bestSq = 6.5 * 6.5;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (!e.active || (e.state !== 'telegraph' && e.state !== 'attack')) continue;
        const dx = e.pos.x - heroState.position.x;
        const dz = e.pos.z - heroState.position.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestSq) {
          bestSq = dSq;
          nearestAttacker = e;
        }
      }
      if (nearestAttacker) {
        nearestAttacker.state = 'stagger';
        nearestAttacker.stateTime = 0;
        nearestAttacker.staggerDuration = 0.85;
        nearestAttacker.rig.laserSight.visible = false;
        nearestAttacker.rig.telegraphRing.visible = false;
      }

      this.spawnShockwave(heroState.position.x, heroState.position.y + 0.12, heroState.position.z, 3.2, 0.36, 0x8be4ff);
      this.spawnSparkBurst(this._vHeroChest, WORLD_UP, 14, 0.9, 0.96, 1.0, 6.5);
      this.events.onPerfectDodge?.(heroState.position);
    }
  }

  private updateHeroAttacksAndWebShots(
    _dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState,
    input: InputSnapshot,
    cameraMode: CameraMode,
    leftHandPos: THREE.Vector3 | undefined,
    rightHandPos: THREE.Vector3 | undefined,
    res: CombatFrameResult
  ): void {
    // --- A. DESKTOP / GAMEPAD MELEE STRIKE & INSOMNIAC WEB-STRIKE ZIP-LUNGE ---
    const closeDesktopLmb =
      cameraMode !== 'vr' &&
      input.swingPressed &&
      heroState.grounded &&
      !heroState.leftWeb.active &&
      !heroState.rightWeb.active &&
      this.hasEnemyWithin(heroState.position, DESKTOP_CLOSE_MELEE_SWING_CONSUME_M);

    if (closeDesktopLmb) {
      res.consumedRightSwing = true;
    }

    if ((input.attackPressed || closeDesktopLmb) && this.meleeCooldown <= 0) {
      this.executeDesktopMelee(elapsedSec, heroState, cameraMode);
    }

    // --- B. IMPACT WEB-SHOTS (Desktop Q/RB + VR Wrist Aim Trigger / Grip) ---
    if (cameraMode === 'vr') {
      // Right VR wrist trigger tap while aimed at enemy
      if (input.swingPressed && res.vrRightTargetLocked && this.rightWebCooldown <= 0) {
        res.consumedRightSwing = true;
        this.fireImpactWebShot(
          'right',
          input.vrRightAimOrigin ?? rightHandPos ?? this._vHeroChest,
          input.vrRightAimDir ?? this._vCamFwd,
          cameraMode,
          VR_AIM_COS_CONE
        );
      }
      // Left VR wrist trigger tap while aimed at enemy
      if (input.swingLeftPressed && res.vrLeftTargetLocked && this.leftWebCooldown <= 0) {
        res.consumedLeftSwing = true;
        this.fireImpactWebShot(
          'left',
          input.vrLeftAimOrigin ?? leftHandPos ?? this._vHeroChest,
          input.vrLeftAimDir ?? this._vCamFwd,
          cameraMode,
          VR_AIM_COS_CONE
        );
      }
      // Dedicated VR web-shot button (Grip / button)
      if (input.webShotPressed) {
        const useLeft =
          res.vrLeftTargetLocked && !res.vrRightTargetLocked
            ? true
            : !res.vrLeftTargetLocked && res.vrRightTargetLocked
              ? false
              : this.lastWebShotSide === 'right';
        const side: HandSide = useLeft ? 'left' : 'right';
        const cd = side === 'left' ? this.leftWebCooldown : this.rightWebCooldown;
        if (cd <= 0) {
          const orig =
            side === 'left'
              ? input.vrLeftAimOrigin ?? leftHandPos ?? this._vHeroChest
              : input.vrRightAimOrigin ?? rightHandPos ?? this._vHeroChest;
          const dir =
            side === 'left'
              ? input.vrLeftAimDir ?? this._vCamFwd
              : input.vrRightAimDir ?? this._vCamFwd;
          this.fireImpactWebShot(side, orig, dir, cameraMode, VR_AIM_COS_CONE);
        }
      }
    } else if (input.webShotPressed) {
      const side: HandSide = this.lastWebShotSide === 'right' ? 'left' : 'right';
      const cd = side === 'left' ? this.leftWebCooldown : this.rightWebCooldown;
      if (cd <= 0) {
        let orig = side === 'left' ? leftHandPos : rightHandPos;
        if (!orig) {
          const sideSign = side === 'left' ? -0.35 : 0.35;
          this._v6
            .copy(this._vHeroChest)
            .addScaledVector(this._vCamRight, sideSign)
            .addScaledVector(this._vCamFwd, 0.4);
          orig = this._v6;
        }
        this.fireImpactWebShot(side, orig, this._vCamFwd, cameraMode, DESKTOP_AIM_COS_CONE);
      }
    }
  }

  private executeDesktopMelee(
    elapsedSec: number,
    heroState: HeroPhysicsState,
    cameraMode: CameraMode
  ): void {
    this.meleeCooldown = DESKTOP_MELEE_COOLDOWN_S;
    this.comboStep = (this.comboStep % 3) + 1;
    this.comboResetTimer = COMBO_RESET_WINDOW_S;

    const isCounter = this.counterBoostTimer > 0;
    const heavy = this.comboStep === 3 || isCounter;
    const poseKind: HeroCombatPoseKind =
      this.comboStep === 1 ? 'punch-left' : this.comboStep === 2 ? 'punch-right' : 'kick';
    const handSide: HandSide = this.comboStep === 1 ? 'left' : 'right';

    const target = this.findDesktopMeleeTarget(heroState.position);
    if (!target) {
      // Responsive whiff animation even with no enemy nearby
      this.events.onHeroCombatPose?.(poseKind);
      return;
    }

    this._v1.set(target.pos.x, target.pos.y + target.stats.centerOffsetY, target.pos.z);
    const dx = target.pos.x - heroState.position.x;
    const dy = target.pos.y - heroState.position.y;
    const dz = target.pos.z - heroState.position.z;
    const dist = Math.hypot(dx, dy, dz);

    // Face target smoothly on Desktop (NEVER hijack VR camera yaw!)
    if (cameraMode !== 'vr' && Math.hypot(dx, dz) > 0.1) {
      heroState.facingYaw = Math.atan2(-dx, -dz);
    }

    if (dist <= DESKTOP_MELEE_DIRECT_RANGE_M) {
      // Crisp immediate melee combo strike!
      this.events.onHeroCombatPose?.(poseKind, this._v1);
      this.applyMeleeStrikeToEnemy(
        target,
        heroState,
        this.comboStep,
        heavy,
        isCounter,
        handSide,
        elapsedSec,
        null
      );
      if (isCounter) {
        this.counterBoostTimer = 0;
      }
    } else {
      // Insomniac Web-Strike Zip-Lunge (smooth high-speed velocity burst — NEVER teleports!)
      this.zipLunge.active = true;
      this.zipLunge.targetEnemyId = target.id;
      this.zipLunge.elapsed = 0;
      this.zipLunge.maxDuration = clamp(dist / 34.0 + 0.08, 0.16, 0.42);
      this.zipLunge.comboStep = this.comboStep;
      this.zipLunge.heavy = heavy;

      this.events.onWebShotFired?.(handSide, this._vHeroChest, this._v1);
      this.events.onHeroCombatPose?.(
        handSide === 'left' ? 'web-shot-left' : 'web-shot-right',
        this._v1
      );
    }
  }

  private updateActiveZipLunge(
    dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState,
    cameraMode: CameraMode
  ): void {
    if (!this.zipLunge.active) return;

    this.zipLunge.elapsed += dt;
    const target = this.getEnemyById(this.zipLunge.targetEnemyId);
    if (
      !target ||
      !target.active ||
      target.state === 'cocooned' ||
      target.state === 'defeated' ||
      this.zipLunge.elapsed > this.zipLunge.maxDuration
    ) {
      this.zipLunge.active = false;
      return;
    }

    const dx = target.pos.x - heroState.position.x;
    const dy = target.pos.y - heroState.position.y;
    const dz = target.pos.z - heroState.position.z;
    const dist = Math.hypot(dx, dy, dz);

    if (dist <= 2.35) {
      // Arrived right in front of enemy -> deliver snappy impact kick / punch!
      this.zipLunge.active = false;
      heroState.velocity.multiplyScalar(0.28);
      if (heroState.velocity.y < 1.2 && !heroState.grounded) {
        heroState.velocity.y = 2.6; // brief stylish mid-air hang on air-strike!
      }

      const isCounter = this.counterBoostTimer > 0;
      const step = this.zipLunge.comboStep;
      const poseKind: HeroCombatPoseKind =
        step === 1 ? 'punch-left' : step === 2 ? 'punch-right' : 'kick';
      const handSide: HandSide = step === 1 ? 'left' : 'right';

      this._v1.set(target.pos.x, target.pos.y + target.stats.centerOffsetY, target.pos.z);
      this.events.onHeroCombatPose?.(poseKind, this._v1);
      this.applyMeleeStrikeToEnemy(
        target,
        heroState,
        step,
        this.zipLunge.heavy || isCounter,
        isCounter,
        handSide,
        elapsedSec,
        null
      );
      if (isCounter) {
        this.counterBoostTimer = 0;
      }
      return;
    }

    // Smoothly drive Spider-Man's velocity toward 1.8m in front of target (never teleports!)
    const invD = 1 / Math.max(0.01, dist);
    const dirX = dx * invD;
    const dirY = dy * invD;
    const dirZ = dz * invD;
    const lungeSpeed = cameraMode === 'vr' ? 22.0 : 34.0;

    heroState.velocity.set(
      dirX * lungeSpeed,
      clamp(dirY * lungeSpeed + 2.8, -14.0, 22.0),
      dirZ * lungeSpeed
    );
    if (cameraMode !== 'vr' && Math.hypot(dx, dz) > 0.1) {
      heroState.facingYaw = Math.atan2(-dx, -dz);
    }
  }

  private applyMeleeStrikeToEnemy(
    e: EnemyEntity,
    heroState: HeroPhysicsState,
    comboStep: number,
    heavy: boolean,
    isCounter: boolean,
    handSide: HandSide,
    _elapsedSec: number,
    explicitImpulseDir: THREE.Vector3 | null
  ): void {
    this.alertEntireSquad();

    // Attack direction from hero to enemy (or exact 3D VR fist velocity direction!)
    let dirX: number;
    let dirY: number;
    let dirZ: number;
    if (explicitImpulseDir) {
      const len = explicitImpulseDir.length();
      if (len > 1e-4) {
        dirX = explicitImpulseDir.x / len;
        dirY = explicitImpulseDir.y / len;
        dirZ = explicitImpulseDir.z / len;
      } else {
        dirX = 0;
        dirY = 0.2;
        dirZ = 1;
      }
    } else {
      const dx = e.pos.x - heroState.position.x;
      const dz = e.pos.z - heroState.position.z;
      const hLen = Math.hypot(dx, dz);
      dirX = hLen > 1e-4 ? dx / hLen : Math.sin(e.yaw);
      dirY = heavy ? 0.45 : 0.12;
      dirZ = hLen > 1e-4 ? dz / hLen : Math.cos(e.yaw);
    }

    // Heavy Exo-Brute frontal armor check: reduced damage until webbed, flanked, staggered, or countered!
    const enemyFwdX = Math.sin(e.yaw);
    const enemyFwdZ = Math.cos(e.yaw);
    const hitFromFront = dirX * enemyFwdX + dirZ * enemyFwdZ < -0.25;
    const armorBlocked =
      e.archetype === 'heavy' &&
      hitFromFront &&
      !isCounter &&
      e.webbed < 0.25 &&
      e.state !== 'stagger' &&
      e.state !== 'launched' &&
      e.state !== 'webbed';

    let dmg = comboStep === 3 ? 46 : comboStep === 2 ? 30 : 26;
    if (isCounter) dmg *= 1.45;
    if (armorBlocked) dmg *= 0.4;

    e.hp = Math.max(0, e.hp - dmg);
    e.hitFlashTimer = 0.14;
    e.hitShakeTimer = 0.09;
    e.hitShakeDirX = dirX;
    e.hitShakeDirZ = dirZ;
    this.meleeHits++;

    // Contact point & outward normal for sparks & SFX
    this._v2.set(
      e.pos.x - dirX * e.stats.bodyRadius,
      e.pos.y + e.stats.centerOffsetY + (heavy ? 0.15 : 0.0),
      e.pos.z - dirZ * e.stats.bodyRadius
    );
    this._v3.set(-dirX, Math.max(0.15, -dirY * 0.4), -dirZ).normalize();

    if (armorBlocked) {
      // Metallic deflection sparks off tungsten chestplate
      e.vel.x += dirX * 2.2;
      e.vel.z += dirZ * 2.2;
      this.spawnSparkBurst(this._v2, this._v3, 8, 0.72, 0.88, 1.0, 7.0);
    } else if (e.hp <= 0) {
      this.defeatEnemy(e, dirX, dirZ, heavy ? 11.5 : 6.8, heavy ? 6.5 : 3.2);
      this.spawnSparkBurst(this._v2, this._v3, heavy ? 18 : 12, 1.0, 0.82, 0.34, 9.5);
    } else if (heavy || dirY > 0.5) {
      // Launching finisher kick / uppercut / haymaker -> airborne juggle & wall-splat capable!
      e.state = 'launched';
      e.stateTime = 0;
      e.grounded = false;
      e.rig.laserSight.visible = false;
      e.rig.telegraphRing.visible = false;
      const hPush = e.archetype === 'heavy' ? 8.2 : 12.2;
      const vLift = e.archetype === 'heavy' ? 6.2 : 8.6 + Math.max(0, dirY) * 3.5;
      e.vel.set(dirX * hPush, vLift, dirZ * hPush);
      this.spawnSparkBurst(this._v2, this._v3, 16, 1.0, 0.78, 0.28, 9.5);
      this.spawnShockwave(this._v2.x, e.pos.y + 0.1, this._v2.z, 2.3, 0.28, 0xffaa38);
    } else {
      // Crisp stagger + knockback
      e.state = 'stagger';
      e.stateTime = 0;
      e.staggerDuration = isCounter ? 0.75 : 0.48;
      e.rig.laserSight.visible = false;
      e.rig.telegraphRing.visible = false;
      const push = e.archetype === 'heavy' ? 4.2 : 6.8;
      e.vel.x = dirX * push;
      e.vel.z = dirZ * push;
      this.spawnSparkBurst(this._v2, this._v3, 10, 1.0, 0.88, 0.42, 7.8);
    }

    this.events.onPunchHit?.(this._v2, this._v3, heavy && !armorBlocked, comboStep, handSide);
  }

  /**
   * TRUE PHYSICAL META QUEST 3S VR PUNCHES:
   * Tracks both Touch Plus controller positions & 3D velocities (> 2.15 m/s) within 1.55m
   * of any living enemy's torso/head. Real uppercuts launch enemies airborne!
   */
  private updateVrPhysicalPunches(
    elapsedSec: number,
    heroState: HeroPhysicsState,
    input: InputSnapshot
  ): void {
    if (this.vrLeftPunchCooldown <= 0 && input.vrLeftHandPos && input.vrLeftHandVelocity) {
      if (this.testVrHandPunch('left', input.vrLeftHandPos, input.vrLeftHandVelocity, heroState, elapsedSec)) {
        this.vrLeftPunchCooldown = VR_PUNCH_COOLDOWN_S;
      }
    }
    if (this.vrRightPunchCooldown <= 0 && input.vrRightHandPos && input.vrRightHandVelocity) {
      if (this.testVrHandPunch('right', input.vrRightHandPos, input.vrRightHandVelocity, heroState, elapsedSec)) {
        this.vrRightPunchCooldown = VR_PUNCH_COOLDOWN_S;
      }
    }
  }

  private testVrHandPunch(
    side: HandSide,
    handPos: THREE.Vector3,
    handVel: THREE.Vector3,
    heroState: HeroPhysicsState,
    elapsedSec: number
  ): boolean {
    const speed = handVel.length();
    if (!Number.isFinite(speed) || speed < VR_PUNCH_MIN_SPEED_MPS) return false;

    const invSpeed = 1 / speed;
    const vx = handVel.x * invSpeed;
    const vy = handVel.y * invSpeed;
    const vz = handVel.z * invSpeed;

    const hitRadSq = VR_PUNCH_HIT_RADIUS_M * VR_PUNCH_HIT_RADIUS_M;
    let bestEnemy: EnemyEntity | null = null;
    let bestDistSq = hitRadSq;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;

      // Check closest distance to torso center OR head
      const tx = e.pos.x - handPos.x;
      const tyTorso = e.pos.y + e.stats.centerOffsetY - handPos.y;
      const tyHead = e.pos.y + e.stats.headOffsetY - handPos.y;
      const tz = e.pos.z - handPos.z;
      const dSqTorso = tx * tx + tyTorso * tyTorso + tz * tz;
      const dSqHead = tx * tx + tyHead * tyHead + tz * tz;
      const dSq = dSqTorso < dSqHead ? dSqTorso : dSqHead;

      if (dSq > bestDistSq) continue;

      // Ensure fist is punching into enemy or sweeping upward (prevents back-retract hits)
      const d = Math.sqrt(Math.max(1e-6, dSq));
      const towardDot = (tx * vx + tyTorso * vy + tz * vz) / d;
      if (towardDot < -0.22 && vy < 0.35) continue;

      bestDistSq = dSq;
      bestEnemy = e;
    }

    if (!bestEnemy) return false;

    // Physical speed scaling (2.15..8.0 m/s -> jab vs haymaker/uppercut!)
    const powerT = clamp(
      (speed - VR_PUNCH_MIN_SPEED_MPS) / (VR_PUNCH_MAX_SPEED_MPS - VR_PUNCH_MIN_SPEED_MPS),
      0,
      1
    );
    const isUppercut = handVel.y >= 2.25;
    const isHeavy = speed >= VR_PUNCH_HEAVY_SPEED_MPS || isUppercut || this.counterBoostTimer > 0;
    const isCounter = this.counterBoostTimer > 0;

    this.comboStep = (this.comboStep % 3) + 1;
    this.comboResetTimer = COMBO_RESET_WINDOW_S;
    this.vrPunchHits++;
    this.alertEntireSquad();

    // Scale damage directly from physical VR punch velocity (22..64 dmg!)
    const enemyFwdX = Math.sin(bestEnemy.yaw);
    const enemyFwdZ = Math.cos(bestEnemy.yaw);
    const hitFromFront = vx * enemyFwdX + vz * enemyFwdZ < -0.25;
    const armorBlocked =
      bestEnemy.archetype === 'heavy' &&
      hitFromFront &&
      !isCounter &&
      !isUppercut &&
      bestEnemy.webbed < 0.25 &&
      bestEnemy.state !== 'stagger' &&
      bestEnemy.state !== 'launched';

    let dmg = 22 + powerT * 42;
    if (isCounter) dmg *= 1.45;
    if (armorBlocked) dmg *= 0.42;

    bestEnemy.hp = Math.max(0, bestEnemy.hp - dmg);
    bestEnemy.hitFlashTimer = 0.16;
    bestEnemy.hitShakeTimer = 0.10;
    bestEnemy.hitShakeDirX = vx;
    bestEnemy.hitShakeDirZ = vz;

    // Knock enemy along the EXACT 3D VR punch direction vector!
    const hSpeed = 6.5 + powerT * 9.5;
    const vBoost = isUppercut
      ? 7.8 + powerT * 5.2
      : isHeavy
        ? 4.2 + Math.max(0, vy) * 4.5
        : Math.max(0, vy * 3.0);

    this._v2.copy(handPos);
    this._v3.set(-vx, Math.max(0.1, -vy), -vz).normalize();

    if (armorBlocked) {
      bestEnemy.vel.x += vx * 2.5;
      bestEnemy.vel.z += vz * 2.5;
      this.spawnSparkBurst(this._v2, this._v3, 9, 0.72, 0.88, 1.0, 7.5);
    } else if (bestEnemy.hp <= 0) {
      this.defeatEnemy(bestEnemy, vx, vz, hSpeed, Math.max(3.5, vBoost));
      this.spawnSparkBurst(this._v2, this._v3, 18, 1.0, 0.8, 0.3, 10.0);
    } else if (isHeavy || isUppercut) {
      bestEnemy.state = 'launched';
      bestEnemy.stateTime = 0;
      bestEnemy.grounded = false;
      bestEnemy.rig.laserSight.visible = false;
      bestEnemy.rig.telegraphRing.visible = false;
      bestEnemy.vel.set(vx * hSpeed, vBoost, vz * hSpeed);
      this.spawnSparkBurst(this._v2, this._v3, 16, 1.0, 0.76, 0.28, 9.8);
      this.spawnShockwave(bestEnemy.pos.x, bestEnemy.pos.y + 0.12, bestEnemy.pos.z, 2.4, 0.28, 0xffaa38);
    } else {
      bestEnemy.state = 'stagger';
      bestEnemy.stateTime = 0;
      bestEnemy.staggerDuration = 0.52;
      bestEnemy.rig.laserSight.visible = false;
      bestEnemy.rig.telegraphRing.visible = false;
      bestEnemy.vel.set(vx * (4.8 + powerT * 4.5), vBoost * 0.4, vz * (4.8 + powerT * 4.5));
      this.spawnSparkBurst(this._v2, this._v3, 10, 1.0, 0.88, 0.44, 8.0);
    }

    if (isCounter) {
      this.counterBoostTimer = 0;
    }

    // Never hijack hero camera rotation in VR!
    void heroState;
    this.events.onPunchHit?.(this._v2, this._v3, isHeavy && !armorBlocked, this.comboStep, side);
    return true;
  }

  /**
   * VR WEB-YANK BONUS:
   * Pulling your VR wrist sharply backward (> 2.0 m/s opposite aimDir) right after webbing
   * an enemy physically yanks them flying across the street/rooftop straight toward Spider-Man
   * for an epic mid-air VR punch!
   */
  private updateVrWebYank(
    elapsedSec: number,
    heroState: HeroPhysicsState,
    input: InputSnapshot
  ): void {
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.yankConsumed || e.state === 'cocooned' || e.state === 'defeated') continue;
      if (elapsedSec - e.lastWebbedTime > VR_WEB_YANK_WINDOW_S) {
        e.yankConsumed = true;
        continue;
      }

      const handVel =
        e.lastWebbedSide === 'left' ? input.vrLeftHandVelocity : input.vrRightHandVelocity;
      const aimDir = e.lastWebbedSide === 'left' ? input.vrLeftAimDir : input.vrRightAimDir;
      const handOrigin =
        e.lastWebbedSide === 'left' ? input.vrLeftAimOrigin : input.vrRightAimOrigin;
      if (!handVel || !aimDir) continue;

      // Pulling wrist sharply backward opposite aim direction (> 2.0 m/s)
      const pullSpeed = -(handVel.x * aimDir.x + handVel.y * aimDir.y + handVel.z * aimDir.z);
      if (pullSpeed < VR_WEB_YANK_SPEED_MPS) continue;

      // Parabolic yank trajectory right into punchable air space 2.1m in front of Spider-Man!
      const destX = heroState.position.x + this._vCamFwd.x * 2.1;
      const destY = heroState.position.y + 1.45;
      const destZ = heroState.position.z + this._vCamFwd.z * 2.1;

      const dx = destX - e.pos.x;
      const dy = destY - e.pos.y;
      const dz = destZ - e.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.2 || dist > 38.0) {
        e.yankConsumed = true;
        continue;
      }

      const flightTime = clamp(dist / 22.0, 0.36, 0.92);
      e.vel.set(
        dx / flightTime,
        clamp(dy / flightTime + 0.5 * ENEMY_GRAVITY * flightTime, 4.5, 16.5),
        dz / flightTime
      );
      e.state = 'launched';
      e.stateTime = 0;
      e.grounded = false;
      e.yankConsumed = true;
      e.rig.laserSight.visible = false;
      e.rig.telegraphRing.visible = false;

      this._v1.set(e.pos.x, e.pos.y + e.stats.centerOffsetY, e.pos.z);
      this.spawnSparkBurst(this._v1, WORLD_UP, 10, 0.88, 0.96, 1.0, 6.2);
      this.events.onWebShotFired?.(e.lastWebbedSide, handOrigin ?? this._vHeroChest, this._v1);
    }
  }

  private fireImpactWebShot(
    side: HandSide,
    origin: THREE.Vector3,
    aimDir: THREE.Vector3,
    cameraMode: CameraMode,
    cosCone: number
  ): void {
    // Acquire inactive projectile slot
    let slot: ImpactWebProjectile | null = null;
    for (let i = 0; i < this.impactWebs.length; i++) {
      if (!this.impactWebs[i].active) {
        slot = this.impactWebs[i];
        break;
      }
    }
    if (!slot) {
      slot = this.impactWebs[0]; // recycle oldest smoothly
    }

    if (side === 'left') this.leftWebCooldown = WEB_SHOT_COOLDOWN_S;
    else this.rightWebCooldown = WEB_SHOT_COOLDOWN_S;
    this.lastWebShotSide = side;

    const targetEnemy = this.findAimAssistedEnemy(
      origin,
      aimDir,
      WEB_AIM_MAX_DIST_M,
      cosCone,
      cameraMode === 'vr' ? 0.85 : 1.05,
      this._v1
    );

    if (targetEnemy) {
      // Slight velocity lead for sprinting enemies so fast web-shots feel crisp and heroic
      const dist = origin.distanceTo(this._v1);
      const tLead = clamp(dist / WEB_SHOT_SPEED_MPS, 0, 0.35);
      this._v1.x += targetEnemy.vel.x * tLead * 0.55;
      this._v1.z += targetEnemy.vel.z * tLead * 0.55;
      this._v2.subVectors(this._v1, origin).normalize();
      slot.targetEnemyId = targetEnemy.id;
    } else {
      this._v2.copy(aimDir).normalize();
      this._v1.copy(origin).addScaledVector(this._v2, 30.0);
      slot.targetEnemyId = -1;
    }

    slot.active = true;
    slot.side = side;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(this._v2).multiplyScalar(WEB_SHOT_SPEED_MPS);
    slot.distanceTraveled = 0;

    slot.mesh.position.copy(origin);
    if (this._v2.z < -0.9999) {
      slot.mesh.quaternion.set(0, 1, 0, 0);
    } else {
      slot.mesh.quaternion.setFromUnitVectors(UNIT_Z, this._v2);
    }
    slot.mesh.visible = true;

    this.events.onWebShotFired?.(side, origin, this._v1);
    if (cameraMode !== 'vr') {
      this.events.onHeroCombatPose?.(
        side === 'left' ? 'web-shot-left' : 'web-shot-right',
        this._v1
      );
    }
  }

  // ==========================================================================
  // 3. Articulated Enemy AI, Physics, Wall-Splat & Procedural Animation
  // ==========================================================================

  private updateEnemies(
    dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState,
    playing: boolean
  ): number {
    let aliveCount = 0;
    let activeMeleeAttackers = 0;

    // Pre-count current melee attackers so fights stay fair & readable (max 2 simultaneous!)
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (
        e.active &&
        e.archetype !== 'marksman' &&
        (e.state === 'telegraph' || e.state === 'attack')
      ) {
        activeMeleeAttackers++;
      }
    }

    const hx = heroState.position.x;
    const hy = heroState.position.y;
    const hz = heroState.position.z;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active) continue;

      e.stateTime += dt;
      e.attackCooldown = Math.max(0, e.attackCooldown - dt);
      e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);
      e.hitShakeTimer = Math.max(0, e.hitShakeTimer - dt);

      const isNeutralized = e.state === 'cocooned' || e.state === 'defeated';
      if (!isNeutralized) {
        aliveCount++;
      }

      if (playing) {
        const dxToHero = hx - e.pos.x;
        const dyToHero = hy - e.pos.y;
        const dzToHero = hz - e.pos.z;
        const distXZ = Math.hypot(dxToHero, dzToHero);
        const dist3D = Math.hypot(distXZ, dyToHero);
        const yawToHero = distXZ > 0.05 ? Math.atan2(dxToHero, dzToHero) : e.yaw;

        // Subtle silk decay on partially webbed enemies so player is rewarded for finishing them!
        if (!isNeutralized && e.webbed > 0 && e.webbed < 1.0) {
          e.webbed = Math.max(0, e.webbed - dt * 0.045);
          if (e.state === 'webbed' && e.webbed < 0.35) {
            e.state = 'alert';
            e.stateTime = 0;
          }
        }

        // State machine logic
        switch (e.state) {
          case 'patrol': {
            // Organic patrol pacing around heist crate / rooftop deck
            e.patrolAngle += e.patrolDir * dt * 0.48;
            const orbitR = 3.2 + (e.id % 3) * 0.85;
            let goalX = this.encounter.center.x + Math.cos(e.patrolAngle) * orbitR;
            let goalZ = this.encounter.center.z + Math.sin(e.patrolAngle) * orbitR;

            if (e.onEncounterRoof && this.encounter.hasRoofBounds) {
              goalX = clamp(
                goalX,
                this.encounter.roofMinX + ROOFTOP_AI_MARGIN_M,
                this.encounter.roofMaxX - ROOFTOP_AI_MARGIN_M
              );
              goalZ = clamp(
                goalZ,
                this.encounter.roofMinZ + ROOFTOP_AI_MARGIN_M,
                this.encounter.roofMaxZ - ROOFTOP_AI_MARGIN_M
              );
              if (
                this.encounter.penthouse &&
                pushOutOfPenthouseOBB(goalX, goalZ, this.encounter.penthouse, 0.95, this.penthousePushScratch)
              ) {
                goalX = this.penthousePushScratch[0];
                goalZ = this.penthousePushScratch[1];
              }
            }

            const gdx = goalX - e.pos.x;
            const gdz = goalZ - e.pos.z;
            const gDist = Math.hypot(gdx, gdz);
            if (gDist > 0.35) {
              const spd = e.stats.patrolSpeed;
              e.vel.x = damp(e.vel.x, (gdx / gDist) * spd, 7.0, dt);
              e.vel.z = damp(e.vel.z, (gdz / gDist) * spd, 7.0, dt);
              e.yaw = dampAngle(e.yaw, Math.atan2(gdx, gdz), 6.0, dt);
            } else {
              e.vel.x = damp(e.vel.x, 0, 8.0, dt);
              e.vel.z = damp(e.vel.z, 0, 8.0, dt);
            }

            // Detect Spider-Man approaching street/rooftop encounter!
            if (distXZ < 48.0 && Math.abs(dyToHero) < 42.0) {
              this.alertEntireSquad();
            }
            break;
          }

          case 'alert': {
            e.yaw = dampAngle(e.yaw, yawToHero, 10.5, dt);
            const webSlow = 1.0 - clamp(e.webbed * 0.65, 0, 0.65);
            const moveSpd = e.stats.moveSpeed * webSlow;

            let moveX = 0;
            let moveZ = 0;

            if (e.archetype === 'marksman') {
              // Hold tactical distance (12-34m), strafe laterally, and lock laser sight!
              if (distXZ < e.stats.preferredMinDist && distXZ > 0.1) {
                moveX -= (dxToHero / distXZ) * moveSpd * 0.72;
                moveZ -= (dzToHero / distXZ) * moveSpd * 0.72;
              } else if (distXZ > e.stats.preferredMaxDist && distXZ > 0.1) {
                moveX += (dxToHero / distXZ) * moveSpd * 0.85;
                moveZ += (dzToHero / distXZ) * moveSpd * 0.85;
              }
              if (distXZ > 0.1) {
                const strafeSpd = moveSpd * 0.45 * e.strafeDir;
                moveX += (-dzToHero / distXZ) * strafeSpd;
                moveZ += (dxToHero / distXZ) * strafeSpd;
              }
              if (e.stateTime > 2.4 && this.rand() < dt * 0.6) {
                e.strafeDir = -e.strafeDir;
              }

              // Ready to raise pulse rifle & paint 3D red laser sight!
              if (
                e.attackCooldown <= 0 &&
                dist3D >= 6.0 &&
                dist3D <= e.stats.maxFireRange &&
                this.hasLineOfSightToHero(e)
              ) {
                e.state = 'telegraph';
                e.stateTime = 0;
                e.attackDidTrigger = false;
                e.lockedAimTarget.copy(this._vHeroChest);
                e.vel.x *= 0.2;
                e.vel.z *= 0.2;
                break;
              }
            } else {
              // Brawler & Heavy Exo-Brute advance relentlessly to melee range
              if (distXZ > e.stats.attackRange * 0.82 && distXZ > 0.1) {
                moveX = (dxToHero / distXZ) * moveSpd;
                moveZ = (dzToHero / distXZ) * moveSpd;
              }
              // Enter attack telegraph when within melee strike range & token available
              if (
                e.attackCooldown <= 0 &&
                distXZ <= e.stats.attackRange + 0.15 &&
                Math.abs(dyToHero) < (e.archetype === 'heavy' ? 3.0 : 2.5) &&
                activeMeleeAttackers < MAX_SIMULTANEOUS_MELEE_ATTACKERS
              ) {
                activeMeleeAttackers++;
                e.state = 'telegraph';
                e.stateTime = 0;
                e.attackDidTrigger = false;
                e.lockedAimTarget.copy(this._vHeroChest);
                e.vel.x *= 0.2;
                e.vel.z *= 0.2;
                break;
              }
            }

            // Soft squad separation so allies spread out cleanly around Spider-Man
            for (let j = 0; j < this.enemies.length; j++) {
              if (j === i) continue;
              const other = this.enemies[j];
              if (!other.active || other.state === 'cocooned' || other.state === 'defeated') {
                continue;
              }
              const sx = e.pos.x - other.pos.x;
              const sz = e.pos.z - other.pos.z;
              const sepSq = sx * sx + sz * sz;
              if (sepSq > 1e-4 && sepSq < 1.85 * 1.85) {
                const sep = Math.sqrt(sepSq);
                const push = (1.85 - sep) * 3.8;
                moveX += (sx / sep) * push;
                moveZ += (sz / sep) * push;
              }
            }

            e.vel.x = damp(e.vel.x, moveX, 9.0, dt);
            e.vel.z = damp(e.vel.z, moveZ, 9.0, dt);
            break;
          }

          case 'telegraph': {
            e.vel.x = damp(e.vel.x, 0, 12.0, dt);
            e.vel.z = damp(e.vel.z, 0, 12.0, dt);

            const prog = clamp(e.stateTime / e.stats.telegraphDuration, 0, 1);
            // Track Spider-Man during first 75% of telegraph, then lock briefly so dodging feels fair!
            if (prog < 0.78) {
              e.yaw = dampAngle(e.yaw, yawToHero, 12.0, dt);
              e.lockedAimTarget.lerp(this._vHeroChest, clamp(dt * 12.0, 0, 1));
            }

            if (e.stateTime >= e.stats.telegraphDuration) {
              e.state = 'attack';
              e.stateTime = 0;
              e.attackDidTrigger = false;

              if (e.archetype === 'brawler') {
                // Explosive shock-baton melee lunge!
                e.vel.x = Math.sin(e.yaw) * 8.4;
                e.vel.z = Math.cos(e.yaw) * 8.4;
              }
            }
            break;
          }

          case 'attack': {
            e.vel.x = damp(e.vel.x, 0, 7.5, dt);
            e.vel.z = damp(e.vel.z, 0, 7.5, dt);

            if (!e.attackDidTrigger && e.stateTime >= e.stats.attackHitTime) {
              e.attackDidTrigger = true;
              this.triggerEnemyAttackImpact(e, heroState, distXZ, dyToHero);
            }

            if (e.stateTime >= e.stats.attackDuration) {
              e.state = 'alert';
              e.stateTime = 0;
              e.attackCooldown = e.stats.attackCooldown * (0.85 + this.rand() * 0.3);
            }
            break;
          }

          case 'stagger': {
            e.vel.x = damp(e.vel.x, 0, 6.2, dt);
            e.vel.z = damp(e.vel.z, 0, 6.2, dt);
            if (e.stateTime >= e.staggerDuration) {
              e.state = e.webbed >= 0.45 ? 'webbed' : 'alert';
              e.stateTime = 0;
            }
            break;
          }

          case 'launched': {
            // Ballistic air drag while airborne
            e.vel.x *= Math.exp(-0.55 * dt);
            e.vel.z *= Math.exp(-0.55 * dt);
            break;
          }

          case 'webbed': {
            e.vel.x = damp(e.vel.x, 0, 10.0, dt);
            e.vel.z = damp(e.vel.z, 0, 10.0, dt);
            e.yaw = dampAngle(e.yaw, yawToHero, 2.5, dt);
            break;
          }

          case 'cocooned':
          case 'defeated': {
            if (e.wallSplatted) {
              e.vel.set(0, 0, 0);
            } else {
              e.vel.x = damp(e.vel.x, 0, 7.0, dt);
              e.vel.z = damp(e.vel.z, 0, 7.0, dt);
            }
            break;
          }
        }

        // Integrate physics, rooftop safety clamping, wall-splats & exact surface grounding
        this.stepEnemyPhysics(e, dt);
      }

      // Drive articulated 3D skeletal animation, laser sight, telegraph ring & micro-bars
      this.animateEnemyRig(e, dt, elapsedSec);
    }

    // Check encounter completion
    if (
      playing &&
      this.encounter.active &&
      !this.encounter.cleared &&
      this.encounter.totalSpawned > 0 &&
      aliveCount === 0
    ) {
      this.encounter.cleared = true;
      this.encounter.clearTimer = POST_CLEAR_RESPAWN_DELAY_S;
      this.encountersCleared++;
      this.events.onEncounterCleared?.(this.encounter.kind, this.encounter.center);
    }

    return aliveCount;
  }

  private stepEnemyPhysics(e: EnemyEntity, dt: number): void {
    if (e.wallSplatted) {
      e.rig.root.position.copy(e.pos);
      e.rig.root.rotation.set(0, e.yaw, 0);
      return;
    }

    const isKnockbackState =
      e.state === 'stagger' ||
      e.state === 'launched' ||
      e.state === 'defeated' ||
      e.state === 'cocooned';

    const horizSpeed = Math.hypot(e.vel.x, e.vel.z);

    // 1. Wall-Splat / Building Wall Collision Check!
    if (horizSpeed > 0.25) {
      const moveDist = horizSpeed * dt;
      this._v1.set(e.pos.x, e.pos.y + e.stats.centerOffsetY, e.pos.z);
      this._v2.set(e.vel.x / horizSpeed, 0, e.vel.z / horizSpeed);
      const probeDist = isKnockbackState
        ? Math.max(0.85, moveDist + e.stats.bodyRadius + 0.35)
        : moveDist + e.stats.bodyRadius + 0.25;

      const hit = this.streamer.raycastWorld(this._v1, this._v2, probeDist);
      if (hit && hit.buildingId !== -1 && Math.abs(hit.normal.y) < 0.35) {
        if (
          (e.state === 'stagger' || e.state === 'launched') &&
          horizSpeed > 4.5 &&
          (e.webbed >= 0.22 || horizSpeed > 8.8)
        ) {
          // CLASSIC INSOMNIAC WALL-SPLAT COCOON!!
          e.wallSplatted = true;
          e.webbed = 1.0;
          e.hp = 0;
          e.state = 'cocooned';
          e.stateTime = 0;
          e.vel.set(0, 0, 0);
          e.wallNormal.copy(hit.normal).normalize();
          this._v3.copy(hit.point);
          const splatGroundY = this.resolveEnemySurfaceY(
            this._v3.x + e.wallNormal.x * 0.4,
            this._v3.z + e.wallNormal.z * 0.4,
            e.pos.y
          );
          e.pos.set(
            this._v3.x + e.wallNormal.x * 0.36,
            Math.max(splatGroundY + 0.2, e.pos.y),
            this._v3.z + e.wallNormal.z * 0.36
          );
          e.yaw = Math.atan2(e.wallNormal.x, e.wallNormal.z);
          e.rig.laserSight.visible = false;
          e.rig.telegraphRing.visible = false;

          this.wallSplats++;
          this.enemiesDefeatedTotal++;
          this.spawnSparkBurst(this._v3, e.wallNormal, 18, 0.92, 0.97, 1.0, 8.8);
          this.spawnSparkBurst(this._v3, e.wallNormal, 10, 1.0, 0.85, 0.55, 6.2);
          this.events.onWebShotHit?.(this._v3, e.wallNormal, true);
          this.events.onEnemyDefeated?.(e.pos, e.archetype);
          e.rig.root.position.copy(e.pos);
          e.rig.root.rotation.set(0, e.yaw, 0);
          return;
        }

        // Slide smoothly along building facade (or bounce if hit hard while unwebbed)
        const vn = e.vel.x * hit.normal.x + e.vel.z * hit.normal.z;
        if (vn < 0) {
          const bounce = isKnockbackState ? 1.35 : 1.05;
          e.vel.x -= hit.normal.x * vn * bounce;
          e.vel.z -= hit.normal.z * vn * bounce;
          if (isKnockbackState && horizSpeed > 5.0 && e.hp > 0) {
            e.hp = Math.max(0, e.hp - 18);
            this.spawnSparkBurst(hit.point, hit.normal, 8, 1.0, 0.82, 0.45, 6.0);
            if (e.hp <= 0) {
              this.defeatEnemy(e, hit.normal.x, hit.normal.z, 3.0, 1.8);
            }
          }
        }
      }
    }

    // 2. Integrate horizontal motion
    let nextX = e.pos.x + e.vel.x * dt;
    let nextZ = e.pos.z + e.vel.z * dt;

    // Keep voluntary rooftop AI strictly inside the skyscraper roof deck!
    // (Launched/knocked enemies CAN be punched dramatically off skyscrapers!)
    if (
      e.onEncounterRoof &&
      this.encounter.hasRoofBounds &&
      !isKnockbackState
    ) {
      const clampedX = clamp(
        nextX,
        this.encounter.roofMinX + ROOFTOP_AI_MARGIN_M,
        this.encounter.roofMaxX - ROOFTOP_AI_MARGIN_M
      );
      const clampedZ = clamp(
        nextZ,
        this.encounter.roofMinZ + ROOFTOP_AI_MARGIN_M,
        this.encounter.roofMaxZ - ROOFTOP_AI_MARGIN_M
      );
      if (this.encounter.roofRing && !pointInRing2D(clampedX, clampedZ, this.encounter.roofRing)) {
        // Pull slightly toward validated roof center so concave rooftops never leak AI
        nextX = lerp(e.pos.x, this.encounter.center.x, dt * 2.5);
        nextZ = lerp(e.pos.z, this.encounter.center.z, dt * 2.5);
        e.vel.x *= 0.25;
        e.vel.z *= 0.25;
      } else {
        if (clampedX !== nextX) e.vel.x = 0;
        if (clampedZ !== nextZ) e.vel.z = 0;
        nextX = clampedX;
        nextZ = clampedZ;
      }

      // Keep rooftop enemies cleanly outside any decorative mechanical penthouse enclosure!
      if (
        this.encounter.penthouse &&
        pushOutOfPenthouseOBB(nextX, nextZ, this.encounter.penthouse, 0.85, this.penthousePushScratch)
      ) {
        nextX = this.penthousePushScratch[0];
        nextZ = this.penthousePushScratch[1];
        e.vel.x *= 0.3;
        e.vel.z *= 0.3;
      }
    }

    e.pos.x = nextX;
    e.pos.z = nextZ;

    // 3. Vertical gravity & exact surface grounding (exact roof topY or exact street groundY!)
    if (!e.grounded || e.vel.y > 0) {
      e.vel.y -= ENEMY_GRAVITY * dt;
    }
    e.pos.y += e.vel.y * dt;

    const surfaceY = this.resolveEnemySurfaceY(e.pos.x, e.pos.z, e.pos.y);

    // Track whether a launched enemy has left the encounter rooftop
    if (e.onEncounterRoof && e.pos.y < this.encounter.roofTopY - 2.0) {
      e.onEncounterRoof = false;
    }

    if (e.pos.y <= surfaceY + 0.02) {
      const fallImpactSpeed = -e.vel.y;
      e.pos.y = surfaceY;
      e.grounded = true;

      if (e.state === 'launched') {
        // Fall damage if launched off a high Manhattan rooftop onto asphalt!
        if (fallImpactSpeed > 15.0 && e.hp > 0) {
          e.hp = Math.max(0, e.hp - (fallImpactSpeed - 12.0) * 6.0);
        }
        if (e.hp <= 0) {
          e.vel.y = 0;
          this.defeatEnemy(e, e.vel.x * 0.2, e.vel.z * 0.2, 1.5, 0);
        } else if (fallImpactSpeed > 7.5 && e.stateTime > 0.15) {
          // Small realistic bounce then recover in stagger
          e.vel.y = 0;
          e.state = e.webbed >= 0.45 ? 'webbed' : 'stagger';
          e.stateTime = 0;
          e.staggerDuration = 0.55;
        } else {
          e.vel.y = 0;
          e.state = e.webbed >= 0.45 ? 'webbed' : 'stagger';
          e.stateTime = 0;
          e.staggerDuration = 0.45;
        }
      } else {
        e.vel.y = 0;
      }
    } else if (e.pos.y > surfaceY + 0.22) {
      e.grounded = false;
    }

    e.rig.root.position.copy(e.pos);
    e.rig.root.rotation.set(0, e.yaw, 0);
  }

  private resolveEnemySurfaceY(x: number, z: number, curY: number): number {
    let bestY = this.streamer.getGroundHeight(x, z);

    // Fast path for enemies currently on the encounter skyscraper roof
    if (
      this.encounter.hasRoofBounds &&
      curY >= this.encounter.roofTopY - 2.2 &&
      x >= this.encounter.roofMinX &&
      x <= this.encounter.roofMaxX &&
      z >= this.encounter.roofMinZ &&
      z <= this.encounter.roofMaxZ
    ) {
      if (!this.encounter.roofRing || pointInRing2D(x, z, this.encounter.roofRing)) {
        if (this.encounter.roofTopY > bestY) {
          bestY = this.encounter.roofTopY;
        }
      }
    }

    // General roof query so enemies punched onto neighboring lower setback roofs land cleanly too!
    if (curY > bestY + 1.5) {
      const count = this.streamer.queryBuildingsNear(x, z, 2.5, this.overlapScratch);
      for (let i = 0; i < count; i++) {
        const b = this.overlapScratch[i];
        if (!b || b.topY <= bestY || b.topY > curY + 2.2) continue;
        if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
        const ring = resolveBuildingRing(b, this.fallbackRingB);
        if (ring && pointInRing2D(x, z, ring)) {
          bestY = b.topY;
        }
      }
    }

    return bestY;
  }

  private triggerEnemyAttackImpact(
    e: EnemyEntity,
    heroState: HeroPhysicsState,
    distXZ: number,
    dyToHero: number
  ): void {
    if (e.archetype === 'marksman') {
      // Fire dodgeable glowing crimson-orange plasma tracer bolt (36 m/s) from exact rifle muzzle!
      e.rig.root.updateMatrixWorld(true);
      e.rig.muzzlePoint.getWorldPosition(this._v1);
      this._v2.subVectors(e.lockedAimTarget, this._v1);
      const len = this._v2.length();
      if (len > 0.1) {
        this._v2.divideScalar(len);
      } else {
        this._v2.set(Math.sin(e.yaw), 0, Math.cos(e.yaw));
      }
      this.spawnPlasmaBolt(this._v1, this._v2, e.stats.damage);
      this.events.onEnemyBlasterShot?.(this._v1);
      return;
    }

    if (e.archetype === 'heavy') {
      // Ground slam shockwave ring!
      const slamX = e.pos.x + Math.sin(e.yaw) * 0.9;
      const slamZ = e.pos.z + Math.cos(e.yaw) * 0.9;
      this.spawnShockwave(slamX, e.pos.y + 0.08, slamZ, 4.4, 0.48, 0xff6218);
      this._v1.set(slamX, e.pos.y + 0.25, slamZ);
      this.spawnSparkBurst(this._v1, WORLD_UP, 16, 1.0, 0.54, 0.16, 8.5);

      const slamDist = Math.hypot(heroState.position.x - slamX, heroState.position.z - slamZ);
      if (slamDist <= 3.85 && dyToHero > -1.5 && dyToHero < 2.2) {
        this._v2
          .set(heroState.position.x - slamX, 0.35, heroState.position.z - slamZ)
          .normalize();
        this.applyHeroDamage(e.stats.damage, this._v2, heroState, 11.5);
      }
      return;
    }

    // Brawler electric shock-baton melee swing
    if (distXZ <= 2.75 && Math.abs(dyToHero) < 2.2) {
      this._v2
        .set(heroState.position.x - e.pos.x, 0.22, heroState.position.z - e.pos.z)
        .normalize();
      this.applyHeroDamage(e.stats.damage, this._v2, heroState, 7.2);
    }
  }

  private applyHeroDamage(
    damage: number,
    knockDir: THREE.Vector3,
    heroState: HeroPhysicsState,
    knockSpeed: number
  ): void {
    if (this.dodgeIFrameTimer > 0 || this.heroHitInvulnTimer > 0) return;

    this.heroHealth = Math.max(0, this.heroHealth - damage);
    this.timeSinceHeroDamaged = 0;
    this.heroHitInvulnTimer = HERO_HIT_INVULN_S;
    this.zipLunge.active = false;

    // Heroic resilience rebound at 0 HP so players stay swinging in Manhattan smoothly
    if (this.heroHealth <= 0) {
      this.heroHealth = 65;
      this.heroHitInvulnTimer = 1.8;
    }

    const appliedKnock = heroState.state === 'swinging' ? knockSpeed * 0.45 : knockSpeed;
    heroState.velocity.x += knockDir.x * appliedKnock;
    heroState.velocity.z += knockDir.z * appliedKnock;
    if (heroState.grounded) {
      heroState.velocity.y = Math.max(heroState.velocity.y, 2.4);
    }

    this.spawnSparkBurst(this._vHeroChest, knockDir, 10, 1.0, 0.32, 0.28, 7.0);
    this.events.onHeroDamaged?.(damage, knockDir);
  }

  private defeatEnemy(
    e: EnemyEntity,
    dirX: number,
    dirZ: number,
    horizPush: number,
    upLift: number
  ): void {
    if (e.state === 'defeated' || e.state === 'cocooned') return;
    e.hp = 0;
    e.state = 'defeated';
    e.stateTime = 0;
    e.grounded = upLift <= 0.1;
    e.vel.set(dirX * horizPush, upLift, dirZ * horizPush);
    e.rig.laserSight.visible = false;
    e.rig.telegraphRing.visible = false;
    this.enemiesDefeatedTotal++;
    this.events.onEnemyDefeated?.(e.pos, e.archetype);
  }

  private alertEntireSquad(): void {
    this.encounter.engaged = true;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.active && e.state === 'patrol') {
        e.state = 'alert';
        e.stateTime = 0;
      }
    }
  }

  /**
   * Drives rich, organic procedural animation across ALL 12 articulated joints,
   * weapon recoil, laser sight aiming, telegraph halo spin, silk cocoon growth,
   * visor flash, and camera-billboarded world-space damage micro-bars.
   */
  private animateEnemyRig(e: EnemyEntity, dt: number, elapsedSec: number): void {
    const rig = e.rig;
    const st = e.stats;
    const t = elapsedSec + e.animPhase;
    const speedXZ = Math.hypot(e.vel.x, e.vel.z);

    // Advance leg stride phase proportional to actual ground speed
    if (e.grounded && speedXZ > 0.2 && e.state !== 'cocooned' && e.state !== 'defeated') {
      const freq = e.archetype === 'heavy' ? 2.1 : 2.55;
      e.stridePhase += speedXZ * freq * dt;
    }

    // Target joint angles (damped smoothly every frame -> zero rigid snapping!)
    let hipY = st.hipY;
    let hipRx = 0;
    let hipRz = 0;
    let torsoRx = 0;
    let torsoRy = 0;
    let headRx = 0;
    let headRy = 0;

    let lUpRx = 0;
    let lUpRz = 0.08;
    let lForeRx = -0.25;
    let rUpRx = 0;
    let rUpRz = -0.08;
    let rForeRx = -0.25;

    let lThighRx = 0;
    let lShinRx = 0;
    let rThighRx = 0;
    let rShinRx = 0;
    let weaponRx = st.weaponRestPitchX;

    let showLaser = false;
    let showTelegraph = false;
    let visorIntensity = st.baseVisorIntensity;

    const strideAmp = clamp(speedXZ / Math.max(1, st.moveSpeed), 0, 1);
    const sSin = Math.sin(e.stridePhase);
    const sCos = Math.cos(e.stridePhase);

    switch (e.state) {
      case 'patrol': {
        const walk = strideAmp * 0.65;
        hipY = st.hipY + Math.abs(sSin) * 0.035 * walk + Math.sin(t * 2.2) * 0.01;
        torsoRx = 0.05 * walk;
        headRy = Math.sin(t * 1.15) * 0.34;
        lThighRx = -sSin * 0.44 * walk;
        lShinRx = Math.max(0, -sCos) * 0.48 * walk + 0.06;
        rThighRx = sSin * 0.44 * walk;
        rShinRx = Math.max(0, sCos) * 0.48 * walk + 0.06;

        if (e.archetype === 'marksman') {
          rUpRx = -0.45;
          rForeRx = -0.45;
          lUpRx = -0.52;
          lForeRx = -0.55;
          lUpRz = -0.22;
        } else {
          lUpRx = sSin * 0.32 * walk - 0.1;
          rUpRx = -sSin * 0.25 * walk - 0.18;
          rForeRx = -0.38;
        }
        break;
      }

      case 'alert': {
        const run = strideAmp;
        const bob = Math.abs(sSin) * (e.archetype === 'heavy' ? 0.055 : 0.065) * run;
        hipY = st.hipY - (e.archetype === 'marksman' ? 0.06 : 0.03) + bob;
        hipRz = e.archetype === 'heavy' ? sSin * 0.06 * run : 0;
        torsoRx = (e.archetype === 'brawler' ? 0.22 : 0.12) * run + 0.05;

        lThighRx = -sSin * 0.68 * run;
        lShinRx = Math.max(0, -sCos) * 0.78 * run + 0.12;
        rThighRx = sSin * 0.68 * run;
        rShinRx = Math.max(0, sCos) * 0.78 * run + 0.12;

        if (e.archetype === 'marksman') {
          // Tactical shouldered pulse-rifle combat stance
          torsoRy = 0.28;
          headRy = -0.25;
          rUpRx = -0.82;
          rForeRx = -0.32;
          rUpRz = 0.08;
          lUpRx = -0.92;
          lForeRx = -0.45;
          lUpRz = -0.38;
        } else if (e.archetype === 'heavy') {
          lUpRx = sSin * 0.42 * run - 0.32;
          lForeRx = -0.48;
          lUpRz = 0.18;
          rUpRx = -sSin * 0.42 * run - 0.32;
          rForeRx = -0.48;
          rUpRz = -0.18;
        } else {
          // Brawler aggressive shock-baton sprint
          lUpRx = sSin * 0.55 * run - 0.28;
          lForeRx = -0.58;
          rUpRx = -0.62 - sSin * 0.2 * run;
          rForeRx = -0.55;
          rUpRz = -0.14;
        }
        break;
      }

      case 'telegraph': {
        const p = clamp(e.stateTime / st.telegraphDuration, 0, 1);
        showTelegraph = true;
        visorIntensity = 4.2 + 1.8 * (0.5 + 0.5 * Math.sin(elapsedSec * 24.0));

        if (e.archetype === 'marksman') {
          showLaser = true;
          hipY = st.hipY - 0.09;
          torsoRy = 0.32;
          headRy = -0.28;
          torsoRx = 0.08;
          lThighRx = -0.24;
          lShinRx = 0.36;
          rThighRx = 0.18;
          rShinRx = 0.28;
          // Aim pulse rifle crisply at locked target elevation
          const aimDy = e.lockedAimTarget.y - (e.pos.y + st.centerOffsetY);
          const aimDistXZ = Math.max(
            1.0,
            Math.hypot(e.lockedAimTarget.x - e.pos.x, e.lockedAimTarget.z - e.pos.z)
          );
          const aimPitch = clamp(-Math.atan2(aimDy, aimDistXZ), -0.65, 0.65);
          rUpRx = -0.82 + aimPitch * 0.7;
          rForeRx = -0.30 + aimPitch * 0.3;
          lUpRx = -0.96 + aimPitch * 0.7;
          lForeRx = -0.42;
          lUpRz = -0.42;
        } else if (e.archetype === 'heavy') {
          // Iconic Exo-Brute double-arm hydraulic raise!
          hipY = st.hipY - 0.08 * Math.sin(p * Math.PI);
          torsoRx = -0.22 * p;
          lUpRx = lerp(-0.4, -2.55, p);
          rUpRx = lerp(-0.4, -2.55, p);
          lForeRx = -0.35;
          rForeRx = -0.35;
          lUpRz = 0.24;
          rUpRz = -0.24;
          lThighRx = -0.18;
          lShinRx = 0.28;
          rThighRx = 0.14;
          rShinRx = 0.24;
        } else {
          // Brawler overhead shock-baton windup
          hipY = st.hipY - 0.05;
          torsoRy = -0.48 * p;
          torsoRx = -0.12 * p;
          rUpRx = lerp(-0.6, -2.35, p);
          rForeRx = -0.48;
          rUpRz = -0.28;
          lUpRx = -0.68;
          lForeRx = -0.52;
          lThighRx = -0.22;
          lShinRx = 0.3;
          rThighRx = 0.18;
          rShinRx = 0.24;
        }
        break;
      }

      case 'attack': {
        const p = clamp(e.stateTime / st.attackDuration, 0, 1);
        visorIntensity = 3.8;
        if (e.archetype === 'marksman') {
          // Crisp pulse rifle recoil kickback!
          const kick = Math.exp(-p * 7.5);
          torsoRy = 0.30;
          headRy = -0.26;
          rUpRx = -0.82 - kick * 0.24;
          rForeRx = -0.32 - kick * 0.12;
          lUpRx = -0.94 - kick * 0.22;
          lForeRx = -0.44;
          lUpRz = -0.40;
        } else if (e.archetype === 'heavy') {
          // Thunderous double-arm ground slam!
          const slamT = clamp(p / 0.36, 0, 1);
          hipY = st.hipY - 0.24 * Math.sin(slamT * Math.PI * 0.5);
          torsoRx = lerp(-0.22, 0.48, slamT);
          lUpRx = lerp(-2.55, -0.58, slamT);
          rUpRx = lerp(-2.55, -0.58, slamT);
          lForeRx = -0.22;
          rForeRx = -0.22;
          lThighRx = -0.35;
          lShinRx = 0.52;
          rThighRx = -0.12;
          rShinRx = 0.35;
        } else {
          // Diagonal shock-baton cleave!
          const swingT = clamp(p / 0.4, 0, 1);
          torsoRy = lerp(-0.48, 0.62, swingT);
          torsoRx = 0.22;
          rUpRx = lerp(-2.35, -0.42, swingT);
          rForeRx = -0.22;
          rUpRz = lerp(-0.28, 0.32, swingT);
          lUpRx = -0.35;
          lForeRx = -0.65;
          lThighRx = -0.34;
          lShinRx = 0.38;
          rThighRx = 0.28;
          rShinRx = 0.22;
        }
        break;
      }

      case 'stagger': {
        const rec = Math.exp(-e.stateTime * 3.8);
        hipY = st.hipY - 0.08 * rec;
        torsoRx = -0.42 * rec;
        headRx = -0.35 * rec;
        lUpRx = -0.5 * rec;
        lUpRz = 0.68 * rec;
        lForeRx = -0.4;
        rUpRx = -0.45 * rec;
        rUpRz = -0.68 * rec;
        rForeRx = -0.4;
        lThighRx = -0.18 * rec;
        lShinRx = 0.32 * rec;
        rThighRx = 0.16 * rec;
        rShinRx = 0.26 * rec;
        break;
      }

      case 'launched': {
        // Dynamic mid-air juggle tumble & flail!
        const flail = Math.sin(elapsedSec * 16.0 + e.animPhase);
        hipRx = clamp(-0.55 - e.vel.y * 0.06, -1.2, 0.35);
        hipRz = flail * 0.24;
        torsoRx = -0.25;
        lUpRx = -1.6 + flail * 0.65;
        lUpRz = 0.55;
        lForeRx = -0.35;
        rUpRx = -1.5 - flail * 0.65;
        rUpRz = -0.55;
        rForeRx = -0.35;
        lThighRx = -0.45 + flail * 0.45;
        lShinRx = 0.72;
        rThighRx = -0.35 - flail * 0.45;
        rShinRx = 0.62;
        break;
      }

      case 'webbed': {
        // Struggling against sticky spider-silk restraints
        const struggle = Math.sin(elapsedSec * 13.5 + e.animPhase);
        torsoRy = struggle * 0.14;
        headRy = -struggle * 0.22;
        lUpRx = -0.22;
        lUpRz = -0.12 + struggle * 0.06;
        lForeRx = -0.45;
        rUpRx = -0.22;
        rUpRz = 0.12 - struggle * 0.06;
        rForeRx = -0.45;
        break;
      }

      case 'cocooned': {
        visorIntensity = 0.08;
        lUpRx = -0.18;
        lUpRz = -0.16;
        lForeRx = -0.32;
        rUpRx = -0.18;
        rUpRz = 0.16;
        rForeRx = -0.32;
        if (!e.wallSplatted) {
          // Rest cleanly on its side wrapped in braided silk on street/rooftop!
          const settle = clamp(e.stateTime * 3.8, 0, 1);
          hipY = lerp(st.hipY, 0.30, settle);
          hipRz = lerp(0, e.fallSideSign * 1.48, settle);
        }
        break;
      }

      case 'defeated': {
        visorIntensity = 0.05;
        const settle = clamp(e.stateTime * 4.2, 0, 1);
        hipY = lerp(st.hipY, 0.24, settle);
        hipRx = lerp(-0.35, -1.48, settle);
        hipRz = e.fallSideSign * 0.22 * settle;
        lUpRx = -0.35 * settle;
        lUpRz = 0.72 * settle;
        lForeRx = -0.38;
        rUpRx = -0.28 * settle;
        rUpRz = -0.68 * settle;
        rForeRx = -0.32;
        lThighRx = -0.12 * settle;
        lShinRx = 0.28 * settle;
        rThighRx = 0.14 * settle;
        rShinRx = 0.18 * settle;
        break;
      }
    }

    // Smoothly damp all articulated joint transforms
    const blend = 16.0;
    const shakeOffX =
      e.hitShakeTimer > 0 ? Math.sin(elapsedSec * 90.0) * 0.06 * e.hitShakeDirX : 0;
    const shakeOffZ =
      e.hitShakeTimer > 0 ? Math.sin(elapsedSec * 90.0) * 0.06 * e.hitShakeDirZ : 0;

    rig.hips.position.set(
      shakeOffX,
      damp(rig.hips.position.y, hipY, blend, dt),
      shakeOffZ
    );
    rig.hips.rotation.x = damp(rig.hips.rotation.x, hipRx, blend, dt);
    rig.hips.rotation.z = damp(rig.hips.rotation.z, hipRz, blend, dt);

    rig.torso.rotation.x = damp(rig.torso.rotation.x, torsoRx, blend, dt);
    rig.torso.rotation.y = damp(rig.torso.rotation.y, torsoRy, blend, dt);

    rig.head.rotation.x = damp(rig.head.rotation.x, headRx, blend, dt);
    rig.head.rotation.y = damp(rig.head.rotation.y, headRy, blend, dt);

    rig.leftUpperArm.rotation.x = damp(rig.leftUpperArm.rotation.x, lUpRx, blend, dt);
    rig.leftUpperArm.rotation.z = damp(rig.leftUpperArm.rotation.z, lUpRz, blend, dt);
    rig.leftForearm.rotation.x = damp(rig.leftForearm.rotation.x, lForeRx, blend, dt);

    rig.rightUpperArm.rotation.x = damp(rig.rightUpperArm.rotation.x, rUpRx, blend, dt);
    rig.rightUpperArm.rotation.z = damp(rig.rightUpperArm.rotation.z, rUpRz, blend, dt);
    rig.rightForearm.rotation.x = damp(rig.rightForearm.rotation.x, rForeRx, blend, dt);

    rig.leftThigh.rotation.x = damp(rig.leftThigh.rotation.x, lThighRx, blend, dt);
    rig.leftShin.rotation.x = damp(rig.leftShin.rotation.x, lShinRx, blend, dt);

    rig.rightThigh.rotation.x = damp(rig.rightThigh.rotation.x, rThighRx, blend, dt);
    rig.rightShin.rotation.x = damp(rig.rightShin.rotation.x, rShinRx, blend, dt);
    rig.weaponGroup.rotation.x = weaponRx;

    // Progressive 3D sculpted criss-cross braided-silk Web-Cocoon reveal
    // (Always hugs full anatomical torso-to-thighs silhouette — never squashes into a belly sphere!)
    if (e.webbed >= 0.24 || e.state === 'cocooned') {
      rig.webCocoon.visible = true;
      const frac = e.state === 'cocooned' ? 1.0 : clamp((e.webbed - 0.24) / 0.76, 0.0, 1.0);
      const xzScale = 0.86 + frac * 0.16;
      const yScale = 0.88 + frac * 0.14;
      rig.webCocoon.scale.set(xzScale, yScale, xzScale);
    } else {
      rig.webCocoon.visible = false;
    }

    // Overhead diegetic crimson telegraph halo
    rig.telegraphRing.visible = showTelegraph;
    if (showTelegraph) {
      const p = clamp(e.stateTime / st.telegraphDuration, 0, 1);
      const pulse = 0.85 + 0.35 * Math.sin(elapsedSec * 22.0) + p * 0.35;
      rig.telegraphRing.scale.set(pulse, 1, pulse);
      rig.telegraphRing.rotation.y = elapsedSec * 5.2;
    }

    // Exact 3D red marksman targeting laser sight (locked to muzzle -> Spider-Man chest, wall-clamped!)
    rig.laserSight.visible = showLaser;
    if (showLaser) {
      rig.root.updateMatrixWorld(true);
      rig.muzzlePoint.getWorldPosition(this._v1);
      rig.muzzlePoint.getWorldQuaternion(this._q1);

      this._v2.subVectors(e.lockedAimTarget, this._v1);
      const targetDist = Math.max(0.25, this._v2.length());
      this._v2.divideScalar(targetDist);

      const wallHit = this.streamer.raycastWorld(this._v1, this._v2, targetDist);
      const beamLen = wallHit ? Math.max(0.25, wallHit.distance) : targetDist;

      // Convert world laser direction into muzzlePoint local space (zero drift!)
      this._q1.invert();
      this._v2.applyQuaternion(this._q1).normalize();
      if (this._v2.z < -0.9999) {
        rig.laserSight.quaternion.set(0, 1, 0, 0);
      } else {
        rig.laserSight.quaternion.setFromUnitVectors(UNIT_Z, this._v2);
      }
      rig.laserSight.scale.set(1, 1, beamLen);
    }

    // Visor emissive flash on hit / telegraph / KO
    if (e.hitFlashTimer > 0) {
      rig.visorMaterial.emissive.copy(
        e.webbed > 0.2 && e.state === 'webbed' ? this._colorWebFlash : this._colorWhiteFlash
      );
      rig.visorMaterial.emissiveIntensity = 5.5;
    } else {
      rig.visorMaterial.emissive.copy(e.baseVisorColor);
      rig.visorMaterial.emissiveIntensity = visorIntensity;
    }

    // Ultra-minimal diegetic world-space health & web micro-bars (ONLY visible while damaged or webbed!)
    const showBars =
      e.state !== 'cocooned' &&
      e.state !== 'defeated' &&
      (e.hp < e.maxHp - 0.5 || e.webbed > 0.02);
    rig.healthBarBg.visible = showBars;
    if (showBars) {
      rig.healthBarFill.scale.x = Math.max(0.0001, clamp(e.hp / e.maxHp, 0, 1));
      rig.webBarFill.scale.x = Math.max(0.0001, clamp(e.webbed, 0, 1));
      // Billboard cleanly toward active camera (zero allocs)
      this._qInvRoot.setFromAxisAngle(WORLD_UP, -e.yaw);
      rig.healthBarBg.quaternion.multiplyQuaternions(this._qInvRoot, this._qCam);
    }
  }

  // ==========================================================================
  // 4. Impact Web-Shots, Enemy Plasma Bolts, Shockwaves & Instanced Sparks
  // ==========================================================================

  private updateImpactWebs(dt: number, elapsedSec: number): void {
    for (let i = 0; i < this.impactWebs.length; i++) {
      const p = this.impactWebs[i];
      if (!p.active) continue;

      p.prevPos.copy(p.pos);

      // Gentle mid-flight homing toward locked enemy (keeps fast VR shots feeling super rewarding!)
      if (p.targetEnemyId !== -1) {
        const te = this.getEnemyById(p.targetEnemyId);
        if (te && te.active && te.state !== 'cocooned' && te.state !== 'defeated') {
          this._v1.set(te.pos.x, te.pos.y + te.stats.centerOffsetY, te.pos.z);
          this._v2.subVectors(this._v1, p.pos);
          const d = this._v2.length();
          if (d > 0.25) {
            this._v2.multiplyScalar(WEB_SHOT_SPEED_MPS / d);
            p.vel.lerp(this._v2, clamp(dt * 9.0, 0, 1));
          }
        }
      }

      const stepX = p.vel.x * dt;
      const stepY = p.vel.y * dt;
      const stepZ = p.vel.z * dt;
      const stepLen = Math.hypot(stepX, stepY, stepZ);
      p.pos.x += stepX;
      p.pos.y += stepY;
      p.pos.z += stepZ;
      p.distanceTraveled += stepLen;

      // 1. Check enemy capsule hits along swept segment prevPos -> pos
      let hitEnemy: EnemyEntity | null = null;
      for (let j = 0; j < this.enemies.length; j++) {
        const e = this.enemies[j];
        if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;
        const hitR = e.stats.bodyRadius + 0.44;
        const dSq = segmentToVerticalCapsuleDistSq(
          p.prevPos.x,
          p.prevPos.y,
          p.prevPos.z,
          p.pos.x,
          p.pos.y,
          p.pos.z,
          e.pos.x,
          e.pos.y + 0.15,
          e.pos.y + e.stats.headTopY,
          e.pos.z,
          this._v1
        );
        if (dSq <= hitR * hitR) {
          hitEnemy = e;
          break;
        }
      }

      if (hitEnemy) {
        p.active = false;
        p.mesh.visible = false;
        this.applyImpactWebToEnemy(hitEnemy, p, this._v1, elapsedSec);
        continue;
      }

      // 2. Check Manhattan building / ground world raycast
      if (stepLen > 1e-4) {
        this._v2.set(stepX / stepLen, stepY / stepLen, stepZ / stepLen);
        const worldHit = this.streamer.raycastWorld(p.prevPos, this._v2, stepLen + 0.15);
        if (worldHit) {
          p.active = false;
          p.mesh.visible = false;
          this.spawnSparkBurst(worldHit.point, worldHit.normal, 7, 0.88, 0.96, 1.0, 5.2);
          this.events.onWebShotHit?.(worldHit.point, worldHit.normal, false);
          continue;
        }
      }

      if (p.distanceTraveled >= WEB_SHOT_MAX_RANGE_M) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }

      p.mesh.position.copy(p.pos);
      if (stepLen > 1e-4) {
        this._v2.set(stepX / stepLen, stepY / stepLen, stepZ / stepLen);
        if (this._v2.z < -0.9999) {
          p.mesh.quaternion.set(0, 1, 0, 0);
        } else {
          p.mesh.quaternion.setFromUnitVectors(UNIT_Z, this._v2);
        }
      }
    }
  }

  private applyImpactWebToEnemy(
    e: EnemyEntity,
    proj: ImpactWebProjectile,
    hitPos: THREE.Vector3,
    elapsedSec: number
  ): void {
    this.alertEntireSquad();
    this.webShotsHit++;

    const wasStaggered = e.state === 'stagger' || e.state === 'launched';
    e.webbed = clamp(e.webbed + e.stats.webGainPerShot, 0, 1);
    e.hp = Math.max(1, e.hp - (e.archetype === 'heavy' ? 12 : 10));
    e.hitFlashTimer = 0.14;

    // Record for VR Web-Yank window!
    e.lastWebbedSide = proj.side;
    e.lastWebbedTime = elapsedSec;
    e.yankConsumed = false;

    this._v3.copy(proj.vel).negate().normalize();

    // Cocoon & neutralize if webbed >= 1.0 OR hit while staggered/airborne with webbed >= 0.6!
    const shouldCocoon = e.webbed >= 0.999 || (wasStaggered && e.webbed >= 0.6);

    if (shouldCocoon) {
      e.webbed = 1.0;
      e.hp = 0;
      e.state = 'cocooned';
      e.stateTime = 0;
      e.rig.laserSight.visible = false;
      e.rig.telegraphRing.visible = false;
      e.vel.x *= 0.25;
      e.vel.z *= 0.25;
      this.enemiesDefeatedTotal++;
      this.spawnSparkBurst(hitPos, this._v3, 16, 0.9, 0.97, 1.0, 7.2);
      this.events.onWebShotHit?.(hitPos, this._v3, true);
      this.events.onEnemyDefeated?.(e.pos, e.archetype);
    } else {
      // Interrupt telegraph & stagger briefly (opens Exo-Brute armor!)
      const interruptible =
        e.archetype !== 'heavy' || e.state !== 'attack';
      if (interruptible) {
        e.state = e.webbed >= 0.45 ? 'webbed' : 'stagger';
        e.stateTime = 0;
        e.staggerDuration = 0.42;
        e.rig.laserSight.visible = false;
        e.rig.telegraphRing.visible = false;
      }
      e.vel.x += proj.vel.x * 0.045;
      e.vel.z += proj.vel.z * 0.045;
      this.spawnSparkBurst(hitPos, this._v3, 9, 0.88, 0.96, 1.0, 5.8);
      this.events.onWebShotHit?.(hitPos, this._v3, false);
    }
  }

  private spawnPlasmaBolt(origin: THREE.Vector3, dir: THREE.Vector3, damage: number): void {
    let slot: PlasmaBoltProjectile | null = null;
    for (let i = 0; i < this.plasmaBolts.length; i++) {
      if (!this.plasmaBolts[i].active) {
        slot = this.plasmaBolts[i];
        break;
      }
    }
    if (!slot) slot = this.plasmaBolts[0];

    slot.active = true;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(dir).multiplyScalar(PLASMA_BOLT_SPEED_MPS);
    slot.age = 0;
    slot.damage = damage;

    slot.mesh.position.copy(origin);
    if (dir.z < -0.9999) {
      slot.mesh.quaternion.set(0, 1, 0, 0);
    } else {
      slot.mesh.quaternion.setFromUnitVectors(UNIT_Z, dir);
    }
    slot.mesh.visible = true;
  }

  private updatePlasmaBolts(
    dt: number,
    heroState: HeroPhysicsState,
    cameraMode: CameraMode
  ): void {
    const heroCapY0 = heroState.position.y + 0.25;
    const heroCapY1 =
      cameraMode === 'vr'
        ? Math.max(heroCapY0 + 0.7, this._vCamPos.y + 0.08)
        : heroState.position.y + 1.72;
    const heroHitR = cameraMode === 'vr' ? 0.48 : 0.56;
    const heroHitRSq = heroHitR * heroHitR;

    for (let i = 0; i < this.plasmaBolts.length; i++) {
      const b = this.plasmaBolts[i];
      if (!b.active) continue;

      b.age += dt;
      if (b.age >= PLASMA_BOLT_MAX_LIFE_S) {
        b.active = false;
        b.mesh.visible = false;
        continue;
      }

      b.prevPos.copy(b.pos);
      const stepX = b.vel.x * dt;
      const stepY = b.vel.y * dt;
      const stepZ = b.vel.z * dt;
      const stepLen = Math.hypot(stepX, stepY, stepZ);
      b.pos.x += stepX;
      b.pos.y += stepY;
      b.pos.z += stepZ;

      // 1. Check dodgeable hit against Spider-Man's body capsule (VR duck lowers heroCapY1!)
      const dSq = segmentToVerticalCapsuleDistSq(
        b.prevPos.x,
        b.prevPos.y,
        b.prevPos.z,
        b.pos.x,
        b.pos.y,
        b.pos.z,
        heroState.position.x,
        heroCapY0,
        heroCapY1,
        heroState.position.z,
        this._v1
      );
      if (dSq <= heroHitRSq) {
        b.active = false;
        b.mesh.visible = false;
        if (this.dodgeIFrameTimer <= 0) {
          this._v2.copy(b.vel).normalize();
          this.applyHeroDamage(b.damage, this._v2, heroState, 6.2);
        }
        continue;
      }

      // 2. Check Manhattan buildings & street terrain collision
      if (stepLen > 1e-4) {
        this._v2.set(stepX / stepLen, stepY / stepLen, stepZ / stepLen);
        const worldHit = this.streamer.raycastWorld(b.prevPos, this._v2, stepLen + 0.15);
        if (worldHit) {
          b.active = false;
          b.mesh.visible = false;
          this.spawnSparkBurst(worldHit.point, worldHit.normal, 8, 1.0, 0.35, 0.22, 6.5);
          continue;
        }
      }

      b.mesh.position.copy(b.pos);
    }
  }

  private spawnShockwave(
    x: number,
    y: number,
    z: number,
    maxRadius: number,
    duration: number,
    colorHex: number
  ): void {
    let slot: ShockwaveRingSlot | null = null;
    for (let i = 0; i < this.shockwaves.length; i++) {
      if (!this.shockwaves[i].active) {
        slot = this.shockwaves[i];
        break;
      }
    }
    if (!slot) slot = this.shockwaves[0];

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.maxRadius = maxRadius;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.set(0.35, 1, 0.35);
    slot.material.uniforms.uProgress.value = 0;
    (slot.material.uniforms.uColor.value as THREE.Color).setHex(colorHex);
    slot.mesh.visible = true;
  }

  private updateShockwaves(dt: number): void {
    for (let i = 0; i < this.shockwaves.length; i++) {
      const sw = this.shockwaves[i];
      if (!sw.active) continue;
      sw.age += dt;
      const p = sw.age / sw.duration;
      if (p >= 1.0) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const easeOut = 1.0 - (1.0 - p) * (1.0 - p);
      const rad = lerp(0.35, sw.maxRadius, easeOut);
      sw.mesh.scale.set(rad, 1, rad);
      sw.material.uniforms.uProgress.value = p;
    }
  }

  private spawnSparkBurst(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    count: number,
    r: number,
    g: number,
    b: number,
    speed: number
  ): void {
    for (let k = 0; k < count; k++) {
      const slot = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARK_INSTANCES;

      slot.active = true;
      slot.age = 0;
      slot.maxAge = 0.18 + this.rand() * 0.22;
      slot.pos.copy(pos);

      const theta = this.rand() * TWO_PI;
      const spread = 0.35 + this.rand() * 0.85;
      const spd = speed * (0.45 + this.rand() * 0.75);
      slot.vel.set(
        (normal.x * 0.75 + Math.cos(theta) * spread) * spd,
        (Math.abs(normal.y) * 0.65 + 0.35 + this.rand() * 0.7) * spd,
        (normal.z * 0.75 + Math.sin(theta) * spread) * spd
      );
      slot.scale = 0.75 + this.rand() * 0.9;
      slot.r = r;
      slot.g = g;
      slot.b = b;
    }
  }

  private updateSparks(dt: number): void {
    let activeInstances = 0;

    for (let i = 0; i < MAX_SPARK_INSTANCES; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;

      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        continue;
      }

      s.vel.y -= 14.0 * dt;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;
      s.pos.z += s.vel.z * dt;

      const lifeT = 1.0 - s.age / s.maxAge;
      const vLen = s.vel.length();
      if (vLen > 0.05) {
        this._v1.copy(s.vel).divideScalar(vLen);
      } else {
        this._v1.copy(WORLD_UP);
      }
      if (this._v1.z < -0.9999) {
        this._q1.set(0, 1, 0, 0);
      } else {
        this._q1.setFromUnitVectors(UNIT_Z, this._v1);
      }

      const stretch = s.scale * lifeT * clamp(0.6 + vLen * 0.12, 0.5, 2.4);
      const thick = s.scale * lifeT;
      this._scaleScratch.set(thick, thick, stretch);
      this._m1.compose(s.pos, this._q1, this._scaleScratch);

      this.sparkInstanced.setMatrixAt(activeInstances, this._m1);
      this._colorScratch.setRGB(s.r * lifeT, s.g * lifeT, s.b * lifeT);
      this.sparkInstanced.setColorAt(activeInstances, this._colorScratch);
      activeInstances++;
    }

    this.sparkInstanced.count = activeInstances;
    this.sparkInstanced.visible = activeInstances > 0;
    if (activeInstances > 0) {
      this.sparkInstanced.instanceMatrix.needsUpdate = true;
      if (this.sparkInstanced.instanceColor) {
        this.sparkInstanced.instanceColor.needsUpdate = true;
      }
    }
  }

  // ==========================================================================
  // 5. Spider-Sense Threat Scanner & Crime Objective Updater
  // ==========================================================================

  private updateSpiderSense(
    dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState,
    camera: THREE.Camera,
    cameraMode: CameraMode
  ): void {
    let maxUrgency = 0;
    let threatX = 0;
    let threatY = 0;
    let threatZ = 0;
    let hasThreat = false;

    const hx = heroState.position.x;
    const hy = heroState.position.y + 1.15;
    const hz = heroState.position.z;

    // 1. Scan telegraphing & attacking enemies
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active) continue;
      if (e.state !== 'telegraph' && e.state !== 'attack') continue;

      const dx = e.pos.x - hx;
      const dy = e.pos.y + e.stats.centerOffsetY - hy;
      const dz = e.pos.z - hz;
      const dist = Math.hypot(dx, dy, dz);

      if (e.archetype !== 'marksman' && dist > 11.5) continue;
      if (e.archetype === 'marksman' && dist > 58.0) continue;

      let urgency: number;
      if (e.state === 'telegraph') {
        const prog = clamp(e.stateTime / e.stats.telegraphDuration, 0, 1);
        urgency = 0.36 + prog * 0.64;
      } else {
        urgency = e.attackDidTrigger ? 0.3 : 1.0;
      }

      if (urgency > maxUrgency) {
        maxUrgency = urgency;
        const inv = 1 / Math.max(0.01, dist);
        threatX = dx * inv;
        threatY = dy * inv;
        threatZ = dz * inv;
        hasThreat = true;
      }
    }

    // 2. Scan incoming enemy plasma bolts within 14m heading toward Spider-Man!
    const senseSq = PLASMA_SENSE_RANGE_M * PLASMA_SENSE_RANGE_M;
    for (let i = 0; i < this.plasmaBolts.length; i++) {
      const b = this.plasmaBolts[i];
      if (!b.active) continue;

      const dx = b.pos.x - hx;
      const dy = b.pos.y - hy;
      const dz = b.pos.z - hz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > senseSq || dSq < 0.01) continue;

      const dist = Math.sqrt(dSq);
      const vLen = b.vel.length();
      if (vLen < 1.0) continue;

      // Dot between bolt velocity and vector from bolt -> hero
      const approach = (-dx * b.vel.x - dy * b.vel.y - dz * b.vel.z) / (dist * vLen);
      if (approach < 0.45) continue;

      const urgency = clamp(0.45 + (1.0 - dist / PLASMA_SENSE_RANGE_M) * 0.55, 0.45, 1.0);
      if (urgency > maxUrgency) {
        maxUrgency = urgency;
        threatX = dx / dist;
        threatY = dy / dist;
        threatZ = dz / dist;
        hasThreat = true;
      }
    }

    this.spiderSenseUrgency = maxUrgency;

    if (hasThreat) {
      this.spiderSenseThreatDir.set(threatX, threatY, threatZ);
      if (maxUrgency >= 0.36 && this.spiderSenseSfxCooldown <= 0) {
        this.spiderSenseSfxCooldown = SPIDER_SENSE_SFX_COOLDOWN_S;
        this.events.onSpiderSense?.(this.spiderSenseThreatDir, maxUrgency);
      }
    }

    // Smooth visual intensity ramp
    const rampRate = maxUrgency > this.spiderSenseVisualIntensity ? 22.0 : 7.5;
    this.spiderSenseVisualIntensity = damp(this.spiderSenseVisualIntensity, maxUrgency, rampRate, dt);

    // Project 3D threat direction into camera view plane angle (0 = ahead/top, +PI/2 = right)
    const rightDot =
      this.spiderSenseThreatDir.x * this._vCamRight.x +
      this.spiderSenseThreatDir.y * this._vCamRight.y +
      this.spiderSenseThreatDir.z * this._vCamRight.z;
    const fwdDot =
      this.spiderSenseThreatDir.x * this._vCamFwd.x +
      this.spiderSenseThreatDir.y * this._vCamFwd.y +
      this.spiderSenseThreatDir.z * this._vCamFwd.z;
    const threatAngleRad = Math.atan2(rightDot, fwdDot);

    this.spiderSense.update(
      elapsedSec,
      this.spiderSenseVisualIntensity,
      threatAngleRad,
      cameraMode,
      this._vHeroHead,
      camera
    );
  }

  private updateCrimeObjective(
    dt: number,
    elapsedSec: number,
    heroState: HeroPhysicsState,
    aliveCount: number
  ): void {
    if (!this.encounter.active) return;

    const targetAlert = this.encounter.cleared
      ? 0.0
      : this.encounter.engaged && aliveCount > 0
        ? 1.35
        : 0.95;
    this.encounter.alertLevel = damp(this.encounter.alertLevel, targetAlert, 4.5, dt);

    const playerDist = this.encounter.center.distanceTo(heroState.position);
    const obj = this.encounter.kind === 'rooftop' ? this.rooftopObjective : this.streetObjective;
    obj.update(elapsedSec, this.encounter.alertLevel, playerDist);
  }

  private refreshRadarEnemies(): void {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;
      const slot = this.radarEnemiesPool[count];
      slot.x = e.pos.x;
      slot.z = e.pos.z;
      slot.archetype = e.archetype;
      slot.telegraphing = e.state === 'telegraph' || e.state === 'attack';
      this.radarEnemiesOut[count] = slot;
      count++;
    }
    this.radarEnemiesOut.length = count;
  }

  // ==========================================================================
  // 6. Targeting, LOS & Pool Lookup Helpers (Zero Allocations)
  // ==========================================================================

  private getEnemyById(id: number): EnemyEntity | null {
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].id === id) return this.enemies[i];
    }
    return null;
  }

  private hasEnemyWithin(pos: THREE.Vector3, maxDist: number): boolean {
    const maxSq = maxDist * maxDist;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;
      const dx = e.pos.x - pos.x;
      const dy = e.pos.y - pos.y;
      const dz = e.pos.z - pos.z;
      if (Math.abs(dy) > 3.2) continue;
      if (dx * dx + dz * dz <= maxSq) return true;
    }
    return false;
  }

  private findDesktopMeleeTarget(heroPos: THREE.Vector3): EnemyEntity | null {
    let best: EnemyEntity | null = null;
    let bestScore = -Infinity;
    const maxSq = DESKTOP_MELEE_TARGET_MAX_M * DESKTOP_MELEE_TARGET_MAX_M;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;

      const dx = e.pos.x - heroPos.x;
      const dy = e.pos.y + e.stats.centerOffsetY - (heroPos.y + 1.15);
      const dz = e.pos.z - heroPos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > maxSq) continue;

      const dist = Math.sqrt(Math.max(1e-6, dSq));
      const dot = (dx * this._vCamFwd.x + dy * this._vCamFwd.y + dz * this._vCamFwd.z) / dist;

      // Require forward bias beyond immediate close-brawl 3.6m radius
      if (dist > 3.6 && dot < 0.25) continue;

      const proximityScore = 1.0 - dist / DESKTOP_MELEE_TARGET_MAX_M;
      const telegraphBonus = e.state === 'telegraph' ? 0.3 : 0;
      const score = dot * 1.35 + proximityScore * 1.45 + telegraphBonus;
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }

    return best;
  }

  private findAimAssistedEnemy(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    minCosAngle: number,
    closeGraceRadius: number,
    outPos: THREE.Vector3
  ): EnemyEntity | null {
    const dirLen = dir.length();
    if (dirLen < 1e-6 || maxDist <= 0.5) return null;
    const dxNorm = dir.x / dirLen;
    const dyNorm = dir.y / dirLen;
    const dzNorm = dir.z / dirLen;

    const maxSq = maxDist * maxDist;
    const graceSq = closeGraceRadius * closeGraceRadius;

    let best: EnemyEntity | null = null;
    let bestScore = -Infinity;
    let bestTx = 0;
    let bestTy = 0;
    let bestTz = 0;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.active || e.state === 'cocooned' || e.state === 'defeated') continue;

      const tx = e.pos.x;
      const ty = e.pos.y + e.stats.centerOffsetY;
      const tz = e.pos.z;

      const vx = tx - origin.x;
      const vy = ty - origin.y;
      const vz = tz - origin.z;
      const dSq = vx * vx + vy * vy + vz * vz;
      if (dSq < 0.16 || dSq > maxSq) continue;

      const dist = Math.sqrt(dSq);
      const along = vx * dxNorm + vy * dyNorm + vz * dzNorm;
      if (along <= 0) continue;

      const cosAng = along / dist;
      const perpSq = Math.max(0, dSq - along * along);
      if (cosAng < minCosAngle && perpSq > graceSq) continue;

      // Verify enemy isn't hidden behind a Manhattan skyscraper wall
      this._v4.set(vx / dist, vy / dist, vz / dist);
      const occ = this.streamer.raycastWorld(origin, this._v4, dist - 0.6);
      if (occ && occ.distance < dist - 0.85) continue;

      const score = cosAng * 2.5 - (dist / maxDist) * 0.55 + (e.state === 'telegraph' ? 0.25 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
        bestTx = tx;
        bestTy = ty;
        bestTz = tz;
      }
    }

    if (!best) return null;
    outPos.set(bestTx, bestTy, bestTz);
    return best;
  }

  private hasLineOfSightToHero(e: EnemyEntity): boolean {
    this._v4.set(e.pos.x, e.pos.y + e.stats.headOffsetY - 0.15, e.pos.z);
    this._v5.subVectors(this._vHeroChest, this._v4);
    const dist = this._v5.length();
    if (dist < 0.5) return true;
    this._v5.divideScalar(dist);
    const hit = this.streamer.raycastWorld(this._v4, this._v5, dist - 0.4);
    return hit === null;
  }
}
