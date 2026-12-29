import * as THREE from 'three';
import type { CameraMode, InputSnapshot } from '../types.ts';

/**
 * Default input tuning constants.
 * `lookDeltaX` / `lookDeltaY` are emitted in radians (+X = look right, +Y = look down)
 * so mouse, gamepad right-stick, and synthetic QA overrides share one physical unit.
 */
const DEFAULT_MOUSE_SENSITIVITY = 0.0022; // radians per pixel
const DEFAULT_GAMEPAD_LOOK_SPEED_X = 2.65; // radians per second at full deflection
const DEFAULT_GAMEPAD_LOOK_SPEED_Y = 2.05; // radians per second at full deflection
const STICK_INNER_DEADZONE = 0.14;
const STICK_OUTER_DEADZONE = 0.96;
const MOVE_STICK_CURVE = 1.35;
const LOOK_STICK_CURVE = 2.0;

const TRIGGER_PRESS_THRESHOLD = 0.25;
const TRIGGER_RELEASE_THRESHOLD = 0.14;

/** Clamp single-event mouse spikes caused by browser pointer-lock glitches */
const MAX_MOUSE_EVENT_DELTA = 200;
const LOCK_SPIKE_GUARD_MS = 60;
const LOCK_SPIKE_THRESHOLD = 250;

/** W3C Standard Gamepad button indices (PS5 DualSense / Xbox) */
const BTN_CROSS_A = 0;
const BTN_CIRCLE_B = 1;
const BTN_SQUARE_X = 2;
const BTN_TRIANGLE_Y = 3;
const BTN_L1_LB = 4;
const BTN_R1_RB = 5;
const BTN_L2_LT = 6;
const BTN_R2_RT = 7;
const BTN_L3 = 10;
const BTN_R3 = 11;

interface SyntheticState {
  active: boolean;
  pulsePending: boolean;
  hasMoveX: boolean;
  moveX: number;
  hasMoveZ: boolean;
  moveZ: number;
  hasLookDeltaX: boolean;
  lookDeltaX: number;
  hasLookDeltaY: boolean;
  lookDeltaY: number;
  hasSwingHeld: boolean;
  swingHeld: boolean;
  hasSwingPressed: boolean;
  swingPressed: boolean;
  hasSwingReleased: boolean;
  swingReleased: boolean;
  hasSwingLeftHeld: boolean;
  swingLeftHeld: boolean;
  hasSwingLeftPressed: boolean;
  swingLeftPressed: boolean;
  hasSwingLeftReleased: boolean;
  swingLeftReleased: boolean;
  hasJumpHeld: boolean;
  jumpHeld: boolean;
  hasJumpPressed: boolean;
  jumpPressed: boolean;
  hasJumpReleased: boolean;
  jumpReleased: boolean;
  hasSprintHeld: boolean;
  sprintHeld: boolean;
  hasDiveHeld: boolean;
  diveHeld: boolean;
  hasWebZipPressed: boolean;
  webZipPressed: boolean;
  hasPointLaunchPressed: boolean;
  pointLaunchPressed: boolean;
  hasGlideTogglePressed: boolean;
  glideTogglePressed: boolean;
  hasCameraCyclePressed: boolean;
  cameraCyclePressed: boolean;
  hasCameraDirectSelect: boolean;
  cameraDirectSelect: CameraMode | null;
  hasAttackPressed: boolean;
  attackPressed: boolean;
  hasWebShotPressed: boolean;
  webShotPressed: boolean;
  hasDodgePressed: boolean;
  dodgePressed: boolean;
  hasVrLeftAimOrigin: boolean;
  vrLeftAimOrigin: THREE.Vector3 | null;
  hasVrLeftAimDir: boolean;
  vrLeftAimDir: THREE.Vector3 | null;
  hasVrRightAimOrigin: boolean;
  vrRightAimOrigin: THREE.Vector3 | null;
  hasVrRightAimDir: boolean;
  vrRightAimDir: THREE.Vector3 | null;
  hasVrLeftHandVelocity: boolean;
  vrLeftHandVelocity: THREE.Vector3 | null;
  hasVrRightHandVelocity: boolean;
  vrRightHandVelocity: THREE.Vector3 | null;
  hasVrLeftHandPos: boolean;
  vrLeftHandPos: THREE.Vector3 | null;
  hasVrRightHandPos: boolean;
  vrRightHandPos: THREE.Vector3 | null;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function readButtonPressed(gp: Gamepad, index: number): boolean {
  if (index >= gp.buttons.length) return false;
  const btn = gp.buttons[index];
  return btn.pressed || btn.value >= 0.5;
}

function readTriggerValue(gp: Gamepad, index: number): number {
  if (index >= gp.buttons.length) return 0;
  const btn = gp.buttons[index];
  return btn.pressed ? Math.max(btn.value, 1) : btn.value;
}

/**
 * Unified Keyboard, Mouse, and PS5 DualSense / Xbox Gamepad Input Manager.
 * Zero per-frame allocations inside `poll()`.
 */
export class InputManager {
  public pointerLocked = false;
  public mouseSensitivity = DEFAULT_MOUSE_SENSITIVITY;
  public gamepadLookSpeedX = DEFAULT_GAMEPAD_LOOK_SPEED_X;
  public gamepadLookSpeedY = DEFAULT_GAMEPAD_LOOK_SPEED_Y;

  private readonly canvas: HTMLCanvasElement;
  private disposed = false;

  // Keyboard live state (keyed by KeyboardEvent.code)
  private readonly keysDown = new Set<string>();

  // Mouse live state & sub-frame press/release latches
  private lmbDown = false;
  private lmbPressedLatch = false;
  private lmbReleasedLatch = false;

  private lmbLockedDown = false;
  private lmbLockedPressedLatch = false;
  private lmbLockedReleasedLatch = false;

  private rmbDown = false;
  private rmbPressedLatch = false;
  private rmbReleasedLatch = false;

  private mmbDown = false;

  private mouseAccumX = 0;
  private mouseAccumY = 0;
  private lastLockTimestamp = -1000;

  // Keyboard sub-frame press/release latches
  private jumpPressedLatch = false;
  private jumpReleasedLatch = false;
  private webZipLatch = false;
  private pointLaunchLatch = false;
  private glideToggleLatch = false;
  private cameraCycleLatch = false;
  private cameraDirectSelectLatch: CameraMode | null = null;
  private attackLatch = false;
  private webShotLatch = false;
  private dodgeLatch = false;

  // Previous-frame combined held states for clean edge detection
  private prevSwingHeld = false;
  private prevSwingLeftHeld = false;
  private prevJumpHeld = false;

  // Gamepad persistent state (hysteresis & edge detection)
  private preferredGamepadIndex = -1;
  private padR2Held = false;
  private padL2Held = false;
  private padR2AxisCalibrated = false;
  private padL2AxisCalibrated = false;
  private prevPadCross = false;
  private prevPadCircle = false;
  private prevPadSquare = false;
  private prevPadTriangle = false;
  private prevPadR1 = false;
  private prevPadL1R1 = false;
  private prevPadR3 = false;

  // Pre-allocated scratch buffers (zero GC in poll)
  private readonly stickScratch = new Float32Array(2);
  private readonly synthVrLeftAimOrigin = new THREE.Vector3();
  private readonly synthVrLeftAimDir = new THREE.Vector3();
  private readonly synthVrRightAimOrigin = new THREE.Vector3();
  private readonly synthVrRightAimDir = new THREE.Vector3();
  private readonly synthVrLeftHandVelocity = new THREE.Vector3();
  private readonly synthVrRightHandVelocity = new THREE.Vector3();
  private readonly synthVrLeftHandPos = new THREE.Vector3();
  private readonly synthVrRightHandPos = new THREE.Vector3();

  private readonly snapshot: InputSnapshot = {
    moveX: 0,
    moveZ: 0,
    lookDeltaX: 0,
    lookDeltaY: 0,
    swingHeld: false,
    swingPressed: false,
    swingReleased: false,
    swingLeftHeld: false,
    swingLeftPressed: false,
    swingLeftReleased: false,
    jumpHeld: false,
    jumpPressed: false,
    jumpReleased: false,
    sprintHeld: false,
    diveHeld: false,
    webZipPressed: false,
    pointLaunchPressed: false,
    glideTogglePressed: false,
    cameraCyclePressed: false,
    cameraDirectSelect: null,
    attackPressed: false,
    webShotPressed: false,
    dodgePressed: false,
    vrLeftAimOrigin: null,
    vrLeftAimDir: null,
    vrRightAimOrigin: null,
    vrRightAimDir: null,
    vrLeftHandVelocity: null,
    vrRightHandVelocity: null,
    vrLeftHandPos: null,
    vrRightHandPos: null,
  };

  private readonly synthetic: SyntheticState = {
    active: false,
    pulsePending: false,
    hasMoveX: false,
    moveX: 0,
    hasMoveZ: false,
    moveZ: 0,
    hasLookDeltaX: false,
    lookDeltaX: 0,
    hasLookDeltaY: false,
    lookDeltaY: 0,
    hasSwingHeld: false,
    swingHeld: false,
    hasSwingPressed: false,
    swingPressed: false,
    hasSwingReleased: false,
    swingReleased: false,
    hasSwingLeftHeld: false,
    swingLeftHeld: false,
    hasSwingLeftPressed: false,
    swingLeftPressed: false,
    hasSwingLeftReleased: false,
    swingLeftReleased: false,
    hasJumpHeld: false,
    jumpHeld: false,
    hasJumpPressed: false,
    jumpPressed: false,
    hasJumpReleased: false,
    jumpReleased: false,
    hasSprintHeld: false,
    sprintHeld: false,
    hasDiveHeld: false,
    diveHeld: false,
    hasWebZipPressed: false,
    webZipPressed: false,
    hasPointLaunchPressed: false,
    pointLaunchPressed: false,
    hasGlideTogglePressed: false,
    glideTogglePressed: false,
    hasCameraCyclePressed: false,
    cameraCyclePressed: false,
    hasCameraDirectSelect: false,
    cameraDirectSelect: null,
    hasAttackPressed: false,
    attackPressed: false,
    hasWebShotPressed: false,
    webShotPressed: false,
    hasDodgePressed: false,
    dodgePressed: false,
    hasVrLeftAimOrigin: false,
    vrLeftAimOrigin: null,
    hasVrLeftAimDir: false,
    vrLeftAimDir: null,
    hasVrRightAimOrigin: false,
    vrRightAimOrigin: null,
    hasVrRightAimDir: false,
    vrRightAimDir: null,
    hasVrLeftHandVelocity: false,
    vrLeftHandVelocity: null,
    hasVrRightHandVelocity: false,
    vrRightHandVelocity: null,
    hasVrLeftHandPos: false,
    vrLeftHandPos: null,
    hasVrRightHandPos: false,
    vrRightHandPos: null,
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.pointerLocked =
      typeof document !== 'undefined' && document.pointerLockElement === this.canvas;

    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('gamepadconnected', this.onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);

    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.canvas.addEventListener('mousedown', this.onMouseDown);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  public requestPointerLock(): void {
    if (this.disposed || this.pointerLocked) return;
    if (typeof this.canvas.requestPointerLock !== 'function') return;
    try {
      const maybePromise: unknown = this.canvas.requestPointerLock();
      if (
        maybePromise !== null &&
        typeof maybePromise === 'object' &&
        'catch' in maybePromise &&
        typeof (maybePromise as Promise<void>).catch === 'function'
      ) {
        (maybePromise as Promise<void>).catch(() => {
          // Safely ignore browser user-gesture / cooldown / headless rejections
        });
      }
    } catch {
      // Ignore synchronous rejection in restricted environments
    }
  }

  public exitPointerLock(): void {
    if (this.disposed) return;
    if (typeof document === 'undefined') return;
    if (document.pointerLockElement !== this.canvas) return;
    try {
      document.exitPointerLock?.();
    } catch {
      // Ignore safely
    }
  }

  /**
   * Reset all held keyboard, mouse, gamepad, and synthetic input flags/latches
   * (e.g. when opening the pause/command menu or losing WebGL context) so held keys
   * can never leak or stick when gameplay resumes.
   */
  public clearHeldInputs(): void {
    this.keysDown.clear();
    this.lmbDown = false;
    this.lmbLockedDown = false;
    this.rmbDown = false;
    this.mmbDown = false;

    this.clearFrameLatches();

    this.prevSwingHeld = false;
    this.prevSwingLeftHeld = false;
    this.prevJumpHeld = false;

    this.padR2Held = false;
    this.padL2Held = false;
    this.prevPadCross = false;
    this.prevPadCircle = false;
    this.prevPadSquare = false;
    this.prevPadTriangle = false;
    this.prevPadR1 = false;
    this.prevPadL1R1 = false;
    this.prevPadR3 = false;

    this.setSyntheticOverride(null);

    const out = this.snapshot;
    out.moveX = 0;
    out.moveZ = 0;
    out.lookDeltaX = 0;
    out.lookDeltaY = 0;
    out.swingHeld = false;
    out.swingPressed = false;
    out.swingReleased = false;
    out.swingLeftHeld = false;
    out.swingLeftPressed = false;
    out.swingLeftReleased = false;
    out.jumpHeld = false;
    out.jumpPressed = false;
    out.jumpReleased = false;
    out.sprintHeld = false;
    out.diveHeld = false;
    out.webZipPressed = false;
    out.pointLaunchPressed = false;
    out.glideTogglePressed = false;
    out.cameraCyclePressed = false;
    out.cameraDirectSelect = null;
    out.attackPressed = false;
    out.webShotPressed = false;
    out.dodgePressed = false;
    out.vrLeftAimOrigin = null;
    out.vrLeftAimDir = null;
    out.vrRightAimOrigin = null;
    out.vrRightAimDir = null;
    out.vrLeftHandVelocity = null;
    out.vrRightHandVelocity = null;
    out.vrLeftHandPos = null;
    out.vrRightHandPos = null;
  }

  /**
   * Sample all keyboard, mouse, and gamepad state into a clean snapshot
   * (clears edge triggers & mouse deltas after sampling).
   */
  public poll(dt: number, cameraMode: CameraMode): InputSnapshot {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;

    // 1. Sample Keyboard axes
    let kbMoveX = 0;
    let kbMoveZ = 0;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) kbMoveX += 1;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) kbMoveX -= 1;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) kbMoveZ += 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) kbMoveZ -= 1;
    if (kbMoveX !== 0 && kbMoveZ !== 0) {
      const invLen = Math.SQRT1_2;
      kbMoveX *= invLen;
      kbMoveZ *= invLen;
    }

    const kbJumpHeld = this.keysDown.has('Space');
    const kbShiftHeld = this.keysDown.has('ShiftLeft') || this.keysDown.has('ShiftRight');
    const kbDiveHeld =
      this.keysDown.has('ControlLeft') ||
      this.keysDown.has('ControlRight') ||
      this.keysDown.has('KeyC');

    // 2. Sample Gamepad (PS5 DualSense / Xbox)
    let padMoveX = 0;
    let padMoveZ = 0;
    let padLookDeltaX = 0;
    let padLookDeltaY = 0;
    let padJumpHeld = false;
    let padJumpPressed = false;
    let padWebZipPressed = false;
    let padPointLaunchPressed = false;
    let padGlideTogglePressed = false;
    let padCameraCyclePressed = false;
    let padAttackPressed = false;
    let padWebShotPressed = false;
    let padDodgePressed = false;
    let padDiveHeld = false;
    let padR2Pressed = false;
    let padR2Released = false;
    let padL2Pressed = false;
    let padL2Released = false;

    const gp = this.getActiveGamepad();
    if (gp !== null) {
      // Left Stick: Move / Carve
      const rawLX = gp.axes.length > 0 ? gp.axes[0] : 0;
      const rawLY = gp.axes.length > 1 ? gp.axes[1] : 0;
      this.applyRadialDeadzone(
        rawLX,
        rawLY,
        STICK_INNER_DEADZONE,
        STICK_OUTER_DEADZONE,
        MOVE_STICK_CURVE,
        this.stickScratch
      );
      padMoveX = this.stickScratch[0];
      padMoveZ = -this.stickScratch[1]; // Standard gamepad -Y is stick up/forward

      // Right Stick: Look
      const rawRX = gp.axes.length > 2 ? gp.axes[2] : 0;
      const rawRY = gp.axes.length > 3 ? gp.axes[3] : 0;
      this.applyRadialDeadzone(
        rawRX,
        rawRY,
        STICK_INNER_DEADZONE,
        STICK_OUTER_DEADZONE,
        LOOK_STICK_CURVE,
        this.stickScratch
      );
      padLookDeltaX = this.stickScratch[0] * this.gamepadLookSpeedX * safeDt;
      padLookDeltaY = this.stickScratch[1] * this.gamepadLookSpeedY * safeDt;

      // Analog triggers R2 (btn 7) & L2 (btn 6) with hysteresis (+ non-standard axis fallback)
      let r2Val = readTriggerValue(gp, BTN_R2_RT);
      let l2Val = readTriggerValue(gp, BTN_L2_LT);
      if (gp.mapping !== 'standard' && gp.axes.length >= 6) {
        const rawL2Axis = gp.axes[4];
        const rawR2Axis = gp.axes[5];
        if (rawL2Axis < -0.5) this.padL2AxisCalibrated = true;
        if (rawR2Axis < -0.5) this.padR2AxisCalibrated = true;
        if (this.padL2AxisCalibrated) {
          const normL2 = clamp((rawL2Axis + 1) * 0.5, 0, 1);
          if (normL2 > l2Val) l2Val = normL2;
        }
        if (this.padR2AxisCalibrated) {
          const normR2 = clamp((rawR2Axis + 1) * 0.5, 0, 1);
          if (normR2 > r2Val) r2Val = normR2;
        }
      }

      const prevR2 = this.padR2Held;
      this.padR2Held = prevR2
        ? r2Val > TRIGGER_RELEASE_THRESHOLD
        : r2Val >= TRIGGER_PRESS_THRESHOLD;
      padR2Pressed = !prevR2 && this.padR2Held;
      padR2Released = prevR2 && !this.padR2Held;

      const prevL2 = this.padL2Held;
      this.padL2Held = prevL2
        ? l2Val > TRIGGER_RELEASE_THRESHOLD
        : l2Val >= TRIGGER_PRESS_THRESHOLD;
      padL2Pressed = !prevL2 && this.padL2Held;
      padL2Released = prevL2 && !this.padL2Held;

      // Face & Shoulder buttons
      const cross = readButtonPressed(gp, BTN_CROSS_A);
      const circle = readButtonPressed(gp, BTN_CIRCLE_B);
      const square = readButtonPressed(gp, BTN_SQUARE_X);
      const triangle = readButtonPressed(gp, BTN_TRIANGLE_Y);
      const l1 = readButtonPressed(gp, BTN_L1_LB);
      const r1 = readButtonPressed(gp, BTN_R1_RB);
      const l1r1 = l1 && r1;
      const l3 = readButtonPressed(gp, BTN_L3);
      const r3 = readButtonPressed(gp, BTN_R3);

      padJumpHeld = cross;
      padJumpPressed = cross && !this.prevPadCross;
      padWebZipPressed = circle && !this.prevPadCircle;
      padDodgePressed = circle && !this.prevPadCircle;
      padAttackPressed = square && !this.prevPadSquare;
      padPointLaunchPressed = (square && !this.prevPadSquare) || (l1r1 && !this.prevPadL1R1);
      padWebShotPressed = r1 && !this.prevPadR1 && !l1;
      padGlideTogglePressed = triangle && !this.prevPadTriangle;
      padDiveHeld = l3;
      padCameraCyclePressed = r3 && !this.prevPadR3;

      this.prevPadCross = cross;
      this.prevPadCircle = circle;
      this.prevPadSquare = square;
      this.prevPadTriangle = triangle;
      this.prevPadR1 = r1;
      this.prevPadL1R1 = l1r1;
      this.prevPadR3 = r3;
    } else {
      // No active gamepad: cleanly release any previously active trigger/button states
      if (this.padR2Held) {
        this.padR2Held = false;
        padR2Released = true;
      }
      if (this.padL2Held) {
        this.padL2Held = false;
        padL2Released = true;
      }
      this.resetGamepadEdgeCache();
    }

    // 3. Combine movement & look deltas
    let moveX = kbMoveX + padMoveX;
    let moveZ = kbMoveZ + padMoveZ;
    const moveSq = moveX * moveX + moveZ * moveZ;
    if (moveSq > 1) {
      const invMove = 1 / Math.sqrt(moveSq);
      moveX *= invMove;
      moveZ *= invMove;
    }

    let lookDeltaX = this.mouseAccumX * this.mouseSensitivity + padLookDeltaX;
    let lookDeltaY = this.mouseAccumY * this.mouseSensitivity + padLookDeltaY;

    // 4. Combine Web-Swinging per cameraMode:
    // - 3rd / 1st person: RMB OR LMB (while pointer-locked) OR R2 -> right/primary swing; L2 -> left swing
    // - Desktop VR Sim ('vr'): LMB OR L2 -> Left Hand Web; RMB OR R2 -> Right Hand Web
    let swingHeld: boolean;
    let swingAnyPress: boolean;
    let swingAnyRelease: boolean;
    let swingLeftHeld: boolean;
    let swingLeftAnyPress: boolean;
    let swingLeftAnyRelease: boolean;

    if (cameraMode === 'vr') {
      swingHeld = this.rmbDown || this.padR2Held;
      swingAnyPress = this.rmbPressedLatch || padR2Pressed;
      swingAnyRelease = this.rmbReleasedLatch || padR2Released;

      swingLeftHeld = this.lmbDown || this.padL2Held;
      swingLeftAnyPress = this.lmbPressedLatch || padL2Pressed;
      swingLeftAnyRelease = this.lmbReleasedLatch || padL2Released;
    } else {
      swingHeld = this.rmbDown || this.lmbLockedDown || this.padR2Held;
      swingAnyPress = this.rmbPressedLatch || this.lmbLockedPressedLatch || padR2Pressed;
      swingAnyRelease = this.rmbReleasedLatch || this.lmbLockedReleasedLatch || padR2Released;

      swingLeftHeld = this.padL2Held;
      swingLeftAnyPress = padL2Pressed;
      swingLeftAnyRelease = padL2Released;
    }

    let jumpHeld = kbJumpHeld || padJumpHeld;
    const jumpAnyPress = this.jumpPressedLatch || padJumpPressed;
    const jumpAnyRelease = this.jumpReleasedLatch;

    // Insomniac-inspired: Shift on keyboard, R2 on gamepad drives parkour sprint/wall-run
    let sprintHeld = kbShiftHeld || this.padR2Held;
    let diveHeld = kbDiveHeld || padDiveHeld;

    let webZipPressed = this.webZipLatch || padWebZipPressed;
    let pointLaunchPressed = this.pointLaunchLatch || padPointLaunchPressed;
    let glideTogglePressed = this.glideToggleLatch || padGlideTogglePressed;
    let cameraCyclePressed = this.cameraCycleLatch || padCameraCyclePressed;
    let cameraDirectSelect: CameraMode | null = this.cameraDirectSelectLatch;
    let attackPressed = this.attackLatch || padAttackPressed;
    let webShotPressed = this.webShotLatch || padWebShotPressed;
    let dodgePressed = this.dodgeLatch || padDodgePressed;

    let vrLeftAimOrigin: THREE.Vector3 | null = null;
    let vrLeftAimDir: THREE.Vector3 | null = null;
    let vrRightAimOrigin: THREE.Vector3 | null = null;
    let vrRightAimDir: THREE.Vector3 | null = null;
    let vrLeftHandVelocity: THREE.Vector3 | null = null;
    let vrRightHandVelocity: THREE.Vector3 | null = null;
    let vrLeftHandPos: THREE.Vector3 | null = null;
    let vrRightHandPos: THREE.Vector3 | null = null;

    // 5. Apply Synthetic Override (Robot-Swinger / Playwright QA harness)
    const s = this.synthetic;
    if (s.active) {
      if (s.hasMoveX) moveX = clamp(s.moveX, -1, 1);
      if (s.hasMoveZ) moveZ = clamp(s.moveZ, -1, 1);
      if (s.hasLookDeltaX) lookDeltaX = s.lookDeltaX;
      if (s.hasLookDeltaY) lookDeltaY = s.lookDeltaY;
      if (s.hasSwingHeld) swingHeld = s.swingHeld;
      if (s.hasSwingLeftHeld) swingLeftHeld = s.swingLeftHeld;
      if (s.hasJumpHeld) jumpHeld = s.jumpHeld;
      if (s.hasSprintHeld) sprintHeld = s.sprintHeld;
      if (s.hasDiveHeld) diveHeld = s.diveHeld;

      if (s.hasVrLeftAimOrigin) vrLeftAimOrigin = s.vrLeftAimOrigin;
      if (s.hasVrLeftAimDir) vrLeftAimDir = s.vrLeftAimDir;
      if (s.hasVrRightAimOrigin) vrRightAimOrigin = s.vrRightAimOrigin;
      if (s.hasVrRightAimDir) vrRightAimDir = s.vrRightAimDir;
      if (s.hasVrLeftHandVelocity) vrLeftHandVelocity = s.vrLeftHandVelocity;
      if (s.hasVrRightHandVelocity) vrRightHandVelocity = s.vrRightHandVelocity;
      if (s.hasVrLeftHandPos) vrLeftHandPos = s.vrLeftHandPos;
      if (s.hasVrRightHandPos) vrRightHandPos = s.vrRightHandPos;
    }

    // 6. Resolve clean edge triggers (handles held transitions AND sub-frame taps)
    let swingPressed = !this.prevSwingHeld && (swingHeld || swingAnyPress);
    let swingReleased =
      (this.prevSwingHeld && !swingHeld) ||
      (!this.prevSwingHeld && !swingHeld && swingAnyPress && swingAnyRelease);

    let swingLeftPressed = !this.prevSwingLeftHeld && (swingLeftHeld || swingLeftAnyPress);
    let swingLeftReleased =
      (this.prevSwingLeftHeld && !swingLeftHeld) ||
      (!this.prevSwingLeftHeld && !swingLeftHeld && swingLeftAnyPress && swingLeftAnyRelease);

    let jumpPressed = !this.prevJumpHeld && (jumpHeld || jumpAnyPress);
    let jumpReleased =
      (this.prevJumpHeld && !jumpHeld) ||
      (!this.prevJumpHeld && !jumpHeld && jumpAnyPress && jumpAnyRelease);

    // Explicit synthetic one-shot pulses fire on the first poll after setSyntheticOverride()
    // and auto-clear on subsequent frames unless refreshed, while held transitions auto-synthesize edges.
    if (s.active) {
      if (s.pulsePending) {
        if (s.hasSwingPressed) swingPressed = s.swingPressed;
        if (s.hasSwingReleased) swingReleased = s.swingReleased;
        if (s.hasSwingLeftPressed) swingLeftPressed = s.swingLeftPressed;
        if (s.hasSwingLeftReleased) swingLeftReleased = s.swingLeftReleased;
        if (s.hasJumpPressed) jumpPressed = s.jumpPressed;
        if (s.hasJumpReleased) jumpReleased = s.jumpReleased;
        if (s.hasWebZipPressed) webZipPressed = s.webZipPressed;
        if (s.hasPointLaunchPressed) pointLaunchPressed = s.pointLaunchPressed;
        if (s.hasGlideTogglePressed) glideTogglePressed = s.glideTogglePressed;
        if (s.hasCameraCyclePressed) cameraCyclePressed = s.cameraCyclePressed;
        if (s.hasCameraDirectSelect) cameraDirectSelect = s.cameraDirectSelect;
        if (s.hasAttackPressed) attackPressed = s.attackPressed;
        if (s.hasWebShotPressed) webShotPressed = s.webShotPressed;
        if (s.hasDodgePressed) dodgePressed = s.dodgePressed;
        s.pulsePending = false;
      } else {
        if (s.hasWebZipPressed) webZipPressed = false;
        if (s.hasPointLaunchPressed) pointLaunchPressed = false;
        if (s.hasGlideTogglePressed) glideTogglePressed = false;
        if (s.hasCameraCyclePressed) cameraCyclePressed = false;
        if (s.hasCameraDirectSelect) cameraDirectSelect = null;
        if (s.hasAttackPressed) attackPressed = false;
        if (s.hasWebShotPressed) webShotPressed = false;
        if (s.hasDodgePressed) dodgePressed = false;
      }
    }

    // 7. Write into reused snapshot (zero allocations)
    const out = this.snapshot;
    out.moveX = moveX;
    out.moveZ = moveZ;
    out.lookDeltaX = lookDeltaX;
    out.lookDeltaY = lookDeltaY;
    out.swingHeld = swingHeld;
    out.swingPressed = swingPressed;
    out.swingReleased = swingReleased;
    out.swingLeftHeld = swingLeftHeld;
    out.swingLeftPressed = swingLeftPressed;
    out.swingLeftReleased = swingLeftReleased;
    out.jumpHeld = jumpHeld;
    out.jumpPressed = jumpPressed;
    out.jumpReleased = jumpReleased;
    out.sprintHeld = sprintHeld;
    out.diveHeld = diveHeld;
    out.webZipPressed = webZipPressed;
    out.pointLaunchPressed = pointLaunchPressed;
    out.glideTogglePressed = glideTogglePressed;
    out.cameraCyclePressed = cameraCyclePressed;
    out.cameraDirectSelect = cameraDirectSelect;
    out.attackPressed = attackPressed;
    out.webShotPressed = webShotPressed;
    out.dodgePressed = dodgePressed;
    out.vrLeftAimOrigin = vrLeftAimOrigin;
    out.vrLeftAimDir = vrLeftAimDir;
    out.vrRightAimOrigin = vrRightAimOrigin;
    out.vrRightAimDir = vrRightAimDir;
    out.vrLeftHandVelocity = vrLeftHandVelocity;
    out.vrRightHandVelocity = vrRightHandVelocity;
    out.vrLeftHandPos = vrLeftHandPos;
    out.vrRightHandPos = vrRightHandPos;

    // 8. Commit previous held states & clear per-frame latches / mouse deltas
    this.prevSwingHeld = swingHeld;
    this.prevSwingLeftHeld = swingLeftHeld;
    this.prevJumpHeld = jumpHeld;
    this.clearFrameLatches();

    return out;
  }

  /**
   * Allow automated QA / Robot-Swinger harness to inject synthetic inputs cleanly.
   * Pass `null` to restore normal keyboard/mouse/gamepad control.
   */
  public setSyntheticOverride(override: Partial<InputSnapshot> | null): void {
    const s = this.synthetic;
    if (override === null) {
      s.active = false;
      s.pulsePending = false;
      s.hasMoveX = false;
      s.moveX = 0;
      s.hasMoveZ = false;
      s.moveZ = 0;
      s.hasLookDeltaX = false;
      s.lookDeltaX = 0;
      s.hasLookDeltaY = false;
      s.lookDeltaY = 0;
      s.hasSwingHeld = false;
      s.swingHeld = false;
      s.hasSwingPressed = false;
      s.swingPressed = false;
      s.hasSwingReleased = false;
      s.swingReleased = false;
      s.hasSwingLeftHeld = false;
      s.swingLeftHeld = false;
      s.hasSwingLeftPressed = false;
      s.swingLeftPressed = false;
      s.hasSwingLeftReleased = false;
      s.swingLeftReleased = false;
      s.hasJumpHeld = false;
      s.jumpHeld = false;
      s.hasJumpPressed = false;
      s.jumpPressed = false;
      s.hasJumpReleased = false;
      s.jumpReleased = false;
      s.hasSprintHeld = false;
      s.sprintHeld = false;
      s.hasDiveHeld = false;
      s.diveHeld = false;
      s.hasWebZipPressed = false;
      s.webZipPressed = false;
      s.hasPointLaunchPressed = false;
      s.pointLaunchPressed = false;
      s.hasGlideTogglePressed = false;
      s.glideTogglePressed = false;
      s.hasCameraCyclePressed = false;
      s.cameraCyclePressed = false;
      s.hasCameraDirectSelect = false;
      s.cameraDirectSelect = null;
      s.hasAttackPressed = false;
      s.attackPressed = false;
      s.hasWebShotPressed = false;
      s.webShotPressed = false;
      s.hasDodgePressed = false;
      s.dodgePressed = false;
      s.hasVrLeftAimOrigin = false;
      s.vrLeftAimOrigin = null;
      s.hasVrLeftAimDir = false;
      s.vrLeftAimDir = null;
      s.hasVrRightAimOrigin = false;
      s.vrRightAimOrigin = null;
      s.hasVrRightAimDir = false;
      s.vrRightAimDir = null;
      s.hasVrLeftHandVelocity = false;
      s.vrLeftHandVelocity = null;
      s.hasVrRightHandVelocity = false;
      s.vrRightHandVelocity = null;
      s.hasVrLeftHandPos = false;
      s.vrLeftHandPos = null;
      s.hasVrRightHandPos = false;
      s.vrRightHandPos = null;
      return;
    }

    s.active = true;
    s.pulsePending = true;

    s.hasMoveX = override.moveX !== undefined;
    if (override.moveX !== undefined) s.moveX = override.moveX;

    s.hasMoveZ = override.moveZ !== undefined;
    if (override.moveZ !== undefined) s.moveZ = override.moveZ;

    s.hasLookDeltaX = override.lookDeltaX !== undefined;
    if (override.lookDeltaX !== undefined) s.lookDeltaX = override.lookDeltaX;

    s.hasLookDeltaY = override.lookDeltaY !== undefined;
    if (override.lookDeltaY !== undefined) s.lookDeltaY = override.lookDeltaY;

    s.hasSwingHeld = override.swingHeld !== undefined;
    if (override.swingHeld !== undefined) s.swingHeld = override.swingHeld;

    s.hasSwingPressed = override.swingPressed !== undefined;
    if (override.swingPressed !== undefined) s.swingPressed = override.swingPressed;

    s.hasSwingReleased = override.swingReleased !== undefined;
    if (override.swingReleased !== undefined) s.swingReleased = override.swingReleased;

    s.hasSwingLeftHeld = override.swingLeftHeld !== undefined;
    if (override.swingLeftHeld !== undefined) s.swingLeftHeld = override.swingLeftHeld;

    s.hasSwingLeftPressed = override.swingLeftPressed !== undefined;
    if (override.swingLeftPressed !== undefined) s.swingLeftPressed = override.swingLeftPressed;

    s.hasSwingLeftReleased = override.swingLeftReleased !== undefined;
    if (override.swingLeftReleased !== undefined) s.swingLeftReleased = override.swingLeftReleased;

    s.hasJumpHeld = override.jumpHeld !== undefined;
    if (override.jumpHeld !== undefined) s.jumpHeld = override.jumpHeld;

    s.hasJumpPressed = override.jumpPressed !== undefined;
    if (override.jumpPressed !== undefined) s.jumpPressed = override.jumpPressed;

    s.hasJumpReleased = override.jumpReleased !== undefined;
    if (override.jumpReleased !== undefined) s.jumpReleased = override.jumpReleased;

    s.hasSprintHeld = override.sprintHeld !== undefined;
    if (override.sprintHeld !== undefined) s.sprintHeld = override.sprintHeld;

    s.hasDiveHeld = override.diveHeld !== undefined;
    if (override.diveHeld !== undefined) s.diveHeld = override.diveHeld;

    s.hasWebZipPressed = override.webZipPressed !== undefined;
    if (override.webZipPressed !== undefined) s.webZipPressed = override.webZipPressed;

    s.hasPointLaunchPressed = override.pointLaunchPressed !== undefined;
    if (override.pointLaunchPressed !== undefined) {
      s.pointLaunchPressed = override.pointLaunchPressed;
    }

    s.hasGlideTogglePressed = override.glideTogglePressed !== undefined;
    if (override.glideTogglePressed !== undefined) {
      s.glideTogglePressed = override.glideTogglePressed;
    }

    s.hasCameraCyclePressed = override.cameraCyclePressed !== undefined;
    if (override.cameraCyclePressed !== undefined) {
      s.cameraCyclePressed = override.cameraCyclePressed;
    }

    s.hasCameraDirectSelect = override.cameraDirectSelect !== undefined;
    if (override.cameraDirectSelect !== undefined) {
      s.cameraDirectSelect = override.cameraDirectSelect;
    }

    s.hasAttackPressed = override.attackPressed !== undefined;
    if (override.attackPressed !== undefined) {
      s.attackPressed = override.attackPressed;
    }

    s.hasWebShotPressed = override.webShotPressed !== undefined;
    if (override.webShotPressed !== undefined) {
      s.webShotPressed = override.webShotPressed;
    }

    s.hasDodgePressed = override.dodgePressed !== undefined;
    if (override.dodgePressed !== undefined) {
      s.dodgePressed = override.dodgePressed;
    }

    s.hasVrLeftAimOrigin = override.vrLeftAimOrigin !== undefined;
    if (override.vrLeftAimOrigin !== undefined) {
      s.vrLeftAimOrigin =
        override.vrLeftAimOrigin !== null
          ? this.synthVrLeftAimOrigin.copy(override.vrLeftAimOrigin)
          : null;
    }

    s.hasVrLeftAimDir = override.vrLeftAimDir !== undefined;
    if (override.vrLeftAimDir !== undefined) {
      s.vrLeftAimDir =
        override.vrLeftAimDir !== null ? this.synthVrLeftAimDir.copy(override.vrLeftAimDir) : null;
    }

    s.hasVrRightAimOrigin = override.vrRightAimOrigin !== undefined;
    if (override.vrRightAimOrigin !== undefined) {
      s.vrRightAimOrigin =
        override.vrRightAimOrigin !== null
          ? this.synthVrRightAimOrigin.copy(override.vrRightAimOrigin)
          : null;
    }

    s.hasVrRightAimDir = override.vrRightAimDir !== undefined;
    if (override.vrRightAimDir !== undefined) {
      s.vrRightAimDir =
        override.vrRightAimDir !== null
          ? this.synthVrRightAimDir.copy(override.vrRightAimDir)
          : null;
    }

    s.hasVrLeftHandVelocity = override.vrLeftHandVelocity !== undefined;
    if (override.vrLeftHandVelocity !== undefined) {
      s.vrLeftHandVelocity =
        override.vrLeftHandVelocity !== null
          ? this.synthVrLeftHandVelocity.copy(override.vrLeftHandVelocity)
          : null;
    }

    s.hasVrRightHandVelocity = override.vrRightHandVelocity !== undefined;
    if (override.vrRightHandVelocity !== undefined) {
      s.vrRightHandVelocity =
        override.vrRightHandVelocity !== null
          ? this.synthVrRightHandVelocity.copy(override.vrRightHandVelocity)
          : null;
    }

    s.hasVrLeftHandPos = override.vrLeftHandPos !== undefined;
    if (override.vrLeftHandPos !== undefined) {
      s.vrLeftHandPos =
        override.vrLeftHandPos !== null
          ? this.synthVrLeftHandPos.copy(override.vrLeftHandPos)
          : null;
    }

    s.hasVrRightHandPos = override.vrRightHandPos !== undefined;
    if (override.vrRightHandPos !== undefined) {
      s.vrRightHandPos =
        override.vrRightHandPos !== null
          ? this.synthVrRightHandPos.copy(override.vrRightHandPos)
          : null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.exitPointerLock();
    this.disposed = true;

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('gamepadconnected', this.onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);

    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);

    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);

    this.clearHeldInputs();
  }

  // ---------------------------------------------------------------------------
  // Private Helpers
  // ---------------------------------------------------------------------------

  private clearFrameLatches(): void {
    this.mouseAccumX = 0;
    this.mouseAccumY = 0;
    this.lmbPressedLatch = false;
    this.lmbReleasedLatch = false;
    this.lmbLockedPressedLatch = false;
    this.lmbLockedReleasedLatch = false;
    this.rmbPressedLatch = false;
    this.rmbReleasedLatch = false;
    this.jumpPressedLatch = false;
    this.jumpReleasedLatch = false;
    this.webZipLatch = false;
    this.pointLaunchLatch = false;
    this.glideToggleLatch = false;
    this.cameraCycleLatch = false;
    this.cameraDirectSelectLatch = null;
    this.attackLatch = false;
    this.webShotLatch = false;
    this.dodgeLatch = false;
  }

  private clearLiveInputs(): void {
    this.keysDown.clear();
    if (this.lmbDown) {
      this.lmbDown = false;
      this.lmbReleasedLatch = true;
    }
    if (this.lmbLockedDown) {
      this.lmbLockedDown = false;
      this.lmbLockedReleasedLatch = true;
    }
    if (this.rmbDown) {
      this.rmbDown = false;
      this.rmbReleasedLatch = true;
    }
    this.mmbDown = false;
    this.mouseAccumX = 0;
    this.mouseAccumY = 0;
  }

  private resetGamepadEdgeCache(): void {
    this.padR2AxisCalibrated = false;
    this.padL2AxisCalibrated = false;
    this.prevPadCross = false;
    this.prevPadCircle = false;
    this.prevPadSquare = false;
    this.prevPadTriangle = false;
    this.prevPadR1 = false;
    this.prevPadL1R1 = false;
    this.prevPadR3 = false;
  }

  private getActiveGamepad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    let pads: (Gamepad | null)[];
    try {
      pads = navigator.getGamepads();
    } catch {
      return null;
    }
    if (!pads || pads.length === 0) return null;

    // Prefer the most recently connected standard controller if still connected
    if (this.preferredGamepadIndex >= 0 && this.preferredGamepadIndex < pads.length) {
      const preferred = pads[this.preferredGamepadIndex];
      if (preferred && preferred.connected) {
        return preferred;
      }
    }

    // Fallback: pick first connected 'standard' gamepad, else first connected gamepad
    let fallback: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) continue;
      if (gp.mapping === 'standard') {
        this.preferredGamepadIndex = i;
        return gp;
      }
      if (fallback === null) {
        fallback = gp;
      }
    }
    if (fallback !== null) {
      this.preferredGamepadIndex = fallback.index;
    }
    return fallback;
  }

  private applyRadialDeadzone(
    rawX: number,
    rawY: number,
    innerDeadzone: number,
    outerDeadzone: number,
    curveExponent: number,
    out: Float32Array
  ): void {
    const mag = Math.hypot(rawX, rawY);
    if (mag <= innerDeadzone || mag === 0) {
      out[0] = 0;
      out[1] = 0;
      return;
    }
    const clampedMag = mag > outerDeadzone ? outerDeadzone : mag;
    const normalized = (clampedMag - innerDeadzone) / (outerDeadzone - innerDeadzone);
    const curved = Math.pow(normalized, curveExponent);
    const scale = curved / mag;
    out[0] = rawX * scale;
    out[1] = rawY * scale;
  }

  // ---------------------------------------------------------------------------
  // Event Listeners (arrow functions for zero-alloc stable references)
  // ---------------------------------------------------------------------------

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.disposed) return;
    if (isEditableElement(e.target)) return;

    const code = e.code;

    // Prevent browser page scroll on game navigation keys (keep F-keys & Ctrl shortcuts intact)
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      (code === 'AltLeft' && this.pointerLocked)
    ) {
      e.preventDefault();
    }

    const wasDown = this.keysDown.has(code);
    this.keysDown.add(code);

    // Edge-triggered actions ignore OS key auto-repeat
    if (e.repeat || wasDown) return;

    switch (code) {
      case 'Space':
        this.jumpPressedLatch = true;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        // Mid-air Shift triggers instant Web-Zip; holding Shift on ground/wall sprints & wall-runs
        this.webZipLatch = true;
        break;
      case 'KeyE':
        this.pointLaunchLatch = true;
        break;
      case 'KeyF':
        // Combat melee strike (prioritized by main.ts when enemy in range) + airborne Web-Wings Glide toggle
        this.attackLatch = true;
        this.glideToggleLatch = true;
        break;
      case 'KeyQ':
        // Quick impact web-shot (avoid conflicting with Alt+Q quality tier hotkey)
        if (!e.altKey && !e.metaKey) {
          this.webShotLatch = true;
        }
        break;
      case 'KeyC':
      case 'AltLeft':
        // Combat Spider-Sense dodge (KeyC hold also preserves airborne dive-bomb)
        this.dodgeLatch = true;
        break;
      case 'KeyV':
        this.cameraCycleLatch = true;
        break;
      case 'Digit1':
        this.cameraDirectSelectLatch = 'third-person';
        break;
      case 'Digit2':
        this.cameraDirectSelectLatch = 'first-person';
        break;
      case 'Digit3':
        this.cameraDirectSelectLatch = 'vr';
        break;
      default:
        break;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (this.disposed) return;
    const code = e.code;
    const wasDown = this.keysDown.delete(code);
    if (wasDown && code === 'Space') {
      this.jumpReleasedLatch = true;
    }
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (this.disposed) return;
    if (e.target !== this.canvas) return;

    if (e.button === 0) {
      if (!this.lmbDown) {
        this.lmbDown = true;
        this.lmbPressedLatch = true;
      }
      if (this.pointerLocked && !this.lmbLockedDown) {
        this.lmbLockedDown = true;
        this.lmbLockedPressedLatch = true;
      }
    } else if (e.button === 1) {
      this.mmbDown = true;
    } else if (e.button === 2) {
      e.preventDefault();
      if (!this.rmbDown) {
        this.rmbDown = true;
        this.rmbPressedLatch = true;
      }
    }
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (this.disposed) return;
    if (e.button === 0) {
      if (this.lmbDown) {
        this.lmbDown = false;
        this.lmbReleasedLatch = true;
      }
      if (this.lmbLockedDown) {
        this.lmbLockedDown = false;
        this.lmbLockedReleasedLatch = true;
      }
    } else if (e.button === 1) {
      this.mmbDown = false;
    } else if (e.button === 2) {
      if (this.rmbDown) {
        this.rmbDown = false;
        this.rmbReleasedLatch = true;
      }
    }
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (this.disposed) return;

    // Look while pointer-locked, or while actively dragging RMB/MMB on the canvas as unlocked fallback
    if (!this.pointerLocked && !this.rmbDown && !this.mmbDown) return;

    const dx = e.movementX;
    const dy = e.movementY;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;

    // Discard spurious first-frame pointer-lock jump spikes in Chromium/Windows
    if (
      this.pointerLocked &&
      performance.now() - this.lastLockTimestamp < LOCK_SPIKE_GUARD_MS &&
      (Math.abs(dx) > LOCK_SPIKE_THRESHOLD || Math.abs(dy) > LOCK_SPIKE_THRESHOLD)
    ) {
      return;
    }

    this.mouseAccumX += clamp(dx, -MAX_MOUSE_EVENT_DELTA, MAX_MOUSE_EVENT_DELTA);
    this.mouseAccumY += clamp(dy, -MAX_MOUSE_EVENT_DELTA, MAX_MOUSE_EVENT_DELTA);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onPointerLockChange = (): void => {
    const nowLocked =
      typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
    const wasLocked = this.pointerLocked;
    this.pointerLocked = nowLocked;

    if (nowLocked && !wasLocked) {
      this.lastLockTimestamp = performance.now();
      this.mouseAccumX = 0;
      this.mouseAccumY = 0;
    } else if (!nowLocked && wasLocked) {
      this.mouseAccumX = 0;
      this.mouseAccumY = 0;
      if (this.lmbLockedDown) {
        this.lmbLockedDown = false;
        this.lmbLockedReleasedLatch = true;
      }
    }
  };

  private readonly onPointerLockError = (): void => {
    this.pointerLocked =
      typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
  };

  private readonly onWindowBlur = (): void => {
    this.clearLiveInputs();
  };

  private readonly onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      this.clearLiveInputs();
    }
  };

  private readonly onGamepadConnected = (e: GamepadEvent): void => {
    if (e.gamepad.mapping === 'standard' || this.preferredGamepadIndex < 0) {
      this.preferredGamepadIndex = e.gamepad.index;
    }
  };

  private readonly onGamepadDisconnected = (e: GamepadEvent): void => {
    if (this.preferredGamepadIndex === e.gamepad.index) {
      this.preferredGamepadIndex = -1;
      this.resetGamepadEdgeCache();
    }
  };
}
