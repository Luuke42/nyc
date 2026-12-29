import * as THREE from 'three';
import type {
  CameraMode,
  HeroPhysicsState,
  InputSnapshot,
  SpatialWorldQuery,
} from '../types';

// ---------------------------------------------------------------------------
// Constants & Tuning Parameters (AAA Insomniac Camera Direction)
// ---------------------------------------------------------------------------

const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

const CAMERA_FAR = 36000; // Covers 26km sky dome + full 21.6km Manhattan island horizon
const NEAR_THIRD_PERSON = 0.15;
const NEAR_FIRST_PERSON = 0.08;
const NEAR_VR = 0.08;

// Pitch limits (radians)
const MIN_PITCH_3P = -1.28; // ~-73 deg steep look-down for skyscraper dives
const MAX_PITCH_3P = 1.22; // ~+70 deg steep look-up at supertall spires
const MIN_PITCH_1P = -1.46; // ~-84 deg near-vertical vertigo look-down
const MAX_PITCH_1P = 1.46; // ~+84 deg near-vertical web-anchor look-up

// Dynamic FOV bounds (degrees)
const FOV_3P_IDLE = 64.0;
const FOV_3P_PERCH = 61.0;
const FOV_3P_MAX = 88.0;

const FOV_1P_IDLE = 74.0;
const FOV_1P_MAX = 96.0;

const FOV_VR_SIM_BASE = 86.0;
const FOV_VR_SIM_MAX = 98.0;

// Third-person framing & collision distances (meters)
const DIST_3P_IDLE = 4.6;
const DIST_3P_PERCH = 4.15;
const DIST_3P_MAX = 7.2;
const DIST_3P_MIN_COLLISION = 0.85;
const WALL_CLEARANCE_M = 0.36;
const WALL_NORMAL_PUSH_M = 0.08;
const GROUND_CLEARANCE_3P_M = 0.42;
const GROUND_CLEARANCE_1P_M = 0.25;
const FP_FORWARD_OFFSET_M = 0.22;
const FP_UP_OFFSET_M = 0.08;
const WHISKER_HALF_W = 0.24;
const WHISKER_HALF_H = 0.18;

// Roll limits (radians)
const MAX_DUTCH_ROLL_3P_RAD = 6.0 * DEG_TO_RAD; // ±6 deg cinematic banking
const MAX_WALL_ROLL_3P = 7.2 * DEG_TO_RAD; // ±7.2 deg expressive outward wall-run bank
const MAX_ROLL_1P_RAD = 22.0 * DEG_TO_RAD;
const MAX_WALL_ROLL_1P_RAD = 16.0 * DEG_TO_RAD;
const MAX_ROLL_VR_SIM_RAD = 6.0 * DEG_TO_RAD;

// Wall-run clearance & framing tuning
const WALL_RUN_YAW_OUTWARD_BIAS = 0.3249; // tan(18 deg) outward away from facade
const WALL_CLEARANCE_3P_RUN_M = 0.72;
const WALL_CLEARANCE_3P_CRAWL_M = 0.52;
const WALL_CLEARANCE_1P_M = 0.24;
const WALL_CLEARANCE_VR_SIM_M = 0.18;

// Speed & energy normalization
const SPEED_LOW_MPS = 5.0;
const SPEED_HIGH_MPS = 65.0;
const TELEPORT_SNAP_DIST_SQ = 225.0; // > 15m single-frame jump = landmark teleport

// VR Simulator ergonomics
const DEFAULT_VR_EYE_HEIGHT_M = 1.66;
const MIN_VR_EYE_HEIGHT_M = 1.05;
const MAX_VR_EYE_HEIGHT_M = 1.95;
const VR_SNAP_TURN_THRESHOLD_RAD = 0.22;
const MAX_SIM_HAND_SPEED_MPS = 24.0;

const MODE_ORDER: readonly CameraMode[] = ['third-person', 'first-person', 'vr'];

// Whisker offset pattern for zero-clipping frustum collision checks: [rightSign, upSign]
const WHISKER_SIGNS: ReadonlyArray<readonly [number, number]> = [
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1],
];

// ---------------------------------------------------------------------------
// Math Utilities (Zero Allocation)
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

function expAlpha(lambda: number, dt: number): number {
  return 1 - Math.exp(-lambda * dt);
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const delta = wrapAngle(target - current);
  return wrapAngle(current + delta * (1 - Math.exp(-lambda * dt)));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Simulated VR Controller Metadata Shared via xrRig.userData
// ---------------------------------------------------------------------------

interface SimulatedControllersData {
  active: boolean;
  leftLocalPosition: THREE.Vector3;
  leftLocalQuaternion: THREE.Quaternion;
  leftWorldPosition: THREE.Vector3;
  leftAimDir: THREE.Vector3;
  leftVelocity: THREE.Vector3;
  rightLocalPosition: THREE.Vector3;
  rightLocalQuaternion: THREE.Quaternion;
  rightWorldPosition: THREE.Vector3;
  rightAimDir: THREE.Vector3;
  rightVelocity: THREE.Vector3;
}

type ControllerSide = 'left' | 'right' | null;

function classifyRigChildController(obj: THREE.Object3D): ControllerSide {
  const ud = obj.userData as { hand?: unknown; handedness?: unknown; isSimController?: unknown };
  if (ud.hand === 'left' || ud.handedness === 'left') return 'left';
  if (ud.hand === 'right' || ud.handedness === 'right') return 'right';

  const name = obj.name;
  if (
    name === 'leftController' ||
    name === 'simLeftController' ||
    name === 'vrLeftController' ||
    name === 'controller-left' ||
    name === 'controllerLeft' ||
    name === 'leftHand' ||
    name === 'vrSimLeft'
  ) {
    return 'left';
  }
  if (
    name === 'rightController' ||
    name === 'simRightController' ||
    name === 'vrRightController' ||
    name === 'controller-right' ||
    name === 'controllerRight' ||
    name === 'rightHand' ||
    name === 'vrSimRight'
  ) {
    return 'right';
  }
  return null;
}

// ---------------------------------------------------------------------------
// CameraSystem
// ---------------------------------------------------------------------------

export class CameraSystem {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'third-person';
  yaw = 0;
  pitch = -0.14;
  firstPersonHorizonLock = 0.65; // 0..1 comfort slider (1 = fully locked horizon)

  // Damped runtime state
  private currentFov = FOV_3P_IDLE;
  private currentDist = DIST_3P_IDLE;
  private currentCollisionDist = DIST_3P_IDLE;
  private currentRoll = 0;
  private currentShoulderRight = 0.38;
  private currentShoulderUp = 0.0;
  private currentPivotHeight = 1.55;
  private currentEyeHeight = DEFAULT_VR_EYE_HEIGHT_M;

  // Auto-follow & turn-rate tracking
  private manualLookTimer = 0;
  private prevYaw = 0;
  private smoothedYawRate = 0;
  private vrRigYaw = 0;

  // Dynamic motion feel (head-bob, impact dip, micro-shake)
  private headBobPhase = 0;
  private headBobAmp = 0;
  private shakeTime = 0;
  private landingDip = 0;
  private landingDipVel = 0;
  private landingShake = 0;
  private prevGrounded = true;

  // Initialization & teleport snap guards
  private initialized = false;
  private needsSnap = true;
  private simHandsInitialized = false;

  // Persistent damped vectors (zero per-frame allocation)
  private readonly smoothedPivot = new THREE.Vector3();
  private readonly velocityLag = new THREE.Vector3();
  private readonly lookAhead = new THREE.Vector3();
  private readonly wallClearanceOffset = new THREE.Vector3();
  private readonly lastHeroPos = new THREE.Vector3();
  private readonly smoothedRigPos = new THREE.Vector3();

  // Desktop VR Simulator hand states (zero per-frame allocation)
  private simHandYaw = 0;
  private simHandPitch = 0;
  private readonly simLeftLocalPos = new THREE.Vector3(-0.27, 1.42, -0.42);
  private readonly simRightLocalPos = new THREE.Vector3(0.27, 1.42, -0.42);
  private readonly simLeftLocalQuat = new THREE.Quaternion();
  private readonly simRightLocalQuat = new THREE.Quaternion();
  private readonly simLeftOrigin = new THREE.Vector3();
  private readonly simRightOrigin = new THREE.Vector3();
  private readonly simLeftPrevOrigin = new THREE.Vector3();
  private readonly simRightPrevOrigin = new THREE.Vector3();
  private readonly simLeftDir = new THREE.Vector3(0, 0, -1);
  private readonly simRightDir = new THREE.Vector3(0, 0, -1);
  private readonly simLeftVel = new THREE.Vector3();
  private readonly simRightVel = new THREE.Vector3();
  // Dedicated output scratch vectors for InputSnapshot (never mutate foreign refs in-place)
  private readonly simOutLeftOrigin = new THREE.Vector3();
  private readonly simOutLeftDir = new THREE.Vector3();
  private readonly simOutLeftVel = new THREE.Vector3();
  private readonly simOutRightOrigin = new THREE.Vector3();
  private readonly simOutRightDir = new THREE.Vector3();
  private readonly simOutRightVel = new THREE.Vector3();
  private readonly simControllersData: SimulatedControllersData;

  // Reusable scratch math objects (strictly zero allocation inside hot loops)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpVecD = new THREE.Vector3();
  private readonly tmpLookDir = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpPivot = new THREE.Vector3();
  private readonly tmpSafePivot = new THREE.Vector3();
  private readonly tmpDesiredCamPos = new THREE.Vector3();
  private readonly tmpRayOrigin = new THREE.Vector3();
  private readonly tmpRayDir = new THREE.Vector3();
  private readonly tmpFinalCamPos = new THREE.Vector3();
  private readonly tmpHeadPos = new THREE.Vector3();
  private readonly tmpHeadUp = new THREE.Vector3();
  private readonly tmpGazeTarget = new THREE.Vector3();
  private readonly tmpHandAimTarget = new THREE.Vector3();
  private readonly tmpHandLocalTarget = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpQuatA = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly localForward = new THREE.Vector3(0, 0, -1);

  constructor(aspect: number) {
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
    this.camera = new THREE.PerspectiveCamera(
      FOV_3P_IDLE,
      safeAspect,
      NEAR_THIRD_PERSON,
      CAMERA_FAR
    );
    this.camera.rotation.order = 'YXZ';

    this.simControllersData = {
      active: false,
      leftLocalPosition: this.simLeftLocalPos,
      leftLocalQuaternion: this.simLeftLocalQuat,
      leftWorldPosition: this.simLeftOrigin,
      leftAimDir: this.simLeftDir,
      leftVelocity: this.simLeftVel,
      rightLocalPosition: this.simRightLocalPos,
      rightLocalQuaternion: this.simRightLocalQuat,
      rightWorldPosition: this.simRightOrigin,
      rightAimDir: this.simRightDir,
      rightVelocity: this.simRightVel,
    };
  }

  setMode(mode: CameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.wallClearanceOffset.set(0, 0, 0);

    let targetNear = NEAR_THIRD_PERSON;
    if (mode === 'third-person') {
      targetNear = NEAR_THIRD_PERSON;
      this.pitch = clamp(this.pitch, MIN_PITCH_3P, MAX_PITCH_3P);
      // Smooth quick bloom from hero when switching back into 3rd-person
      this.currentCollisionDist = Math.min(this.currentCollisionDist, 2.2);
    } else if (mode === 'first-person') {
      targetNear = NEAR_FIRST_PERSON;
      this.pitch = clamp(this.pitch, MIN_PITCH_1P, MAX_PITCH_1P);
    } else {
      targetNear = NEAR_VR;
      this.pitch = clamp(this.pitch, MIN_PITCH_1P, MAX_PITCH_1P);
      this.vrRigYaw = this.yaw;
      this.simHandYaw = this.yaw;
      this.simHandPitch = this.pitch;
      this.simHandsInitialized = false;
    }

    if (Math.abs(this.camera.near - targetNear) > 1e-4) {
      this.camera.near = targetNear;
      this.camera.updateProjectionMatrix();
    }
  }

  cycleMode(): CameraMode {
    const idx = MODE_ORDER.indexOf(this.mode);
    const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    this.setMode(next);
    return next;
  }

  resize(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  resetBehindHero(yaw: number): void {
    const safeYaw = Number.isFinite(yaw) ? wrapAngle(yaw) : 0;
    this.yaw = safeYaw;
    this.prevYaw = safeYaw;
    this.vrRigYaw = safeYaw;
    this.simHandYaw = safeYaw;
    this.pitch = this.mode === 'third-person' ? -0.14 : 0.0;
    this.simHandPitch = this.pitch;
    this.currentRoll = 0;
    this.smoothedYawRate = 0;
    this.manualLookTimer = 0;
    this.landingDip = 0;
    this.landingDipVel = 0;
    this.landingShake = 0;
    this.velocityLag.set(0, 0, 0);
    this.lookAhead.set(0, 0, 0);
    this.wallClearanceOffset.set(0, 0, 0);
    this.needsSnap = true;
    this.simHandsInitialized = false;
  }

  update(
    dt: number,
    state: HeroPhysicsState,
    input: InputSnapshot,
    headPos: THREE.Vector3,
    headQuat: THREE.Quaternion,
    world: SpatialWorldQuery,
    xrRig: THREE.Group | null,
    isXrPresenting: boolean
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    this.shakeTime += safeDt;

    // Detect first frame or instant landmark teleport so camera snaps cleanly
    if (!this.initialized) {
      this.lastHeroPos.copy(state.position);
      this.smoothedRigPos.copy(state.position);
      this.prevGrounded = state.grounded;
      this.needsSnap = true;
      this.initialized = true;
    } else if (state.position.distanceToSquared(this.lastHeroPos) > TELEPORT_SNAP_DIST_SQ) {
      this.needsSnap = true;
      this.simHandsInitialized = false;
    }

    // Update impact absorption dip & micro-shake shared across camera modes
    this.updateLandingFeel(safeDt, state);

    // Track whether live WebXR HMD is driving the camera natively
    if (isXrPresenting) {
      this.updateWebXrPresenting(safeDt, state, input, xrRig);
    } else if (this.mode === 'third-person') {
      this.updateThirdPerson(safeDt, state, input, world, xrRig);
    } else if (this.mode === 'first-person') {
      this.updateFirstPerson(safeDt, state, input, headPos, headQuat, world, xrRig);
    } else {
      this.updateVrSimulator(safeDt, state, input, headPos, world, xrRig);
    }

    // Mark simulated controllers inactive and clear any self-injected VR aim refs outside VR simulator
    if (isXrPresenting || this.mode !== 'vr') {
      if (xrRig !== null) {
        this.simControllersData.active = false;
        (xrRig.userData as { simulatedControllers?: SimulatedControllersData }).simulatedControllers =
          this.simControllersData;
      }
      if (!isXrPresenting) {
        if (input.vrLeftAimOrigin === this.simOutLeftOrigin) input.vrLeftAimOrigin = null;
        if (input.vrLeftAimDir === this.simOutLeftDir) input.vrLeftAimDir = null;
        if (input.vrLeftHandVelocity === this.simOutLeftVel) input.vrLeftHandVelocity = null;
        if (input.vrRightAimOrigin === this.simOutRightOrigin) input.vrRightAimOrigin = null;
        if (input.vrRightAimDir === this.simOutRightDir) input.vrRightAimDir = null;
        if (input.vrRightHandVelocity === this.simOutRightVel) input.vrRightHandVelocity = null;
      }
    }

    // Sync hero physics cameraForward & cameraRight basis vectors (zero allocation)
    this.syncHeroCameraBasis(state, xrRig, isXrPresenting);

    this.lastHeroPos.copy(state.position);
    this.prevGrounded = state.grounded;
    this.needsSnap = false;
  }

  // -------------------------------------------------------------------------
  // 1. Third-Person AAA Insomniac Camera Director
  // -------------------------------------------------------------------------

  private updateThirdPerson(
    dt: number,
    state: HeroPhysicsState,
    input: InputSnapshot,
    world: SpatialWorldQuery,
    xrRig: THREE.Group | null
  ): void {
    // Keep camera in clean world space if parented inside xrRig
    if (xrRig !== null && this.camera.parent === xrRig) {
      xrRig.position.set(0, 0, 0);
      xrRig.quaternion.identity();
      xrRig.scale.set(1, 1, 1);
    }

    // 1. Player look input (clamped against pointer-lock browser spikes)
    const lookX = clamp(input.lookDeltaX, -0.6, 0.6);
    const lookY = clamp(input.lookDeltaY, -0.6, 0.6);
    const hasManualLook = Math.abs(lookX) > 1e-4 || Math.abs(lookY) > 1e-4;

    if (hasManualLook) {
      this.yaw = wrapAngle(this.yaw - lookX);
      this.pitch = clamp(this.pitch - lookY, MIN_PITCH_3P, MAX_PITCH_3P);
      this.manualLookTimer = 1.05;
    } else if (this.manualLookTimer > 0) {
      this.manualLookTimer = Math.max(0, this.manualLookTimer - dt);
    }

    // 2. Gentle cinematic auto-follow alignment when hands-off
    const vx = state.velocity.x;
    const vy = state.velocity.y;
    const vz = state.velocity.z;
    const horizSpeed = Math.hypot(vx, vz);
    const autoBlend = smoothstep(0.85, 0.0, this.manualLookTimer);

    if (autoBlend > 0.001 && !this.needsSnap) {
      if (
        (state.state === 'swinging' ||
          state.state === 'gliding' ||
          state.state === 'diving' ||
          state.state === 'web-zipping' ||
          state.state === 'point-launching') &&
        horizSpeed > 3.5
      ) {
        const velYaw = Math.atan2(-vx, -vz);
        const yawDiff = wrapAngle(velYaw - this.yaw);
        // Back off if player deliberately spun camera almost completely backward
        const backLookGuard = smoothstep(2.6, 1.9, Math.abs(yawDiff));
        const speedWeight = clamp((horizSpeed - 3.5) / 28.0, 0.2, 1.0);
        const followRate =
          state.state === 'diving'
            ? 2.8
            : state.state === 'web-zipping' || state.state === 'point-launching'
              ? 3.2
              : state.state === 'gliding'
                ? 2.3
                : 2.1;

        this.yaw = dampAngle(
          this.yaw,
          velYaw,
          followRate * autoBlend * backLookGuard * speedWeight,
          dt
        );

        // Gentle expressive pitch guidance during swings & dives
        let targetAutoPitch = -0.14;
        let pitchRate = 0.85;
        if (state.state === 'diving') {
          targetAutoPitch = clamp(-0.32 - state.diveEnergy * 0.22, -0.58, -0.22);
          pitchRate = 1.7;
        } else if (state.state === 'swinging') {
          // Look slightly down into Manhattan canyon on downswing, lift toward skyline on upswing
          targetAutoPitch = clamp(-0.14 + clamp(vy / 38.0, -0.22, 0.24), -0.36, 0.14);
          pitchRate = 1.15;
        } else if (state.state === 'gliding') {
          targetAutoPitch = clamp(-0.18 + clamp(vy / 45.0, -0.14, 0.12), -0.34, 0.05);
          pitchRate = 1.0;
        }
        this.pitch = damp(this.pitch, targetAutoPitch, pitchRate * autoBlend, dt);
      } else if (state.state === 'wall-running') {
        const wnLenSq = state.wallNormal.lengthSq();
        if (wnLenSq > 1e-4 && (state.speed > 2.5 || state.wallRunCornerWrapping)) {
          const invWn = 1 / Math.sqrt(wnLenSq);
          const nx = state.wallNormal.x * invWn;
          const nz = state.wallNormal.z * invWn;
          const cornerRateBoost = state.wallRunCornerWrapping ? 2.85 : 2.15;

          if (!state.wallRunVertical) {
            // Horizontal wall-run: align along trajectory (vx, vz or wallTangent) biased ~18 deg
            // outward away from wallNormal so skyscraper facade sweeps down one side while
            // Manhattan's street canyon opens wide on the other.
            const tangent = state.wallTangent;
            let alignX = vx;
            let alignZ = vz;
            if (horizSpeed < 2.0 && (Math.abs(tangent.x) > 0.01 || Math.abs(tangent.z) > 0.01)) {
              alignX = tangent.x;
              alignZ = tangent.z;
            }
            const alignLen = Math.hypot(alignX, alignZ);
            if (alignLen > 0.5) {
              const invAlign = 1 / alignLen;
              const lookX = alignX * invAlign - nx * WALL_RUN_YAW_OUTWARD_BIAS;
              const lookZ = alignZ * invAlign - nz * WALL_RUN_YAW_OUTWARD_BIAS;
              if (Math.hypot(lookX, lookZ) > 1e-4) {
                const wallYaw = Math.atan2(-lookX, -lookZ);
                this.yaw = dampAngle(this.yaw, wallYaw, cornerRateBoost * autoBlend, dt);
              }
            }
          } else {
            // Vertical climb: heroic ~18 deg oblique spire framing (smoothly blending into diagonal climbs)
            const wallRightX = nz;
            const wallRightZ = -nx;
            const velAlong = vx * wallRightX + vz * wallRightZ;
            const camAlong = -Math.sin(this.yaw) * wallRightX - Math.cos(this.yaw) * wallRightZ;
            const preferredSign =
              Math.abs(velAlong) > 1.5
                ? velAlong >= 0
                  ? 1
                  : -1
                : camAlong >= 0
                  ? 1
                  : -1;
            const diagT = clamp(Math.abs(velAlong) / 14.0, 0, 0.85);
            const sideWeight = WALL_RUN_YAW_OUTWARD_BIAS + diagT * 0.65;
            const intoWeight = 1.0 - diagT * 0.65;
            const climbLookX = -nx * intoWeight + wallRightX * preferredSign * sideWeight;
            const climbLookZ = -nz * intoWeight + wallRightZ * preferredSign * sideWeight;
            if (Math.hypot(climbLookX, climbLookZ) > 1e-4) {
              const wallYaw = Math.atan2(-climbLookX, -climbLookZ);
              this.yaw = dampAngle(this.yaw, wallYaw, cornerRateBoost * 0.9 * autoBlend, dt);
            }
          }
        }
        // Vertical climb: heroic +0.24 rad look-up toward glass spire & parapet;
        // Horizontal wall-run: sleek -0.08 rad action angle exposing the street canyon drop below.
        const targetPitch = state.wallRunVertical ? 0.24 : -0.08;
        const pitchRate = state.wallRunVertical ? 1.85 : 1.55;
        this.pitch = damp(this.pitch, targetPitch, pitchRate * autoBlend, dt);
      } else if (state.state === 'grounded' && horizSpeed > 6.5 && input.moveZ > 0.25) {
        const velYaw = Math.atan2(-vx, -vz);
        const yawDiff = Math.abs(wrapAngle(velYaw - this.yaw));
        if (yawDiff < 1.35) {
          this.yaw = dampAngle(this.yaw, velYaw, 0.75 * autoBlend, dt);
        }
      }
    }

    // Track smoothed yaw turn rate for Dutch tilt & turn lead
    const rawYawRate = wrapAngle(this.yaw - this.prevYaw) / dt;
    this.prevYaw = this.yaw;
    this.smoothedYawRate = damp(this.smoothedYawRate, clamp(rawYawRate, -5, 5), 8.0, dt);

    // 3. Build horizontal camera basis from yaw
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);

    this.tmpLookDir.set(-sinY * cosP, sinP, -cosY * cosP);
    this.tmpRight.set(cosY, 0, -sinY);
    this.tmpUp.crossVectors(this.tmpRight, this.tmpLookDir).normalize();

    // 4. Dynamic FOV (64° idle -> 88° at 65 m/s dive-bomb / high-G swing bottom)
    const speedT = clamp((state.speed - SPEED_LOW_MPS) / (SPEED_HIGH_MPS - SPEED_LOW_MPS), 0, 1);
    const highGT = clamp((state.gForce - 1.15) / 2.2, 0, 1);

    let targetFov = FOV_3P_IDLE + Math.pow(speedT, 1.12) * 18.5;
    targetFov += highGT * 4.5;
    targetFov += state.diveEnergy * 5.0;
    targetFov += state.webWingsOpen * 3.0;
    if (state.state === 'web-zipping' || state.state === 'point-launching') {
      targetFov += 4.5;
    } else if (state.state === 'wall-running') {
      // Dynamic speed FOV surge (+4.5 deg) when sprinting fast along Manhattan facades
      const wallSprintT = clamp((state.speed - 6.0) / 12.0, 0, 1);
      targetFov += wallSprintT * 4.5;
    } else if (state.state === 'perching') {
      targetFov = FOV_3P_PERCH;
    } else if (state.state === 'grounded' && state.chargeJump > 0.05) {
      targetFov -= state.chargeJump * 2.5;
    }
    targetFov = clamp(targetFov, 60.0, FOV_3P_MAX);

    const fovLambda = targetFov > this.currentFov ? 7.5 : 4.2;
    this.currentFov = this.needsSnap
      ? targetFov
      : damp(this.currentFov, targetFov, fovLambda, dt);
    this.applyFov(this.currentFov);

    // 5. Dynamic Distance (4.6m idle -> 7.2m fast swings & dives)
    let targetDist = DIST_3P_IDLE;
    switch (state.state) {
      case 'perching':
        targetDist = DIST_3P_PERCH;
        break;
      case 'swinging':
        targetDist = 4.85 + Math.pow(speedT, 0.95) * 2.0 + highGT * 0.45;
        break;
      case 'diving':
        targetDist = 5.2 + speedT * 1.65 + state.diveEnergy * 0.45;
        break;
      case 'gliding':
        targetDist = 5.35 + speedT * 1.65;
        break;
      case 'web-zipping':
      case 'point-launching':
        targetDist = 5.4 + speedT * 1.5;
        break;
      case 'wall-running':
        targetDist = 4.55 + speedT * 0.95;
        break;
      case 'wall-crawling':
        targetDist = 4.35 + speedT * 0.65;
        break;
      case 'landing-roll':
        targetDist = 4.45;
        break;
      case 'airborne':
        targetDist = 4.8 + speedT * 1.85;
        break;
      case 'grounded':
      default:
        targetDist = DIST_3P_IDLE + speedT * 1.1 - state.chargeJump * 0.35;
        break;
    }
    targetDist = clamp(targetDist, 3.85, DIST_3P_MAX);
    this.currentDist = this.needsSnap ? targetDist : damp(this.currentDist, targetDist, 4.8, dt);

    // 6. Dynamic Framing: over-the-shoulder on wall-run/perch + swing turn-lead
    const latAccel = state.acceleration.dot(this.tmpRight);
    let targetShoulderRight = 0.36;
    let targetShoulderUp = 0.08;
    let targetPivotHeight = 1.52;

    if (state.state === 'perching') {
      targetShoulderRight = 0.62;
      targetShoulderUp = 0.14;
      targetPivotHeight = 1.18;
    } else if (state.state === 'wall-running' || state.state === 'wall-crawling') {
      const wallSide = state.wallNormal.dot(this.tmpRight);
      const exteriorSign =
        Math.abs(wallSide) > 0.08
          ? wallSide >= 0
            ? 1
            : -1
          : this.currentShoulderRight >= 0
            ? 1
            : -1;
      targetShoulderRight = exteriorSign * (state.state === 'wall-running' ? 0.88 : 0.76);
      targetShoulderUp = state.wallRunVertical ? 0.24 : 0.14;
      targetPivotHeight = 1.38;
    } else if (state.state === 'swinging') {
      // Gently open framing into carving turns & drop lens slightly during heroic upswings
      const turnLead = clamp(latAccel * 0.015, -0.45, 0.45);
      targetShoulderRight = 0.32 + turnLead;
      targetShoulderUp = clamp(-vy * 0.012, -0.22, 0.24);
      targetPivotHeight = 1.36;
    } else if (state.state === 'diving') {
      targetShoulderRight = 0.24;
      targetShoulderUp = 0.32;
      targetPivotHeight = 1.12;
    } else if (state.state === 'gliding') {
      targetShoulderRight = 0.28 + clamp(input.moveX * 0.32, -0.35, 0.35);
      targetShoulderUp = 0.22;
      targetPivotHeight = 1.32;
    } else if (state.state === 'landing-roll') {
      targetPivotHeight = 1.12;
    } else if (state.state === 'grounded') {
      targetPivotHeight = 1.54 - state.chargeJump * 0.28;
    }

    if (this.needsSnap) {
      this.currentShoulderRight = targetShoulderRight;
      this.currentShoulderUp = targetShoulderUp;
      this.currentPivotHeight = targetPivotHeight;
    } else {
      this.currentShoulderRight = damp(this.currentShoulderRight, targetShoulderRight, 5.2, dt);
      this.currentShoulderUp = damp(this.currentShoulderUp, targetShoulderUp, 5.0, dt);
      this.currentPivotHeight = damp(this.currentPivotHeight, targetPivotHeight, 7.5, dt);
    }

    // Wall standoff push during wall-run/crawl so camera stays cleanly on facade exterior
    if (state.state === 'wall-running' && state.wallNormal.lengthSq() > 1e-4) {
      this.tmpVecA.copy(state.wallNormal).normalize().multiplyScalar(WALL_CLEARANCE_3P_RUN_M);
    } else if (state.state === 'wall-crawling' && state.wallNormal.lengthSq() > 1e-4) {
      this.tmpVecA.copy(state.wallNormal).normalize().multiplyScalar(WALL_CLEARANCE_3P_CRAWL_M);
    } else {
      this.tmpVecA.set(0, 0, 0);
    }
    if (this.needsSnap) {
      this.wallClearanceOffset.copy(this.tmpVecA);
    } else {
      this.wallClearanceOffset.lerp(this.tmpVecA, expAlpha(7.5, dt));
    }

    // 7. Cinematic Dutch-Tilt Roll (±6° swings, ±7.2° expressive outward wall-run bank)
    let targetRoll = 0;
    if (state.state === 'swinging') {
      // Lateral pendulum G-force + active web lateral pull + turn yaw rate
      let webLateral = 0;
      const activeWeb = state.rightWeb.active
        ? state.rightWeb
        : state.leftWeb.active
          ? state.leftWeb
          : null;
      if (activeWeb !== null) {
        this.tmpVecA.subVectors(activeWeb.anchor, state.position);
        const len = this.tmpVecA.length();
        if (len > 0.5) {
          webLateral = (this.tmpVecA.dot(this.tmpRight) / len) * clamp(speedT + 0.25, 0, 1);
        }
      }
      const rawBank =
        -latAccel * 0.0042 - webLateral * 0.055 + this.smoothedYawRate * 0.022;
      targetRoll = clamp(rawBank, -MAX_DUTCH_ROLL_3P_RAD, MAX_DUTCH_ROLL_3P_RAD);
    } else if (state.state === 'gliding') {
      const rawBank =
        -latAccel * 0.004 - input.moveX * 0.065 + this.smoothedYawRate * 0.025;
      targetRoll = clamp(rawBank, -MAX_DUTCH_ROLL_3P_RAD * 0.92, MAX_DUTCH_ROLL_3P_RAD * 0.92);
    } else if (state.state === 'wall-running') {
      const wallSide = state.wallNormal.dot(this.tmpRight);
      if (!state.wallRunVertical) {
        // Horizontal wall-run: expressive outward Dutch-tilt bank up to ±7.2 deg away from facade
        const speedFactor = clamp(state.speed / 13.5, 0.55, 1.0);
        const cornerExtra = state.wallRunCornerWrapping ? 1.12 : 1.0;
        targetRoll = clamp(
          -wallSide * 1.06 * speedFactor * cornerExtra * MAX_WALL_ROLL_3P,
          -MAX_WALL_ROLL_3P,
          MAX_WALL_ROLL_3P
        );
      } else {
        // Vertical wall-run: subtle dynamic stride sway + corner-wrap bank
        const climbSpeedFactor = clamp(state.speed / 15.0, 0.25, 1.0);
        const strideSway = Math.sin(this.shakeTime * 11.5) * (1.15 * DEG_TO_RAD) * climbSpeedFactor;
        const obliqueBank = -wallSide * (2.2 * DEG_TO_RAD) * climbSpeedFactor;
        const cornerBank = state.wallRunCornerWrapping
          ? clamp(
              -wallSide * (4.8 * DEG_TO_RAD) + this.smoothedYawRate * 0.028,
              -5.4 * DEG_TO_RAD,
              5.4 * DEG_TO_RAD
            )
          : 0;
        targetRoll = clamp(
          strideSway + obliqueBank + cornerBank,
          -MAX_WALL_ROLL_3P * 0.8,
          MAX_WALL_ROLL_3P * 0.8
        );
      }
    } else if (state.state === 'diving') {
      targetRoll = clamp(-input.moveX * (3.5 * DEG_TO_RAD), -4.0 * DEG_TO_RAD, 4.0 * DEG_TO_RAD);
    }

    this.currentRoll = this.needsSnap
      ? targetRoll
      : damp(this.currentRoll, targetRoll, 5.8, dt);

    // 8. Spring-damped hero pivot + elastic acceleration lag + subtle look-ahead
    this.tmpPivot.set(
      state.position.x,
      state.position.y + this.currentPivotHeight + this.landingDip,
      state.position.z
    );

    if (this.needsSnap) {
      this.smoothedPivot.copy(this.tmpPivot);
      this.velocityLag.set(0, 0, 0);
      this.lookAhead.set(0, 0, 0);
    } else {
      // Crisp pivot tracking (fast enough to never lose hero at 65 m/s, smooth enough to eat jitter)
      const pivotAlphaXZ = expAlpha(28.0, dt);
      const pivotAlphaY = expAlpha(state.grounded ? 18.0 : 26.0, dt);
      this.smoothedPivot.x += (this.tmpPivot.x - this.smoothedPivot.x) * pivotAlphaXZ;
      this.smoothedPivot.y += (this.tmpPivot.y - this.smoothedPivot.y) * pivotAlphaY;
      this.smoothedPivot.z += (this.tmpPivot.z - this.smoothedPivot.z) * pivotAlphaXZ;

      // Elastic G-force / acceleration trail lag (gives visceral sense of launch & swing whip!)
      this.tmpVecB.copy(state.acceleration).multiplyScalar(-0.016);
      const lagLen = this.tmpVecB.length();
      if (lagLen > 0.85) {
        this.tmpVecB.multiplyScalar(0.85 / lagLen);
      }
      this.velocityLag.lerp(this.tmpVecB, expAlpha(7.5, dt));

      // Subtle forward look-ahead during smooth traversal
      const aheadScale =
        state.state === 'swinging' || state.state === 'gliding'
          ? 0.012
          : state.state === 'wall-running'
            ? 0.01
            : state.state === 'grounded'
              ? 0.008
              : 0.006;
      const aheadYWeight = state.state === 'wall-running' && state.wallRunVertical ? 0.6 : 0.35;
      this.tmpVecC.set(vx * aheadScale, vy * aheadScale * aheadYWeight, vz * aheadScale);
      const aheadLen = this.tmpVecC.length();
      if (aheadLen > 0.65) {
        this.tmpVecC.multiplyScalar(0.65 / aheadLen);
      }
      this.lookAhead.lerp(this.tmpVecC, expAlpha(4.5, dt));
    }

    // Safe center-shoulder pivot (guaranteed inside clear air around hero torso)
    this.tmpSafePivot.copy(this.smoothedPivot);

    // Apply shoulder offset + wall standoff + lag + look-ahead, clamped against close walls
    this.tmpVecD
      .copy(this.tmpRight)
      .multiplyScalar(this.currentShoulderRight)
      .addScaledVector(this.tmpUp, this.currentShoulderUp)
      .add(this.wallClearanceOffset)
      .add(this.velocityLag)
      .add(this.lookAhead);

    const offsetLen = this.tmpVecD.length();
    if (offsetLen > 1e-4) {
      this.tmpRayDir.copy(this.tmpVecD).multiplyScalar(1 / offsetLen);
      const shoulderHit = world.raycastWorld(
        this.tmpSafePivot,
        this.tmpRayDir,
        offsetLen + WALL_CLEARANCE_M
      );
      if (shoulderHit !== null) {
        const safeOffsetLen = Math.max(0, shoulderHit.distance - WALL_CLEARANCE_M);
        this.tmpVecD.copy(this.tmpRayDir).multiplyScalar(safeOffsetLen);
      }
    }

    // Offset target point where boom originates
    this.tmpVecA.copy(this.tmpSafePivot).add(this.tmpVecD);

    // 9. Zero-Clipping Building & Rooftop Collision (5-Ray Frustum Whisker Cast)
    // Primary ray direction from target back toward desired camera position
    this.tmpRayDir.copy(this.tmpLookDir).negate();
    let closestSafeDist = this.currentDist;
    let hitNormalPush = false;
    this.tmpVecB.set(0, 0, 0);

    // Center ray from hero safe torso through offset target to desired camera position
    this.tmpDesiredCamPos
      .copy(this.tmpVecA)
      .addScaledVector(this.tmpRayDir, this.currentDist);

    // Compute ray from safe torso pivot to desired camera pos so hero-to-camera line is 100% clear
    this.tmpVecC.subVectors(this.tmpDesiredCamPos, this.tmpSafePivot);
    const fullBoomDist = this.tmpVecC.length();

    if (fullBoomDist > 1e-4) {
      const invBoom = 1 / fullBoomDist;
      this.tmpRayDir.copy(this.tmpVecC).multiplyScalar(invBoom);

      // Center primary ray
      const centerHit = world.raycastWorld(
        this.tmpSafePivot,
        this.tmpRayDir,
        fullBoomDist + WALL_CLEARANCE_M
      );
      let minBoomHitDist = fullBoomDist;
      if (centerHit !== null) {
        const d = Math.max(DIST_3P_MIN_COLLISION, centerHit.distance - WALL_CLEARANCE_M);
        if (d < minBoomHitDist) {
          minBoomHitDist = d;
          this.tmpVecB.copy(centerHit.normal);
          hitNormalPush = true;
        }
      }

      // 4 near-plane corner whisker rays to stop Manhattan building corners from clipping lens edges
      for (let i = 0; i < 4; i++) {
        const sx = WHISKER_SIGNS[i][0] * WHISKER_HALF_W;
        const sy = WHISKER_SIGNS[i][1] * WHISKER_HALF_H;

        this.tmpRayOrigin
          .copy(this.tmpSafePivot)
          .addScaledVector(this.tmpRight, sx * 0.25)
          .addScaledVector(this.tmpUp, sy * 0.25);

        this.tmpVecC
          .copy(this.tmpDesiredCamPos)
          .addScaledVector(this.tmpRight, sx)
          .addScaledVector(this.tmpUp, sy)
          .sub(this.tmpRayOrigin);

        const wDist = this.tmpVecC.length();
        if (wDist > 1e-4) {
          this.tmpVecC.multiplyScalar(1 / wDist);
          const wHit = world.raycastWorld(
            this.tmpRayOrigin,
            this.tmpVecC,
            wDist + WALL_CLEARANCE_M * 0.6
          );
          if (wHit !== null) {
            const d = Math.max(DIST_3P_MIN_COLLISION, wHit.distance - WALL_CLEARANCE_M);
            if (d < minBoomHitDist) {
              minBoomHitDist = d;
              this.tmpVecB.copy(wHit.normal);
              hitNormalPush = true;
            }
          }
        }
      }

      closestSafeDist = minBoomHitDist;

      // Asymmetric collision response: instant/fast pull-in (zero clip!), smooth spring pull-out
      if (this.needsSnap) {
        this.currentCollisionDist = closestSafeDist;
      } else if (closestSafeDist < this.currentCollisionDist) {
        // Never allow camera behind the wall even for 1 frame
        this.currentCollisionDist = closestSafeDist;
      } else {
        const pullOutRate = 4.6 + speedT * 2.4;
        this.currentCollisionDist = damp(
          this.currentCollisionDist,
          closestSafeDist,
          pullOutRate,
          dt
        );
      }

      const boomFrac = clamp(this.currentCollisionDist * invBoom, 0.1, 1.0);
      this.tmpFinalCamPos
        .copy(this.tmpSafePivot)
        .addScaledVector(this.tmpRayDir, this.currentCollisionDist);

      // Gentle push outward along hit normal on tight wall scrapes
      if (hitNormalPush && boomFrac < 0.995 && this.tmpVecB.dot(this.tmpRayDir) < -0.1) {
        this.tmpFinalCamPos.addScaledVector(this.tmpVecB, WALL_NORMAL_PUSH_M);
      }
    } else {
      this.tmpFinalCamPos.copy(this.tmpDesiredCamPos);
    }

    // 10. Ground & Hudson/East River surface floor guard
    const groundY = world.getGroundHeight(this.tmpFinalCamPos.x, this.tmpFinalCamPos.z);
    const minSurfaceY = world.isOverWater(this.tmpFinalCamPos.x, this.tmpFinalCamPos.z)
      ? Math.max(groundY, 0.0)
      : groundY;
    if (this.tmpFinalCamPos.y < minSurfaceY + GROUND_CLEARANCE_3P_M) {
      this.tmpFinalCamPos.y = minSurfaceY + GROUND_CLEARANCE_3P_M;
    }

    // 11. Subtle aerodynamic wind buffet at high dive/swing speed + impact micro-shake
    const windBuffet = smoothstep(38.0, 65.0, state.speed) * (state.state === 'diving' ? 1.0 : 0.55);
    const totalShake = this.landingShake + windBuffet * 0.016;
    let shakePitch = 0;
    let shakeRoll = 0;

    if (totalShake > 1e-4) {
      const t = this.shakeTime;
      const sx = Math.sin(t * 37.0) * 0.6 + Math.sin(t * 61.0) * 0.4;
      const sy = Math.cos(t * 43.0) * 0.6 + Math.sin(t * 53.0) * 0.4;
      this.tmpFinalCamPos
        .addScaledVector(this.tmpRight, sx * totalShake)
        .addScaledVector(this.tmpUp, sy * totalShake);
      shakePitch = sy * totalShake * 0.18;
      shakeRoll = sx * totalShake * 0.25;
    }

    // 12. Commit world transform to PerspectiveCamera
    this.camera.position.copy(this.tmpFinalCamPos);
    this.tmpEuler.set(
      clamp(this.pitch + shakePitch, MIN_PITCH_3P - 0.05, MAX_PITCH_3P + 0.05),
      this.yaw,
      this.currentRoll + shakeRoll,
      'YXZ'
    );
    this.camera.quaternion.setFromEuler(this.tmpEuler);
  }

  // -------------------------------------------------------------------------
  // 2. First-Person Visceral Eye-Line Camera
  // -------------------------------------------------------------------------

  private updateFirstPerson(
    dt: number,
    state: HeroPhysicsState,
    input: InputSnapshot,
    headPos: THREE.Vector3,
    headQuat: THREE.Quaternion,
    world: SpatialWorldQuery,
    xrRig: THREE.Group | null
  ): void {
    if (xrRig !== null && this.camera.parent === xrRig) {
      xrRig.position.set(0, 0, 0);
      xrRig.quaternion.identity();
      xrRig.scale.set(1, 1, 1);
    }

    // 1. Direct, crisp 1:1 mouse/stick look control
    const lookX = clamp(input.lookDeltaX, -0.6, 0.6);
    const lookY = clamp(input.lookDeltaY, -0.6, 0.6);
    this.yaw = wrapAngle(this.yaw - lookX);
    this.pitch = clamp(this.pitch - lookY, MIN_PITCH_1P, MAX_PITCH_1P);

    const rawYawRate = wrapAngle(this.yaw - this.prevYaw) / dt;
    this.prevYaw = this.yaw;
    this.smoothedYawRate = damp(this.smoothedYawRate, clamp(rawYawRate, -6, 6), 10.0, dt);

    // Horizontal & view-plane basis (roll-free)
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);

    this.tmpLookDir.set(-sinY * cosP, sinP, -cosY * cosP);
    this.tmpRight.set(cosY, 0, -sinY);
    this.tmpUp.crossVectors(this.tmpRight, this.tmpLookDir).normalize();

    // 2. Dynamic Visceral FOV (74° idle -> 96° at 65 m/s dive-bomb / high-G swing bottom)
    const speedT = clamp((state.speed - 4.0) / (SPEED_HIGH_MPS - 4.0), 0, 1);
    const highGT = clamp((state.gForce - 1.15) / 2.2, 0, 1);

    let targetFov = FOV_1P_IDLE + Math.pow(speedT, 1.08) * 16.0;
    targetFov += highGT * 3.8;
    targetFov += state.diveEnergy * 4.2;
    targetFov += state.webWingsOpen * 2.5;
    if (state.state === 'web-zipping' || state.state === 'point-launching') {
      targetFov += 4.0;
    } else if (state.state === 'wall-running') {
      const wallSprintT = clamp((state.speed - 6.0) / 12.0, 0, 1);
      targetFov += wallSprintT * 3.5;
    } else if (state.state === 'perching') {
      targetFov = 72.0;
    }
    targetFov = clamp(targetFov, 72.0, FOV_1P_MAX);

    const fovLambda = targetFov > this.currentFov ? 8.2 : 4.5;
    this.currentFov = this.needsSnap
      ? targetFov
      : damp(this.currentFov, targetFov, fovLambda, dt);
    this.applyFov(this.currentFov);

    // 3. Physical Head-Bob on Sprint & Crisp Rhythmic Vertical/Horizontal Wall-Run Cadence
    const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);
    let targetBobAmp = 0;
    let bobFreq = 9.0;

    if (state.state === 'grounded' && horizSpeed > 1.2) {
      targetBobAmp = clamp((horizSpeed - 1.2) / 14.0, 0, 1);
      bobFreq = 8.5 + targetBobAmp * 5.0;
    } else if (state.state === 'wall-running' && state.speed > 2.5) {
      targetBobAmp = clamp(state.speed / 15.5, 0.4, 1.15);
      bobFreq = state.wallRunVertical
        ? 13.5 + targetBobAmp * 3.0
        : 12.2 + targetBobAmp * 2.6;
    }

    this.headBobAmp = this.needsSnap ? targetBobAmp : damp(this.headBobAmp, targetBobAmp, 10.0, dt);
    if (this.headBobAmp > 0.005) {
      this.headBobPhase = (this.headBobPhase + dt * bobFreq) % TWO_PI;
    }

    let bobVertScale = 0.032;
    let bobSideScale = 0.018;
    let bobPitchScale = 0.006;
    if (state.state === 'wall-running') {
      if (state.wallRunVertical) {
        bobVertScale = 0.038;
        bobSideScale = 0.015;
        bobPitchScale = 0.0085;
      } else {
        bobVertScale = 0.028;
        bobSideScale = 0.022;
        bobPitchScale = 0.0065;
      }
    }

    const bobVert = Math.sin(this.headBobPhase * 2.0) * bobVertScale * this.headBobAmp;
    const bobSide = Math.cos(this.headBobPhase) * bobSideScale * this.headBobAmp;
    const bobPitch = Math.sin(this.headBobPhase * 2.0 - 0.45) * bobPitchScale * this.headBobAmp;

    // 4. Horizon Roll blended by (1 - firstPersonHorizonLock)
    const horizonLock = clamp(this.firstPersonHorizonLock, 0, 1);
    const rollFreedom = 1.0 - horizonLock;
    let targetRoll = 0;

    if (rollFreedom > 1e-4) {
      const latAccel = state.acceleration.dot(this.tmpRight);

      // Swing / Glide / Wall-Run / Dive cinematic physical banking
      if (state.state === 'swinging') {
        let webLateral = 0;
        const activeWeb = state.rightWeb.active
          ? state.rightWeb
          : state.leftWeb.active
            ? state.leftWeb
            : null;
        if (activeWeb !== null) {
          this.tmpVecA.subVectors(activeWeb.anchor, state.position);
          const len = this.tmpVecA.length();
          if (len > 0.5) {
            webLateral = this.tmpVecA.dot(this.tmpRight) / len;
          }
        }
        targetRoll =
          (-latAccel * 0.0095 - webLateral * 0.12 + this.smoothedYawRate * 0.03) * rollFreedom;
        targetRoll = clamp(targetRoll, -16.0 * DEG_TO_RAD * rollFreedom, 16.0 * DEG_TO_RAD * rollFreedom);
      } else if (state.state === 'gliding') {
        targetRoll =
          (-latAccel * 0.0085 - input.moveX * 0.18 + this.smoothedYawRate * 0.03) * rollFreedom;
        targetRoll = clamp(targetRoll, -14.0 * DEG_TO_RAD * rollFreedom, 14.0 * DEG_TO_RAD * rollFreedom);
      } else if (state.state === 'wall-running') {
        const wallSide = state.wallNormal.dot(this.tmpRight);
        const wallSpeedT = clamp(state.speed / 13.5, 0.55, 1.0);
        const strideRoll = Math.sin(this.headBobPhase) * (0.9 * DEG_TO_RAD) * this.headBobAmp;
        if (!state.wallRunVertical) {
          targetRoll = (-wallSide * MAX_WALL_ROLL_1P_RAD * wallSpeedT + strideRoll) * rollFreedom;
        } else {
          const cornerRoll = state.wallRunCornerWrapping ? -wallSide * (6.5 * DEG_TO_RAD) : 0;
          targetRoll =
            (-wallSide * (9.5 * DEG_TO_RAD) * wallSpeedT + cornerRoll + strideRoll * 1.15) *
            rollFreedom;
        }
      } else if (state.state === 'diving') {
        targetRoll = -input.moveX * (10.0 * DEG_TO_RAD) * rollFreedom;
      }

      // Blend subtle natural head tilt from animated headQuat (horizon-safe, never flips inverted)
      this.tmpHeadUp.set(0, 1, 0).applyQuaternion(headQuat);
      const upDotRight = this.tmpHeadUp.dot(this.tmpRight);
      const upDotUp = this.tmpHeadUp.dot(this.tmpUp);
      const headRoll = -Math.atan2(upDotRight, Math.max(0.4, Math.abs(upDotUp)));
      const headRollWeight = state.state === 'wall-running' ? 0.14 : 0.32;
      targetRoll += clamp(headRoll, -0.35, 0.35) * headRollWeight * rollFreedom;

      const maxRoll =
        (state.state === 'wall-running' ? MAX_WALL_ROLL_1P_RAD : MAX_ROLL_1P_RAD) * rollFreedom;
      targetRoll = clamp(targetRoll, -maxRoll, maxRoll);
    }

    this.currentRoll = this.needsSnap
      ? targetRoll
      : damp(this.currentRoll, targetRoll, 6.8, dt);

    // 5. Resolve clean eye-line position from headPos
    const headValid =
      Number.isFinite(headPos.x) &&
      Number.isFinite(headPos.y) &&
      Number.isFinite(headPos.z) &&
      (headPos.lengthSq() > 1e-4 || state.position.lengthSq() < 1e-4);

    if (headValid) {
      this.tmpHeadPos.copy(headPos);
    } else {
      this.tmpHeadPos.set(
        state.position.x,
        state.position.y + DEFAULT_VR_EYE_HEIGHT_M,
        state.position.z
      );
    }

    const onWall =
      (state.state === 'wall-running' || state.state === 'wall-crawling') &&
      state.wallNormal.lengthSq() > 1e-4;

    if (onWall) {
      // Immediate guaranteed 0.24m exterior standoff along wallNormal (zero lag on 90 deg corner wraps)
      this.tmpVecB.copy(state.wallNormal).normalize();
      this.wallClearanceOffset.copy(this.tmpVecB).multiplyScalar(WALL_CLEARANCE_1P_M);
    } else if (this.needsSnap) {
      this.wallClearanceOffset.set(0, 0, 0);
    } else {
      this.tmpVecA.set(0, 0, 0);
      this.wallClearanceOffset.lerp(this.tmpVecA, expAlpha(12.0, dt));
    }

    // Forward & upward visor clearance (+0.22m along camera view direction, +0.08m up from head eye pivot)
    // so the near-plane never clips neck/shoulder/chest while forearms shooting webs & legs remain visible
    this.tmpFinalCamPos
      .copy(this.tmpHeadPos)
      .addScaledVector(this.tmpLookDir, FP_FORWARD_OFFSET_M)
      .addScaledVector(this.tmpUp, FP_UP_OFFSET_M)
      .addScaledVector(this.tmpRight, bobSide)
      .addScaledVector(this.worldUp, bobVert + this.landingDip * 0.65)
      .add(this.wallClearanceOffset);

    // If looking into the building facade while wall-running, cancel any inward visor push
    // so guaranteed 0.24m wallNormal clearance is strictly preserved
    if (onWall) {
      const lookIntoWall = -this.tmpLookDir.dot(this.tmpVecB);
      if (lookIntoWall > 0) {
        this.tmpFinalCamPos.addScaledVector(this.tmpVecB, lookIntoWall * FP_FORWARD_OFFSET_M);
      }
    }

    // Short 1st-person wall-clip guard from torso center to eye
    const fpClipMargin = onWall ? WALL_CLEARANCE_1P_M : 0.18;
    this.tmpSafePivot.set(state.position.x, state.position.y + 1.35, state.position.z);
    this.tmpVecA.subVectors(this.tmpFinalCamPos, this.tmpSafePivot);
    const eyeSpan = this.tmpVecA.length();
    if (eyeSpan > 0.05) {
      this.tmpRayDir.copy(this.tmpVecA).multiplyScalar(1 / eyeSpan);
      const hit = world.raycastWorld(this.tmpSafePivot, this.tmpRayDir, eyeSpan + fpClipMargin);
      if (hit !== null) {
        const safeSpan = Math.max(0.02, hit.distance - fpClipMargin);
        this.tmpFinalCamPos.copy(this.tmpSafePivot).addScaledVector(this.tmpRayDir, safeSpan);
      }
    }

    // Direct 0.24m facade near-plane guard along -wallNormal (and lookDir during 90 deg corner wraps)
    if (onWall) {
      this.tmpRayDir.copy(this.tmpVecB).negate();
      const wallCheck = world.raycastWorld(this.tmpFinalCamPos, this.tmpRayDir, WALL_CLEARANCE_1P_M);
      if (wallCheck !== null && wallCheck.distance < WALL_CLEARANCE_1P_M) {
        this.tmpFinalCamPos.addScaledVector(
          wallCheck.normal,
          WALL_CLEARANCE_1P_M - wallCheck.distance
        );
      }
      if (state.wallRunCornerWrapping) {
        const cornerHit = world.raycastWorld(
          this.tmpFinalCamPos,
          this.tmpLookDir,
          WALL_CLEARANCE_1P_M
        );
        if (cornerHit !== null && cornerHit.distance < WALL_CLEARANCE_1P_M) {
          this.tmpFinalCamPos.addScaledVector(
            cornerHit.normal,
            WALL_CLEARANCE_1P_M - cornerHit.distance
          );
        }
      }
    }

    // Ground & water surface guard
    const groundY = world.getGroundHeight(this.tmpFinalCamPos.x, this.tmpFinalCamPos.z);
    const minSurfaceY = world.isOverWater(this.tmpFinalCamPos.x, this.tmpFinalCamPos.z)
      ? Math.max(groundY, 0.0)
      : groundY;
    if (this.tmpFinalCamPos.y < minSurfaceY + GROUND_CLEARANCE_1P_M) {
      this.tmpFinalCamPos.y = minSurfaceY + GROUND_CLEARANCE_1P_M;
    }

    // High-speed Manhattan wind tremor + landing micro-shake
    const windBuffet = smoothstep(35.0, 65.0, state.speed) * (state.state === 'diving' ? 1.0 : 0.6);
    const shake = this.landingShake * 0.65 + windBuffet * 0.012;
    let shakePitch = 0;
    let shakeRoll = 0;
    if (shake > 1e-4) {
      const t = this.shakeTime;
      shakePitch = Math.sin(t * 44.0) * shake * 0.22;
      shakeRoll = Math.cos(t * 39.0) * shake * 0.28 * rollFreedom;
    }

    // 6. Commit camera transform
    this.camera.position.copy(this.tmpFinalCamPos);
    this.tmpEuler.set(
      clamp(this.pitch + bobPitch + shakePitch, MIN_PITCH_1P, MAX_PITCH_1P),
      this.yaw,
      this.currentRoll + shakeRoll,
      'YXZ'
    );
    this.camera.quaternion.setFromEuler(this.tmpEuler);
  }

  // -------------------------------------------------------------------------
  // 3A. Native WebXR 6DoF Presenting Mode
  // -------------------------------------------------------------------------

  private updateWebXrPresenting(
    dt: number,
    state: HeroPhysicsState,
    input: InputSnapshot,
    xrRig: THREE.Group | null
  ): void {
    // Handle snap turn (discrete >= ~13 deg impulse) or smooth thumbstick yaw turn
    const rawLookX = input.lookDeltaX;
    if (Math.abs(rawLookX) > 1e-4) {
      const clampedX = clamp(rawLookX, -Math.PI * 0.5, Math.PI * 0.5);
      this.yaw = wrapAngle(this.yaw - clampedX);
      if (Math.abs(clampedX) >= VR_SNAP_TURN_THRESHOLD_RAD) {
        // Instant snap turn for VR comfort (zero smear)
        this.vrRigYaw = this.yaw;
      }
    }

    if (this.needsSnap) {
      this.smoothedRigPos.copy(state.position);
      this.vrRigYaw = this.yaw;
    } else {
      // Ultra-responsive VR rig tracking with mild vertical micro-bump smoothing
      const xzAlpha = expAlpha(30.0, dt);
      const yAlpha = expAlpha(state.grounded ? 18.0 : 26.0, dt);
      this.smoothedRigPos.x += (state.position.x - this.smoothedRigPos.x) * xzAlpha;
      this.smoothedRigPos.y += (state.position.y - this.smoothedRigPos.y) * yAlpha;
      this.smoothedRigPos.z += (state.position.z - this.smoothedRigPos.z) * xzAlpha;
      this.vrRigYaw = dampAngle(this.vrRigYaw, this.yaw, 24.0, dt);
    }

    // Strictly rock-steady horizon in presenting WebXR (zero forced roll even during wall-runs!)
    this.currentRoll = 0;

    if (xrRig !== null) {
      xrRig.position.copy(this.smoothedRigPos);
      // Strictly keep XR rig horizon-level (Y-only yaw) so real 6DoF HMD drives stereo pose natively
      xrRig.rotation.set(0, this.vrRigYaw, 0, 'YXZ');
      xrRig.updateMatrixWorld();
    }
    // IMPORTANT: Never overwrite this.camera.position / quaternion / fov while WebXR presents!
  }

  // -------------------------------------------------------------------------
  // 3B. Desktop VR Simulator (86° VR-like FOV + Dual Simulated VR Controllers)
  // -------------------------------------------------------------------------

  private updateVrSimulator(
    dt: number,
    state: HeroPhysicsState,
    input: InputSnapshot,
    headPos: THREE.Vector3,
    world: SpatialWorldQuery,
    xrRig: THREE.Group | null
  ): void {
    // 1. Look input (mouse / gamepad right-stick)
    const lookX = clamp(input.lookDeltaX, -0.6, 0.6);
    const lookY = clamp(input.lookDeltaY, -0.6, 0.6);
    this.yaw = wrapAngle(this.yaw - lookX);
    this.pitch = clamp(this.pitch - lookY, MIN_PITCH_1P, MAX_PITCH_1P);

    const rawYawRate = wrapAngle(this.yaw - this.prevYaw) / dt;
    this.prevYaw = this.yaw;
    this.smoothedYawRate = damp(this.smoothedYawRate, clamp(rawYawRate, -6, 6), 10.0, dt);

    // 2. Smooth xrRig position tracking to hero feet/origin
    if (this.needsSnap) {
      this.smoothedRigPos.copy(state.position);
      this.vrRigYaw = this.yaw;
    } else {
      const xzAlpha = expAlpha(28.0, dt);
      const yAlpha = expAlpha(state.grounded ? 18.0 : 25.0, dt);
      this.smoothedRigPos.x += (state.position.x - this.smoothedRigPos.x) * xzAlpha;
      this.smoothedRigPos.y += (state.position.y - this.smoothedRigPos.y) * yAlpha;
      this.smoothedRigPos.z += (state.position.z - this.smoothedRigPos.z) * xzAlpha;
      this.vrRigYaw = this.yaw;
    }

    // Gently push desktop VR-sim eye clearance 0.18m outward along wallNormal during wall-runs
    // so skyscraper facades never clip the near plane (with strictly zero forced wall-run roll)
    if (
      (state.state === 'wall-running' || state.state === 'wall-crawling') &&
      state.wallNormal.lengthSq() > 1e-4
    ) {
      this.tmpVecA.copy(state.wallNormal).normalize().multiplyScalar(WALL_CLEARANCE_VR_SIM_M);
    } else {
      this.tmpVecA.set(0, 0, 0);
    }
    if (this.needsSnap) {
      this.wallClearanceOffset.copy(this.tmpVecA);
    } else {
      this.wallClearanceOffset.lerp(this.tmpVecA, expAlpha(14.0, dt));
    }

    const rigWorldX = this.smoothedRigPos.x + this.wallClearanceOffset.x;
    const rigWorldY = this.smoothedRigPos.y + this.wallClearanceOffset.y;
    const rigWorldZ = this.smoothedRigPos.z + this.wallClearanceOffset.z;

    if (xrRig !== null) {
      xrRig.position.set(rigWorldX, rigWorldY, rigWorldZ);
      xrRig.rotation.set(0, this.vrRigYaw, 0, 'YXZ');
    }

    // 3. Dynamic eye height inside xrRig derived cleanly from hero headPos
    const headValid =
      Number.isFinite(headPos.y) && (headPos.lengthSq() > 1e-4 || state.position.lengthSq() < 1e-4);
    const rawEyeHeight = headValid
      ? clamp(headPos.y - state.position.y, MIN_VR_EYE_HEIGHT_M, MAX_VR_EYE_HEIGHT_M)
      : DEFAULT_VR_EYE_HEIGHT_M;
    this.currentEyeHeight = this.needsSnap
      ? rawEyeHeight
      : damp(this.currentEyeHeight, rawEyeHeight, 16.0, dt);

    // Mild VR-comfort walking/wall-run bob
    const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);
    let targetBobAmp = 0;
    let bobFreq = 9.0;
    if (state.state === 'grounded' && horizSpeed > 1.4) {
      targetBobAmp = clamp((horizSpeed - 1.4) / 14.0, 0, 1);
      bobFreq = 8.5 + targetBobAmp * 4.5;
    } else if (state.state === 'wall-running' && state.speed > 2.5) {
      targetBobAmp = clamp(state.speed / 16.0, 0.3, 0.9);
      bobFreq = 12.0;
    }
    this.headBobAmp = this.needsSnap ? targetBobAmp : damp(this.headBobAmp, targetBobAmp, 10.0, dt);
    if (this.headBobAmp > 0.005) {
      this.headBobPhase = (this.headBobPhase + dt * bobFreq) % TWO_PI;
    }

    const bobY = Math.sin(this.headBobPhase * 2.0) * 0.016 * this.headBobAmp;
    const bobX = Math.cos(this.headBobPhase) * 0.01 * this.headBobAmp;

    // Subtle comfort-limited roll (0 when firstPersonHorizonLock = 1)
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    this.tmpRight.set(cosY, 0, -sinY);
    const rollFreedom = 1.0 - clamp(this.firstPersonHorizonLock, 0, 1);
    let targetRoll = 0;
    if (rollFreedom > 1e-4 && (state.state === 'swinging' || state.state === 'gliding')) {
      const latAccel = state.acceleration.dot(this.tmpRight);
      targetRoll = clamp(
        -latAccel * 0.004 * rollFreedom,
        -MAX_ROLL_VR_SIM_RAD * rollFreedom,
        MAX_ROLL_VR_SIM_RAD * rollFreedom
      );
    }
    this.currentRoll = this.needsSnap ? targetRoll : damp(this.currentRoll, targetRoll, 7.0, dt);

    // 4. Wider 86° VR-like FOV scaling dynamically at extreme dive/swing speed
    const speedT = clamp((state.speed - SPEED_LOW_MPS) / (SPEED_HIGH_MPS - SPEED_LOW_MPS), 0, 1);
    const highGT = clamp((state.gForce - 1.2) / 2.2, 0, 1);
    const targetFov = clamp(
      FOV_VR_SIM_BASE + speedT * 8.0 + highGT * 2.0 + state.diveEnergy * 2.5,
      FOV_VR_SIM_BASE,
      FOV_VR_SIM_MAX
    );
    this.currentFov = this.needsSnap ? targetFov : damp(this.currentFov, targetFov, 7.5, dt);
    this.applyFov(this.currentFov);

    // 5. Place camera at hero eye height inside xrRig (works whether parented to xrRig or scene)
    const eyeLocalY = this.currentEyeHeight + bobY + this.landingDip * 0.45;
    const groundY = world.getGroundHeight(rigWorldX, rigWorldZ);
    const minSurfaceY = world.isOverWater(rigWorldX, rigWorldZ) ? Math.max(groundY, 0.0) : groundY;
    const clampedWorldEyeY = Math.max(rigWorldY + eyeLocalY, minSurfaceY + GROUND_CLEARANCE_1P_M);
    const safeLocalEyeY = clampedWorldEyeY - rigWorldY;

    const cameraInsideXrRig = xrRig !== null && this.camera.parent === xrRig;
    if (cameraInsideXrRig) {
      this.camera.position.set(bobX, safeLocalEyeY, 0);
      this.tmpEuler.set(this.pitch, 0, this.currentRoll, 'YXZ');
      this.camera.quaternion.setFromEuler(this.tmpEuler);
    } else {
      this.camera.position.set(
        rigWorldX + cosY * bobX,
        clampedWorldEyeY,
        rigWorldZ - sinY * bobX
      );
      this.tmpEuler.set(this.pitch, this.yaw, this.currentRoll, 'YXZ');
      this.camera.quaternion.setFromEuler(this.tmpEuler);
    }

    if (xrRig !== null) {
      xrRig.updateMatrixWorld();
    }

    // 6. Drive dual simulated VR controllers (left & right hands + InputSnapshot VR aim vectors)
    this.updateSimulatedVrControllers(dt, state, input, xrRig, safeLocalEyeY);
  }

  private updateSimulatedVrControllers(
    dt: number,
    state: HeroPhysicsState,
    input: InputSnapshot,
    xrRig: THREE.Group | null,
    eyeLocalY: number
  ): void {
    // Organic inertial lag on handheld controller aim angles
    if (!this.simHandsInitialized || this.needsSnap) {
      this.simHandYaw = this.yaw;
      this.simHandPitch = this.pitch;
    } else {
      this.simHandYaw = dampAngle(this.simHandYaw, this.yaw, 22.0, dt);
      this.simHandPitch = damp(this.simHandPitch, this.pitch, 22.0, dt);
    }

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);

    // Camera world eye position and gaze direction (includes VR-sim wall clearance offset)
    const rigOriginX = this.smoothedRigPos.x + this.wallClearanceOffset.x;
    const rigOriginY = this.smoothedRigPos.y + this.wallClearanceOffset.y;
    const rigOriginZ = this.smoothedRigPos.z + this.wallClearanceOffset.z;
    this.tmpHeadPos.set(rigOriginX, rigOriginY + eyeLocalY, rigOriginZ);
    this.tmpLookDir.set(-sinY * cosP, sinP, -cosY * cosP);

    // Gaze convergence target (38m ahead, or active point-launch perch when aiming nearby)
    this.tmpGazeTarget.copy(this.tmpHeadPos).addScaledVector(this.tmpLookDir, 38.0);
    if (state.pointTarget.valid && state.pointTarget.distance > 3.0) {
      this.tmpGazeTarget.lerp(state.pointTarget.position, 0.35);
    }

    // Rig rotation quaternion (Y-only yaw) and inverse for local<->world hand conversions
    this.tmpEuler.set(0, this.vrRigYaw, 0, 'YXZ');
    this.tmpQuatA.setFromEuler(this.tmpEuler); // rigWorldQuat
    this.tmpQuatB.copy(this.tmpQuatA).invert(); // invRigWorldQuat

    const strideSwing = Math.sin(this.headBobPhase) * 0.14 * this.headBobAmp;
    const breathWave = Math.sin(this.shakeTime * 2.1) * 0.008;
    const pitchTiltSin = Math.sin(this.simHandPitch * 0.65);
    const pitchTiltCos = Math.cos(this.simHandPitch * 0.65);
    const yawLagDelta = wrapAngle(this.simHandYaw - this.yaw);

    // Update LEFT (-1) and RIGHT (+1) controllers
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const isLeft = sideIdx === 0;
      const sideSign = isLeft ? -1 : 1;
      const web = isLeft ? state.leftWeb : state.rightWeb;
      const triggerHeld = isLeft ? input.swingLeftHeld : input.swingHeld;

      // Ergonomic rest offset relative to eye inside xrRig local space
      let offX = sideSign * 0.27 + yawLagDelta * 0.08;
      let offY = -0.24 + breathWave * sideSign;
      let offZ = -0.42;

      // Procedural gesture adaptation by traversal state & input
      if (web.active) {
        // Raising wrist along taut web line with whip-out extension kick
        const whip = 1.0 - clamp(web.shootProgress, 0, 1);
        offX = sideSign * 0.21;
        offY = -0.1 + whip * 0.06;
        offZ = -0.56 - whip * 0.08;
      } else if (state.state === 'web-zipping' || state.state === 'point-launching') {
        offX = sideSign * 0.17;
        offY = -0.12;
        offZ = -0.58;
      } else if (state.webWingsOpen > 0.05) {
        const w = state.webWingsOpen;
        offX = sideSign * (0.27 + w * 0.3);
        offY = -0.24 + w * 0.06;
        offZ = -0.42 + w * 0.1;
      } else if (state.state === 'diving') {
        offX = sideSign * 0.23;
        offY = -0.34;
        offZ = -0.3;
      } else if (triggerHeld) {
        offX = sideSign * 0.22;
        offY = -0.14;
        offZ = -0.52;
      } else if (this.headBobAmp > 0.02) {
        // Counter-phase arm pump during sprinting / wall-running
        offZ += strideSwing * sideSign;
        offY += Math.abs(strideSwing) * 0.25;
      }

      // Tilt hand offset subtly with vertical view pitch so hands stay comfortably visible
      const pitchedY = offY * pitchTiltCos - offZ * pitchTiltSin * 0.45;
      const pitchedZ = offY * pitchTiltSin * 0.35 + offZ * pitchTiltCos;

      this.tmpHandLocalTarget.set(offX, eyeLocalY + pitchedY, pitchedZ);

      const localPos = isLeft ? this.simLeftLocalPos : this.simRightLocalPos;
      const localQuat = isLeft ? this.simLeftLocalQuat : this.simRightLocalQuat;
      const worldPos = isLeft ? this.simLeftOrigin : this.simRightOrigin;
      const prevWorldPos = isLeft ? this.simLeftPrevOrigin : this.simRightPrevOrigin;
      const aimDir = isLeft ? this.simLeftDir : this.simRightDir;
      const handVel = isLeft ? this.simLeftVel : this.simRightVel;

      if (!this.simHandsInitialized || this.needsSnap) {
        localPos.copy(this.tmpHandLocalTarget);
      } else {
        localPos.lerp(this.tmpHandLocalTarget, expAlpha(20.0, dt));
      }

      // Convert local hand position to world space
      worldPos.copy(localPos).applyQuaternion(this.tmpQuatA);
      worldPos.x += rigOriginX;
      worldPos.y += rigOriginY;
      worldPos.z += rigOriginZ;

      // Determine world-space aim direction (toward web anchor if attached, else gaze convergence)
      if (web.active) {
        this.tmpHandAimTarget.copy(web.anchor);
      } else {
        this.tmpHandAimTarget.copy(this.tmpGazeTarget);
      }
      aimDir.subVectors(this.tmpHandAimTarget, worldPos);
      const aimLenSq = aimDir.lengthSq();
      if (aimLenSq > 1e-6) {
        aimDir.multiplyScalar(1 / Math.sqrt(aimLenSq));
      } else {
        aimDir.copy(this.tmpLookDir);
      }

      // Build rig-local controller orientation looking along aimDir
      this.tmpVecA.copy(aimDir).applyQuaternion(this.tmpQuatB).normalize();
      this.tmpVecB.set(0, 0, 0);
      this.tmpMat4.lookAt(this.tmpVecB, this.tmpVecA, this.worldUp);
      localQuat.setFromRotationMatrix(this.tmpMat4);

      // Compute smooth hand velocity in world space (for VR web-pull physics gestures)
      if (!this.simHandsInitialized || this.needsSnap) {
        prevWorldPos.copy(worldPos);
        handVel.set(0, 0, 0);
      } else {
        this.tmpVecC.subVectors(worldPos, prevWorldPos).multiplyScalar(1 / dt);
        const speedSq = this.tmpVecC.lengthSq();
        if (speedSq > MAX_SIM_HAND_SPEED_MPS * MAX_SIM_HAND_SPEED_MPS) {
          this.tmpVecC.multiplyScalar(MAX_SIM_HAND_SPEED_MPS / Math.sqrt(speedSq));
        }
        handVel.lerp(this.tmpVecC, expAlpha(18.0, dt));
        prevWorldPos.copy(worldPos);
      }
    }

    this.simHandsInitialized = true;

    // Populate InputSnapshot VR controller vectors via dedicated internal scratch outputs
    // (never mutate caller-owned Vector3 references like WebXRSystem handVelocity in-place!)
    this.simOutLeftOrigin.copy(this.simLeftOrigin);
    this.simOutLeftDir.copy(this.simLeftDir);
    this.simOutLeftVel.copy(this.simLeftVel);
    this.simOutRightOrigin.copy(this.simRightOrigin);
    this.simOutRightDir.copy(this.simRightDir);
    this.simOutRightVel.copy(this.simRightVel);

    if (input.vrLeftAimOrigin === null) input.vrLeftAimOrigin = this.simOutLeftOrigin;
    if (input.vrLeftAimDir === null) input.vrLeftAimDir = this.simOutLeftDir;
    if (input.vrLeftHandVelocity === null) input.vrLeftHandVelocity = this.simOutLeftVel;
    if (input.vrRightAimOrigin === null) input.vrRightAimOrigin = this.simOutRightOrigin;
    if (input.vrRightAimDir === null) input.vrRightAimDir = this.simOutRightDir;
    if (input.vrRightHandVelocity === null) input.vrRightHandVelocity = this.simOutRightVel;

    // Drive matching simulated controller Object3Ds attached to xrRig + expose metadata
    if (xrRig !== null) {
      this.simControllersData.active = true;
      (xrRig.userData as { simulatedControllers?: SimulatedControllersData }).simulatedControllers =
        this.simControllersData;

      const children = xrRig.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child === this.camera) continue;
        const side = classifyRigChildController(child);
        if (side === 'left') {
          child.position.copy(this.simLeftLocalPos);
          child.quaternion.copy(this.simLeftLocalQuat);
        } else if (side === 'right') {
          child.position.copy(this.simRightLocalPos);
          child.quaternion.copy(this.simRightLocalQuat);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Shared Helpers
  // -------------------------------------------------------------------------

  private updateLandingFeel(dt: number, state: HeroPhysicsState): void {
    const justLanded =
      (state.grounded && !this.prevGrounded) ||
      (state.state === 'landing-roll' && state.stateTime < 0.06);

    if (justLanded && state.landingImpactSpeed > 6.5) {
      const impactT = clamp((state.landingImpactSpeed - 6.5) / 28.0, 0, 1);
      this.landingDipVel = Math.min(this.landingDipVel, -1.6 - impactT * 3.0);
      this.landingShake = Math.max(this.landingShake, 0.018 + impactT * 0.055);
    }

    // Critically damped vertical absorption spring
    const springK = 140.0;
    const springDamp = 22.0;
    const accel = -springK * this.landingDip - springDamp * this.landingDipVel;
    this.landingDipVel += accel * dt;
    this.landingDip = clamp(this.landingDip + this.landingDipVel * dt, -0.26, 0.08);
    if (Math.abs(this.landingDip) < 1e-4 && Math.abs(this.landingDipVel) < 1e-4) {
      this.landingDip = 0;
      this.landingDipVel = 0;
    }

    // Exponential micro-shake decay
    if (this.landingShake > 1e-4) {
      this.landingShake *= Math.exp(-9.5 * dt);
      if (this.landingShake < 1e-4) this.landingShake = 0;
    }
  }

  private applyFov(targetFov: number): void {
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private syncHeroCameraBasis(
    state: HeroPhysicsState,
    xrRig: THREE.Group | null,
    isXrPresenting: boolean
  ): void {
    if (isXrPresenting) {
      // Extract live 6DoF HMD world forward direction cleanly
      this.camera.getWorldDirection(this.tmpLookDir);
      if (this.tmpLookDir.lengthSq() < 1e-6) {
        this.tmpLookDir.copy(this.localForward);
        if (xrRig !== null) {
          this.tmpLookDir.applyQuaternion(xrRig.quaternion);
        }
      } else {
        this.tmpLookDir.normalize();
      }
      state.cameraForward.copy(this.tmpLookDir);

      // Compute horizon-aligned right vector (forward × worldUp)
      this.tmpRight.crossVectors(this.tmpLookDir, this.worldUp);
      if (this.tmpRight.lengthSq() > 1e-6) {
        this.tmpRight.normalize();
      } else {
        this.tmpRight.set(Math.cos(this.vrRigYaw), 0, -Math.sin(this.vrRigYaw));
      }
      state.cameraRight.copy(this.tmpRight);
      return;
    }

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);

    state.cameraForward.set(-sinY * cosP, sinP, -cosY * cosP).normalize();
    state.cameraRight.set(cosY, 0, -sinY);
  }
}
