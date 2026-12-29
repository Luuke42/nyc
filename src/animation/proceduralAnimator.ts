import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type {
  CameraMode,
  HandSide,
  HeroPhysicsState,
  HeroSuitId,
  SpatialWorldQuery,
  TraversalState,
  WebLineState,
} from '../types';

// =============================================================================
// CONSTANTS & MODULE-LEVEL ZERO-ALLOCATION SCRATCH MATH
// =============================================================================

const HERO_SUIT_URLS: Record<HeroSuitId, readonly string[]> = {
  'ps5-advanced': ['./assets/hero/hero_spider_ps5.glb', '/assets/hero/hero_spider_ps5.glb'],
  'ps5-symbiote': ['./assets/hero/hero_spider_symbiote.glb', '/assets/hero/hero_spider_symbiote.glb'],
  'classic-blender': ['./assets/hero/hero_spider.glb', '/assets/hero/hero_spider.glb'],
};

const HERO_HIPS_HEIGHT = 0.95;
const HERO_WALL_STANDOFF = 0.42;
const FOOT_SOLE_HEIGHT = 0.08;
const MAX_DT = 0.05;
const MIN_DT = 1e-4;
const HIDDEN_BONE_SCALE = 0.0001;
const INV_HIDDEN_BONE_SCALE = 1 / HIDDEN_BONE_SCALE;

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WORLD_DOWN = new THREE.Vector3(0, -1, 0);
const LOCAL_FWD = new THREE.Vector3(0, 0, -1);
const LOCAL_BACK = new THREE.Vector3(0, 0, 1);
const LOCAL_RIGHT = new THREE.Vector3(1, 0, 0);
const LOCAL_X = new THREE.Vector3(1, 0, 0);
const LOCAL_Y = new THREE.Vector3(0, 1, 0);
const LOCAL_Z = new THREE.Vector3(0, 0, 1);
const QUAT_IDENTITY = new THREE.Quaternion();
const QUAT_Y180 = new THREE.Quaternion().setFromAxisAngle(WORLD_UP, Math.PI);

// Shared scratch objects for spring integrators (never escape their methods)
const _spQTarget = new THREE.Quaternion();
const _spQErr = new THREE.Quaternion();
const _spQDelta = new THREE.Quaternion();
const _spVAxis = new THREE.Vector3();

// =============================================================================
// MATH UTILITIES & ZERO-ALLOCATION SPRING SOLVERS
// =============================================================================

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const denom = e1 - e0;
  if (Math.abs(denom) < 1e-8) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function softClampDistance(d: number, minD: number, maxD: number): number {
  if (d <= minD) return minD;
  const softStart = maxD * 0.94;
  if (d <= softStart) return d;
  const excess = d - softStart;
  const span = maxD - softStart;
  return softStart + span * (1 - Math.exp(-excess / Math.max(span, 1e-4)));
}

class SpringFloat {
  value: number;
  velocity = 0;

  constructor(initial = 0) {
    this.value = Number.isFinite(initial) ? initial : 0;
  }

  reset(v: number): void {
    this.value = Number.isFinite(v) ? v : 0;
    this.velocity = 0;
  }

  update(target: number, stiffness: number, damping: number, dt: number): number {
    if (dt <= 0 || !Number.isFinite(dt) || !Number.isFinite(target)) {
      return this.value;
    }

    const k = Number.isFinite(stiffness) && stiffness > 0 ? stiffness : 0;
    const c = Number.isFinite(damping) && damping > 0 ? damping : 0;
    const safeDt = dt > 1.0 ? 1.0 : dt;
    const steps = Math.max(1, Math.ceil(safeDt / 0.008));
    const h = safeDt / steps;
    const kh = k * h;
    const invDenom = 1 / (1 + c * h + kh * h);

    let val = Number.isFinite(this.value) ? this.value : target;
    let vel = Number.isFinite(this.velocity) ? this.velocity : 0;

    for (let i = 0; i < steps; i++) {
      // Unconditionally stable semi-implicit Euler: update velocity first, then position
      vel = (vel + (target - val) * kh) * invDenom;
      val += vel * h;
    }

    this.value = val;
    this.velocity = vel;
    return val;
  }
}

class SpringVec3 {
  readonly value = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();

  constructor(x = 0, y = 0, z = 0) {
    this.value.set(x, y, z);
  }

  reset(x: number, y: number, z: number): void {
    this.value.set(x, y, z);
    this.velocity.set(0, 0, 0);
  }

  update(target: THREE.Vector3, stiffness: number, damping: number, dt: number): THREE.Vector3 {
    if (
      dt <= 0 ||
      !Number.isFinite(dt) ||
      !Number.isFinite(target.x) ||
      !Number.isFinite(target.y) ||
      !Number.isFinite(target.z)
    ) {
      return this.value;
    }

    const k = Number.isFinite(stiffness) && stiffness > 0 ? stiffness : 0;
    const c = Number.isFinite(damping) && damping > 0 ? damping : 0;
    const safeDt = dt > 1.0 ? 1.0 : dt;
    const steps = Math.max(1, Math.ceil(safeDt / 0.008));
    const h = safeDt / steps;
    const kh = k * h;
    const invDenom = 1 / (1 + c * h + kh * h);

    const tx = target.x;
    const ty = target.y;
    const tz = target.z;
    let px = Number.isFinite(this.value.x) ? this.value.x : tx;
    let py = Number.isFinite(this.value.y) ? this.value.y : ty;
    let pz = Number.isFinite(this.value.z) ? this.value.z : tz;
    let vx = Number.isFinite(this.velocity.x) ? this.velocity.x : 0;
    let vy = Number.isFinite(this.velocity.y) ? this.velocity.y : 0;
    let vz = Number.isFinite(this.velocity.z) ? this.velocity.z : 0;

    for (let i = 0; i < steps; i++) {
      // Unconditionally stable semi-implicit Euler: update velocity first, then position
      vx = (vx + (tx - px) * kh) * invDenom;
      vy = (vy + (ty - py) * kh) * invDenom;
      vz = (vz + (tz - pz) * kh) * invDenom;
      px += vx * h;
      py += vy * h;
      pz += vz * h;
    }

    this.value.set(px, py, pz);
    this.velocity.set(vx, vy, vz);
    return this.value;
  }
}

/**
 * Critically/under-damped SO(3) quaternion spring with shortest-arc log/exp integration.
 * Substepped and implicitly stabilized for unconditional stability at <=20 FPS,
 * zero per-frame allocations, and zero gimbal lock.
 */
class SpringQuat {
  readonly value = new THREE.Quaternion();
  readonly angVel = new THREE.Vector3();

  reset(q: THREE.Quaternion): void {
    this.value.copy(q).normalize();
    this.angVel.set(0, 0, 0);
  }

  update(target: THREE.Quaternion, stiffness: number, damping: number, dt: number): THREE.Quaternion {
    if (dt <= 0 || !Number.isFinite(dt)) {
      return this.value;
    }

    const tLenSq = target.lengthSq();
    if (!Number.isFinite(tLenSq) || tLenSq < 1e-12) {
      return this.value;
    }
    _spQTarget.copy(target).normalize();

    const qLenSq = this.value.lengthSq();
    if (!Number.isFinite(qLenSq) || qLenSq < 1e-12) {
      this.value.identity();
    } else if (Math.abs(qLenSq - 1) > 1e-6) {
      this.value.normalize();
    }
    if (
      !Number.isFinite(this.angVel.x) ||
      !Number.isFinite(this.angVel.y) ||
      !Number.isFinite(this.angVel.z)
    ) {
      this.angVel.set(0, 0, 0);
    }

    const k = Number.isFinite(stiffness) && stiffness > 0 ? stiffness : 0;
    const c = Number.isFinite(damping) && damping > 0 ? damping : 0;
    const safeDt = dt > 1.0 ? 1.0 : dt;
    const steps = Math.max(1, Math.ceil(safeDt / 0.008));
    const h = safeDt / steps;
    const kh = k * h;
    const invDenom = 1 / (1 + c * h + kh * h);
    const maxOmega = 36.0;

    for (let i = 0; i < steps; i++) {
      // Shortest-arc error quaternion: qErr = target * inverse(value)
      _spQErr.copy(this.value).invert().premultiply(_spQTarget);
      if (_spQErr.w < 0) {
        _spQErr.x = -_spQErr.x;
        _spQErr.y = -_spQErr.y;
        _spQErr.z = -_spQErr.z;
        _spQErr.w = -_spQErr.w;
      }

      const sinHalf = Math.sqrt(
        _spQErr.x * _spQErr.x + _spQErr.y * _spQErr.y + _spQErr.z * _spQErr.z
      );
      let errX = 0;
      let errY = 0;
      let errZ = 0;
      if (sinHalf > 1e-6) {
        const angle = 2 * Math.atan2(sinHalf, _spQErr.w);
        const scale = angle / sinHalf;
        errX = _spQErr.x * scale;
        errY = _spQErr.y * scale;
        errZ = _spQErr.z * scale;
      }

      // Unconditionally stable semi-implicit Euler: update angular velocity first, then orientation
      this.angVel.x = (this.angVel.x + errX * kh) * invDenom;
      this.angVel.y = (this.angVel.y + errY * kh) * invDenom;
      this.angVel.z = (this.angVel.z + errZ * kh) * invDenom;

      // Clamp extreme angular velocity and explicitly normalize axis BEFORE setFromAxisAngle
      let speed = this.angVel.length();
      if (speed > maxOmega) {
        this.angVel.multiplyScalar(maxOmega / speed);
        speed = maxOmega;
      }

      const stepAngle = Math.min(speed * h, 1.5);
      if (speed > 1e-7 && stepAngle > 1e-7) {
        _spVAxis.copy(this.angVel).normalize();
        _spQDelta.setFromAxisAngle(_spVAxis, stepAngle);
        this.value.premultiply(_spQDelta).normalize();
      }
    }
    return this.value;
  }
}

// =============================================================================
// INTERNAL RIG & ANIMATION DATA TYPES
// =============================================================================

type HandGesture = 'relaxed' | 'thwip' | 'grip' | 'fist' | 'open-splay' | 'dive-blade';

export type CombatPoseKind =
  | 'punch-left'
  | 'punch-right'
  | 'kick'
  | 'web-shot-left'
  | 'web-shot-right'
  | 'dodge';

interface FingerJointState {
  bone: THREE.Object3D;
  restQuat: THREE.Quaternion;
}

interface FingerChainRig {
  thumb: FingerJointState[];
  index: FingerJointState[];
  middle: FingerJointState[];
  ring: FingerJointState[];
  pinky: FingerJointState[];
  /** +1 if thumb adducts toward +Z_local, -1 if -Z_local */
  thumbAdductSign: number;
}

interface ArmChainRig {
  shoulder: THREE.Object3D | null;
  arm: THREE.Object3D;
  foreArm: THREE.Object3D;
  hand: THREE.Object3D;
  shoulderRestQuat: THREE.Quaternion;
  armRestPos: THREE.Vector3;
  armRestQuat: THREE.Quaternion;
  foreArmRestQuat: THREE.Quaternion;
  handRestQuat: THREE.Quaternion;
  upperLen: number;
  lowerLen: number;
  /** +1 if bone local +X points toward elbow pole (physical right arm), -1 if -X (physical left arm) */
  elbowPoleXSign: number;
  fingers: FingerChainRig;
}

interface LegChainRig {
  upLeg: THREE.Object3D;
  leg: THREE.Object3D;
  foot: THREE.Object3D;
  toeBase: THREE.Object3D | null;
  upLegRestQuat: THREE.Quaternion;
  legRestQuat: THREE.Quaternion;
  footRestQuat: THREE.Quaternion;
  toeRestQuat: THREE.Quaternion;
  upperLen: number;
  lowerLen: number;
}

interface HeroRig {
  sceneRoot: THREE.Object3D;
  hips: THREE.Object3D;
  spine: THREE.Object3D;
  spine1: THREE.Object3D;
  spine2: THREE.Object3D;
  neck: THREE.Object3D;
  head: THREE.Object3D;
  hipsRestPos: THREE.Vector3;
  hipsRestQuat: THREE.Quaternion;
  spineRestQuat: THREE.Quaternion;
  spine1RestQuat: THREE.Quaternion;
  spine2RestQuat: THREE.Quaternion;
  neckRestQuat: THREE.Quaternion;
  headRestPos: THREE.Vector3;
  headRestQuat: THREE.Quaternion;
  leftEye: THREE.Object3D | null;
  rightEye: THREE.Object3D | null;
  leftEyeRestPos: THREE.Vector3;
  rightEyeRestPos: THREE.Vector3;
  leftEyeRestQuat: THREE.Quaternion;
  rightEyeRestQuat: THREE.Quaternion;
  /** Local +Z roll sign so positive squint tilts outer eye corner UP and inner corner DOWN (fierce inward V). */
  leftEyeSquintRollSign: number;
  rightEyeSquintRollSign: number;
  leftArm: ArmChainRig;
  rightArm: ArmChainRig;
  leftLeg: LegChainRig;
  rightLeg: LegChainRig;
  isFallback: boolean;
}

interface FingerTargetPose {
  thumbCurl: number;
  thumbAdduct: number;
  indexCurl: number;
  middleCurl: number;
  ringCurl: number;
  pinkyCurl: number;
  splay: number;
}

interface HandBlendState {
  thumbCurl: number;
  thumbAdduct: number;
  indexCurl: number;
  middleCurl: number;
  ringCurl: number;
  pinkyCurl: number;
  splay: number;
  thwipTimer: number;
  wasWebActive: boolean;
}

interface WebWingMeshData {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  cols: number;
  rows: number;
}

// =============================================================================
// GESTURE TARGET PRESETS (PRE-ALLOCATED CONSTANTS)
// =============================================================================

const GESTURE_PRESETS: Record<HandGesture, FingerTargetPose> = {
  relaxed: {
    thumbCurl: 0.25,
    thumbAdduct: 0.22,
    indexCurl: 0.28,
    middleCurl: 0.36,
    ringCurl: 0.44,
    pinkyCurl: 0.52,
    splay: 0.04,
  },
  // Iconic 2-finger web-shooter THWIP! Middle & ring folded to palm, index & pinky extended!
  thwip: {
    thumbCurl: 0.20,
    thumbAdduct: 0.10,
    indexCurl: -0.06,
    middleCurl: 1.48,
    ringCurl: 1.52,
    pinkyCurl: -0.08,
    splay: 0.14,
  },
  // Tight silk-strand grip while swinging
  grip: {
    thumbCurl: 0.72,
    thumbAdduct: 0.65,
    indexCurl: 1.24,
    middleCurl: 1.32,
    ringCurl: 1.35,
    pinkyCurl: 1.28,
    splay: -0.02,
  },
  // Athletic sprint / roll fist
  fist: {
    thumbCurl: 0.85,
    thumbAdduct: 0.78,
    indexCurl: 1.42,
    middleCurl: 1.48,
    ringCurl: 1.50,
    pinkyCurl: 1.45,
    splay: -0.04,
  },
  // Wall-crawl / perch / 3-point superhero ground plant
  'open-splay': {
    thumbCurl: 0.08,
    thumbAdduct: -0.15,
    indexCurl: 0.14,
    middleCurl: 0.16,
    ringCurl: 0.18,
    pinkyCurl: 0.16,
    splay: 0.18,
  },
  // Streamlined aerodynamic dive blade
  'dive-blade': {
    thumbCurl: 0.12,
    thumbAdduct: 0.45,
    indexCurl: 0.04,
    middleCurl: 0.05,
    ringCurl: 0.06,
    pinkyCurl: 0.07,
    splay: -0.05,
  },
};

// =============================================================================
// PROCEDURAL HERO ANIMATOR
// =============================================================================

export class ProceduralHeroAnimator {
  readonly root: THREE.Group;

  private readonly scene: THREE.Scene;
  private readonly bodyPivot: THREE.Group;
  private readonly modelPivot: THREE.Group;

  private rig: HeroRig | null = null;
  private currentSuit: HeroSuitId = 'ps5-advanced';
  private suitLoadToken = 0;
  private visibilityMode: CameraMode = 'third-person';
  private disposed = false;
  private initialized = false;

  // Procedural Web-Wing meshes & shared material/texture
  private readonly webWingGroup: THREE.Group;
  private readonly webWingMaterial: THREE.MeshStandardMaterial;
  private readonly webWingTexture: THREE.CanvasTexture;
  private readonly leftWing: WebWingMeshData;
  private readonly rightWing: WebWingMeshData;

  // Springs (zero allocation)
  private readonly bodyQuatSpring = new SpringQuat();
  private readonly hipsOffsetSpring = new SpringVec3();
  private readonly spinePitchSpring = new SpringFloat(0);
  private readonly spineYawSpring = new SpringFloat(0);
  private readonly spineRollSpring = new SpringFloat(0);
  private readonly headLookSpring = new SpringQuat();
  private readonly leftEyeSquintSpring = new SpringFloat(0);
  private readonly rightEyeSquintSpring = new SpringFloat(0);

  private readonly leftHandTargetSpring = new SpringVec3(-0.34, 0.92, -0.10);
  private readonly rightHandTargetSpring = new SpringVec3(0.34, 0.92, -0.10);
  private readonly leftFootTargetSpring = new SpringVec3(-0.12, 0.08, 0.0);
  private readonly rightFootTargetSpring = new SpringVec3(0.12, 0.08, 0.0);
  private readonly leftHandPoleSpring = new SpringVec3(-0.65, -0.35, 0.70);
  private readonly rightHandPoleSpring = new SpringVec3(0.65, -0.35, 0.70);
  private readonly leftKneePoleSpring = new SpringVec3(-0.18, 0.10, -0.98);
  private readonly rightKneePoleSpring = new SpringVec3(0.18, 0.10, -0.98);

  // Continuous kinematic state
  private stridePhase = 0;
  private wallCrawlPhase = 0;
  private airFlipPitch = 0;
  private airFlipYaw = 0;
  private airFlipRoll = 0;
  private prevState: TraversalState = 'grounded';
  private landingIsRoll = false;
  private smoothFacingYaw = 0;
  private wingOpenSmooth = 0;
  private smoothedWallDist = HERO_WALL_STANDOFF;
  private wallDistPrimed = false;
  private wallRunLeanSmooth = 0;
  private wallCornerWhipSmooth = 0;
  private wallVaultFlipActive = false;
  private wallVaultFlipElapsed = 0;
  private wallVaultFlipDuration = 0.56;
  private wallVaultTwistSign = 0;
  private wallVaultTuckEnv = 0;

  // Lightweight zero-allocation combat pose overlay
  private combatPoseType: CombatPoseKind | null = null;
  private combatPoseTimer = 0;
  private combatPoseDuration = 0.26;
  private readonly combatTargetWorld = new THREE.Vector3();
  private combatHasTarget = false;
  private combatProgress = 0;
  private combatBlend = 0;
  private combatDodgeDirSign = 1;

  private readonly leftHandBlend: HandBlendState = {
    thumbCurl: 0.25,
    thumbAdduct: 0.22,
    indexCurl: 0.28,
    middleCurl: 0.36,
    ringCurl: 0.44,
    pinkyCurl: 0.52,
    splay: 0.04,
    thwipTimer: 0,
    wasWebActive: false,
  };
  private readonly rightHandBlend: HandBlendState = {
    thumbCurl: 0.25,
    thumbAdduct: 0.22,
    indexCurl: 0.28,
    middleCurl: 0.36,
    ringCurl: 0.44,
    pinkyCurl: 0.52,
    splay: 0.04,
    thwipTimer: 0,
    wasWebActive: false,
  };

  // Cached true unscaled world transforms (accurate even in first-person & VR!)
  private readonly cachedLeftHandWorld = new THREE.Vector3();
  private readonly cachedRightHandWorld = new THREE.Vector3();
  private readonly cachedHeadPosWorld = new THREE.Vector3();
  private readonly cachedHeadQuatWorld = new THREE.Quaternion();

  // Pre-allocated scratch math objects (ZERO per-frame heap allocations!)
  private readonly _v0 = new THREE.Vector3();
  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();
  private readonly _v4 = new THREE.Vector3();
  private readonly _v5 = new THREE.Vector3();
  private readonly _v6 = new THREE.Vector3();
  private readonly _vFwd = new THREE.Vector3();
  private readonly _vRight = new THREE.Vector3();
  private readonly _vUp = new THREE.Vector3();
  private readonly _vHorizVel = new THREE.Vector3();
  private readonly _vAnchorDir = new THREE.Vector3();
  private readonly _vWallUp = new THREE.Vector3();
  private readonly _vWallRight = new THREE.Vector3();
  private readonly _vWallNormal = new THREE.Vector3(0, 0, 1);
  private readonly _vWallRunDir = new THREE.Vector3(0, 1, 0);
  private readonly _vWallSideRight = new THREE.Vector3(1, 0, 0);
  private readonly _vWallContactOrigin = new THREE.Vector3();
  private readonly _vLookDir = new THREE.Vector3();
  private readonly _vLookLocal = new THREE.Vector3();
  private readonly _vHipsOffset = new THREE.Vector3();

  private readonly _vLHandTarget = new THREE.Vector3();
  private readonly _vRHandTarget = new THREE.Vector3();
  private readonly _vLHandPole = new THREE.Vector3();
  private readonly _vRHandPole = new THREE.Vector3();
  private readonly _vLFootTarget = new THREE.Vector3();
  private readonly _vRFootTarget = new THREE.Vector3();
  private readonly _vLKneePole = new THREE.Vector3();
  private readonly _vRKneePole = new THREE.Vector3();
  private readonly _vLFootNormal = new THREE.Vector3(0, 1, 0);
  private readonly _vRFootNormal = new THREE.Vector3(0, 1, 0);
  private readonly _vLFootFwd = new THREE.Vector3(0, 0, -1);
  private readonly _vRFootFwd = new THREE.Vector3(0, 0, -1);

  private readonly _vRayOrigin = new THREE.Vector3();
  private readonly _vRayDir = new THREE.Vector3();
  private readonly _vIKUpperPos = new THREE.Vector3();
  private readonly _vIKToTarget = new THREE.Vector3();
  private readonly _vIKDirT = new THREE.Vector3();
  private readonly _vIKBendDir = new THREE.Vector3();
  private readonly _vIKMidPos = new THREE.Vector3();
  private readonly _vIKUpperDir = new THREE.Vector3();
  private readonly _vIKLowerDir = new THREE.Vector3();
  private readonly _vIKBasisX = new THREE.Vector3();
  private readonly _vIKBasisY = new THREE.Vector3();
  private readonly _vIKBasisZ = new THREE.Vector3();

  private readonly _vWingShoulder = new THREE.Vector3();
  private readonly _vWingElbow = new THREE.Vector3();
  private readonly _vWingWrist = new THREE.Vector3();
  private readonly _vWingRibs = new THREE.Vector3();
  private readonly _vWingWaist = new THREE.Vector3();
  private readonly _vWingArmPt = new THREE.Vector3();
  private readonly _vWingTorsoPt = new THREE.Vector3();
  private readonly _vWingPt = new THREE.Vector3();
  private readonly _vWingNormal = new THREE.Vector3();

  private readonly _vCombatTarget = new THREE.Vector3();
  private readonly _vCombatPole = new THREE.Vector3();
  private readonly _vCombatAimDir = new THREE.Vector3();
  private readonly _vCombatShoulder = new THREE.Vector3();
  private readonly _vCombatFwd = new THREE.Vector3();

  private readonly _q0 = new THREE.Quaternion();
  private readonly _q1 = new THREE.Quaternion();
  private readonly _q2 = new THREE.Quaternion();
  private readonly _qBodyTarget = new THREE.Quaternion();
  private readonly _qFacing = new THREE.Quaternion();
  private readonly _qFlip = new THREE.Quaternion();
  private readonly _qCombatOverlay = new THREE.Quaternion();
  private readonly _qParentWorld = new THREE.Quaternion();
  private readonly _qParentInv = new THREE.Quaternion();
  private readonly _qDesiredWorld = new THREE.Quaternion();
  private readonly _qHeadTarget = new THREE.Quaternion();

  private readonly _m0 = new THREE.Matrix4();
  private readonly _mInvRoot = new THREE.Matrix4();
  private readonly _e0 = new THREE.Euler(0, 0, 0, 'YXZ');

  private readonly _nozzleLocal = new THREE.Vector3(0, 0.014, -0.032);
  private readonly _eyeBridgeLocal = new THREE.Vector3(0, 0.064, 0.062);

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Hierarchy:
    //   root (at state.position)
    //     ├── bodyPivot (at (0, 0.95, 0) — rotates hero around true center of mass!)
    //     │     └── modelPivot (at (0, -0.95, 0), rotY = PI so GLB +Z face -> -Z forward!)
    //     │           └── loaded GLB Armature (or sculpted fallback rig)
    //     └── webWingGroup (root-local dynamic procedural silk web-wings)
    this.root = new THREE.Group();
    this.root.name = 'HeroRoot';

    this.bodyPivot = new THREE.Group();
    this.bodyPivot.name = 'HeroBodyPivot';
    this.bodyPivot.position.set(0, HERO_HIPS_HEIGHT, 0);
    this.root.add(this.bodyPivot);

    this.modelPivot = new THREE.Group();
    this.modelPivot.name = 'HeroModelPivot';
    this.modelPivot.position.set(0, -HERO_HIPS_HEIGHT, 0);
    this.modelPivot.rotation.y = Math.PI;
    this.bodyPivot.add(this.modelPivot);

    // Procedural translucent spider-silk Web-Wings
    this.webWingGroup = new THREE.Group();
    this.webWingGroup.name = 'HeroWebWings';
    this.webWingGroup.visible = false;
    this.root.add(this.webWingGroup);

    this.webWingTexture = this.createWebWingTexture();
    this.webWingMaterial = new THREE.MeshStandardMaterial({
      map: this.webWingTexture,
      alphaMap: this.webWingTexture,
      color: new THREE.Color(0xf4f8ff),
      emissive: new THREE.Color(0x9fc4e8),
      emissiveIntensity: 0.18,
      roughness: 0.32,
      metalness: 0.12,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.leftWing = this.createWebWingMesh('LeftWebWing');
    this.rightWing = this.createWebWingMesh('RightWebWing');
    this.webWingGroup.add(this.leftWing.mesh, this.rightWing.mesh);

    this.scene.add(this.root);
  }

  // ===========================================================================
  // PUBLIC API
  // ===========================================================================

  public getCurrentSuit(): HeroSuitId {
    return this.currentSuit;
  }

  public async setSuit(suitId: HeroSuitId): Promise<boolean> {
    if (this.disposed) return false;

    const token = ++this.suitLoadToken;
    const loaded = await this.loadAndBindSuit(suitId, token);
    if (loaded) {
      return true;
    }

    if (this.disposed || token !== this.suitLoadToken) {
      return false;
    }

    // Fall back smoothly to classic Blender 50-bone suit if a custom suit fails
    if (suitId !== 'classic-blender') {
      const fallbackOk = await this.loadAndBindSuit('classic-blender', token);
      if (fallbackOk) {
        return false;
      }
      if (this.disposed || token !== this.suitLoadToken) {
        return false;
      }
    }

    // Sculpted articulated fallback rig ONLY if we still have no loaded GLB rig at all
    if (!this.rig) {
      this.rig = this.buildSculptedFallbackRig();
      this.currentSuit = 'classic-blender';
      this.applyVisibilityMask();
      if (this.root.visible) {
        this.root.updateMatrixWorld(true);
      }
    }
    return false;
  }

  private async loadAndBindSuit(suitId: HeroSuitId, token: number): Promise<boolean> {
    const urls = HERO_SUIT_URLS[suitId];
    if (!urls || urls.length === 0) return false;

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    let loadedGltf: GLTF | null = null;
    for (const url of urls) {
      if (this.disposed || token !== this.suitLoadToken) return false;
      try {
        const candidate = await loader.loadAsync(url);
        if (this.disposed || token !== this.suitLoadToken) {
          if (candidate?.scene) {
            this.disposeObjectTree(candidate.scene);
          }
          return false;
        }
        if (candidate?.scene) {
          loadedGltf = candidate;
          break;
        }
      } catch {
        // Try next candidate path or fall back cleanly
      }
    }

    if (!loadedGltf?.scene) return false;

    if (this.disposed || token !== this.suitLoadToken) {
      this.disposeObjectTree(loadedGltf.scene);
      return false;
    }

    const bound = this.bindGltfRig(loadedGltf.scene);
    if (!bound) {
      // GLB loaded but failed skeleton binding — dispose all GPU resources safely!
      this.disposeObjectTree(loadedGltf.scene);
      return false;
    }

    const previousRig = this.rig;
    this.rig = bound;
    this.currentSuit = suitId;
    if (previousRig) {
      previousRig.sceneRoot.parent?.remove(previousRig.sceneRoot);
      this.disposeObjectTree(previousRig.sceneRoot);
    }

    this.applyVisibilityMask();
    if (this.root.visible) {
      this.root.updateMatrixWorld(true);
    }
    return true;
  }

  async load(): Promise<void> {
    if (this.disposed) return;
    await this.setSuit('ps5-advanced');
  }

  setVisibilityMode(mode: CameraMode): void {
    this.visibilityMode = mode;
    this.applyVisibilityMask();
    if (this.rig && this.root.visible) {
      this.root.updateMatrixWorld(true);
    }
  }

  public triggerCombatPose(
    kind: 'punch-left' | 'punch-right' | 'kick' | 'web-shot-left' | 'web-shot-right' | 'dodge',
    targetPos?: THREE.Vector3
  ): void {
    if (this.disposed) return;

    // Absorb any active analytical 360° kick/dodge overlay into the body spring before switching
    // so rapid combo chains or dodge-cancels transition cleanly with ZERO orientation pop!
    if (
      this.combatPoseTimer > 0 &&
      (this.combatPoseType === 'kick' || this.combatPoseType === 'dodge')
    ) {
      this.bodyQuatSpring.value.copy(this.bodyPivot.quaternion).normalize();
    }

    this.combatPoseType = kind;
    this.combatPoseDuration = kind === 'kick' ? 0.34 : kind === 'dodge' ? 0.38 : 0.26;
    this.combatPoseTimer = this.combatPoseDuration;
    this.combatProgress = 0;
    this.combatBlend = 0;

    if (
      targetPos &&
      Number.isFinite(targetPos.x) &&
      Number.isFinite(targetPos.y) &&
      Number.isFinite(targetPos.z)
    ) {
      this.combatTargetWorld.copy(targetPos);
      this.combatHasTarget = true;
    } else {
      this.combatHasTarget = false;
    }

    if (kind === 'web-shot-left') {
      this.leftHandBlend.thwipTimer = Math.max(this.leftHandBlend.thwipTimer, 0.28);
    } else if (kind === 'web-shot-right') {
      this.rightHandBlend.thwipTimer = Math.max(this.rightHandBlend.thwipTimer, 0.28);
    } else if (kind === 'dodge') {
      this.combatDodgeDirSign = -this.combatDodgeDirSign;
    }
  }

  private updateCombatPoseClock(dt: number): void {
    if (this.combatPoseTimer <= 0 || this.combatPoseType === null) {
      this.combatPoseTimer = 0;
      this.combatPoseType = null;
      this.combatProgress = 0;
      this.combatBlend = 0;
      return;
    }

    this.combatPoseTimer = Math.max(0, this.combatPoseTimer - dt);
    const dur = this.combatPoseDuration > 1e-4 ? this.combatPoseDuration : 0.26;
    const u = clamp(1 - this.combatPoseTimer / dur, 0, 1);
    this.combatProgress = u;

    if (this.combatPoseTimer <= 0) {
      this.combatPoseType = null;
      this.combatBlend = 0;
      return;
    }

    // Crisp athletic strike snap-in + smooth release back to locomotion/swinging (ZERO pop!)
    const attackEnd = this.combatPoseType === 'dodge' ? 0.14 : 0.16;
    const releaseStart =
      this.combatPoseType === 'dodge' ? 0.68 : this.combatPoseType === 'kick' ? 0.60 : 0.56;
    this.combatBlend = smoothstep(0.0, attackEnd, u) * (1.0 - smoothstep(releaseStart, 1.0, u));
  }

  update(dt: number, time: number, state: HeroPhysicsState, world: SpatialWorldQuery): void {
    if (this.disposed) return;

    const clampedDt = clamp(dt, MIN_DT, MAX_DT);
    this.updateCombatPoseClock(clampedDt);

    // 1. Place hero root at physics feet origin
    this.root.position.copy(state.position);

    // Initialize continuous state cleanly on first update
    if (!this.initialized) {
      this.initialized = true;
      this.smoothFacingYaw = state.facingYaw;
      this._qFacing.setFromAxisAngle(WORLD_UP, state.facingYaw);
      this.bodyQuatSpring.reset(this._qFacing);
      this.headLookSpring.reset(QUAT_IDENTITY);
      this.prevState = state.state;
      this.cachedHeadPosWorld.copy(state.position).addScaledVector(WORLD_UP, 1.66);
      this.cachedHeadQuatWorld.copy(this._qFacing);
      this.cachedLeftHandWorld.copy(state.position).addScaledVector(WORLD_UP, 1.25);
      this.cachedRightHandWorld.copy(state.position).addScaledVector(WORLD_UP, 1.25);
    }

    // Detect state entry transitions (e.g. landing-roll mode selection, flip reset)
    if (state.state !== this.prevState) {
      this.onStateTransition(this.prevState, state.state, state);
      this.prevState = state.state;
    }

    const rig = this.rig;
    if (!rig) {
      // Rig still streaming — maintain sensible unscaled transforms for camera/webs
      this.root.visible = this.visibilityMode !== 'vr';
      this.updateUnloadedFallbackTransforms(state);
      return;
    }

    // 2. Restore true 1.0 bone scales & head rest offset BEFORE solving IK & caching world transforms
    this.restoreFullBoneScales(rig);

    // 3. Compute whole-body orientation, hips offset, and spine bend targets
    this.updateWholeBodyAndSpine(clampedDt, time, state, world, rig);

    // Update root/body/spine world matrices once before solving limb IK & head look-at
    this.root.updateMatrixWorld(true);

    // 4. Solve both arms (clavicle elevation + exact 2-bone analytical IK + wrist + 5-finger gestures)
    this.updateArmsAndHands(clampedDt, time, state, world, rig);

    // 5. Solve both legs (ground/wall raycast + exact 2-bone analytical IK + surface-aligned feet + toes)
    this.updateLegsAndFeet(clampedDt, time, state, world, rig);

    // 6. Solve expressive Head/Neck look-at (SpringQuat) & mechanical eye lens squint
    this.updateHeadAndEyes(clampedDt, time, state, rig);

    // 7. Refresh world matrices on FULL-SCALE skeleton and cache exact unscaled hand & head world transforms
    this.root.updateMatrixWorld(true);
    this.cacheTrueWorldTransforms(rig);

    // 8. Update translucent procedural Web-Wings smoothly attached between arms & ribs
    this.updateWebWings(clampedDt, time, state, rig);

    // 9. Apply 1st-person / VR visibility masking AFTER caching true world transforms
    if (this.visibilityMode === 'vr') {
      this.root.visible = false;
    } else if (this.visibilityMode === 'first-person') {
      this.applyVisibilityMask();
      this.root.updateMatrixWorld(true);
    } else {
      this.root.visible = true;
    }
  }

  getHandWorldPos(side: HandSide, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(side === 'left' ? this.cachedLeftHandWorld : this.cachedRightHandWorld);
  }

  getHeadWorldTransform(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.copy(this.cachedHeadPosWorld);
    outQuat.copy(this.cachedHeadQuatWorld);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.leftWing.geometry.dispose();
    this.rightWing.geometry.dispose();
    this.webWingMaterial.dispose();
    this.webWingTexture.dispose();

    if (this.rig) {
      this.disposeObjectTree(this.rig.sceneRoot);
      this.rig.sceneRoot.parent?.remove(this.rig.sceneRoot);
      this.rig = null;
    }

    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  private disposeObjectTree(root: THREE.Object3D): void {
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    const disposedTex = new Set<THREE.Texture>();
    const disposedSkeletons = new Set<THREE.Skeleton>();

    root.traverse((obj) => {
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
        const skel = (obj as THREE.SkinnedMesh).skeleton;
        if (skel && !disposedSkeletons.has(skel)) {
          disposedSkeletons.add(skel);
          skel.dispose();
        }
      }

      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (!mat || disposedMats.has(mat)) continue;
          disposedMats.add(mat);
          const std = mat as THREE.MeshPhysicalMaterial;
          const maps: Array<THREE.Texture | null | undefined> = [
            std.map,
            std.normalMap,
            std.roughnessMap,
            std.metalnessMap,
            std.emissiveMap,
            std.aoMap,
            std.bumpMap,
            std.alphaMap,
            std.lightMap,
            std.displacementMap,
            std.clearcoatMap,
            std.clearcoatNormalMap,
            std.clearcoatRoughnessMap,
            std.sheenColorMap,
            std.sheenRoughnessMap,
          ];
          for (const tex of maps) {
            if (tex && !disposedTex.has(tex)) {
              disposedTex.add(tex);
              tex.dispose();
            }
          }
          mat.dispose();
        }
      }
    });
  }

  // ===========================================================================
  // GLB SKELETON BINDING (AUTOMATIC ANATOMICAL LEFT/RIGHT DETECTION)
  // ===========================================================================

  private upgradeHeroMaterial(std: THREE.MeshStandardMaterial): THREE.MeshPhysicalMaterial {
    const phys = new THREE.MeshPhysicalMaterial({
      name: std.name,
      color: std.color.clone(),
      map: std.map,
      normalMap: std.normalMap,
      normalMapType: std.normalMapType,
      normalScale: std.normalScale.clone(),
      roughness: std.roughness,
      roughnessMap: std.roughnessMap,
      metalness: std.metalness,
      metalnessMap: std.metalnessMap,
      emissive: std.emissive.clone(),
      emissiveMap: std.emissiveMap,
      emissiveIntensity: std.emissiveIntensity,
      aoMap: std.aoMap,
      aoMapIntensity: std.aoMapIntensity,
      bumpMap: std.bumpMap,
      bumpScale: std.bumpScale,
      alphaMap: std.alphaMap,
      lightMap: std.lightMap,
      lightMapIntensity: std.lightMapIntensity,
      displacementMap: std.displacementMap,
      displacementScale: std.displacementScale,
      displacementBias: std.displacementBias,
      vertexColors: std.vertexColors,
      side: std.side,
      transparent: std.transparent,
      opacity: std.opacity,
      alphaTest: std.alphaTest,
      depthWrite: std.depthWrite,
      depthTest: std.depthTest,
      flatShading: std.flatShading,
      envMapIntensity: Math.max(std.envMapIntensity || 1.0, 1.15),
    });
    phys.userData = { ...std.userData };

    // Apply crisp anisotropic filtering (8x) to all hero PBR textures to prevent grazing-angle blur
    const heroTextures: Array<THREE.Texture | null | undefined> = [
      phys.map,
      phys.normalMap,
      phys.roughnessMap,
      phys.metalnessMap,
      phys.emissiveMap,
      phys.aoMap,
    ];
    for (const tex of heroTextures) {
      if (tex) {
        tex.anisotropy = Math.max(tex.anisotropy || 1, 8);
        tex.needsUpdate = true;
      }
    }

    // Per-material PS5 Insomniac Marvel's Spider-Man 2 Advanced Suit 2.0 surface tuning.
    // Note: when glTF roughnessMap/metalnessMap are present, they already encode the exact
    // calibrated PBR target values in G/B channels, so scalar factors remain 1.0 to avoid
    // double-multiplying (and fall back to target scalars if maps are absent).
    switch (std.name) {
      case 'hero_red_web':
        phys.sheen = 0.58;
        phys.sheenRoughness = 0.42;
        phys.sheenColor = new THREE.Color(0xff5260);
        phys.clearcoat = 0.14;
        phys.clearcoatRoughness = 0.48;
        phys.normalScale.set(1.35, 1.35);
        phys.envMapIntensity = 1.25;
        break;
      case 'hero_navy_tech':
        phys.sheen = 0.44;
        phys.sheenRoughness = 0.50;
        phys.sheenColor = new THREE.Color(0x3a64c2);
        phys.clearcoat = 0.10;
        phys.clearcoatRoughness = 0.55;
        phys.normalScale.set(1.25, 1.25);
        phys.envMapIntensity = 1.22;
        break;
      case 'hero_white_emblem':
        phys.clearcoat = 0.85;
        phys.clearcoatRoughness = 0.15;
        phys.roughness = std.roughnessMap ? 1.0 : 0.28;
        phys.metalness = std.metalnessMap ? 1.0 : 0.08;
        phys.envMapIntensity = 1.35;
        break;
      case 'hero_carbon_trim':
        phys.clearcoat = 0.62;
        phys.clearcoatRoughness = 0.22;
        phys.roughness = std.roughnessMap ? 1.0 : 0.34;
        phys.metalness = std.metalnessMap ? 1.0 : 0.28;
        phys.envMapIntensity = 1.30;
        break;
      case 'hero_gunmetal':
        phys.metalness = std.metalnessMap ? 1.0 : 0.90;
        phys.roughness = std.roughnessMap ? 1.0 : 0.24;
        phys.clearcoat = 0.35;
        phys.envMapIntensity = 1.45;
        break;
      case 'hero_eye_glow':
        phys.clearcoat = 1.0;
        phys.clearcoatRoughness = 0.05;
        phys.emissiveIntensity = 2.35;
        phys.envMapIntensity = 1.5;
        break;
      case 'hero_shooter_led':
        phys.emissiveIntensity = 3.2;
        break;
      // PS5 Marvel Rivals Advanced Suit 2.0 (Sketchfab #5)
      case 'MI_1036503_Body_01':
      case 'MI_1036503_Body_02':
      case 'MI_1036503_Head':
        phys.sheen = 0.48;
        phys.sheenRoughness = 0.44;
        phys.sheenColor = new THREE.Color(0xdbe7ff);
        phys.clearcoat = 0.18;
        phys.clearcoatRoughness = 0.42;
        phys.normalScale.set(1.25, 1.25);
        phys.envMapIntensity = 1.26;
        break;
      case 'MI_1036503_Equip_01':
        phys.clearcoat = 0.80;
        phys.clearcoatRoughness = 0.16;
        phys.normalScale.set(1.15, 1.15);
        phys.envMapIntensity = 1.38;
        break;
      // PS5 Symbiote Black Suit (Sketchfab #3)
      case 'symbiote_body':
      case 'symbiote_head':
        phys.sheen = 0.28;
        phys.sheenRoughness = 0.32;
        phys.sheenColor = new THREE.Color(0x4b5c82);
        phys.clearcoat = 0.94;
        phys.clearcoatRoughness = 0.10;
        phys.envMapIntensity = 1.48;
        break;
      case 'symbiote_eyes':
        phys.clearcoat = 1.0;
        phys.clearcoatRoughness = 0.05;
        phys.emissiveIntensity = Math.max(std.emissiveIntensity, 0.32);
        phys.envMapIntensity = 1.5;
        break;
      default:
        phys.sheen = 0.28;
        phys.sheenRoughness = 0.48;
        phys.clearcoat = 0.16;
        phys.clearcoatRoughness = 0.40;
        break;
    }

    phys.needsUpdate = true;
    return phys;
  }

  private bindGltfRig(gltfScene: THREE.Object3D): HeroRig | null {
    // Upgrade each MeshStandardMaterial to tuned PS5 MeshPhysicalMaterial (preserving shared instances & textures)
    const replacedMaterials = new Map<THREE.MeshStandardMaterial, THREE.MeshPhysicalMaterial>();
    const convertMaterial = (m: THREE.Material): THREE.Material => {
      if (m && (m as THREE.MeshStandardMaterial).isMeshStandardMaterial && !(m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
        const std = m as THREE.MeshStandardMaterial;
        let phys = replacedMaterials.get(std);
        if (!phys) {
          phys = this.upgradeHeroMaterial(std);
          replacedMaterials.set(std, phys);
        }
        return phys;
      }
      return m;
    };

    // Configure film-reference shading & prevent frustum culling pops on skinned mesh
    gltfScene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;

        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map(convertMaterial);
        } else if (mesh.material) {
          mesh.material = convertMaterial(mesh.material);
        }
      }
    });

    // Cleanly dispose temporary replaced MeshStandardMaterials without touching copied shared textures
    for (const oldStd of replacedMaterials.keys()) {
      oldStd.dispose();
    }

    // Attach under modelPivot (rotated PI around Y so GLB +Z face -> -Z forward)
    this.modelPivot.add(gltfScene);
    this.root.updateMatrixWorld(true);

    const byName = new Map<string, THREE.Object3D>();
    gltfScene.traverse((obj) => {
      if (obj.name) byName.set(obj.name, obj);
    });

    const hips = byName.get('Hips');
    const spine = byName.get('Spine');
    const spine1 = byName.get('Spine1');
    const spine2 = byName.get('Spine2');
    const neck = byName.get('Neck');
    const head = byName.get('Head');

    if (!hips || !spine || !spine1 || !spine2 || !neck || !head) {
      this.modelPivot.remove(gltfScene);
      return null;
    }

    // Automatically detect which named bone prefix ('Left' vs 'Right') physically sits
    // on the hero's anatomical LEFT (-X in root space when facing -Z) vs RIGHT (+X).
    // This guarantees screen-left web & IK ALWAYS drive the physically left limb!
    const armNamedLeft = byName.get('LeftArm');
    const armNamedRight = byName.get('RightArm');
    if (!armNamedLeft || !armNamedRight) {
      this.modelPivot.remove(gltfScene);
      return null;
    }

    this._mInvRoot.copy(this.root.matrixWorld).invert();
    const posNamedLeft = this._v0.setFromMatrixPosition(armNamedLeft.matrixWorld).applyMatrix4(this._mInvRoot);
    const posNamedRight = this._v1.setFromMatrixPosition(armNamedRight.matrixWorld).applyMatrix4(this._mInvRoot);

    const leftPrefix = posNamedLeft.x < posNamedRight.x ? 'Left' : 'Right';
    const rightPrefix = leftPrefix === 'Left' ? 'Right' : 'Left';

    const leftArm = this.buildArmChainRig(byName, leftPrefix, -1);
    const rightArm = this.buildArmChainRig(byName, rightPrefix, 1);
    const leftLeg = this.buildLegChainRig(byName, leftPrefix);
    const rightLeg = this.buildLegChainRig(byName, rightPrefix);

    if (!leftArm || !rightArm || !leftLeg || !rightLeg) {
      this.modelPivot.remove(gltfScene);
      return null;
    }

    const leftEye = byName.get(`${leftPrefix}EyeLens`) ?? null;
    const rightEye = byName.get(`${rightPrefix}EyeLens`) ?? null;

    // Compensate for anatomical Left/Right naming symmetry in hero_spider.glb:
    // In Head local space (+Z forward, +Y up), an eye at +X tilts fiercely inward (outer UP, inner DOWN)
    // with POSITIVE +Z roll, whereas an eye at -X requires NEGATIVE +Z roll.
    // Because modelPivot rotates Y by PI, anatomical leftEye is at Head +X (+1) and rightEye is at Head -X (-1).
    const computeEyeRollSign = (eye: THREE.Object3D | null, fallbackSign: number): number => {
      if (!eye) return fallbackSign;
      if (Math.abs(eye.position.x) > 1e-4) {
        return eye.position.x > 0 ? 1 : -1;
      }
      this._m0.copy(head.matrixWorld).invert();
      const eyeInHead = this._v2.setFromMatrixPosition(eye.matrixWorld).applyMatrix4(this._m0);
      if (Math.abs(eyeInHead.x) > 1e-4) {
        return eyeInHead.x > 0 ? 1 : -1;
      }
      return fallbackSign;
    };
    const leftEyeSquintRollSign = computeEyeRollSign(leftEye, 1);
    const rightEyeSquintRollSign = computeEyeRollSign(rightEye, -1);

    return {
      sceneRoot: gltfScene,
      hips,
      spine,
      spine1,
      spine2,
      neck,
      head,
      hipsRestPos: hips.position.clone(),
      hipsRestQuat: hips.quaternion.clone(),
      spineRestQuat: spine.quaternion.clone(),
      spine1RestQuat: spine1.quaternion.clone(),
      spine2RestQuat: spine2.quaternion.clone(),
      neckRestQuat: neck.quaternion.clone(),
      headRestPos: head.position.clone(),
      headRestQuat: head.quaternion.clone(),
      leftEye,
      rightEye,
      leftEyeRestPos: leftEye ? leftEye.position.clone() : new THREE.Vector3(),
      rightEyeRestPos: rightEye ? rightEye.position.clone() : new THREE.Vector3(),
      leftEyeRestQuat: leftEye ? leftEye.quaternion.clone() : new THREE.Quaternion(),
      rightEyeRestQuat: rightEye ? rightEye.quaternion.clone() : new THREE.Quaternion(),
      leftEyeSquintRollSign,
      rightEyeSquintRollSign,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      isFallback: false,
    };
  }

  private buildArmChainRig(
    byName: Map<string, THREE.Object3D>,
    prefix: string,
    physicalSideSign: number
  ): ArmChainRig | null {
    const shoulder = byName.get(`${prefix}Shoulder`) ?? null;
    const arm = byName.get(`${prefix}Arm`);
    const foreArm = byName.get(`${prefix}ForeArm`);
    const hand = byName.get(`${prefix}Hand`);
    if (!arm || !foreArm || !hand) return null;

    // Detect exact bone local +X orientation in root space (+Z_root = backward = elbow pole!)
    this._mInvRoot.copy(this.root.matrixWorld).invert();
    const armWorldQuat = this._q0;
    arm.getWorldQuaternion(armWorldQuat);
    const rootWorldQuat = this._q1;
    this.root.getWorldQuaternion(rootWorldQuat).invert();
    armWorldQuat.premultiply(rootWorldQuat);
    const boneXInRoot = this._v2.copy(LOCAL_X).applyQuaternion(armWorldQuat);
    const elbowPoleXSign = boneXInRoot.z >= 0 ? 1 : -1;

    const collectFinger = (fname: string, count: number): FingerJointState[] => {
      const list: FingerJointState[] = [];
      for (let i = 1; i <= count; i++) {
        const b = byName.get(`${prefix}${fname}${i}`);
        if (b) list.push({ bone: b, restQuat: b.quaternion.clone() });
      }
      return list;
    };

    const thumb = collectFinger('Thumb', 2);
    const middle = collectFinger('Middle', 3);

    // Determine exact thumb adduction sign around thumb local Z toward middle knuckle
    let thumbAdductSign = physicalSideSign < 0 ? 1 : -1;
    if (thumb.length > 0 && middle.length > 0) {
      const tPos = this._v3.setFromMatrixPosition(thumb[0].bone.matrixWorld);
      const mPos = this._v4.setFromMatrixPosition(middle[0].bone.matrixWorld);
      const toMid = this._v5.subVectors(mPos, tPos);
      const tQuat = this._q2;
      thumb[0].bone.getWorldQuaternion(tQuat);
      const tX = this._v6.copy(LOCAL_X).applyQuaternion(tQuat);
      // Rotating +Y toward +X is negative Z rotation; toward -X is positive Z rotation
      thumbAdductSign = toMid.dot(tX) >= 0 ? -1 : 1;
    }

    const upperLen = Math.max(foreArm.position.length(), 0.22);
    const lowerLen = Math.max(hand.position.length(), 0.20);

    return {
      shoulder,
      arm,
      foreArm,
      hand,
      shoulderRestQuat: shoulder ? shoulder.quaternion.clone() : new THREE.Quaternion(),
      armRestPos: arm.position.clone(),
      armRestQuat: arm.quaternion.clone(),
      foreArmRestQuat: foreArm.quaternion.clone(),
      handRestQuat: hand.quaternion.clone(),
      upperLen,
      lowerLen,
      elbowPoleXSign,
      fingers: {
        thumb,
        index: collectFinger('Index', 3),
        middle,
        ring: collectFinger('Ring', 3),
        pinky: collectFinger('Pinky', 3),
        thumbAdductSign,
      },
    };
  }

  private buildLegChainRig(byName: Map<string, THREE.Object3D>, prefix: string): LegChainRig | null {
    const upLeg = byName.get(`${prefix}UpLeg`);
    const leg = byName.get(`${prefix}Leg`);
    const foot = byName.get(`${prefix}Foot`);
    const toeBase = byName.get(`${prefix}ToeBase`) ?? null;
    if (!upLeg || !leg || !foot) return null;

    return {
      upLeg,
      leg,
      foot,
      toeBase,
      upLegRestQuat: upLeg.quaternion.clone(),
      legRestQuat: leg.quaternion.clone(),
      footRestQuat: foot.quaternion.clone(),
      toeRestQuat: toeBase ? toeBase.quaternion.clone() : new THREE.Quaternion(),
      upperLen: Math.max(leg.position.length(), 0.35),
      lowerLen: Math.max(foot.position.length(), 0.35),
    };
  }

  // ===========================================================================
  // SCULPTED ARTICULATED FALLBACK RIG (ONLY IF GLB FAILS TO LOAD)
  // ===========================================================================

  private buildSculptedFallbackRig(): HeroRig {
    const armRoot = new THREE.Group();
    armRoot.name = 'FallbackHeroArmature';

    // Procedural micro-hex red & navy suit materials
    const redTex = this.createSuitFallbackTexture('#b80e16', '#161820', true);
    const navyTex = this.createSuitFallbackTexture('#0c1e54', '#061030', false);

    const matRed = new THREE.MeshStandardMaterial({
      map: redTex,
      roughness: 0.38,
      metalness: 0.10,
    });
    const matNavy = new THREE.MeshStandardMaterial({
      map: navyTex,
      roughness: 0.48,
      metalness: 0.14,
    });
    const matCarbon = new THREE.MeshStandardMaterial({
      color: 0x10131a,
      roughness: 0.24,
      metalness: 0.42,
    });
    const matGunmetal = new THREE.MeshStandardMaterial({
      color: 0x454c5a,
      roughness: 0.24,
      metalness: 0.88,
    });
    const matEyeGlow = new THREE.MeshStandardMaterial({
      color: 0xf8fbff,
      emissive: 0xeef7ff,
      emissiveIntensity: 2.2,
      roughness: 0.10,
      metalness: 0.05,
    });

    // Helper: create high-segment organic sculpted Lathe segment along +Y from 0..len
    const makeLimbLathe = (
      profile: ReadonlyArray<[number, number]>,
      mat: THREE.Material,
      scaleX = 1,
      scaleZ = 1
    ): THREE.Mesh => {
      const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
      const geo = new THREE.LatheGeometry(pts, 28);
      geo.scale(scaleX, 1, scaleZ);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      return mesh;
    };

    // Exact same bone coordinates & local orientations as hero_spider.glb!
    const hips = new THREE.Bone();
    hips.name = 'Hips';
    hips.position.set(0, 0.95, 0);
    armRoot.add(hips);

    const spine = new THREE.Bone();
    spine.name = 'Spine';
    spine.position.set(0, 0.11, 0);
    hips.add(spine);

    const spine1 = new THREE.Bone();
    spine1.name = 'Spine1';
    spine1.position.set(0, 0.14, 0);
    spine.add(spine1);

    const spine2 = new THREE.Bone();
    spine2.name = 'Spine2';
    spine2.position.set(0, 0.15, 0);
    spine1.add(spine2);

    const neck = new THREE.Bone();
    neck.name = 'Neck';
    neck.position.set(0, 0.16, 0);
    spine2.add(neck);

    const head = new THREE.Bone();
    head.name = 'Head';
    head.position.set(0, 0.09, 0);
    neck.add(head);

    // Sculpted pelvis, waist, heroic V-taper chest, neck & masked head
    hips.add(
      makeLimbLathe(
        [
          [0.01, -0.10],
          [0.145, -0.04],
          [0.165, 0.03],
          [0.145, 0.11],
          [0.01, 0.13],
        ],
        matNavy,
        1.04,
        0.72
      )
    );
    spine.add(
      makeLimbLathe(
        [
          [0.01, -0.02],
          [0.142, 0.01],
          [0.152, 0.09],
          [0.174, 0.16],
          [0.01, 0.18],
        ],
        matRed,
        1.02,
        0.72
      )
    );
    spine1.add(
      makeLimbLathe(
        [
          [0.01, -0.02],
          [0.172, 0.02],
          [0.205, 0.11],
          [0.214, 0.18],
          [0.01, 0.21],
        ],
        matRed,
        1.05,
        0.68
      )
    );
    spine2.add(
      makeLimbLathe(
        [
          [0.01, -0.02],
          [0.210, 0.03],
          [0.215, 0.09],
          [0.155, 0.145],
          [0.072, 0.175],
          [0.01, 0.18],
        ],
        matRed,
        1.02,
        0.64
      )
    );
    neck.add(
      makeLimbLathe(
        [
          [0.068, -0.01],
          [0.060, 0.04],
          [0.056, 0.10],
        ],
        matRed,
        1.0,
        1.02
      )
    );
    head.add(
      makeLimbLathe(
        [
          [0.005, -0.05],
          [0.055, -0.035],
          [0.078, 0.01],
          [0.088, 0.075],
          [0.085, 0.135],
          [0.060, 0.170],
          [0.005, 0.182],
        ],
        matRed,
        0.96,
        1.16
      )
    );

    // Expressive mechanical shuttered eye lenses parented directly to Head
    const buildFallbackEye = (name: string, xSign: number): THREE.Group => {
      const grp = new THREE.Group();
      grp.name = name;
      grp.position.set(0.0435 * xSign, 0.0624, 0.0934);

      const rimGeo = new THREE.SphereGeometry(0.032, 24, 16);
      rimGeo.scale(1.12, 0.64, 0.28);
      const rim = new THREE.Mesh(rimGeo, matCarbon);
      rim.rotation.z = 0.28 * xSign;
      rim.rotation.y = 0.34 * xSign;

      const lensGeo = new THREE.SphereGeometry(0.024, 24, 16);
      lensGeo.scale(1.06, 0.56, 0.24);
      const lens = new THREE.Mesh(lensGeo, matEyeGlow);
      lens.position.z = 0.0035;
      lens.rotation.z = 0.28 * xSign;
      lens.rotation.y = 0.34 * xSign;

      grp.add(rim, lens);
      head.add(grp);
      return grp;
    };
    buildFallbackEye('LeftEyeLens', -1);
    buildFallbackEye('RightEyeLens', 1);

    // Arms + wrist web-shooters + articulated 5-finger hands (matching GLB exact T-pose quaternions)
    const buildFallbackArm = (prefix: string, sx: number): void => {
      const shoulder = new THREE.Bone();
      shoulder.name = `${prefix}Shoulder`;
      shoulder.position.set(0.045 * sx, 0.08, 0);
      shoulder.quaternion.set(-0.4646, -0.5331 * sx, -0.4646 * sx, 0.5331).normalize();
      spine2.add(shoulder);

      const arm = new THREE.Bone();
      arm.name = `${prefix}Arm`;
      arm.position.set(0, 0.1464, 0);
      arm.quaternion.set(-0.0685, 0, 0, 0.9977).normalize();
      shoulder.add(arm);

      const foreArm = new THREE.Bone();
      foreArm.name = `${prefix}ForeArm`;
      foreArm.position.set(0, 0.28, 0);
      arm.add(foreArm);

      const hand = new THREE.Bone();
      hand.name = `${prefix}Hand`;
      hand.position.set(0, 0.26, 0);
      foreArm.add(hand);

      // Deltoid + sculpted bicep/tricep
      arm.add(
        makeLimbLathe(
          [
            [0.01, -0.02],
            [0.066, 0.02],
            [0.056, 0.12],
            [0.048, 0.24],
            [0.042, 0.28],
            [0.01, 0.30],
          ],
          matNavy,
          0.95,
          1.05
        )
      );
      // Forearm + metallic gunmetal wrist web-shooter
      foreArm.add(
        makeLimbLathe(
          [
            [0.01, -0.01],
            [0.045, 0.02],
            [0.048, 0.09],
            [0.036, 0.22],
            [0.032, 0.26],
            [0.01, 0.27],
          ],
          matRed,
          0.92,
          1.02
        )
      );
      const shooterCuff = makeLimbLathe(
        [
          [0.034, 0.215],
          [0.040, 0.220],
          [0.040, 0.250],
          [0.034, 0.255],
        ],
        matGunmetal
      );
      foreArm.add(shooterCuff);

      // Sculpted palm
      hand.add(
        makeLimbLathe(
          [
            [0.01, 0.0],
            [0.034, 0.015],
            [0.040, 0.065],
            [0.035, 0.085],
            [0.01, 0.092],
          ],
          matRed,
          1.15,
          0.48
        )
      );

      // Articulated 5 fingers
      const fingerSpecs: ReadonlyArray<[string, number, number, number, number]> = [
        ['Index', 0.027 * sx, 0.080, 0.004, 3],
        ['Middle', 0.008 * sx, 0.084, 0.006, 3],
        ['Ring', -0.012 * sx, 0.080, 0.004, 3],
        ['Pinky', -0.030 * sx, 0.074, 0.0, 3],
        ['Thumb', 0.026 * sx, 0.022, -0.010, 2],
      ];
      for (const [fname, fx, fy, fz, joints] of fingerSpecs) {
        let parent: THREE.Object3D = hand;
        for (let j = 1; j <= joints; j++) {
          const fb = new THREE.Bone();
          fb.name = `${prefix}${fname}${j}`;
          if (j === 1) {
            fb.position.set(fx, fy, fz);
            if (fname === 'Thumb') {
              fb.quaternion.set(-0.133, 0.0472 * sx, -0.3312 * sx, 0.9329).normalize();
            }
          } else {
            fb.position.set(0, fname === 'Thumb' ? 0.042 : 0.034, 0);
          }
          const segLen = fname === 'Thumb' ? 0.038 : 0.030;
          const segRad = fname === 'Thumb' ? 0.0095 : 0.0078;
          fb.add(
            makeLimbLathe(
              [
                [segRad * 0.85, 0],
                [segRad, segLen * 0.5],
                [segRad * 0.78, segLen],
              ],
              matRed
            )
          );
          parent.add(fb);
          parent = fb;
        }
      }
    };
    buildFallbackArm('Left', -1);
    buildFallbackArm('Right', 1);

    // Legs + athletic acrobat boots
    const buildFallbackLeg = (prefix: string, sx: number): void => {
      const upLeg = new THREE.Bone();
      upLeg.name = `${prefix}UpLeg`;
      upLeg.position.set(0.10 * sx, -0.02, 0);
      upLeg.quaternion.set(0, 0, -1, 0);
      hips.add(upLeg);

      const leg = new THREE.Bone();
      leg.name = `${prefix}Leg`;
      leg.position.set(0, 0.43, 0);
      upLeg.add(leg);

      const foot = new THREE.Bone();
      foot.name = `${prefix}Foot`;
      foot.position.set(0, 0.42, 0);
      foot.quaternion.set(0.5257, 0, 0, 0.8507).normalize();
      leg.add(foot);

      const toe = new THREE.Bone();
      toe.name = `${prefix}ToeBase`;
      toe.position.set(0, 0.1342, 0);
      toe.quaternion.set(0.2162, 0, 0, 0.9763).normalize();
      foot.add(toe);

      upLeg.add(
        makeLimbLathe(
          [
            [0.01, -0.02],
            [0.088, 0.03],
            [0.084, 0.18],
            [0.068, 0.36],
            [0.058, 0.43],
            [0.01, 0.45],
          ],
          matNavy,
          0.98,
          1.05
        )
      );
      leg.add(
        makeLimbLathe(
          [
            [0.01, -0.01],
            [0.058, 0.02],
            [0.068, 0.16],
            [0.050, 0.32],
            [0.042, 0.42],
            [0.01, 0.43],
          ],
          matRed,
          0.95,
          1.08
        )
      );
      foot.add(
        makeLimbLathe(
          [
            [0.01, -0.03],
            [0.042, 0.01],
            [0.046, 0.09],
            [0.042, 0.15],
            [0.026, 0.195],
            [0.006, 0.21],
          ],
          matRed,
          1.0,
          0.72
        )
      );
    };
    buildFallbackLeg('Left', -1);
    buildFallbackLeg('Right', 1);

    const bound = this.bindGltfRig(armRoot);
    if (!bound) {
      this.disposeObjectTree(armRoot);
      throw new Error('Failed to construct fallback hero rig');
    }
    bound.isFallback = true;
    return bound;
  }

  private createSuitFallbackTexture(baseHex: string, lineHex: string, withWebs: boolean): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, size, size);
      // Fine micro-weave tactical texture
      ctx.strokeStyle = lineHex;
      ctx.globalAlpha = 0.25;
      ctx.lineWidth = 1;
      for (let y = 0; y < size; y += 8) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(size, y);
        ctx.stroke();
      }
      if (withWebs) {
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 2;
        for (let i = 0; i < size; i += 32) {
          ctx.beginPath();
          ctx.moveTo(i, 0);
          ctx.lineTo(i, size);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(0, i);
          ctx.quadraticCurveTo(i + 16, i + 7, size, i);
          ctx.stroke();
        }
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // ===========================================================================
  // PROCEDURAL TRANSLUCENT SPIDER-SILK WEB-WINGS
  // ===========================================================================

  private createWebWingTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    if (ctx) {
      ctx.clearRect(0, 0, size, size);

      // Subtle translucent gossamer membrane base
      const grad = ctx.createRadialGradient(16, 16, 8, 128, 128, 240);
      grad.addColorStop(0, 'rgba(235, 245, 255, 0.34)');
      grad.addColorStop(0.65, 'rgba(220, 236, 252, 0.22)');
      grad.addColorStop(1, 'rgba(210, 230, 250, 0.10)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);

      // Crisp radial structural silk ribs emanating from armpit (u=0, v=0)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineCap = 'round';
      const numRadials = 7;
      for (let i = 0; i <= numRadials; i++) {
        const frac = i / numRadials;
        const angle = frac * (Math.PI * 0.5);
        ctx.lineWidth = i === 0 || i === numRadials ? 4.0 : 2.2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(angle) * size * 1.35, Math.sin(angle) * size * 1.35);
        ctx.stroke();
      }

      // Concentric scalloped spider-web cross-filaments
      const rings = 9;
      for (let r = 1; r <= rings; r++) {
        const rad = (r / rings) * size * 1.05;
        ctx.lineWidth = r === rings ? 3.2 : 1.7;
        ctx.strokeStyle = r === rings ? 'rgba(255, 255, 255, 0.95)' : 'rgba(242, 248, 255, 0.78)';
        for (let i = 0; i < numRadials; i++) {
          const a0 = (i / numRadials) * (Math.PI * 0.5);
          const a1 = ((i + 1) / numRadials) * (Math.PI * 0.5);
          const am = 0.5 * (a0 + a1);
          const sag = rad * 0.88;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a0) * rad, Math.sin(a0) * rad);
          ctx.quadraticCurveTo(Math.cos(am) * sag, Math.sin(am) * sag, Math.cos(a1) * rad, Math.sin(a1) * rad);
          ctx.stroke();
        }
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createWebWingMesh(name: string): WebWingMeshData {
    const cols = 10; // arm-to-torso arc divisions
    const rows = 8; // armpit-to-trailing-edge radial divisions
    const vertCount = (cols + 1) * (rows + 1);
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const idx = r * (cols + 1) + c;
        // Polar UV mapping matching the radial spider-web canvas texture
        const angle = u * Math.PI * 0.5;
        uvs[idx * 2] = clamp(Math.cos(angle) * v, 0, 1);
        uvs[idx * 2 + 1] = clamp(Math.sin(angle) * v, 0, 1);
      }
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = r * (cols + 1) + c;
        const b = a + 1;
        const d = a + (cols + 1);
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const mesh = new THREE.Mesh(geometry, this.webWingMaterial);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;

    return { mesh, geometry, positions, cols, rows };
  }

  private updateWebWings(dt: number, time: number, state: HeroPhysicsState, rig: HeroRig): void {
    const targetOpen = clamp(state.webWingsOpen, 0, 1);
    this.wingOpenSmooth = damp(this.wingOpenSmooth, targetOpen, 12.0, dt);

    if (this.wingOpenSmooth < 0.008) {
      this.webWingGroup.visible = false;
      return;
    }

    this.webWingGroup.visible = true;
    this.webWingMaterial.opacity = 0.78 * smoothstep(0.0, 0.35, this.wingOpenSmooth);

    this._mInvRoot.copy(this.root.matrixWorld).invert();
    this.updateSingleWebWing(this.leftWing, rig.leftArm, rig, -1, this.wingOpenSmooth, time, state.speed);
    this.updateSingleWebWing(this.rightWing, rig.rightArm, rig, 1, this.wingOpenSmooth, time, state.speed);
  }

  private updateSingleWebWing(
    wing: WebWingMeshData,
    armRig: ArmChainRig,
    rig: HeroRig,
    sideSign: number,
    open: number,
    time: number,
    speed: number
  ): void {
    // Sample live animated skeleton anchor points in root-local space
    this._vWingShoulder
      .setFromMatrixPosition(armRig.arm.matrixWorld)
      .applyMatrix4(this._mInvRoot);
    this._vWingElbow
      .setFromMatrixPosition(armRig.foreArm.matrixWorld)
      .applyMatrix4(this._mInvRoot);
    this._vWingWrist
      .setFromMatrixPosition(armRig.hand.matrixWorld)
      .applyMatrix4(this._mInvRoot);

    // Compute exact torso flank points orthogonal to the spine axis so wings stay glued during arm raises & twists
    const spine2Pos = this._v1.setFromMatrixPosition(rig.spine2.matrixWorld).applyMatrix4(this._mInvRoot);
    const spinePos = this._v2.setFromMatrixPosition(rig.spine.matrixWorld).applyMatrix4(this._mInvRoot);
    const hipPos = this._v3.setFromMatrixPosition(rig.hips.matrixWorld).applyMatrix4(this._mInvRoot);

    // Spine axis & pure lateral outward flank vector (orthogonal to spine)
    const spineAxis = this._v0.subVectors(spine2Pos, hipPos);
    if (spineAxis.lengthSq() > 1e-6) spineAxis.normalize();
    else spineAxis.set(0, 1, 0);

    const outDir = this._v4.subVectors(this._vWingShoulder, spine2Pos);
    outDir.addScaledVector(spineAxis, -outDir.dot(spineAxis));
    const outLen = outDir.length();
    if (outLen > 1e-4) outDir.divideScalar(outLen);
    else outDir.set(sideSign, 0, 0);

    // Armpit origin slightly inset under shoulder
    this._vWingShoulder.addScaledVector(outDir, -0.025);
    this._vWingRibs.copy(spinePos).addScaledVector(outDir, 0.165);
    this._vWingWaist.copy(hipPos).addScaledVector(outDir, 0.155);

    // Scale outer span smoothly with webWingsOpen (unfurls from armpit outward!)
    this._vWingElbow.lerpVectors(this._vWingShoulder, this._vWingElbow, 0.25 + 0.75 * open);
    this._vWingWrist.lerpVectors(this._vWingShoulder, this._vWingWrist, 0.15 + 0.85 * open);
    this._vWingWaist.lerpVectors(this._vWingShoulder, this._vWingWaist, 0.25 + 0.75 * open);

    // Wing normal (for aerodynamic billowing camber + wind flutter)
    this._v5.subVectors(this._vWingWrist, this._vWingShoulder);
    this._v6.subVectors(this._vWingWaist, this._vWingShoulder);
    this._vWingNormal.crossVectors(this._v5, this._v6);
    if (this._vWingNormal.lengthSq() > 1e-6) {
      this._vWingNormal.normalize();
      if (sideSign < 0) this._vWingNormal.negate();
    } else {
      this._vWingNormal.set(0, 1, 0);
    }

    const flutterAmp = (0.008 + 0.018 * clamp(speed / 45, 0, 1)) * open;
    const flutterFreq = 14.0 + speed * 0.45;
    const camberAmp = 0.042 * open;

    const { positions, cols, rows } = wing;
    for (let r = 0; r <= rows; r++) {
      const v = r / rows; // 0 = armpit, 1 = outer trailing scalloped edge

      // Point along arm edge (shoulder -> elbow -> wrist quadratic Bezier)
      const invV = 1 - v;
      this._vWingArmPt
        .copy(this._vWingShoulder)
        .multiplyScalar(invV * invV)
        .addScaledVector(this._vWingElbow, 2 * invV * v)
        .addScaledVector(this._vWingWrist, v * v);

      // Point along torso flank edge (shoulder -> ribs -> waist quadratic Bezier)
      this._vWingTorsoPt
        .copy(this._vWingShoulder)
        .multiplyScalar(invV * invV)
        .addScaledVector(this._vWingRibs, 2 * invV * v)
        .addScaledVector(this._vWingWaist, v * v);

      for (let c = 0; c <= cols; c++) {
        const u = c / cols; // 0 = arm edge, 1 = torso flank edge

        // Concave spider-web scalloped cutout along the trailing arc
        const scallop = Math.abs(Math.sin(u * Math.PI * 3.0));
        const arcPull = 1.0 - (0.20 + 0.09 * scallop) * Math.sin(u * Math.PI) * v * v;

        this._vWingPt.lerpVectors(this._vWingArmPt, this._vWingTorsoPt, u);
        this._vWingPt.lerp(this._vWingShoulder, 1.0 - arcPull);

        // Aerodynamic camber + high-speed silk ripple
        const interiorMask = Math.sin(u * Math.PI) * v;
        const ripple =
          Math.sin(time * flutterFreq - v * 5.2 + u * 3.4 + sideSign) * flutterAmp * interiorMask;
        const camber = camberAmp * interiorMask;
        this._vWingPt.addScaledVector(this._vWingNormal, camber + ripple);

        const idx = (r * (cols + 1) + c) * 3;
        positions[idx] = this._vWingPt.x;
        positions[idx + 1] = this._vWingPt.y;
        positions[idx + 2] = this._vWingPt.z;
      }
    }

    const posAttr = wing.geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
    wing.geometry.computeVertexNormals();
  }

  // ===========================================================================
  // STATE TRANSITION HANDLER
  // ===========================================================================

  private onStateTransition(prev: TraversalState, next: TraversalState, state: HeroPhysicsState): void {
    if (next === 'landing-roll') {
      const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);
      // High-speed forward impact -> parkour forward shoulder tuck-roll;
      // Heavy vertical drop -> iconic 3-point superhero crouch landing!
      this.landingIsRoll = horizSpeed > 7.5 || (state.landingImpactSpeed > 22 && horizSpeed > 4.5);
    }

    if (next === 'wall-running' || next === 'wall-crawling') {
      if (prev !== 'wall-running' && prev !== 'wall-crawling') {
        this.smoothedWallDist = HERO_WALL_STANDOFF;
        this.wallDistPrimed = false;
        this.wallRunLeanSmooth =
          state.wallRunLean !== undefined ? clamp(state.wallRunLean, -1, 1) : 0;
        this.wallCornerWhipSmooth = 0;
      }
    }

    if (next === 'airborne') {
      if (prev === 'wall-running' && state.velocity.y > 7.0) {
        // Acrobatic Rooftop Parapet Vault / Wall-Kick Follow-Through tuck-flip!
        const velDotWallN =
          state.velocity.x * this._vWallNormal.x +
          state.velocity.y * this._vWallNormal.y +
          state.velocity.z * this._vWallNormal.z;
        const isWallKickOut = velDotWallN > 3.5;

        this.wallVaultFlipActive = true;
        this.wallVaultFlipElapsed = 0;
        this.wallVaultFlipDuration = isWallKickOut ? 0.60 : 0.56;
        this.wallVaultTwistSign = isWallKickOut
          ? Math.abs(this.wallRunLeanSmooth) > 0.1
            ? Math.sign(this.wallRunLeanSmooth)
            : state.wallNormal.x >= 0
              ? 1
              : -1
          : 0;
        this.wallVaultTuckEnv = 0;
        this.airFlipPitch = 0;
        this.airFlipYaw = 0;
        this.airFlipRoll = 0;
      } else if (prev === 'swinging' || prev === 'point-launching' || prev === 'web-zipping') {
        // Carry subtle athletic launch pitch impulse when releasing from a swing or point-launch
        this.wallVaultFlipActive = false;
        this.wallVaultTuckEnv = 0;
        this.airFlipPitch = clamp(state.airSpinRate.x * 0.12, -0.4, 0.4);
        this.airFlipYaw = 0;
        this.airFlipRoll = 0;
      } else {
        this.wallVaultFlipActive = false;
        this.wallVaultTuckEnv = 0;
        this.airFlipPitch = 0;
        this.airFlipYaw = 0;
        this.airFlipRoll = 0;
      }
    }

    if (next !== 'airborne') {
      this.wallVaultFlipActive = false;
      this.wallVaultFlipElapsed = 0;
      this.wallVaultTuckEnv = 0;
      this.airFlipPitch = 0;
      this.airFlipYaw = 0;
      this.airFlipRoll = 0;
    }
  }

  // ===========================================================================
  // WHOLE-BODY ORIENTATION, HIPS & SPINE PROCEDURAL DYNAMICS
  // ===========================================================================

  private updateWholeBodyAndSpine(
    dt: number,
    time: number,
    state: HeroPhysicsState,
    world: SpatialWorldQuery,
    rig: HeroRig
  ): void {
    const vel = state.velocity;
    const accel = state.acceleration;
    this._vHorizVel.set(vel.x, 0, vel.z);
    const horizSpeed = this._vHorizVel.length();

    // Smooth yaw tracking
    let targetYaw = state.facingYaw;
    if (
      (state.state === 'grounded' ||
        state.state === 'swinging' ||
        state.state === 'gliding' ||
        state.state === 'diving' ||
        (state.state === 'airborne' && this.wallVaultFlipActive)) &&
      horizSpeed > 2.2
    ) {
      targetYaw = Math.atan2(-vel.x, -vel.z);
    }
    const yawDiff = Math.atan2(Math.sin(targetYaw - this.smoothFacingYaw), Math.cos(targetYaw - this.smoothFacingYaw));
    this.smoothFacingYaw += yawDiff * (1 - Math.exp(-12.0 * dt));

    this._vFwd.set(-Math.sin(this.smoothFacingYaw), 0, -Math.cos(this.smoothFacingYaw));
    this._vRight.set(Math.cos(this.smoothFacingYaw), 0, -Math.sin(this.smoothFacingYaw));

    // Lateral acceleration / banking cue
    const latAccel = accel.dot(this._vRight);
    const fwdAccel = accel.dot(this._vFwd);

    // Defaults for spine twist & hips offset
    let targetSpinePitch = 0;
    let targetSpineYaw = 0;
    let targetSpineRoll = 0;
    let bodyStiff = 160;
    let bodyDamp = 22;
    let hipsStiff = 180;
    let hipsDamp = 22;
    this._vHipsOffset.set(0, 0, 0);

    switch (state.state) {
      case 'swinging': {
        // Align spine axis dynamically along the net centripetal + gravity force vector!
        const hasL = state.leftWeb.active;
        const hasR = state.rightWeb.active;
        const activeSideSign = hasL && !hasR ? -1 : hasR && !hasL ? 1 : state.lastSwingSide === 'left' ? -1 : 1;

        this._vAnchorDir.set(0, 1, 0);
        let tension = 0.6;
        if (hasL && hasR) {
          this._v0.subVectors(state.leftWeb.anchor, state.position).normalize();
          this._v1.subVectors(state.rightWeb.anchor, state.position).normalize();
          this._vAnchorDir.addVectors(this._v0, this._v1).normalize();
          tension = 0.5 * (state.leftWeb.tension + state.rightWeb.tension);
        } else if (hasL) {
          this._vAnchorDir.subVectors(state.leftWeb.anchor, state.position).normalize();
          tension = state.leftWeb.tension;
        } else if (hasR) {
          this._vAnchorDir.subVectors(state.rightWeb.anchor, state.position).normalize();
          tension = state.rightWeb.tension;
        }

        // Apparent centripetal + gravity up vector
        const webWeight = 0.58 + 0.42 * clamp(tension, 0, 1.5);
        this._vUp
          .copy(this._vAnchorDir)
          .multiplyScalar(webWeight)
          .addScaledVector(WORLD_UP, 0.38)
          .addScaledVector(accel, 0.018);
        if (this._vUp.lengthSq() < 1e-5) this._vUp.copy(WORLD_UP);
        else this._vUp.normalize();

        // Forward direction along swing velocity projected orthogonal to apparent up
        if (state.speed > 2.5) {
          this._v0.copy(vel).normalize();
        } else {
          this._v0.copy(this._vFwd);
        }
        // Project onto plane perpendicular to _vUp
        const fwdDotUp = this._v0.dot(this._vUp);
        this._v1.copy(this._v0).addScaledVector(this._vUp, -fwdDotUp);
        if (this._v1.lengthSq() < 1e-4) {
          this._v1.copy(this._vFwd);
        } else {
          this._v1.normalize();
        }

        this.buildForwardUpQuat(this._v1, this._vUp, this._qBodyTarget);

        // Downswing: pitch forward into speed; Upswing pump: scoop pelvis forward & arch back slightly!
        const upswingPump = smoothstep(-2.0, 14.0, vel.y);
        const downswingDive = smoothstep(2.0, -16.0, vel.y);
        const dynamicPitch = -0.34 * downswingDive + 0.24 * upswingPump;
        const bankRoll = clamp(-latAccel * 0.018, -0.42, 0.42) - activeSideSign * 0.14;
        const hipTwistYaw = -activeSideSign * (0.28 + 0.16 * upswingPump);

        this._e0.set(dynamicPitch, hipTwistYaw * 0.45, bankRoll, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.multiply(this._q0);

        // Spine follow-through: twist chest toward active web hand + pitch into pendulum pump
        targetSpinePitch = 0.28 * downswingDive - 0.18 * upswingPump + 0.08 * clamp(state.gForce - 1, 0, 2);
        targetSpineYaw = -activeSideSign * (0.24 + 0.12 * clamp(tension, 0, 1));
        targetSpineRoll = activeSideSign * 0.14;
        this._vHipsOffset.set(0, -0.05 * clamp(state.gForce - 1, 0, 1.5), 0);
        bodyStiff = 140;
        bodyDamp = 18;
        break;
      }

      case 'diving': {
        // Aerodynamic headfirst downward plunge!
        const plungeFactor = smoothstep(-4, -26, vel.y);
        const diveEnergy = clamp(state.diveEnergy, 0, 1);

        // Align forward (-Z) smoothly along horizontal heading, pitching headfirst downward (~125..152 deg)
        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);
        const headfirstPitch = -(1.85 + 0.72 * Math.max(plungeFactor, diveEnergy));
        const diveBank = clamp(-latAccel * 0.025, -0.55, 0.55);
        const flutter = Math.sin(time * 24.0) * 0.018 * clamp(state.speed / 45, 0, 1);
        this._e0.set(headfirstPitch + flutter, 0, diveBank, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.copy(this._qFacing).multiply(this._q0);

        // Sleek aerodynamic thoracic arch (chest proud, head peering down toward avenue)
        targetSpinePitch = -0.22 - 0.10 * diveEnergy;
        targetSpineYaw = clamp(latAccel * 0.012, -0.2, 0.2);
        targetSpineRoll = clamp(latAccel * 0.015, -0.2, 0.2);
        bodyStiff = 135;
        bodyDamp = 18;
        break;
      }

      case 'gliding': {
        // Sleek horizontal wingsuit glide with aerodynamic turn banking!
        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);
        const glidePitch = clamp(Math.atan2(vel.y, Math.max(horizSpeed, 8.0)), -0.55, 0.35);
        const bank = clamp(-latAccel * 0.035, -0.68, 0.68);
        const nosePitch = -1.24 + glidePitch * 0.65;
        this._e0.set(nosePitch, 0, bank, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.copy(this._qFacing).multiply(this._q0);

        // Slight proud chest arch so head sees cleanly ahead over Manhattan skyline
        targetSpinePitch = -0.26;
        targetSpineYaw = clamp(-latAccel * 0.012, -0.22, 0.22);
        targetSpineRoll = -bank * 0.22;
        bodyStiff = 125;
        bodyDamp = 19;
        break;
      }

      case 'airborne': {
        // Momentum-driven acrobatic front-tuck / rooftop vault somersault -> skydiving spread-eagle!
        const spinMag = state.airSpinRate.length();
        const isFalling = vel.y < -3.0;
        let vaultFinishedThisStep = false;

        if (this.wallVaultFlipActive) {
          this.wallVaultFlipElapsed += dt;
          const u = clamp(this.wallVaultFlipElapsed / this.wallVaultFlipDuration, 0, 1);
          const flipAngle = smoothstep(0.04, 0.94, u) * Math.PI * 2;
          const env = Math.sin(u * Math.PI);
          this.wallVaultTuckEnv = env;
          this.airFlipPitch = flipAngle;
          this.airFlipYaw = env * 0.18 * this.wallVaultTwistSign;
          this.airFlipRoll = env * 0.26 * this.wallVaultTwistSign;
          if (u >= 1.0) {
            vaultFinishedThisStep = true;
          }
        } else {
          this.wallVaultTuckEnv = 0;
          if (spinMag > 0.35 && !isFalling) {
            this.airFlipPitch += state.airSpinRate.x * dt;
            this.airFlipYaw += state.airSpinRate.y * dt;
            this.airFlipRoll += state.airSpinRate.z * dt;
          } else if (spinMag > 0.8) {
            this.airFlipPitch += state.airSpinRate.x * dt;
            this.airFlipYaw += state.airSpinRate.y * dt;
            this.airFlipRoll += state.airSpinRate.z * dt;
          } else {
            // Gracefully unwind nearest 2*PI revolution into clean upright / freefall attitude
            const targetP = Math.round(this.airFlipPitch / (Math.PI * 2)) * Math.PI * 2;
            const targetY = Math.round(this.airFlipYaw / (Math.PI * 2)) * Math.PI * 2;
            const targetR = Math.round(this.airFlipRoll / (Math.PI * 2)) * Math.PI * 2;
            this.airFlipPitch = damp(this.airFlipPitch, targetP, 6.5, dt);
            this.airFlipYaw = damp(this.airFlipYaw, targetY, 6.5, dt);
            this.airFlipRoll = damp(this.airFlipRoll, targetR, 6.5, dt);
          }
        }

        const vaultTuck = this.wallVaultTuckEnv;
        const spreadEagle =
          smoothstep(-2.0, -16.0, vel.y) * (1.0 - smoothstep(1.5, 4.0, spinMag)) * (1.0 - vaultTuck);

        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);
        const basePitch = lerp(-0.18, -0.92, spreadEagle);
        const bank = clamp(-latAccel * 0.02, -0.38, 0.38);
        const buffet = Math.sin(time * 15.0) * 0.025 * spreadEagle;

        this._e0.set(basePitch - this.airFlipPitch + buffet, this.airFlipYaw, bank + this.airFlipRoll, 'YXZ');
        this._qFlip.setFromEuler(this._e0);
        this._qBodyTarget.copy(this._qFacing).multiply(this._qFlip);

        // Tuck spine tightly during vault/flips, arch chest open during skydiving spread-eagle!
        const tuckAmt = clamp(Math.max(smoothstep(0.6, 3.0, spinMag), vaultTuck), 0, 1);
        targetSpinePitch = lerp(0.18, -0.26, spreadEagle) + (0.55 + 0.22 * vaultTuck) * tuckAmt;
        targetSpineYaw = Math.sin(time * 2.5) * 0.08 * (1 - vaultTuck) - vaultTuck * 0.22 * this.wallVaultTwistSign;
        targetSpineRoll = clamp(-latAccel * 0.015, -0.2, 0.2) + vaultTuck * 0.14 * this.wallVaultTwistSign;

        if (this.wallVaultFlipActive) {
          bodyStiff = 300;
          bodyDamp = 28;
        } else {
          bodyStiff = 120;
          bodyDamp = 17;
        }

        if (vaultFinishedThisStep) {
          // 2*PI wraps seamlessly to 0 with zero quaternion discontinuity!
          this.wallVaultFlipActive = false;
          this.wallVaultFlipElapsed = 0;
          this.wallVaultTuckEnv = 0;
          this.airFlipPitch = 0;
          this.airFlipYaw = 0;
          this.airFlipRoll = 0;
        }
        break;
      }

      case 'web-zipping':
      case 'point-launching': {
        // Horizontal rocket pull (web-zip) or heroic upward vault (point-launch)
        const vLen = vel.length();
        const launchRise = state.state === 'point-launching' && vel.y > 7.5;
        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);

        if (launchRise) {
          this._e0.set(0.28, 0, clamp(-latAccel * 0.018, -0.3, 0.3), 'YXZ');
          targetSpinePitch = -0.22;
        } else {
          const pitchToVel = vLen > 3 ? clamp(Math.atan2(vel.y, Math.max(horizSpeed, 5)) - 1.15, -1.35, -0.35) : -0.85;
          this._e0.set(pitchToVel, 0, clamp(-latAccel * 0.02, -0.35, 0.35), 'YXZ');
          targetSpinePitch = 0.22;
        }
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.copy(this._qFacing).multiply(this._q0);
        bodyStiff = 180;
        bodyDamp = 22;
        break;
      }

      case 'wall-running': {
        // Insomniac Spider-Man 2 athletic facade wall-run (Vertical Skyscraper Sprint vs Horizontal Wall-Run):
        // Local +Y = wallNormal (out from glass), Local -Z = runDir (tangent on facade), Local +X = wallSideRight!
        const wallN = this._vWallNormal.copy(state.wallNormal);
        if (wallN.lengthSq() < 1e-4) wallN.set(0, 0, 1);
        else wallN.normalize();

        // Exact run direction projected strictly onto the facade plane
        const runDir = this._vWallRunDir;
        if (state.speed > 1.2) {
          runDir.copy(vel);
        } else if (state.wallRunVertical) {
          runDir.copy(WORLD_UP);
        } else if (state.wallTangent.lengthSq() > 1e-4) {
          runDir.copy(state.wallTangent);
        } else {
          runDir.copy(WORLD_UP);
        }
        runDir.addScaledVector(wallN, -runDir.dot(wallN));
        if (runDir.lengthSq() < 1e-4) runDir.copy(WORLD_UP);
        else runDir.normalize();

        // Right-handed facade lateral axis (+X hero right = runDir × wallN)
        const wallRight = this._vWallSideRight.crossVectors(runDir, wallN);
        if (wallRight.lengthSq() < 1e-4) {
          wallRight.set(wallN.z, 0, -wallN.x);
        }
        if (wallRight.lengthSq() < 1e-4) wallRight.copy(LOCAL_RIGHT);
        else wallRight.normalize();

        this.buildForwardUpQuat(runDir, wallN, this._qBodyTarget);

        // Tight stride phase synced to state.speed / 1.95 -> ZERO foot slip on skyscraper glass!
        const wallSpeed = Math.max(state.speed, 4.0);
        const speedNorm = clamp(state.speed / 20.0, 0, 1);
        this.stridePhase += (wallSpeed / 1.95) * Math.PI * 2 * dt;
        const sinP = Math.sin(this.stridePhase);
        const cosP = Math.cos(this.stridePhase);

        // Smooth wall-run side lean (-1 = wall on left, +1 = wall on right, 0 = vertical) & corner-wrap whip
        const rawLean =
          state.wallRunLean !== undefined
            ? clamp(state.wallRunLean, -1, 1)
            : state.wallRunVertical
              ? 0
              : clamp(wallRight.y, -1, 1);
        this.wallRunLeanSmooth = damp(this.wallRunLeanSmooth, rawLean, 12.0, dt);

        const whipTarget = state.wallRunCornerWrapping ? 1.0 : 0.0;
        this.wallCornerWhipSmooth = damp(this.wallCornerWhipSmooth, whipTarget, 16.0, dt);
        const whip = this.wallCornerWhipSmooth;

        // Smoothly probed exact distance from physics capsule center to outer facade/pier face (zero clipping into pilasters!)
        const rawWallDist = this.probeWallOffset(state, world, wallN, dt);
        const wallDist = clamp(rawWallDist, 0.18, 0.30);

        // Cache exact facade surface point directly beneath capsule center for flush boot contact IK!
        this._vWallContactOrigin
          .copy(state.position)
          .addScaledVector(WORLD_UP, HERO_HIPS_HEIGHT)
          .addScaledVector(wallN, -wallDist);

        if (state.wallRunVertical) {
          // VERTICAL SKYSCRAPER SPRINT UP:
          // Aggressive forward sprint pitch (-0.36..-0.48), counter-rotating hips/shoulders & explosive push-off surge!
          const runLean = -0.36 - 0.12 * speedNorm;
          const hipYaw = -sinP * 0.16;
          const hipRoll = cosP * 0.05;
          this._e0.set(runLean, hipYaw, hipRoll, 'YXZ');
          this._q0.setFromEuler(this._e0);
          this._qBodyTarget.multiply(this._q0);

          const pushOffSurge = Math.pow(Math.abs(sinP), 1.35) * 0.072;
          const hipsClearance = HERO_HIPS_HEIGHT - 0.14 + pushOffSurge;
          this._vHipsOffset
            .copy(wallN)
            .multiplyScalar(hipsClearance - wallDist)
            .addScaledVector(wallRight, cosP * 0.024);

          targetSpinePitch = 0.28 + 0.08 * speedNorm;
          targetSpineYaw = sinP * 0.30;
          targetSpineRoll = cosP * 0.08;
        } else {
          // HORIZONTAL / DIAGONAL FACADE WALL-RUN ACROSS:
          // Dynamic gravity-defying inward wall bank (skyward roll tilt), aggressive -0.32 forward drive,
          // and crisp corner-wrap shoulder whip around Manhattan building corners!
          const lean = this.wallRunLeanSmooth;
          const runLean = -0.32 - 0.06 * speedNorm - 0.12 * whip;
          const skyTiltRoll = -lean * (0.28 + 0.10 * speedNorm);
          const hipYaw = -sinP * 0.12 - lean * 0.18 * whip;
          const hipRoll = skyTiltRoll + cosP * 0.04;
          this._e0.set(runLean, hipYaw, hipRoll, 'YXZ');
          this._q0.setFromEuler(this._e0);
          this._qBodyTarget.multiply(this._q0);

          const pushOffSurge = Math.pow(Math.abs(sinP), 1.35) * 0.058;
          const hipsClearance = HERO_HIPS_HEIGHT - 0.15 + pushOffSurge;
          this._vHipsOffset
            .copy(wallN)
            .multiplyScalar(hipsClearance - wallDist)
            .addScaledVector(wallRight, cosP * 0.02 + lean * 0.03);

          targetSpinePitch = 0.26 + 0.06 * speedNorm + 0.10 * whip;
          targetSpineYaw = sinP * 0.24 - lean * 0.42 * whip;
          targetSpineRoll = cosP * 0.06 + lean * (0.14 + 0.14 * whip);
        }

        // Crisp high stiffness plants boots cleanly onto skyscraper glass within ~120ms without rubbery overshoot!
        bodyStiff = 240;
        bodyDamp = 26;
        hipsStiff = 240;
        hipsDamp = 26;
        break;
      }

      case 'wall-crawling': {
        // Spider-Man clinging flat on all fours:
        // Chest (-Z_local) faces INTO wall (-wallNormal), Spine (+Y_local) points along crawl direction!
        const wallN = this._v0.copy(state.wallNormal);
        if (wallN.lengthSq() < 1e-4) wallN.set(0, 0, 1);
        else wallN.normalize();

        // Crawl direction along wall (defaults to UP when stationary)
        if (state.speed > 0.6) {
          this._vWallUp.copy(vel);
        } else {
          this._vWallUp.copy(WORLD_UP);
        }
        this._vWallUp.addScaledVector(wallN, -this._vWallUp.dot(wallN));
        if (this._vWallUp.lengthSq() < 1e-4) this._vWallUp.copy(WORLD_UP);
        else this._vWallUp.normalize();

        // Local -Z = -wallN (chest faces wall!), Local +Y = crawlDir!
        this._v1.copy(wallN).negate();
        this.buildForwardUpQuat(this._v1, this._vWallUp, this._qBodyTarget);

        this.wallCrawlPhase += (state.speed / 1.35) * Math.PI * 2 * dt;
        const wallDist = this.probeWallOffset(state, world, wallN, dt);
        this._vWallRight.crossVectors(this._vWallUp, wallN).normalize();
        // Keep belly ~0.26m from actual angled wall facade + slight lateral crawl sway!
        this._vHipsOffset
          .copy(wallN)
          .multiplyScalar(0.26 - wallDist)
          .addScaledVector(this._vWallRight, Math.sin(this.wallCrawlPhase) * 0.045);

        targetSpinePitch = 0.16;
        targetSpineYaw = Math.sin(this.wallCrawlPhase) * 0.18;
        targetSpineRoll = Math.cos(this.wallCrawlPhase) * 0.12;
        bodyStiff = 210;
        bodyDamp = 26;
        break;
      }

      case 'perching': {
        // Iconic crouched Spider-Man rooftop/spire gargoyle perch:
        // deep coiled crouch, asymmetric shoulder dip toward braced hand, calm skyline breathing!
        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);
        const breathe = Math.sin(time * 1.75) * 0.014;
        const slowScan = Math.sin(time * 0.48) * 0.055;
        this._e0.set(-0.20 + breathe * 0.4, 0.08 + slowScan * 0.35, -0.05, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.copy(this._qFacing).multiply(this._q0);

        this._vHipsOffset
          .set(0, -0.56 + breathe, 0)
          .addScaledVector(this._vFwd, -0.06)
          .addScaledVector(this._vRight, 0.02);
        targetSpinePitch = 1.08 + breathe * 1.3;
        targetSpineYaw = -0.10 + slowScan;
        targetSpineRoll = 0.12;
        bodyStiff = 175;
        bodyDamp = 23;
        break;
      }

      case 'landing-roll': {
        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);
        const t = state.stateTime;

        if (this.landingIsRoll) {
          // Athletic forward diagonal parkour shoulder tuck-roll!
          const rollDur = 0.56;
          const u = clamp(t / rollDur, 0, 1);
          // Smooth S-curve 360-degree forward somersault with slight diagonal shoulder tuck
          const rollAngle = smoothstep(0.06, 0.90, u) * Math.PI * 2;
          const tuckEnv = Math.sin(u * Math.PI);
          this._e0.set(-rollAngle, 0.22 * tuckEnv, -0.30 * tuckEnv, 'YXZ');
          this._q0.setFromEuler(this._e0);
          this._qBodyTarget.copy(this._qFacing).multiply(this._q0);

          this._vHipsOffset.set(0, -0.50 * tuckEnv, 0);
          targetSpinePitch = 0.95 * tuckEnv;
          targetSpineYaw = -0.35 * tuckEnv;
          targetSpineRoll = 0.22 * tuckEnv;
          bodyStiff = 280;
          bodyDamp = 28;
        } else {
          // Iconic 3-Point Superhero Crouch Landing!
          // Deep athletic crouch dips right shoulder low so right palm plants solidly on ground!
          const impactComp = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.55, 0.92, t));
          const impactBounce = Math.exp(-t * 14.0) * Math.sin(t * 28.0) * 0.035;
          this._e0.set(-0.22 * impactComp, -0.24 * impactComp, -0.14 * impactComp, 'YXZ');
          this._q0.setFromEuler(this._e0);
          this._qBodyTarget.copy(this._qFacing).multiply(this._q0);

          this._vHipsOffset
            .set(0, -0.57 * impactComp - impactBounce, 0)
            .addScaledVector(this._vRight, 0.04 * impactComp)
            .addScaledVector(this._vFwd, -0.04 * impactComp);
          targetSpinePitch = 1.18 * impactComp;
          targetSpineYaw = -0.28 * impactComp;
          targetSpineRoll = 0.24 * impactComp;
          bodyStiff = 220;
          bodyDamp = 24;
        }
        break;
      }

      case 'grounded':
      default: {
        // Velocity-driven athletic sprint stride (ZERO foot sliding!) + charge-jump crouch + dynamic idle!
        this._qFacing.setFromAxisAngle(WORLD_UP, this.smoothFacingYaw);

        const runRatio = clamp(horizSpeed / 14.0, 0, 1.3);
        const moveBlend = smoothstep(0.25, 1.8, horizSpeed);
        const charge = clamp(state.chargeJump, 0, 1);

        // Adaptive realistic stride length scales with running speed -> zero foot slip!
        const strideLength = lerp(1.45, 3.05, clamp(horizSpeed / 16.0, 0, 1));
        if (horizSpeed > 0.15) {
          this.stridePhase += (horizSpeed / strideLength) * Math.PI * 2 * dt;
        } else {
          // Settle stride phase smoothly toward neutral standing stance
          const nearest = Math.round(this.stridePhase / Math.PI) * Math.PI;
          this.stridePhase = damp(this.stridePhase, nearest, 6.0, dt);
        }

        // Forward athletic lean + turn banking + natural hip yaw following lead leg
        const forwardLean = -(0.06 + 0.24 * clamp(runRatio, 0, 1) + clamp(fwdAccel * 0.012, -0.08, 0.14)) * moveBlend;
        const turnBank = clamp(-latAccel * 0.022, -0.32, 0.32) * moveBlend;
        const hipYawSwing = -Math.sin(this.stridePhase) * 0.14 * moveBlend;

        this._e0.set(forwardLean, hipYawSwing, turnBank, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.copy(this._qFacing).multiply(this._q0);

        // Pelvis vertical stride bob + charge-jump spring crouch + subtle idle breathing (world-rotated!)
        const strideBob = (-0.045 + Math.abs(Math.sin(this.stridePhase)) * 0.075) * moveBlend;
        const idleBreathe = Math.sin(time * 2.2) * 0.012 * (1 - moveBlend);
        const chargeDrop = -0.40 * charge;
        const lateralSway = Math.cos(this.stridePhase) * 0.025 * moveBlend;
        this._vHipsOffset
          .set(0, strideBob + idleBreathe + chargeDrop, 0)
          .addScaledVector(this._vRight, lateralSway)
          .addScaledVector(this._vFwd, -0.04 * charge);

        // Counter-rotating athletic torso & forward sprint chest drive (chest opposes hip yaw!)
        targetSpinePitch = (0.14 + 0.20 * clamp(runRatio, 0, 1)) * moveBlend + 0.58 * charge + 0.04 * (1 - moveBlend);
        targetSpineYaw = Math.sin(this.stridePhase) * 0.26 * moveBlend;
        targetSpineRoll = Math.cos(this.stridePhase) * 0.05 * moveBlend - turnBank * 0.25;
        bodyStiff = 190;
        bodyDamp = 24;
        break;
      }
    }

    // Blend expressive procedural combat pose overlay on torso, spine & body orientation (ZERO pop!)
    this._qCombatOverlay.identity();
    let hasAnalyticalCombatSpin = false;
    if (this.combatPoseType !== null && this.combatBlend > 1e-4) {
      const cKind = this.combatPoseType;
      const cw = this.combatBlend;
      const cu = this.combatProgress;
      const isFirstPerson = this.visibilityMode === 'first-person';

      if (cKind === 'punch-left' || cKind === 'punch-right') {
        const side = cKind === 'punch-right' ? 1 : -1;
        this._e0.set(-0.14 * cw, side * 0.22 * cw, -side * 0.08 * cw, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.multiply(this._q0);

        targetSpinePitch += 0.24 * cw;
        targetSpineYaw += side * 0.62 * cw;
        targetSpineRoll += side * 0.14 * cw;
        if (state.state !== 'wall-running' && state.state !== 'wall-crawling') {
          this._vHipsOffset.addScaledVector(this._vFwd, 0.11 * cw);
          if (state.grounded) this._vHipsOffset.y -= 0.045 * cw;
        }
        bodyStiff = Math.max(bodyStiff, 270);
        bodyDamp = Math.max(bodyDamp, 26);
      } else if (cKind === 'web-shot-left' || cKind === 'web-shot-right') {
        const side = cKind === 'web-shot-right' ? 1 : -1;
        this._e0.set(-0.07 * cw, side * 0.15 * cw, -side * 0.05 * cw, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.multiply(this._q0);

        targetSpinePitch += 0.12 * cw;
        targetSpineYaw += side * 0.36 * cw;
        targetSpineRoll += side * 0.08 * cw;
        bodyStiff = Math.max(bodyStiff, 250);
        bodyDamp = Math.max(bodyDamp, 25);
      } else if (cKind === 'kick') {
        // Athletic spinning / flying kick counterbalance lean & torso whip
        this._e0.set(0.24 * cw, 0.18 * cw, 0.30 * cw, 'YXZ');
        this._q0.setFromEuler(this._e0);
        this._qBodyTarget.multiply(this._q0);

        targetSpinePitch -= 0.20 * cw;
        targetSpineYaw += 0.52 * cw;
        targetSpineRoll -= 0.24 * cw;
        if (state.state !== 'wall-running' && state.state !== 'wall-crawling') {
          this._vHipsOffset.y += 0.13 * cw;
          this._vHipsOffset.addScaledVector(this._vFwd, 0.14 * cw);
        }
        bodyStiff = Math.max(bodyStiff, 290);
        bodyDamp = Math.max(bodyDamp, 27);

        if (!isFirstPerson) {
          const spinAngle = smoothstep(0.03, 0.88, cu) * Math.PI * 2;
          this._qCombatOverlay.setFromAxisAngle(LOCAL_Y, spinAngle);
          hasAnalyticalCombatSpin = true;
        }
      } else if (cKind === 'dodge') {
        // Acrobatic Spider-Man dodge tuck-roll flip (3rd-person) / low evasive weave (1st-person)
        // C1-smooth envelope (zero slope at u=0 and u=1) eliminates any residual angle pop on exit!
        const tuckEnv = smoothstep(0.0, 0.22, cu) * (1.0 - smoothstep(0.70, 1.0, cu));
        const dSign = this.combatDodgeDirSign;
        if (state.state !== 'wall-running' && state.state !== 'wall-crawling') {
          this._vHipsOffset.y -= (state.grounded ? 0.42 : 0.16) * tuckEnv;
        }
        targetSpinePitch += 0.86 * tuckEnv;
        targetSpineYaw -= 0.28 * dSign * tuckEnv;
        targetSpineRoll += 0.22 * dSign * tuckEnv;
        bodyStiff = Math.max(bodyStiff, 280);
        bodyDamp = Math.max(bodyDamp, 26);

        if (!isFirstPerson) {
          const flipAngle = smoothstep(0.04, 0.90, cu) * Math.PI * 2;
          this._e0.set(-flipAngle, 0.22 * dSign * tuckEnv, -0.44 * dSign * tuckEnv, 'YXZ');
          this._qCombatOverlay.setFromEuler(this._e0);
          hasAnalyticalCombatSpin = true;
        } else {
          this._e0.set(-0.20 * tuckEnv, 0.12 * dSign * tuckEnv, -0.26 * dSign * tuckEnv, 'YXZ');
          this._q0.setFromEuler(this._e0);
          this._qBodyTarget.multiply(this._q0);
        }
      }
    }

    // Integrate whole-body quaternion & hips offset springs
    this.bodyQuatSpring.update(this._qBodyTarget, bodyStiff, bodyDamp, dt);
    this.hipsOffsetSpring.update(this._vHipsOffset, hipsStiff, hipsDamp, dt);

    this.bodyPivot.quaternion.copy(this.bodyQuatSpring.value);
    if (hasAnalyticalCombatSpin) {
      this.bodyPivot.quaternion.multiply(this._qCombatOverlay);
    }
    this.bodyPivot.position.set(
      this.hipsOffsetSpring.value.x,
      HERO_HIPS_HEIGHT + this.hipsOffsetSpring.value.y,
      this.hipsOffsetSpring.value.z
    );

    // Apply organic spine curve across Spine -> Spine1 -> Spine2 (and subtle counter-pelvis on Hips)
    const spineStiff = this.combatBlend > 0.01 ? 260 : 150;
    const spineDamp = this.combatBlend > 0.01 ? 25 : 20;
    const spPitch = this.spinePitchSpring.update(targetSpinePitch, spineStiff, spineDamp, dt);
    const spYaw = this.spineYawSpring.update(targetSpineYaw, spineStiff, spineDamp, dt);
    const spRoll = this.spineRollSpring.update(targetSpineRoll, spineStiff, spineDamp, dt);

    // Remember GLB spine axes: +rotX = flex forward, +rotY = yaw toward hero-left, +rotZ = tilt toward hero-right
    rig.hips.position.copy(rig.hipsRestPos);
    rig.hips.quaternion.copy(rig.hipsRestQuat);

    this.applySpineBoneOffset(rig.spine, rig.spineRestQuat, spPitch * 0.28, spYaw * 0.25, spRoll * 0.28);
    this.applySpineBoneOffset(rig.spine1, rig.spine1RestQuat, spPitch * 0.36, spYaw * 0.38, spRoll * 0.36);
    this.applySpineBoneOffset(rig.spine2, rig.spine2RestQuat, spPitch * 0.36, spYaw * 0.37, spRoll * 0.36);
  }

  private applySpineBoneOffset(
    bone: THREE.Object3D,
    restQuat: THREE.Quaternion,
    pitch: number,
    yaw: number,
    roll: number
  ): void {
    this._e0.set(pitch, yaw, roll, 'YXZ');
    this._q0.setFromEuler(this._e0);
    bone.quaternion.copy(restQuat).multiply(this._q0);
  }

  private probeWallOffset(
    state: HeroPhysicsState,
    world: SpatialWorldQuery,
    wallN: THREE.Vector3,
    dt: number
  ): number {
    const probeBackoff = 0.40;
    this._vRayOrigin
      .copy(state.position)
      .addScaledVector(WORLD_UP, HERO_HIPS_HEIGHT)
      .addScaledVector(wallN, probeBackoff);
    this._vRayDir.copy(wallN).negate();
    const hit = world.raycastWorld(this._vRayOrigin, this._vRayDir, 1.55);

    if (hit) {
      // Exact distance from physics capsule center to real glass/brick facade
      const rawDist = clamp(hit.distance - probeBackoff, 0.04, 0.85);
      if (!this.wallDistPrimed) {
        this.smoothedWallDist = rawDist;
        this.wallDistPrimed = true;
      } else {
        this.smoothedWallDist = damp(this.smoothedWallDist, rawDist, 24.0, dt);
      }
    } else {
      // Smooth fallback toward HERO_WALL_STANDOFF (0.42m) near chamfered corners or thin facades (zero 20cm pop!)
      if (!this.wallDistPrimed) {
        this.smoothedWallDist = HERO_WALL_STANDOFF;
        this.wallDistPrimed = true;
      } else {
        this.smoothedWallDist = damp(this.smoothedWallDist, HERO_WALL_STANDOFF, 10.0, dt);
      }
    }
    return this.smoothedWallDist;
  }

  // ===========================================================================
  // ARMS, CLAVICLES, ANALYTICAL 2-BONE IK, WRISTS & 5-FINGER GESTURES
  // ===========================================================================

  private updateArmsAndHands(
    dt: number,
    time: number,
    state: HeroPhysicsState,
    world: SpatialWorldQuery,
    rig: HeroRig
  ): void {
    // Update THWIP gesture trigger timers for both hands
    this.updateThwipTimer(this.leftHandBlend, state.leftWeb, state.state, dt);
    this.updateThwipTimer(this.rightHandBlend, state.rightWeb, state.state, dt);

    // Compute desired hand targets & elbow poles in bodyPivot-local space (or directly world for webs/ground!)
    let leftWorldDirect = false;
    let rightWorldDirect = false;
    let leftGesture: HandGesture = 'relaxed';
    let rightGesture: HandGesture = 'relaxed';
    let leftWristCock = 0.0;
    let rightWristCock = 0.0;
    let leftForearmTwist = 0.0;
    let rightForearmTwist = 0.0;

    // Default bodyPivot-local elbow poles (outward, slightly down & back)
    this._vLHandPole.set(-0.65, -0.35, 0.70);
    this._vRHandPole.set(0.65, -0.35, 0.70);

    // Base procedural pose per traversal state (overridden per-arm if that arm has an active web!)
    switch (state.state) {
      case 'swinging': {
        const upswing = smoothstep(-2, 14, state.velocity.y);
        const dragBack = clamp(state.speed / 35, 0, 1);
        // Off-hand trails aerodynamically with spring drag & reaches ahead toward next corridor on upswing
        this._vLHandTarget.set(-0.46 - 0.10 * dragBack, 0.14 + 0.26 * upswing, 0.18 - 0.50 * upswing);
        this._vRHandTarget.set(0.46 + 0.10 * dragBack, 0.14 + 0.26 * upswing, 0.18 - 0.50 * upswing);
        this._vLHandPole.set(-0.70, -0.45, 0.55);
        this._vRHandPole.set(0.70, -0.45, 0.55);
        leftGesture = 'open-splay';
        rightGesture = 'open-splay';
        break;
      }

      case 'diving': {
        // Aerodynamic swept-back peregrine falcon delta arms!
        const flutter = Math.sin(time * 22.0) * 0.025 * clamp(state.speed / 45, 0, 1);
        this._vLHandTarget.set(-0.34, -0.02 + flutter, 0.24);
        this._vRHandTarget.set(0.34, -0.02 - flutter, 0.24);
        this._vLHandPole.set(-0.88, 0.20, 0.42);
        this._vRHandPole.set(0.88, 0.20, 0.42);
        leftGesture = 'dive-blade';
        rightGesture = 'dive-blade';
        leftForearmTwist = -0.35;
        rightForearmTwist = 0.35;
        break;
      }

      case 'gliding': {
        // Arms spread wide unfurling sleek Web-Wings!
        const open = clamp(state.webWingsOpen, 0.35, 1.0);
        const sway = Math.sin(time * 8.0) * 0.018;
        this._vLHandTarget.set(-0.68 * open - 0.10, 0.40 + sway, 0.06);
        this._vRHandTarget.set(0.68 * open + 0.10, 0.40 - sway, 0.06);
        this._vLHandPole.set(-0.20, -0.30, 0.93);
        this._vRHandPole.set(0.20, -0.30, 0.93);
        leftGesture = 'open-splay';
        rightGesture = 'open-splay';
        leftWristCock = 0.12;
        rightWristCock = 0.12;
        break;
      }

      case 'airborne': {
        const spinMag = state.airSpinRate.length();
        const tuck = clamp(Math.max(smoothstep(0.6, 2.8, spinMag), this.wallVaultTuckEnv), 0, 1);
        const spread = smoothstep(-2.0, -14.0, state.velocity.y) * (1 - tuck);
        const wave = Math.sin(time * 9.0) * 0.04;

        // Blend gracefully between tight acrobatic tuck and spread-eagle skydiving poise!
        const lx = lerp(lerp(-0.44, -0.62, spread), -0.24, tuck);
        const ly = lerp(lerp(0.28, 0.42, spread), 0.12, tuck) + wave;
        const lz = lerp(lerp(-0.24, -0.18, spread), -0.36, tuck);

        const rx = lerp(lerp(0.44, 0.62, spread), 0.24, tuck);
        const ry = lerp(lerp(0.28, 0.42, spread), 0.12, tuck) - wave;
        const rz = lerp(lerp(-0.24, -0.18, spread), -0.36, tuck);

        this._vLHandTarget.set(lx, ly, lz);
        this._vRHandTarget.set(rx, ry, rz);
        this._vLHandPole.set(-0.72, -0.35, 0.60);
        this._vRHandPole.set(0.72, -0.35, 0.60);
        leftGesture = tuck > 0.4 ? 'fist' : 'open-splay';
        rightGesture = tuck > 0.4 ? 'fist' : 'open-splay';
        break;
      }

      case 'web-zipping':
      case 'point-launching': {
        const launchRise = state.state === 'point-launching' && state.velocity.y > 7.5;
        if (launchRise) {
          this._vLHandTarget.set(-0.46, 0.62, -0.26);
          this._vRHandTarget.set(0.46, 0.62, -0.26);
          leftGesture = 'open-splay';
          rightGesture = 'open-splay';
        } else {
          // Both hands fire forward into sleek twin-line pull!
          this._vLHandTarget.set(-0.22, 0.44, -0.58);
          this._vRHandTarget.set(0.22, 0.44, -0.58);
          leftGesture = 'thwip';
          rightGesture = 'thwip';
          leftWristCock = 0.65;
          rightWristCock = 0.65;
        }
        break;
      }

      case 'wall-running': {
        // Contralateral athletic sprinter arm-pump (opposite legs!) + Horizontal Wall-Graze Balance Hand!
        const p = this.stridePhase;
        const swingL = -Math.sin(p); // Opposite to left leg!
        const swingR = Math.sin(p);
        const speedNorm = clamp(state.speed / 18.0, 0.45, 1.0);
        const peakSprint = state.speed > 13.5;

        if (state.wallRunVertical) {
          // VERTICAL SKYSCRAPER SPRINT: powerful alternating ~85-deg bent-elbow sprinter pump tight past ribs!
          const amp = 0.28 + 0.10 * speedNorm;
          this._vLHandTarget.set(
            -0.25 - Math.max(0, -swingL) * 0.03,
            0.16 + Math.max(0, swingL) * 0.22 + Math.max(0, -swingL) * 0.05,
            -0.14 - swingL * amp
          );
          this._vRHandTarget.set(
            0.25 + Math.max(0, -swingR) * 0.03,
            0.16 + Math.max(0, swingR) * 0.22 + Math.max(0, -swingR) * 0.05,
            -0.14 - swingR * amp
          );
          // Tight sprinter elbow poles driving past ribs without outward flare
          this._vLHandPole.set(-0.38, -0.42, 0.82);
          this._vRHandPole.set(0.38, -0.42, 0.82);
          leftGesture = peakSprint && (state.speed > 15.8 || swingL > 0.05) ? 'fist' : 'open-splay';
          rightGesture = peakSprint && (state.speed > 15.8 || swingR > 0.05) ? 'fist' : 'open-splay';
          leftForearmTwist = 0.18;
          rightForearmTwist = -0.18;
        } else {
          // HORIZONTAL FACADE WALL-RUN:
          // Exterior arm pumps powerfully for balance & speed while wall-side arm occasionally reaches
          // low/inward in a cool Insomniac fingertip balance graze close to the skyscraper glass!
          const lean = this.wallRunLeanSmooth;
          const wallOnLeft = lean < 0;
          const wallLeanMag = smoothstep(0.15, 0.65, Math.abs(lean));
          const grazeWave = smoothstep(0.18, 0.72, Math.sin(time * 2.35 + 0.6) * 0.5 + 0.5);
          const grazeBlend = clamp(Math.max(grazeWave * 0.92, this.wallCornerWhipSmooth) * wallLeanMag, 0, 1);

          // Base powerful athletic pump for both arms in bodyPivot space
          const pumpAmp = 0.28 + 0.10 * speedNorm;
          this._vLHandTarget.set(
            -0.31 - (wallOnLeft ? 0.0 : 0.05),
            0.16 + Math.max(0, swingL) * 0.25,
            -0.12 - swingL * pumpAmp
          );
          this._vRHandTarget.set(
            0.31 + (wallOnLeft ? 0.05 : 0.0),
            0.16 + Math.max(0, swingR) * 0.25,
            -0.12 - swingR * pumpAmp
          );
          this._vLHandPole.set(-0.46, -0.38, 0.80);
          this._vRHandPole.set(0.46, -0.38, 0.80);
          leftGesture = peakSprint && !wallOnLeft ? 'fist' : 'open-splay';
          rightGesture = peakSprint && wallOnLeft ? 'fist' : 'open-splay';

          if (grazeBlend > 0.01) {
            const wallArmRig = wallOnLeft ? rig.leftArm : rig.rightArm;
            const sideSign = wallOnLeft ? -1 : 1;
            const pumpTarget = wallOnLeft ? this._vLHandTarget : this._vRHandTarget;
            const pumpPole = wallOnLeft ? this._vLHandPole : this._vRHandPole;

            // Convert wall-side arm's pump target & pole into world space for smooth blending
            pumpTarget.applyMatrix4(this.bodyPivot.matrixWorld);
            pumpPole.transformDirection(this.bodyPivot.matrixWorld);

            // Compute exact fingertip graze point close to the glass facade within natural bent-elbow arm reach!
            const shoulderWorld = this._v2.setFromMatrixPosition(wallArmRig.arm.matrixWorld);
            const shoulderToPlane = this._v4.subVectors(shoulderWorld, this._vWallContactOrigin);
            const shoulderWallDist = shoulderToPlane.dot(this._vWallNormal);
            const maxReach = (wallArmRig.upperLen + wallArmRig.lowerLen) * 0.88;
            const grazeClearance = Math.max(0.14, shoulderWallDist - maxReach * 0.90);

            this._v3
              .copy(this._vWallContactOrigin)
              .addScaledVector(this._vWallRunDir, 0.14 + Math.sin(p) * 0.08 * sideSign)
              .addScaledVector(this._vWallSideRight, sideSign * 0.26)
              .addScaledVector(this._vWallNormal, grazeClearance);

            pumpTarget.lerp(this._v3, grazeBlend);

            // Swept-back balancing elbow pole pointing outward/back away from glass
            this._v4.set(sideSign * 0.56, 0.12, 0.82).transformDirection(this.bodyPivot.matrixWorld);
            pumpPole.lerp(this._v4, grazeBlend);

            if (wallOnLeft) {
              leftWorldDirect = true;
              leftGesture = 'open-splay';
              leftWristCock = 0.72 * grazeBlend;
              leftForearmTwist = -0.25 * grazeBlend;
            } else {
              rightWorldDirect = true;
              rightGesture = 'open-splay';
              rightWristCock = 0.72 * grazeBlend;
              rightForearmTwist = 0.25 * grazeBlend;
            }
          }
        }
        break;
      }

      case 'wall-crawling': {
        // Rapid athletic 4-limb contralateral climbing reach onto glass wall!
        // In wall-crawling bodyPivot space: -Z is INTO wall (-0.26m is facade surface!), +Y is UP crawl dir!
        const p = this.wallCrawlPhase;
        const moveAmt = smoothstep(0.15, 1.2, state.speed);
        const liftL = Math.max(0, Math.sin(p)) * 0.12 * moveAmt;
        const liftR = Math.max(0, Math.sin(p + Math.PI)) * 0.12 * moveAmt;
        const reachL = Math.cos(p) * 0.20 * moveAmt;
        const reachR = Math.cos(p + Math.PI) * 0.20 * moveAmt;

        this._vLHandTarget.set(-0.38, 0.48 + reachL, -0.25 + liftL);
        this._vRHandTarget.set(0.38, 0.48 + reachR, -0.25 + liftR);
        this._vLHandPole.set(-0.82, -0.15, 0.56);
        this._vRHandPole.set(0.82, -0.15, 0.56);
        leftGesture = 'open-splay';
        rightGesture = 'open-splay';
        leftWristCock = 0.92;
        rightWristCock = 0.92;
        break;
      }

      case 'perching': {
        // Iconic crouched Spider-Man rooftop gargoyle perch:
        // Right hand braced firmly downward onto ledge, left hand poised across bent left knee!
        const breathe = Math.sin(time * 1.75) * 0.012;

        rightWorldDirect = true;
        this._vRHandTarget
          .copy(state.position)
          .addScaledVector(this._vFwd, 0.34)
          .addScaledVector(this._vRight, 0.18);
        const ledgeY = this.sampleGroundY(this._vRHandTarget.x, this._vRHandTarget.z, state.position.y, world);
        this._vRHandTarget.y = ledgeY + 0.08;
        this._vRHandPole.set(0.74, 0.24, 0.63).transformDirection(this.bodyPivot.matrixWorld);
        rightGesture = 'open-splay';
        rightWristCock = 1.05;

        this._vLHandTarget.set(-0.30, -0.02 + breathe, -0.34);
        this._vLHandPole.set(-0.84, 0.18, 0.51);
        leftGesture = 'open-splay';
        leftWristCock = 0.28;
        break;
      }

      case 'landing-roll': {
        const t = state.stateTime;
        if (this.landingIsRoll) {
          // Tuck arms tightly across chest/shoulder during parkour roll
          const env = Math.sin(clamp(t / 0.56, 0, 1) * Math.PI);
          this._vLHandTarget.set(-0.18, 0.16, -0.30 * env - 0.10);
          this._vRHandTarget.set(0.10, 0.20, -0.34 * env - 0.08);
          leftGesture = 'fist';
          rightGesture = 'fist';
        } else {
          // ICONIC 3-POINT SUPERHERO LANDING:
          // Right hand plants solidly on ground! Left arm swept back heroically!
          const hold = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.55, 0.92, t));
          if (hold > 0.15) {
            rightWorldDirect = true;
            // Exact ground plant point right beneath dipped right shoulder
            this._vRHandTarget
              .copy(state.position)
              .addScaledVector(this._vFwd, 0.36)
              .addScaledVector(this._vRight, 0.22);
            const groundY = this.sampleGroundY(this._vRHandTarget.x, this._vRHandTarget.z, state.position.y, world);
            this._vRHandTarget.y = groundY + 0.045;
            this._vRHandPole.set(0.68, 0.22, 0.70).transformDirection(this.bodyPivot.matrixWorld);
            rightGesture = 'open-splay';
            rightWristCock = 1.15;
          } else {
            this._vRHandTarget.set(0.32, 0.05, -0.20);
          }

          // Left arm swept dynamically back & out for superhero silhouette!
          this._vLHandTarget.set(-0.56, 0.16 * hold + 0.02, 0.36 * hold - 0.05);
          this._vLHandPole.set(-0.80, 0.25, 0.55);
          leftGesture = 'fist';
        }
        break;
      }

      case 'grounded':
      default: {
        const horizSpeed = this._vHorizVel.length();
        const moveBlend = smoothstep(0.25, 1.8, horizSpeed);
        const sprintAmt = clamp(horizSpeed / 14.0, 0, 1);
        const charge = clamp(state.chargeJump, 0, 1);

        // Athletic opposite-phase arm pump during run/sprint
        const p = this.stridePhase;
        const swingL = -Math.sin(p); // Opposite to left leg!
        const swingR = Math.sin(p);

        const idleBreathe = Math.sin(time * 2.2) * 0.015;
        const runLX = -0.30 - 0.04 * sprintAmt;
        const runLY = lerp(-0.10 + idleBreathe, 0.10 + Math.max(0, swingL) * 0.26, moveBlend);
        const runLZ = lerp(-0.08, -0.06 - swingL * (0.26 + 0.16 * sprintAmt), moveBlend);

        const runRX = 0.30 + 0.04 * sprintAmt;
        const runRY = lerp(-0.10 + idleBreathe, 0.10 + Math.max(0, swingR) * 0.26, moveBlend);
        const runRZ = lerp(-0.08, -0.06 - swingR * (0.26 + 0.16 * sprintAmt), moveBlend);

        // Coiled charge-jump crouch pulls hands low & poised
        this._vLHandTarget.set(
          lerp(runLX, -0.34, charge),
          lerp(runLY, -0.18, charge),
          lerp(runLZ, -0.22, charge)
        );
        this._vRHandTarget.set(
          lerp(runRX, 0.34, charge),
          lerp(runRY, -0.18, charge),
          lerp(runRZ, -0.22, charge)
        );

        leftGesture = sprintAmt > 0.55 ? 'fist' : 'relaxed';
        rightGesture = sprintAmt > 0.55 ? 'fist' : 'relaxed';
        break;
      }
    }

    // Override with exact web-line IK whenever LEFT or RIGHT web is active!
    if (state.leftWeb.active) {
      leftWorldDirect = true;
      this.computeWebArmTarget(rig.leftArm, state.leftWeb, -1, this._vLHandTarget, this._vLHandPole);
      const isThwip = state.leftWeb.shootProgress < 0.85 || this.leftHandBlend.thwipTimer > 0;
      leftGesture = isThwip ? 'thwip' : 'grip';
      leftWristCock = isThwip ? 0.68 : 0.08;
    }

    if (state.rightWeb.active) {
      rightWorldDirect = true;
      this.computeWebArmTarget(rig.rightArm, state.rightWeb, 1, this._vRHandTarget, this._vRHandPole);
      const isThwip = state.rightWeb.shootProgress < 0.85 || this.rightHandBlend.thwipTimer > 0;
      rightGesture = isThwip ? 'thwip' : 'grip';
      rightWristCock = isThwip ? 0.68 : 0.08;
    }

    // Convert non-direct bodyPivot-local targets to world space & smooth with springs
    if (!leftWorldDirect) {
      this._vLHandTarget.applyMatrix4(this.bodyPivot.matrixWorld);
      this._vLHandPole.transformDirection(this.bodyPivot.matrixWorld);
    }
    if (!rightWorldDirect) {
      this._vRHandTarget.applyMatrix4(this.bodyPivot.matrixWorld);
      this._vRHandPole.transformDirection(this.bodyPivot.matrixWorld);
    }

    // Expressive combat arm & hand IK overrides (blended seamlessly in world space — ZERO pop!)
    const hasCombatArm = this.combatPoseType !== null && this.combatBlend > 1e-4;
    if (hasCombatArm) {
      const cKind = this.combatPoseType;
      const cw = this.combatBlend;
      const cu = this.combatProgress;
      this._vCombatFwd.copy(LOCAL_FWD).transformDirection(this.bodyPivot.matrixWorld);

      if (cKind === 'punch-left' || cKind === 'punch-right') {
        const isRight = cKind === 'punch-right';
        const side = isRight ? 1 : -1;
        const strikeArmRig = isRight ? rig.rightArm : rig.leftArm;
        const strikeHasWeb = isRight ? state.rightWeb.active : state.leftWeb.active;
        const guardHasWeb = isRight ? state.leftWeb.active : state.rightWeb.active;

        // Crisp forward punch extension (aims straight toward combatTargetWorld when in front!)
        if (!strikeHasWeb) {
          let aimed = false;
          if (this.combatHasTarget) {
            this._vCombatShoulder.setFromMatrixPosition(strikeArmRig.arm.matrixWorld);
            this._vCombatAimDir.subVectors(this.combatTargetWorld, this._vCombatShoulder);
            const aimLenSq = this._vCombatAimDir.lengthSq();
            if (aimLenSq > 0.01) {
              this._vCombatAimDir.divideScalar(Math.sqrt(aimLenSq));
              if (this._vCombatAimDir.dot(this._vCombatFwd) > 0.05) {
                const maxReach = (strikeArmRig.upperLen + strikeArmRig.lowerLen) * 0.97;
                this._vCombatTarget
                  .copy(this._vCombatShoulder)
                  .addScaledVector(this._vCombatAimDir, maxReach);
                aimed = true;
              }
            }
          }
          if (!aimed) {
            this._vCombatTarget
              .set(side * 0.06, 0.44, -0.74)
              .applyMatrix4(this.bodyPivot.matrixWorld);
          }
          this._vCombatPole
            .set(side * 0.58, -0.22, 0.78)
            .transformDirection(this.bodyPivot.matrixWorld);

          if (isRight) {
            this._vRHandTarget.lerp(this._vCombatTarget, cw);
            this._vRHandPole.lerp(this._vCombatPole, cw);
            rightGesture = 'fist';
            rightForearmTwist = lerp(rightForearmTwist, -0.68, cw);
            rightWristCock = lerp(rightWristCock, -0.06, cw);
          } else {
            this._vLHandTarget.lerp(this._vCombatTarget, cw);
            this._vLHandPole.lerp(this._vCombatPole, cw);
            leftGesture = 'fist';
            leftForearmTwist = lerp(leftForearmTwist, 0.68, cw);
            leftWristCock = lerp(leftWristCock, -0.06, cw);
          }
        }

        // Opposite guard hand pulled tight near chin/ribs
        if (!guardHasWeb) {
          this._vCombatTarget
            .set(-side * 0.24, 0.34, -0.22)
            .applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole
            .set(-side * 0.52, -0.58, 0.62)
            .transformDirection(this.bodyPivot.matrixWorld);

          if (isRight) {
            this._vLHandTarget.lerp(this._vCombatTarget, cw);
            this._vLHandPole.lerp(this._vCombatPole, cw);
            leftGesture = 'fist';
          } else {
            this._vRHandTarget.lerp(this._vCombatTarget, cw);
            this._vRHandPole.lerp(this._vCombatPole, cw);
            rightGesture = 'fist';
          }
        }
      } else if (cKind === 'web-shot-left' || cKind === 'web-shot-right') {
        const isRight = cKind === 'web-shot-right';
        const side = isRight ? 1 : -1;
        const shotArmRig = isRight ? rig.rightArm : rig.leftArm;
        const offHasWeb = isRight ? state.leftWeb.active : state.rightWeb.active;
        const recoil = Math.sin(clamp((cu - 0.14) / 0.28, 0, 1) * Math.PI) * 0.09;

        // Snappy wrist web-shot aim (iconic THWIP!)
        let aimed = false;
        if (this.combatHasTarget) {
          this._vCombatShoulder.setFromMatrixPosition(shotArmRig.arm.matrixWorld);
          this._vCombatAimDir.subVectors(this.combatTargetWorld, this._vCombatShoulder);
          const aimLenSq = this._vCombatAimDir.lengthSq();
          if (aimLenSq > 0.01) {
            this._vCombatAimDir.divideScalar(Math.sqrt(aimLenSq));
            if (this._vCombatAimDir.dot(this._vCombatFwd) > 0.0) {
              const reach = (shotArmRig.upperLen + shotArmRig.lowerLen) * (0.95 - recoil);
              this._vCombatTarget
                .copy(this._vCombatShoulder)
                .addScaledVector(this._vCombatAimDir, reach);
              aimed = true;
            }
          }
        }
        if (!aimed) {
          this._vCombatTarget
            .set(side * 0.16, 0.44 + recoil * 0.35, -0.70 + recoil)
            .applyMatrix4(this.bodyPivot.matrixWorld);
        }
        this._vCombatPole
          .set(side * 0.46, -0.44, 0.76)
          .transformDirection(this.bodyPivot.matrixWorld);

        if (isRight) {
          this._vRHandTarget.lerp(this._vCombatTarget, cw);
          this._vRHandPole.lerp(this._vCombatPole, cw);
          rightGesture = 'thwip';
          rightWristCock = lerp(rightWristCock, 0.84, cw);
          rightForearmTwist = lerp(rightForearmTwist, 0.55, cw);
        } else {
          this._vLHandTarget.lerp(this._vCombatTarget, cw);
          this._vLHandPole.lerp(this._vCombatPole, cw);
          leftGesture = 'thwip';
          leftWristCock = lerp(leftWristCock, 0.84, cw);
          leftForearmTwist = lerp(leftForearmTwist, -0.55, cw);
        }

        if (!offHasWeb) {
          this._vCombatTarget
            .set(-side * 0.38, 0.20, 0.06)
            .applyMatrix4(this.bodyPivot.matrixWorld);
          if (isRight) {
            this._vLHandTarget.lerp(this._vCombatTarget, cw * 0.55);
          } else {
            this._vRHandTarget.lerp(this._vCombatTarget, cw * 0.55);
          }
        }
      } else if (cKind === 'kick') {
        // Athletic martial-arts counterbalance arms during spinning/flying kick
        if (!state.leftWeb.active) {
          this._vCombatTarget.set(-0.32, 0.22, -0.34).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(-0.62, -0.40, 0.68).transformDirection(this.bodyPivot.matrixWorld);
          this._vLHandTarget.lerp(this._vCombatTarget, cw);
          this._vLHandPole.lerp(this._vCombatPole, cw);
          leftGesture = 'fist';
        }
        if (!state.rightWeb.active) {
          this._vCombatTarget.set(0.54, 0.26, 0.26).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(0.74, -0.20, 0.64).transformDirection(this.bodyPivot.matrixWorld);
          this._vRHandTarget.lerp(this._vCombatTarget, cw);
          this._vRHandPole.lerp(this._vCombatPole, cw);
          rightGesture = 'open-splay';
        }
      } else if (cKind === 'dodge') {
        // Compact acrobatic dodge tuck-roll arms
        const tuckEnv = smoothstep(0.0, 0.22, cu) * (1.0 - smoothstep(0.70, 1.0, cu));
        if (!state.leftWeb.active) {
          this._vCombatTarget.set(-0.20, 0.16, -0.34).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(-0.64, -0.45, 0.62).transformDirection(this.bodyPivot.matrixWorld);
          this._vLHandTarget.lerp(this._vCombatTarget, tuckEnv);
          this._vLHandPole.lerp(this._vCombatPole, tuckEnv);
          leftGesture = tuckEnv > 0.35 ? 'fist' : 'open-splay';
        }
        if (!state.rightWeb.active) {
          this._vCombatTarget.set(0.20, 0.16, -0.34).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(0.64, -0.45, 0.62).transformDirection(this.bodyPivot.matrixWorld);
          this._vRHandTarget.lerp(this._vCombatTarget, tuckEnv);
          this._vRHandPole.lerp(this._vCombatPole, tuckEnv);
          rightGesture = tuckEnv > 0.35 ? 'fist' : 'open-splay';
        }
      }
    }

    // Convert targets to root-relative space for spring smoothing (so high-speed flight causes ZERO spring lag behind hero!)
    this._vLHandTarget.sub(this.root.position);
    this._vRHandTarget.sub(this.root.position);

    const armStiff = hasCombatArm ? 420 : state.leftWeb.active || state.rightWeb.active ? 320 : 210;
    const armDamp = hasCombatArm ? 33 : state.leftWeb.active || state.rightWeb.active ? 30 : 25;

    this.leftHandTargetSpring.update(this._vLHandTarget, armStiff, armDamp, dt);
    this.rightHandTargetSpring.update(this._vRHandTarget, armStiff, armDamp, dt);
    this.leftHandPoleSpring.update(this._vLHandPole, 160, 22, dt);
    this.rightHandPoleSpring.update(this._vRHandPole, 160, 22, dt);

    // Back to world space
    this._v0.copy(this.leftHandTargetSpring.value).add(this.root.position);
    this._v1.copy(this.rightHandTargetSpring.value).add(this.root.position);

    // Solve Clavicle Follow + Exact 2-Bone Analytical Arm IK for both arms
    this.solveArmWithClavicle(
      rig.leftArm,
      this._v0,
      this.leftHandPoleSpring.value,
      leftWristCock,
      leftForearmTwist
    );
    this.solveArmWithClavicle(
      rig.rightArm,
      this._v1,
      this.rightHandPoleSpring.value,
      rightWristCock,
      rightForearmTwist
    );

    // Smoothly articulate all 5 fingers on both hands (THWIP / Grip / Splay / Fist / Relaxed)
    this.applyFingerPose(rig.leftArm.fingers, this.leftHandBlend, leftGesture, rig.leftArm.elbowPoleXSign, dt);
    this.applyFingerPose(rig.rightArm.fingers, this.rightHandBlend, rightGesture, rig.rightArm.elbowPoleXSign, dt);
  }

  private updateThwipTimer(blend: HandBlendState, web: WebLineState, state: TraversalState, dt: number): void {
    const justFired = web.active && (!blend.wasWebActive || web.shootProgress < 0.35);
    if (justFired || state === 'web-zipping') {
      blend.thwipTimer = 0.28;
    } else if (blend.thwipTimer > 0) {
      blend.thwipTimer = Math.max(0, blend.thwipTimer - dt);
    }
    blend.wasWebActive = web.active;
  }

  private computeWebArmTarget(
    armRig: ArmChainRig,
    web: WebLineState,
    sideSign: number,
    outTargetWorld: THREE.Vector3,
    outPoleWorld: THREE.Vector3
  ): void {
    // Exact shoulder world socket position
    const shoulderWorld = this._v2.setFromMatrixPosition(armRig.arm.matrixWorld);
    const toAnchor = this._v3.subVectors(web.anchor, shoulderWorld);
    const dist = toAnchor.length();
    if (dist > 1e-4) toAnchor.divideScalar(dist);
    else toAnchor.copy(WORLD_UP);

    // Reach cleanly along exact web vector (slight elbow bend on initial THWIP recoil, full athletic reach on taut swing!)
    const maxReach = armRig.upperLen + armRig.lowerLen;
    const reachFrac = web.shootProgress < 0.85 ? 0.90 : 0.965;
    outTargetWorld.copy(shoulderWorld).addScaledVector(toAnchor, maxReach * reachFrac);

    // Natural overhead / forward elbow pole in world space
    outPoleWorld.set(sideSign * 0.62, -0.45, 0.35).transformDirection(this.bodyPivot.matrixWorld);
  }

  private solveArmWithClavicle(
    armRig: ArmChainRig,
    targetWorld: THREE.Vector3,
    poleWorld: THREE.Vector3,
    wristCock: number,
    forearmTwist: number
  ): void {
    // 1. Subtle anatomical clavicle elevation & protraction toward hand target!
    if (armRig.shoulder && armRig.shoulder.parent) {
      const shParent = armRig.shoulder.parent;
      shParent.updateMatrixWorld(false);

      const shWorld = this._v3.setFromMatrixPosition(armRig.shoulder.matrixWorld);
      const dirWorld = this._v4.subVectors(targetWorld, shWorld);
      const len = dirWorld.length();
      if (len > 1e-4) dirWorld.divideScalar(len);

      // Express direction in bodyPivot local space (-Z fwd, +Y up, +X right)
      this._q0.copy(this.bodyPivot.quaternion).invert();
      dirWorld.applyQuaternion(this._q0);

      const elevate = clamp(dirWorld.y * 0.34, -0.10, 0.34);
      const protract = clamp(-dirWorld.z * 0.24, -0.14, 0.24);

      // Exact GLB clavicle axes: +rotX elevates BOTH shoulders; +rotZ protracts Right (+1), -rotZ protracts Left (-1)!
      this._e0.set(elevate, 0, protract * armRig.elbowPoleXSign, 'YXZ');
      this._q1.setFromEuler(this._e0);
      armRig.shoulder.quaternion.copy(armRig.shoulderRestQuat).multiply(this._q1);
      armRig.shoulder.updateMatrix();
      armRig.shoulder.updateMatrixWorld(false);
    }

    // 2. Exact analytical 2-bone IK on Arm -> ForeArm -> Hand
    this.solveTwoBoneArmIK(armRig, targetWorld, poleWorld, forearmTwist);

    // 3. Expressive wrist cock (e.g. THWIP dorsiflexion or 3-point ground-plant palm flat)
    if (Math.abs(wristCock) > 1e-4) {
      this._q0.setFromAxisAngle(LOCAL_X, wristCock);
      armRig.hand.quaternion.copy(armRig.handRestQuat).multiply(this._q0);
    } else {
      armRig.hand.quaternion.copy(armRig.handRestQuat);
    }
    armRig.hand.updateMatrix();
    armRig.hand.updateMatrixWorld(false);
  }

  private solveTwoBoneArmIK(
    armRig: ArmChainRig,
    targetWorld: THREE.Vector3,
    poleWorld: THREE.Vector3,
    forearmTwist: number
  ): void {
    const upper = armRig.arm;
    const lower = armRig.foreArm;
    const parent = upper.parent;
    if (!parent) return;

    const L1 = armRig.upperLen;
    const L2 = armRig.lowerLen;

    // Exact upper joint world position
    this._vIKUpperPos.copy(upper.position).applyMatrix4(parent.matrixWorld);
    this._vIKToTarget.subVectors(targetWorld, this._vIKUpperPos);
    const rawDist = this._vIKToTarget.length();
    if (rawDist < 1e-5) return;

    this._vIKDirT.copy(this._vIKToTarget).divideScalar(rawDist);

    // Soft-clamped reach eliminates ugly elbow hyperextension snaps
    const d = softClampDistance(rawDist, Math.abs(L1 - L2) + 0.03, (L1 + L2) * 0.996);

    // Law of cosines for exact elbow bend triangle
    const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // Project elbow pole orthogonal to shoulder->target axis
    const poleDot = poleWorld.dot(this._vIKDirT);
    this._vIKBendDir.copy(poleWorld).addScaledVector(this._vIKDirT, -poleDot);
    if (this._vIKBendDir.lengthSq() < 1e-6) {
      this._vIKBendDir.set(0, -1, 0).addScaledVector(this._vIKDirT, -this._vIKDirT.y);
      if (this._vIKBendDir.lengthSq() < 1e-6) this._vIKBendDir.set(0, 0, 1);
    }
    this._vIKBendDir.normalize();

    // Exact elbow world position
    this._vIKMidPos
      .copy(this._vIKUpperPos)
      .addScaledVector(this._vIKDirT, L1 * cosA)
      .addScaledVector(this._vIKBendDir, L1 * sinA);

    // Upper & lower bone unit directions (+Y local bone axis)
    this._vIKUpperDir.subVectors(this._vIKMidPos, this._vIKUpperPos).normalize();
    this._vIKLowerDir.copy(this._vIKUpperPos).addScaledVector(this._vIKDirT, d).sub(this._vIKMidPos);
    if (this._vIKLowerDir.lengthSq() < 1e-6) this._vIKLowerDir.copy(this._vIKDirT);
    else this._vIKLowerDir.normalize();

    // Upper arm twist-free orthonormal basis matching hero_spider.glb exact rest axes:
    //   +Y = along bone, ±X = elbow pole direction, +Z = X × Y (dorsal!)
    const xSign = armRig.elbowPoleXSign;
    this.orientBoneFromAxisAndPoleX(
      upper,
      parent,
      this._vIKUpperDir,
      this._vIKBendDir,
      xSign,
      forearmTwist * 0.35
    );

    // Lower arm (ForeArm) orthonormal basis
    this.orientBoneFromAxisAndPoleX(
      lower,
      upper,
      this._vIKLowerDir,
      this._vIKBendDir,
      xSign,
      forearmTwist * 0.65
    );
  }

  private orientBoneFromAxisAndPoleX(
    bone: THREE.Object3D,
    parent: THREE.Object3D,
    boneDirY: THREE.Vector3,
    bendPole: THREE.Vector3,
    poleXSign: number,
    twistY: number
  ): void {
    this._vIKBasisY.copy(boneDirY);
    this._vIKBasisX.copy(bendPole).addScaledVector(boneDirY, -bendPole.dot(boneDirY));
    if (this._vIKBasisX.lengthSq() < 1e-6) {
      this._vIKBasisX.set(0, 0, 1).addScaledVector(boneDirY, -boneDirY.z);
      if (this._vIKBasisX.lengthSq() < 1e-6) this._vIKBasisX.set(1, 0, 0);
    }
    this._vIKBasisX.normalize().multiplyScalar(poleXSign);
    this._vIKBasisZ.crossVectors(this._vIKBasisX, this._vIKBasisY).normalize();
    this._vIKBasisX.crossVectors(this._vIKBasisY, this._vIKBasisZ).normalize();

    this._m0.makeBasis(this._vIKBasisX, this._vIKBasisY, this._vIKBasisZ);
    this._qDesiredWorld.setFromRotationMatrix(this._m0);

    if (Math.abs(twistY) > 1e-4) {
      this._q0.setFromAxisAngle(LOCAL_Y, twistY);
      this._qDesiredWorld.multiply(this._q0);
    }

    parent.getWorldQuaternion(this._qParentWorld);
    this._qParentInv.copy(this._qParentWorld).invert();
    bone.quaternion.copy(this._qParentInv).multiply(this._qDesiredWorld);
    bone.updateMatrix();
    bone.updateMatrixWorld(false);
  }

  private applyFingerPose(
    fingers: FingerChainRig,
    blend: HandBlendState,
    gesture: HandGesture,
    elbowPoleXSign: number,
    dt: number
  ): void {
    const preset = GESTURE_PRESETS[gesture];
    const speed = gesture === 'thwip' ? 28.0 : 18.0;

    blend.thumbCurl = damp(blend.thumbCurl, preset.thumbCurl, speed, dt);
    blend.thumbAdduct = damp(blend.thumbAdduct, preset.thumbAdduct, speed, dt);
    blend.indexCurl = damp(blend.indexCurl, preset.indexCurl, speed, dt);
    blend.middleCurl = damp(blend.middleCurl, preset.middleCurl, speed, dt);
    blend.ringCurl = damp(blend.ringCurl, preset.ringCurl, speed, dt);
    blend.pinkyCurl = damp(blend.pinkyCurl, preset.pinkyCurl, speed, dt);
    blend.splay = damp(blend.splay, preset.splay, speed, dt);

    // Negative local X rotation curls fingers naturally into palm (-Z) on BOTH hands!
    // elbowPoleXSign flips Z splay sign so index & pinky always spread outward on both hands!
    const sp = blend.splay * elbowPoleXSign;
    this.poseSingleFinger(fingers.index, blend.indexCurl, sp * 1.1);
    this.poseSingleFinger(fingers.middle, blend.middleCurl, sp * 0.15);
    this.poseSingleFinger(fingers.ring, blend.ringCurl, -sp * 0.45);
    this.poseSingleFinger(fingers.pinky, blend.pinkyCurl, -sp * 1.25);

    // Thumb articulation (curl into palm + adduction across middle/ring)
    for (let i = 0; i < fingers.thumb.length; i++) {
      const jt = fingers.thumb[i];
      const curl = i === 0 ? -blend.thumbCurl * 0.72 : -blend.thumbCurl * 0.95;
      const adduct = i === 0 ? blend.thumbAdduct * fingers.thumbAdductSign : 0;
      this._e0.set(curl, 0, adduct, 'XYZ');
      this._q0.setFromEuler(this._e0);
      jt.bone.quaternion.copy(jt.restQuat).multiply(this._q0);
    }
  }

  private poseSingleFinger(joints: FingerJointState[], curl: number, splayZ: number): void {
    for (let i = 0; i < joints.length; i++) {
      const jt = joints[i];
      const frac = i === 0 ? 0.78 : i === 1 ? 1.05 : 0.76;
      this._e0.set(-curl * frac, 0, i === 0 ? splayZ : 0, 'XYZ');
      this._q0.setFromEuler(this._e0);
      jt.bone.quaternion.copy(jt.restQuat).multiply(this._q0);
    }
  }

  // ===========================================================================
  // LEGS, GROUND/WALL RAYCAST IK, FEET & TOES
  // ===========================================================================

  private updateLegsAndFeet(
    dt: number,
    time: number,
    state: HeroPhysicsState,
    world: SpatialWorldQuery,
    rig: HeroRig
  ): void {
    let leftWorldDirect = false;
    let rightWorldDirect = false;
    let leftFootPoint = 0; // + = toes pointed down (acrobat), - = dorsiflexed
    let rightFootPoint = 0;
    let leftToeBend = 0;
    let rightToeBend = 0;
    let alignLeftToSurface = false;
    let alignRightToSurface = false;

    this._vLKneePole.set(-0.18, 0.10, -0.98);
    this._vRKneePole.set(0.18, 0.10, -0.98);
    this._vLFootNormal.copy(WORLD_UP);
    this._vRFootNormal.copy(WORLD_UP);
    this._vLFootFwd.copy(this._vFwd);
    this._vRFootFwd.copy(this._vFwd);

    switch (state.state) {
      case 'swinging': {
        // Iconic asymmetric Spider-Man swing legs!
        // Downswing: sleek aerodynamic trail; Upswing pump: dramatic forward kick & high knee tuck!
        const upswing = smoothstep(-2.0, 14.0, state.velocity.y);
        const downswing = smoothstep(2.0, -16.0, state.velocity.y);
        const flipLead = state.lastSwingSide === 'left' ? 1 : -1;

        // Lead leg tucks high & kicks forward on upswing pump; trail leg sweeps back dynamically
        const leadY = lerp(-0.62, -0.26, upswing) - 0.10 * downswing;
        const leadZ = lerp(-0.16, -0.58, upswing) + 0.30 * downswing;
        const trailY = lerp(-0.78, -0.54, upswing) - 0.04 * downswing;
        const trailZ = lerp(0.24, -0.18, upswing) + 0.24 * downswing;

        if (flipLead > 0) {
          this._vLFootTarget.set(-0.16, leadY, leadZ);
          this._vRFootTarget.set(0.18, trailY, trailZ);
          this._vLKneePole.set(-0.36, 0.28 * upswing, -0.90);
          this._vRKneePole.set(0.26, 0.05, -0.96);
        } else {
          this._vLFootTarget.set(-0.18, trailY, trailZ);
          this._vRFootTarget.set(0.16, leadY, leadZ);
          this._vLKneePole.set(-0.26, 0.05, -0.96);
          this._vRKneePole.set(0.36, 0.28 * upswing, -0.90);
        }

        leftFootPoint = 0.52;
        rightFootPoint = 0.52;
        break;
      }

      case 'diving': {
        // Streamlined straight legs tucked tight together behind!
        const flutter = Math.sin(time * 20.0) * 0.02;
        this._vLFootTarget.set(-0.10, -0.84, 0.10 + flutter);
        this._vRFootTarget.set(0.10, -0.84, 0.10 - flutter);
        leftFootPoint = 0.68;
        rightFootPoint = 0.68;
        break;
      }

      case 'gliding': {
        // Aerodynamic stabilizer legs held sleekly back & slightly arched
        this._vLFootTarget.set(-0.11, -0.82, 0.14);
        this._vRFootTarget.set(0.11, -0.82, 0.14);
        leftFootPoint = 0.62;
        rightFootPoint = 0.62;
        break;
      }

      case 'airborne': {
        const spinMag = state.airSpinRate.length();
        const tuck = clamp(Math.max(smoothstep(0.6, 2.8, spinMag), this.wallVaultTuckEnv), 0, 1);
        const spread = smoothstep(-2.0, -14.0, state.velocity.y) * (1 - tuck);

        // Asymmetric heroic tuck during spins / rooftop vault flips -> skydiving spread-eagle on descent!
        this._vLFootTarget.set(
          lerp(-0.18 - 0.12 * spread, -0.16, tuck),
          lerp(-0.62 + 0.14 * spread, -0.30, tuck),
          lerp(-0.18 + 0.42 * spread, -0.28, tuck)
        );
        this._vRFootTarget.set(
          lerp(0.18 + 0.12 * spread, 0.16, tuck),
          lerp(-0.74 + 0.16 * spread, -0.36, tuck),
          lerp(0.14 + 0.34 * spread, -0.18, tuck)
        );
        this._vLKneePole.set(-0.34 - 0.14 * tuck, 0.18 + 0.10 * this.wallVaultTuckEnv, -0.90);
        this._vRKneePole.set(0.34 + 0.14 * tuck, 0.18 + 0.10 * this.wallVaultTuckEnv, -0.90);
        leftFootPoint = lerp(0.45, 0.68, this.wallVaultTuckEnv);
        rightFootPoint = lerp(0.45, 0.68, this.wallVaultTuckEnv);
        break;
      }

      case 'web-zipping':
      case 'point-launching': {
        const launchRise = state.state === 'point-launching' && state.velocity.y > 7.5;
        if (launchRise) {
          // Heroic vault: left knee driven high, right leg trailing straight!
          this._vLFootTarget.set(-0.15, -0.36, -0.26);
          this._vRFootTarget.set(0.13, -0.82, 0.14);
        } else {
          // Streamlined zip tuck
          this._vLFootTarget.set(-0.14, -0.58, 0.26);
          this._vRFootTarget.set(0.14, -0.68, 0.32);
        }
        leftFootPoint = 0.55;
        rightFootPoint = 0.55;
        break;
      }

      case 'wall-running': {
        // Exact facade-aligned world-space boot IK + dramatic high knee drive (up to 0.34m off glass!)
        // Eliminates ALL floating & clipping caused by body lean/banking pitch rotation!
        leftWorldDirect = true;
        rightWorldDirect = true;

        const p = this.stridePhase;
        const sL = Math.sin(p);
        const cL = Math.cos(p);
        const sR = -sL;
        const cR = -cL;

        const speedFactor = clamp(state.speed / 16.0, 0.55, 1.0);
        const reach = (state.wallRunVertical ? 0.44 : 0.42) * speedFactor;
        const liftPeak = (state.wallRunVertical ? 0.34 : 0.30) * speedFactor;

        const swingL = Math.max(0, cL);
        const swingR = Math.max(0, cR);
        const liftL = Math.pow(swingL, 0.85) * liftPeak;
        const liftR = Math.pow(swingR, 0.85) * liftPeak;

        const fwdOffL = sL * reach;
        const fwdOffR = sR * reach;
        const sideOffL = -0.115;
        const sideOffR = 0.115;

        this.computeWallFoot(world, sideOffL, fwdOffL, liftL, this._vLFootTarget, this._vLFootNormal);
        this.computeWallFoot(world, sideOffR, fwdOffR, liftR, this._vRFootTarget, this._vRFootNormal);

        // Tight athletic knee poles (-0.22 / +0.22) so knees drive cleanly forward without splaying sideways!
        this._vLKneePole.set(-0.22, 0.14 + 0.16 * swingL, -0.96);
        this._vRKneePole.set(0.22, 0.14 + 0.16 * swingR, -0.96);

        // Strict facade sole alignment on stance phase, crisp toe push-off & forefoot strike prep on swing phase
        alignLeftToSurface = liftL < 0.045;
        alignRightToSurface = liftR < 0.045;
        leftFootPoint = liftL >= 0.045 ? clamp(cL * 0.22 - sL * 0.34, -0.28, 0.48) : 0;
        rightFootPoint = liftR >= 0.045 ? clamp(cR * 0.22 - sR * 0.34, -0.28, 0.48) : 0;
        leftToeBend = Math.max(0, -sL) * (liftL < 0.08 ? 0.58 : 0.22);
        rightToeBend = Math.max(0, -sR) * (liftR < 0.08 ? 0.58 : 0.22);

        this._vLFootFwd.copy(this._vWallRunDir);
        this._vRFootFwd.copy(this._vWallRunDir);
        break;
      }

      case 'wall-crawling': {
        // Contralateral 4-limb arachnid climb: left foot moves opposite left hand!
        const p = this.wallCrawlPhase;
        const moveAmt = smoothstep(0.15, 1.2, state.speed);
        const liftL = Math.max(0, Math.sin(p + Math.PI)) * 0.14 * moveAmt;
        const liftR = Math.max(0, Math.sin(p)) * 0.14 * moveAmt;
        const stepL = Math.cos(p + Math.PI) * 0.22 * moveAmt;
        const stepR = Math.cos(p) * 0.22 * moveAmt;

        this._vLFootTarget.set(-0.32, -0.44 + stepL, -0.24 + liftL);
        this._vRFootTarget.set(0.32, -0.44 + stepR, -0.24 + liftR);
        this._vLKneePole.set(-0.78, 0.28, 0.56);
        this._vRKneePole.set(0.78, 0.28, 0.56);
        leftFootPoint = 0.25;
        rightFootPoint = 0.25;
        break;
      }

      case 'perching': {
        // Iconic crouched Spider-Man rooftop gargoyle perch: deep knee bend, wide coiled stance!
        leftWorldDirect = true;
        rightWorldDirect = true;
        this.computeGroundedFoot(state, world, -0.24, 0.17, 0, this._vLFootTarget, this._vLFootNormal);
        this.computeGroundedFoot(state, world, 0.23, -0.10, 0, this._vRFootTarget, this._vRFootNormal);
        this._vLKneePole.set(-0.62, 0.28, -0.73);
        this._vRKneePole.set(0.58, 0.24, -0.78);
        alignLeftToSurface = true;
        alignRightToSurface = true;
        leftToeBend = 0.34;
        rightToeBend = 0.52;
        break;
      }

      case 'landing-roll': {
        const t = state.stateTime;
        if (this.landingIsRoll) {
          // Knees tucked tightly into compact ball during forward shoulder tuck-roll!
          const env = Math.sin(clamp(t / 0.56, 0, 1) * Math.PI);
          this._vLFootTarget.set(-0.15, lerp(-0.82, -0.34, env), lerp(0, 0.24, env));
          this._vRFootTarget.set(0.15, lerp(-0.82, -0.34, env), lerp(0, 0.24, env));
          this._vLKneePole.set(-0.28, 0.24, -0.92);
          this._vRKneePole.set(0.28, 0.24, -0.92);
          leftFootPoint = 0.48 * env;
          rightFootPoint = 0.48 * env;
        } else {
          // ICONIC 3-POINT SUPERHERO CROUCH LANDING:
          // Left knee bent deeply forward (foot planted ahead), right leg extended back/outward!
          leftWorldDirect = true;
          rightWorldDirect = true;
          const hold = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.55, 0.92, t));
          this.computeGroundedFoot(
            state,
            world,
            lerp(-0.12, -0.22, hold),
            lerp(0.0, 0.36, hold),
            0,
            this._vLFootTarget,
            this._vLFootNormal
          );
          this.computeGroundedFoot(
            state,
            world,
            lerp(0.12, 0.34, hold),
            lerp(0.0, -0.44, hold),
            0,
            this._vRFootTarget,
            this._vRFootNormal
          );
          this._vLKneePole.set(-0.36, 0.22, -0.90);
          this._vRKneePole.set(0.42, 0.08, -0.90);
          alignLeftToSurface = true;
          alignRightToSurface = true;
          leftToeBend = 0.10;
          rightToeBend = 0.52 * hold;
        }
        break;
      }

      case 'grounded':
      default: {
        // Velocity-driven athletic sprint stride with raycasted ground IK (ZERO foot sliding!)
        leftWorldDirect = true;
        rightWorldDirect = true;

        const horizSpeed = this._vHorizVel.length();
        const moveBlend = smoothstep(0.25, 1.8, horizSpeed);
        const sprintAmt = clamp(horizSpeed / 14.0, 0, 1);
        const charge = clamp(state.chargeJump, 0, 1);

        const p = this.stridePhase;
        const sinL = Math.sin(p);
        const cosL = Math.cos(p);
        const sinR = -sinL;
        const cosR = -cosL;

        // Stride reach matches speed -> foot moves backward relative to hips at exact ground velocity!
        const reach = (0.34 + 0.30 * sprintAmt) * moveBlend;
        const liftH = (0.14 + 0.20 * sprintAmt) * moveBlend;

        const liftL = Math.max(0, cosL) * liftH;
        const liftR = Math.max(0, cosR) * liftH;

        const fwdOffL = lerp(0.05 * (1 - moveBlend) + 0.08 * charge, sinL * reach, moveBlend);
        const fwdOffR = lerp(-0.05 * (1 - moveBlend) - 0.08 * charge, sinR * reach, moveBlend);
        const sideOffL = -0.125 - 0.065 * charge;
        const sideOffR = 0.125 + 0.065 * charge;

        this.computeGroundedFoot(state, world, sideOffL, fwdOffL, liftL, this._vLFootTarget, this._vLFootNormal);
        this.computeGroundedFoot(state, world, sideOffR, fwdOffR, liftR, this._vRFootTarget, this._vRFootNormal);

        this._vLKneePole.set(-0.18 - 0.24 * charge, 0.12, -0.97);
        this._vRKneePole.set(0.18 + 0.24 * charge, 0.12, -0.97);

        alignLeftToSurface = liftL < 0.045;
        alignRightToSurface = liftR < 0.045;
        leftFootPoint = liftL > 0.045 ? clamp(cosL * 0.35 - sinL * 0.20, -0.30, 0.42) : 0;
        rightFootPoint = liftR > 0.045 ? clamp(cosR * 0.35 - sinR * 0.20, -0.30, 0.42) : 0;
        leftToeBend = moveBlend * Math.max(0, -sinL) * 0.48 + charge * 0.24;
        rightToeBend = moveBlend * Math.max(0, -sinR) * 0.48 + charge * 0.24;
        break;
      }
    }

    // Transform bodyPivot-local foot targets & knee poles to world space
    if (!leftWorldDirect) {
      this._vLFootTarget.applyMatrix4(this.bodyPivot.matrixWorld);
    }
    if (!rightWorldDirect) {
      this._vRFootTarget.applyMatrix4(this.bodyPivot.matrixWorld);
    }
    this._vLKneePole.transformDirection(this.bodyPivot.matrixWorld);
    this._vRKneePole.transformDirection(this.bodyPivot.matrixWorld);

    // Expressive combat leg & foot IK overrides (flying kick extension, acrobatic dodge tuck-roll)
    let hasCombatLeg = false;
    if (this.combatPoseType !== null && this.combatBlend > 1e-4) {
      const cKind = this.combatPoseType;
      const cw = this.combatBlend;
      const cu = this.combatProgress;

      if (cKind === 'kick') {
        hasCombatLeg = true;
        // Right leg: explosive athletic flying kick extension!
        this._vCombatTarget.set(0.06, 0.12, -0.84).applyMatrix4(this.bodyPivot.matrixWorld);
        if (this.combatHasTarget) {
          this._vCombatFwd.copy(LOCAL_FWD).transformDirection(this.bodyPivot.matrixWorld);
          this._vCombatShoulder.setFromMatrixPosition(rig.rightLeg.upLeg.matrixWorld);
          this._vCombatAimDir.subVectors(this.combatTargetWorld, this._vCombatShoulder);
          const aimLenSq = this._vCombatAimDir.lengthSq();
          if (aimLenSq > 0.04) {
            this._vCombatAimDir.divideScalar(Math.sqrt(aimLenSq));
            const fwdAlign = this._vCombatAimDir.dot(this._vCombatFwd);
            if (fwdAlign > 0.55) {
              const aimWeight = smoothstep(0.55, 0.90, fwdAlign) * 0.45;
              const kickReach = (rig.rightLeg.upperLen + rig.rightLeg.lowerLen) * 0.96;
              this._vCombatPole
                .copy(this._vCombatShoulder)
                .addScaledVector(this._vCombatAimDir, kickReach);
              this._vCombatTarget.lerp(this._vCombatPole, aimWeight);
            }
          }
        }
        this._vCombatPole.set(0.36, 0.48, -0.80).transformDirection(this.bodyPivot.matrixWorld);
        this._vRFootTarget.lerp(this._vCombatTarget, cw);
        this._vRKneePole.lerp(this._vCombatPole, cw);
        if (cw > 0.2) alignRightToSurface = false;
        rightFootPoint = lerp(rightFootPoint, 0.72, cw);

        // Left leg: tucked beneath hips in air or agile pivot coil on ground
        if (!state.grounded) {
          this._vCombatTarget.set(-0.18, -0.44, 0.16).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(-0.34, 0.18, -0.92).transformDirection(this.bodyPivot.matrixWorld);
          this._vLFootTarget.lerp(this._vCombatTarget, cw);
          this._vLKneePole.lerp(this._vCombatPole, cw);
          if (cw > 0.2) alignLeftToSurface = false;
          leftFootPoint = lerp(leftFootPoint, 0.56, cw);
        } else {
          this._vCombatTarget.set(-0.18, -0.76, 0.10).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vLFootTarget.lerp(this._vCombatTarget, cw * 0.45);
        }
      } else if (cKind === 'dodge') {
        hasCombatLeg = true;
        const tuckEnv = smoothstep(0.0, 0.22, cu) * (1.0 - smoothstep(0.70, 1.0, cu));
        if (this.visibilityMode !== 'first-person' || !state.grounded) {
          this._vCombatTarget.set(-0.16, -0.34, 0.22).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(-0.30, 0.26, -0.90).transformDirection(this.bodyPivot.matrixWorld);
          this._vLFootTarget.lerp(this._vCombatTarget, tuckEnv);
          this._vLKneePole.lerp(this._vCombatPole, tuckEnv);

          this._vCombatTarget.set(0.16, -0.34, 0.22).applyMatrix4(this.bodyPivot.matrixWorld);
          this._vCombatPole.set(0.30, 0.26, -0.90).transformDirection(this.bodyPivot.matrixWorld);
          this._vRFootTarget.lerp(this._vCombatTarget, tuckEnv);
          this._vRKneePole.lerp(this._vCombatPole, tuckEnv);

          if (tuckEnv > 0.22) {
            alignLeftToSurface = false;
            alignRightToSurface = false;
          }
          leftFootPoint = lerp(leftFootPoint, 0.55, tuckEnv);
          rightFootPoint = lerp(rightFootPoint, 0.55, tuckEnv);
        }
      } else if (!state.grounded && (cKind === 'punch-left' || cKind === 'punch-right')) {
        // Dynamic airborne combat knee tuck during mid-air strikes
        this._vCombatTarget.set(-0.18, -0.52, -0.22).applyMatrix4(this.bodyPivot.matrixWorld);
        this._vLFootTarget.lerp(this._vCombatTarget, cw * 0.65);
        this._vCombatTarget.set(0.18, -0.68, 0.20).applyMatrix4(this.bodyPivot.matrixWorld);
        this._vRFootTarget.lerp(this._vCombatTarget, cw * 0.65);
      }
    }

    // Smooth targets in root-relative space (zero high-speed lag!)
    this._vLFootTarget.sub(this.root.position);
    this._vRFootTarget.sub(this.root.position);

    const legStiff =
      hasCombatLeg || state.grounded || state.state === 'wall-running' ? 360 : 210;
    const legDamp =
      hasCombatLeg || state.grounded || state.state === 'wall-running' ? 34 : 24;

    this.leftFootTargetSpring.update(this._vLFootTarget, legStiff, legDamp, dt);
    this.rightFootTargetSpring.update(this._vRFootTarget, legStiff, legDamp, dt);
    this.leftKneePoleSpring.update(this._vLKneePole, 170, 22, dt);
    this.rightKneePoleSpring.update(this._vRKneePole, 170, 22, dt);

    this._v0.copy(this.leftFootTargetSpring.value).add(this.root.position);
    this._v1.copy(this.rightFootTargetSpring.value).add(this.root.position);

    // Solve exact analytical 2-bone Leg IK + Foot/Toe orientation
    this.solveTwoBoneLegIK(
      rig.leftLeg,
      this._v0,
      this.leftKneePoleSpring.value,
      alignLeftToSurface,
      this._vLFootNormal,
      this._vLFootFwd,
      leftFootPoint,
      leftToeBend
    );
    this.solveTwoBoneLegIK(
      rig.rightLeg,
      this._v1,
      this.rightKneePoleSpring.value,
      alignRightToSurface,
      this._vRFootNormal,
      this._vRFootFwd,
      rightFootPoint,
      rightToeBend
    );
  }

  private computeWallFoot(
    world: SpatialWorldQuery,
    sideOffset: number,
    fwdOffset: number,
    liftHeight: number,
    outPos: THREE.Vector3,
    outNormal: THREE.Vector3
  ): void {
    const wallN = this._vWallNormal;
    // Exact base point on smoothed facade contact plane (zero floating / zero clipping!)
    this._v2
      .copy(this._vWallContactOrigin)
      .addScaledVector(this._vWallSideRight, sideOffset)
      .addScaledVector(this._vWallRunDir, fwdOffset);

    // Individual facade micro-probe conforms each boot cleanly to curved/chamfered/stepped towers
    const probeBackoff = 0.50;
    this._vRayOrigin.copy(this._v2).addScaledVector(wallN, probeBackoff);
    this._vRayDir.copy(wallN).negate();
    const hit = world.raycastWorld(this._vRayOrigin, this._vRayDir, 0.95);

    if (
      hit &&
      hit.distance >= probeBackoff - 0.18 &&
      hit.distance <= probeBackoff + 0.08 &&
      hit.normal.dot(wallN) > 0.72
    ) {
      outNormal.copy(hit.normal).lerp(wallN, 0.35);
      if (outNormal.lengthSq() > 1e-5) outNormal.normalize();
      else outNormal.copy(wallN);
      outPos.copy(hit.point).addScaledVector(outNormal, FOOT_SOLE_HEIGHT + liftHeight);
    } else {
      outNormal.copy(wallN);
      outPos.copy(this._v2).addScaledVector(wallN, FOOT_SOLE_HEIGHT + liftHeight);
    }
  }

  private computeGroundedFoot(
    state: HeroPhysicsState,
    world: SpatialWorldQuery,
    sideOffset: number,
    fwdOffset: number,
    liftHeight: number,
    outPos: THREE.Vector3,
    outNormal: THREE.Vector3
  ): void {
    const fx = state.position.x + this._vRight.x * sideOffset + this._vFwd.x * fwdOffset;
    const fz = state.position.z + this._vRight.z * sideOffset + this._vFwd.z * fwdOffset;

    this._vRayOrigin.set(fx, state.position.y + 0.85, fz);
    this._vRayDir.copy(WORLD_DOWN);
    const hit = world.raycastWorld(this._vRayOrigin, this._vRayDir, 1.55);

    let groundY = state.position.y;
    if (hit && Math.abs(hit.point.y - state.position.y) < 0.65) {
      groundY = hit.point.y;
      outNormal.copy(hit.normal);
      if (outNormal.y < 0.5) outNormal.copy(WORLD_UP);
    } else {
      const terrainH = world.getGroundHeight(fx, fz);
      if (Math.abs(terrainH - state.position.y) < 0.55) {
        groundY = terrainH;
      }
      outNormal.copy(state.groundNormal.y > 0.5 ? state.groundNormal : WORLD_UP);
    }

    outPos.set(fx, groundY + FOOT_SOLE_HEIGHT + liftHeight, fz);
  }

  private sampleGroundY(x: number, z: number, refY: number, world: SpatialWorldQuery): number {
    this._vRayOrigin.set(x, refY + 0.9, z);
    this._vRayDir.copy(WORLD_DOWN);
    const hit = world.raycastWorld(this._vRayOrigin, this._vRayDir, 1.6);
    if (hit && Math.abs(hit.point.y - refY) < 0.65) return hit.point.y;
    const h = world.getGroundHeight(x, z);
    return Math.abs(h - refY) < 0.55 ? h : refY;
  }

  private solveTwoBoneLegIK(
    legRig: LegChainRig,
    targetWorld: THREE.Vector3,
    kneePoleWorld: THREE.Vector3,
    alignToSurface: boolean,
    surfNormal: THREE.Vector3,
    surfFwd: THREE.Vector3,
    footPointAngle: number,
    toeBend: number
  ): void {
    const upper = legRig.upLeg;
    const lower = legRig.leg;
    const foot = legRig.foot;
    const parent = upper.parent;
    if (!parent) return;

    const L1 = legRig.upperLen;
    const L2 = legRig.lowerLen;

    this._vIKUpperPos.copy(upper.position).applyMatrix4(parent.matrixWorld);
    this._vIKToTarget.subVectors(targetWorld, this._vIKUpperPos);
    const rawDist = this._vIKToTarget.length();
    if (rawDist < 1e-5) return;

    this._vIKDirT.copy(this._vIKToTarget).divideScalar(rawDist);
    const d = softClampDistance(rawDist, Math.abs(L1 - L2) + 0.04, (L1 + L2) * 0.996);

    const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // Project knee pole orthogonal to hip->ankle axis
    const poleDot = kneePoleWorld.dot(this._vIKDirT);
    this._vIKBendDir.copy(kneePoleWorld).addScaledVector(this._vIKDirT, -poleDot);
    if (this._vIKBendDir.lengthSq() < 1e-6) {
      this._vIKBendDir.copy(this._vFwd).addScaledVector(this._vIKDirT, -this._vFwd.dot(this._vIKDirT));
      if (this._vIKBendDir.lengthSq() < 1e-6) this._vIKBendDir.set(0, 0, -1);
    }
    this._vIKBendDir.normalize();

    // Exact knee world position
    this._vIKMidPos
      .copy(this._vIKUpperPos)
      .addScaledVector(this._vIKDirT, L1 * cosA)
      .addScaledVector(this._vIKBendDir, L1 * sinA);

    this._vIKUpperDir.subVectors(this._vIKMidPos, this._vIKUpperPos).normalize();
    this._vIKLowerDir.copy(this._vIKUpperPos).addScaledVector(this._vIKDirT, d).sub(this._vIKMidPos);
    if (this._vIKLowerDir.lengthSq() < 1e-6) this._vIKLowerDir.copy(this._vIKDirT);
    else this._vIKLowerDir.normalize();

    // Leg orthonormal basis matching hero_spider.glb rest axes:
    //   +Y = down along thigh/shin, +Z = kneecap forward (bendDir), +X = Y × Z
    this.orientBoneFromAxisAndPoleZ(upper, parent, this._vIKUpperDir, this._vIKBendDir);
    this.orientBoneFromAxisAndPoleZ(lower, upper, this._vIKLowerDir, this._vIKBendDir);

    // Boot / Foot orientation: align sole flush to surface when planted, or point acrobatically in air!
    if (alignToSurface) {
      this._vIKBasisY.copy(surfNormal).negate().normalize();
      this._vIKBasisZ.copy(surfFwd).addScaledVector(this._vIKBasisY, -surfFwd.dot(this._vIKBasisY));
      if (this._vIKBasisZ.lengthSq() < 1e-6) {
        this._vIKBasisZ.copy(this._vIKBendDir).addScaledVector(this._vIKBasisY, -this._vIKBendDir.dot(this._vIKBasisY));
      }
      this._vIKBasisZ.normalize();
      this._vIKBasisX.crossVectors(this._vIKBasisY, this._vIKBasisZ).normalize();
      this._vIKBasisZ.crossVectors(this._vIKBasisX, this._vIKBasisY).normalize();

      this._m0.makeBasis(this._vIKBasisX, this._vIKBasisY, this._vIKBasisZ);
      this._qDesiredWorld.setFromRotationMatrix(this._m0).multiply(legRig.footRestQuat);

      lower.getWorldQuaternion(this._qParentWorld);
      this._qParentInv.copy(this._qParentWorld).invert();
      foot.quaternion.copy(this._qParentInv).multiply(this._qDesiredWorld);
    } else {
      // Negative X rotation points toes downward gracefully (plantarflexion)
      this._q0.setFromAxisAngle(LOCAL_X, -footPointAngle);
      foot.quaternion.copy(legRig.footRestQuat).multiply(this._q0);
    }
    foot.updateMatrix();
    foot.updateMatrixWorld(false);

    // Toe hinge push-off bend
    if (legRig.toeBase) {
      this._q0.setFromAxisAngle(LOCAL_X, toeBend);
      legRig.toeBase.quaternion.copy(legRig.toeRestQuat).multiply(this._q0);
      legRig.toeBase.updateMatrix();
      legRig.toeBase.updateMatrixWorld(false);
    }
  }

  private orientBoneFromAxisAndPoleZ(
    bone: THREE.Object3D,
    parent: THREE.Object3D,
    boneDirY: THREE.Vector3,
    kneePoleZ: THREE.Vector3
  ): void {
    this._vIKBasisY.copy(boneDirY);
    this._vIKBasisZ.copy(kneePoleZ).addScaledVector(boneDirY, -kneePoleZ.dot(boneDirY));
    if (this._vIKBasisZ.lengthSq() < 1e-6) {
      this._vIKBasisZ.set(0, 0, -1).addScaledVector(boneDirY, boneDirY.z);
      if (this._vIKBasisZ.lengthSq() < 1e-6) this._vIKBasisZ.set(1, 0, 0);
    }
    this._vIKBasisZ.normalize();
    this._vIKBasisX.crossVectors(this._vIKBasisY, this._vIKBasisZ).normalize();
    this._vIKBasisZ.crossVectors(this._vIKBasisX, this._vIKBasisY).normalize();

    this._m0.makeBasis(this._vIKBasisX, this._vIKBasisY, this._vIKBasisZ);
    this._qDesiredWorld.setFromRotationMatrix(this._m0);

    parent.getWorldQuaternion(this._qParentWorld);
    this._qParentInv.copy(this._qParentWorld).invert();
    bone.quaternion.copy(this._qParentInv).multiply(this._qDesiredWorld);
    bone.updateMatrix();
    bone.updateMatrixWorld(false);
  }

  // ===========================================================================
  // EXPRESSIVE HEAD LOOK-AT (SpringQuat) & MECHANICAL SHUTTERED EYE LENSES
  // ===========================================================================

  private updateHeadAndEyes(dt: number, time: number, state: HeroPhysicsState, rig: HeroRig): void {
    // 1. Choose highest-priority dynamic world gaze direction
    const headWorldPos = this._v0.setFromMatrixPosition(rig.head.matrixWorld);
    const activeWeb = state.leftWeb.active ? state.leftWeb : state.rightWeb.active ? state.rightWeb : null;

    if (activeWeb && activeWeb.shootProgress < 0.72) {
      // Quick focused glance right toward freshly fired web anchor!
      this._vLookDir.subVectors(activeWeb.anchor, headWorldPos);
    } else if (state.pointTarget.valid && (state.state === 'perching' || state.state === 'airborne' || state.state === 'swinging')) {
      // Blend gaze between velocity/camera and locked point-launch perch target
      this._v1.subVectors(state.pointTarget.position, headWorldPos).normalize();
      this._v2.copy(state.speed > 5 ? state.velocity : state.cameraForward).normalize();
      this._vLookDir.lerpVectors(this._v2, this._v1, 0.55);
    } else if (state.state === 'landing-roll' && !this.landingIsRoll && state.stateTime < 0.22) {
      // Dramatic superhero 3-point landing: head ducks momentarily on impact then rises heroically!
      this._vLookDir.copy(this._vFwd).addScaledVector(WORLD_DOWN, 0.65);
    } else if (state.state === 'diving' || state.state === 'gliding' || state.state === 'swinging') {
      // Look smoothly along 3D trajectory blended slightly toward camera forward
      this._v1.copy(state.velocity);
      if (this._v1.lengthSq() > 1.0) this._v1.normalize();
      else this._v1.copy(this._vFwd);
      this._v2.copy(state.cameraForward);
      if (this._v2.lengthSq() > 0.01) this._v2.normalize();
      else this._v2.copy(this._v1);
      this._vLookDir.lerpVectors(this._v1, this._v2, 0.35);
    } else if (state.state === 'wall-running') {
      // Hero gazes boldly up/ahead along the facade run trajectory blended smoothly with camera direction!
      this._v1.copy(this._vWallRunDir).addScaledVector(this._vWallNormal, 0.16);
      if (this._v1.lengthSq() > 1e-5) this._v1.normalize();
      else this._v1.copy(this._vWallRunDir);
      if (state.cameraForward.lengthSq() > 0.01) {
        this._v2.copy(state.cameraForward).normalize();
        this._vLookDir.lerpVectors(this._v1, this._v2, state.wallRunVertical ? 0.28 : 0.42);
      } else {
        this._vLookDir.copy(this._v1);
      }
    } else if (state.state === 'perching') {
      // Iconic vigilant skyline survey: head lifted looking across Manhattan with gentle panoramic scan
      const horizCamLen = Math.hypot(state.cameraForward.x, state.cameraForward.z);
      if (horizCamLen > 0.15) {
        this._vLookDir.set(
          state.cameraForward.x / horizCamLen,
          clamp(state.cameraForward.y, -0.06, 0.16),
          state.cameraForward.z / horizCamLen
        );
      } else {
        this._vLookDir.copy(this._vFwd);
      }
      this._vLookDir.normalize();

      const scanYaw = Math.sin(time * 0.52) * 0.30 + Math.sin(time * 0.21) * 0.12;
      this._q0.setFromAxisAngle(WORLD_UP, scanYaw);
      this._vLookDir.applyQuaternion(this._q0);
      this._vLookDir.y = clamp(this._vLookDir.y + 0.06 + Math.sin(time * 0.37) * 0.04, -0.10, 0.28);
    } else if (state.cameraForward.lengthSq() > 0.01) {
      this._vLookDir.copy(state.cameraForward);
    } else {
      this._vLookDir.copy(this._vFwd);
    }

    if (this._vLookDir.lengthSq() < 1e-6) {
      this._vLookDir.copy(this._vFwd);
    } else {
      this._vLookDir.normalize();
    }

    // Lock focused combat gaze toward target during active strike / web-shot
    if (
      this.combatPoseType !== null &&
      this.combatPoseType !== 'dodge' &&
      this.combatHasTarget &&
      this.combatBlend > 0.04
    ) {
      this._vCombatAimDir.subVectors(this.combatTargetWorld, headWorldPos);
      if (this._vCombatAimDir.lengthSq() > 0.04) {
        this._vCombatAimDir.normalize();
        this._vLookDir.lerp(this._vCombatAimDir, this.combatBlend * 0.78).normalize();
      }
    }

    // 2. Transform desired gaze into Spine2 local space (where GLB +Z = face forward, +Y = up, +X = hero left)
    rig.spine2.getWorldQuaternion(this._qParentWorld);
    this._qParentInv.copy(this._qParentWorld).invert();
    this._vLookLocal.copy(this._vLookDir).applyQuaternion(this._qParentInv).normalize();

    // Compute clamped anatomical yaw & pitch relative to Spine2 (+Z is neutral forward!)
    // +rotY turns +Z toward +X (hero left); +rotX pitches +Z DOWN toward -Y (so pitch = -asin(y))
    let rawYaw = Math.atan2(this._vLookLocal.x, Math.max(this._vLookLocal.z, -0.25));
    let rawPitch = -Math.asin(clamp(this._vLookLocal.y, -0.98, 0.98));

    // If looking almost straight behind, softly turn back toward neutral instead of snapping
    if (this._vLookLocal.z < -0.35) {
      rawYaw *= 0.25;
      rawPitch *= 0.35;
    }

    // Extra head lift during gliding/diving/perching so eyes look cleanly forward across the skyline
    if (state.state === 'diving') rawPitch -= 0.42;
    else if (state.state === 'gliding') rawPitch -= 0.36;
    else if (state.state === 'perching') rawPitch -= 0.28;

    const clampedYaw = clamp(rawYaw, -1.12, 1.12);
    const minPitch = state.state === 'perching' ? -1.08 : -0.78;
    const clampedPitch = clamp(rawPitch, minPitch, 0.68);
    const subtleHeadRoll = -clampedYaw * 0.14;

    this._e0.set(clampedPitch, clampedYaw, subtleHeadRoll, 'YXZ');
    this._qHeadTarget.setFromEuler(this._e0);

    // Smoothly track via SpringQuat!
    this.headLookSpring.update(this._qHeadTarget, 155, 21, dt);

    // Split naturally: 35% on Neck, 65% on Head (natural cervical biomechanics)
    this._q0.copy(QUAT_IDENTITY).slerp(this.headLookSpring.value, 0.35);
    this._q1.copy(QUAT_IDENTITY).slerp(this.headLookSpring.value, 0.65);

    rig.neck.quaternion.copy(rig.neckRestQuat).multiply(this._q0);
    rig.head.quaternion.copy(rig.headRestQuat).multiply(this._q1);

    // 3. Expressive Mechanical Shuttered Eye Lenses (LeftEyeLens & RightEyeLens)
    let baseSquint = 0.0;
    let asymSquint = 0.0;

    if (state.state === 'diving') {
      baseSquint = 0.58 + 0.22 * clamp(state.diveEnergy, 0, 1);
    } else if (state.speed > 34) {
      baseSquint = 0.25 + 0.35 * clamp((state.speed - 34) / 30, 0, 1);
    } else if (state.leftWeb.active && state.leftWeb.shootProgress < 0.7) {
      baseSquint = 0.44;
    } else if (state.rightWeb.active && state.rightWeb.shootProgress < 0.7) {
      baseSquint = 0.44;
    } else if (state.pointTarget.valid) {
      // Iconic expressive Spider-Man asymmetrical focus squint when locking a point-launch perch!
      baseSquint = 0.28;
      asymSquint = 0.18;
    } else if (state.state === 'airborne' && state.gForce < 0.25 && state.altitudeAGL > 45) {
      // Slight heroic wide-eyed apex exhilaration
      baseSquint = -0.14;
    } else if (state.state === 'wall-running') {
      // Determined heroic athletic focus squint while sprinting up / carving across skyscraper glass
      baseSquint = 0.20 + 0.16 * clamp(state.speed / 20, 0, 1);
      asymSquint = this.wallCornerWhipSmooth * 0.14 * (this.wallRunLeanSmooth < 0 ? -1 : 1);
    } else if (state.state === 'perching') {
      // Vigilant Spider-Man skyline survey: subtle expressive asymmetric mechanical lens focus
      baseSquint = 0.12 + 0.05 * Math.sin(time * 0.9);
      asymSquint = 0.09 * Math.sin(time * 0.52);
    } else {
      // Subtle living micro-expression pulse while idle
      baseSquint = 0.04 + 0.03 * Math.sin(time * 1.3);
    }

    // Fierce focused shuttered eye lens squint during active combat strikes & web-shots
    if (this.combatPoseType !== null && this.combatBlend > 0.01) {
      baseSquint = Math.max(baseSquint, 0.42 * this.combatBlend);
      if (this.combatPoseType === 'web-shot-left') {
        asymSquint -= 0.16 * this.combatBlend;
      } else if (this.combatPoseType === 'web-shot-right') {
        asymSquint += 0.16 * this.combatBlend;
      }
    }

    const lSq = this.leftEyeSquintSpring.update(clamp(baseSquint + asymSquint * 0.5, -0.18, 0.85), 240, 26, dt);
    const rSq = this.rightEyeSquintSpring.update(clamp(baseSquint - asymSquint * 0.5, -0.18, 0.85), 240, 26, dt);

    if (rig.leftEye) {
      rig.leftEye.scale.set(1.0 + lSq * 0.05, 1.0 - lSq * 0.46, 1.0);
      this._q0.setFromAxisAngle(LOCAL_Z, lSq * 0.08 * rig.leftEyeSquintRollSign);
      rig.leftEye.quaternion.copy(rig.leftEyeRestQuat).multiply(this._q0);
    }
    if (rig.rightEye) {
      rig.rightEye.scale.set(1.0 + rSq * 0.05, 1.0 - rSq * 0.46, 1.0);
      this._q0.setFromAxisAngle(LOCAL_Z, rSq * 0.08 * rig.rightEyeSquintRollSign);
      rig.rightEye.quaternion.copy(rig.rightEyeRestQuat).multiply(this._q0);
    }
  }

  // ===========================================================================
  // TRUE UNSCALED WORLD TRANSFORM CACHING & CAMERA VISIBILITY MASKING
  // ===========================================================================

  private restoreFullBoneScales(rig: HeroRig): void {
    rig.neck.scale.set(1, 1, 1);
    rig.head.scale.set(1, 1, 1);
    rig.head.position.copy(rig.headRestPos);
    if (rig.leftArm.shoulder) rig.leftArm.shoulder.scale.set(1, 1, 1);
    if (rig.rightArm.shoulder) rig.rightArm.shoulder.scale.set(1, 1, 1);
    rig.leftArm.arm.scale.set(1, 1, 1);
    rig.leftArm.arm.position.copy(rig.leftArm.armRestPos);
    rig.rightArm.arm.scale.set(1, 1, 1);
    rig.rightArm.arm.position.copy(rig.rightArm.armRestPos);
    if (rig.leftEye) rig.leftEye.visible = true;
    if (rig.rightEye) rig.rightEye.visible = true;
  }

  private hideShoulderKeepArm(armRig: ArmChainRig): void {
    if (armRig.shoulder) {
      // Collapse clavicle/shoulder mesh cleanly out of near-plane while compensating child Arm
      // scale & local offset so animated forearms, wrist web-shooters & hands stay full 1.0 scale!
      armRig.shoulder.scale.setScalar(HIDDEN_BONE_SCALE);
      armRig.arm.scale.setScalar(INV_HIDDEN_BONE_SCALE);
      armRig.arm.position.copy(armRig.armRestPos).multiplyScalar(INV_HIDDEN_BONE_SCALE);
    } else {
      armRig.arm.scale.set(1, 1, 1);
      armRig.arm.position.copy(armRig.armRestPos);
    }
  }

  private cacheTrueWorldTransforms(rig: HeroRig): void {
    // Exact world positions of left & right wrist web-shooter spinneret nozzles
    this.cachedLeftHandWorld.copy(this._nozzleLocal).applyMatrix4(rig.leftArm.hand.matrixWorld);
    this.cachedRightHandWorld.copy(this._nozzleLocal).applyMatrix4(rig.rightArm.hand.matrixWorld);

    // Exact world eye-bridge position & Three.js camera-ready (-Z forward!) head orientation
    this.cachedHeadPosWorld.copy(this._eyeBridgeLocal).applyMatrix4(rig.head.matrixWorld);
    rig.head.getWorldQuaternion(this.cachedHeadQuatWorld);
    // GLB Head local +Z is face forward -> multiply by RotY(PI) so camera local -Z looks straight forward!
    this.cachedHeadQuatWorld.multiply(QUAT_Y180).normalize();
  }

  private applyVisibilityMask(): void {
    // In 'vr' mode (live WebXR & Desktop VR Simulator), WebXRSystem renders dedicated sculpted
    // 6DoF VR hero forearms, hands & wrist web-shooters — hide the entire 3rd-person hero root
    // cleanly so torso/shoulder meshes can NEVER protrude into the VR view!
    if (this.visibilityMode === 'vr') {
      this.root.visible = false;
      return;
    }

    this.root.visible = true;

    const rig = this.rig;
    if (!rig) return;

    if (this.visibilityMode === 'third-person') {
      this.restoreFullBoneScales(rig);
    } else {
      // 'first-person': scale Head, Neck, LeftShoulder & RightShoulder cleanly out of view
      // while keeping animated forearms shooting webs ahead & legs swinging beneath 100% visible!
      rig.neck.scale.setScalar(HIDDEN_BONE_SCALE);
      rig.head.scale.setScalar(HIDDEN_BONE_SCALE);
      rig.head.position.set(rig.headRestPos.x, rig.headRestPos.y - 0.03, rig.headRestPos.z - 0.05);
      this.hideShoulderKeepArm(rig.leftArm);
      this.hideShoulderKeepArm(rig.rightArm);
      if (rig.leftEye) rig.leftEye.visible = false;
      if (rig.rightEye) rig.rightEye.visible = false;
    }
  }

  private updateUnloadedFallbackTransforms(state: HeroPhysicsState): void {
    this._qFacing.setFromAxisAngle(WORLD_UP, state.facingYaw);
    this.bodyPivot.quaternion.copy(this._qFacing);
    this._vFwd.set(-Math.sin(state.facingYaw), 0, -Math.cos(state.facingYaw));
    this._vRight.set(Math.cos(state.facingYaw), 0, -Math.sin(state.facingYaw));

    this.cachedHeadPosWorld
      .copy(state.position)
      .addScaledVector(WORLD_UP, 1.66)
      .addScaledVector(this._vFwd, 0.06);
    this.cachedHeadQuatWorld.copy(this._qFacing);

    this.cachedLeftHandWorld
      .copy(state.position)
      .addScaledVector(WORLD_UP, 1.25)
      .addScaledVector(this._vRight, -0.34)
      .addScaledVector(this._vFwd, 0.25);
    this.cachedRightHandWorld
      .copy(state.position)
      .addScaledVector(WORLD_UP, 1.25)
      .addScaledVector(this._vRight, 0.34)
      .addScaledVector(this._vFwd, 0.25);
  }

  // ===========================================================================
  // ORTHONORMAL BASIS HELPER (-Z FORWARD, +Y UP, +X RIGHT)
  // ===========================================================================

  private buildForwardUpQuat(forward: THREE.Vector3, up: THREE.Vector3, out: THREE.Quaternion): void {
    // Local -Z = forward -> Local +Z = -forward
    this._vIKBasisZ.copy(forward).negate();
    if (this._vIKBasisZ.lengthSq() < 1e-6) this._vIKBasisZ.copy(LOCAL_BACK);
    else this._vIKBasisZ.normalize();

    this._vIKBasisY.copy(up);
    if (this._vIKBasisY.lengthSq() < 1e-6) this._vIKBasisY.copy(WORLD_UP);
    else this._vIKBasisY.normalize();

    this._vIKBasisX.crossVectors(this._vIKBasisY, this._vIKBasisZ);
    if (this._vIKBasisX.lengthSq() < 1e-6) {
      this._vIKBasisX.crossVectors(LOCAL_RIGHT, this._vIKBasisZ);
      if (this._vIKBasisX.lengthSq() < 1e-6) this._vIKBasisX.copy(LOCAL_RIGHT);
    }
    this._vIKBasisX.normalize();
    this._vIKBasisY.crossVectors(this._vIKBasisZ, this._vIKBasisX).normalize();

    this._m0.makeBasis(this._vIKBasisX, this._vIKBasisY, this._vIKBasisZ);
    out.setFromRotationMatrix(this._m0);
  }
}
