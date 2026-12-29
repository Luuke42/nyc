import * as THREE from 'three';
import type { LightingState } from '../types';
import {
  decodeSkylineBinary,
  type BuildingStyle,
  type SkylineTower,
} from './spatialFormat';

/**
 * Distance margin inside `detailRadius` at which horizon LOD towers are fully
 * culled in the vertex shader so near-field high-detail tiles take over with
 * zero Z-fighting and zero per-frame CPU instance rebuilds.
 */
const NEAR_FADE_MARGIN_M = 120;
const NEAR_FADE_BAND_M = 110;

/**
 * Sink each horizon tower slightly below `groundY` so buildings sitting on
 * sloped Manhattan / Palisades / Brooklyn Heights terrain never float while
 * preserving exact true architectural roof elevation (`groundY + height`).
 */
const FOUNDATION_SINK_M = 3.0;

interface SkylineUniforms {
  uPlayerPos: { value: THREE.Vector3 };
  uFadeInner: { value: number };
  uFadeOuter: { value: number };
  uNightEmissive: { value: number };
  uWetness: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyHorizon: { value: THREE.Color };
  uSkyAmbient: { value: THREE.Color };
}

interface StylePaletteSpec {
  readonly colors: readonly number[];
  readonly hueJitter: number;
  readonly satJitter: number;
  readonly lightJitter: number;
}

/**
 * Era-authentic NYC architectural facade palettes keyed by `BuildingStyle` (0..5).
 * Keyed numerically to remain 100% compatible with `isolatedModules` + `const enum`.
 */
const STYLE_PALETTES: Record<BuildingStyle, StylePaletteSpec> = {
  // 0: PreWarBrickBrownstone (< 1920 cast iron, red/terracotta brick, brownstone)
  0: {
    colors: [0x825140, 0x94644b, 0x6f5344, 0xa88b6d, 0x675b55, 0x8a5b48],
    hueJitter: 0.014,
    satJitter: 0.06,
    lightJitter: 0.05,
  },
  // 1: ArtDecoLimestone (1920-1949 stepped Indiana limestone, warm sandstone, granite)
  1: {
    colors: [0xb9aa93, 0xa89780, 0xc2b6a2, 0x999084, 0xaea18e, 0xa1927e],
    hueJitter: 0.012,
    satJitter: 0.05,
    lightJitter: 0.045,
  },
  // 2: MidCenturyCurtain (1950-1989 Seagram bronze, gunmetal steel, satin silver-slate)
  2: {
    colors: [0x59514a, 0x525d69, 0x76818c, 0x626f7c, 0x666d68, 0x6f7982],
    hueJitter: 0.015,
    satJitter: 0.05,
    lightJitter: 0.05,
  },
  // 3: ModernSupertallGlass (1990+ sleek sky-blue / silver-slate curtain wall glass)
  3: {
    colors: [0x688aa4, 0x7993a8, 0x567787, 0x82a1ba, 0x506980, 0x6e8da2],
    hueJitter: 0.016,
    satJitter: 0.06,
    lightJitter: 0.05,
  },
  // 4: CivicGranite (classical / institutional warm granite & limestone)
  4: {
    colors: [0xa9a297, 0xb6b0a6, 0x958f86, 0xa29b8f],
    hueJitter: 0.008,
    satJitter: 0.04,
    lightJitter: 0.04,
  },
  // 5: TimesSquareNeon (Broadway / Midtown billboard & theater glass/steel towers)
  5: {
    colors: [0x4c525d, 0x5c626e, 0x434a57, 0x676f7d],
    hueJitter: 0.012,
    satJitter: 0.05,
    lightJitter: 0.05,
  },
};

function deterministicHash(seed: number): number {
  let x = (seed ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

function resolveSkylineUrls(baseUrl?: string): string[] {
  if (!baseUrl) {
    return ['./world/skyline-lod.bin'];
  }
  const clean = baseUrl.replace(/\/+$/, '');
  if (clean.endsWith('skyline-lod.bin')) {
    return [clean];
  }
  if (clean === '') {
    return ['/world/skyline-lod.bin'];
  }
  if (clean === '.') {
    return ['./world/skyline-lod.bin'];
  }
  if (clean.endsWith('/world') || clean === 'world') {
    return [`${clean}/skyline-lod.bin`];
  }
  return [`${clean}/world/skyline-lod.bin`, `${clean}/skyline-lod.bin`];
}

interface RingPoint {
  readonly x: number;
  readonly z: number;
}

/**
 * Generates an 8-point chamfered-rectangle perimeter ordered counter-clockwise
 * when viewed from +Y (right-handed Y-up outward winding).
 */
function buildChamferRing(halfExtent: number, chamfer: number): RingPoint[] {
  const a = halfExtent - chamfer;
  const b = halfExtent;
  return [
    { x: -a, z: b },  // 0 -> 1: +Z front face
    { x: a, z: b },   // 1 -> 2: +X/+Z chamfer
    { x: b, z: a },   // 2 -> 3: +X right face
    { x: b, z: -a },  // 3 -> 4: +X/-Z chamfer
    { x: a, z: -b },  // 4 -> 5: -Z back face
    { x: -a, z: -b }, // 5 -> 6: -X/-Z chamfer
    { x: -b, z: -a }, // 6 -> 7: -X left face
    { x: -b, z: a },  // 7 -> 0: -X/+Z chamfer
  ];
}

/**
 * Builds a multi-tiered architectural unit skyscraper geometry (`X,Z ∈ [-0.5, 0.5]`, `Y ∈ [0, 1]`):
 *  - Chamfered octagonal-rectangle main shaft with split podium AO band (`y: 0.00 -> 0.89`)
 *  - 45° beveled stone/metal cornice setback shoulder (`y: 0.89 -> 0.905`)
 *  - Recessed architectural crown tier (`y: 0.905 -> 0.962`)
 *  - Recessed rooftop parapet deck (`y = 0.962`)
 *  - Chamfered mechanical penthouse / elevator core (`y: 0.962 -> 1.00`)
 *
 * Uses crisp split normals per face and stores `(partId, bakedAO)` in `aPartAo`.
 * Total: 104 triangles per tower — film-reference silhouette in a single GPU draw call.
 */
function createSkylineTowerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const partAos: number[] = [];
  const indices: number[] = [];

  const pushVertex = (
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    partId: number,
    ao: number
  ): number => {
    const idx = positions.length / 3;
    positions.push(px, py, pz);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
    partAos.push(partId, ao);
    return idx;
  };

  /**
   * Connects two 8-vertex rings `(ringA at yA)` -> `(ringB at yB)` with split
   * crisp per-face normals and outward CCW triangle winding.
   */
  const addRingLoft = (
    ringA: RingPoint[],
    yA: number,
    aoA: number,
    ringB: RingPoint[],
    yB: number,
    aoB: number,
    partId: number,
    forceUpNormal: boolean
  ): void => {
    for (let i = 0; i < 8; i++) {
      const next = (i + 1) & 7;
      const a0 = ringA[i];
      const a1 = ringA[next];
      const b0 = ringB[i];
      const b1 = ringB[next];

      const ex = a1.x - a0.x;
      const ez = a1.z - a0.z;
      const edgeLen = Math.hypot(ex, ez);

      let nx = 0;
      let ny = 1;
      let nz = 0;
      if (!forceUpNormal) {
        const upx = b0.x - a0.x;
        const upy = yB - yA;
        const upz = b0.z - a0.z;
        // Cross product (edge) x (up) gives outward normal in right-handed Y-up space
        nx = 0 * upz - ez * upy;
        ny = ez * upx - ex * upz;
        nz = ex * upy - 0 * upx;
        const invLen = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;
      }

      const v0 = pushVertex(a0.x, yA, a0.z, nx, ny, nz, 0, yA, partId, aoA);
      const v1 = pushVertex(a1.x, yA, a1.z, nx, ny, nz, edgeLen, yA, partId, aoA);
      const v2 = pushVertex(b1.x, yB, b1.z, nx, ny, nz, edgeLen, yB, partId, aoB);
      const v3 = pushVertex(b0.x, yB, b0.z, nx, ny, nz, 0, yB, partId, aoB);

      indices.push(v0, v1, v2, v0, v2, v3);
    }
  };

  const shaftRing = buildChamferRing(0.5, 0.042);
  const crownRing = buildChamferRing(0.455, 0.038);
  const penthouseRing = buildChamferRing(0.285, 0.03);

  // 1. Lower podium shaft segment (street-canyon AO ramp from 0.64 -> 0.96)
  addRingLoft(shaftRing, 0.0, 0.64, shaftRing, 0.14, 0.96, 0.0, false);

  // 2. Main skyscraper shaft (`y: 0.14 -> 0.89`)
  addRingLoft(shaftRing, 0.14, 0.96, shaftRing, 0.89, 1.0, 0.0, false);

  // 3. Beveled upper cornice / setback shoulder (`y: 0.89 -> 0.906`)
  addRingLoft(shaftRing, 0.89, 0.94, crownRing, 0.906, 0.9, 1.0, false);

  // 4. Recessed upper architectural crown / mechanical tier (`y: 0.906 -> 0.962`)
  addRingLoft(crownRing, 0.906, 0.84, crownRing, 0.962, 1.0, 1.0, false);

  // 5. Recessed horizontal roof deck around mechanical penthouse (`y = 0.962`)
  addRingLoft(crownRing, 0.962, 0.92, penthouseRing, 0.962, 0.72, 3.0, true);

  // 6. Chamfered rooftop mechanical penthouse / elevator core (`y: 0.962 -> 1.00`)
  addRingLoft(penthouseRing, 0.962, 0.78, penthouseRing, 1.0, 0.98, 2.0, false);

  // 7. Penthouse roof cap (`y = 1.00`)
  const centerIdx = pushVertex(0, 1.0, 0, 0, 1, 0, 0.5, 1.0, 2.5, 0.96);
  const capRingStart = positions.length / 3;
  for (let i = 0; i < 8; i++) {
    const p = penthouseRing[i];
    pushVertex(p.x, 1.0, p.z, 0, 1, 0, p.x + 0.5, 1.0, 2.5, 0.9);
  }
  for (let i = 0; i < 8; i++) {
    const next = (i + 1) & 7;
    indices.push(centerIdx, capRingStart + i, capRingStart + next);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aPartAo', new THREE.Float32BufferAttribute(partAos, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();

  return geometry;
}

/**
 * Generates a 4-point square perimeter ordered counter-clockwise when viewed
 * from +Y (right-handed Y-up outward winding).
 */
function buildSquareRing(halfExtent: number): RingPoint[] {
  return [
    { x: -halfExtent, z: halfExtent },  // 0 -> 1: +Z front face
    { x: halfExtent, z: halfExtent },   // 1 -> 2: +X right face
    { x: halfExtent, z: -halfExtent },  // 2 -> 3: -Z back face
    { x: -halfExtent, z: -halfExtent }, // 3 -> 0: -X left face
  ];
}

/**
 * Builds a sleek 20-triangle Quest 3S mobile-VR LOD unit skyscraper geometry
 * (`X,Z ∈ [-0.5, 0.5]`, `Y ∈ [0, 1]`):
 *  - 4 crisp vertical facade walls (`y: 0.00 -> 0.92`, 8 triangles)
 *  - 4 clean 45° beveled/chamfered cornice crown faces (`y: 0.92 -> 1.00`, 8 triangles)
 *  - 4-triangle symmetric rooftop cap (`y = 1.00`, 4 triangles)
 *
 * Total: 20 triangles per tower (6,257 towers -> 125,140 triangles in 1 draw call
 * vs. 650,728 triangles on the 104-triangle high-poly geometry), sharing the exact
 * same `aPartAo`, `aTowerDims`, procedural PBR window shader, crown lighting, and
 * supertall FAA rooftop beacon layout.
 */
function createLowPolySkylineTowerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const partAos: number[] = [];
  const indices: number[] = [];

  const pushVertex = (
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    partId: number,
    ao: number
  ): number => {
    const idx = positions.length / 3;
    positions.push(px, py, pz);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
    partAos.push(partId, ao);
    return idx;
  };

  const addQuadRingLoft = (
    ringA: RingPoint[],
    yA: number,
    aoA: number,
    ringB: RingPoint[],
    yB: number,
    aoB: number,
    partId: number
  ): void => {
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) & 3;
      const a0 = ringA[i];
      const a1 = ringA[next];
      const b0 = ringB[i];
      const b1 = ringB[next];

      const ex = a1.x - a0.x;
      const ez = a1.z - a0.z;
      const edgeLen = Math.hypot(ex, ez);

      const upx = b0.x - a0.x;
      const upy = yB - yA;
      const upz = b0.z - a0.z;
      // Cross product (edge) x (up) gives outward normal in right-handed Y-up space
      let nx = 0 * upz - ez * upy;
      let ny = ez * upx - ex * upz;
      let nz = ex * upy - 0 * upx;
      const invLen = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const v0 = pushVertex(a0.x, yA, a0.z, nx, ny, nz, 0, yA, partId, aoA);
      const v1 = pushVertex(a1.x, yA, a1.z, nx, ny, nz, edgeLen, yA, partId, aoA);
      const v2 = pushVertex(b1.x, yB, b1.z, nx, ny, nz, edgeLen, yB, partId, aoB);
      const v3 = pushVertex(b0.x, yB, b0.z, nx, ny, nz, 0, yB, partId, aoB);

      indices.push(v0, v1, v2, v0, v2, v3);
    }
  };

  const shaftRing = buildSquareRing(0.5);
  const crownTopRing = buildSquareRing(0.42);

  // 1. Main vertical skyscraper shaft (8 triangles, street-canyon base AO ramp)
  addQuadRingLoft(shaftRing, 0.0, 0.84, shaftRing, 0.92, 1.0, 0.0);

  // 2. Clean 45° beveled top cornice / setback crown shoulder (8 triangles)
  addQuadRingLoft(shaftRing, 0.92, 0.93, crownTopRing, 1.0, 1.0, 1.0);

  // 3. Flat rooftop cap (4 symmetric triangles around center for FAA beacon + tar roof)
  const centerIdx = pushVertex(0, 1.0, 0, 0, 1, 0, 0.5, 1.0, 2.5, 0.96);
  const capRingStart = positions.length / 3;
  for (let i = 0; i < 4; i++) {
    const p = crownTopRing[i];
    pushVertex(p.x, 1.0, p.z, 0, 1, 0, p.x + 0.5, 1.0, 2.5, 0.9);
  }
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) & 3;
    indices.push(centerIdx, capRingStart + i, capRingStart + next);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aPartAo', new THREE.Float32BufferAttribute(partAos, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();

  return geometry;
}

/**
 * Creates the custom `MeshStandardMaterial` with `onBeforeCompile` GPU horizon
 * culling/cross-fade and 2-octave anti-aliased procedural NYC skyscraper windows.
 */
function createSkylineMaterial(uniforms: SkylineUniforms): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.65,
    metalness: 0.25,
    fog: true,
  });

  material.customProgramCacheKey = () => 'skyline-horizon-pbr-v2';

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    // -------------------------------------------------------------------------
    // VERTEX SHADER: GPU radial hiding inside `detailRadius - 120m` + smooth rim
    // -------------------------------------------------------------------------
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec4 aTowerDims;
attribute vec2 aPartAo;
uniform vec3 uPlayerPos;
uniform float uFadeInner;
uniform float uFadeOuter;
varying vec2 vSkyUv;
varying vec3 vSkyLocalPos;
varying vec3 vSkyLocalNormal;
varying vec3 vSkyWorldPos;
varying vec3 vSkyWorldNormal;
varying vec4 vSkyTowerDims;
varying vec2 vSkyPartAo;
varying float vSkyFade;
varying float vSkyDist;
`
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3( position );
float skyVis = 1.0;
float skyDistXZ = 10000.0;
vec3 skyWorldPosCalc = (modelMatrix * vec4(transformed, 1.0)).xyz;
vec3 skyWorldNormCalc = normalize(mat3(modelMatrix) * normal);
#ifdef USE_INSTANCING
  vec3 skyInstOrigin = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  float skyFootprintR = min(0.5 * max(aTowerDims.x, aTowerDims.z), 36.0);
  skyDistXZ = length(skyInstOrigin.xz - uPlayerPos.xz);
  float skyEdgeDist = max(0.0, skyDistXZ - skyFootprintR);
  if (uFadeOuter > uFadeInner + 0.001) {
    skyVis = smoothstep(uFadeInner, uFadeOuter, skyEdgeDist);
  }
  // Slightly tuck transitioning towers inside near-field detailed shells (zero Z-fighting)
  float skyXzTuck = mix(0.935, 1.0, skyVis);
  float skyYTuck  = mix(0.925, 1.0, skyVis);
  transformed.xz *= skyXzTuck;
  transformed.y  *= skyYTuck;
  skyWorldPosCalc = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  vec3 skyInvScaleSq = 1.0 / max(vec3(aTowerDims.x, aTowerDims.y + ${FOUNDATION_SINK_M.toFixed(1)}, aTowerDims.z), vec3(1.0));
  skyInvScaleSq *= skyInvScaleSq;
  skyWorldNormCalc = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * (normal * skyInvScaleSq)));
#endif
vSkyUv = uv;
vSkyLocalPos = position;
vSkyLocalNormal = normal;
vSkyWorldPos = skyWorldPosCalc;
vSkyWorldNormal = skyWorldNormCalc;
vSkyTowerDims = aTowerDims;
vSkyPartAo = aPartAo;
vSkyFade = skyVis;
vSkyDist = skyDistXZ;
`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
#ifdef USE_INSTANCING
  if (skyVis <= 0.002) {
    // Discard near-field horizon instances cleanly in clip space (0 overdraw, 0 Z-fighting)
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
#endif
`
      );

    // -------------------------------------------------------------------------
    // FRAGMENT SHADER: Ordered Bayer fade + sleek daytime sky-reflective glass &
    // warm limestone/granite facades + smooth transition to 20km twinkling night grid
    // -------------------------------------------------------------------------
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uNightEmissive;
uniform float uWetness;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyAmbient;
varying vec2 vSkyUv;
varying vec3 vSkyLocalPos;
varying vec3 vSkyLocalNormal;
varying vec3 vSkyWorldPos;
varying vec3 vSkyWorldNormal;
varying vec4 vSkyTowerDims;
varying vec2 vSkyPartAo;
varying float vSkyFade;
varying float vSkyDist;

float skyHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Analytic fwidth-filtered repeating pulse to eliminate distant skyline moire
float skyWindowPulse(float coord, float duty, float fw) {
  float halfGap = 0.5 * (1.0 - duty);
  float edge = clamp(fw * 0.72, 0.025, max(0.03, halfGap * 0.95));
  float f = fract(coord);
  float pulse = smoothstep(halfGap - edge, halfGap + edge, f)
              * (1.0 - smoothstep(1.0 - halfGap - edge, 1.0 - halfGap + edge, f));
  float filterBlend = smoothstep(0.32, 1.05, fw);
  return mix(pulse, duty, filterBlend);
}
`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float skyFullW = vSkyTowerDims.x;
float skyFullH = vSkyTowerDims.y;
float skyFullD = vSkyTowerDims.z;
float skyStyle = floor(vSkyTowerDims.w);
float skySeed  = fract(vSkyTowerDims.w);

vec3 skyAbsN = abs(vSkyLocalNormal);
float skyPart = vSkyPartAo.x;
float skyAo = vSkyPartAo.y;
// Only horizontal roof decks (3.0) and penthouse roof caps (2.5) are tar/gravel roofs;
// beveled architectural cornice shoulders (1.0) keep their stone/metal/glass facade finish.
float skyIsRoof = step(2.25, skyPart);
float skyIsVerticalWall = step(skyAbsN.y, 0.55);
float skyIsFlatWall = skyIsVerticalWall * step(0.85, max(skyAbsN.x, skyAbsN.z));

float skyFaceWidthM = (skyAbsN.z > skyAbsN.x) ? skyFullW : skyFullD;
float skyFaceId = (skyAbsN.z > skyAbsN.x)
  ? (vSkyLocalNormal.z > 0.0 ? 1.0 : 2.0)
  : (vSkyLocalNormal.x > 0.0 ? 3.0 : 4.0);
float skyXMeters = vSkyUv.x * skyFaceWidthM;
float skyYMeters = max(0.0, vSkyLocalPos.y * (skyFullH + ${FOUNDATION_SINK_M.toFixed(1)}) - ${FOUNDATION_SINK_M.toFixed(1)});
float skyYFrac = clamp(skyYMeters / max(skyFullH, 1.0), 0.0, 1.0);

// Style-specific architectural bay spacing & PBR glass/masonry characteristics
float skyBayW = 2.6;
float skyFloorH = 3.8;
float skyDutyX = 0.55;
float skyDutyY = 0.60;
float skyWallRough = 0.78;
float skyGlassRough = 0.20;
float skyWallMetal = 0.10;
float skyGlassMetal = 0.32;
float skyIsGlassTower = 0.0;

if (skyStyle < 0.5) {
  // 0: Pre-War Brick & Brownstone
  skyBayW = 2.6; skyFloorH = 3.4; skyDutyX = 0.44; skyDutyY = 0.54;
  skyWallRough = 0.86; skyGlassRough = 0.26; skyWallMetal = 0.04; skyGlassMetal = 0.22;
  skyIsGlassTower = 0.0;
} else if (skyStyle < 1.5) {
  // 1: Art Deco Limestone
  skyBayW = 2.8; skyFloorH = 3.7; skyDutyX = 0.48; skyDutyY = 0.62;
  skyWallRough = 0.76; skyGlassRough = 0.22; skyWallMetal = 0.06; skyGlassMetal = 0.28;
  skyIsGlassTower = 0.0;
} else if (skyStyle < 2.5) {
  // 2: Mid-Century Curtain Wall
  skyBayW = 2.5; skyFloorH = 3.9; skyDutyX = 0.76; skyDutyY = 0.54;
  skyWallRough = 0.46; skyGlassRough = 0.16; skyWallMetal = 0.34; skyGlassMetal = 0.48;
  skyIsGlassTower = 0.78;
} else if (skyStyle < 3.5) {
  // 3: Modern Supertall Glass
  skyBayW = 2.7; skyFloorH = 4.2; skyDutyX = 0.86; skyDutyY = 0.78;
  skyWallRough = 0.34; skyGlassRough = 0.12; skyWallMetal = 0.44; skyGlassMetal = 0.62;
  skyIsGlassTower = 1.0;
} else if (skyStyle < 4.5) {
  // 4: Civic Granite
  skyBayW = 3.2; skyFloorH = 4.5; skyDutyX = 0.42; skyDutyY = 0.60;
  skyWallRough = 0.80; skyGlassRough = 0.24; skyWallMetal = 0.05; skyGlassMetal = 0.22;
  skyIsGlassTower = 0.0;
} else {
  // 5: Times Square Neon & Commercial Glass
  skyBayW = 2.5; skyFloorH = 3.8; skyDutyX = 0.76; skyDutyY = 0.64;
  skyWallRough = 0.40; skyGlassRough = 0.15; skyWallMetal = 0.38; skyGlassMetal = 0.52;
  skyIsGlassTower = 0.85;
}

// Compute 2x2 quad derivatives BEFORE any conditional discard so Adreno 740 evaluates fwidth on uniform control flow!
float skyUBay = skyXMeters / skyBayW;
float skyVFloor = skyYMeters / skyFloorH;
float skyFwU = fwidth(skyUBay);
float skyFwV = fwidth(skyVFloor);

// Smooth screen-door Bayer 4x4 cross-fade across the outer 110m transition band
if (vSkyFade < 0.999) {
  float bx0 = mod(floor(gl_FragCoord.x), 2.0);
  float by0 = mod(floor(gl_FragCoord.y), 2.0);
  float bx1 = mod(floor(gl_FragCoord.x * 0.5), 2.0);
  float by1 = mod(floor(gl_FragCoord.y * 0.5), 2.0);
  float bayer = ((abs(bx0 - by0) * 2.0 + by0) * 4.0 + (abs(bx1 - by1) * 2.0 + by1) + 0.5) * 0.0625;
  if (vSkyFade < bayer) discard;
}

// Smooth daylight -> dusk -> night weighting:
// Midday (0.05) -> skyNightRamp = 0.0, skyDayFactor = 1.0
// Golden Hour (0.35) -> skyNightRamp ~ 0.13, skyDayFactor ~ 0.88 (sleek daytime glass + warm stone!)
// Dawn (0.55) -> skyNightRamp ~ 0.48, skyDayFactor ~ 0.46
// Night (1.00) -> skyNightRamp = 1.0, skyDayFactor = 0.0
float skyNightRamp = smoothstep(0.18, 0.94, uNightEmissive);
float skyDayFactor = 1.0 - smoothstep(0.24, 0.86, uNightEmissive);
float skyDistSoften = smoothstep(1200.0, 6500.0, vSkyDist);

// Mechanical louver bands every ~24 floors on tall skyscrapers
float skyFloorIdx = floor(skyVFloor);
float skyIsMechFloor = step(135.0, skyFullH) * step(22.5, mod(skyFloorIdx + floor(skySeed * 9.0), 24.0)) * step(6.0, skyFloorIdx);

float skyWinX = skyWindowPulse(skyUBay, skyDutyX, skyFwU);
float skyWinY = skyWindowPulse(skyVFloor, skyDutyY, skyFwV);
float skyFacadeBand = smoothstep(3.2, 5.8, skyYMeters) * (1.0 - smoothstep(0.935, 0.955, skyYFrac));
float skyAllowWin = skyIsFlatWall * step(skyPart, 1.5) * skyFacadeBand * (1.0 - skyIsMechFloor);
float skyGlassMask = skyWinX * skyWinY * skyAllowWin;

// Physical daytime sky-reflection gradient & gentle curtain-wall sheen (zero checkerboard noise!)
vec3 skyToCam = cameraPosition - vSkyWorldPos;
float skyToCamLen = length(skyToCam);
vec3 skyViewDir = skyToCamLen > 1e-4 ? (skyToCam / skyToCamLen) : vec3(0.0, 1.0, 0.0);
vec3 skyWN = normalize(vSkyWorldNormal);
float skyNdotV = clamp(dot(skyWN, skyViewDir), 0.0, 1.0);
float skyFresnel = pow(max(0.0, 1.0 - skyNdotV), 2.4);
float skySunFace = max(dot(skyWN, uSunDir), 0.0);
vec3 skySkyBand = mix(
  uSkyHorizon * 0.92,
  uSkyAmbient * 1.10 + vec3(0.08, 0.15, 0.26),
  clamp(0.22 + 0.62 * skyYFrac, 0.0, 1.0)
);
// Subtle horizontal floor-ribbon architectural reflection variation (smooth, non-noisy)
float skyStorySheen = 0.95 + 0.08 * sin(skyFloorIdx * 0.85 + skySeed * 19.0);
vec3 skyGlassDayRefl = mix(
  diffuseColor.rgb * mix(vec3(0.56, 0.60, 0.66), vec3(0.76, 0.84, 0.92), skyIsGlassTower),
  skySkyBand * 0.72 + diffuseColor.rgb * 0.26,
  clamp((0.28 + 0.42 * skyIsGlassTower) * (0.65 + 0.55 * skyFresnel), 0.0, 0.88)
) * skyStorySheen;
// Subtle warm golden-hour/sunlit sky reflection lift on sun-facing glass towers
skyGlassDayRefl += uSunColor * (skySunFace * (0.04 + 0.08 * skyFresnel) * skyIsGlassTower * skyDayFactor);

// Deep architectural navy-charcoal glass at night so twinkling lights pop cleanly
vec3 skyGlassNight = mix(
  diffuseColor.rgb * vec3(0.24, 0.29, 0.38),
  vec3(0.06, 0.10, 0.16),
  0.48 + 0.32 * skyIsGlassTower
);
vec3 skyGlassTint = mix(skyGlassNight, skyGlassDayRefl, skyDayFactor);

// By day, keep masonry window-to-stone contrast restrained and distance-softened so
// limestone/granite/brick towers never read as black-and-white checkerboards;
// glass curtain walls remain sleek and continuous with subtle horizontal spandrel rhythm.
float skyDayBlend = mix(
  mix(0.46, 0.24, skyDistSoften),
  mix(0.72, 0.58, skyDistSoften),
  skyIsGlassTower
);
float skyGlassMix = skyGlassMask * mix(0.74, skyDayBlend, skyDayFactor);
diffuseColor.rgb = mix(diffuseColor.rgb, skyGlassTint, skyGlassMix);

// Gentle sunlit vertical height gradation (subtle canyon shadow at base -> crisp sunlit crown)
diffuseColor.rgb *= mix(0.86, 1.05, pow(max(0.0, skyYFrac), 0.68));

// Restrained mechanical louver bands & rooftop mechanical penthouses
diffuseColor.rgb *= mix(1.0, mix(0.56, 0.72, skyDayFactor), skyIsMechFloor * skyIsFlatWall * step(skyPart, 1.5));
diffuseColor.rgb *= mix(1.0, 0.76, step(1.5, skyPart) * (1.0 - skyIsRoof));

// Weathered NYC tar / gravel rooftop surfaces
vec3 skyRoofColor = vec3(0.14, 0.142, 0.145);
diffuseColor.rgb = mix(diffuseColor.rgb, skyRoofColor, skyIsRoof);

// Baked architectural podium & overhang AO
diffuseColor.rgb *= skyAo;
`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
// Slightly soften ultra-mirror glass roughness at extreme distance to prevent pixel sparkle
float skyGlassRoughLod = mix(skyGlassRough, min(0.36, skyGlassRough + 0.14), skyDistSoften * skyDayFactor);
float skySurfRough = mix(skyWallRough, skyGlassRoughLod, skyGlassMask);
skySurfRough = mix(skySurfRough, 0.88, skyIsRoof);
skySurfRough *= (1.0 - uWetness * mix(0.22, 0.36, skyGlassMask));
roughnessFactor = clamp(skySurfRough, 0.08, 0.95);
`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
float skySurfMetal = mix(skyWallMetal, skyGlassMetal, skyGlassMask);
skySurfMetal = mix(skySurfMetal, 0.04, skyIsRoof);
metalnessFactor = clamp(skySurfMetal, 0.0, 0.82);
`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
// Smooth dusk-to-night activation: ZERO daytime window emissive at Midday (0.05),
// barely-there warm amber hints at Golden Hour (0.35), smoothly building through Dawn (0.55)
// into crisp twinkling golden/ivory/white NYC skyline lights at Night (1.0)!
float skyNightPower = pow(max(0.0, skyNightRamp), 1.75);
if (skyNightPower > 0.002) {
  // 1) Fine office-suite & window grid (razor-sharp from 0.8km to ~4.5km)
  float suiteCol = floor(skyUBay * 0.5);
  float floorRand = skyHash21(vec2(skyFloorIdx + skySeed * 197.0, skyFaceId * 13.7 + skySeed * 53.0));
  float suiteRand = skyHash21(vec2(suiteCol + skySeed * 311.0, skyFloorIdx * 1.37 + skyFaceId * 7.1));
  float paneRand  = skyHash21(vec2(floor(skyUBay) + skySeed * 419.0, skyFloorIdx * 2.13 + skyFaceId * 3.7));

  // Office occupancy grows organically as twilight deepens into full NYC night
  float occShift = (1.0 - skyNightRamp) * 0.34;
  float floorActive = step(0.40 + occShift * 0.45, floorRand);
  float suiteActive = step(0.50 + occShift - 0.22 * floorActive, suiteRand);
  float fineLit = suiteActive * (0.48 + 0.52 * step(0.30 + occShift * 0.3, paneRand));

  // 2) Macro floor-band & cluster grid (sparkling, moire-free out to 20km!)
  float macroU = skyUBay * 0.24;
  float macroV = skyVFloor * 0.34;
  float macroMask = skyWindowPulse(macroU, 0.72, skyFwU * 0.24)
                  * skyWindowPulse(macroV, 0.62, skyFwV * 0.34);
  float macroFloor = skyHash21(vec2(floor(macroV) + skySeed * 131.0, skyFaceId * 19.3 + skySeed * 71.0));
  float macroCluster = skyHash21(vec2(floor(macroU) + skySeed * 223.0, floor(macroV) * 1.7 + skyFaceId * 5.3));
  float macroLit = step(0.38 + occShift * 0.55, macroFloor) * step(0.34 + occShift * 0.65, macroCluster) * macroMask;

  float distLod = smoothstep(0.35, 1.35, max(skyFwU, skyFwV));
  float windowLit = mix(
    fineLit * skyGlassMask,
    (0.28 * skyGlassMask + 0.90 * macroLit) * skyAllowWin,
    distLod
  );

  // Authentic NYC interior color temperatures (warm tungsten -> warm ivory -> crisp white/cool office)
  float tempHash = skyHash21(vec2(suiteCol * 0.7 + skySeed * 89.0, skyFloorIdx + skyFaceId * 11.3));
  vec3 warmTungsten = vec3(1.00, 0.66, 0.30);
  vec3 warmIvory    = vec3(1.00, 0.87, 0.64);
  vec3 coolOffice   = vec3(0.76, 0.89, 1.00);

  float coolBias = step(1.5, skyStyle) * 0.38 + step(2.5, skyStyle) * 0.14;
  vec3 winColor = mix(warmTungsten, warmIvory, smoothstep(0.15, 0.65, tempHash));
  winColor = mix(winColor, coolOffice, smoothstep(0.62 - coolBias, 0.92 - coolBias, tempHash));
  // Keep early twilight hints softly golden-amber (never harsh cold white pixels at golden hour)
  winColor = mix(warmTungsten * 0.9, winColor, smoothstep(0.12, 0.68, skyNightRamp));

  // Subtle brightness variation per lit suite
  float suiteLuma = 0.65 + 0.65 * skyHash21(vec2(suiteCol + skySeed * 67.0, skyFloorIdx * 0.5 + 17.0));
  vec3 skyEmissive = winColor * windowLit * suiteLuma * 1.42;

  // Ground-level lobby & avenue storefront warm glow
  float lobbyBand = (1.0 - smoothstep(2.0, 9.5, skyYMeters)) * skyIsFlatWall * step(skyPart, 0.5);
  float lobbyLit = step(0.28, skyHash21(vec2(floor(skyUBay * 0.35) + skySeed * 73.0, skyFaceId * 5.0)));
  skyEmissive += vec3(1.0, 0.76, 0.44) * lobbyBand * lobbyLit * 0.38;

  // Architectural crown uplighting on tall Art Deco & Modern Supertall skyscrapers
  if (skyFullH > 105.0) {
    float crownTier = step(0.5, skyPart) * step(skyPart, 1.5) * (1.0 - skyIsRoof);
    if (skyStyle > 0.5 && skyStyle < 1.5) {
      // Warm golden Art Deco setback crown floodlight
      float decoGlow = crownTier * smoothstep(0.89, 0.96, skyYFrac);
      skyEmissive += vec3(1.0, 0.78, 0.46) * decoGlow * 0.55;
    } else if (skyStyle > 2.5 && skyStyle < 3.5) {
      // Crisp LED crown rim on Modern Supertall Glass towers
      float ledRim = crownTier * smoothstep(0.942, 0.961, skyYFrac);
      vec3 crownTint = mix(vec3(0.62, 0.85, 1.0), vec3(1.0, 0.90, 0.72), step(0.55, skySeed));
      skyEmissive += crownTint * ledRim * 0.75;
    }
    // Pinpoint red FAA aviation obstruction beacon atop supertall penthouses (> 185m)
    if (skyFullH > 185.0 && skyPart > 1.75) {
      float capBeacon = (1.0 - smoothstep(0.02, 0.085, length(vSkyLocalPos.xz)))
                      * step(2.25, skyPart) * step(skyPart, 2.75);
      float rimGlint = smoothstep(0.991, 1.0, skyYFrac)
                     * step(1.75, skyPart) * step(skyPart, 2.25) * 0.25;
      skyEmissive += vec3(2.1, 0.12, 0.08) * (capBeacon + rimGlint);
    }
  }

  // Times Square / Broadway glowing neon billboard facade bands (style == 5)
  if (skyStyle > 4.5 && skyIsFlatWall > 0.5 && skyPart < 0.5) {
    float neonZone = smoothstep(0.05, 0.12, skyYFrac) * (1.0 - smoothstep(0.58, 0.70, skyYFrac));
    float signCol = floor(skyXMeters / 8.5);
    float signRow = floor(skyYMeters / 11.0);
    float signHash = skyHash21(vec2(signCol + skySeed * 97.0, signRow + skyFaceId * 19.0));
    float signOn = step(0.32, signHash);
    float signFrame = skyWindowPulse(skyXMeters / 8.5, 0.84, skyFwU * (skyBayW / 8.5))
                    * skyWindowPulse(skyYMeters / 11.0, 0.80, skyFwV * (skyFloorH / 11.0));
    vec3 neonCol = vec3(0.14, 0.86, 1.00);
    if (signHash > 0.80) {
      neonCol = vec3(1.00, 0.16, 0.58);
    } else if (signHash > 0.62) {
      neonCol = vec3(1.00, 0.76, 0.14);
    } else if (signHash > 0.46) {
      neonCol = vec3(1.00, 0.28, 0.14);
    }
    skyEmissive += neonCol * neonZone * signOn * signFrame * 1.75;
  }

  // Preserve crisp distant jewel-like skyline brilliance across 20km atmospheric depth at night
  float distSparkleBoost = mix(1.0, 1.68, smoothstep(2200.0, 11500.0, vSkyDist) * skyNightRamp);
  totalEmissiveRadiance += skyEmissive * skyNightPower * distSparkleBoost;
}
`
      );
  };

  return material;
}

/**
 * Renders the complete 20km 1:1 Greater New York skyline horizon (all 6,257
 * Manhattan, Brooklyn, Long Island City, and Jersey City towers from
 * `public/world/skyline-lod.bin`) in a single GPU `THREE.InstancedMesh` draw call.
 *
 * Features zero per-frame CPU allocations or matrix rebuilds: near-field LOD
 * handoff within `detailRadius - 120m` and 20km night skyscraper illumination
 * run entirely on the GPU via `MeshStandardMaterial.onBeforeCompile`.
 */
export class SkylineHorizon {
  private scene: THREE.Scene | null = null;
  private mesh: THREE.InstancedMesh | null = null;
  private highPolyGeom: THREE.BufferGeometry | null = null;
  private lowPolyGeom: THREE.BufferGeometry | null = null;
  private lowPolyMode = false;
  private material: THREE.MeshStandardMaterial | null = null;
  private disposed = false;
  private loadSeq = 0;

  private readonly uniforms: SkylineUniforms = {
    uPlayerPos: { value: new THREE.Vector3() },
    uFadeInner: { value: 0 },
    uFadeOuter: { value: 0 },
    uNightEmissive: { value: 0 },
    uWetness: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-0.65, 0.24, 0.72).normalize() },
    uSunColor: { value: new THREE.Color(0xffb46b) },
    uSkyHorizon: { value: new THREE.Color(0xd49164) },
    uSkyAmbient: { value: new THREE.Color(0x736b8e) },
  };

  public async load(scene: THREE.Scene, baseUrl?: string): Promise<void> {
    this.disposed = false;
    const seq = ++this.loadSeq;
    this.disposeResources();
    this.scene = scene;

    const buffer = await this.fetchSkylineBuffer(baseUrl);
    if (this.disposed || seq !== this.loadSeq) {
      return;
    }

    const towers = decodeSkylineBinary(buffer);
    if (towers.length === 0) {
      return;
    }

    this.buildInstancedSkyline(scene, towers);
  }

  /**
   * Switches between the 104-triangle multi-tiered skyline geometry (desktop/PCVR)
   * and the 20-triangle beveled shaft LOD geometry (Quest 3S mobile VR), slashing
   * all 6,257 horizon towers from 650,728 down to ~125,140 triangles in 1 draw call
   * while preserving the full 20km Greater NYC horizon.
   */
  public setLowPolyMode(enabled: boolean): void {
    this.lowPolyMode = enabled;
    if (!this.mesh) {
      return;
    }
    const targetGeom = enabled ? this.lowPolyGeom : this.highPolyGeom;
    if (targetGeom && this.mesh.geometry !== targetGeom) {
      this.mesh.geometry = targetGeom;
    }
  }

  public update(
    playerPos: THREE.Vector3,
    detailRadius: number,
    lighting: LightingState
  ): void {
    this.uniforms.uPlayerPos.value.copy(playerPos);

    const fadeInner = Math.max(0, detailRadius - NEAR_FADE_MARGIN_M);
    const fadeOuter =
      detailRadius > 1 ? Math.max(fadeInner + NEAR_FADE_BAND_M, detailRadius) : 0;
    this.uniforms.uFadeInner.value = fadeInner;
    this.uniforms.uFadeOuter.value = fadeOuter;

    this.uniforms.uNightEmissive.value = THREE.MathUtils.clamp(
      lighting.nightEmissive,
      0,
      1.5
    );
    this.uniforms.uWetness.value = THREE.MathUtils.clamp(lighting.wetness, 0, 1);
    if (lighting.sunDirection.lengthSq() > 1e-6) {
      this.uniforms.uSunDir.value.copy(lighting.sunDirection).normalize();
    }
    this.uniforms.uSunColor.value.copy(lighting.sunColor);
    this.uniforms.uSkyHorizon.value.copy(lighting.fogColor);
    this.uniforms.uSkyAmbient.value.copy(lighting.ambientColor);
  }

  public dispose(): void {
    this.disposed = true;
    this.loadSeq++;
    this.disposeResources();
    this.scene = null;
  }

  private disposeResources(): void {
    if (this.mesh) {
      if (this.mesh.parent) {
        this.mesh.parent.remove(this.mesh);
      } else if (this.scene) {
        this.scene.remove(this.mesh);
      }
      this.mesh.dispose();
      this.mesh = null;
    }
    if (this.highPolyGeom) {
      this.highPolyGeom.dispose();
      this.highPolyGeom = null;
    }
    if (this.lowPolyGeom) {
      this.lowPolyGeom.dispose();
      this.lowPolyGeom = null;
    }
    if (this.material) {
      this.material.dispose();
      this.material = null;
    }
  }

  private async fetchSkylineBuffer(baseUrl?: string): Promise<ArrayBuffer> {
    const candidates = resolveSkylineUrls(baseUrl);
    let lastStatus = 0;
    let lastUrl = candidates[0];

    for (const url of candidates) {
      lastUrl = url;
      const response = await fetch(url);
      if (response.ok) {
        return response.arrayBuffer();
      }
      lastStatus = response.status;
    }

    throw new Error(
      `Failed to load skyline horizon LOD from "${lastUrl}" (HTTP ${lastStatus})`
    );
  }

  private buildInstancedSkyline(
    scene: THREE.Scene,
    towers: readonly SkylineTower[]
  ): void {
    const count = towers.length;
    const highPolyGeom = createSkylineTowerGeometry();
    const lowPolyGeom = createLowPolySkylineTowerGeometry();
    const towerDims = new Float32Array(count * 4);
    const towerDimsAttr = new THREE.InstancedBufferAttribute(towerDims, 4);
    highPolyGeom.setAttribute('aTowerDims', towerDimsAttr);
    lowPolyGeom.setAttribute('aTowerDims', towerDimsAttr);

    const material = createSkylineMaterial(this.uniforms);
    const activeGeom = this.lowPolyMode ? lowPolyGeom : highPolyGeom;
    const mesh = new THREE.InstancedMesh(activeGeom, material, count);
    mesh.name = 'skyline-horizon-lod';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // All 6,257 towers span ~20km around the player; keep always active for GPU per-instance culling
    mesh.frustumCulled = false;

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const upAxis = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const tower = towers[i];
      const fullW = Math.max(4.0, tower.halfW * 2.0);
      const fullD = Math.max(4.0, tower.halfD * 2.0);
      const height = Math.max(10.0, tower.height);

      // Verified against NYC tile footprints: Three.js right-handed rotY = -tower.angle
      position.set(tower.cx, tower.groundY - FOUNDATION_SINK_M, tower.cz);
      quaternion.setFromAxisAngle(upAxis, -tower.angle);
      scale.set(fullW, height + FOUNDATION_SINK_M, fullD);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);

      const styleIdx =
        tower.style >= 0 && tower.style <= 5 ? tower.style : (2 as BuildingStyle);
      const h1 = deterministicHash(i * 3 + 11);
      const h2 = deterministicHash(i * 3 + 29);
      const h3 = deterministicHash(i * 3 + 47);

      const palette = STYLE_PALETTES[styleIdx];
      const baseHex = palette.colors[Math.floor(h1 * palette.colors.length)];
      color.setHex(baseHex);
      color.offsetHSL(
        (h2 - 0.5) * 2.0 * palette.hueJitter,
        (h3 - 0.5) * 2.0 * palette.satJitter,
        (h1 - 0.5) * 2.0 * palette.lightJitter
      );
      mesh.setColorAt(i, color);

      // Pack exact world dimensions (m) + integer style + deterministic seed in [0.02, 0.96]
      const seedFrac = 0.02 + h2 * 0.94;
      const o = i * 4;
      towerDims[o] = fullW;
      towerDims[o + 1] = height;
      towerDims[o + 2] = fullD;
      towerDims[o + 3] = styleIdx + seedFrac;
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
    mesh.computeBoundingSphere();

    this.highPolyGeom = highPolyGeom;
    this.lowPolyGeom = lowPolyGeom;
    this.material = material;
    this.mesh = mesh;
    scene.add(mesh);
  }
}
