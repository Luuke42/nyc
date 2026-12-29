import * as THREE from 'three';
import type {
  BuildingCollider,
  HandSide,
  HeroPhysicsState,
  InputSnapshot,
  PointLaunchTarget,
  SpatialWorldQuery,
  TraversalState,
  WebLineState,
} from '../types';
import { MANHATTAN_GRID_ANGLE_RAD } from '../world/worldCoords';
import type { WebAnchorCandidate, WebAnchorFinder } from './webAnchorFinder';

// ---------------------------------------------------------------------------
// Public Event Contract
// ---------------------------------------------------------------------------

export interface PhysicsEvents {
  onWebShoot?: (side: HandSide, anchor: THREE.Vector3, normal: THREE.Vector3) => void;
  onWebRelease?: (side: HandSide, launchBoost: number) => void;
  onLand?: (pos: THREE.Vector3, impactSpeed: number) => void;
  onWebZip?: (dir: THREE.Vector3) => void;
  onPointLaunch?: (target: THREE.Vector3) => void;
  onFootstep?: (pos: THREE.Vector3, isWall: boolean) => void;
  onWallAttach?: (pos: THREE.Vector3, normal: THREE.Vector3, speed: number) => void;
  onWallVault?: (pos: THREE.Vector3, normal: THREE.Vector3) => void;
  onWallKick?: (pos: THREE.Vector3, normal: THREE.Vector3) => void;
}

// ---------------------------------------------------------------------------
// 120Hz Insomniac Traversal & Pendulum Constants
// ---------------------------------------------------------------------------

const FIXED_DT = 1 / 120;
const MAX_SUBSTEPS = 6;
const MAX_FRAME_DT = FIXED_DT * MAX_SUBSTEPS; // 0.05s cap

const TWO_PI = Math.PI * 2;

// Heroic gravity tuned for exhilarating Manhattan pendulum momentum (~2.7g real)
const GRAVITY = 26.5;
const DIVE_GRAVITY_MULT = 2.15;
const DIVE_MAX_SPEED = 78.0;
const SWING_PUMP_MIN_TARGET = 24.0;
const SWING_PUMP_MAX_SPEED = 58.0;
const SWING_SLINGSHOT_MAX_SPEED = 74.0;

// Character capsule dimensions (position = feet world coordinates)
const HERO_RADIUS = 0.38;
const HERO_HEIGHT = 1.82;
const HERO_WALL_STANDOFF = HERO_RADIUS + 0.22;

// Web line dynamics
const WEB_SHOOT_DURATION = 0.075; // 0 -> 1 whip-out in 75ms
const WEB_CATCH_PROGRESS = 0.42; // constraint engages seamlessly as strand snaps taut
const MIN_ROPE_LENGTH = 5.0;
const MAX_ROPE_LENGTH = 156.0;
const MAX_TARGET_REEL_SPEED = 18.0; // smooth reel toward targetRopeLength (<= 18 m/s)
const MAX_SKIM_REEL_SPEED = 22.0; // smooth bounded street-skim reel speed (m/s)
const MAX_CONSTRAINT_CORR_SPEED = 105.0; // clamps single-substep constraint correction (~0.875m at 120Hz)
const STREET_SKIM_THRESHOLD_AGL = 9.0;
const STREET_SKIM_TARGET_AGL = 2.65;
const SWING_RETRY_INTERVAL = 0.075;

// Abilities
const MAX_ZIP_CHARGES = 2;
const WEB_ZIP_SPEED = 34.0;
const WEB_ZIP_DURATION = 0.27;

const POINT_LAUNCH_MIN_SPEED = 42.0;
const POINT_LAUNCH_MAX_SPEED = 58.0;
const POINT_LAUNCH_JUMP_SPEED = 44.0;
const POINT_LAUNCH_JUMP_WINDOW_DIST = 9.5;
const POINT_LAUNCH_ARRIVE_DIST = 1.25;
const POINT_LAUNCH_TIMEOUT = 2.65;

// Wall-run & parkour
const WALL_RUN_VERT_SPEED = 20.0;
const WALL_RUN_HORIZ_SPEED = 18.5;
const WALL_RUN_CARRY_MIN = 17.5;
const WALL_RUN_CARRY_SWING_MAX = 25.0;
const WALL_RUN_CARRY_MAX = 26.5;
const WALL_CORNER_WRAP_DURATION = 0.22;
const WALL_CRAWL_SPEED = 6.2;
const WALL_PROBE_EXTRA = 0.72;
const WALL_REATTACH_COOLDOWN = 0.22;

// Web-Wings glide & Manhattan avenue wind tunnels
const GLIDE_CRUISE_SPEED = 34.0;
const GLIDE_MIN_SPEED = 18.0;
const GLIDE_MAX_SPEED = 52.0;
const GLIDE_BANK_TURN_RATE = 1.68;
const AVE_DIR_X = Math.sin(MANHATTAN_GRID_ANGLE_RAD);
const AVE_DIR_Z = -Math.cos(MANHATTAN_GRID_ANGLE_RAD);

// Ground movement & charge jump
const GROUND_WALK_SPEED = 7.4;
const GROUND_RUN_SPEED = 10.2;
const GROUND_SPRINT_SPEED = 12.6;
const GROUND_ACCEL = 72.0;
const GROUND_DECEL = 58.0;
const TAP_JUMP_VELOCITY = 15.2;
const CHARGE_JUMP_HEIGHT_M = 23.2; // Compensates for quadratic air drag -> exact ~22.0m peak height!
const CHARGE_JUMP_MAX_VELOCITY = Math.sqrt(2 * GRAVITY * CHARGE_JUMP_HEIGHT_M);
const CHARGE_JUMP_TIME = 0.82;
const LANDING_ROLL_DURATION = 0.42;
const LANDING_ROLL_IMPACT_MIN = 17.5;

// Footstep cadence (meters per stride)
const GROUND_STRIDE_DIST = 2.15;
const WALL_STRIDE_DIST = 1.68;

// ---------------------------------------------------------------------------
// Zero-Allocation Math & 2D Polygon Geometry Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngle(a: number): number {
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  else if (r < -Math.PI) r += TWO_PI;
  return r;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const delta = wrapAngle(target - current);
  return wrapAngle(current + delta * (1 - Math.exp(-lambda * dt)));
}

/**
 * Ray-casting point-in-polygon in XZ plane for flat [x0, z0, x1, z1, ...].
 * Works for arbitrary concave NYC building footprints regardless of winding.
 */
function pointInRing2D(px: number, pz: number, ring: Float32Array, vertexCount: number): boolean {
  let inside = false;
  for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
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
 * Signed double-area of a 2D XZ ring: sum(x_j * z_i - x_i * z_j).
 * Matches TileStreamManager & WebAnchorFinder convention:
 * area2 > 0 => outward normal of edge (A -> B) is (+dz / len, -dx / len).
 */
function computeRingArea2(ring: Float32Array, vertexCount: number): number {
  let area2 = 0;
  for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
    area2 += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
  }
  return area2;
}

function resolveColliderRing(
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
    b.maxX - b.minX < 0.05 ||
    b.maxZ - b.minZ < 0.05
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

interface ClosestPolygonEdgeResult {
  closestX: number;
  closestZ: number;
  normalX: number;
  normalZ: number;
  distSq: number;
  inside: boolean;
}

/**
 * Finds the exact closest point & outward wall normal on a 2D building polygon ring
 * plus exact point-in-polygon classification. Zero allocations.
 */
function queryClosestPolygonEdge(
  px: number,
  pz: number,
  ring: Float32Array,
  out: ClosestPolygonEdgeResult
): boolean {
  const n = ring.length >> 1;
  if (n < 3) return false;

  const area2 = computeRingArea2(ring, n);
  if (Math.abs(area2) < 1e-4) return false;
  const sign = area2 > 0 ? 1 : -1;

  let bestDistSq = Infinity;
  let bestCx = px;
  let bestCz = pz;
  let bestNx = 0;
  let bestNz = 1;

  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    const ax = ring[i * 2];
    const az = ring[i * 2 + 1];
    const bx = ring[j * 2];
    const bz = ring[j * 2 + 1];

    const ex = bx - ax;
    const ez = bz - az;
    const edgeLenSq = ex * ex + ez * ez;
    if (edgeLenSq < 1e-8) continue;

    let t = ((px - ax) * ex + (pz - az) * ez) / edgeLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;

    const cx = ax + ex * t;
    const cz = az + ez * t;
    const dx = px - cx;
    const dz = pz - cz;
    const dSq = dx * dx + dz * dz;

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestCx = cx;
      bestCz = cz;
      const invLen = sign / Math.sqrt(edgeLenSq);
      bestNx = ez * invLen;
      bestNz = -ex * invLen;
    }
  }

  if (!Number.isFinite(bestDistSq)) return false;

  out.closestX = bestCx;
  out.closestZ = bestCz;
  out.normalX = bestNx;
  out.normalZ = bestNz;
  out.distSq = bestDistSq;
  out.inside = pointInRing2D(px, pz, ring, n);
  return true;
}

function createWebLineState(side: HandSide): WebLineState {
  return {
    active: false,
    side,
    anchor: new THREE.Vector3(),
    handWorldPos: new THREE.Vector3(),
    restLength: 0,
    currentLength: 0,
    tension: 0,
    shootProgress: 0,
    attachNormal: new THREE.Vector3(0, 1, 0),
  };
}

function createPointLaunchTarget(): PointLaunchTarget {
  return {
    valid: false,
    position: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    screenX: 0,
    screenY: 0,
    distance: 0,
    kind: 'rooftop-corner',
  };
}

function createInitialHeroState(): HeroPhysicsState {
  return {
    position: new THREE.Vector3(0, 20, 0),
    velocity: new THREE.Vector3(),
    acceleration: new THREE.Vector3(),
    facingYaw: 0,
    bodyQuat: new THREE.Quaternion(),
    state: 'airborne',
    stateTime: 0,
    grounded: false,
    groundNormal: new THREE.Vector3(0, 1, 0),
    wallNormal: new THREE.Vector3(0, 0, 1),
    wallTangent: new THREE.Vector3(1, 0, 0),
    wallRunVertical: false,
    wallRunLean: 0,
    wallRunCornerWrapping: false,
    speed: 0,
    altitudeAGL: 20,
    diveEnergy: 0,
    chargeJump: 0,
    zipCharges: MAX_ZIP_CHARGES,
    lastSwingSide: 'left',
    leftWeb: createWebLineState('left'),
    rightWeb: createWebLineState('right'),
    pointTarget: createPointLaunchTarget(),
    landingImpactSpeed: 0,
    gForce: 1.0,
    cameraForward: new THREE.Vector3(0, 0, -1),
    cameraRight: new THREE.Vector3(1, 0, 0),
    airSpinRate: new THREE.Vector3(),
    webWingsOpen: 0,
  };
}

// ---------------------------------------------------------------------------
// Internal Substep Edge-Trigger Latch Container (Zero GC)
// ---------------------------------------------------------------------------

interface EdgeLatch {
  swingPressed: boolean;
  swingReleased: boolean;
  swingLeftPressed: boolean;
  swingLeftReleased: boolean;
  jumpPressed: boolean;
  jumpReleased: boolean;
  webZipPressed: boolean;
  pointLaunchPressed: boolean;
  glideTogglePressed: boolean;
}

// ---------------------------------------------------------------------------
// HeroTraversalController — 120Hz Insomniac Pendulum & Traversal Engine
// ---------------------------------------------------------------------------

export class HeroTraversalController {
  readonly state: HeroPhysicsState;

  private readonly world: SpatialWorldQuery;
  private readonly anchorFinder: WebAnchorFinder;
  private readonly events: PhysicsEvents;

  // Fixed-timestep accumulator
  private accumulator = 0;

  // Persistent input edge latches (guarantees zero dropped presses at >120Hz & single fire at <120Hz)
  private readonly edgeLatch: EdgeLatch = {
    swingPressed: false,
    swingReleased: false,
    swingLeftPressed: false,
    swingLeftReleased: false,
    jumpPressed: false,
    jumpReleased: false,
    webZipPressed: false,
    pointLaunchPressed: false,
    glideTogglePressed: false,
  };

  // Pendulum & traversal internal dynamics
  private swingTime = 0;
  private swingRetryTimer = 0;
  private swingInputWantsAttach = false;
  private swingLeftInputWantsAttach = false;
  private pendingDiveSlingshot = 0; // 0..1 stored dive energy actively converting during swing arc
  private initialDiveSlingshot = 0; // initial dive energy captured at catch (prevents tail acceleration spike)
  private diveSlingshotInitialApplied = false;
  private leftTargetRopeLength = 0;
  private rightTargetRopeLength = 0;
  private leftWebCaught = false;
  private rightWebCaught = false;
  private leftSwingActivePeakTension = 0;
  private rightSwingActivePeakTension = 0;

  // Point-launch runtime state
  private readonly pointLaunchTargetPos = new THREE.Vector3();
  private pointLaunchJumpBuffered = false;
  private pointLaunchStartDist = 0;

  // Virtual perch support for instanced spires, water towers, and streetlamps
  private perchAnchorActive = false;
  private readonly perchAnchorPos = new THREE.Vector3();

  // Wall-run / wall-crawl tracking
  private wallBuildingTopY = 0;
  private wallReattachCooldown = 0;
  private wallRunCarrySpeed = 0;
  private wallCornerWrapTimer = 0;
  private wallContactNx = 0;
  private wallContactNz = 1;
  private wallContactTopY = 0;
  private wallContactDist = Infinity;
  private wallContactClosestX = 0;
  private wallContactClosestZ = 0;
  private cornerWrapNx = 0;
  private cornerWrapNz = 1;
  private cornerWrapCx = 0;
  private cornerWrapCz = 0;
  private cornerWrapTopY = 0;

  // Ground / perch tracking
  private groundBuildingMinSpan = Infinity;
  private groundEdgeDist = Infinity;
  private groundWasRoof = false;
  private strideAccum = 0;
  private coyoteTimer = 0;

  // VR rig-relative hand tracking (reference-frame-independent physical pull velocity!)
  private readonly prevVrLeftLocal = new THREE.Vector3();
  private readonly prevVrRightLocal = new THREE.Vector3();
  private readonly vrLeftRelVel = new THREE.Vector3();
  private readonly vrRightRelVel = new THREE.Vector3();
  private vrLeftTrackValid = false;
  private vrRightTrackValid = false;

  // Pre-allocated collision & math scratch buffers (ZERO per-frame / per-substep allocations!)
  private readonly nearbyBuildings: BuildingCollider[] = [];
  private readonly fallbackRing = new Float32Array(8);
  private readonly edgeQuery: ClosestPolygonEdgeResult = {
    closestX: 0,
    closestZ: 0,
    normalX: 0,
    normalZ: 1,
    distSq: Infinity,
    inside: false,
  };

  private readonly _prevPos = new THREE.Vector3();
  private readonly _prevVel = new THREE.Vector3();
  private readonly _camFwd3D = new THREE.Vector3(0, 0, -1);
  private readonly _flatCamFwd = new THREE.Vector3(0, 0, -1);
  private readonly _flatCamRight = new THREE.Vector3(1, 0, 0);
  private readonly _wishDir = new THREE.Vector3();
  private readonly _vecA = new THREE.Vector3();
  private readonly _vecB = new THREE.Vector3();
  private readonly _vecC = new THREE.Vector3();
  private readonly _vecD = new THREE.Vector3();
  private readonly _targetQuat = new THREE.Quaternion();
  private readonly _spinQuat = new THREE.Quaternion();
  private readonly _rotMat = new THREE.Matrix4();
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(world: SpatialWorldQuery, anchorFinder: WebAnchorFinder, events?: PhysicsEvents) {
    this.world = world;
    this.anchorFinder = anchorFinder;
    this.events = events ?? {};
    this.state = createInitialHeroState();
    this.teleportTo(0, 40, 0, 0);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  teleportTo(x: number, y: number, z: number, yaw: number): void {
    const safeX = Number.isFinite(x) ? x : 0;
    const safeY = Number.isFinite(y) ? y : 20;
    const safeZ = Number.isFinite(z) ? z : 0;
    const safeYaw = Number.isFinite(yaw) ? wrapAngle(yaw) : 0;

    const s = this.state;
    s.position.set(safeX, safeY, safeZ);
    s.velocity.set(0, 0, 0);
    s.acceleration.set(0, 0, 0);
    s.facingYaw = safeYaw;
    this._euler.set(0, safeYaw, 0, 'YXZ');
    s.bodyQuat.setFromEuler(this._euler);

    const sinY = Math.sin(safeYaw);
    const cosY = Math.cos(safeYaw);
    s.cameraForward.set(-sinY, 0, -cosY);
    s.cameraRight.set(cosY, 0, -sinY);
    this._camFwd3D.copy(s.cameraForward);
    this._flatCamFwd.copy(s.cameraForward);
    this._flatCamRight.copy(s.cameraRight);

    this.deactivateWeb(s.leftWeb);
    this.deactivateWeb(s.rightWeb);
    s.lastSwingSide = 'left';

    s.diveEnergy = 0;
    s.chargeJump = 0;
    s.zipCharges = MAX_ZIP_CHARGES;
    s.landingImpactSpeed = 0;
    s.gForce = 1.0;
    s.speed = 0;
    s.stateTime = 0;
    s.webWingsOpen = 0;
    s.airSpinRate.set(0, 0, 0);
    s.groundNormal.set(0, 1, 0);
    s.wallNormal.set(0, 0, 1);
    s.wallTangent.set(1, 0, 0);
    s.wallRunVertical = false;
    s.wallRunLean = 0;
    s.wallRunCornerWrapping = false;
    s.pointTarget.valid = false;
    s.pointTarget.distance = 0;

    // Reset internal timers & latches
    this.accumulator = 0;
    this.clearEdgeLatches();
    this.swingTime = 0;
    this.swingRetryTimer = 0;
    this.swingInputWantsAttach = false;
    this.swingLeftInputWantsAttach = false;
    this.pendingDiveSlingshot = 0;
    this.initialDiveSlingshot = 0;
    this.diveSlingshotInitialApplied = false;
    this.leftTargetRopeLength = 0;
    this.rightTargetRopeLength = 0;
    this.leftWebCaught = false;
    this.rightWebCaught = false;
    this.leftSwingActivePeakTension = 0;
    this.rightSwingActivePeakTension = 0;
    this.pointLaunchJumpBuffered = false;
    this.perchAnchorActive = false;
    this.wallReattachCooldown = 0;
    this.wallRunCarrySpeed = 0;
    this.wallCornerWrapTimer = 0;
    this.wallContactDist = Infinity;
    this.wallContactClosestX = 0;
    this.wallContactClosestZ = 0;
    this.strideAccum = 0;
    this.coyoteTimer = 0;
    this.vrLeftTrackValid = false;
    this.vrRightTrackValid = false;
    this.vrLeftRelVel.set(0, 0, 0);
    this.vrRightRelVel.set(0, 0, 0);

    // Resolve immediate spawn contact against real Manhattan rooftops / terrain
    this._prevPos.copy(s.position);
    this.resolveSpawnGrounding();
    this.updateHandWorldPositions(null, false);
  }

  step(dt: number, input: InputSnapshot, camera: THREE.Camera, isVrMode: boolean): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_FRAME_DT) : FIXED_DT;

    // 1. Update camera basis once per frame
    this.syncCameraBasis(camera);

    // 2. Latch edge-triggered inputs so >120Hz frames never drop taps and <120Hz frames fire once
    this.accumulateEdgeLatches(input);

    // 3. Track frame-independent VR rig-local hand velocities for physical pull-pumping
    this.updateVrHandVelocityTracking(safeDt, input, isVrMode);

    // 4. Advance fixed 120Hz simulation accumulator (max 6 substeps/frame)
    this.accumulator = Math.min(this.accumulator + safeDt, MAX_FRAME_DT);

    let substeps = 0;
    while (this.accumulator >= FIXED_DT - 1e-7 && substeps < MAX_SUBSTEPS) {
      this.accumulator -= FIXED_DT;
      if (this.accumulator < 0) this.accumulator = 0;

      const isFirstSubstep = substeps === 0;
      this.fixedSubstep(FIXED_DT, input, isVrMode, isFirstSubstep);

      if (isFirstSubstep) {
        this.clearEdgeLatches();
      }
      substeps++;
    }

    // Keep web hand positions fresh even on ultra-high-refresh frames with 0 substeps
    this.updateHandWorldPositions(input, isVrMode);

    // 5. Update screen-space Point-Launch reticle target once per frame (zero alloc)
    if (this.state.state !== 'point-launching') {
      this.anchorFinder.findBestPointLaunch(
        this.state.position,
        this._camFwd3D,
        camera,
        this.world,
        this.state.pointTarget
      );
    } else {
      this.state.pointTarget.valid = false;
    }
  }

  // -------------------------------------------------------------------------
  // Camera Basis & Input Latching
  // -------------------------------------------------------------------------

  private syncCameraBasis(camera: THREE.Camera): void {
    camera.getWorldDirection(this._camFwd3D);
    const lenSq = this._camFwd3D.lengthSq();
    if (lenSq > 1e-8) {
      this._camFwd3D.multiplyScalar(1 / Math.sqrt(lenSq));
    } else {
      this._camFwd3D.set(-Math.sin(this.state.facingYaw), 0, -Math.cos(this.state.facingYaw));
    }

    // Horizontal forward & right basis (robust even when looking straight down in a dive)
    const fx = this._camFwd3D.x;
    const fz = this._camFwd3D.z;
    const flatLen = Math.hypot(fx, fz);

    if (flatLen > 0.08) {
      const inv = 1 / flatLen;
      this._flatCamFwd.set(fx * inv, 0, fz * inv);
    } else {
      // Looking nearly straight up/down: derive horizontal forward from camera right x +Y
      this._vecA.set(1, 0, 0).applyQuaternion(camera.quaternion);
      const rx = this._vecA.x;
      const rz = this._vecA.z;
      const rLen = Math.hypot(rx, rz);
      if (rLen > 0.08) {
        // Right = (rx, 0, rz) => Forward = +Y x Right = (rz, 0, -rx)
        const invR = 1 / rLen;
        this._flatCamFwd.set(rz * invR, 0, -rx * invR);
      } else {
        this._flatCamFwd.set(-Math.sin(this.state.facingYaw), 0, -Math.cos(this.state.facingYaw));
      }
    }

    // Right-handed Three.js basis: flatForward x +Y = (-fwdZ, 0, fwdX)
    this._flatCamRight.set(-this._flatCamFwd.z, 0, this._flatCamFwd.x);

    this.state.cameraForward.copy(this._camFwd3D);
    this.state.cameraRight.copy(this._flatCamRight);
  }

  private accumulateEdgeLatches(input: InputSnapshot): void {
    const e = this.edgeLatch;
    if (input.swingPressed) e.swingPressed = true;
    if (input.swingReleased) e.swingReleased = true;
    if (input.swingLeftPressed) e.swingLeftPressed = true;
    if (input.swingLeftReleased) e.swingLeftReleased = true;
    if (input.jumpPressed) e.jumpPressed = true;
    if (input.jumpReleased) e.jumpReleased = true;
    if (input.webZipPressed) e.webZipPressed = true;
    if (input.pointLaunchPressed) e.pointLaunchPressed = true;
    if (input.glideTogglePressed) e.glideTogglePressed = true;
  }

  private clearEdgeLatches(): void {
    const e = this.edgeLatch;
    e.swingPressed = false;
    e.swingReleased = false;
    e.swingLeftPressed = false;
    e.swingLeftReleased = false;
    e.jumpPressed = false;
    e.jumpReleased = false;
    e.webZipPressed = false;
    e.pointLaunchPressed = false;
    e.glideTogglePressed = false;
  }

  private updateVrHandVelocityTracking(dt: number, input: InputSnapshot, isVrMode: boolean): void {
    if (!isVrMode) {
      this.vrLeftTrackValid = false;
      this.vrRightTrackValid = false;
      this.vrLeftRelVel.set(0, 0, 0);
      this.vrRightRelVel.set(0, 0, 0);
      return;
    }

    const invDt = dt > 1e-5 ? 1 / dt : 60;
    const pos = this.state.position;

    if (input.vrLeftAimOrigin !== null) {
      this._vecA.subVectors(input.vrLeftAimOrigin, pos);
      if (this.vrLeftTrackValid) {
        this._vecB.subVectors(this._vecA, this.prevVrLeftLocal).multiplyScalar(invDt);
        const spdSq = this._vecB.lengthSq();
        if (spdSq > 225) {
          this._vecB.multiplyScalar(15 / Math.sqrt(spdSq));
        }
        this.vrLeftRelVel.lerp(this._vecB, 1 - Math.exp(-22 * dt));
      } else {
        this.vrLeftRelVel.set(0, 0, 0);
        this.vrLeftTrackValid = true;
      }
      this.prevVrLeftLocal.copy(this._vecA);
    } else {
      this.vrLeftTrackValid = false;
      this.vrLeftRelVel.set(0, 0, 0);
    }

    if (input.vrRightAimOrigin !== null) {
      this._vecA.subVectors(input.vrRightAimOrigin, pos);
      if (this.vrRightTrackValid) {
        this._vecB.subVectors(this._vecA, this.prevVrRightLocal).multiplyScalar(invDt);
        const spdSq = this._vecB.lengthSq();
        if (spdSq > 225) {
          this._vecB.multiplyScalar(15 / Math.sqrt(spdSq));
        }
        this.vrRightRelVel.lerp(this._vecB, 1 - Math.exp(-22 * dt));
      } else {
        this.vrRightRelVel.set(0, 0, 0);
        this.vrRightTrackValid = true;
      }
      this.prevVrRightLocal.copy(this._vecA);
    } else {
      this.vrRightTrackValid = false;
      this.vrRightRelVel.set(0, 0, 0);
    }
  }

  // -------------------------------------------------------------------------
  // Core 120Hz Fixed Substep
  // -------------------------------------------------------------------------

  private fixedSubstep(
    dt: number,
    input: InputSnapshot,
    isVrMode: boolean,
    useEdges: boolean
  ): void {
    const s = this.state;

    this._prevPos.copy(s.position);
    this._prevVel.copy(s.velocity);

    s.stateTime += dt;
    if (this.wallReattachCooldown > 0) {
      this.wallReattachCooldown = Math.max(0, this.wallReattachCooldown - dt);
    }
    if (this.swingRetryTimer > 0) {
      this.swingRetryTimer = Math.max(0, this.swingRetryTimer - dt);
    }
    if (s.grounded) {
      this.coyoteTimer = 0.12;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    // Snapshot edge flags for this substep
    const swingPressed = useEdges && this.edgeLatch.swingPressed;
    const swingReleased = useEdges && this.edgeLatch.swingReleased;
    const swingLeftPressed = useEdges && this.edgeLatch.swingLeftPressed;
    const swingLeftReleased = useEdges && this.edgeLatch.swingLeftReleased;
    const jumpPressed = useEdges && this.edgeLatch.jumpPressed;
    const jumpReleased = useEdges && this.edgeLatch.jumpReleased;
    const webZipPressed = useEdges && this.edgeLatch.webZipPressed;
    const pointLaunchPressed = useEdges && this.edgeLatch.pointLaunchPressed;
    const glideTogglePressed = useEdges && this.edgeLatch.glideTogglePressed;

    // Track hold intent for smooth web auto-catch when pressing R2/RMB off a rooftop edge
    if (swingPressed) this.swingInputWantsAttach = true;
    if (swingReleased || !input.swingHeld) this.swingInputWantsAttach = false;
    if (swingLeftPressed) this.swingLeftInputWantsAttach = true;
    if (swingLeftReleased || !input.swingLeftHeld) this.swingLeftInputWantsAttach = false;

    // Compute world-space horizontal movement wish vector from camera basis
    const moveX = clamp(input.moveX, -1, 1);
    const moveZ = clamp(input.moveZ, -1, 1);
    this._wishDir
      .copy(this._flatCamFwd)
      .multiplyScalar(moveZ)
      .addScaledVector(this._flatCamRight, moveX);
    const wishLen = this._wishDir.length();
    if (wishLen > 1.0) {
      this._wishDir.multiplyScalar(1 / wishLen);
    }
    const moveMag = Math.min(1.0, wishLen);

    // -----------------------------------------------------------------------
    // Global High-Priority Ability Triggers (Point-Launch, Web-Zip, Swing, Glide)
    // -----------------------------------------------------------------------

    // 1. Point-Launch (highest priority superhero traversal target snap!)
    if (pointLaunchPressed && s.pointTarget.valid && s.state !== 'point-launching') {
      this.startPointLaunch();
    }

    // 2. Web-Zip (mid-air directional burst, up to 2 charges)
    if (
      webZipPressed &&
      !s.grounded &&
      s.state !== 'point-launching' &&
      s.zipCharges > 0
    ) {
      this.triggerWebZip();
    }

    // 3. Web-Wings Glide toggle (mid-air)
    if (glideTogglePressed && !s.grounded && s.state !== 'point-launching') {
      if (s.state === 'gliding') {
        this.transitionState('airborne');
      } else if (s.altitudeAGL > 2.2) {
        this.releaseAllWebsSilent();
        this.transitionState('gliding');
        // Ensure responsive forward glide velocity when deploying wings out of slow fall
        const hSpd = Math.hypot(s.velocity.x, s.velocity.z);
        if (hSpd < 22.0) {
          const boostDirX = hSpd > 2.0 ? s.velocity.x / hSpd : this._flatCamFwd.x;
          const boostDirZ = hSpd > 2.0 ? s.velocity.z / hSpd : this._flatCamFwd.z;
          s.velocity.x = boostDirX * 26.0;
          s.velocity.z = boostDirZ * 26.0;
        }
        if (s.velocity.y < -8.0) {
          s.velocity.y *= 0.45;
        }
      }
    }

    // 4. Web Shooting & Releasing (Desktop alternating OR True Dual-Hand VR)
    if (s.state !== 'point-launching') {
      this.handleSwingInputTriggers(
        input,
        isVrMode,
        swingPressed,
        swingReleased,
        swingLeftPressed,
        swingLeftReleased,
        jumpPressed,
        moveX
      );
    }

    // 5. Dive-Bomb state transition (diveHeld while airborne)
    if (
      s.state === 'airborne' &&
      input.diveHeld &&
      s.altitudeAGL > 4.5 &&
      !s.leftWeb.active &&
      !s.rightWeb.active
    ) {
      this.transitionState('diving');
    } else if (s.state === 'diving' && (!input.diveHeld || s.altitudeAGL <= 3.0)) {
      this.transitionState('airborne');
    }

    // 6. Advance web whip-out animation (0 -> 1 in 0.075s)
    if (s.leftWeb.active && s.leftWeb.shootProgress < 1) {
      s.leftWeb.shootProgress = Math.min(1, s.leftWeb.shootProgress + dt / WEB_SHOOT_DURATION);
    }
    if (s.rightWeb.active && s.rightWeb.shootProgress < 1) {
      s.rightWeb.shootProgress = Math.min(1, s.rightWeb.shootProgress + dt / WEB_SHOOT_DURATION);
    }

    // -----------------------------------------------------------------------
    // State-Specific Physics Integration
    // -----------------------------------------------------------------------
    switch (s.state) {
      case 'point-launching':
        this.stepPointLaunching(dt, jumpPressed);
        break;
      case 'swinging':
        this.stepSwinging(dt, input, isVrMode, moveX, moveZ, moveMag);
        break;
      case 'wall-running':
      case 'wall-crawling':
        this.stepWallTraversal(dt, input, jumpPressed, moveMag);
        break;
      case 'gliding':
        this.stepGliding(dt, moveX, moveZ);
        break;
      case 'diving':
        this.stepDiving(dt, moveMag);
        break;
      case 'web-zipping':
        this.stepWebZipping(dt, moveMag);
        break;
      case 'grounded':
      case 'perching':
      case 'landing-roll':
        this.stepGrounded(dt, input, jumpPressed, jumpReleased, moveMag);
        break;
      case 'airborne':
      default:
        this.stepAirborne(dt, input, jumpPressed, moveMag);
        break;
    }

    // Smooth Web-Wings deployment scalar
    const targetWings = s.state === 'gliding' ? 1.0 : 0.0;
    s.webWingsOpen = damp(s.webWingsOpen, targetWings, targetWings > s.webWingsOpen ? 11.0 : 8.5, dt);
    if (s.webWingsOpen < 0.002) s.webWingsOpen = 0;

    // Gentle decay of unused diveEnergy when not diving or actively slingshotting
    if (s.state !== 'diving' && this.pendingDiveSlingshot <= 0.005 && s.diveEnergy > 0) {
      const decayRate = s.grounded ? 3.5 : 0.28;
      s.diveEnergy = Math.max(0, s.diveEnergy - decayRate * dt);
    }

    // -----------------------------------------------------------------------
    // Exact 3D Manhattan Polygon, Rooftop, Bridge & Terrain Collision Solver
    // -----------------------------------------------------------------------
    if (s.state !== 'point-launching') {
      this.resolveWorldCollisions(input, moveMag);
    } else {
      // Keep altitudeAGL synced during point-launch flight
      const groundH = this.getSurfaceHeight(s.position.x, s.position.z);
      s.altitudeAGL = Math.max(0, s.position.y - groundH);
    }

    // -----------------------------------------------------------------------
    // Post-Step Kinematics, Proper G-Force, Body Orientation & Wrist Anchors
    // -----------------------------------------------------------------------
    this.updateKinematicsAndOrientation(dt, input, isVrMode, moveX, moveMag);
  }

  // -------------------------------------------------------------------------
  // Swing Input Handling (Desktop Alternating + True Dual-Hand VR)
  // -------------------------------------------------------------------------

  private handleSwingInputTriggers(
    input: InputSnapshot,
    isVrMode: boolean,
    swingPressed: boolean,
    swingReleased: boolean,
    swingLeftPressed: boolean,
    swingLeftReleased: boolean,
    jumpPressed: boolean,
    moveX: number
  ): void {
    const s = this.state;

    // Jump while swinging -> Heroic Apex Release Launch!
    if (jumpPressed && s.state === 'swinging') {
      this.releaseAllWebsWithLaunch(true);
      this.swingInputWantsAttach = false;
      this.swingLeftInputWantsAttach = false;
      return;
    }

    if (isVrMode) {
      // True independent dual-hand VR swinging!
      // Right hand web (R2 / RMB / VR right trigger)
      if (swingPressed || (this.swingInputWantsAttach && !s.rightWeb.active && this.swingRetryTimer <= 0)) {
        if (!s.rightWeb.active) {
          const fired = this.tryFireWeb('right', input, true);
          if (fired) {
            this.swingInputWantsAttach = false;
          } else {
            this.swingRetryTimer = SWING_RETRY_INTERVAL;
          }
        }
      }
      if ((swingReleased || !input.swingHeld) && s.rightWeb.active) {
        this.releaseSingleWeb('right', !s.leftWeb.active);
      }

      // Left hand web (L2 / LMB / VR left trigger)
      if (
        swingLeftPressed ||
        (this.swingLeftInputWantsAttach && !s.leftWeb.active && this.swingRetryTimer <= 0)
      ) {
        if (!s.leftWeb.active) {
          const fired = this.tryFireWeb('left', input, true);
          if (fired) {
            this.swingLeftInputWantsAttach = false;
          } else {
            this.swingRetryTimer = SWING_RETRY_INTERVAL;
          }
        }
      }
      if ((swingLeftReleased || !input.swingLeftHeld) && s.leftWeb.active) {
        this.releaseSingleWeb('left', !s.rightWeb.active);
      }

      // Exit swinging if both hands released
      if (s.state === 'swinging' && !s.leftWeb.active && !s.rightWeb.active) {
        this.transitionState('airborne');
      }
      return;
    }

    // --- Desktop / Gamepad Single-Hand Alternating Swinging (plus optional L2 left web) ---
    const anyActive = s.leftWeb.active || s.rightWeb.active;

    // Release when primary swing button is released
    if ((swingReleased || !input.swingHeld) && anyActive && !input.swingLeftHeld) {
      this.releaseAllWebsWithLaunch(false);
      return;
    }

    // Separate L2 left-hand release if used independently
    if ((swingLeftReleased || !input.swingLeftHeld) && s.leftWeb.active && !input.swingHeld) {
      this.releaseSingleWeb('left', !s.rightWeb.active);
      if (!s.leftWeb.active && !s.rightWeb.active && s.state === 'swinging') {
        this.transitionState('airborne');
      }
      return;
    }

    // Fire alternating web on press (or buffered auto-catch while holding off a rooftop or out of wall-run)
    const shouldTryPrimary =
      swingPressed ||
      (this.swingInputWantsAttach &&
        input.swingHeld &&
        !anyActive &&
        !s.grounded &&
        this.swingRetryTimer <= 0);

    if (shouldTryPrimary && !anyActive) {
      // Alternate hands naturally, with subtle steering bias if carving hard into a corner
      let preferredSide: HandSide = s.lastSwingSide === 'right' ? 'left' : 'right';
      if (Math.abs(moveX) > 0.55) {
        preferredSide = moveX > 0 ? 'right' : 'left';
      }

      // If standing on ground and pressing swing directly, check if a valid overhead anchor exists
      const fired = this.tryFireWeb(preferredSide, input, false);
      if (fired) {
        this.swingInputWantsAttach = false;
      } else {
        this.swingRetryTimer = SWING_RETRY_INTERVAL;
      }
    } else if (swingLeftPressed && !s.leftWeb.active) {
      this.tryFireWeb('left', input, false);
    }
  }

  private tryFireWeb(side: HandSide, input: InputSnapshot, isVrMode: boolean): boolean {
    const s = this.state;
    const wasOnWall = s.state === 'wall-running' || s.state === 'wall-crawling';

    // When swinging off a building facade, offset search origin slightly away from the wall
    // so raycasts clear the facade the hero's feet are pressed against (zero alloc).
    const searchOrigin = wasOnWall
      ? this._vecB.copy(s.position).addScaledVector(s.wallNormal, 0.85)
      : s.position;

    // If grounded on a street or low roof, avoid snagging unless we have jump/hop headroom or high anchor
    let cand: WebAnchorCandidate;
    let resolvedSide: HandSide = side;

    if (isVrMode) {
      const aimOrigin = side === 'left' ? input.vrLeftAimOrigin : input.vrRightAimOrigin;
      const aimDir = side === 'left' ? input.vrLeftAimDir : input.vrRightAimDir;

      if (aimOrigin !== null && aimDir !== null) {
        cand = this.anchorFinder.findVrAimAnchor(aimOrigin, aimDir, this.world);
      } else {
        cand = this.anchorFinder.findSwingAnchor(
          searchOrigin,
          s.velocity,
          this._camFwd3D,
          side,
          this.world
        );
      }
    } else {
      cand = this.anchorFinder.findSwingAnchor(
        searchOrigin,
        s.velocity,
        this._camFwd3D,
        side,
        this.world
      );

      // If preferred side has no building (e.g. swinging along Central Park West or East River),
      // seamlessly fall back to the opposite building flank — NEVER attach to empty sky!
      if (!cand.found) {
        const altSide: HandSide = side === 'right' ? 'left' : 'right';
        const altCand = this.anchorFinder.findSwingAnchor(
          searchOrigin,
          s.velocity,
          this._camFwd3D,
          altSide,
          this.world
        );
        if (altCand.found) {
          cand = altCand;
          resolvedSide = altSide;
        }
      }

      // If wall-running while looking into the wall, bias search outward into the street canyon
      // so pressing Swing ALWAYS flows instantaneously out of a wall-run into a web-swing!
      if (!cand.found && wasOnWall) {
        const outwardAim = this._vecC.copy(this._camFwd3D).addScaledVector(s.wallNormal, 0.72);
        const oLen = outwardAim.length();
        if (oLen > 1e-4) {
          outwardAim.multiplyScalar(1 / oLen);
        } else {
          outwardAim.copy(s.wallNormal);
        }
        const wallCand = this.anchorFinder.findSwingAnchor(
          searchOrigin,
          s.velocity,
          outwardAim,
          side,
          this.world
        );
        if (wallCand.found) {
          cand = wallCand;
          resolvedSide = side;
        } else {
          const altSide: HandSide = side === 'right' ? 'left' : 'right';
          const wallAltCand = this.anchorFinder.findSwingAnchor(
            searchOrigin,
            s.velocity,
            outwardAim,
            altSide,
            this.world
          );
          if (wallAltCand.found) {
            cand = wallAltCand;
            resolvedSide = altSide;
          }
        }
      }
    }

    if (!cand.found) {
      return false;
    }

    // If firing from wall-running / wall-crawling, push cleanly off the facade into the swing!
    if (wasOnWall) {
      s.position.x += s.wallNormal.x * 0.22;
      s.position.z += s.wallNormal.z * 0.22;
      s.velocity.x += s.wallNormal.x * 7.5;
      s.velocity.y += 4.5;
      s.velocity.z += s.wallNormal.z * 7.5;
      this.wallReattachCooldown = Math.max(this.wallReattachCooldown, 0.28);
      this.wallCornerWrapTimer = 0;
      s.wallRunCornerWrapping = false;
    } else if (s.grounded || s.state === 'perching' || s.state === 'landing-roll') {
      // If firing from grounded/perching, give an athletic launch hop off the pavement/rooftop!
      // Only detach from ground if anchor is meaningfully above hero
      if (cand.point.y < s.position.y + 4.0) {
        return false;
      }
      s.grounded = false;
      s.chargeJump = 0;
      s.velocity.y = Math.max(s.velocity.y, 9.8);
      s.position.y += 0.14;
    }

    const web = resolvedSide === 'left' ? s.leftWeb : s.rightWeb;
    web.active = true;
    web.side = resolvedSide;
    web.anchor.copy(cand.point);
    web.attachNormal.copy(cand.normal);
    web.shootProgress = 0;
    web.tension = 0.25;

    const dx = s.position.x - cand.point.x;
    const dy = s.position.y - cand.point.y;
    const dz = s.position.z - cand.point.z;
    const actualDist = Math.hypot(dx, dy, dz);
    web.currentLength = actualDist;

    // ALWAYS initialize restLength to exact current distance at attach -> ZERO instant position clamp snap!
    web.restLength = actualDist;

    // Store street-safe targetRopeLength per hand and smoothly reel toward it inside stepSwinging()
    const rawIdeal =
      cand.idealRopeLength > 2.0
        ? isVrMode
          ? cand.idealRopeLength + 0.55
          : cand.idealRopeLength
        : actualDist * 0.96;
    const targetRopeLen = Math.min(actualDist, clamp(rawIdeal, MIN_ROPE_LENGTH, MAX_ROPE_LENGTH));
    if (resolvedSide === 'left') {
      this.leftTargetRopeLength = targetRopeLen;
      this.leftWebCaught = false;
    } else {
      this.rightTargetRopeLength = targetRopeLen;
      this.rightWebCaught = false;
    }

    // Reset web-zip charges & clear dive state into stored slingshot energy!
    s.zipCharges = MAX_ZIP_CHARGES;
    s.lastSwingSide = resolvedSide;

    if (s.diveEnergy > 0.005 && s.diveEnergy > this.pendingDiveSlingshot) {
      this.pendingDiveSlingshot = s.diveEnergy;
      this.initialDiveSlingshot = Math.max(this.initialDiveSlingshot, this.pendingDiveSlingshot);
      this.diveSlingshotInitialApplied = false;
    }

    if (resolvedSide === 'left') {
      this.leftSwingActivePeakTension = 0.25;
    } else {
      this.rightSwingActivePeakTension = 0.25;
    }

    if (s.state !== 'swinging') {
      this.swingTime = 0;
      this.transitionState('swinging');
    }

    // Immediate gentle forward catch kick if launching from near-zero horizontal speed
    const hSpd = Math.hypot(s.velocity.x, s.velocity.z);
    if (hSpd < 12.0) {
      this._vecA.subVectors(cand.point, s.position);
      this._vecA.y = 0;
      const toLen = this._vecA.length();
      if (toLen > 1e-3) {
        this._vecA.multiplyScalar(1 / toLen);
        const kick = (12.0 - hSpd) * 0.55;
        s.velocity.x += this._vecA.x * kick;
        s.velocity.z += this._vecA.z * kick;
      }
    }

    this.updateHandWorldPositions(input, isVrMode);
    this.events.onWebShoot?.(resolvedSide, web.anchor, web.attachNormal);
    return true;
  }

  private releaseSingleWeb(side: HandSide, applyApexLaunch: boolean): void {
    const s = this.state;
    const web = side === 'left' ? s.leftWeb : s.rightWeb;
    if (!web.active) return;

    const peakTension =
      side === 'left' ? this.leftSwingActivePeakTension : this.rightSwingActivePeakTension;
    this.deactivateWeb(web);

    let launchBoost = 0;
    if (applyApexLaunch) {
      launchBoost = this.applyApexReleaseLaunch(peakTension, false);
    }

    this.events.onWebRelease?.(side, launchBoost);
  }

  private releaseAllWebsWithLaunch(fromJumpBoost: boolean): void {
    const s = this.state;
    const hadLeft = s.leftWeb.active;
    const hadRight = s.rightWeb.active;
    const peakTension = Math.max(this.leftSwingActivePeakTension, this.rightSwingActivePeakTension);

    let launchBoost = 0;
    if (hadLeft || hadRight) {
      launchBoost = this.applyApexReleaseLaunch(peakTension, fromJumpBoost);
    }

    if (hadLeft) {
      this.deactivateWeb(s.leftWeb);
      this.events.onWebRelease?.('left', launchBoost);
    }
    if (hadRight) {
      this.deactivateWeb(s.rightWeb);
      this.events.onWebRelease?.('right', launchBoost);
    }

    this.pendingDiveSlingshot = 0;
    this.initialDiveSlingshot = 0;
    this.diveSlingshotInitialApplied = false;
    if (s.state === 'swinging') {
      this.transitionState('airborne');
    }
  }

  private releaseAllWebsSilent(): void {
    const s = this.state;
    if (s.leftWeb.active) {
      this.deactivateWeb(s.leftWeb);
      this.events.onWebRelease?.('left', 0);
    }
    if (s.rightWeb.active) {
      this.deactivateWeb(s.rightWeb);
      this.events.onWebRelease?.('right', 0);
    }
    this.pendingDiveSlingshot = 0;
    this.initialDiveSlingshot = 0;
    this.diveSlingshotInitialApplied = false;
  }

  private deactivateWeb(web: WebLineState): void {
    web.active = false;
    web.tension = 0;
    web.shootProgress = 0;
    web.currentLength = 0;
    web.restLength = 0;
    if (web.side === 'left') {
      this.leftTargetRopeLength = 0;
      this.leftWebCaught = false;
    } else {
      this.rightTargetRopeLength = 0;
      this.rightWebCaught = false;
    }
  }

  /**
   * Apex Release Launch: converts pendulum tension + horizontal momentum when vy > -2
   * (or when pressing Jump while swinging) into a soaring upward+forward superhero arc
   * (+9..+16 m/s upward boost) with graceful acrobatic airSpinRate!
   */
  private applyApexReleaseLaunch(peakTension: number, fromJumpBoost: boolean): number {
    const s = this.state;
    const vel = s.velocity;

    // Only apply apex launch if ascending/cresting (vy > -2) OR triggered via Jump web-boost
    if (vel.y <= -2.0 && !fromJumpBoost) {
      return 0;
    }

    const hSpeed = Math.hypot(vel.x, vel.z);
    const speedFactor = clamp((hSpeed - 6.0) / 34.0, 0.15, 1.0);
    const tensionFactor = clamp(peakTension, 0.35, 1.25);
    const upAlignment = clamp((vel.y + 2.0) / 14.0, 0.0, 1.0);

    // Upward boost: +9..+16 m/s (strongest on fast upswing crest or jump-boost)
    let upBoost = 9.0 + speedFactor * 4.4 + upAlignment * 1.8 + (tensionFactor - 0.35) * 0.9;
    if (fromJumpBoost) {
      upBoost = Math.max(upBoost, 11.5) + 1.4;
    }
    upBoost = clamp(upBoost, 9.0, 16.0);

    // Apply vertical arc launch cleanly without abruptly stacking into orbit
    const blendedVy = Math.max(vel.y + upBoost * 0.62, upBoost + Math.max(0, vel.y * 0.48));
    vel.y = Math.min(blendedVy, 32.0);

    // Convert tension into forward momentum kick along travel/camera direction
    const fwdKick = 3.2 + speedFactor * 4.2 + (fromJumpBoost ? 2.2 : 0);
    let dirX = this._flatCamFwd.x;
    let dirZ = this._flatCamFwd.z;
    if (hSpeed > 4.0) {
      // Blend velocity direction with look forward for razor-sharp aiming off swings
      dirX = (vel.x / hSpeed) * 0.78 + this._flatCamFwd.x * 0.22;
      dirZ = (vel.z / hSpeed) * 0.78 + this._flatCamFwd.z * 0.22;
      const dLen = Math.hypot(dirX, dirZ);
      if (dLen > 1e-4) {
        dirX /= dLen;
        dirZ /= dLen;
      }
    }
    vel.x += dirX * fwdKick;
    vel.z += dirZ * fwdKick;

    // Heroic acrobatic front-flip & graceful twist proportional to launch energy
    const spinIntensity = clamp((upBoost - 8.5) / 7.5, 0.25, 1.0) * clamp(hSpeed / 22.0, 0.35, 1.0);
    const twistSign = s.lastSwingSide === 'right' ? 1 : -1;
    s.airSpinRate.set(
      -(3.6 + spinIntensity * 4.8), // athletic forward somersault pitch rate
      twistSign * (0.9 + spinIntensity * 1.4),
      twistSign * (0.6 + spinIntensity * 1.1)
    );

    return upBoost;
  }

  // -------------------------------------------------------------------------
  // Pillar 1 Physics: True Constraint Pendulum Swinging (Single & Dual Hand)
  // -------------------------------------------------------------------------

  private stepSwinging(
    dt: number,
    input: InputSnapshot,
    isVrMode: boolean,
    moveX: number,
    moveZ: number,
    moveMag: number
  ): void {
    const s = this.state;
    const pos = s.position;
    const vel = s.velocity;

    this.swingTime += dt;

    const leftActive = s.leftWeb.active;
    const rightActive = s.rightWeb.active;
    if (!leftActive && !rightActive) {
      this.transitionState('airborne');
      return;
    }

    const dualActive = leftActive && rightActive;

    // 1. Gravity + very subtle aerodynamic drag
    vel.y -= GRAVITY * dt;
    const speedSq0 = vel.lengthSq();
    if (speedSq0 > 1.0) {
      const spd0 = Math.sqrt(speedSq0);
      const dragDecel = 0.0018 * spd0;
      const keep = Math.max(0, 1 - dragDecel * dt);
      vel.multiplyScalar(keep);
    }

    // 2. Compute effective pendulum pivot (average anchor when dual-swinging in VR)
    const pivot = this._vecA;
    if (dualActive) {
      pivot.addVectors(s.leftWeb.anchor, s.rightWeb.anchor).multiplyScalar(0.5);
    } else if (rightActive) {
      pivot.copy(s.rightWeb.anchor);
    } else {
      pivot.copy(s.leftWeb.anchor);
    }

    // Radial vector from pivot to hero
    const fromPivot = this._vecB.subVectors(pos, pivot);
    const pivotDist = fromPivot.length();
    const rHat = this._vecC;
    if (pivotDist > 1e-4) {
      rHat.copy(fromPivot).multiplyScalar(1 / pivotDist);
    } else {
      rHat.set(0, -1, 0);
    }

    // 3. Pendulum Pumping (Forward input + downswing gravity -> 24..58 m/s!)
    const hSpeed = Math.hypot(vel.x, vel.z);
    const wish = this._vecD;
    if (moveMag > 0.08) {
      wish.copy(this._wishDir);
    } else if (hSpeed > 2.0) {
      wish.set(vel.x / hSpeed, 0, vel.z / hSpeed);
    } else {
      wish.copy(this._flatCamFwd);
    }

    // Project wish direction onto pendulum sphere tangent plane
    const wishDotR = wish.dot(rHat);
    wish.addScaledVector(rHat, -wishDotR);
    const tanLen = wish.length();
    if (tanLen > 1e-4) {
      wish.multiplyScalar(1 / tanLen);
    } else {
      wish.copy(this._flatCamFwd);
    }

    // Arc phase: strongest pumping through downswing and bottom trough (rHat.y near -1)
    const belowAnchor = clamp(-rHat.y, 0.0, 1.0); // 1 directly beneath anchor, 0 level with anchor
    const downswingBonus = vel.y < 4.0 ? clamp((6.0 - vel.y) / 18.0, 0.35, 1.25) : 0.32;
    const forwardInputDrive = moveZ > 0.05 ? 0.55 + moveZ * 0.45 : moveMag > 0.1 ? 0.5 : 0.28;

    const currentSpeed = vel.length();
    const speedHeadroom = clamp(
      (SWING_PUMP_MAX_SPEED - currentSpeed) / (SWING_PUMP_MAX_SPEED - SWING_PUMP_MIN_TARGET * 0.4),
      0.0,
      1.0
    );

    // Base tangential swing pump + gravity-assisted trough acceleration
    const basePumpAccel =
      (15.5 + belowAnchor * 18.5 * downswingBonus) * forwardInputDrive * (0.25 + 0.75 * speedHeadroom);

    // Extra responsiveness when starting slow (< 24 m/s) so first swing feels immediately snappy
    const lowSpeedKick = currentSpeed < SWING_PUMP_MIN_TARGET ? (SWING_PUMP_MIN_TARGET - currentSpeed) * 0.85 : 0;
    const totalPumpAccel = (basePumpAccel + lowSpeedKick) * (dualActive ? 1.18 : 1.0);

    vel.addScaledVector(wish, totalPumpAccel * dt);

    // Sync web restLength during whip-out until catch so initial engagement has ZERO position snap!
    const surfaceY = this.getSurfaceHeight(pos.x, pos.z);
    const agl = pos.y - surfaceY;
    const catchProgress = agl < 14.0 && vel.y < -15.0 ? 0.14 : WEB_CATCH_PROGRESS;
    let leftJustCaught = false;
    let rightJustCaught = false;
    if (leftActive && !this.leftWebCaught) {
      const preDistL = pos.distanceTo(s.leftWeb.anchor);
      if (preDistL > s.leftWeb.restLength) {
        s.leftWeb.restLength = preDistL;
      }
      if (s.leftWeb.shootProgress >= catchProgress) {
        this.leftTargetRopeLength = Math.min(this.leftTargetRopeLength, preDistL);
        this.leftWebCaught = true;
        leftJustCaught = true;
      }
    }
    if (rightActive && !this.rightWebCaught) {
      const preDistR = pos.distanceTo(s.rightWeb.anchor);
      if (preDistR > s.rightWeb.restLength) {
        s.rightWeb.restLength = preDistR;
      }
      if (s.rightWeb.shootProgress >= catchProgress) {
        this.rightTargetRopeLength = Math.min(this.rightTargetRopeLength, preDistR);
        this.rightWebCaught = true;
        rightJustCaught = true;
      }
    }

    // 4. Dive-Bomb Energy Conversion -> Massive Slingshot (+18..+28 m/s at bottom of arc!)
    if (this.pendingDiveSlingshot > 0.005) {
      const anyCatch =
        (leftActive && this.leftWebCaught) ||
        (rightActive && this.rightWebCaught);

      if (anyCatch) {
        if (this.initialDiveSlingshot <= 0.005) {
          this.initialDiveSlingshot = this.pendingDiveSlingshot;
        }
        const initialEnergy = clamp(this.initialDiveSlingshot, 0.005, 1.0);
        // Total boost range: +18..+28 m/s for >=0.1 dive energy, smoothly tapering below 0.1 (no deadband!)
        const totalSlingshotBoost =
          initialEnergy >= 0.1
            ? 18.0 + ((initialEnergy - 0.1) / 0.9) * 10.0
            : (initialEnergy / 0.1) * 18.0;

        // Tangential forward direction along travel/camera horizontal projected onto sphere
        const slingDir = this._vecD;
        if (hSpeed > 3.0) {
          slingDir.set(vel.x / hSpeed, 0, vel.z / hSpeed);
        } else {
          slingDir.copy(this._flatCamFwd);
        }
        slingDir.addScaledVector(rHat, -slingDir.dot(rHat));
        const sLen = slingDir.length();
        if (sLen > 1e-4) {
          slingDir.multiplyScalar(1 / sLen);
        } else {
          slingDir.copy(this._flatCamFwd);
        }

        // Immediate 35% punch on catch so pulling out of a 78 m/s dive feels explosive!
        if (!this.diveSlingshotInitialApplied) {
          this.diveSlingshotInitialApplied = true;
          const initialKick = totalSlingshotBoost * 0.35;
          vel.addScaledVector(slingDir, initialKick);
          // Convert excess downward plunge cleanly into horizontal slingshot speed
          if (vel.y < -12.0) {
            const converted = Math.min(-vel.y * 0.42, 16.0);
            vel.y += converted;
            vel.addScaledVector(slingDir, converted * 0.65);
          }
        }

        // Smoothly pour remaining 65% boost across bottom trough of the arc (~0.32s)
        // Dividing by fixed Math.max(0.15, initialDiveSlingshot) eliminates tail acceleration spike!
        const troughFactor = 0.45 + 0.85 * belowAnchor;
        const drain = Math.min(this.pendingDiveSlingshot, dt * 2.8 * troughFactor);
        const burst = (drain / Math.max(0.15, initialEnergy)) * (totalSlingshotBoost * 0.65);
        vel.addScaledVector(slingDir, burst);
        this.pendingDiveSlingshot = Math.max(0, this.pendingDiveSlingshot - drain);
        if (this.pendingDiveSlingshot <= 0.005) {
          this.pendingDiveSlingshot = 0;
          this.initialDiveSlingshot = 0;
        }
        s.diveEnergy = this.pendingDiveSlingshot;

        // Cap absolute slingshot top speed cleanly so Manhattan stays controllable
        const newSpd = vel.length();
        if (newSpd > SWING_SLINGSHOT_MAX_SPEED) {
          vel.multiplyScalar(SWING_SLINGSHOT_MAX_SPEED / newSpd);
        }
      }
    }

    // 5. Carving Around Manhattan Corners (smoothly rotates swing plane around vertical anchor axis)
    if (Math.abs(moveX) > 0.04) {
      // Negative angle around +Y turns RIGHT when moveX > 0 (matches Three.js right-handed basis)
      const carveSpeedFactor = clamp(hSpeed / 20.0, 0.35, 1.35);
      const carveYawRate = -moveX * 1.15 * carveSpeedFactor;
      const dTheta = carveYawRate * dt;
      const cosT = Math.cos(dTheta);
      const sinT = Math.sin(dTheta);

      // Rotate horizontal velocity around vertical axis so swing plane banks smoothly around blocks!
      const oldVx = vel.x;
      const oldVz = vel.z;
      vel.x = oldVx * cosT + oldVz * sinT;
      vel.z = -oldVx * sinT + oldVz * cosT;

      // Subtle lateral carving push along cameraRight projected onto sphere tangent
      const latDir = this._vecD.copy(this._flatCamRight).multiplyScalar(moveX);
      latDir.addScaledVector(rHat, -latDir.dot(rHat));
      const latLen = latDir.length();
      if (latLen > 1e-4) {
        latDir.multiplyScalar(1 / latLen);
        vel.addScaledVector(latDir, (11.5 + hSpeed * 0.28) * Math.abs(moveX) * dt);
      }
    }

    // 6. VR Physical Hand-Pull Pumping (pulling active hand downward along web injects impulse & reels!)
    if (isVrMode) {
      if (leftActive) {
        this.applyVrHandPullPump(s.leftWeb, input.vrLeftHandVelocity, this.vrLeftRelVel, dt);
      }
      if (rightActive) {
        this.applyVrHandPullPump(s.rightWeb, input.vrRightHandVelocity, this.vrRightRelVel, dt);
      }
      // Dual-hand VR slingshot centering pull when both webs taut and ahead
      if (dualActive) {
        const toMid = this._vecD.subVectors(pivot, pos);
        const midLen = toMid.length();
        if (midLen > 3.0) {
          toMid.multiplyScalar(1 / midLen);
          const forwardAlign = toMid.dot(this._flatCamFwd);
          if (forwardAlign > 0.2) {
            vel.addScaledVector(toMid, (9.5 + forwardAlign * 11.0) * dt);
          }
        }
      }
    }

    // 7. Smooth Rope Reeling toward targetRopeLength (<= 18 m/s) + Insomniac Street-Skim Clearance Assist
    const nearStreet = agl < STREET_SKIM_THRESHOLD_AGL && vel.y < 1.5;
    const skimUrgency = nearStreet ? clamp((STREET_SKIM_THRESHOLD_AGL - agl) / 6.3, 0, 1) : 0;
    const skimDownSpeed = nearStreet ? Math.max(0, -vel.y) : 0;
    const targetMinY = surfaceY + STREET_SKIM_TARGET_AGL;

    // Prevent dual-hand VR webs from reeling shorter than the span between their two anchors
    const canReelDual =
      !dualActive ||
      s.leftWeb.restLength + s.rightWeb.restLength >
        s.leftWeb.anchor.distanceTo(s.rightWeb.anchor) + 1.0;

    let leftReeled = false;
    let rightReeled = false;
    if (leftActive && this.leftWebCaught && !leftJustCaught && canReelDual) {
      let effectiveTarget = Math.max(MIN_ROPE_LENGTH, this.leftTargetRopeLength);
      let reelRate = MAX_TARGET_REEL_SPEED;
      if (nearStreet) {
        const safeLen = Math.max(MIN_ROPE_LENGTH, s.leftWeb.anchor.y - targetMinY);
        if (safeLen < effectiveTarget) {
          effectiveTarget = safeLen;
        }
        if (s.leftWeb.restLength > safeLen) {
          const skimRate = clamp(10.0 + skimUrgency * 10.0 + skimDownSpeed * 0.12, 10.0, MAX_SKIM_REEL_SPEED);
          if (skimRate > reelRate) reelRate = skimRate;
        }
      }
      if (s.leftWeb.restLength > effectiveTarget) {
        s.leftWeb.restLength = Math.max(effectiveTarget, s.leftWeb.restLength - reelRate * dt);
        leftReeled = true;
      }
    }
    if (rightActive && this.rightWebCaught && !rightJustCaught && canReelDual) {
      let effectiveTarget = Math.max(MIN_ROPE_LENGTH, this.rightTargetRopeLength);
      let reelRate = MAX_TARGET_REEL_SPEED;
      if (nearStreet) {
        const safeLen = Math.max(MIN_ROPE_LENGTH, s.rightWeb.anchor.y - targetMinY);
        if (safeLen < effectiveTarget) {
          effectiveTarget = safeLen;
        }
        if (s.rightWeb.restLength > safeLen) {
          const skimRate = clamp(10.0 + skimUrgency * 10.0 + skimDownSpeed * 0.12, 10.0, MAX_SKIM_REEL_SPEED);
          if (skimRate > reelRate) reelRate = skimRate;
        }
      }
      if (s.rightWeb.restLength > effectiveTarget) {
        s.rightWeb.restLength = Math.max(effectiveTarget, s.rightWeb.restLength - reelRate * dt);
        rightReeled = true;
      }
    }

    if (nearStreet) {
      // Aerodynamic ground-effect lift + redirect downward speed into thrilling street-skim forward speed
      const liftAccel = (14.0 + skimDownSpeed * 1.45) * skimUrgency * skimUrgency;
      vel.y += liftAccel * dt;

      if (agl < 4.0 && vel.y < -1.5) {
        const skimFactor = clamp((4.0 - agl) / 2.2, 0, 1);
        const redirect = Math.min(-vel.y * 0.35 * skimFactor, 8.0) * dt * 18.0;
        vel.y += redirect;
        const curH = Math.hypot(vel.x, vel.z);
        if (curH > 3.0) {
          vel.x += (vel.x / curH) * redirect * 0.55;
          vel.z += (vel.z / curH) * redirect * 0.55;
        }
      }
    }

    // ALWAYS enforce SWING_SLINGSHOT_MAX_SPEED (74 m/s) while swinging
    const swingSpdSq = vel.lengthSq();
    if (swingSpdSq > SWING_SLINGSHOT_MAX_SPEED * SWING_SLINGSHOT_MAX_SPEED) {
      vel.multiplyScalar(SWING_SLINGSHOT_MAX_SPEED / Math.sqrt(swingSpdSq));
    }

    // 8. Semi-Implicit Euler Position Step
    pos.addScaledVector(vel, dt);

    // 9. Exact Sphere-Constraint Projection (Energy-Conserving Tension Impulse!)
    //    3 Gauss-Seidel passes when dual-hand VR swinging; 1 exact pass for single web.
    const iterations = dualActive ? 3 : 1;
    let leftTaut = false;
    let rightTaut = false;

    for (let iter = 0; iter < iterations; iter++) {
      if (leftActive && this.leftWebCaught) {
        if (this.solveWebSphereConstraint(s.leftWeb, dt, iter === 0, leftReeled)) {
          leftTaut = true;
        }
      }
      if (rightActive && this.rightWebCaught) {
        if (this.solveWebSphereConstraint(s.rightWeb, dt, iter === 0, rightReeled)) {
          rightTaut = true;
        }
      }
    }

    // Update lengths & slack decay when not taut
    if (leftActive) {
      s.leftWeb.currentLength = pos.distanceTo(s.leftWeb.anchor);
      if (!leftTaut) {
        s.leftWeb.tension = damp(s.leftWeb.tension, 0.06, 10.0, dt);
      } else if (s.leftWeb.tension > this.leftSwingActivePeakTension) {
        this.leftSwingActivePeakTension = s.leftWeb.tension;
      }
    }
    if (rightActive) {
      s.rightWeb.currentLength = pos.distanceTo(s.rightWeb.anchor);
      if (!rightTaut) {
        s.rightWeb.tension = damp(s.rightWeb.tension, 0.06, 10.0, dt);
      } else if (s.rightWeb.tension > this.rightSwingActivePeakTension) {
        this.rightSwingActivePeakTension = s.rightWeb.tension;
      }
    }

    // 10. Desktop Graceful High-Apex Auto-Release (never yanks player backward like a dead yo-yo)
    if (!isVrMode && !dualActive && this.swingTime > 0.55) {
      const activeWeb = rightActive ? s.rightWeb : s.leftWeb;
      const dx = pos.x - activeWeb.anchor.x;
      const dy = pos.y - activeWeb.anchor.y;
      const dz = pos.z - activeWeb.anchor.z;
      const horizAhead = dx * this._flatCamFwd.x + dz * this._flatCamFwd.z;
      const dist = Math.hypot(dx, dy, dz);
      // Past high forward upswing (~78 deg ahead of anchor) & starting to stall or climb level with anchor
      if (
        dist > 4.0 &&
        horizAhead > activeWeb.restLength * 0.84 &&
        (dy > -activeWeb.restLength * 0.14 || (vel.y > 1.5 && horizAhead > activeWeb.restLength * 0.92))
      ) {
        this.releaseAllWebsWithLaunch(false);
        this.swingInputWantsAttach = false;
      }
    }
  }

  /**
   * Projects out radial outward velocity & clamps position onto sphere `web.restLength`.
   * Returns true if the web was under tension on this pass.
   */
  private solveWebSphereConstraint(
    web: WebLineState,
    dt: number,
    updateTension: boolean,
    alreadyReeled: boolean
  ): boolean {
    const pos = this.state.position;
    const vel = this.state.velocity;

    const rx = pos.x - web.anchor.x;
    const ry = pos.y - web.anchor.y;
    const rz = pos.z - web.anchor.z;
    const distSq = rx * rx + ry * ry + rz * rz;
    const restLen = Math.max(MIN_ROPE_LENGTH, web.restLength);

    if (distSq < restLen * restLen) {
      // Gentle automatic reel-in of excess slack when flying rapidly upward underneath anchor
      // (skip if stepSwinging already reeled this substep so total reel rate stays <= 18 m/s!)
      if (!alreadyReeled) {
        const dist = Math.sqrt(distSq);
        if (vel.y > 6.0 && dist < restLen - 2.0 && dist > MIN_ROPE_LENGTH + 2.0) {
          web.restLength = Math.max(dist + 1.5, web.restLength - 10.0 * dt);
        }
      }
      return false;
    }

    const dist = Math.sqrt(distSq);
    if (dist < 1e-5) return false;
    const invDist = 1 / dist;
    const rnx = rx * invDist;
    const rny = ry * invDist;
    const rnz = rz * invDist;

    // 1. Project position onto sphere of radius restLength with clamped per-substep correction (NEVER teleports!)
    const excess = dist - restLen;
    const maxCorr = Math.min(1.2, MAX_CONSTRAINT_CORR_SPEED * dt);
    const corr = excess > maxCorr ? maxCorr : excess;
    pos.x -= rnx * corr;
    pos.y -= rny * corr;
    pos.z -= rnz * corr;

    // 2. Project out radial outward velocity (pure energy-conserving tension impulse!)
    const vRad = vel.x * rnx + vel.y * rny + vel.z * rnz;
    if (vRad > 0) {
      vel.x -= rnx * vRad;
      vel.y -= rny * vRad;
      vel.z -= rnz * vRad;
    }

    if (updateTension) {
      // Physical centripetal + gravitational radial tension normalized to [0..1.8]
      const vTanSq = vel.x * vel.x + vel.y * vel.y + vel.z * vel.z;
      const centripetal = vTanSq / Math.max(restLen, 4.0);
      const gravRadial = Math.max(0, -GRAVITY * rny);
      const rawTension = (centripetal + gravRadial) / (GRAVITY * 1.4) + Math.max(0, vRad) / 22.0;
      web.tension = damp(web.tension, clamp(rawTension, 0.18, 1.85), 24.0, dt);
    }

    return true;
  }

  /**
   * VR Physical Hand-Pull Pumping:
   * Pulling active hand downward / away from anchor along the web vector injects
   * direct physical pumping impulse AND reels rope length slightly!
   */
  private applyVrHandPullPump(
    web: WebLineState,
    inputHandVel: THREE.Vector3 | null,
    trackedLocalVel: THREE.Vector3,
    dt: number
  ): void {
    const pos = this.state.position;
    const vel = this.state.velocity;

    // Unit vector from hero toward anchor
    const ax = web.anchor.x - pos.x;
    const ay = web.anchor.y - pos.y;
    const az = web.anchor.z - pos.z;
    const len = Math.hypot(ax, ay, az);
    if (len < 1.5) return;
    const invLen = 1 / len;
    const toAx = ax * invLen;
    const toAy = ay * invLen;
    const toAz = az * invLen;

    // Signal 1: reference-frame-independent tracked local hand delta
    let pullSpeed = -(trackedLocalVel.x * toAx + trackedLocalVel.y * toAy + trackedLocalVel.z * toAz);

    // Signal 2: explicit input VR hand velocity (handles both world-space sim & rig-local XR velocities)
    if (inputHandVel !== null) {
      const heroSpd = vel.length();
      const handSpd = inputHandVel.length();
      // If hero is moving fast and handVel is close to heroVel, subtract heroVel to isolate physical gesture
      let hx = inputHandVel.x;
      let hy = inputHandVel.y;
      let hz = inputHandVel.z;
      if (heroSpd > 3.0 && handSpd > 3.0) {
        const dotVel = (hx * vel.x + hy * vel.y + hz * vel.z) / (heroSpd * handSpd);
        if (dotVel > 0.45) {
          hx -= vel.x;
          hy -= vel.y;
          hz -= vel.z;
        }
      }
      const inputPull = -(hx * toAx + hy * toAy + hz * toAz);
      if (inputPull > pullSpeed) {
        pullSpeed = inputPull;
      }
    }

    // Deadzone (0.45 m/s) avoids micro-tremor jitter while making physical tugs feel super crisp!
    if (pullSpeed <= 0.45) return;

    const effectivePull = clamp(pullSpeed - 0.45, 0, 10.5);

    // 1. Reel rope length slightly
    const reelAmount = effectivePull * 1.45 * dt;
    web.restLength = Math.max(MIN_ROPE_LENGTH, web.restLength - reelAmount);

    // 2. Inject direct physical pumping impulse: tangential forward/up boost + slight anchor pull
    // Tangent along forward camera/velocity direction perpendicular to web
    let tx = this._flatCamFwd.x;
    let ty = 0.25;
    let tz = this._flatCamFwd.z;
    const tDotA = tx * toAx + ty * toAy + tz * toAz;
    tx -= toAx * tDotA;
    ty -= toAy * tDotA;
    tz -= toAz * tDotA;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-4) {
      tx /= tLen;
      ty /= tLen;
      tz /= tLen;
    }

    const impulseMag = effectivePull * 4.8 * dt;
    vel.x += (tx * 0.72 + toAx * 0.28) * impulseMag;
    vel.y += (ty * 0.72 + toAy * 0.28) * impulseMag;
    vel.z += (tz * 0.72 + toAz * 0.28) * impulseMag;

    // Spike physical tension shimmer on the pulled strand!
    web.tension = Math.min(2.0, web.tension + effectivePull * 0.14);
  }

  // -------------------------------------------------------------------------
  // Pillar 2 Physics: Dive Bomb (2.15g, low drag, up to 78 m/s, diveEnergy 0->1)
  // -------------------------------------------------------------------------

  private stepDiving(dt: number, moveMag: number): void {
    const s = this.state;
    const vel = s.velocity;

    // 2.15g downward plunge acceleration
    vel.y -= GRAVITY * DIVE_GRAVITY_MULT * dt;

    // Ultra-low aerodynamic dive drag so terminal speed hits 78 m/s smoothly
    const spdSq = vel.lengthSq();
    if (spdSq > 1.0) {
      const spd = Math.sqrt(spdSq);
      const drag = 0.00055 * spd;
      vel.multiplyScalar(Math.max(0, 1 - drag * dt));
    }

    // Crisp dive steering into Manhattan avenues
    if (moveMag > 0.05) {
      vel.x += this._wishDir.x * 22.0 * dt;
      vel.z += this._wishDir.z * 22.0 * dt;
    }

    // Cap at 78 m/s
    const speed = vel.length();
    if (speed > DIVE_MAX_SPEED) {
      vel.multiplyScalar(DIVE_MAX_SPEED / speed);
    }

    // Ramp diveEnergy 0 -> 1 cleanly as downward speed builds
    const diveSpeedRatio = clamp((-vel.y - 8.0) / 42.0, 0.18, 1.0);
    s.diveEnergy = Math.min(1.0, s.diveEnergy + diveSpeedRatio * 0.92 * dt);

    s.position.addScaledVector(vel, dt);
  }

  // -------------------------------------------------------------------------
  // Pillar 3 Physics: Web-Zip (34 m/s burst, up to 2 charges)
  // -------------------------------------------------------------------------

  private triggerWebZip(): void {
    const s = this.state;

    // Cleanly release active webs / wall grip / glide
    this.releaseAllWebsSilent();
    s.zipCharges = Math.max(0, s.zipCharges - 1);
    s.grounded = false;

    // Forward-slightly-up burst aligned with camera aim
    const pitchUp = clamp(this._camFwd3D.y + 0.24, 0.16, 0.44);
    const horizScale = Math.sqrt(Math.max(0.05, 1.0 - pitchUp * pitchUp));
    const zipDir = this._vecA.set(
      this._flatCamFwd.x * horizScale,
      pitchUp,
      this._flatCamFwd.z * horizScale
    );
    zipDir.normalize();

    const currentSpd = s.velocity.length();
    const burstSpeed = Math.max(WEB_ZIP_SPEED, Math.min(currentSpd * 0.94, 46.0));
    s.velocity.copy(zipDir).multiplyScalar(burstSpeed);

    // Subtle heroic zip-tuck forward spin
    s.airSpinRate.set(-3.2, 0, 0);
    this.transitionState('web-zipping');
    this.events.onWebZip?.(zipDir);
  }

  private stepWebZipping(dt: number, moveMag: number): void {
    const s = this.state;

    // Low gravity during brief zip dash so trajectory cuts cleanly across streets
    s.velocity.y -= GRAVITY * 0.24 * dt;

    if (moveMag > 0.08) {
      s.velocity.x += this._wishDir.x * 12.0 * dt;
      s.velocity.z += this._wishDir.z * 12.0 * dt;
    }

    s.position.addScaledVector(s.velocity, dt);

    if (s.stateTime >= WEB_ZIP_DURATION) {
      this.transitionState('airborne');
    }
  }

  // -------------------------------------------------------------------------
  // Pillar 4 Physics: Point-Launch (Dual Webs -> Rooftop/Spire -> 44 m/s Jump)
  // -------------------------------------------------------------------------

  private startPointLaunch(): void {
    const s = this.state;
    const pt = s.pointTarget;
    if (!pt.valid) return;

    this.releaseAllWebsSilent();
    s.grounded = false;
    s.chargeJump = 0;
    s.zipCharges = MAX_ZIP_CHARGES;

    this.pointLaunchTargetPos.copy(pt.position);
    this.pointLaunchJumpBuffered = false;
    this.perchAnchorActive = false;
    this.pointLaunchStartDist = Math.max(1.0, s.position.distanceTo(this.pointLaunchTargetPos));

    // Fire BOTH webs symmetrically onto the target perch edge!
    const perpX = -this._flatCamFwd.z;
    const perpZ = this._flatCamFwd.x;

    s.leftWeb.active = true;
    s.leftWeb.side = 'left';
    s.leftWeb.anchor.set(
      pt.position.x - perpX * 0.24,
      pt.position.y,
      pt.position.z - perpZ * 0.24
    );
    s.leftWeb.attachNormal.copy(pt.normal);
    s.leftWeb.shootProgress = 0;
    s.leftWeb.tension = 1.0;
    s.leftWeb.currentLength = this.pointLaunchStartDist;
    s.leftWeb.restLength = this.pointLaunchStartDist;

    s.rightWeb.active = true;
    s.rightWeb.side = 'right';
    s.rightWeb.anchor.set(
      pt.position.x + perpX * 0.24,
      pt.position.y,
      pt.position.z + perpZ * 0.24
    );
    s.rightWeb.attachNormal.copy(pt.normal);
    s.rightWeb.shootProgress = 0;
    s.rightWeb.tension = 1.0;
    s.rightWeb.currentLength = this.pointLaunchStartDist;
    s.rightWeb.restLength = this.pointLaunchStartDist;

    this.transitionState('point-launching');
    this.events.onWebShoot?.('left', s.leftWeb.anchor, s.leftWeb.attachNormal);
    this.events.onWebShoot?.('right', s.rightWeb.anchor, s.rightWeb.attachNormal);
    this.events.onPointLaunch?.(this.pointLaunchTargetPos);
  }

  private stepPointLaunching(dt: number, jumpPressed: boolean): void {
    const s = this.state;
    const pos = s.position;
    const target = this.pointLaunchTargetPos;

    // Target arrival spot rests cleanly atop the perch
    const destX = target.x;
    const destY = target.y + 0.08;
    const destZ = target.z;

    const toX = destX - pos.x;
    const toY = destY - pos.y;
    const toZ = destZ - pos.z;
    const dist = Math.hypot(toX, toY, toZ);

    // Allow buffering Jump shortly before reaching the perch for ultra-crisp Insomniac Point-Launch!
    if (jumpPressed && dist <= POINT_LAUNCH_JUMP_WINDOW_DIST * 1.45) {
      this.pointLaunchJumpBuffered = true;
    }

    // Trigger 44 m/s heroic launch near arrival if Jump pressed/buffered!
    if (this.pointLaunchJumpBuffered && dist <= POINT_LAUNCH_JUMP_WINDOW_DIST) {
      this.deactivateWeb(s.leftWeb);
      this.deactivateWeb(s.rightWeb);
      this.pointLaunchJumpBuffered = false;

      // Launch upward+forward at exact 44 m/s!
      const horizLen = Math.hypot(toX, toZ);
      let fwdX = this._flatCamFwd.x;
      let fwdZ = this._flatCamFwd.z;
      if (horizLen > 0.5) {
        fwdX = (toX / horizLen) * 0.6 + this._flatCamFwd.x * 0.4;
        fwdZ = (toZ / horizLen) * 0.6 + this._flatCamFwd.z * 0.4;
        const nLen = Math.hypot(fwdX, fwdZ);
        if (nLen > 1e-4) {
          fwdX /= nLen;
          fwdZ /= nLen;
        }
      }

      // ~33 deg upward soaring launch trajectory at 44 m/s
      const upComp = 0.545;
      const horizComp = Math.sqrt(1 - upComp * upComp);
      s.velocity.set(
        fwdX * horizComp * POINT_LAUNCH_JUMP_SPEED,
        upComp * POINT_LAUNCH_JUMP_SPEED,
        fwdZ * horizComp * POINT_LAUNCH_JUMP_SPEED
      );
      // Clear parapet cleanly on takeoff
      pos.y = Math.max(pos.y, destY + 0.25);

      s.zipCharges = MAX_ZIP_CHARGES;
      s.airSpinRate.set(-6.8, 1.8, 0.8);
      this.transitionState('airborne');
      this.events.onWebRelease?.('left', 16.0);
      this.events.onWebRelease?.('right', 16.0);
      return;
    }

    // Arrived at perch without jump launch -> crouch-perch cleanly!
    if (dist <= POINT_LAUNCH_ARRIVE_DIST || s.stateTime > POINT_LAUNCH_TIMEOUT) {
      const arrivalSpeed = s.velocity.length();
      this.deactivateWeb(s.leftWeb);
      this.deactivateWeb(s.rightWeb);
      this.pointLaunchJumpBuffered = false;

      if (dist <= POINT_LAUNCH_ARRIVE_DIST * 2.5) {
        pos.set(destX, destY, destZ);
        s.velocity.set(0, 0, 0);
        s.grounded = true;
        s.groundNormal.set(0, 1, 0);
        s.zipCharges = MAX_ZIP_CHARGES;
        s.landingImpactSpeed = Math.min(arrivalSpeed * 0.35, 14.0);
        this.perchAnchorActive = true;
        this.perchAnchorPos.set(destX, destY, destZ);
        this.transitionState('perching');
        this.events.onLand?.(pos, s.landingImpactSpeed);
      } else {
        this.transitionState('airborne');
      }
      this.events.onWebRelease?.('left', 0);
      this.events.onWebRelease?.('right', 0);
      return;
    }

    // Rocket directly toward target with subtle parapet-clearing arc loft
    const progress = clamp(1.0 - dist / Math.max(this.pointLaunchStartDist, 1.0), 0, 1);
    const pullSpeed =
      POINT_LAUNCH_MIN_SPEED +
      (POINT_LAUNCH_MAX_SPEED - POINT_LAUNCH_MIN_SPEED) * clamp(s.stateTime * 2.8, 0, 1);

    const invDist = 1 / dist;
    let dirX = toX * invDist;
    let dirY = toY * invDist;
    let dirZ = toZ * invDist;

    // Gentle upward arc crest so hero clears roof parapet ledges cleanly
    const loft = Math.sin(progress * Math.PI) * 0.16 * clamp(dist / 18.0, 0, 1);
    dirY += loft;
    const dLen = Math.hypot(dirX, dirY, dirZ);
    dirX /= dLen;
    dirY /= dLen;
    dirZ /= dLen;

    const stepDist = Math.min(dist, pullSpeed * dt);
    s.velocity.set(dirX * pullSpeed, dirY * pullSpeed, dirZ * pullSpeed);
    pos.x += dirX * stepDist;
    pos.y += dirY * stepDist;
    pos.z += dirZ * stepDist;

    // Keep both webs ultra-taut while pulling in
    s.leftWeb.currentLength = dist;
    s.leftWeb.restLength = dist;
    s.leftWeb.tension = 1.45;
    s.rightWeb.currentLength = dist;
    s.rightWeb.restLength = dist;
    s.rightWeb.tension = 1.45;
  }

  // -------------------------------------------------------------------------
  // Pillar 5 Physics: Insomniac Wall-Run (360° Vertical/Horizontal, Corner-Wrap, Vault & Kick)
  // -------------------------------------------------------------------------

  private attachToWall(
    nx: number,
    nz: number,
    topY: number,
    entrySpeed: number,
    preVx: number,
    preVy: number,
    preVz: number,
    fromSwing: boolean
  ): void {
    const s = this.state;
    const wasGrounded =
      s.grounded || s.state === 'grounded' || s.state === 'landing-roll' || s.state === 'perching';
    this.releaseAllWebsSilent();
    // Clear stale swing hold intent so swinging into a wall never immediately re-fires a web;
    // pressing Swing fresh while wall-running still swings out instantaneously!
    this.swingInputWantsAttach = false;
    this.swingLeftInputWantsAttach = false;
    this.perchAnchorActive = false;
    s.grounded = false;
    s.chargeJump = 0;
    s.zipCharges = MAX_ZIP_CHARGES;
    s.diveEnergy = 0;
    s.airSpinRate.set(0, 0, 0);
    this.wallCornerWrapTimer = 0;
    s.wallRunCornerWrapping = false;

    // Lift cleanly off street/ground when attaching from grounded state so Pass 4's ground snap
    // on the same substep does not immediately cancel 'wall-running' and spam onLand!
    const groundY = this.getSurfaceHeight(s.position.x, s.position.z);
    if (wasGrounded || s.position.y < groundY + 0.35) {
      s.position.y = Math.max(s.position.y, groundY + 0.35);
    }

    const nLen = Math.hypot(nx, nz);
    if (nLen > 1e-5) {
      s.wallNormal.set(nx / nLen, 0, nz / nLen);
    } else {
      s.wallNormal.set(0, 0, 1);
    }
    this.wallBuildingTopY = topY;

    // High-speed momentum carryover from swings/dives/zips onto the facade plane
    const carryCap = fromSwing ? WALL_RUN_CARRY_SWING_MAX : WALL_RUN_CARRY_MAX;
    this.wallRunCarrySpeed = clamp(entrySpeed * 0.78, WALL_RUN_CARRY_MIN, carryCap);

    // Wall-plane horizontal right basis: (-wallNormal) x (+Y) = (nz, 0, -nx)
    const wallRightX = s.wallNormal.z;
    const wallRightZ = -s.wallNormal.x;
    const preVelAlong = preVx * wallRightX + preVz * wallRightZ;
    const wishIntoWall = -(this._wishDir.x * s.wallNormal.x + this._wishDir.z * s.wallNormal.z);
    const wishAlongWall = this._wishDir.x * wallRightX + this._wishDir.z * wallRightZ;
    const camAlong = this._flatCamFwd.x * wallRightX + this._flatCamFwd.z * wallRightZ;

    const sideSign =
      Math.abs(wishAlongWall) > 0.2
        ? wishAlongWall >= 0
          ? 1
          : -1
        : Math.abs(preVelAlong) > 1.5
          ? preVelAlong >= 0
            ? 1
            : -1
          : camAlong >= 0
            ? 1
            : -1;

    // Smart initial mode: pressing forward into facade (or stepping up from ground) -> vertical sprint UP;
    // skimming/moving along facade -> exhilarating horizontal wall-run!
    const strongHorizEntry =
      !wasGrounded &&
      wishIntoWall <= 0.35 &&
      (Math.abs(wishAlongWall) > 0.25 || Math.abs(preVelAlong) > 5.0);
    s.wallRunVertical = wasGrounded
      ? wishIntoWall > 0.25 || Math.abs(wishAlongWall) <= 0.45
      : wishIntoWall > 0.30 || !strongHorizEntry;

    if (s.wallRunVertical) {
      const diagAlong = clamp(wishAlongWall * 10.5 + preVelAlong * 0.22, -11.5, 11.5);
      const upSpeed = clamp(this.wallRunCarrySpeed, 18.0, carryCap);
      s.velocity.set(wallRightX * diagAlong, upSpeed, wallRightZ * diagAlong);
      s.wallTangent.set(wallRightX * diagAlong, upSpeed, wallRightZ * diagAlong);
      if (s.wallTangent.lengthSq() > 1e-4) s.wallTangent.normalize();
      else s.wallTangent.set(0, 1, 0);
      s.wallRunLean = 0;
    } else {
      const horizSpeed = clamp(this.wallRunCarrySpeed, WALL_RUN_CARRY_MIN, carryCap);
      // Preserve upward swing arc smoothly; immediately arrest downward dive sag!
      const initVy = clamp(preVy > 0 ? preVy * 0.45 : Math.max(preVy * 0.1, -1.5), -2.5, 11.0);
      s.velocity.set(wallRightX * sideSign * horizSpeed, initVy, wallRightZ * sideSign * horizSpeed);
      s.wallTangent.set(wallRightX * sideSign, 0, wallRightZ * sideSign);
      s.wallRunLean = -sideSign * 0.45;
    }

    this.strideAccum = 0;
    this.transitionState('wall-running');
    this.events.onWallAttach?.(s.position, s.wallNormal, this.wallRunCarrySpeed);
  }

  private stepWallTraversal(
    dt: number,
    input: InputSnapshot,
    jumpPressed: boolean,
    moveMag: number
  ): void {
    const s = this.state;
    const pos = s.position;
    const vel = s.velocity;

    // 1. Explosive Spider-Man Wall Jump Kick-Off!
    if (jumpPressed) {
      const kickNormal = 16.5;
      const kickUp = 18.5;
      const kickCarry = 9.5;

      vel.x = s.wallNormal.x * kickNormal + this._flatCamFwd.x * kickCarry + vel.x * 0.28;
      vel.y = kickUp + Math.max(0, vel.y * 0.22);
      vel.z = s.wallNormal.z * kickNormal + this._flatCamFwd.z * kickCarry + vel.z * 0.28;

      pos.x += s.wallNormal.x * 0.18;
      pos.z += s.wallNormal.z * 0.18;
      s.zipCharges = MAX_ZIP_CHARGES;
      this.wallReattachCooldown = WALL_REATTACH_COOLDOWN;
      s.airSpinRate.set(-3.8, s.wallNormal.x >= 0 ? 1.4 : -1.4, 0);
      this.events.onWallKick?.(pos, s.wallNormal);
      this.transitionState('airborne');
      return;
    }

    // Advance corner-wrap grace timer
    if (this.wallCornerWrapTimer > 0) {
      this.wallCornerWrapTimer = Math.max(0, this.wallCornerWrapTimer - dt);
      s.wallRunCornerWrapping = this.wallCornerWrapTimer > 0;
    } else {
      s.wallRunCornerWrapping = false;
    }

    // Compute current horizontal run tangent along facade for corner-wrap detection
    const curWallRightX = s.wallNormal.z;
    const curWallRightZ = -s.wallNormal.x;
    const velAlongCur = vel.x * curWallRightX + vel.z * curWallRightZ;
    const tanAlongCur = s.wallTangent.x * curWallRightX + s.wallTangent.z * curWallRightZ;
    const curRunSign =
      Math.abs(velAlongCur) > 1.2
        ? velAlongCur >= 0
          ? 1
          : -1
        : tanAlongCur >= 0
          ? 1
          : -1;
    const runTanX = curWallRightX * curRunSign;
    const runTanZ = curWallRightZ * curRunSign;
    const intoOldWall = -(this._wishDir.x * s.wallNormal.x + this._wishDir.z * s.wallNormal.z);

    // 2. Continuously verify & track real polygon wall facade + Insomniac 90° Corner-Wrap!
    const foundWall = this.probeNearestWall(pos.x, pos.y, pos.z, HERO_RADIUS + WALL_PROBE_EXTRA);
    let alongPastCorner = 0;

    if (!foundWall) {
      // Lost current facade -> probe forward + slightly inward for a 90° skyscraper corner wrap!
      if (
        s.state === 'wall-running' &&
        !s.wallRunVertical &&
        intoOldWall >= -0.45 &&
        this.probeCornerWrap(pos.x, pos.y, pos.z, s.wallNormal.x, s.wallNormal.z, runTanX, runTanZ)
      ) {
        this.applyCornerWrap(
          this.cornerWrapNx,
          this.cornerWrapNz,
          this.cornerWrapCx,
          this.cornerWrapCz,
          this.cornerWrapTopY,
          true
        );
      } else {
        // True gap between buildings -> launch gracefully with heroic upward carry for seamless web-swinging!
        vel.y = Math.max(vel.y, 4.5);
        this.wallReattachCooldown = 0.16;
        this.transitionState('airborne');
        return;
      }
    } else {
      const dotOld = s.wallNormal.x * this.wallContactNx + s.wallNormal.z * this.wallContactNz;
      if (dotOld > 0.35) {
        // Check whether horizontal wall-runner just stepped past the corner vertex of the current facade!
        alongPastCorner =
          (pos.x - this.wallContactClosestX) * runTanX +
          (pos.z - this.wallContactClosestZ) * runTanZ;

        if (
          s.state === 'wall-running' &&
          !s.wallRunVertical &&
          this.wallCornerWrapTimer <= 0.1 &&
          alongPastCorner > 0.22 &&
          intoOldWall >= -0.45 &&
          this.probeCornerWrap(pos.x, pos.y, pos.z, s.wallNormal.x, s.wallNormal.z, runTanX, runTanZ)
        ) {
          this.applyCornerWrap(
            this.cornerWrapNx,
            this.cornerWrapNz,
            this.cornerWrapCx,
            this.cornerWrapCz,
            this.cornerWrapTopY,
            true
          );
          alongPastCorner = 0;
        } else {
          // Smoothly align wallNormal for multi-facet curved/chamfered Manhattan towers
          s.wallNormal.x = damp(s.wallNormal.x, this.wallContactNx, 28.0, dt);
          s.wallNormal.z = damp(s.wallNormal.z, this.wallContactNz, 28.0, dt);
          s.wallNormal.y = 0;
          const nLen = s.wallNormal.length();
          if (nLen > 1e-4) s.wallNormal.multiplyScalar(1 / nLen);
          this.wallBuildingTopY = this.wallContactTopY;
        }
      } else if (
        s.state === 'wall-running' &&
        !s.wallRunVertical &&
        this.wallCornerWrapTimer <= 0.1 &&
        intoOldWall >= -0.45 &&
        Math.abs(dotOld) < 0.72 &&
        Math.abs(runTanX * this.wallContactNx + runTanZ * this.wallContactNz) > 0.2
      ) {
        // Direct 90° perpendicular facade transition (outside convex OR inside concave building corner)
        const isConvex = runTanX * this.wallContactNx + runTanZ * this.wallContactNz > 0.2;
        this.applyCornerWrap(
          this.wallContactNx,
          this.wallContactNz,
          this.wallContactClosestX,
          this.wallContactClosestZ,
          this.wallContactTopY,
          isConvex
        );
      } else {
        s.wallNormal.set(this.wallContactNx, 0, this.wallContactNz);
        this.wallBuildingTopY = this.wallContactTopY;
      }
    }

    // 3. Automatic Fluid Rooftop Ledge Vault when reaching topY!
    if (pos.y + 1.05 >= this.wallBuildingTopY && (vel.y > -1.5 || s.wallRunVertical)) {
      this.triggerRooftopLedgeVault();
      return;
    }

    // 4. Compute wall-plane basis: wallRight = (-wallNormal) x (+Y) = (nz, 0, -nx)
    const wallRightX = s.wallNormal.z;
    const wallRightZ = -s.wallNormal.x;

    // Project camera-space wish input onto wall plane
    const intoWall = -(this._wishDir.x * s.wallNormal.x + this._wishDir.z * s.wallNormal.z);
    const alongWall = this._wishDir.x * wallRightX + this._wishDir.z * wallRightZ;

    // Stepping deliberately away from wall while looking outward detaches smoothly
    // (guarded during corner-wrap grace so old camera direction never drops a corner wrap!)
    if (intoWall < -0.68 && !input.sprintHeld && this.wallCornerWrapTimer <= 0) {
      vel.x = s.wallNormal.x * 6.5 + this._wishDir.x * 6.0;
      vel.y = Math.max(vel.y * 0.4, 3.5);
      vel.z = s.wallNormal.z * 6.5 + this._wishDir.z * 6.0;
      this.wallReattachCooldown = WALL_REATTACH_COOLDOWN;
      this.transitionState('airborne');
      return;
    }

    // 5. Stay in exhilarating Wall-Running while moving; ONLY enter Wall-Crawling when genuinely stopped!
    const activelyMoving = moveMag >= 0.08 || input.sprintHeld || this.wallCornerWrapTimer > 0;
    const shouldDropToCrawl =
      moveMag < 0.08 && this.wallRunCarrySpeed < 4.5 && !input.sprintHeld && this.wallCornerWrapTimer <= 0;

    if (!shouldDropToCrawl) {
      if (s.state !== 'wall-running') {
        this.wallRunCarrySpeed = Math.max(this.wallRunCarrySpeed, WALL_RUN_HORIZ_SPEED * 0.9);
        this.transitionState('wall-running');
      }

      // Smart Vertical / Diagonal vs Horizontal Wall-Run mode selection (with hysteresis against flicker)
      if (this.wallCornerWrapTimer > 0) {
        s.wallRunVertical = false;
      } else if (activelyMoving) {
        const wantHoriz = Math.abs(alongWall) > 0.25 && intoWall <= 0.35;
        if (s.wallRunVertical) {
          if (wantHoriz && intoWall <= 0.30) {
            s.wallRunVertical = false;
          }
        } else {
          if (intoWall > 0.35 || (Math.abs(alongWall) <= 0.20 && moveMag >= 0.08 && intoWall >= -0.05)) {
            s.wallRunVertical = true;
          }
        }
      }

      if (s.wallRunVertical) {
        // Vertical / Diagonal Skyscraper Sprint UP (19..25+ m/s upward + responsive lateral steering!)
        const vertCruise =
          WALL_RUN_VERT_SPEED *
          clamp(0.95 + Math.max(0, intoWall) * 0.12, 0.95, 1.07) *
          (input.sprintHeld ? 1.08 : 1.0);

        if (activelyMoving) {
          // Decay high-speed entry carry gracefully over ~1.4s toward exhilarating cruise speed
          this.wallRunCarrySpeed = damp(this.wallRunCarrySpeed, vertCruise, 1.65, dt);
        } else {
          this.wallRunCarrySpeed = damp(this.wallRunCarrySpeed, 0, 5.5, dt);
        }

        const targetVy = activelyMoving
          ? clamp(this.wallRunCarrySpeed, 19.0, WALL_RUN_CARRY_MAX)
          : this.wallRunCarrySpeed;
        const targetAlong = activelyMoving ? alongWall * 11.5 : 0;

        vel.x = damp(vel.x, wallRightX * targetAlong, 16.0, dt);
        vel.y = damp(vel.y, targetVy, 16.0, dt);
        vel.z = damp(vel.z, wallRightZ * targetAlong, 16.0, dt);

        s.wallTangent.set(wallRightX * targetAlong, Math.max(targetVy, 1.0), wallRightZ * targetAlong);
        if (s.wallTangent.lengthSq() > 1e-4) s.wallTangent.normalize();
        s.wallRunLean = damp(s.wallRunLean ?? 0, 0, 10.0, dt);
      } else {
        // Horizontal Wall-Run across glass facades (18..24+ m/s, zero downward gravity sag!)
        let sideDir: number;
        if (this.wallCornerWrapTimer > 0 || Math.abs(alongWall) < 0.15) {
          const curSignDot = s.wallTangent.x * wallRightX + s.wallTangent.z * wallRightZ;
          sideDir =
            Math.abs(curSignDot) > 0.1
              ? curSignDot >= 0
                ? 1
                : -1
              : vel.x * wallRightX + vel.z * wallRightZ >= 0
                ? 1
                : -1;
        } else {
          sideDir = alongWall >= 0 ? 1 : -1;
        }

        const horizCruise =
          WALL_RUN_HORIZ_SPEED *
          clamp(0.97 + Math.abs(alongWall) * 0.08, 0.97, 1.05) *
          (input.sprintHeld ? 1.12 : 1.0);

        if (activelyMoving) {
          // Decay high-speed entry carry gracefully over ~1.4s toward exhilarating cruise speed
          this.wallRunCarrySpeed = damp(this.wallRunCarrySpeed, horizCruise, 1.65, dt);
        } else {
          this.wallRunCarrySpeed = damp(this.wallRunCarrySpeed, 0, 5.5, dt);
        }

        const speedMag = activelyMoving
          ? clamp(this.wallRunCarrySpeed, 18.0, WALL_RUN_CARRY_MAX)
          : this.wallRunCarrySpeed;
        const targetAlong = sideDir * speedMag;

        // Gentle vertical pitch control from camera pitch & wishDir (-2.5..+11.0 m/s) — NEVER sags!
        let targetVy = 0;
        if (activelyMoving) {
          const pitchDrive = clamp(this._camFwd3D.y, -0.55, 0.85);
          const rawVy = intoWall * 10.5 + pitchDrive * 8.5 + (input.sprintHeld ? 1.2 : 0.4);
          targetVy = clamp(rawVy, -2.5, 11.0);
        }

        vel.x = damp(vel.x, wallRightX * targetAlong, 15.0, dt);
        vel.y = damp(vel.y, targetVy, 12.0, dt);
        vel.z = damp(vel.z, wallRightZ * targetAlong, 15.0, dt);

        s.wallTangent.set(wallRightX * sideDir, 0, wallRightZ * sideDir);
        // Signed lateral lean: +1 when wall is on hero's right (sideDir = -1), -1 when wall is on hero's left (sideDir = +1)
        s.wallRunLean = damp(s.wallRunLean ?? 0, -sideDir, 10.0, dt);
      }
    } else {
      // Precision Wall-Crawling / Stationary Spider-Cling
      if (s.state !== 'wall-crawling') {
        this.transitionState('wall-crawling');
      }
      this.wallRunCarrySpeed = 0;
      s.wallRunVertical = true;
      const crawlUp = clamp(intoWall * WALL_CRAWL_SPEED, -WALL_CRAWL_SPEED, WALL_CRAWL_SPEED);
      const crawlSide = clamp(alongWall * WALL_CRAWL_SPEED, -WALL_CRAWL_SPEED, WALL_CRAWL_SPEED);
      vel.x = damp(vel.x, wallRightX * crawlSide, 20.0, dt);
      vel.y = damp(vel.y, crawlUp, 20.0, dt);
      vel.z = damp(vel.z, wallRightZ * crawlSide, 20.0, dt);
      s.wallRunLean = damp(s.wallRunLean ?? 0, 0, 12.0, dt);
    }

    // Remove any residual normal component and maintain crisp facade adherence (HERO_WALL_STANDOFF)
    const vDotN = vel.x * s.wallNormal.x + vel.z * s.wallNormal.z;
    vel.x -= s.wallNormal.x * vDotN;
    vel.z -= s.wallNormal.z * vDotN;

    pos.addScaledVector(vel, dt);

    // Crisp zero-jitter standoff adherence along current facade (skip while stepping off a corner vertex)
    if (Number.isFinite(this.wallContactDist) && alongPastCorner <= 0.15) {
      const distErr = this.wallContactDist - HERO_WALL_STANDOFF;
      if (Math.abs(distErr) > 0.004) {
        const maxStep = 14.0 * dt;
        const corr = clamp(distErr * (1 - Math.exp(-22.0 * dt)), -maxStep, maxStep);
        pos.x -= s.wallNormal.x * corr;
        pos.z -= s.wallNormal.z * corr;
      }
    }

    // Step down cleanly to ground if running down to street level
    const surfaceY = this.getSurfaceHeight(pos.x, pos.z);
    if (pos.y <= surfaceY + 0.15 && vel.y <= 0.1) {
      pos.y = surfaceY;
      vel.y = 0;
      s.grounded = true;
      this.transitionState('grounded');
      return;
    }

    // Wall-run footsteps
    const wallSpd = vel.length();
    if (wallSpd > 2.2) {
      this.strideAccum += wallSpd * dt;
      if (this.strideAccum >= WALL_STRIDE_DIST) {
        this.strideAccum -= WALL_STRIDE_DIST;
        this.events.onFootstep?.(pos, true);
      }
    }
  }

  /**
   * Probes forward + slightly inward (`pos + tangent * 0.65 - wallNormal * 1.15`) around a
   * skyscraper's 90° corner to find a perpendicular continuation facade on the same building
   * or a flush adjacent facade. Zero allocations.
   */
  private probeCornerWrap(
    px: number,
    py: number,
    pz: number,
    oldNx: number,
    oldNz: number,
    tanX: number,
    tanZ: number
  ): boolean {
    const probeX = px + tanX * 0.65 - oldNx * 1.15;
    const probeZ = pz + tanZ * 0.65 - oldNz * 1.15;

    const count = this.world.queryBuildingsNear(probeX, probeZ, 6.0, this.nearbyBuildings);
    let found = false;
    let bestScore = Infinity;
    let bestNx = 0;
    let bestNz = 1;
    let bestCx = 0;
    let bestCz = 0;
    let bestTopY = 0;

    for (let i = 0; i < count; i++) {
      const b = this.nearbyBuildings[i];
      if (py >= b.topY - 0.35 || py + HERO_HEIGHT <= b.groundY + 0.15) continue;

      if (
        probeX < b.minX - 2.4 ||
        probeX > b.maxX + 2.4 ||
        probeZ < b.minZ - 2.4 ||
        probeZ > b.maxZ + 2.4
      ) {
        continue;
      }

      const ring = resolveColliderRing(b, this.fallbackRing);
      if (!ring) continue;

      const n = ring.length >> 1;
      if (n < 3) continue;
      const area2 = computeRingArea2(ring, n);
      if (Math.abs(area2) < 1e-4) continue;
      const sign = area2 > 0 ? 1 : -1;

      for (let ei = 0; ei < n; ei++) {
        const ej = ei + 1 < n ? ei + 1 : 0;
        const ax = ring[ei * 2];
        const az = ring[ei * 2 + 1];
        const bx = ring[ej * 2];
        const bz = ring[ej * 2 + 1];

        const ex = bx - ax;
        const ez = bz - az;
        const edgeLenSq = ex * ex + ez * ez;
        if (edgeLenSq < 0.04) continue;

        const invLen = sign / Math.sqrt(edgeLenSq);
        const enx = ez * invLen;
        const enz = -ex * invLen;

        // Require genuinely rotated corner facade facing forward along previous run direction
        const dotOld = enx * oldNx + enz * oldNz;
        if (Math.abs(dotOld) >= 0.72) continue;
        const dotTan = enx * tanX + enz * tanZ;
        if (dotTan <= 0.22) continue;

        // Closest point on edge to corner probe point
        let tProbe = ((probeX - ax) * ex + (probeZ - az) * ez) / edgeLenSq;
        if (tProbe < 0) tProbe = 0;
        else if (tProbe > 1) tProbe = 1;
        const pCx = ax + ex * tProbe;
        const pCz = az + ez * tProbe;

        const dProbeSq = (probeX - pCx) * (probeX - pCx) + (probeZ - pCz) * (probeZ - pCz);
        if (dProbeSq > 2.25 * 2.25) continue;

        // Closest point on edge to current hero position (keeps wrap transition silky smooth!)
        let tPos = ((px - ax) * ex + (pz - az) * ez) / edgeLenSq;
        if (tPos < 0) tPos = 0;
        else if (tPos > 1) tPos = 1;
        const hCx = ax + ex * tPos;
        const hCz = az + ez * tPos;

        const dHeroSq = (px - hCx) * (px - hCx) + (pz - hCz) * (pz - hCz);
        if (dHeroSq > 2.4 * 2.4) continue;

        // Blend point slightly past the corner vertex along the new facade edge
        const anchorCx = hCx + (pCx - hCx) * 0.55;
        const anchorCz = hCz + (pCz - hCz) * 0.55;
        const snapX = anchorCx + enx * HERO_WALL_STANDOFF;
        const snapZ = anchorCz + enz * HERO_WALL_STANDOFF;
        if (pointInRing2D(snapX, snapZ, ring, n)) continue;

        const score = dProbeSq + dHeroSq * 0.5;
        if (score < bestScore) {
          bestScore = score;
          bestNx = enx;
          bestNz = enz;
          bestCx = anchorCx;
          bestCz = anchorCz;
          bestTopY = b.topY;
          found = true;
        }
      }
    }

    if (found) {
      this.cornerWrapNx = bestNx;
      this.cornerWrapNz = bestNz;
      this.cornerWrapCx = bestCx;
      this.cornerWrapCz = bestCz;
      this.cornerWrapTopY = bestTopY;
    }
    return found;
  }

  private applyCornerWrap(
    newNx: number,
    newNz: number,
    anchorCx: number,
    anchorCz: number,
    newTopY: number,
    isConvex: boolean
  ): void {
    const s = this.state;
    const pos = s.position;
    const vel = s.velocity;

    const oldNx = s.wallNormal.x;
    const oldNz = s.wallNormal.z;

    const newWallRightX = newNz;
    const newWallRightZ = -newNx;

    // Outside convex 90° corner wraps toward -oldNormal; inside concave corner wraps toward +oldNormal
    const desiredX = isConvex ? -oldNx : oldNx;
    const desiredZ = isConvex ? -oldNz : oldNz;
    const wrapSign = desiredX * newWallRightX + desiredZ * newWallRightZ >= 0 ? 1 : -1;
    const newTanX = newWallRightX * wrapSign;
    const newTanZ = newWallRightZ * wrapSign;

    // Snap cleanly to HERO_WALL_STANDOFF on the new facade
    pos.x = anchorCx + newNx * HERO_WALL_STANDOFF;
    pos.z = anchorCz + newNz * HERO_WALL_STANDOFF;

    // Rotate horizontal velocity onto new facade tangent preserving >= 94% speed!
    const oldHorizSpd = Math.hypot(vel.x, vel.z);
    const preservedSpd = Math.max(
      oldHorizSpd * 0.94,
      Math.min(this.wallRunCarrySpeed * 0.94, WALL_RUN_CARRY_MAX),
      WALL_RUN_HORIZ_SPEED * 0.92
    );
    vel.x = newTanX * preservedSpd;
    vel.z = newTanZ * preservedSpd;
    vel.y = clamp(vel.y, -2.5, 11.0);

    this.wallRunCarrySpeed = Math.max(this.wallRunCarrySpeed * 0.94, preservedSpd);
    s.wallNormal.set(newNx, 0, newNz);
    s.wallTangent.set(newTanX, 0, newTanZ);
    s.wallRunVertical = false;
    this.wallBuildingTopY = newTopY;
    this.wallContactNx = newNx;
    this.wallContactNz = newNz;
    this.wallContactTopY = newTopY;
    this.wallContactDist = HERO_WALL_STANDOFF;
    this.wallContactClosestX = anchorCx;
    this.wallContactClosestZ = anchorCz;
    this.wallCornerWrapTimer = WALL_CORNER_WRAP_DURATION;
    s.wallRunCornerWrapping = true;
  }

  private triggerRooftopLedgeVault(): void {
    const s = this.state;
    const pos = s.position;

    // Vault fluidly UP and OVER the skyscraper parapet onto the rooftop!
    pos.y = this.wallBuildingTopY + 0.16;
    pos.x -= s.wallNormal.x * 0.72;
    pos.z -= s.wallNormal.z * 0.72;

    s.velocity.set(
      -s.wallNormal.x * 14.5 + s.velocity.x * 0.22,
      11.5,
      -s.wallNormal.z * 14.5 + s.velocity.z * 0.22
    );
    s.airSpinRate.set(-4.2, 0, 0);
    s.zipCharges = MAX_ZIP_CHARGES;
    this.wallReattachCooldown = 0.28;
    this.events.onWallVault?.(pos, s.wallNormal);
    this.transitionState('airborne');
  }

  // -------------------------------------------------------------------------
  // Pillar 6 Physics: Web-Wings Glide (~34 m/s + Bank Steering + Avenue Updrafts!)
  // -------------------------------------------------------------------------

  private stepGliding(dt: number, moveX: number, moveZ: number): void {
    const s = this.state;
    const vel = s.velocity;

    // 1. Horizontal heading & speed
    let hSpd = Math.hypot(vel.x, vel.z);
    let dirX = this._flatCamFwd.x;
    let dirZ = this._flatCamFwd.z;
    if (hSpd > 2.5) {
      dirX = vel.x / hSpd;
      dirZ = vel.z / hSpd;
    } else {
      hSpd = 22.0;
    }

    // 2. Smooth bank steering around Manhattan corners + subtle camera-alignment assist
    if (Math.abs(moveX) > 0.04) {
      const dYaw = -moveX * GLIDE_BANK_TURN_RATE * dt;
      const c = Math.cos(dYaw);
      const sn = Math.sin(dYaw);
      const nx = dirX * c + dirZ * sn;
      const nz = -dirX * sn + dirZ * c;
      dirX = nx;
      dirZ = nz;
    } else {
      // Gentle heading alignment toward camera look when flying hands-off
      const alignBlend = 1 - Math.exp(-1.8 * dt);
      dirX += (this._flatCamFwd.x - dirX) * alignBlend;
      dirZ += (this._flatCamFwd.z - dirZ) * alignBlend;
      const dLen = Math.hypot(dirX, dirZ);
      if (dLen > 1e-4) {
        dirX /= dLen;
        dirZ /= dLen;
      }
    }

    // 3. Pitch control (moveZ > 0 dives for speed, moveZ < 0 flares for lift)
    const pitchCmd = clamp(moveZ, -1, 1);
    const targetCruise = clamp(GLIDE_CRUISE_SPEED + pitchCmd * 12.0, GLIDE_MIN_SPEED, GLIDE_MAX_SPEED);
    hSpd = damp(hSpd, targetCruise, pitchCmd > 0 ? 1.85 : 1.15, dt);

    // 4. Lift-to-drag vertical balance (~10:1 aerodynamic glide ratio at 34 m/s cruise!)
    const speedLiftRatio = clamp(hSpd / GLIDE_CRUISE_SPEED, 0.45, 1.5);
    const baseSink = -2.85 + (speedLiftRatio - 1.0) * 1.4;
    const pitchVert = -pitchCmd * 7.8; // push forward = steeper glide, pull back = flare
    const flareClimb = pitchCmd < -0.2 && hSpd > 26.0 ? -pitchCmd * 4.5 : 0;

    // 5. Manhattan Avenue Updraft Wind Tunnels (real canyon Venturi + avenue jet-streams!)
    const updraft = this.computeManhattanWindTunnelUpdraft(s.position, dirX, dirZ);
    const targetVy = baseSink + pitchVert + flareClimb + updraft.liftSpeed;

    // Tailwind boost inside Manhattan avenue wind tunnels!
    if (updraft.tailwindAccel > 0) {
      hSpd = Math.min(GLIDE_MAX_SPEED, hSpd + updraft.tailwindAccel * dt);
    }

    vel.x = dirX * hSpd;
    vel.z = dirZ * hSpd;
    vel.y = damp(vel.y, targetVy, 3.6, dt);

    s.position.addScaledVector(vel, dt);
  }

  private readonly _updraftOut = { liftSpeed: 0, tailwindAccel: 0 };

  /**
   * Computes authentic Manhattan avenue wind-tunnel & skyscraper Venturi updrafts
   * using real nearby building geometry + Manhattan's 29° avenue grid axis!
   */
  private computeManhattanWindTunnelUpdraft(
    pos: THREE.Vector3,
    dirX: number,
    dirZ: number
  ): { liftSpeed: number; tailwindAccel: number } {
    const out = this._updraftOut;
    out.liftSpeed = 0;
    out.tailwindAccel = 0;

    // Query buildings flanking the glide corridor (~52m radius)
    const count = this.world.queryBuildingsNear(pos.x, pos.z, 52.0, this.nearbyBuildings);
    if (count === 0) return out;

    const rightX = -dirZ;
    const rightZ = dirX;

    let leftTall = 0;
    let rightTall = 0;
    let maxNearbyHeight = 0;

    for (let i = 0; i < count; i++) {
      const b = this.nearbyBuildings[i];
      const bHeight = b.topY - b.groundY;
      if (bHeight < 24.0) continue;
      // Building must reach at least near player altitude to channel urban wind canyon
      if (b.topY < pos.y - 18.0) continue;

      if (bHeight > maxNearbyHeight) maxNearbyHeight = bHeight;

      const dx = b.cx - pos.x;
      const dz = b.cz - pos.z;
      const side = dx * rightX + dz * rightZ;
      if (side < -4.0) leftTall++;
      else if (side > 4.0) rightTall++;
    }

    // 1. Canyon Venturi Updraft: flanked on BOTH sides by tall Manhattan towers!
    if (leftTall > 0 && rightTall > 0) {
      const canyonDensity = clamp((leftTall + rightTall) / 6.0, 0.35, 1.0);
      const towerScale = clamp(maxNearbyHeight / 120.0, 0.45, 1.25);
      // Alignment with Manhattan avenue corridor boosts Venturi jet-stream!
      const aveAlign = Math.abs(dirX * AVE_DIR_X + dirZ * AVE_DIR_Z);
      const crossAlign = Math.abs(dirX * -AVE_DIR_Z + dirZ * AVE_DIR_X);
      const corridorAlign = Math.max(aveAlign, crossAlign * 0.72);

      out.liftSpeed = (2.8 + canyonDensity * 3.0 * towerScale) * (0.55 + 0.45 * corridorAlign);
      out.tailwindAccel = (3.0 + canyonDensity * 5.2) * corridorAlign;
    } else if (leftTall > 0 || rightTall > 0) {
      // 2. Facade thermal shear when skimming alongside a supertall tower
      const shear = clamp(maxNearbyHeight / 140.0, 0.2, 0.85);
      out.liftSpeed = 2.6 * shear;
      out.tailwindAccel = 2.2 * shear;
    }

    return out;
  }

  // -------------------------------------------------------------------------
  // Pillar 7 Physics: Grounded Sprint, Charge Jump, Perching & Landing Roll
  // -------------------------------------------------------------------------

  private stepGrounded(
    dt: number,
    input: InputSnapshot,
    jumpPressed: boolean,
    jumpReleased: boolean,
    moveMag: number
  ): void {
    const s = this.state;
    const pos = s.position;
    const vel = s.velocity;

    // 1. Landing-roll brief recovery (preserves forward momentum smoothly into sprint!)
    if (s.state === 'landing-roll') {
      const rollSpeed = Math.max(8.5, Math.hypot(vel.x, vel.z));
      if (moveMag > 0.1) {
        vel.x = damp(vel.x, this._wishDir.x * rollSpeed, 8.0, dt);
        vel.z = damp(vel.z, this._wishDir.z * rollSpeed, 8.0, dt);
      } else {
        vel.x = damp(vel.x, 0, 4.5, dt);
        vel.z = damp(vel.z, 0, 4.5, dt);
      }
      vel.y = 0;
      pos.addScaledVector(vel, dt);

      if (jumpPressed) {
        this.executeGroundJump(0.25);
        return;
      }
      if (s.stateTime >= LANDING_ROLL_DURATION) {
        this.transitionState('grounded');
      }
      return;
    }

    // 2. Charge Jump (hold Jump to build chargeJump 0->1, release launches up to 22m high!)
    if (input.jumpHeld) {
      s.chargeJump = Math.min(1.0, s.chargeJump + dt / CHARGE_JUMP_TIME);
    } else if (jumpReleased && s.chargeJump > 0) {
      this.executeGroundJump(s.chargeJump);
      return;
    } else if (jumpPressed) {
      // Single-frame synthetic tap (jumpPressed true without held duration)
      this.executeGroundJump(0);
      return;
    } else if (s.chargeJump > 0) {
      // Released between frames
      this.executeGroundJump(s.chargeJump);
      return;
    }

    // 3. Perching auto-exit on movement input
    if (s.state === 'perching') {
      if (moveMag > 0.18) {
        this.perchAnchorActive = false;
        this.transitionState('grounded');
      } else {
        vel.x = damp(vel.x, 0, 22.0, dt);
        vel.z = damp(vel.z, 0, 22.0, dt);
        vel.y = 0;
        pos.addScaledVector(vel, dt);
        return;
      }
    }

    // 4. Responsive Superhero Ground Run / Sprint (12.6 m/s sprint!)
    //    Slow slightly while crouching to charge jump
    const chargeSlow = 1.0 - s.chargeJump * 0.55;
    const maxSpeed =
      (input.sprintHeld
        ? GROUND_SPRINT_SPEED
        : moveMag > 0.72
          ? GROUND_RUN_SPEED
          : GROUND_WALK_SPEED) * chargeSlow;

    const targetVx = this._wishDir.x * maxSpeed;
    const targetVz = this._wishDir.z * maxSpeed;

    const accel = moveMag > 0.05 ? GROUND_ACCEL : GROUND_DECEL;
    const dvx = targetVx - vel.x;
    const dvz = targetVz - vel.z;
    const dvLen = Math.hypot(dvx, dvz);
    const maxStep = accel * dt;

    if (dvLen <= maxStep) {
      vel.x = targetVx;
      vel.z = targetVz;
    } else if (dvLen > 1e-6) {
      const ratio = maxStep / dvLen;
      vel.x += dvx * ratio;
      vel.z += dvz * ratio;
    }

    // Project horizontal velocity onto terrain slope when walking hills
    if (!this.groundWasRoof && s.groundNormal.y > 0.5 && s.groundNormal.y < 0.999) {
      const slopeVy = -(vel.x * s.groundNormal.x + vel.z * s.groundNormal.z) / s.groundNormal.y;
      vel.y = clamp(slopeVy, -10.0, 10.0);
    } else {
      vel.y = 0;
    }

    pos.addScaledVector(vel, dt);

    // Footsteps
    const hSpd = Math.hypot(vel.x, vel.z);
    if (hSpd > 1.2) {
      this.strideAccum += hSpd * dt;
      if (this.strideAccum >= GROUND_STRIDE_DIST) {
        this.strideAccum -= GROUND_STRIDE_DIST;
        this.events.onFootstep?.(pos, false);
      }
    } else {
      this.strideAccum = 0;
      // Automatic crouch-perch on narrow spires / high rooftop ledges when standing still!
      if (
        this.groundWasRoof &&
        s.altitudeAGL > 9.0 &&
        s.chargeJump < 0.05 &&
        (this.groundBuildingMinSpan < 6.0 || this.groundEdgeDist < 1.1)
      ) {
        this.transitionState('perching');
      }
    }
  }

  private executeGroundJump(charge: number): void {
    const s = this.state;
    const clampedCharge = clamp(charge, 0, 1);

    // Smooth non-linear charge curve: tap = 15.2 m/s (~4.4m), full charge = 34.15 m/s (exact 22m high!)
    const shaped = Math.pow(clampedCharge, 0.85);
    const jumpVy = TAP_JUMP_VELOCITY + (CHARGE_JUMP_MAX_VELOCITY - TAP_JUMP_VELOCITY) * shaped;

    s.velocity.y = jumpVy;
    // Athletic forward launch impulse when charging jump while running
    if (this._wishDir.lengthSq() > 0.04) {
      const fwdBoost = 3.5 + shaped * 8.5;
      s.velocity.x += this._wishDir.x * fwdBoost;
      s.velocity.z += this._wishDir.z * fwdBoost;
    }

    s.grounded = false;
    s.chargeJump = 0;
    this.perchAnchorActive = false;
    this.coyoteTimer = 0;
    s.position.y += 0.08;
    if (shaped > 0.55) {
      s.airSpinRate.set(-3.0 * shaped, 0, 0);
    }
    this.transitionState('airborne');
  }

  // -------------------------------------------------------------------------
  // Airborne Freefall Kinematics
  // -------------------------------------------------------------------------

  private stepAirborne(
    dt: number,
    input: InputSnapshot,
    jumpPressed: boolean,
    moveMag: number
  ): void {
    const s = this.state;
    const vel = s.velocity;

    // Coyote-time jump right after sprinting off a rooftop edge!
    if (jumpPressed && this.coyoteTimer > 0) {
      this.executeGroundJump(0.15);
      return;
    }

    vel.y -= GRAVITY * dt;

    // Natural quadratic air drag (keeps terminal velocity crisp ~54 m/s without dive)
    const spdSq = vel.lengthSq();
    if (spdSq > 1.0) {
      const spd = Math.sqrt(spdSq);
      const drag = 0.0022 * spd;
      vel.multiplyScalar(Math.max(0, 1 - drag * dt));
    }

    // Responsive mid-air steering
    if (moveMag > 0.05) {
      const airAccel = input.sprintHeld ? 16.0 : 12.5;
      vel.x += this._wishDir.x * airAccel * dt;
      vel.z += this._wishDir.z * airAccel * dt;
    }

    s.position.addScaledVector(vel, dt);
  }

  // -------------------------------------------------------------------------
  // Exact 3D Collision Solver (Buildings, Rooftops, Bridges, Terrain, Water)
  // -------------------------------------------------------------------------

  private resolveWorldCollisions(input: InputSnapshot, moveMag: number): void {
    const s = this.state;
    const pos = s.position;
    const vel = s.velocity;
    const prevY = this._prevPos.y;

    // Query nearby buildings once with generous margin for fast dive/swing steps
    const stepMove = pos.distanceTo(this._prevPos);
    const queryRadius = Math.max(10.0, stepMove + 5.5);
    const count = this.world.queryBuildingsNear(pos.x, pos.z, queryRadius, this.nearbyBuildings);

    // -----------------------------------------------------------------------
    // Pass 1: Swept Vertical Rooftop Landing & Elevated Bridge Underside Ceiling
    // -----------------------------------------------------------------------
    const isOnWallPre = s.state === 'wall-running' || s.state === 'wall-crawling';
    let bestRoofY = -Infinity;
    let bestRoofMinSpan = Infinity;
    let bestRoofEdgeDist = Infinity;
    let bestRoofBuilding: BuildingCollider | null = null;

    // Support virtual elevated perches (spires, water towers, streetlamps) while perched atop them
    if (this.perchAnchorActive && s.state === 'perching') {
      const pdx = pos.x - this.perchAnchorPos.x;
      const pdz = pos.z - this.perchAnchorPos.z;
      if (pdx * pdx + pdz * pdz <= 0.65 * 0.65 && Math.abs(pos.y - this.perchAnchorPos.y) <= 0.5) {
        bestRoofY = this.perchAnchorPos.y;
        bestRoofMinSpan = 1.2;
        bestRoofEdgeDist = 0.0;
      } else {
        this.perchAnchorActive = false;
      }
    }

    for (let i = 0; i < count; i++) {
      const b = this.nearbyBuildings[i];
      if (
        pos.x < b.minX - HERO_RADIUS ||
        pos.x > b.maxX + HERO_RADIUS ||
        pos.z < b.minZ - HERO_RADIUS ||
        pos.z > b.maxZ + HERO_RADIUS
      ) {
        continue;
      }

      const ring = resolveColliderRing(b, this.fallbackRing);
      if (!ring) continue;

      if (!queryClosestPolygonEdge(pos.x, pos.z, ring, this.edgeQuery)) continue;

      // Support footprint: inside polygon OR perched cleanly on parapet lip within 0.72 * HERO_RADIUS
      const overFootprint =
        this.edgeQuery.inside ||
        this.edgeQuery.distSq <= HERO_RADIUS * 0.72 * (HERO_RADIUS * 0.72);
      if (!overFootprint) continue;

      // A. Swept rooftop landing check (prevents tunneling through roofs even at 78 m/s dive!)
      const wasAboveRoof = prevY >= b.topY - 0.58;
      const stepDownSnap = s.grounded ? 0.45 : 0.08;
      const nowAtOrBelowRoof = pos.y <= b.topY + stepDownSnap;

      if (wasAboveRoof && nowAtOrBelowRoof && vel.y <= 1.2) {
        if (b.topY > bestRoofY) {
          bestRoofY = b.topY;
          bestRoofMinSpan = Math.min(b.maxX - b.minX, b.maxZ - b.minZ);
          bestRoofEdgeDist = Math.sqrt(this.edgeQuery.distSq);
          bestRoofBuilding = b;
        }
        continue;
      }

      // B. Underside ceiling check for elevated external structures (bridges / skywalks)
      if (b.groundY > 3.5 && this.edgeQuery.inside) {
        const prevHeadY = prevY + HERO_HEIGHT;
        const newHeadY = pos.y + HERO_HEIGHT;
        if (prevHeadY <= b.groundY + 0.35 && newHeadY > b.groundY && vel.y > 0) {
          pos.y = b.groundY - HERO_HEIGHT;
          vel.y = Math.min(0, vel.y);
        }
      }
    }

    // Immediately lift onto swept rooftop BEFORE Pass 2 horizontal wall push runs so Pass 2
    // skips the building we just landed on instead of shoving the hero sideways off the roof!
    let landedOnRoofPass1 = false;
    if (!isOnWallPre && bestRoofY > -Infinity) {
      const preSurfaceY = this.getSurfaceHeight(pos.x, pos.z);
      if (bestRoofY > preSurfaceY - 0.1) {
        if (pos.y < bestRoofY) {
          pos.y = bestRoofY;
        }
        landedOnRoofPass1 = true;
      }
    }

    // -----------------------------------------------------------------------
    // Pass 2: Exact 2D Polygon Wall Collision Resolution (3 iterations for corners/alleys)
    // -----------------------------------------------------------------------
    // Snapshot pre-collision momentum so Pass 3 wall-run attachment preserves true swing/dive/sprint speed!
    const preWallVx = vel.x;
    const preWallVy = vel.y;
    const preWallVz = vel.z;
    const preWallHSpeed = Math.hypot(preWallVx, preWallVz);
    const preWallSpeed = Math.hypot(preWallVx, preWallVy, preWallVz);

    let hitWall = false;
    let hitWallNx = 0;
    let hitWallNz = 1;
    let hitWallTopY = 0;
    let hitWallInwardSpeed = 0;

    for (let iter = 0; iter < 3; iter++) {
      let pushedAny = false;

      for (let i = 0; i < count; i++) {
        const b = this.nearbyBuildings[i];

        // Skip the building we just landed on in Pass 1 (prevents high-speed rooftop dive sideways push!)
        if (landedOnRoofPass1 && b === bestRoofBuilding) continue;

        // Skip buildings strictly below hero feet (standing on roof) or strictly above hero head
        if (pos.y >= b.topY - 0.22) continue;
        if (pos.y + HERO_HEIGHT <= b.groundY + 0.14) continue;

        if (
          pos.x < b.minX - HERO_RADIUS - 0.1 ||
          pos.x > b.maxX + HERO_RADIUS + 0.1 ||
          pos.z < b.minZ - HERO_RADIUS - 0.1 ||
          pos.z > b.maxZ + HERO_RADIUS + 0.1
        ) {
          continue;
        }

        const ring = resolveColliderRing(b, this.fallbackRing);
        if (!ring) continue;

        if (!queryClosestPolygonEdge(pos.x, pos.z, ring, this.edgeQuery)) continue;

        const q = this.edgeQuery;

        if (q.inside) {
          // Hero penetrated inside building footprint -> snap strictly outside along closest facade edge!
          const nx = q.normalX;
          const nz = q.normalZ;
          pos.x = q.closestX + nx * (HERO_RADIUS + 0.02);
          pos.z = q.closestZ + nz * (HERO_RADIUS + 0.02);

          const vDotN = vel.x * nx + vel.z * nz;
          if (vDotN < 0) {
            if (-vDotN > hitWallInwardSpeed) hitWallInwardSpeed = -vDotN;
            vel.x -= nx * vDotN;
            vel.z -= nz * vDotN;
          }

          hitWall = true;
          hitWallNx = nx;
          hitWallNz = nz;
          hitWallTopY = b.topY;
          pushedAny = true;
        } else if (q.distSq < HERO_RADIUS * HERO_RADIUS) {
          // Circle-vs-polygon-edge penetration outside wall
          const dist = Math.sqrt(q.distSq);
          let sepX: number;
          let sepZ: number;
          if (dist > 1e-5) {
            sepX = (pos.x - q.closestX) / dist;
            sepZ = (pos.z - q.closestZ) / dist;
          } else {
            sepX = q.normalX;
            sepZ = q.normalZ;
          }

          const push = HERO_RADIUS - dist + 0.004;
          pos.x += sepX * push;
          pos.z += sepZ * push;

          const vDotN = vel.x * sepX + vel.z * sepZ;
          if (vDotN < 0) {
            if (-vDotN > hitWallInwardSpeed) hitWallInwardSpeed = -vDotN;
            vel.x -= sepX * vDotN;
            vel.z -= sepZ * vDotN;
          }

          hitWall = true;
          hitWallNx = q.normalX;
          hitWallNz = q.normalZ;
          hitWallTopY = b.topY;
          pushedAny = true;
        }
      }

      if (!pushedAny) break;
    }

    // -----------------------------------------------------------------------
    // Pass 3: Insomniac Auto-Wall-Run Attachment (Eliminates Passive Wall-Sliding!)
    // -----------------------------------------------------------------------
    if (
      hitWall &&
      this.wallReattachCooldown <= 0 &&
      s.state !== 'wall-running' &&
      s.state !== 'wall-crawling' &&
      hitWallTopY - pos.y > 1.2
    ) {
      const wishIntoWall = -(this._wishDir.x * hitWallNx + this._wishDir.z * hitWallNz);
      const holdingSwing = input.swingHeld || input.swingLeftHeld;

      // From swinging: auto-attach cleanly unless deliberately steering away (wishIntoWall < -0.45)
      const canAttachFromSwing =
        s.state === 'swinging' &&
        wishIntoWall >= -0.45 &&
        (moveMag > 0.08 || hitWallInwardSpeed > 2.0 || input.sprintHeld || holdingSwing);

      // From grounded / landing-roll: running into a facade steps smoothly UP without requiring Shift
      const canAttachFromGround =
        (s.state === 'grounded' || s.state === 'landing-roll') &&
        wishIntoWall > 0.40 &&
        (input.sprintHeld || preWallHSpeed > 5.0 || moveMag > 0.75);

      // From airborne / diving / web-zipping / gliding: immediately catch facade unless pulling away
      const canAttachFromAir =
        !s.grounded &&
        s.state !== 'swinging' &&
        wishIntoWall > -0.35 &&
        (moveMag > 0.08 ||
          hitWallInwardSpeed > 1.2 ||
          input.sprintHeld ||
          preWallSpeed > 4.0 ||
          s.speed > 4.0);

      if (canAttachFromSwing || canAttachFromGround || canAttachFromAir) {
        this.attachToWall(
          hitWallNx,
          hitWallNz,
          hitWallTopY,
          Math.max(preWallSpeed, s.speed),
          preWallVx,
          preWallVy,
          preWallVz,
          s.state === 'swinging'
        );
      }
    }

    // -----------------------------------------------------------------------
    // Pass 4: Final Ground / Rooftop / Terrain / Water Floor Resolution
    // -----------------------------------------------------------------------
    const terrainY = this.world.getGroundHeight(pos.x, pos.z);
    const overWater = this.world.isOverWater(pos.x, pos.z);
    const waterOrTerrainY = overWater ? Math.max(0.0, terrainY) : terrainY;

    // If on wall-run, only ground when reaching bottom terrain
    const isOnWall = s.state === 'wall-running' || s.state === 'wall-crawling';

    let landedFloorY = -Infinity;
    let floorIsRoof = false;
    let floorIsWater = false;

    if (!isOnWall && bestRoofY > waterOrTerrainY - 0.1) {
      landedFloorY = bestRoofY;
      floorIsRoof = true;
    }

    const groundSnap = s.grounded && !isOnWall ? 0.35 : 0.04;
    if (
      pos.y <= waterOrTerrainY + groundSnap &&
      waterOrTerrainY > landedFloorY &&
      (!isOnWall || vel.y <= 0.1)
    ) {
      landedFloorY = waterOrTerrainY;
      floorIsRoof = false;
      floorIsWater = overWater && terrainY < 0.05;
    }

    if (landedFloorY > -Infinity && pos.y <= landedFloorY + (s.grounded ? 0.45 : 0.08)) {
      if (floorIsWater) {
        // Hudson / East River Hydro-Skip Bounce if moving fast, otherwise clean surface tread!
        const impactSpd = Math.max(0, -vel.y);
        const hSpd = Math.hypot(vel.x, vel.z);
        pos.y = landedFloorY;

        if (!s.grounded && (impactSpd > 9.0 || hSpd > 14.0)) {
          // Skim-skip dynamically off the river surface!
          vel.y = clamp(Math.max(8.5, impactSpd * 0.42), 8.5, 16.5);
          vel.x *= 0.88;
          vel.z *= 0.88;
          s.grounded = false;
          s.zipCharges = MAX_ZIP_CHARGES;
          s.landingImpactSpeed = impactSpd;
          if (s.state === 'diving' || s.state === 'gliding' || s.state === 'web-zipping') {
            this.transitionState('airborne');
          }
          this.events.onLand?.(pos, impactSpd);
        } else {
          // Treading cleanly atop water surface
          vel.y = Math.max(0, vel.y);
          s.grounded = true;
          s.groundNormal.set(0, 1, 0);
          this.groundWasRoof = false;
          if (s.state !== 'grounded' && s.state !== 'swinging') {
            this.transitionState('grounded');
          }
        }
      } else {
        // Solid Manhattan Rooftop or Street/Park Terrain!
        const wasAirborne = !s.grounded;
        const impactSpeed = Math.max(0, -this._prevVel.y);

        pos.y = landedFloorY;

        if (s.state === 'swinging') {
          // Skimming ground during a low swing: never snag violently — glide feet across surface!
          if (vel.y < 0) vel.y = 0;
          s.grounded = false;
        } else {
          if (vel.y < 0) vel.y = 0;
          s.grounded = true;
          this.groundWasRoof = floorIsRoof;
          this.groundBuildingMinSpan = floorIsRoof ? bestRoofMinSpan : Infinity;
          this.groundEdgeDist = floorIsRoof ? bestRoofEdgeDist : Infinity;

          if (floorIsRoof) {
            s.groundNormal.set(0, 1, 0);
          } else {
            this.sampleTerrainNormal(pos.x, pos.z, s.groundNormal);
          }

          if (wasAirborne) {
            this.onTouchDown(impactSpeed, floorIsRoof);
          }
        }
      }
    } else {
      // No supporting floor beneath hero -> airborne!
      if (s.grounded) {
        s.grounded = false;
        this.groundWasRoof = false;
        if (s.state === 'grounded' || s.state === 'perching' || s.state === 'landing-roll') {
          s.chargeJump = 0;
          this.transitionState('airborne');
        }
      }
    }

    // Update exact Altitude Above Ground/Water Level (AGL)
    s.altitudeAGL = Math.max(0, pos.y - waterOrTerrainY);
  }

  private onTouchDown(impactSpeed: number, onRoof: boolean): void {
    const s = this.state;
    this.releaseAllWebsSilent();
    s.zipCharges = MAX_ZIP_CHARGES;
    s.diveEnergy = 0;
    s.airSpinRate.set(0, 0, 0);
    s.landingImpactSpeed = impactSpeed;

    const hSpeed = Math.hypot(s.velocity.x, s.velocity.z);
    if (impactSpeed >= LANDING_ROLL_IMPACT_MIN && (hSpeed > 4.5 || impactSpeed > 24.0)) {
      // Seamless Insomniac combat/parkour landing roll keeping momentum!
      if (hSpeed > 1.0) {
        const rollSpd = clamp(hSpeed * 0.85, 8.5, 16.0);
        s.velocity.x = (s.velocity.x / hSpeed) * rollSpd;
        s.velocity.z = (s.velocity.z / hSpeed) * rollSpd;
      }
      this.transitionState('landing-roll');
    } else if (
      onRoof &&
      hSpeed < 2.2 &&
      (this.groundBuildingMinSpan < 6.0 || this.groundEdgeDist < 1.1)
    ) {
      this.transitionState('perching');
    } else {
      this.transitionState('grounded');
    }

    this.events.onLand?.(s.position, impactSpeed);
  }

  private probeNearestWall(px: number, py: number, pz: number, maxDist: number): boolean {
    const count = this.world.queryBuildingsNear(px, pz, maxDist + 4.0, this.nearbyBuildings);
    let found = false;
    let bestDist = maxDist;
    let bestNx = 0;
    let bestNz = 1;
    let bestTopY = 0;
    let bestClosestX = px;
    let bestClosestZ = pz;

    for (let i = 0; i < count; i++) {
      const b = this.nearbyBuildings[i];
      // Must vertically span hero torso
      if (py >= b.topY - 0.1 || py + HERO_HEIGHT <= b.groundY + 0.15) continue;

      if (
        px < b.minX - maxDist ||
        px > b.maxX + maxDist ||
        pz < b.minZ - maxDist ||
        pz > b.maxZ + maxDist
      ) {
        continue;
      }

      const ring = resolveColliderRing(b, this.fallbackRing);
      if (!ring) continue;
      if (!queryClosestPolygonEdge(px, pz, ring, this.edgeQuery)) continue;

      const d = Math.sqrt(this.edgeQuery.distSq);
      if (d < bestDist) {
        bestDist = d;
        bestNx = this.edgeQuery.normalX;
        bestNz = this.edgeQuery.normalZ;
        bestTopY = b.topY;
        bestClosestX = this.edgeQuery.closestX;
        bestClosestZ = this.edgeQuery.closestZ;
        found = true;
      }
    }

    if (found) {
      this.wallContactNx = bestNx;
      this.wallContactNz = bestNz;
      this.wallContactTopY = bestTopY;
      this.wallContactDist = bestDist;
      this.wallContactClosestX = bestClosestX;
      this.wallContactClosestZ = bestClosestZ;
    } else {
      this.wallContactDist = Infinity;
    }
    return found;
  }

  private resolveSpawnGrounding(): void {
    const s = this.state;
    const pos = s.position;
    const count = this.world.queryBuildingsNear(pos.x, pos.z, 8.0, this.nearbyBuildings);

    let bestRoofY = -Infinity;
    let bestMinSpan = Infinity;
    let bestEdgeDist = Infinity;

    for (let i = 0; i < count; i++) {
      const b = this.nearbyBuildings[i];
      if (pos.x < b.minX - 0.5 || pos.x > b.maxX + 0.5 || pos.z < b.minZ - 0.5 || pos.z > b.maxZ + 0.5) {
        continue;
      }
      const ring = resolveColliderRing(b, this.fallbackRing);
      if (!ring) continue;
      if (!queryClosestPolygonEdge(pos.x, pos.z, ring, this.edgeQuery)) continue;
      if (!this.edgeQuery.inside && this.edgeQuery.distSq > 0.35 * 0.35) continue;

      // Snap onto roof if spawned right above or slightly inside the top lip
      if (pos.y >= b.topY - 1.2 && pos.y <= b.topY + 2.2) {
        if (b.topY > bestRoofY) {
          bestRoofY = b.topY;
          bestMinSpan = Math.min(b.maxX - b.minX, b.maxZ - b.minZ);
          bestEdgeDist = Math.sqrt(this.edgeQuery.distSq);
        }
      }
    }

    const surfaceY = this.getSurfaceHeight(pos.x, pos.z);
    if (bestRoofY > surfaceY) {
      pos.y = bestRoofY;
      s.grounded = true;
      s.groundNormal.set(0, 1, 0);
      this.groundWasRoof = true;
      this.groundBuildingMinSpan = bestMinSpan;
      this.groundEdgeDist = bestEdgeDist;
      s.state = bestMinSpan < 6.0 || bestEdgeDist < 1.2 ? 'perching' : 'grounded';
    } else if (pos.y <= surfaceY + 1.0) {
      pos.y = surfaceY;
      s.grounded = true;
      this.groundWasRoof = false;
      this.sampleTerrainNormal(pos.x, pos.z, s.groundNormal);
      s.state = 'grounded';
    } else {
      s.grounded = false;
      this.groundWasRoof = false;
      s.state = 'airborne';
    }

    s.altitudeAGL = Math.max(0, pos.y - surfaceY);
  }

  private getSurfaceHeight(x: number, z: number): number {
    const h = this.world.getGroundHeight(x, z);
    return this.world.isOverWater(x, z) ? Math.max(0.0, h) : h;
  }

  private sampleTerrainNormal(x: number, z: number, out: THREE.Vector3): void {
    const eps = 1.5;
    const hL = this.world.getGroundHeight(x - eps, z);
    const hR = this.world.getGroundHeight(x + eps, z);
    const hD = this.world.getGroundHeight(x, z - eps);
    const hU = this.world.getGroundHeight(x, z + eps);
    const dHx = (hR - hL) / (2 * eps);
    const dHz = (hU - hD) / (2 * eps);
    out.set(-dHx, 1.0, -dHz).normalize();
  }

  // -------------------------------------------------------------------------
  // Kinematics, Proper G-Force, Heroic Body Orientation & Hand World Positions
  // -------------------------------------------------------------------------

  private updateKinematicsAndOrientation(
    dt: number,
    input: InputSnapshot,
    isVrMode: boolean,
    moveX: number,
    moveMag: number
  ): void {
    const s = this.state;
    const vel = s.velocity;

    // 1. Speed & Smoothed World Acceleration + Proper Felt G-Force (1.0G standing, 0G freefall, 3.5G swing bottom!)
    s.speed = vel.length();

    const invDt = 1 / dt;
    const rawAx = clamp((vel.x - this._prevVel.x) * invDt, -140, 140);
    const rawAy = clamp((vel.y - this._prevVel.y) * invDt, -140, 140);
    const rawAz = clamp((vel.z - this._prevVel.z) * invDt, -140, 140);

    const accelAlpha = 1 - Math.exp(-16.0 * dt);
    s.acceleration.x += (rawAx - s.acceleration.x) * accelAlpha;
    s.acceleration.y += (rawAy - s.acceleration.y) * accelAlpha;
    s.acceleration.z += (rawAz - s.acceleration.z) * accelAlpha;

    // Proper acceleration = |a - g| / |g| (g = (0, -GRAVITY, 0))
    const properX = s.acceleration.x;
    const properY = s.acceleration.y + GRAVITY;
    const properZ = s.acceleration.z;
    const rawG = Math.hypot(properX, properY, properZ) / GRAVITY;
    s.gForce = damp(s.gForce, clamp(rawG, 0.0, 5.5), 14.0, dt);

    // 2. Facing Yaw & Expressive Heroic Body Orientation Quaternion
    const hSpeed = Math.hypot(vel.x, vel.z);

    if (s.state === 'wall-running' || s.state === 'wall-crawling') {
      // Construct exact right-handed wall-plane rotation basis:
      // - wall-running: feet planted perpendicular to facade (local +Y = wallNormal),
      //   sprinting along facade velocity (local -Z = runDir => local +Z = -runDir).
      // - wall-crawling: chest hugging facade (local -Z = -wallNormal => local +Z = +wallNormal),
      //   head oriented straight up (local +Y = +Y).
      const basisUp = this._vecA;
      const basisBack = this._vecC;
      const basisRight = this._vecD;

      if (s.state === 'wall-running') {
        basisUp.copy(s.wallNormal);
        const runDir = this._vecB;
        if (s.wallRunVertical) {
          runDir.set(vel.x * 0.35, Math.max(vel.y, 4.0), vel.z * 0.35);
          s.facingYaw = wrapAngle(Math.atan2(s.wallNormal.x, s.wallNormal.z));
        } else {
          if (hSpeed > 1.5) {
            runDir.set(vel.x, vel.y * 0.45, vel.z);
          } else {
            runDir.copy(s.wallTangent);
          }
          if (s.wallTangent.lengthSq() > 1e-4) {
            s.facingYaw = wrapAngle(Math.atan2(-s.wallTangent.x, -s.wallTangent.z));
          }
        }
        if (runDir.lengthSq() > 1e-4) {
          runDir.normalize();
        } else {
          runDir.set(0, 1, 0);
        }
        basisBack.copy(runDir).negate();
      } else {
        basisUp.set(0, 1, 0);
        basisBack.copy(s.wallNormal);
        s.facingYaw = wrapAngle(Math.atan2(s.wallNormal.x, s.wallNormal.z));
      }

      basisRight.crossVectors(basisUp, basisBack);
      if (basisRight.lengthSq() > 1e-5) {
        basisRight.normalize();
        basisUp.crossVectors(basisBack, basisRight).normalize();
        this._rotMat.makeBasis(basisRight, basisUp, basisBack);
        this._targetQuat.setFromRotationMatrix(this._rotMat);
        s.bodyQuat.slerp(this._targetQuat, 1 - Math.exp(-16.0 * dt));
        s.bodyQuat.normalize();
      }
    } else {
      // Smoothly damp wallRunLean back to neutral whenever not wall-running
      const curLean = s.wallRunLean ?? 0;
      if (Math.abs(curLean) > 1e-4) {
        s.wallRunLean = damp(curLean, 0, 12.0, dt);
        if (Math.abs(s.wallRunLean) <= 1e-4) s.wallRunLean = 0;
      } else {
        s.wallRunLean = 0;
      }

      // Standard upright / aerodynamic / pendulum yaw tracking
      if (s.state === 'grounded' || s.state === 'landing-roll') {
        if (moveMag > 0.08) {
          const wishYaw = Math.atan2(-this._wishDir.x, -this._wishDir.z);
          s.facingYaw = dampAngle(s.facingYaw, wishYaw, 16.0, dt);
        } else if (s.chargeJump > 0.05) {
          const camYaw = Math.atan2(-this._flatCamFwd.x, -this._flatCamFwd.z);
          s.facingYaw = dampAngle(s.facingYaw, camYaw, 10.0, dt);
        }
      } else if (s.state === 'perching') {
        const camYaw = Math.atan2(-this._flatCamFwd.x, -this._flatCamFwd.z);
        s.facingYaw = dampAngle(s.facingYaw, camYaw, 8.0, dt);
      } else if (hSpeed > 2.2) {
        const velYaw = Math.atan2(-vel.x, -vel.z);
        const turnRate = s.state === 'gliding' || s.state === 'point-launching' ? 14.0 : 10.5;
        s.facingYaw = dampAngle(s.facingYaw, velYaw, turnRate, dt);
      } else {
        const camYaw = Math.atan2(-this._flatCamFwd.x, -this._flatCamFwd.z);
        s.facingYaw = dampAngle(s.facingYaw, camYaw, 6.0, dt);
      }

      // Compute heroic pitch & bank roll per traversal state
      let targetPitch = 0;
      let targetRoll = 0;

      if (s.state === 'swinging') {
        const activeWeb = s.rightWeb.active ? s.rightWeb : s.leftWeb;
        const speedNorm = clamp(s.speed / 45.0, 0, 1);
        // Lean dynamically along the swing arc velocity vector
        targetPitch = clamp(Math.atan2(vel.y, Math.max(hSpeed, 8.0)) * 0.55 - 0.14 * speedNorm, -0.65, 0.52);
        // Bank gracefully toward lateral anchor tension & carving acceleration
        const latAcc = s.acceleration.x * this._flatCamRight.x + s.acceleration.z * this._flatCamRight.z;
        let webBank = 0;
        if (activeWeb.active) {
          this._vecA.subVectors(activeWeb.anchor, s.position);
          const aLen = this._vecA.length();
          if (aLen > 0.5) {
            webBank = (this._vecA.dot(this._flatCamRight) / aLen) * 0.35;
          }
        }
        targetRoll = clamp(-latAcc * 0.012 - webBank - moveX * 0.25, -0.78, 0.78);
      } else if (s.state === 'diving') {
        // Dramatic nose-down skyscraper swan dive!
        const divePitch = Math.atan2(vel.y, Math.max(hSpeed, 4.0));
        targetPitch = clamp(divePitch - 0.22, -1.32, -0.42);
        targetRoll = clamp(-moveX * 0.48, -0.55, 0.55);
      } else if (s.state === 'gliding') {
        // Horizontal wingsuit flight posture with expressive banking turns
        const glidePitch = Math.atan2(vel.y, Math.max(hSpeed, 12.0));
        targetPitch = clamp(glidePitch - 0.42, -0.95, -0.15);
        targetRoll = clamp(-moveX * 0.62, -0.68, 0.68);
      } else if (s.state === 'point-launching' || s.state === 'web-zipping') {
        targetPitch = clamp(Math.atan2(vel.y, Math.max(hSpeed, 8.0)) * 0.7 - 0.28, -0.85, 0.55);
        targetRoll = 0;
      } else if (s.state === 'grounded') {
        targetPitch = -clamp(hSpeed / GROUND_SPRINT_SPEED, 0, 1) * 0.14 - s.chargeJump * 0.18;
        const latAcc = s.acceleration.x * this._flatCamRight.x + s.acceleration.z * this._flatCamRight.z;
        targetRoll = clamp(-latAcc * 0.006, -0.22, 0.22);
      } else if (s.state === 'perching') {
        targetPitch = -0.22;
      } else if (s.state === 'landing-roll') {
        targetPitch = -0.48;
      } else {
        // Airborne
        targetPitch = clamp(vel.y * 0.015, -0.35, 0.28);
        targetRoll = clamp(-moveX * 0.22, -0.3, 0.3);
      }

      this._euler.set(targetPitch, s.facingYaw, targetRoll, 'YXZ');
      this._targetQuat.setFromEuler(this._euler);

      // Integrate graceful acrobatic airSpinRate when airborne after high-energy launches
      const spinLenSq = s.airSpinRate.lengthSq();
      if (!s.grounded && s.state === 'airborne' && spinLenSq > 0.08) {
        this._euler.set(
          s.airSpinRate.x * dt,
          s.airSpinRate.y * dt,
          s.airSpinRate.z * dt,
          'YXZ'
        );
        this._spinQuat.setFromEuler(this._euler);
        s.bodyQuat.multiply(this._spinQuat);
        // Smoothly damp spin back toward heroic upright pose
        const spinDecay = Math.exp(-3.4 * dt);
        s.airSpinRate.multiplyScalar(spinDecay);
        s.bodyQuat.slerp(this._targetQuat, 1 - Math.exp(-4.5 * dt));
      } else {
        s.airSpinRate.multiplyScalar(Math.exp(-10.0 * dt));
        if (s.airSpinRate.lengthSq() < 1e-4) s.airSpinRate.set(0, 0, 0);
        const quatRate = s.state === 'grounded' ? 16.0 : 10.5;
        s.bodyQuat.slerp(this._targetQuat, 1 - Math.exp(-quatRate * dt));
      }
      s.bodyQuat.normalize();
    }

    // 3. Keep WebLineState.handWorldPos synced accurately for WebLineRenderer
    this.updateHandWorldPositions(input, isVrMode);
  }

  private updateHandWorldPositions(input: InputSnapshot | null, isVrMode: boolean): void {
    const s = this.state;

    if (isVrMode && input !== null && input.vrLeftAimOrigin !== null) {
      s.leftWeb.handWorldPos.copy(input.vrLeftAimOrigin);
    } else {
      // Hero left wrist world position derived from bodyQuat (reaches toward anchor when active)
      this._vecA.set(-0.32, s.leftWeb.active ? 1.62 : 1.18, s.leftWeb.active ? -0.34 : -0.14);
      this._vecA.applyQuaternion(s.bodyQuat);
      s.leftWeb.handWorldPos.copy(s.position).add(this._vecA);
    }

    if (isVrMode && input !== null && input.vrRightAimOrigin !== null) {
      s.rightWeb.handWorldPos.copy(input.vrRightAimOrigin);
    } else {
      this._vecA.set(0.32, s.rightWeb.active ? 1.62 : 1.18, s.rightWeb.active ? -0.34 : -0.14);
      this._vecA.applyQuaternion(s.bodyQuat);
      s.rightWeb.handWorldPos.copy(s.position).add(this._vecA);
    }
  }

  private transitionState(next: TraversalState): void {
    if (this.state.state !== next) {
      if (this.state.state === 'wall-running' && next !== 'wall-running') {
        this.wallCornerWrapTimer = 0;
        this.state.wallRunCornerWrapping = false;
        this.wallRunCarrySpeed = 0;
      }
      this.state.state = next;
      this.state.stateTime = 0;
    }
  }
}
