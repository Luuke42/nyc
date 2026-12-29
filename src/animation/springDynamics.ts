import * as THREE from 'three';

const TWO_PI = Math.PI * 2;
/** Hard upper clamp on integration step so springs can never explode on frame hiccups. */
const MAX_SPRING_DT = 0.033;
/** Target maximum phase advance (omega * h) per substep for crisp underdamped accuracy. */
const MAX_OMEGA_STEP = 0.25;
/** Upper bound on substeps per update call so worst-case cost remains strictly O(1). */
const MAX_SUBSTEPS = 8;
/** Hard ceiling on quaternion angular velocity (rad/s) for numerical stability. */
const MAX_ANGULAR_SPEED = 200.0;
const MAX_ANGULAR_SPEED_SQ = MAX_ANGULAR_SPEED * MAX_ANGULAR_SPEED;
/** Hard ceiling on per-substep rotation angle (rad) to prevent aliasing/wraparound. */
const MAX_STEP_ANGLE = 1.5;

const EPSILON = 1e-6;
const EPSILON_SQ = 1e-12;
const DENORMAL_EPS = 1e-12;
const DENORMAL_EPS_SQ = 1e-24;

// Pre-allocated scratch math objects for zero-allocation bone orientation.
const _rotMat4 = new THREE.Matrix4();
const _worldQuat = new THREE.Quaternion();
const _parentQuat = new THREE.Quaternion();

/**
 * Numerically stable second-order harmonic oscillator spring for a scalar value.
 * Uses implicitly-stabilized semi-implicit Euler integration with adaptive substepping
 * and clamped `dt <= 0.033` so it remains unconditionally stable across all frequencies
 * and damping ratios without per-frame allocations.
 */
export class SpringScalar {
  value: number;
  velocity: number;

  constructor(initial = 0) {
    this.value = Number.isFinite(initial) ? initial : 0;
    this.velocity = 0;
  }

  reset(v: number): void {
    this.value = Number.isFinite(v) ? v : 0;
    this.velocity = 0;
  }

  update(target: number, freqHz: number, damping: number, dt: number): number {
    if (dt <= 0 || !Number.isFinite(dt) || !Number.isFinite(target)) {
      return this.value;
    }

    const clampedDt = dt > MAX_SPRING_DT ? MAX_SPRING_DT : dt;
    const f = Number.isFinite(freqHz) && freqHz > 0 ? freqHz : 0;
    if (f === 0) {
      this.value += this.velocity * clampedDt;
      return this.value;
    }

    const zeta = Number.isFinite(damping) && damping > 0 ? damping : 0;
    const omega = TWO_PI * f;
    const omegaSq = omega * omega;
    const twoZetaOmega = 2 * zeta * omega;

    const omegaDt = omega * clampedDt;
    const steps =
      omegaDt > MAX_OMEGA_STEP
        ? Math.min(MAX_SUBSTEPS, Math.ceil(omegaDt / MAX_OMEGA_STEP))
        : 1;
    const h = clampedDt / steps;
    const hOmegaSq = h * omegaSq;
    const invDet = 1 / (1 + twoZetaOmega * h + h * hOmegaSq);

    let val = Number.isFinite(this.value) ? this.value : target;
    let vel = Number.isFinite(this.velocity) ? this.velocity : 0;

    for (let i = 0; i < steps; i++) {
      vel = (vel + hOmegaSq * (target - val)) * invDet;
      val += vel * h;
    }

    if (Math.abs(target - val) < DENORMAL_EPS && Math.abs(vel) < DENORMAL_EPS) {
      val = target;
      vel = 0;
    }

    this.value = val;
    this.velocity = vel;
    return val;
  }
}

/**
 * Numerically stable second-order harmonic oscillator spring for a 3D vector.
 * Operates purely in scalar registers with zero heap allocations per frame.
 */
export class SpringVec3 {
  readonly value: THREE.Vector3;
  readonly velocity: THREE.Vector3;

  constructor(initial?: THREE.Vector3) {
    this.value = initial ? initial.clone() : new THREE.Vector3();
    this.velocity = new THREE.Vector3();
  }

  reset(v: THREE.Vector3): void {
    this.value.copy(v);
    this.velocity.set(0, 0, 0);
  }

  update(target: THREE.Vector3, freqHz: number, damping: number, dt: number): THREE.Vector3 {
    if (dt <= 0 || !Number.isFinite(dt)) {
      return this.value;
    }

    const tx = target.x;
    const ty = target.y;
    const tz = target.z;
    if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) {
      return this.value;
    }

    const clampedDt = dt > MAX_SPRING_DT ? MAX_SPRING_DT : dt;
    const f = Number.isFinite(freqHz) && freqHz > 0 ? freqHz : 0;
    if (f === 0) {
      this.value.x += this.velocity.x * clampedDt;
      this.value.y += this.velocity.y * clampedDt;
      this.value.z += this.velocity.z * clampedDt;
      return this.value;
    }

    const zeta = Number.isFinite(damping) && damping > 0 ? damping : 0;
    const omega = TWO_PI * f;
    const omegaSq = omega * omega;
    const twoZetaOmega = 2 * zeta * omega;

    const omegaDt = omega * clampedDt;
    const steps =
      omegaDt > MAX_OMEGA_STEP
        ? Math.min(MAX_SUBSTEPS, Math.ceil(omegaDt / MAX_OMEGA_STEP))
        : 1;
    const h = clampedDt / steps;
    const hOmegaSq = h * omegaSq;
    const invDet = 1 / (1 + twoZetaOmega * h + h * hOmegaSq);

    let px = Number.isFinite(this.value.x) ? this.value.x : tx;
    let py = Number.isFinite(this.value.y) ? this.value.y : ty;
    let pz = Number.isFinite(this.value.z) ? this.value.z : tz;
    let vx = Number.isFinite(this.velocity.x) ? this.velocity.x : 0;
    let vy = Number.isFinite(this.velocity.y) ? this.velocity.y : 0;
    let vz = Number.isFinite(this.velocity.z) ? this.velocity.z : 0;

    for (let i = 0; i < steps; i++) {
      vx = (vx + hOmegaSq * (tx - px)) * invDet;
      vy = (vy + hOmegaSq * (ty - py)) * invDet;
      vz = (vz + hOmegaSq * (tz - pz)) * invDet;
      px += vx * h;
      py += vy * h;
      pz += vz * h;
    }

    const errSq = (tx - px) * (tx - px) + (ty - py) * (ty - py) + (tz - pz) * (tz - pz);
    const velSq = vx * vx + vy * vy + vz * vz;
    if (errSq < DENORMAL_EPS_SQ && velSq < DENORMAL_EPS_SQ) {
      px = tx;
      py = ty;
      pz = tz;
      vx = 0;
      vy = 0;
      vz = 0;
    }

    this.value.set(px, py, pz);
    this.velocity.set(vx, vy, vz);
    return this.value;
  }
}

/**
 * Numerically stable SO(3) second-order harmonic oscillator spring for unit quaternions.
 * Computes exact shortest-arc logarithmic angular error in tangent space, applies
 * implicitly-stabilized semi-implicit Euler integration to `angVel`, and advances
 * `value` via the exact quaternion exponential map with zero gimbal lock and zero allocations.
 */
export class SpringQuat {
  readonly value: THREE.Quaternion;
  readonly angVel: THREE.Vector3;

  constructor(initial?: THREE.Quaternion) {
    this.value = initial ? initial.clone().normalize() : new THREE.Quaternion();
    this.angVel = new THREE.Vector3();
  }

  reset(q: THREE.Quaternion): void {
    this.value.copy(q).normalize();
    this.angVel.set(0, 0, 0);
  }

  update(target: THREE.Quaternion, freqHz: number, damping: number, dt: number): THREE.Quaternion {
    if (dt <= 0 || !Number.isFinite(dt)) {
      return this.value;
    }

    // Normalize target safely into local registers (handles unnormalized inputs & aliasing).
    let tx = target.x;
    let ty = target.y;
    let tz = target.z;
    let tw = target.w;
    const tLenSq = tx * tx + ty * ty + tz * tz + tw * tw;
    if (!Number.isFinite(tLenSq) || tLenSq < EPSILON_SQ) {
      return this.value;
    }
    const invTLen = 1 / Math.sqrt(tLenSq);
    tx *= invTLen;
    ty *= invTLen;
    tz *= invTLen;
    tw *= invTLen;

    let qx = this.value.x;
    let qy = this.value.y;
    let qz = this.value.z;
    let qw = this.value.w;
    const qLenSq = qx * qx + qy * qy + qz * qz + qw * qw;
    if (!Number.isFinite(qLenSq) || qLenSq < EPSILON_SQ) {
      qx = 0;
      qy = 0;
      qz = 0;
      qw = 1;
    } else if (Math.abs(qLenSq - 1) > 1e-6) {
      const invQLen = 1 / Math.sqrt(qLenSq);
      qx *= invQLen;
      qy *= invQLen;
      qz *= invQLen;
      qw *= invQLen;
    }

    let wx = Number.isFinite(this.angVel.x) ? this.angVel.x : 0;
    let wy = Number.isFinite(this.angVel.y) ? this.angVel.y : 0;
    let wz = Number.isFinite(this.angVel.z) ? this.angVel.z : 0;

    const clampedDt = dt > MAX_SPRING_DT ? MAX_SPRING_DT : dt;
    const f = Number.isFinite(freqHz) && freqHz > 0 ? freqHz : 0;

    if (f === 0) {
      // Zero restoring stiffness: coast cleanly along clamped angular velocity with normalized axis.
      const wSqCoast = wx * wx + wy * wy + wz * wz;
      if (wSqCoast > MAX_ANGULAR_SPEED_SQ) {
        const invW = MAX_ANGULAR_SPEED / Math.sqrt(wSqCoast);
        wx *= invW;
        wy *= invW;
        wz *= invW;
        this.angVel.set(wx, wy, wz);
      }
      const phx = wx * clampedDt;
      const phy = wy * clampedDt;
      const phz = wz * clampedDt;
      const phiSq = phx * phx + phy * phy + phz * phz;
      if (phiSq > DENORMAL_EPS_SQ) {
        let sx: number;
        let sy: number;
        let sz: number;
        let sw: number;
        if (phiSq > 1e-10) {
          const phi = Math.sqrt(phiSq);
          const invPhi = 1 / phi;
          // Explicit unit-length rotation axis before applying (clamped) step angle.
          const ax = phx * invPhi;
          const ay = phy * invPhi;
          const az = phz * invPhi;
          const stepAngle = phi > MAX_STEP_ANGLE ? MAX_STEP_ANGLE : phi;
          const halfPhi = 0.5 * stepAngle;
          const sinHalf = Math.sin(halfPhi);
          sx = ax * sinHalf;
          sy = ay * sinHalf;
          sz = az * sinHalf;
          sw = Math.cos(halfPhi);
        } else {
          const s = 0.5 - phiSq * (1 / 48);
          sx = phx * s;
          sy = phy * s;
          sz = phz * s;
          sw = 1 - phiSq * 0.125;
        }
        const nx = sw * qx + sx * qw + sy * qz - sz * qy;
        const ny = sw * qy - sx * qz + sy * qw + sz * qx;
        const nz = sw * qz + sx * qy - sy * qx + sz * qw;
        const nw = sw * qw - sx * qx - sy * qy - sz * qz;
        const nLenSq = nx * nx + ny * ny + nz * nz + nw * nw;
        if (nLenSq > EPSILON_SQ) {
          const invLen = 1 / Math.sqrt(nLenSq);
          this.value.set(nx * invLen, ny * invLen, nz * invLen, nw * invLen);
        }
      }
      return this.value;
    }

    const zeta = Number.isFinite(damping) && damping > 0 ? damping : 0;
    const omega = TWO_PI * f;
    const omegaSq = omega * omega;
    const twoZetaOmega = 2 * zeta * omega;

    const omegaDt = omega * clampedDt;
    const steps =
      omegaDt > MAX_OMEGA_STEP
        ? Math.min(MAX_SUBSTEPS, Math.ceil(omegaDt / MAX_OMEGA_STEP))
        : 1;
    const h = clampedDt / steps;
    const hOmegaSq = h * omegaSq;
    const invDet = 1 / (1 + twoZetaOmega * h + h * hOmegaSq);

    for (let i = 0; i < steps; i++) {
      // Relative rotation delta = target * inverse(q) in parent/world frame.
      let dx = -tw * qx + tx * qw - ty * qz + tz * qy;
      let dy = -tw * qy + tx * qz + ty * qw - tz * qx;
      let dz = -tw * qz - tx * qy + ty * qx + tz * qw;
      let dw = tw * qw + tx * qx + ty * qy + tz * qz;

      // Shortest-arc hemisphere enforcement (q and -q represent identical SO(3) rotation).
      if (dw < 0) {
        dx = -dx;
        dy = -dy;
        dz = -dz;
        dw = -dw;
      }

      // Logarithmic map log(delta): exact rotation error vector in radians.
      const sinHalf = Math.sqrt(dx * dx + dy * dy + dz * dz);
      let scale: number;
      if (sinHalf > EPSILON) {
        scale = (2 * Math.atan2(sinHalf, dw)) / sinHalf;
      } else {
        scale = dw > EPSILON ? 2 / dw : 2;
      }
      const ex = dx * scale;
      const ey = dy * scale;
      const ez = dz * scale;

      // Implicitly-stabilized semi-implicit angular velocity update.
      wx = (wx + hOmegaSq * ex) * invDet;
      wy = (wy + hOmegaSq * ey) * invDet;
      wz = (wz + hOmegaSq * ez) * invDet;

      // Clamp extreme angular speed cleanly BEFORE building normalized step axis.
      const wSqStep = wx * wx + wy * wy + wz * wz;
      if (wSqStep > MAX_ANGULAR_SPEED_SQ) {
        const invW = MAX_ANGULAR_SPEED / Math.sqrt(wSqStep);
        wx *= invW;
        wy *= invW;
        wz *= invW;
      }

      // Exact exponential map integration with explicitly normalized rotation axis:
      // q_next = exp(0.5 * stepAngle * unitAxis) * q.
      const phx = wx * h;
      const phy = wy * h;
      const phz = wz * h;
      const phiSq = phx * phx + phy * phy + phz * phz;

      let sx: number;
      let sy: number;
      let sz: number;
      let sw: number;
      if (phiSq > 1e-10) {
        const phi = Math.sqrt(phiSq);
        const invPhi = 1 / phi;
        const ax = phx * invPhi;
        const ay = phy * invPhi;
        const az = phz * invPhi;
        const stepAngle = phi > MAX_STEP_ANGLE ? MAX_STEP_ANGLE : phi;
        const halfPhi = 0.5 * stepAngle;
        const sinHalf = Math.sin(halfPhi);
        sx = ax * sinHalf;
        sy = ay * sinHalf;
        sz = az * sinHalf;
        sw = Math.cos(halfPhi);
      } else {
        const s = 0.5 - phiSq * (1 / 48);
        sx = phx * s;
        sy = phy * s;
        sz = phz * s;
        sw = 1 - phiSq * 0.125;
      }

      const nx = sw * qx + sx * qw + sy * qz - sz * qy;
      const ny = sw * qy - sx * qz + sy * qw + sz * qx;
      const nz = sw * qz + sx * qy - sy * qx + sz * qw;
      const nw = sw * qw - sx * qx - sy * qy - sz * qz;

      const nLenSq = nx * nx + ny * ny + nz * nz + nw * nw;
      if (nLenSq > EPSILON_SQ) {
        const invLen = 1 / Math.sqrt(nLenSq);
        qx = nx * invLen;
        qy = ny * invLen;
        qz = nz * invLen;
        qw = nw * invLen;
      }
    }

    // Denormal / tiny-residual settle check.
    const dot = Math.abs(tx * qx + ty * qy + tz * qz + tw * qw);
    const wSq = wx * wx + wy * wy + wz * wz;
    if (1 - dot < 1e-12 && wSq < DENORMAL_EPS_SQ) {
      const sign = tx * qx + ty * qy + tz * qz + tw * qw < 0 ? -1 : 1;
      qx = tx * sign;
      qy = ty * sign;
      qz = tz * sign;
      qw = tw * sign;
      wx = 0;
      wy = 0;
      wz = 0;
    }

    this.value.set(qx, qy, qz, qw);
    this.angVel.set(wx, wy, wz);
    return this.value;
  }
}

/**
 * Exact analytical Law-of-Cosines two-bone IK solver.
 * Solves for the mid joint (elbow / knee) and clamped end joint (wrist / ankle) positions
 * in world space with zero heap allocations and full degenerate/reach-limit safety.
 */
export function solveTwoBoneIK(
  rootPos: THREE.Vector3,
  targetPos: THREE.Vector3,
  polePos: THREE.Vector3,
  upperLen: number,
  lowerLen: number,
  outMidPos: THREE.Vector3,
  outEndPos: THREE.Vector3
): void {
  const ax = rootPos.x;
  const ay = rootPos.y;
  const az = rootPos.z;
  const l1 = Number.isFinite(upperLen) && upperLen > EPSILON ? upperLen : EPSILON;
  const l2 = Number.isFinite(lowerLen) && lowerLen > EPSILON ? lowerLen : EPSILON;

  const dx = targetPos.x - ax;
  const dy = targetPos.y - ay;
  const dz = targetPos.z - az;
  const distSq = dx * dx + dy * dy + dz * dz;

  const px = polePos.x - ax;
  const py = polePos.y - ay;
  const pz = polePos.z - az;

  // Unit direction from root to target (with safe fallback when target coincides with root).
  let ux: number;
  let uy: number;
  let uz: number;
  const dist = Number.isFinite(distSq) ? Math.sqrt(distSq) : 0;

  if (dist > EPSILON) {
    const invDist = 1 / dist;
    ux = dx * invDist;
    uy = dy * invDist;
    uz = dz * invDist;
  } else {
    ux = 0;
    uy = -1;
    uz = 0;
  }

  // Project pole vector orthogonal to root->target to define the limb bend plane.
  const proj = px * ux + py * uy + pz * uz;
  let bx = px - proj * ux;
  let by = py - proj * uy;
  let bz = pz - proj * uz;
  let bLenSq = bx * bx + by * by + bz * bz;

  if (Number.isFinite(bLenSq) && bLenSq > EPSILON_SQ) {
    const invBLen = 1 / Math.sqrt(bLenSq);
    bx *= invBLen;
    by *= invBLen;
    bz *= invBLen;
  } else {
    // Deterministic perpendicular fallback when pole is collinear with root->target.
    if (Math.abs(uy) < 0.99) {
      // (0, 1, 0) x u = (uz, 0, -ux)
      bx = uz;
      by = 0;
      bz = -ux;
    } else {
      // (0, 0, 1) x u = (-uy, ux, 0)
      bx = -uy;
      by = ux;
      bz = 0;
    }
    bLenSq = bx * bx + by * by + bz * bz;
    const invBLen = 1 / Math.sqrt(bLenSq);
    bx *= invBLen;
    by *= invBLen;
    bz *= invBLen;
  }

  const dMax = l1 + l2;
  const dMin = Math.abs(l1 - l2);

  // Over-extended target: straighten cleanly along target direction.
  if (dist >= dMax) {
    outMidPos.set(ax + ux * l1, ay + uy * l1, az + uz * l1);
    outEndPos.set(ax + ux * dMax, ay + uy * dMax, az + uz * dMax);
    return;
  }

  // Collapsed / under-minimum reach target: fold cleanly preserving exact segment lengths.
  if (dist <= dMin) {
    if (dMin <= EPSILON) {
      // Equal segment lengths with target on root: fold out along pole direction and back.
      outMidPos.set(ax + bx * l1, ay + by * l1, az + bz * l1);
      outEndPos.set(ax, ay, az);
    } else if (l1 >= l2) {
      outMidPos.set(ax + ux * l1, ay + uy * l1, az + uz * l1);
      outEndPos.set(ax + ux * dMin, ay + uy * dMin, az + uz * dMin);
    } else {
      outMidPos.set(ax - ux * l1, ay - uy * l1, az - uz * l1);
      outEndPos.set(ax + ux * dMin, ay + uy * dMin, az + uz * dMin);
    }
    return;
  }

  // Exact Law of Cosines in the (u, b) bend plane:
  // l2^2 = l1^2 + dist^2 - 2 * l1 * dist * cos(alpha)
  let cosAlpha = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
  if (cosAlpha > 1) {
    cosAlpha = 1;
  } else if (cosAlpha < -1) {
    cosAlpha = -1;
  }
  const sinAlpha = Math.sqrt(1 - cosAlpha * cosAlpha);

  const along = l1 * cosAlpha;
  const perp = l1 * sinAlpha;

  outMidPos.set(
    ax + ux * along + bx * perp,
    ay + uy * along + by * perp,
    az + uz * along + bz * perp
  );
  outEndPos.set(ax + ux * dist, ay + uy * dist, az + uz * dist);
}

/**
 * Orients a `THREE.Bone` so its local `restLocalAxis` (default `+Y`) aligns with `worldDir`
 * while stabilizing roll/twist toward `worldUpHint`, converted into the bone's parent-local
 * quaternion space with zero gimbal lock and zero heap allocations.
 *
 * Updates `bone.matrix` and `bone.matrixWorld` immediately so chained calls along a skeletal
 * hierarchy (`upperArm -> foreArm -> hand`) read up-to-date parent transforms in the same frame.
 */
export function orientBoneAlongDir(
  bone: THREE.Bone,
  worldDir: THREE.Vector3,
  worldUpHint: THREE.Vector3,
  restLocalAxis?: THREE.Vector3
): void {
  const wdx = worldDir.x;
  const wdy = worldDir.y;
  const wdz = worldDir.z;
  const wdLenSq = wdx * wdx + wdy * wdy + wdz * wdz;
  if (!Number.isFinite(wdLenSq) || wdLenSq < EPSILON_SQ) {
    return;
  }

  // 1. Build right-handed orthonormal world target basis [u_w, v_w, w_w].
  const invWdLen = 1 / Math.sqrt(wdLenSq);
  const uwx = wdx * invWdLen;
  const uwy = wdy * invWdLen;
  const uwz = wdz * invWdLen;

  let hx = worldUpHint.x;
  let hy = worldUpHint.y;
  let hz = worldUpHint.z;
  let vwx = hx - (hx * uwx + hy * uwy + hz * uwz) * uwx;
  let vwy = hy - (hx * uwx + hy * uwy + hz * uwz) * uwy;
  let vwz = hz - (hx * uwx + hy * uwy + hz * uwz) * uwz;
  let vwLenSq = vwx * vwx + vwy * vwy + vwz * vwz;

  if (!Number.isFinite(vwLenSq) || vwLenSq < EPSILON_SQ) {
    // Fallback hint when worldUpHint is zero or collinear with worldDir.
    if (Math.abs(uwy) < 0.99) {
      hx = 0;
      hy = 1;
      hz = 0;
    } else {
      hx = 0;
      hy = 0;
      hz = 1;
    }
    const dot = hx * uwx + hy * uwy + hz * uwz;
    vwx = hx - dot * uwx;
    vwy = hy - dot * uwy;
    vwz = hz - dot * uwz;
    vwLenSq = vwx * vwx + vwy * vwy + vwz * vwz;
  }

  const invVwLen = 1 / Math.sqrt(vwLenSq);
  vwx *= invVwLen;
  vwy *= invVwLen;
  vwz *= invVwLen;

  // w_w = u_w x v_w
  const wwx = uwy * vwz - uwz * vwy;
  const wwy = uwz * vwx - uwx * vwz;
  const wwz = uwx * vwy - uwy * vwx;

  // 2. Build matching right-handed orthonormal local rest basis [u_l, v_l, w_l].
  let ulx = 0;
  let uly = 1;
  let ulz = 0;
  if (restLocalAxis !== undefined) {
    const rLenSq =
      restLocalAxis.x * restLocalAxis.x +
      restLocalAxis.y * restLocalAxis.y +
      restLocalAxis.z * restLocalAxis.z;
    if (Number.isFinite(rLenSq) && rLenSq > EPSILON_SQ) {
      const invRLen = 1 / Math.sqrt(rLenSq);
      ulx = restLocalAxis.x * invRLen;
      uly = restLocalAxis.y * invRLen;
      ulz = restLocalAxis.z * invRLen;
    }
  }

  // Secondary local axis: project +Y (or +Z when rest axis is vertical) orthogonal to u_l.
  let lhx: number;
  let lhy: number;
  let lhz: number;
  if (Math.abs(uly) < 0.99) {
    lhx = 0;
    lhy = 1;
    lhz = 0;
  } else {
    lhx = 0;
    lhy = 0;
    lhz = 1;
  }
  const lDot = lhx * ulx + lhy * uly + lhz * ulz;
  let vlx = lhx - lDot * ulx;
  let vly = lhy - lDot * uly;
  let vlz = lhz - lDot * ulz;
  const invVlLen = 1 / Math.sqrt(vlx * vlx + vly * vly + vlz * vlz);
  vlx *= invVlLen;
  vly *= invVlLen;
  vlz *= invVlLen;

  // w_l = u_l x v_l
  const wlx = uly * vlz - ulz * vly;
  const wly = ulz * vlx - ulx * vlz;
  const wlz = ulx * vly - uly * vlx;

  // 3. Exact proper rotation matrix R_world = M_world * M_local^T (det = +1).
  const r00 = uwx * ulx + vwx * vlx + wwx * wlx;
  const r01 = uwx * uly + vwx * vly + wwx * wly;
  const r02 = uwx * ulz + vwx * vlz + wwx * wlz;

  const r10 = uwy * ulx + vwy * vlx + wwy * wlx;
  const r11 = uwy * uly + vwy * vly + wwy * wly;
  const r12 = uwy * ulz + vwy * vlz + wwy * wlz;

  const r20 = uwz * ulx + vwz * vlx + wwz * wlx;
  const r21 = uwz * uly + vwz * vly + wwz * wly;
  const r22 = uwz * ulz + vwz * vlz + wwz * wlz;

  _rotMat4.set(
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    0, 0, 0, 1
  );
  _worldQuat.setFromRotationMatrix(_rotMat4);

  // 4. Convert world rotation to parent-local space: q_local = q_parent^-1 * q_world.
  const parent = bone.parent;
  if (parent !== null) {
    parent.getWorldQuaternion(_parentQuat);
    _parentQuat.invert();
    bone.quaternion.multiplyQuaternions(_parentQuat, _worldQuat);
  } else {
    bone.quaternion.copy(_worldQuat);
  }
  bone.quaternion.normalize();

  // Keep bone's immediate matrixWorld current while preserving matrixWorldNeedsUpdate
  // so subsequent scene-graph updates still propagate to child bones.
  bone.updateMatrix();
  if (parent !== null) {
    bone.matrixWorld.multiplyMatrices(parent.matrixWorld, bone.matrix);
  } else {
    bone.matrixWorld.copy(bone.matrix);
  }
}
