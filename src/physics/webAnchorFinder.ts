import * as THREE from 'three';
import type {
  BuildingCollider,
  HandSide,
  PointLaunchTarget,
  SpatialWorldQuery,
} from '../types';

export interface WebAnchorCandidate {
  found: boolean;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
  idealRopeLength: number;
  buildingId: number;
}

// ---------------------------------------------------------------------------
// Insomniac Geometric Web-Anchor Constants
// ---------------------------------------------------------------------------

/** Forward search center offset along horizontal look direction (meters). */
const SWING_SEARCH_LEAD_M = 58.0;
/** Forward search center offset for widened clearing pass (meters). */
const SWING_WIDENED_LEAD_M = 28.0;
/** Primary horizontal search radius around forward-shifted center (meters). */
const SWING_PRIMARY_RADIUS_M = 150.0;
/** Widened horizontal search radius for open clearings like Central Park Great Lawn (meters). */
const SWING_WIDENED_RADIUS_M = 175.0;
/** Hard cap on maximum swing anchor distance from player (never snag 240-280m distant towers!). */
const SWING_MAX_ANCHOR_DIST_M = 175.0;

/** Preferred lateral swing angle window off lookForward (10°..48°). */
const IDEAL_SIDE_MIN_RAD = (10.0 * Math.PI) / 180;
const IDEAL_SIDE_MAX_RAD = (48.0 * Math.PI) / 180;
const IDEAL_SIDE_PEAK_RAD = (26.0 * Math.PI) / 180;

/** Maximum lateral angle accepted in primary and widened swing searches. */
const PRIMARY_MAX_LATERAL_RAD = (74.0 * Math.PI) / 180;
const WIDENED_MAX_LATERAL_RAD = (86.0 * Math.PI) / 180;

/** Minimum natural pendulum arc clearance above street/water surface (meters). */
const MIN_STREET_CLEARANCE_M = 3.5;
/** Physical lower bound on rope rest length to prevent degenerate ultra-short swings. */
const MIN_ROPE_LENGTH_M = 6.5;
/** Upper bound on rope rest length so very distant park-edge anchors remain responsive. */
const MAX_ROPE_LENGTH_M = 148.0;

/** Default VR aim raycast & cone-assist max distance (meters). */
const DEFAULT_VR_MAX_DIST_M = 190.0;
/** Gentle 6° cone-assist half-angle for VR corner/cornice graze snapping. */
const VR_CONE_ANGLE_RAD = (6.0 * Math.PI) / 180;
const VR_COS_CONE_MAX = Math.cos(VR_CONE_ANGLE_RAD);
const VR_TAN_CONE_MAX = Math.tan(VR_CONE_ANGLE_RAD);

/** Point-launch target distance range (12m..115m) and screen-center NDC window. */
const POINT_LAUNCH_MIN_DIST_M = 12.0;
const POINT_LAUNCH_MAX_DIST_M = 115.0;
const POINT_LAUNCH_MAX_NDC_X = 0.58;
const POINT_LAUNCH_MAX_NDC_Y = 0.52;
const POINT_LAUNCH_MAX_NDC_RADIUS = 0.62;

/** Fixed shortlist capacities (zero-allocation pools). */
const SWING_SHORTLIST_CAPACITY = 12;
const VR_SHORTLIST_CAPACITY = 8;
const LAUNCH_SHORTLIST_CAPACITY = 8;
/** Ring pool size for returned WebAnchorCandidate instances (safe for dual-hand calls + zero GC). */
const RESULT_POOL_SIZE = 8;

// ---------------------------------------------------------------------------
// Internal Pre-Allocated Shortlist Records
// ---------------------------------------------------------------------------

interface SwingShortlistItem {
  score: number;
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  dist3D: number;
  buildingId: number;
}

interface VrConeShortlistItem {
  score: number;
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  dist3D: number;
  buildingId: number;
}

interface LaunchShortlistItem {
  score: number;
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  screenX: number;
  screenY: number;
  distance: number;
  kind: PointLaunchTarget['kind'];
}

// ---------------------------------------------------------------------------
// Zero-Allocation Geometry Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Signed double-area of a 2D XZ polygon ring: sum(x_i * z_{i+1} - x_{i+1} * z_i).
 * Matches TileStreamManager & LandmarkManager winding conventions:
 * area2 > 0 => outward edge normal for (A -> B) is (+dz/len, -dx/len).
 */
function computeRingArea2(ring: Float32Array, vertexCount: number): number {
  let area2 = 0;
  for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
    area2 += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
  }
  return area2;
}

/**
 * Resolves a valid closed polygon ring for a collider, falling back to a
 * pre-allocated AABB rectangle buffer if an external collider omitted explicit vertices.
 */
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
    b.maxX - b.minX < 0.1 ||
    b.maxZ - b.minZ < 0.1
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

/**
 * Computes the closest parameter u in [0, 1] on 3D segment P0->P1 to unit ray (O, D).
 */
function closestSegmentParamToRay(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  p0x: number,
  p0y: number,
  p0z: number,
  ex: number,
  ey: number,
  ez: number
): number {
  const c = ex * ex + ey * ey + ez * ez;
  if (c < 1e-8) return 0;

  const w0x = ox - p0x;
  const w0y = oy - p0y;
  const w0z = oz - p0z;

  const b = dx * ex + dy * ey + dz * ez;
  const d = dx * w0x + dy * w0y + dz * w0z;
  const e = ex * w0x + ey * w0y + ez * w0z;

  const denom = c - b * b;
  if (denom > 1e-7) {
    const s = (b * e - c * d) / denom;
    if (s < 0) {
      // Closest point is behind ray origin; clamp ray to s = 0
      return clamp(e / c, 0, 1);
    }
    return clamp((e - b * d) / denom, 0, 1);
  }
  // Ray nearly parallel to segment: pick point closest to ray origin clamped to segment
  return clamp(e / c, 0, 1);
}

function createEmptyCandidate(): WebAnchorCandidate {
  return {
    found: false,
    point: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    distance: 0,
    idealRopeLength: 0,
    buildingId: -1,
  };
}

// ---------------------------------------------------------------------------
// WebAnchorFinder
// ---------------------------------------------------------------------------

export class WebAnchorFinder {
  // Pre-allocated spatial query buffers (zero per-frame GC)
  private readonly buildingBuf: BuildingCollider[] = [];
  private readonly vrBuildingBuf: BuildingCollider[] = [];
  private readonly fallbackRing = new Float32Array(8);

  // Pre-allocated ring pools for returned WebAnchorCandidate instances
  private readonly swingResultPool: WebAnchorCandidate[];
  private swingResultCursor = 0;
  private readonly vrResultPool: WebAnchorCandidate[];
  private vrResultCursor = 0;

  // Pre-allocated Top-K shortlist pools
  private readonly swingShortlist: SwingShortlistItem[];
  private swingShortlistCount = 0;

  private readonly vrShortlist: VrConeShortlistItem[];
  private vrShortlistCount = 0;

  private readonly launchShortlist: LaunchShortlistItem[];
  private launchShortlistCount = 0;

  // Pre-allocated scratch vectors for zero-allocation math
  private readonly _rayOrigin = new THREE.Vector3();
  private readonly _rayDir = new THREE.Vector3();
  private readonly _camSpace = new THREE.Vector3();
  private readonly _ndc = new THREE.Vector3();
  private readonly _camPos = new THREE.Vector3();
  private readonly _flatFwdVec = new THREE.Vector3();
  private readonly _lastLaunchPos = new THREE.Vector3();
  private hasLastLaunch = false;

  constructor() {
    this.swingResultPool = new Array(RESULT_POOL_SIZE);
    this.vrResultPool = new Array(RESULT_POOL_SIZE);
    for (let i = 0; i < RESULT_POOL_SIZE; i++) {
      this.swingResultPool[i] = createEmptyCandidate();
      this.vrResultPool[i] = createEmptyCandidate();
    }

    this.swingShortlist = new Array(SWING_SHORTLIST_CAPACITY);
    for (let i = 0; i < SWING_SHORTLIST_CAPACITY; i++) {
      this.swingShortlist[i] = {
        score: -Infinity,
        px: 0,
        py: 0,
        pz: 0,
        nx: 0,
        ny: 0,
        nz: 1,
        dist3D: 0,
        buildingId: -1,
      };
    }

    this.vrShortlist = new Array(VR_SHORTLIST_CAPACITY);
    for (let i = 0; i < VR_SHORTLIST_CAPACITY; i++) {
      this.vrShortlist[i] = {
        score: -Infinity,
        px: 0,
        py: 0,
        pz: 0,
        nx: 0,
        ny: 0,
        nz: 1,
        dist3D: 0,
        buildingId: -1,
      };
    }

    this.launchShortlist = new Array(LAUNCH_SHORTLIST_CAPACITY);
    for (let i = 0; i < LAUNCH_SHORTLIST_CAPACITY; i++) {
      this.launchShortlist[i] = {
        score: -Infinity,
        px: 0,
        py: 0,
        pz: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        screenX: 0,
        screenY: 0,
        distance: 0,
        kind: 'rooftop-corner',
      };
    }
  }

  // -------------------------------------------------------------------------
  // 1. Insomniac Geometric Pendulum Swing Anchor Finder
  // -------------------------------------------------------------------------

  findSwingAnchor(
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    lookForward: THREE.Vector3,
    side: HandSide,
    world: SpatialWorldQuery
  ): WebAnchorCandidate {
    const result = this.acquireSwingResult();

    // 1. Derive clean horizontal forward & right basis vectors (handles steep vertical dives)
    let flatFwdX = lookForward.x;
    let flatFwdZ = lookForward.z;
    let lookHorizLen = Math.hypot(flatFwdX, flatFwdZ);

    const velHorizLen = Math.hypot(playerVel.x, playerVel.z);
    if (lookHorizLen < 0.08) {
      if (velHorizLen > 0.5) {
        flatFwdX = playerVel.x / velHorizLen;
        flatFwdZ = playerVel.z / velHorizLen;
      } else {
        flatFwdX = 0;
        flatFwdZ = -1;
      }
    } else {
      flatFwdX /= lookHorizLen;
      flatFwdZ /= lookHorizLen;
      // Smoothly stabilize nose-dive look direction using horizontal travel velocity
      if (lookHorizLen < 0.25 && velHorizLen > 2.5) {
        const blend = (0.25 - lookHorizLen) / 0.17;
        const vnx = playerVel.x / velHorizLen;
        const vnz = playerVel.z / velHorizLen;
        flatFwdX = flatFwdX * (1 - blend) + vnx * blend;
        flatFwdZ = flatFwdZ * (1 - blend) + vnz * blend;
        const norm = Math.hypot(flatFwdX, flatFwdZ);
        if (norm > 1e-5) {
          flatFwdX /= norm;
          flatFwdZ /= norm;
        }
      }
    }

    // Right-handed Three.js basis: flatForward x +Y = (-flatFwdZ, 0, flatFwdX)
    const rightX = -flatFwdZ;
    const rightZ = flatFwdX;
    const sideSign = side === 'right' ? 1 : -1;

    // Ground/water baseline under player (water surface is y = 0)
    const rawGroundY = world.getGroundHeight(playerPos.x, playerPos.z);
    const groundY = Math.max(0, rawGroundY);
    const velFwd = playerVel.x * flatFwdX + playerVel.z * flatFwdZ;

    // Forward-shifted search center: playerPos + flatForward * 58
    const searchCenterX = playerPos.x + flatFwdX * SWING_SEARCH_LEAD_M;
    const searchCenterZ = playerPos.z + flatFwdZ * SWING_SEARCH_LEAD_M;

    // 2. Primary geometric pass: 175m radius around forward-shifted search center
    const primaryCount = world.queryBuildingsNear(
      searchCenterX,
      searchCenterZ,
      SWING_PRIMARY_RADIUS_M,
      this.buildingBuf
    );

    if (primaryCount > 0) {
      this.collectSwingBuildingCandidates(
        playerPos,
        velFwd,
        flatFwdX,
        flatFwdZ,
        rightX,
        rightZ,
        sideSign,
        groundY,
        primaryCount,
        false
      );

      if (this.resolveSwingShortlistWithLOS(playerPos, playerVel, world, result)) {
        return result;
      }
    }

    // 3. Widened pass capped cleanly to 175m (catches flanking 5th Ave / CPW towers or tall park canopies
    //    when swinging across Central Park Great Lawn, wide plazas, or waterfront approaches,
    //    while NEVER snagging 240-280m distant skyscrapers)
    const widenedCenterX = playerPos.x + flatFwdX * SWING_WIDENED_LEAD_M;
    const widenedCenterZ = playerPos.z + flatFwdZ * SWING_WIDENED_LEAD_M;
    const widenedCount = world.queryBuildingsNear(
      widenedCenterX,
      widenedCenterZ,
      SWING_WIDENED_RADIUS_M,
      this.buildingBuf
    );

    if (widenedCount > 0) {
      this.collectSwingBuildingCandidates(
        playerPos,
        velFwd,
        flatFwdX,
        flatFwdZ,
        rightX,
        rightZ,
        sideSign,
        groundY,
        widenedCount,
        true
      );

      if (this.resolveSwingShortlistWithLOS(playerPos, playerVel, world, result)) {
        return result;
      }
    }

    // 4. Secondary real-geometry fallback: check elevated physical spires, bridge towers/cables,
    //    water towers, rooftop corners, and low-altitude lamps — NEVER empty sky!
    this._flatFwdVec.set(flatFwdX, 0.25, flatFwdZ).normalize();
    const spots = world.getPointLaunchCandidates(playerPos, this._flatFwdVec, SWING_MAX_ANCHOR_DIST_M);
    if (spots.length > 0) {
      this.swingShortlistCount = 0;
      const isSkimmingLow = playerPos.y - groundY < 18.0;

      for (let i = 0; i < spots.length; i++) {
        const spot = spots[i];
        const sp = spot.position;
        const dy = sp.y - playerPos.y;

        // Must be meaningfully above the player and above street-clearance threshold
        const minDy = isSkimmingLow ? 4.5 : 8.0;
        if (dy < minDy) continue;
        if (sp.y < groundY + 10.5) continue;
        // Streetlamps only usable when skimming very low
        if (spot.kind === 'lamp' && !isSkimmingLow) continue;

        const dx = sp.x - playerPos.x;
        const dz = sp.z - playerPos.z;
        const horizDist = Math.hypot(dx, dz);
        if (horizDist < 7.0 || horizDist > SWING_MAX_ANCHOR_DIST_M) continue;

        const fwdDist = dx * flatFwdX + dz * flatFwdZ;
        if (fwdDist < 3.0) continue;

        const latDist = dx * rightX + dz * rightZ;
        const latAngle = Math.atan2(latDist, fwdDist);
        if (Math.abs(latAngle) > WIDENED_MAX_LATERAL_RAD) continue;

        const dist3D = Math.hypot(horizDist, dy);
        if (dist3D > SWING_MAX_ANCHOR_DIST_M) continue;

        const signedAngle = latAngle * sideSign;
        let score = 0;

        // Side alignment preference
        if (signedAngle >= IDEAL_SIDE_MIN_RAD && signedAngle <= IDEAL_SIDE_MAX_RAD) {
          const delta = (signedAngle - IDEAL_SIDE_PEAK_RAD) / 0.34;
          score += 2.6 - delta * delta * 0.7;
        } else if (signedAngle >= 0) {
          score += 1.2 - Math.abs(signedAngle - IDEAL_SIDE_PEAK_RAD) * 1.1;
        } else {
          score -= 1.6 + Math.abs(signedAngle) * 0.9;
        }

        // Elevation angle sweet spot
        const elev = Math.atan2(dy, horizDist);
        const elevDelta = (elev - 0.62) / 0.45;
        score += 2.2 - elevDelta * elevDelta * 1.5;

        // Distance preference
        const idealHoriz = clamp(44.0 + Math.max(0, velFwd) * 0.5, 36.0, 86.0);
        const distDelta = (horizDist - idealHoriz) / 55.0;
        score += 2.0 - distDelta * distDelta * 1.2;

        // Prefer tall architectural features over low streetlamps
        if (spot.kind === 'bridge' || spot.kind === 'spire') score += 0.6;
        else if (spot.kind === 'water-tower' || spot.kind === 'rooftop-corner') score += 0.35;

        this.insertSwingShortlist(
          score,
          sp.x,
          sp.y,
          sp.z,
          spot.normal.x,
          spot.normal.y,
          spot.normal.z,
          dist3D,
          -2
        );
      }

      if (this.resolveSwingShortlistWithLOS(playerPos, playerVel, world, result)) {
        return result;
      }
    }

    // No real physical anchor found — NEVER attach to empty sky!
    return result;
  }

  // -------------------------------------------------------------------------
  // 2. VR Aim Anchor Finder (Direct Raycast + Gentle 6° Cornice Cone-Assist)
  // -------------------------------------------------------------------------

  findVrAimAnchor(
    aimOrigin: THREE.Vector3,
    aimDir: THREE.Vector3,
    world: SpatialWorldQuery,
    maxDist = DEFAULT_VR_MAX_DIST_M
  ): WebAnchorCandidate {
    const result = this.acquireVrResult();
    if (maxDist <= 1.0) return result;

    const dirLen = Math.hypot(aimDir.x, aimDir.y, aimDir.z);
    if (dirLen < 1e-6) return result;

    const invLen = 1 / dirLen;
    const dx = aimDir.x * invLen;
    const dy = aimDir.y * invLen;
    const dz = aimDir.z * invLen;
    this._rayDir.set(dx, dy, dz);

    // 1. Direct exact world raycast first
    const directHit = world.raycastWorld(aimOrigin, this._rayDir, maxDist);
    if (directHit !== null && directHit.buildingId !== -1 && directHit.distance >= 2.0) {
      result.found = true;
      result.point.copy(directHit.point);
      result.normal.copy(directHit.normal);
      result.distance = directHit.distance;
      result.buildingId = directHit.buildingId;
      result.idealRopeLength = this.computeVrIdealRopeLength(
        aimOrigin,
        directHit.point,
        directHit.normal,
        directHit.distance,
        world
      );
      return result;
    }

    // 2. Gentle 6° cone-assist snap to nearby building cornices & architectural corners
    //    (Triggers when the VR beam barely grazes past a corner or roofline into open sky)
    const effectiveMaxDist =
      directHit !== null && directHit.buildingId === -1
        ? Math.min(maxDist, directHit.distance + 2.0)
        : maxDist;

    const horizDirLen = Math.hypot(dx, dz);
    const halfSpan = 0.5 * effectiveMaxDist;
    const midX = aimOrigin.x + dx * halfSpan;
    const midZ = aimOrigin.z + dz * halfSpan;
    const queryRadius = halfSpan * horizDirLen + effectiveMaxDist * VR_TAN_CONE_MAX + 18.0;

    const count = world.queryBuildingsNear(midX, midZ, queryRadius, this.vrBuildingBuf);
    if (count === 0) return result;

    this.vrShortlistCount = 0;

    const ox = aimOrigin.x;
    const oy = aimOrigin.y;
    const oz = aimOrigin.z;
    const horizDirSq = dx * dx + dz * dz;

    for (let bi = 0; bi < count; bi++) {
      const b = this.vrBuildingBuf[bi];

      // Fast conservative bounding-sphere vs 6° cone rejection
      const bcx = (b.minX + b.maxX) * 0.5;
      const bcy = (b.groundY + b.topY) * 0.5;
      const bcz = (b.minZ + b.maxZ) * 0.5;
      const bRad =
        0.5 * Math.hypot(b.maxX - b.minX, b.topY - b.groundY, b.maxZ - b.minZ) + 1.0;

      const sx = bcx - ox;
      const sy = bcy - oy;
      const sz = bcz - oz;
      const along = sx * dx + sy * dy + sz * dz;
      if (along + bRad < 2.0 || along - bRad > effectiveMaxDist) continue;

      const sphereDistSq = sx * sx + sy * sy + sz * sz;
      const perpSq = sphereDistSq - along * along;
      const maxConeR = Math.max(0, along) * VR_TAN_CONE_MAX + bRad;
      if (perpSq > maxConeR * maxConeR) continue;

      const ring = resolveColliderRing(b, this.fallbackRing);
      if (!ring) continue;

      const n = ring.length >> 1;
      const area2 = computeRingArea2(ring, n);
      if (Math.abs(area2) < 1e-4) continue;
      const sign = area2 > 0 ? 1 : -1;

      const bHeight = b.topY - b.groundY;
      const corniceY = b.topY - Math.min(0.35, bHeight * 0.12);
      const minCornerY = b.groundY + Math.min(0.5, bHeight * 0.15);
      const maxCornerY = corniceY;

      for (let i = 0; i < n; i++) {
        const j = i + 1 < n ? i + 1 : 0;
        const ax = ring[i * 2];
        const az = ring[i * 2 + 1];
        const bx = ring[j * 2];
        const bz = ring[j * 2 + 1];

        const ex = bx - ax;
        const ez = bz - az;
        const edgeLen = Math.hypot(ex, ez);
        if (edgeLen < 0.25) continue;

        const invEdge = sign / edgeLen;
        const nx = ez * invEdge;
        const nz = -ex * invEdge;

        // Outgoing edge facing test
        const facingCurr = (ox - ax) * nx + (oz - az) * nz;

        // Incoming edge (prev -> i) normal & facing test so BOTH left and right silhouette
        // corners of every building are covered even when the adjacent wall faces away!
        const prevIdx = i === 0 ? n - 1 : i - 1;
        const pxPrev = ring[prevIdx * 2];
        const pzPrev = ring[prevIdx * 2 + 1];
        const pex = ax - pxPrev;
        const pez = az - pzPrev;
        const pLen = Math.hypot(pex, pez);
        let pnx = nx;
        let pnz = nz;
        let facingPrev = facingCurr;
        if (pLen > 0.2) {
          const pInv = sign / pLen;
          pnx = pez * pInv;
          pnz = -pex * pInv;
          facingPrev = (ox - pxPrev) * pnx + (oz - pzPrev) * pnz;
        }

        // Candidate A: Top cornice edge closest to the 3D aim ray (for facing facades or above-roof view)
        if (facingCurr >= -0.5 || oy > b.topY - 1.0) {
          const uCornice = closestSegmentParamToRay(
            ox,
            oy,
            oz,
            dx,
            dy,
            dz,
            ax,
            corniceY,
            az,
            ex,
            0,
            ez
          );
          const cx = ax + ex * uCornice;
          const cz = az + ez * uCornice;
          const cny = facingCurr < 0 ? 0.6 : 0;
          const cnScale = facingCurr < 0 ? 0.8 : 1.0;
          this.considerVrConeCandidate(
            ox,
            oy,
            oz,
            dx,
            dy,
            dz,
            effectiveMaxDist,
            cx,
            corniceY,
            cz,
            nx * cnScale,
            cny,
            nz * cnScale,
            b.id,
            true
          );
        }

        // Candidate B: Vertical architectural corner edge (catches BOTH left & right corner grazes!)
        if (horizDirSq > 1e-6 && (facingCurr >= -0.5 || facingPrev >= -0.5)) {
          const vdx = ax - ox;
          const vdz = az - oz;
          const sHoriz = (vdx * dx + vdz * dz) / horizDirSq;
          if (sHoriz > 1.5 && sHoriz <= effectiveMaxDist) {
            const cornerY = clamp(oy + dy * sHoriz, minCornerY, maxCornerY);
            let cnx = nx + pnx;
            let cnz = nz + pnz;
            const cnLen = Math.hypot(cnx, cnz);
            if (cnLen > 1e-5) {
              cnx /= cnLen;
              cnz /= cnLen;
            } else {
              cnx = nx;
              cnz = nz;
            }
            this.considerVrConeCandidate(
              ox,
              oy,
              oz,
              dx,
              dy,
              dz,
              effectiveMaxDist,
              ax,
              cornerY,
              az,
              cnx,
              0,
              cnz,
              b.id,
              false
            );
          }
        }
      }
    }

    if (this.vrShortlistCount === 0) return result;

    // Verify clear line-of-sight on top cone-assist candidates (best angular match first)
    for (let i = 0; i < this.vrShortlistCount; i++) {
      const cand = this.vrShortlist[i];
      const toX = cand.px - ox;
      const toY = cand.py - oy;
      const toZ = cand.pz - oz;
      const dist = cand.dist3D;
      if (dist < 2.0) continue;

      this._rayDir.set(toX / dist, toY / dist, toZ / dist);
      const losHit = world.raycastWorld(aimOrigin, this._rayDir, dist + 0.6);

      if (losHit !== null) {
        if (losHit.buildingId === cand.buildingId) {
          // Exact verified hit on the target building!
          result.found = true;
          result.point.copy(losHit.point);
          result.normal.copy(losHit.normal);
          result.distance = losHit.distance;
          result.buildingId = losHit.buildingId;
          result.idealRopeLength = this.computeVrIdealRopeLength(
            aimOrigin,
            result.point,
            result.normal,
            result.distance,
            world
          );
          return result;
        }
        // Blocked by a different building or terrain closer than target
        if (losHit.distance < dist - 1.4) {
          continue;
        }
      }

      // Clear line-of-sight straight to the building cornice/corner!
      result.found = true;
      result.point.set(cand.px, cand.py, cand.pz);
      result.normal.set(cand.nx, cand.ny, cand.nz);
      result.distance = dist;
      result.buildingId = cand.buildingId;
      result.idealRopeLength = this.computeVrIdealRopeLength(
        aimOrigin,
        result.point,
        result.normal,
        dist,
        world
      );
      return result;
    }

    return result;
  }

  // -------------------------------------------------------------------------
  // 3. Screen-Space Point Launch Target Finder (Zero Per-Frame Allocations!)
  // -------------------------------------------------------------------------

  findBestPointLaunch(
    playerPos: THREE.Vector3,
    lookForward: THREE.Vector3,
    camera: THREE.Camera,
    world: SpatialWorldQuery,
    out: PointLaunchTarget
  ): boolean {
    const candidates = world.getPointLaunchCandidates(
      playerPos,
      lookForward,
      POINT_LAUNCH_MAX_DIST_M
    );

    if (candidates.length === 0) {
      out.valid = false;
      out.screenX = 0;
      out.screenY = 0;
      out.distance = 0;
      this.hasLastLaunch = false;
      return false;
    }

    // Keep standard PerspectiveCamera matrixWorldInverse synced without disturbing WebXR ArrayCamera
    if (camera.matrixAutoUpdate) {
      camera.updateMatrixWorld();
    }

    const viewMatrix = camera.matrixWorldInverse;
    const projMatrix = camera.projectionMatrix;
    camera.getWorldPosition(this._camPos);

    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;
    const minDistSq = POINT_LAUNCH_MIN_DIST_M * POINT_LAUNCH_MIN_DIST_M;
    const maxDistSq = POINT_LAUNCH_MAX_DIST_M * POINT_LAUNCH_MAX_DIST_M;

    this.launchShortlistCount = 0;

    for (let i = 0; i < candidates.length; i++) {
      const spot = candidates[i];
      const sp = spot.position;

      // Exact 12m..115m 3D range filter from player
      const dx = sp.x - px;
      const dy = sp.y - py;
      const dz = sp.z - pz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < minDistSq || distSq > maxDistSq) continue;

      // Transform into camera view space first so points behind camera NEVER wrap NDC!
      this._camSpace.copy(sp).applyMatrix4(viewMatrix);
      if (this._camSpace.z > -0.5) continue;

      // Project into camera NDC space [-1, 1]
      this._ndc.copy(this._camSpace).applyMatrix4(projMatrix);
      const ndcX = this._ndc.x;
      const ndcY = this._ndc.y;
      const ndcZ = this._ndc.z;

      if (ndcZ < -1.0 || ndcZ > 1.0) continue;
      if (Math.abs(ndcX) > POINT_LAUNCH_MAX_NDC_X || Math.abs(ndcY) > POINT_LAUNCH_MAX_NDC_Y) {
        continue;
      }

      // Slight horizontal weighting matches 16:9 viewport aspect so reticle snap feels circular
      const screenRadius = Math.hypot(ndcX * 1.12, ndcY);
      if (screenRadius > POINT_LAUNCH_MAX_NDC_RADIUS) continue;

      const dist = Math.sqrt(distSq);

      // 1. Center-screen proximity dominates so targeting feels laser-accurate
      const centerNorm = 1.0 - screenRadius / POINT_LAUNCH_MAX_NDC_RADIUS;
      const centerScore = centerNorm * centerNorm * 3.4 + centerNorm * 0.8;

      // 2. Distance sweet-spot curve peaking near 44m (punchy urban zip-to-perch range)
      const distNorm = (dist - 44.0) / 72.0;
      const distScore = Math.max(0, 1.15 - distNorm * distNorm * 0.95);

      // 3. Architectural perch hierarchy: iconic spires, bridges, water towers & rooftop corners
      let kindScore = 0;
      switch (spot.kind) {
        case 'spire':
          kindScore = 0.42;
          break;
        case 'bridge':
          kindScore = 0.38;
          break;
        case 'water-tower':
          kindScore = 0.32;
          break;
        case 'rooftop-corner':
          kindScore = 0.24;
          break;
        case 'lamp':
        default:
          // Prefer rooftops/spires/towers over lamps unless skimming low
          kindScore = dy > -4.0 && py < 28.0 ? 0.08 : -0.15;
          break;
      }

      // 4. Gentle elevation preference (launching up or level onto rooftops feels heroic)
      const elevRatio = dy / dist;
      const elevScore = elevRatio >= -0.25 && elevRatio <= 0.65 ? 0.2 : -0.12;

      // 5. Anti-flicker hysteresis stickiness for the currently locked point-launch target
      let stickyBonus = 0;
      if (this.hasLastLaunch) {
        const ldx = sp.x - this._lastLaunchPos.x;
        const ldy = sp.y - this._lastLaunchPos.y;
        const ldz = sp.z - this._lastLaunchPos.z;
        if (ldx * ldx + ldy * ldy + ldz * ldz < 0.36) {
          stickyBonus = 0.28;
        }
      }

      const totalScore = centerScore + distScore + kindScore + elevScore + stickyBonus;
      this.insertLaunchShortlist(
        totalScore,
        sp.x,
        sp.y,
        sp.z,
        spot.normal.x,
        spot.normal.y,
        spot.normal.z,
        ndcX,
        ndcY,
        dist,
        spot.kind
      );
    }

    if (this.launchShortlistCount === 0) {
      out.valid = false;
      out.screenX = 0;
      out.screenY = 0;
      out.distance = 0;
      this.hasLastLaunch = false;
      return false;
    }

    // Verify visibility (line-of-sight) on top screen-center candidates
    const camOffsetSq =
      (this._camPos.x - px) * (this._camPos.x - px) +
      (this._camPos.y - (py + 1.2)) * (this._camPos.y - (py + 1.2)) +
      (this._camPos.z - pz) * (this._camPos.z - pz);
    const checkCameraLos = camOffsetSq > 2.25;

    for (let i = 0; i < this.launchShortlistCount; i++) {
      const cand = this.launchShortlist[i];

      // Offset LOS endpoint slightly along perch normal so roof lip/parapet doesn't self-occlude
      const tx = cand.px + cand.nx * 0.55;
      const ty = cand.py + cand.ny * 0.55 + 0.15;
      const tz = cand.pz + cand.nz * 0.55;

      // Check hero zip-path line-of-sight
      this._rayOrigin.set(px, py + 1.15, pz);
      const pdx = tx - this._rayOrigin.x;
      const pdy = ty - this._rayOrigin.y;
      const pdz = tz - this._rayOrigin.z;
      const pDist = Math.hypot(pdx, pdy, pdz);
      if (pDist < 1.0) continue;

      this._rayDir.set(pdx / pDist, pdy / pDist, pdz / pDist);
      const playerHit = world.raycastWorld(this._rayOrigin, this._rayDir, pDist - 0.8);
      if (playerHit !== null && playerHit.distance < pDist - 2.0) {
        continue;
      }

      // In 3rd-person mode, also verify camera has unobstructed sight to the perch
      if (checkCameraLos) {
        const cdx = tx - this._camPos.x;
        const cdy = ty - this._camPos.y;
        const cdz = tz - this._camPos.z;
        const cDist = Math.hypot(cdx, cdy, cdz);
        if (cDist > 1.5) {
          this._rayDir.set(cdx / cDist, cdy / cDist, cdz / cDist);
          const camHit = world.raycastWorld(this._camPos, this._rayDir, cDist - 0.8);
          if (camHit !== null && camHit.distance < cDist - 2.2) {
            continue;
          }
        }
      }

      // Visible, reachable, center-screen point launch target locked!
      out.valid = true;
      out.position.set(cand.px, cand.py, cand.pz);
      out.normal.set(cand.nx, cand.ny, cand.nz);
      out.screenX = cand.screenX;
      out.screenY = cand.screenY;
      out.distance = cand.distance;
      out.kind = cand.kind;

      this.hasLastLaunch = true;
      this._lastLaunchPos.set(cand.px, cand.py, cand.pz);
      return true;
    }

    out.valid = false;
    out.screenX = 0;
    out.screenY = 0;
    out.distance = 0;
    this.hasLastLaunch = false;
    return false;
  }

  // -------------------------------------------------------------------------
  // Private Swing Evaluation & Scoring Internals
  // -------------------------------------------------------------------------

  private collectSwingBuildingCandidates(
    playerPos: THREE.Vector3,
    velFwd: number,
    flatFwdX: number,
    flatFwdZ: number,
    rightX: number,
    rightZ: number,
    sideSign: number,
    groundY: number,
    buildingCount: number,
    widened: boolean
  ): void {
    this.swingShortlistCount = 0;

    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;
    const altitudeAGL = py - groundY;
    const isSkimmingLow = altitudeAGL < 18.0;

    const maxHorizDist = widened ? SWING_MAX_ANCHOR_DIST_M : SWING_PRIMARY_RADIUS_M;
    const maxDist3D = widened ? SWING_MAX_ANCHOR_DIST_M : 165.0;
    const maxLateralRad = widened ? WIDENED_MAX_LATERAL_RAD : PRIMARY_MAX_LATERAL_RAD;
    const minFwdDist = widened ? 1.5 : 5.5;

    // Speed-adaptive ideal forward & lateral target sweet spot for projecting onto long facades
    const idealFwd = clamp(36.0 + Math.max(0, velFwd) * 0.65, 34.0, 72.0);
    const idealLat = idealFwd * Math.tan(IDEAL_SIDE_PEAK_RAD) * sideSign;
    const idealTargetX = px + flatFwdX * idealFwd + rightX * idealLat;
    const idealTargetZ = pz + flatFwdZ * idealFwd + rightZ * idealLat;
    const idealHoriz = Math.hypot(idealFwd, idealLat);

    // Secondary center-ahead projection target (helpful on narrow cross-streets)
    const centerTargetX = px + flatFwdX * (idealFwd * 0.9);
    const centerTargetZ = pz + flatFwdZ * (idealFwd * 0.9);

    for (let bi = 0; bi < buildingCount; bi++) {
      const b = this.buildingBuf[bi];

      // Authentic Insomniac height filter:
      // topY > playerPos.y + 8 (or topY > groundY + 14 when skimming low above the street!)
      const passesStandardHeight = b.topY > py + 8.0;
      const passesLowSkimHeight =
        isSkimmingLow && b.topY > groundY + 14.0 && b.topY > py + 4.0;
      const passesWidenedParkCanopy =
        widened && isSkimmingLow && b.topY > groundY + 10.5 && b.topY > py + 3.5;

      if (!passesStandardHeight && !passesLowSkimHeight && !passesWidenedParkCanopy) {
        continue;
      }

      // Must clear street by enough height to form a viable pendulum arc
      if (b.topY < groundY + MIN_STREET_CLEARANCE_M + MIN_ROPE_LENGTH_M) {
        continue;
      }

      // Fast horizontal AABB distance rejection before inspecting polygon edges
      const aabbDx = px < b.minX ? b.minX - px : px > b.maxX ? px - b.maxX : 0;
      const aabbDz = pz < b.minZ ? b.minZ - pz : pz > b.maxZ ? pz - b.maxZ : 0;
      if (aabbDx * aabbDx + aabbDz * aabbDz > maxHorizDist * maxHorizDist) {
        continue;
      }

      const ring = resolveColliderRing(b, this.fallbackRing);
      if (!ring) continue;

      const n = ring.length >> 1;
      const area2 = computeRingArea2(ring, n);
      if (Math.abs(area2) < 1e-4) continue;
      const sign = area2 > 0 ? 1 : -1;

      const bHeight = b.topY - b.groundY;
      const topMargin = Math.min(1.5, bHeight * 0.22);
      const botMargin = Math.min(2.0, bHeight * 0.22);
      const minAnchorY = b.groundY + botMargin;
      const maxAnchorY = b.topY - topMargin;
      if (maxAnchorY < py + 3.2) continue;

      // Track best anchor point per building to keep shortlist diverse across distinct buildings
      let bestBScore = -Infinity;
      let bestBx = 0;
      let bestBy = 0;
      let bestBz = 0;
      let bestBnx = 0;
      let bestBnz = 1;
      let bestBDist3D = 0;

      for (let i = 0; i < n; i++) {
        const j = i + 1 < n ? i + 1 : 0;
        const ax = ring[i * 2];
        const az = ring[i * 2 + 1];
        const bx = ring[j * 2];
        const bz = ring[j * 2 + 1];

        const ex = bx - ax;
        const ez = bz - az;
        const edgeLenSq = ex * ex + ez * ez;
        if (edgeLenSq < 0.09) continue; // < 0.3m degenerate sliver

        const edgeLen = Math.sqrt(edgeLenSq);
        const invEdge = sign / edgeLen;
        const nx = ez * invEdge;
        const nz = -ex * invEdge;

        // Edge MUST face toward the player (player on exterior side of facade plane)
        const playerSideDist = (px - ax) * nx + (pz - az) * nz;
        if (playerSideDist <= 0.15) continue;

        // Project ideal swing sweet spot onto this facade edge
        const pad = Math.min(0.18, 0.75 / edgeLen);
        const tIdeal = clamp(
          ((idealTargetX - ax) * ex + (idealTargetZ - az) * ez) / edgeLenSq,
          pad,
          1.0 - pad
        );

        // Evaluate 1 point for normal facades, or up to 2 points on long Manhattan blocks (> 18m)
        const sampleCount = edgeLen > 18.0 ? 2 : 1;
        for (let s = 0; s < sampleCount; s++) {
          let t = tIdeal;
          if (s === 1) {
            const tCenter = clamp(
              ((centerTargetX - ax) * ex + (centerTargetZ - az) * ez) / edgeLenSq,
              pad,
              1.0 - pad
            );
            if (Math.abs(tCenter - tIdeal) < 0.14) continue;
            t = tCenter;
          }

          const candX = ax + ex * t;
          const candZ = az + ez * t;
          const toX = candX - px;
          const toZ = candZ - pz;

          const fwdDist = toX * flatFwdX + toZ * flatFwdZ;
          if (fwdDist < minFwdDist) continue;

          const horizDistSq = toX * toX + toZ * toZ;
          if (horizDistSq < 36.0 || horizDistSq > maxHorizDist * maxHorizDist) continue;

          const horizDist = Math.sqrt(horizDistSq);

          // Ensure web hits facade at a clean angle (not near-parallel grazing edge-on)
          const viewCos = -(toX * nx + toZ * nz) / horizDist;
          if (viewCos < 0.14) continue;

          const latDist = toX * rightX + toZ * rightZ;
          const latAngle = Math.atan2(latDist, fwdDist);
          const absLatAngle = Math.abs(latAngle);
          if (absLatAngle > maxLateralRad) continue;

          // Optimal facade height per Insomniac specification, clamped strictly inside collider Y!
          // For elevated bridge cables/decks, minAnchorY ensures attachment stays ON the structure.
          const desiredY = Math.max(py + 22.0, py + horizDist * 0.65);
          const anchorY = clamp(Math.min(b.topY - 1.5, desiredY), minAnchorY, maxAnchorY);

          const dy = anchorY - py;
          const minAnchorDy = isSkimmingLow ? 3.5 : 6.5;
          if (dy < minAnchorDy) continue;

          const dist3D = Math.hypot(horizDist, dy);
          if (dist3D > maxDist3D) continue;

          // --- Composite Insomniac Swing Desirability Score ---
          let score = 0;

          // 1. Requested hand side preference (sweet spot 10°..48° on requested side)
          const signedAngle = latAngle * sideSign;
          if (signedAngle >= IDEAL_SIDE_MIN_RAD && signedAngle <= IDEAL_SIDE_MAX_RAD) {
            const sideErr = (signedAngle - IDEAL_SIDE_PEAK_RAD) / 0.34;
            score += 3.2 - sideErr * sideErr * 0.75;
          } else if (signedAngle >= 0) {
            // Right side, slightly too centered or slightly wide
            const edgeDist =
              signedAngle < IDEAL_SIDE_MIN_RAD
                ? IDEAL_SIDE_MIN_RAD - signedAngle
                : signedAngle - IDEAL_SIDE_MAX_RAD;
            score += 1.9 - edgeDist * 3.0;
          } else {
            // Opposite side fallback (vital along Central Park edge / waterfront avenues!)
            score -= 2.35 + Math.abs(signedAngle) * 1.45;
          }

          // 2. Elevation angle sweet spot (~36°..42° yields effortless forward pendulum acceleration)
          const elevAngle = Math.atan2(dy, horizDist);
          const elevErr = (elevAngle - 0.66) / 0.36;
          score += 2.7 - elevErr * elevErr * 1.65;

          // 3. Horizontal distance bell curve around speed-adaptive sweet spot
          const distSpan = widened ? 78.0 : 48.0;
          const distErr = (horizDist - idealHoriz) / distSpan;
          score += 2.4 - distErr * distErr * 1.4;

          // 4. Clean forward momentum lead (avoid anchoring too close ahead at high speed)
          const preferredMinFwd = Math.max(12.0, velFwd * 0.35);
          if (fwdDist < preferredMinFwd) {
            score -= ((preferredMinFwd - fwdDist) / preferredMinFwd) * 1.6;
          }

          // 5. Avoid slamming head-on into a dead-ahead close facade
          if (absLatAngle < 0.18 && horizDist < 24.0) {
            score -= (1.0 - horizDist / 24.0) * 2.4;
          }

          // 6. Clean facade facing angle bonus
          score += Math.min(0.45, viewCos * 0.5);

          // 7. Street-clearance margin health (bonus when anchor gives generous swoop arc room)
          const safeClearanceRoom = anchorY - (groundY + MIN_STREET_CLEARANCE_M);
          if (safeClearanceRoom < 12.0) {
            score -= (12.0 - safeClearanceRoom) * 0.15;
          } else {
            score += Math.min(0.45, (safeClearanceRoom - 12.0) * 0.012);
          }

          if (score > bestBScore) {
            bestBScore = score;
            bestBx = candX;
            bestBy = anchorY;
            bestBz = candZ;
            bestBnx = nx;
            bestBnz = nz;
            bestBDist3D = dist3D;
          }
        }
      }

      if (bestBScore > -Infinity) {
        this.insertSwingShortlist(
          bestBScore,
          bestBx,
          bestBy,
          bestBz,
          bestBnx,
          0,
          bestBnz,
          bestBDist3D,
          b.id
        );
      }
    }
  }

  private resolveSwingShortlistWithLOS(
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    world: SpatialWorldQuery,
    out: WebAnchorCandidate
  ): boolean {
    if (this.swingShortlistCount === 0) return false;

    // Web-shooter wrist/chest origin slightly above feet/center
    this._rayOrigin.set(playerPos.x, playerPos.y + 0.75, playerPos.z);

    for (let i = 0; i < this.swingShortlistCount; i++) {
      const cand = this.swingShortlist[i];

      const rx = cand.px - this._rayOrigin.x;
      const ry = cand.py - this._rayOrigin.y;
      const rz = cand.pz - this._rayOrigin.z;
      const rayDist = Math.hypot(rx, ry, rz);
      if (rayDist < 2.0) continue;

      this._rayDir.set(rx / rayDist, ry / rayDist, rz / rayDist);
      const hit = world.raycastWorld(this._rayOrigin, this._rayDir, rayDist + 0.8);

      let finalX = cand.px;
      let finalY = cand.py;
      let finalZ = cand.pz;
      let finalNx = cand.nx;
      let finalNy = cand.ny;
      let finalNz = cand.nz;
      let finalBuildingId = cand.buildingId >= 0 ? cand.buildingId : 0;

      if (hit !== null) {
        if (hit.buildingId === -1) {
          // Blocked by terrain or hillside
          if (hit.distance < rayDist - 1.2) continue;
        } else if (cand.buildingId >= 0 && hit.buildingId === cand.buildingId) {
          // Direct hit on the target building: snap to exact intersected surface
          if (hit.distance < rayDist - 2.0) {
            // Self-occluded by a closer wing of the same concave building — accept if still high enough!
            if (hit.point.y < playerPos.y + 4.0) continue;
          }
          finalX = hit.point.x;
          finalY = hit.point.y;
          finalZ = hit.point.z;
          finalNx = hit.normal.x;
          finalNy = hit.normal.y;
          finalNz = hit.normal.z;
        } else if (hit.distance < rayDist - 1.5) {
          // Occluded by an intervening building
          continue;
        }
      }

      const finalDist = Math.hypot(
        finalX - playerPos.x,
        finalY - playerPos.y,
        finalZ - playerPos.z
      );
      if (finalDist < 4.0 || finalDist > SWING_MAX_ANCHOR_DIST_M) continue;

      out.found = true;
      out.point.set(finalX, finalY, finalZ);
      out.normal.set(finalNx, finalNy, finalNz);
      out.distance = finalDist;
      out.buildingId = finalBuildingId;
      out.idealRopeLength = this.computeSwingIdealRopeLength(
        playerPos,
        playerVel,
        finalX,
        finalY,
        finalZ,
        finalNx,
        finalNz,
        finalDist,
        world
      );
      return true;
    }

    return false;
  }

  /**
   * Computes `idealRopeLength` so the pendulum arc bottom naturally clears the street/water
   * by at least 3.5m while preserving thrilling low-altitude swoops and crisp dive pull-outs.
   */
  private computeSwingIdealRopeLength(
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    ax: number,
    ay: number,
    az: number,
    nx: number,
    nz: number,
    dist3D: number,
    world: SpatialWorldQuery
  ): number {
    // Sample ground/water beneath player, arc midpoint, and street outside the anchor facade
    const gPlayer = world.getGroundHeight(playerPos.x, playerPos.z);
    const midX = (playerPos.x + ax) * 0.5;
    const midZ = (playerPos.z + az) * 0.5;
    const gMid = world.getGroundHeight(midX, midZ);
    const gAnchorStreet = world.getGroundHeight(ax + nx * 3.0, az + nz * 3.0);

    // Water surface sits at y = 0 (terrain height < 0 over rivers/harbor)
    const streetY = Math.max(0, gPlayer, gMid, gAnchorStreet);

    // Maximum rope length whose nadir (ay - L) still clears the street by >= 3.5m
    const maxSafeLength = ay - (streetY + MIN_STREET_CLEARANCE_M);

    // Gentle dive reel-in tightens slack on steep downward dives without jarring pops
    const diveFactor =
      playerVel.y < -8.0
        ? clamp(0.96 - ((-playerVel.y - 8.0) / 36.0) * 0.06, 0.9, 0.96)
        : 0.975;

    let idealLen = Math.min(dist3D * diveFactor, MAX_ROPE_LENGTH_M);

    if (maxSafeLength > MIN_ROPE_LENGTH_M) {
      if (idealLen > maxSafeLength) {
        idealLen = maxSafeLength;
      }
      return clamp(idealLen, MIN_ROPE_LENGTH_M, maxSafeLength);
    }

    // Ultra-low fallback when structure itself barely exceeds street + 3.5m + MIN_ROPE_LENGTH
    return Math.max(4.0, Math.min(idealLen, Math.max(4.0, maxSafeLength)));
  }

  private computeVrIdealRopeLength(
    aimOrigin: THREE.Vector3,
    anchorPoint: THREE.Vector3,
    anchorNormal: THREE.Vector3,
    dist3D: number,
    world: SpatialWorldQuery
  ): number {
    // If aiming downward or level (e.g. VR web-pull / wall-zip), preserve exact tether distance
    if (anchorPoint.y <= aimOrigin.y + 3.0) {
      return clamp(dist3D, 2.0, MAX_ROPE_LENGTH_M);
    }

    const gPlayer = world.getGroundHeight(aimOrigin.x, aimOrigin.z);
    const gMid = world.getGroundHeight(
      (aimOrigin.x + anchorPoint.x) * 0.5,
      (aimOrigin.z + anchorPoint.z) * 0.5
    );
    const gAnchorStreet = world.getGroundHeight(
      anchorPoint.x + anchorNormal.x * 3.0,
      anchorPoint.z + anchorNormal.z * 3.0
    );

    const streetY = Math.max(0, gPlayer, gMid, gAnchorStreet);
    const maxSafeLength = anchorPoint.y - (streetY + MIN_STREET_CLEARANCE_M);
    const naturalLen = Math.min(dist3D * 0.97, MAX_ROPE_LENGTH_M);

    if (maxSafeLength > MIN_ROPE_LENGTH_M) {
      return clamp(Math.min(naturalLen, maxSafeLength), MIN_ROPE_LENGTH_M, maxSafeLength);
    }
    return Math.max(4.0, Math.min(naturalLen, Math.max(4.0, maxSafeLength)));
  }

  // -------------------------------------------------------------------------
  // Private VR Cone-Assist Candidate Scoring
  // -------------------------------------------------------------------------

  private considerVrConeCandidate(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    cx: number,
    cy: number,
    cz: number,
    nx: number,
    ny: number,
    nz: number,
    buildingId: number,
    isCornice: boolean
  ): void {
    const vx = cx - ox;
    const vy = cy - oy;
    const vz = cz - oz;
    const distSq = vx * vx + vy * vy + vz * vz;
    if (distSq < 9.0 || distSq > maxDist * maxDist) return;

    const dist = Math.sqrt(distSq);
    const cosAngle = (vx * dx + vy * dy + vz * dz) / dist;
    if (cosAngle < VR_COS_CONE_MAX) return;

    // Score heavily favors tightest angular graze to the player's VR aim beam
    const coneTightness = (cosAngle - VR_COS_CONE_MAX) / (1.0 - VR_COS_CONE_MAX);
    const distScore = (1.0 - dist / maxDist) * 0.35;
    const corniceBonus = isCornice ? 0.14 : 0.06;
    const upwardBonus = vy > 4.0 ? 0.08 : 0.0;
    const score = coneTightness * 4.0 + distScore + corniceBonus + upwardBonus;

    this.insertVrShortlist(score, cx, cy, cz, nx, ny, nz, dist, buildingId);
  }

  // -------------------------------------------------------------------------
  // Zero-Allocation Fixed-Size Top-K Shortlist & Ring Pool Helpers
  // -------------------------------------------------------------------------

  private acquireSwingResult(): WebAnchorCandidate {
    const res = this.swingResultPool[this.swingResultCursor];
    this.swingResultCursor = (this.swingResultCursor + 1) % RESULT_POOL_SIZE;
    res.found = false;
    res.point.set(0, 0, 0);
    res.normal.set(0, 1, 0);
    res.distance = 0;
    res.idealRopeLength = 0;
    res.buildingId = -1;
    return res;
  }

  private acquireVrResult(): WebAnchorCandidate {
    const res = this.vrResultPool[this.vrResultCursor];
    this.vrResultCursor = (this.vrResultCursor + 1) % RESULT_POOL_SIZE;
    res.found = false;
    res.point.set(0, 0, 0);
    res.normal.set(0, 1, 0);
    res.distance = 0;
    res.idealRopeLength = 0;
    res.buildingId = -1;
    return res;
  }

  private insertSwingShortlist(
    score: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    dist3D: number,
    buildingId: number
  ): void {
    const list = this.swingShortlist;
    let count = this.swingShortlistCount;

    if (count === SWING_SHORTLIST_CAPACITY && score <= list[count - 1].score) {
      return;
    }

    let pos = count;
    while (pos > 0 && score > list[pos - 1].score) {
      pos--;
    }

    let slot: SwingShortlistItem;
    if (count < SWING_SHORTLIST_CAPACITY) {
      slot = list[count];
      count++;
      this.swingShortlistCount = count;
    } else {
      slot = list[SWING_SHORTLIST_CAPACITY - 1];
    }

    for (let k = count - 1; k > pos; k--) {
      list[k] = list[k - 1];
    }
    list[pos] = slot;

    slot.score = score;
    slot.px = px;
    slot.py = py;
    slot.pz = pz;
    slot.nx = nx;
    slot.ny = ny;
    slot.nz = nz;
    slot.dist3D = dist3D;
    slot.buildingId = buildingId;
  }

  private insertVrShortlist(
    score: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    dist3D: number,
    buildingId: number
  ): void {
    const list = this.vrShortlist;
    let count = this.vrShortlistCount;

    if (count === VR_SHORTLIST_CAPACITY && score <= list[count - 1].score) {
      return;
    }

    let pos = count;
    while (pos > 0 && score > list[pos - 1].score) {
      pos--;
    }

    let slot: VrConeShortlistItem;
    if (count < VR_SHORTLIST_CAPACITY) {
      slot = list[count];
      count++;
      this.vrShortlistCount = count;
    } else {
      slot = list[VR_SHORTLIST_CAPACITY - 1];
    }

    for (let k = count - 1; k > pos; k--) {
      list[k] = list[k - 1];
    }
    list[pos] = slot;

    slot.score = score;
    slot.px = px;
    slot.py = py;
    slot.pz = pz;
    slot.nx = nx;
    slot.ny = ny;
    slot.nz = nz;
    slot.dist3D = dist3D;
    slot.buildingId = buildingId;
  }

  private insertLaunchShortlist(
    score: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    screenX: number,
    screenY: number,
    distance: number,
    kind: PointLaunchTarget['kind']
  ): void {
    const list = this.launchShortlist;
    let count = this.launchShortlistCount;

    if (count === LAUNCH_SHORTLIST_CAPACITY && score <= list[count - 1].score) {
      return;
    }

    let pos = count;
    while (pos > 0 && score > list[pos - 1].score) {
      pos--;
    }

    let slot: LaunchShortlistItem;
    if (count < LAUNCH_SHORTLIST_CAPACITY) {
      slot = list[count];
      count++;
      this.launchShortlistCount = count;
    } else {
      slot = list[LAUNCH_SHORTLIST_CAPACITY - 1];
    }

    for (let k = count - 1; k > pos; k--) {
      list[k] = list[k - 1];
    }
    list[pos] = slot;

    slot.score = score;
    slot.px = px;
    slot.py = py;
    slot.pz = pz;
    slot.nx = nx;
    slot.ny = ny;
    slot.nz = nz;
    slot.screenX = screenX;
    slot.screenY = screenY;
    slot.distance = distance;
    slot.kind = kind;
  }
}
