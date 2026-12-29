import * as THREE from 'three';
import type { LightingState } from '../types';
import { CLOUD_SHADOW_GLSL_SNIPPET } from '../rendering/volumetricClouds';

export interface ArchitectureMaterialSet {
  styles: THREE.MeshStandardMaterial[]; // length 6, indexed by BuildingStyle 0..5
  roof: THREE.MeshStandardMaterial;
  podium: THREE.MeshStandardMaterial;
  roadAsphalt: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  parkGrass: THREE.MeshStandardMaterial;
  parkPlaza: THREE.MeshStandardMaterial;
  spireMetal: THREE.MeshStandardMaterial;
  update(lighting: LightingState, time: number, cameraPos: THREE.Vector3): void;
  setQualityMode(highParallax: boolean): void;
  dispose(): void;
}

interface SharedArchUniforms {
  uTime: { value: number };
  uNightEmissive: { value: number };
  uWetness: { value: number };
  uQualityTier: { value: number }; // 1.0 = PC full ray-box 3D parallax, 0.0 = Quest 3S fast 1-sample depth
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyHorizonColor: { value: THREE.Color };
  uSkyAmbientColor: { value: THREE.Color };
  uCameraPos: { value: THREE.Vector3 };
  uCloudWindOffset: { value: THREE.Vector2 };
  uCloudCoverage: { value: number };
  uCloudDensity: { value: number };
  uCloudShadowStrength: { value: number };
  uSnowCover: { value: number };
  uFogHeightDensity: { value: number };
  uLightningFlash: { value: number };
  uLightningDir: { value: THREE.Vector3 };
  uRainIntensity: { value: number };
}

interface BuildingShaderConfig {
  styleId: number;
  roomCols: number;
  roomRows: number;
  roomDepth: number;
  roomAspect: number;
  parallaxStrength: number;
  occupancy: number;
  emissiveBoost: number;
  glassReflectDarken: number;
  glassReflectStrength: number;
}

interface WetGroundShaderConfig {
  puddleStrength: number;
  puddleScale: number;
  wetDarken: number;
  minWetRoughness: number;
  puddleRoughness: number;
  macroVariation: number;
  rippleStrength: number;
  basePuddleFloor: number;
  puddleFresnelBoost: number;
  isRoadSurface: number;
}

interface FacadeTextureBundle {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  orm: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

interface SurfaceTextureBundle {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  orm: THREE.CanvasTexture;
}

type MaterialWithDefaultAttrs = THREE.MeshStandardMaterial & {
  defaultAttributeValues?: Record<string, number[]>;
};

// ============================================================================
// Deterministic PRNG & Seamless 256x256 Multi-Octave Tileable Noise Tables
// ============================================================================

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashGrid(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function buildSeamlessNoise256(
  seed: number,
  basePeriod: number,
  octaves: number,
  persistence: number
): Float32Array {
  const size = 256;
  const out = new Float32Array(size * size);
  let amp = 1.0;
  let ampSum = 0.0;
  let period = basePeriod;

  for (let o = 0; o < octaves; o++) {
    const octSeed = seed + o * 1013;
    const invSize = period / size;
    for (let y = 0; y < size; y++) {
      const fy = y * invSize;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const y1 = y0 + 1;
      const rowOff = y * size;
      for (let x = 0; x < size; x++) {
        const fx = x * invSize;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const x1 = x0 + 1;

        const v00 = hashGrid(x0, y0, period, octSeed);
        const v10 = hashGrid(x1, y0, period, octSeed);
        const v01 = hashGrid(x0, y1, period, octSeed);
        const v11 = hashGrid(x1, y1, period, octSeed);

        const vx0 = v00 + (v10 - v00) * sx;
        const vx1 = v01 + (v11 - v01) * sx;
        out[rowOff + x] += (vx0 + (vx1 - vx0) * sy) * amp;
      }
    }
    ampSum += amp;
    amp *= persistence;
    period *= 2;
  }

  const invSum = 1 / ampSum;
  for (let i = 0; i < out.length; i++) {
    out[i] *= invSum;
  }
  return out;
}

/**
 * Bilinear periodic lookup into a 256x256 seamless noise table.
 * Eliminates 4x4 blockiness when sampling macro noise across 1024x1024 canvases.
 */
function sampleNoiseBilinear(noise: Float32Array, fx: number, fy: number): number {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const ix0 = x0 & 255;
  const iy0 = (y0 & 255) << 8;
  const ix1 = (x0 + 1) & 255;
  const iy1 = ((y0 + 1) & 255) << 8;

  const v00 = noise[iy0 | ix0];
  const v10 = noise[iy0 | ix1];
  const v01 = noise[iy1 | ix0];
  const v11 = noise[iy1 | ix1];

  const vx0 = v00 + (v10 - v00) * tx;
  const vx1 = v01 + (v11 - v01) * tx;
  return vx0 + (vx1 - vx0) * ty;
}

// ============================================================================
// Canvas2D Utilities, ORM Packing & Periodic Sobel Normal Map Generator
// ============================================================================

function createCanvas2D(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural PBR generation');
  }
  return { canvas, ctx };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Encodes our unified ORM + Mask channels into an RGB canvas fill style:
 *   R = Window / Feature mask (0 = masonry/metal, 1 = glass pane)
 *   G = Roughness (consumed natively by Three.js roughnessMap)
 *   B = Metalness (consumed natively by Three.js metalnessMap)
 */
function ormRgb(windowMask: number, roughness: number, metalness: number): string {
  const r = clampByte(Math.round(windowMask * 255));
  const g = clampByte(Math.round(roughness * 255));
  const b = clampByte(Math.round(metalness * 255));
  return `rgb(${r},${g},${b})`;
}

function grayRgb(height01: number): string {
  const g = clampByte(Math.round(height01 * 255));
  return `rgb(${g},${g},${g})`;
}

function applyRgbGrain(
  ctx: CanvasRenderingContext2D,
  size: number,
  noise: Float32Array,
  scale: number,
  strength: number,
  warmBias = 0,
  ormCtx?: CanvasRenderingContext2D
): void {
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  const ormData = ormCtx ? ormCtx.getImageData(0, 0, size, size).data : null;
  for (let y = 0; y < size; y++) {
    const fy = y * scale;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      if (ormData && ormData[idx] > 180) continue; // keep low-E architectural glass clean
      const n = (sampleNoiseBilinear(noise, x * scale, fy) - 0.5) * strength;
      data[idx] = clampByte(data[idx] + n + warmBias * n);
      data[idx + 1] = clampByte(data[idx + 1] + n);
      data[idx + 2] = clampByte(data[idx + 2] + n - warmBias * n);
    }
  }
  ctx.putImageData(img, 0, 0);
}

function applyHeightGrain(
  ctx: CanvasRenderingContext2D,
  size: number,
  noise: Float32Array,
  scale: number,
  amplitude: number,
  ormCtx?: CanvasRenderingContext2D
): void {
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  const ormData = ormCtx ? ormCtx.getImageData(0, 0, size, size).data : null;

  for (let y = 0; y < size; y++) {
    const fy = y * scale;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      // Preserve smooth glass panes when an ORM mask is supplied
      if (ormData && ormData[idx] > 180) continue;
      const n = (sampleNoiseBilinear(noise, x * scale, fy) - 0.5) * amplitude;
      const v = clampByte(data[idx] + n);
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Adds tactile variation ONLY to Roughness (G channel), keeping R windowMask razor-sharp. */
function applyRoughnessGrain(
  ctx: CanvasRenderingContext2D,
  size: number,
  noise: Float32Array,
  scale: number,
  amplitude: number
): void {
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const fy = y * scale;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      if (data[idx] > 180) continue; // keep glass roughness ultra-clean
      const n = (sampleNoiseBilinear(noise, x * scale, fy) - 0.5) * amplitude;
      data[idx + 1] = clampByte(data[idx + 1] + n);
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Generates a 100% seamless OpenGL tangent-space Normal Map from an 8-bit heightmap
 * canvas using a periodic 3x3 Sobel filter (+X right, +Y up, +Z out).
 */
function heightCanvasToNormalTexture(
  heightCanvas: HTMLCanvasElement,
  strength: number,
  registry: Set<THREE.Texture>
): THREE.CanvasTexture {
  const size = heightCanvas.width;
  const mask = size - 1;
  const srcCtx = heightCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) {
    throw new Error('Height canvas context missing during Sobel normal pass');
  }
  const src = srcCtx.getImageData(0, 0, size, size).data;

  const { canvas: dstCanvas, ctx: dstCtx } = createCanvas2D(size);
  const dstImg = dstCtx.createImageData(size, size);
  const dst = dstImg.data;
  const scale = strength / 1020.0;

  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size;
    const yc = y * size;
    const yp = ((y + 1) & mask) * size;

    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;

      const tl = src[(ym + xm) << 2];
      const tm = src[(ym + x) << 2];
      const tr = src[(ym + xp) << 2];
      const ml = src[(yc + xm) << 2];
      const mr = src[(yc + xp) << 2];
      const bl = src[(yp + xm) << 2];
      const bm = src[(yp + x) << 2];
      const br = src[(yp + xp) << 2];

      // OpenGL tangent-space convention (Three.js flipY = true):
      // nx = -dh/du -> (left - right)
      // ny = -dh/dv = +dh/dy_canvas -> (bottom - top)
      const nx = (tl + 2 * ml + bl - (tr + 2 * mr + br)) * scale;
      const ny = (bl + 2 * bm + br - (tl + 2 * tm + tr)) * scale;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + 1.0);

      const outIdx = (yc + x) << 2;
      dst[outIdx] = clampByte(Math.round((nx * invLen * 0.5 + 0.5) * 255));
      dst[outIdx + 1] = clampByte(Math.round((ny * invLen * 0.5 + 0.5) * 255));
      dst[outIdx + 2] = clampByte(Math.round((invLen * 0.5 + 0.5) * 255));
      dst[outIdx + 3] = 255;
    }
  }

  dstCtx.putImageData(dstImg, 0, 0);
  return configureTexture(dstCanvas, THREE.NoColorSpace, registry);
}

function configureTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  registry: Set<THREE.Texture>
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  registry.add(tex);
  return tex;
}

// ============================================================================
// PS5 Photographic PBR Architectural Facade Generators (1024x1024)
// ============================================================================

/**
 * Style 0: Photographic Pre-War Manhattan Brick & Brownstone (1024x1024)
 * 4 bays x 4 stories (pierStripU <= 0.055 = 56px solid masonry at left edge):
 * Desaturated weathered dark Hudson brick & Manhattan brownstone (ZERO cartoon red!),
 * crisp 32x96 real-scale running-bond mortar courses, carved warm limestone lintels & sills,
 * subtle rain-drip weathering below sills, dark wrought-iron NYC fire-escape accents,
 * window AC units, venetian blinds & warm translucent apartment curtains.
 */
function generatePreWarBrickBrownstone(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  macroNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(1904);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Desaturated weathered lime-mortar bed
  alb.fillStyle = '#847d73';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.36);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.93, 0.0);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Authentic Manhattan running-bond brick scale: 96 fine courses x 32 bricks/row
  const courses = 96;
  const bricksPerRow = 32;
  const courseH = S / courses; // ~10.67px
  const brickW = S / bricksPerRow; // 32px
  const mortarX = 1.6;
  const mortarY = 1.4;

  for (let row = 0; row < courses; row++) {
    const y = row * courseH;
    const offset = (row & 1) === 1 ? brickW * 0.5 : 0;
    const rowWeather = (sampleNoiseBilinear(macroNoise, 24, row * 2.5) - 0.5) * 12;

    for (let col = -1; col <= bricksPerRow; col++) {
      const x = col * brickW + offset;
      const v = rng();
      const toneClass = rng();

      // Desaturated photographic Hudson River / Greenwich Village / Brownstone masonry RGB
      // Kept deliberately low-saturation (~27%) with mid-photographic albedo so shadowed street canyons stay crisp & readable
      let r = 124 + (v - 0.5) * 20 + rowWeather;
      let g = 93 + (v - 0.5) * 15 + rowWeather * 0.85;
      let b = 81 + (v - 0.5) * 13 + rowWeather * 0.78;

      if (toneClass < 0.16) {
        // Soot-darkened kiln-fired Hudson clinker brick
        r = 84 + (v - 0.5) * 14;
        g = 70 + (v - 0.5) * 11;
        b = 64 + (v - 0.5) * 10;
      } else if (toneClass < 0.34) {
        // Warm weathered Manhattan brownstone-umber
        r = 128 + (v - 0.5) * 16;
        g = 105 + (v - 0.5) * 13;
        b = 91 + (v - 0.5) * 12;
      } else if (toneClass < 0.45) {
        // Muted aged ochre-buff clay brick
        r = 136 + (v - 0.5) * 14;
        g = 119 + (v - 0.5) * 12;
        b = 103 + (v - 0.5) * 10;
      }

      const bx = x + mortarX * 0.5;
      const by = y + mortarY * 0.5;
      const bw = brickW - mortarX;
      const bh = courseH - mortarY;

      alb.fillStyle = `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
      alb.fillRect(bx, by, bw, bh);

      // Micro top-edge sunlight bevel & bottom mortar shadow edge
      alb.fillStyle = 'rgba(235,224,208,0.08)';
      alb.fillRect(bx, by, bw, 1.2);
      alb.fillStyle = 'rgba(20,16,14,0.16)';
      alb.fillRect(bx, by + bh - 1.2, bw, 1.2);

      const brickH = 0.63 + (rng() - 0.5) * 0.10;
      hgt.fillStyle = grayRgb(brickH);
      hgt.fillRect(bx, by, bw, bh);

      const brickR = 0.84 + (rng() - 0.5) * 0.10;
      orm.fillStyle = ormRgb(0.0, brickR, 0.0);
      orm.fillRect(bx, by, bw, bh);
    }
  }

  // Subtle vertical urban weathering & soot patina bands across masonry
  for (let i = 0; i < 18; i++) {
    const sx = rng() * S;
    const sw = 14 + rng() * 44;
    const sGrad = alb.createLinearGradient(0, 0, 0, S);
    sGrad.addColorStop(0, `rgba(26,22,20,${(0.11 + rng() * 0.08).toFixed(3)})`);
    sGrad.addColorStop(0.5, 'rgba(26,22,20,0.02)');
    sGrad.addColorStop(1, `rgba(26,22,20,${(0.09 + rng() * 0.07).toFixed(3)})`);
    alb.fillStyle = sGrad;
    alb.fillRect(sx, 0, sw, S);
  }

  // Horizontal weathered Indiana limestone belt courses & carved dentil cornice
  const cell = S / 4; // 256
  for (let floor = 0; floor < 4; floor++) {
    const bandY = floor * cell;
    const isCornice = floor === 0;
    const bandH = isCornice ? 24 : 13;

    const grad = alb.createLinearGradient(0, bandY, 0, bandY + bandH);
    grad.addColorStop(0, '#bab0a0');
    grad.addColorStop(0.45, '#a19686');
    grad.addColorStop(0.85, '#7c7265');
    grad.addColorStop(1, '#585046');
    alb.fillStyle = grad;
    alb.fillRect(0, bandY, S, bandH);

    // Subtle limestone block vertical seams along belt course
    for (let sx = 0; sx < S; sx += 128) {
      alb.fillStyle = 'rgba(42,36,30,0.34)';
      alb.fillRect(sx, bandY, 1.5, bandH);
      hgt.fillStyle = grayRgb(0.48);
      hgt.fillRect(sx, bandY, 1.5, bandH);
    }

    hgt.fillStyle = grayRgb(isCornice ? 0.92 : 0.84);
    hgt.fillRect(0, bandY, S, bandH - 3);
    hgt.fillStyle = grayRgb(0.48);
    hgt.fillRect(0, bandY + bandH - 3, S, 3);
    orm.fillStyle = ormRgb(0.0, 0.78, 0.0);
    orm.fillRect(0, bandY, S, bandH);

    // Cast cornice overhang shadow + rain-wash under belt course
    const underShadow = alb.createLinearGradient(0, bandY + bandH, 0, bandY + bandH + (isCornice ? 26 : 12));
    underShadow.addColorStop(0, 'rgba(18,15,13,0.44)');
    underShadow.addColorStop(1, 'rgba(18,15,13,0.0)');
    alb.fillStyle = underShadow;
    alb.fillRect(0, bandY + bandH, S, isCornice ? 26 : 12);

    if (isCornice) {
      // Crisp carved limestone dentils under top cornice
      for (let dx = 6; dx < S; dx += 20) {
        alb.fillStyle = '#a49989';
        alb.fillRect(dx, bandY + bandH, 10, 9);
        alb.fillStyle = 'rgba(20,16,13,0.42)';
        alb.fillRect(dx, bandY + bandH + 9, 10, 4);
        hgt.fillStyle = grayRgb(0.84);
        hgt.fillRect(dx, bandY + bandH, 10, 9);
        orm.fillStyle = ormRgb(0.0, 0.80, 0.0);
        orm.fillRect(dx, bandY + bandH, 10, 9);
      }
    }
  }

  // 4x4 Recessed Double-Hung NYC Sash Windows with blinds, curtains & window AC units
  // Keep x < 58px solid masonry on col=0 so pierStripU (0.055 = 56.3px) stays 100% masonry!
  const winW = 112;
  const winH = 152;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const cx = col * cell + cell * 0.5;
      const cy = row * cell + cell * 0.55;
      const wx = Math.round(cx - winW * 0.5);
      const wy = Math.round(cy - winH * 0.5);

      // Organic rain-drip dark mineral streaks running down from sill corners
      for (const side of [-1, 1]) {
        const dripX = side < 0 ? wx - 6 : wx + winW - 4;
        const dripLen = 28 + rng() * 24;
        const dGrad = alb.createLinearGradient(0, wy + winH + 12, 0, wy + winH + 12 + dripLen);
        dGrad.addColorStop(0, 'rgba(22,18,15,0.38)');
        dGrad.addColorStop(0.55, 'rgba(24,20,17,0.16)');
        dGrad.addColorStop(1, 'rgba(24,20,17,0.0)');
        alb.fillStyle = dGrad;
        alb.fillRect(dripX, wy + winH + 12, 10, dripLen);
      }
      const centerStain = alb.createLinearGradient(0, wy + winH + 12, 0, wy + winH + 34);
      centerStain.addColorStop(0, 'rgba(24,19,16,0.24)');
      centerStain.addColorStop(1, 'rgba(24,19,16,0.0)');
      alb.fillStyle = centerStain;
      alb.fillRect(wx - 2, wy + winH + 12, winW + 4, 22);

      // Carved warm-grey weathered limestone header lintel + subtle beveled keystone
      const lintelH = 20;
      const lGrad = alb.createLinearGradient(0, wy - lintelH, 0, wy);
      lGrad.addColorStop(0, '#bcb2a2');
      lGrad.addColorStop(0.65, '#a29787');
      lGrad.addColorStop(1, '#686054');
      alb.fillStyle = lGrad;
      alb.fillRect(wx - 10, wy - lintelH, winW + 20, lintelH);
      hgt.fillStyle = grayRgb(0.86);
      hgt.fillRect(wx - 10, wy - lintelH, winW + 20, lintelH);
      orm.fillStyle = ormRgb(0.0, 0.78, 0.0);
      orm.fillRect(wx - 10, wy - lintelH, winW + 20, lintelH);

      // Chamfered limestone keystone
      alb.fillStyle = '#c2b8a8';
      alb.fillRect(cx - 11, wy - lintelH - 4, 22, lintelH + 5);
      alb.fillStyle = 'rgba(28,24,20,0.25)';
      alb.fillRect(cx - 11, wy - lintelH - 4, 1.5, lintelH + 5);
      alb.fillRect(cx + 9.5, wy - lintelH - 4, 1.5, lintelH + 5);
      hgt.fillStyle = grayRgb(0.95);
      hgt.fillRect(cx - 11, wy - lintelH - 4, 22, lintelH + 5);
      orm.fillStyle = ormRgb(0.0, 0.76, 0.0);
      orm.fillRect(cx - 11, wy - lintelH - 4, 22, lintelH + 5);

      // Protruding limestone window sill + twin carved stone corbels
      const sillH = 13;
      const sGrad = alb.createLinearGradient(0, wy + winH, 0, wy + winH + sillH);
      sGrad.addColorStop(0, '#c4baaa');
      sGrad.addColorStop(0.55, '#a39887');
      sGrad.addColorStop(1, '#5e564b');
      alb.fillStyle = sGrad;
      alb.fillRect(wx - 11, wy + winH, winW + 22, sillH);
      hgt.fillStyle = grayRgb(0.94);
      hgt.fillRect(wx - 11, wy + winH, winW + 22, sillH);
      orm.fillStyle = ormRgb(0.0, 0.77, 0.0);
      orm.fillRect(wx - 11, wy + winH, winW + 22, sillH);

      for (const side of [-1, 1]) {
        const bx = side < 0 ? wx - 8 : wx + winW - 2;
        alb.fillStyle = '#8b8070';
        alb.fillRect(bx, wy + winH + sillH, 10, 8);
        hgt.fillStyle = grayRgb(0.80);
        hgt.fillRect(bx, wy + winH + sillH, 10, 8);
      }

      // Deep dark recessed masonry reveal
      alb.fillStyle = '#211c18';
      alb.fillRect(wx - 3, wy - 2, winW + 6, winH + 2);
      hgt.fillStyle = grayRgb(0.22);
      hgt.fillRect(wx - 3, wy - 2, winW + 6, winH + 2);
      orm.fillStyle = ormRgb(0.0, 0.86, 0.0);
      orm.fillRect(wx - 3, wy - 2, winW + 6, winH + 2);

      // Slender painted dark charcoal/green-black wood sash perimeter frame (4px, NOT chunky!)
      alb.fillStyle = '#252725';
      alb.fillRect(wx, wy, winW, winH);
      hgt.fillStyle = grayRgb(0.32);
      hgt.fillRect(wx, wy, winW, winH);
      orm.fillStyle = ormRgb(0.0, 0.46, 0.05);
      orm.fillRect(wx, wy, winW, winH);

      // Glass opening
      const gx = wx + 5;
      const gy = wy + 5;
      const gw = winW - 10;
      const gh = winH - 10;

      // Deep dark reflective architectural glass base
      const gGrad = alb.createLinearGradient(gx, gy, gx, gy + gh);
      gGrad.addColorStop(0, '#182026');
      gGrad.addColorStop(0.5, '#13191e');
      gGrad.addColorStop(1, '#1a1a19');
      alb.fillStyle = gGrad;
      alb.fillRect(gx, gy, gw, gh);
      hgt.fillStyle = grayRgb(0.08);
      hgt.fillRect(gx, gy, gw, gh);
      orm.fillStyle = ormRgb(1.0, 0.10, 0.08);
      orm.fillRect(gx, gy, gw, gh);

      // Subtle interior venetian blinds or warm translucent curtains baked softly behind glass
      const blindStyle = rng();
      if (blindStyle < 0.46) {
        // Horizontal venetian blind slats pulled to varied height
        const blindDrop = Math.round(gh * (0.20 + rng() * 0.46));
        for (let by = gy + 2; by < gy + blindDrop; by += 4) {
          alb.fillStyle = 'rgba(130,124,114,0.22)';
          alb.fillRect(gx + 1, by, gw - 2, 1.5);
        }
      } else if (blindStyle < 0.84) {
        // Warm soft apartment drapery framing left & right edges
        const drapeW = Math.round(gw * (0.16 + rng() * 0.10));
        const dL = alb.createLinearGradient(gx, 0, gx + drapeW, 0);
        dL.addColorStop(0, 'rgba(148,128,104,0.34)');
        dL.addColorStop(0.65, 'rgba(116,98,80,0.16)');
        dL.addColorStop(1, 'rgba(116,98,80,0.0)');
        alb.fillStyle = dL;
        alb.fillRect(gx, gy, drapeW, gh);
        const dR = alb.createLinearGradient(gx + gw, 0, gx + gw - drapeW, 0);
        dR.addColorStop(0, 'rgba(148,128,104,0.34)');
        dR.addColorStop(0.65, 'rgba(116,98,80,0.16)');
        dR.addColorStop(1, 'rgba(116,98,80,0.0)');
        alb.fillStyle = dR;
        alb.fillRect(gx + gw - drapeW, gy, drapeW, gh);
      }

      // Warm cozy apartment interior emissive gradient
      const eGrad = emi.createRadialGradient(
        gx + gw * 0.5,
        gy + gh * 0.52,
        gw * 0.08,
        gx + gw * 0.5,
        gy + gh * 0.5,
        gh * 0.65
      );
      const warmShift = rng();
      if (warmShift < 0.5) {
        eGrad.addColorStop(0, '#ffd48c');
        eGrad.addColorStop(0.7, '#de9448');
        eGrad.addColorStop(1, '#754420');
      } else if (warmShift < 0.85) {
        eGrad.addColorStop(0, '#ffe3b2');
        eGrad.addColorStop(0.7, '#d19858');
        eGrad.addColorStop(1, '#6d4926');
      } else {
        eGrad.addColorStop(0, '#ffbc6b');
        eGrad.addColorStop(0.7, '#bf6d30');
        eGrad.addColorStop(1, '#5a2e14');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(gx, gy, gw, gh);

      // Crisp slender double-hung meeting rail (4px) & razor-thin 2-over-2 muntins (2px)
      const railY = Math.round(gy + gh * 0.48);
      alb.fillStyle = '#2e302c';
      alb.fillRect(gx, railY - 2, gw, 4);
      alb.fillRect(Math.round(cx - 1), gy, 2, gh);
      hgt.fillStyle = grayRgb(0.38);
      hgt.fillRect(gx, railY - 2, gw, 4);
      hgt.fillRect(Math.round(cx - 1), gy, 2, gh);
      orm.fillStyle = ormRgb(0.0, 0.48, 0.05);
      orm.fillRect(gx, railY - 2, gw, 4);
      orm.fillRect(Math.round(cx - 1), gy, 2, gh);
      emi.fillStyle = '#000000';
      emi.fillRect(gx, railY - 2, gw, 4);
      emi.fillRect(Math.round(cx - 1), gy, 2, gh);

      // Authentic Manhattan Window AC Unit on ~28% of apartment windows (solid recessed metal box!)
      const hasAc = ((row * 5 + col * 3) % 7 === 1) || ((row === 2 && col === 3));
      if (hasAc) {
        const acW = 54;
        const acH = 34;
        const acX = Math.round(cx - acW * 0.5);
        const acY = wy + winH - acH - 2;

        // Accordion side filler panels
        alb.fillStyle = '#323436';
        alb.fillRect(gx, acY + 3, acX - gx, acH - 3);
        alb.fillRect(acX + acW, acY + 3, gx + gw - (acX + acW), acH - 3);
        hgt.fillStyle = grayRgb(0.42);
        hgt.fillRect(gx, acY + 3, gw, acH - 3);
        orm.fillStyle = ormRgb(0.0, 0.64, 0.12);
        orm.fillRect(gx, acY + 3, gw, acH - 3);
        emi.fillStyle = '#000000';
        emi.fillRect(gx, acY + 3, gw, acH - 3);

        // Weathered enameled metal AC casing
        const acGrad = alb.createLinearGradient(acX, acY, acX, acY + acH);
        acGrad.addColorStop(0, '#9fa19b');
        acGrad.addColorStop(0.25, '#868983');
        acGrad.addColorStop(1, '#585b57');
        alb.fillStyle = acGrad;
        alb.fillRect(acX, acY, acW, acH);
        // Dark louver exhaust grille slats
        for (let ly = acY + 6; ly < acY + acH - 5; ly += 4) {
          alb.fillStyle = '#2a2d2d';
          alb.fillRect(acX + 5, ly, acW - 10, 2);
        }
        hgt.fillStyle = grayRgb(0.92);
        hgt.fillRect(acX, acY, acW, acH);
        orm.fillStyle = ormRgb(0.0, 0.54, 0.42);
        orm.fillRect(acX, acY, acW, acH);
        emi.fillStyle = '#000000';
        emi.fillRect(acX, acY, acW, acH);
      }
    }
  }

  // Iconic Dark Wrought-Iron NYC Fire Escape Balcony & Slender Diagonal Stair (spanned across cols 1-2)
  // Stays far right of pierStripU (x = 290..735px) so narrow corner jogs never show cut fire escapes!
  const feLeft = 304;
  const feRight = 720;
  const feW = feRight - feLeft;
  for (let row = 0; row < 4; row++) {
    const deckY = row * cell + cell - 26;
    const railTopY = deckY - 46;

    // Subtle cast shadow of fire escape on brick behind it
    alb.fillStyle = 'rgba(14,12,11,0.34)';
    alb.fillRect(feLeft + 4, deckY + 5, feW, 10);

    // Steel balcony floor grate & supporting angle-iron brackets
    alb.fillStyle = '#1b1d1f';
    alb.fillRect(feLeft, deckY, feW, 6);
    alb.fillStyle = '#2c3034';
    alb.fillRect(feLeft, deckY, feW, 2);
    hgt.fillStyle = grayRgb(0.96);
    hgt.fillRect(feLeft, deckY, feW, 6);
    orm.fillStyle = ormRgb(0.0, 0.40, 0.84);
    orm.fillRect(feLeft, deckY, feW, 6);
    emi.fillStyle = '#000000';
    emi.fillRect(feLeft, deckY, feW, 6);

    // Top & mid wrought-iron handrails
    for (const ry of [railTopY, railTopY + 14]) {
      alb.fillStyle = '#232629';
      alb.fillRect(feLeft, ry, feW, 3);
      hgt.fillStyle = grayRgb(0.92);
      hgt.fillRect(feLeft, ry, feW, 3);
      orm.fillStyle = ormRgb(0.0, 0.38, 0.86);
      orm.fillRect(feLeft, ry, feW, 3);
      emi.fillStyle = '#000000';
      emi.fillRect(feLeft, ry, feW, 3);
    }

    // Crisp slender vertical iron pickets
    for (let px = feLeft; px <= feRight; px += 16) {
      alb.fillStyle = '#1e2124';
      alb.fillRect(px, railTopY, 2.2, deckY - railTopY);
      hgt.fillStyle = grayRgb(0.88);
      hgt.fillRect(px, railTopY, 2.2, deckY - railTopY);
      orm.fillStyle = ormRgb(0.0, 0.42, 0.84);
      orm.fillRect(px, railTopY, 2.2, deckY - railTopY);
      emi.fillStyle = '#000000';
      emi.fillRect(px, railTopY, 2.2, deckY - railTopY);
    }

    // Diagonal iron fire-escape ladder connecting floor to floor (symmetrical landings wrap seamlessly!)
    const dir = (row & 1) === 0 ? 1 : -1;
    const xStart = dir > 0 ? feLeft + 116 : feRight - 116;
    const xEnd = dir > 0 ? feRight - 116 : feLeft + 116;
    const yStart = deckY;
    const yEnd = deckY - cell;

    const strokeLadder = (
      target: CanvasRenderingContext2D,
      style: string,
      width: number
    ): void => {
      target.strokeStyle = style;
      target.lineWidth = width;
      for (const oy of [0, S]) {
        target.beginPath();
        target.moveTo(xStart, yStart + oy);
        target.lineTo(xEnd, yEnd + oy);
        target.moveTo(xStart + 14, yStart + oy);
        target.lineTo(xEnd + 14, yEnd + oy);
        target.stroke();
      }
    };
    strokeLadder(alb, '#1d2023', 3.0);
    strokeLadder(hgt, grayRgb(0.93), 3.0);
    strokeLadder(orm, ormRgb(0.0, 0.40, 0.85), 3.0);
    strokeLadder(emi, '#000000', 3.0);
  }

  applyRgbGrain(alb, S, medNoise, 0.25, 16, 0.08, orm);
  applyRgbGrain(alb, S, fineNoise, 1.0, 12, 0.05, orm);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 16, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 16);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.6, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 1: Photographic Art Deco Indiana Limestone (1024x1024)
 * 6 stepped fluted vertical piers x 4 stories (pierStripU <= 0.025 = 25.6px solid limestone!):
 * Crisp warm-pale weathered Indiana limestone with RAZOR-THIN multi-step vertical architectural
 * flutes (NO giant blurry diamond medallions!), recessed dark statuary-bronze horizontal spandrels
 * with precision fine vertical grill ribbing, and deeply shadowed stone lintels.
 */
function generateArtDecoLimestone(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(1931);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Crisp desaturated warm-pale Indiana limestone base (Empire State / 30 Rock)
  alb.fillStyle = '#c4bcb0';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.76);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Fine dressed limestone ashlar horizontal courses (48 crisp courses)
  const stoneCourses = 48;
  const cH = S / stoneCourses;
  for (let i = 0; i < stoneCourses; i++) {
    const y = i * cH;
    const tone = (rng() - 0.5) * 11;
    alb.fillStyle = `rgb(${clampByte(196 + tone)},${clampByte(188 + tone * 0.96)},${clampByte(175 + tone * 0.9)})`;
    alb.fillRect(0, y, S, cH - 1.1);
    alb.fillStyle = 'rgba(58,52,44,0.34)';
    alb.fillRect(0, y + cH - 1.1, S, 1.1);
    hgt.fillStyle = grayRgb(0.56);
    hgt.fillRect(0, y + cH - 1.1, S, 1.1);
  }

  const cols = 6;
  const rows = 4;
  const rowH = S / rows; // 256

  for (let col = 0; col < cols; col++) {
    const x0 = Math.round((col * S) / cols);
    const x1 = Math.round(((col + 1) * S) / cols);
    const bayW = x1 - x0;
    const pierW = 27; // > pierStripU (25.6px) solid limestone at col 0 left edge
    const winX = x0 + pierW;
    const winW = bayW - pierW * 2;

    // Stepped Art Deco limestone pilasters with RAZOR-THIN vertical architectural flutes
    const drawFlutedLimestonePier = (px: number, w: number, mirror: boolean): void => {
      const pGrad = alb.createLinearGradient(px, 0, px + w, 0);
      if (!mirror) {
        pGrad.addColorStop(0, '#cfc8bc');
        pGrad.addColorStop(0.55, '#c1b8ab');
        pGrad.addColorStop(0.82, '#a39a8d');
        pGrad.addColorStop(1, '#756e64');
      } else {
        pGrad.addColorStop(0, '#756e64');
        pGrad.addColorStop(0.18, '#a39a8d');
        pGrad.addColorStop(0.45, '#c1b8ab');
        pGrad.addColorStop(1, '#cfc8bc');
      }
      alb.fillStyle = pGrad;
      alb.fillRect(px, 0, w, S);
      orm.fillStyle = ormRgb(0.0, 0.72, 0.0);
      orm.fillRect(px, 0, w, S);

      // 3 stepped setback depth ledges into the window reveal
      const outerX = mirror ? px + w - 16 : px;
      const midX = mirror ? px + 5 : px + 16;
      const innerX = mirror ? px : px + w - 5;
      hgt.fillStyle = grayRgb(0.95);
      hgt.fillRect(outerX, 0, 16, S);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(midX, 0, 6, S);
      hgt.fillStyle = grayRgb(0.54);
      hgt.fillRect(innerX, 0, 5, S);

      // 3 razor-thin carved vertical Art Deco flutes (1.5px crisp shadow trough + 1px sunlit arris!)
      const fluteOffsets = [3, 8, 13];
      for (let f = 0; f < fluteOffsets.length; f++) {
        const fx = mirror ? px + w - fluteOffsets[f] - 2 : px + fluteOffsets[f];
        alb.fillStyle = 'rgba(54,48,40,0.34)';
        alb.fillRect(fx, 0, 1.8, S);
        alb.fillStyle = 'rgba(242,238,230,0.28)';
        alb.fillRect(fx + 1.8, 0, 1.1, S);
        hgt.fillStyle = grayRgb(0.72);
        hgt.fillRect(fx, 0, 1.8, S);
        hgt.fillStyle = grayRgb(0.98);
        hgt.fillRect(fx + 1.8, 0, 1.1, S);
      }

      // Crisp hairline horizontal limestone block joints across piers
      for (let i = 0; i < stoneCourses; i++) {
        const jy = i * cH;
        alb.fillStyle = 'rgba(52,46,38,0.26)';
        alb.fillRect(px, jy, w, 1.0);
        hgt.fillStyle = grayRgb(0.66);
        hgt.fillRect(px, jy, w, 1.0);
      }
    };

    drawFlutedLimestonePier(x0, pierW, false);
    drawFlutedLimestonePier(x1 - pierW, pierW, true);

    for (let row = 0; row < rows; row++) {
      const y0 = row * rowH;

      // Recessed dark oxidized statuary-bronze Art Deco spandrel (top 68px of each story)
      const spH = 68;
      const spY = y0;
      const spGrad = alb.createLinearGradient(winX, spY, winX, spY + spH);
      spGrad.addColorStop(0, '#181715');
      spGrad.addColorStop(0.22, '#282420');
      spGrad.addColorStop(0.78, '#23201c');
      spGrad.addColorStop(1, '#141311');
      alb.fillStyle = spGrad;
      alb.fillRect(winX, spY, winW, spH);
      hgt.fillStyle = grayRgb(0.30);
      hgt.fillRect(winX, spY, winW, spH);
      orm.fillStyle = ormRgb(0.0, 0.36, 0.80);
      orm.fillRect(winX, spY, winW, spH);

      // Precision fine vertical cast-bronze grill ribbing (16 razor-crisp architectural ribs!)
      const ribCount = 16;
      const ribPad = 5;
      const ribSpan = winW - ribPad * 2;
      for (let r = 0; r < ribCount; r++) {
        const rx = winX + ribPad + (r * ribSpan) / (ribCount - 1);
        const isAccent = r === 0 || r === ribCount - 1 || r === 5 || r === 10;
        // Rib highlight face
        alb.fillStyle = isAccent ? '#584c3c' : '#433b30';
        alb.fillRect(rx - 1, spY + 8, 2.0, spH - 16);
        // Deep micro shadow groove beside each rib
        alb.fillStyle = '#11100e';
        alb.fillRect(rx + 1, spY + 8, 1.5, spH - 16);
        hgt.fillStyle = grayRgb(isAccent ? 0.60 : 0.50);
        hgt.fillRect(rx - 1, spY + 8, 2.0, spH - 16);
        hgt.fillStyle = grayRgb(0.20);
        hgt.fillRect(rx + 1, spY + 8, 1.5, spH - 16);
        orm.fillStyle = ormRgb(0.0, 0.28, 0.86);
        orm.fillRect(rx - 1, spY + 8, 2.0, spH - 16);
      }

      // Sleek stepped horizontal bronze molding fascia bars (top, mid-recess & lower drip cap)
      const drawBronzeBar = (by: number, bh: number, heightVal: number): void => {
        const bGrad = alb.createLinearGradient(0, by, 0, by + bh);
        bGrad.addColorStop(0, '#5a4e3e');
        bGrad.addColorStop(0.5, '#3b3329');
        bGrad.addColorStop(1, '#1a1714');
        alb.fillStyle = bGrad;
        alb.fillRect(winX, by, winW, bh);
        hgt.fillStyle = grayRgb(heightVal);
        hgt.fillRect(winX, by, winW, bh);
        orm.fillStyle = ormRgb(0.0, 0.30, 0.84);
        orm.fillRect(winX, by, winW, bh);
      };
      drawBronzeBar(spY, 5, 0.62);
      drawBronzeBar(spY + Math.round(spH * 0.5) - 2, 4, 0.56);
      drawBronzeBar(spY + spH - 6, 6, 0.72);

      // Deeply shadowed lintel overhang right above window head
      const wy = spY + spH;
      const wh = rowH - spH;
      alb.fillStyle = '#1b1a18';
      alb.fillRect(winX, wy, winW, wh);
      hgt.fillStyle = grayRgb(0.22);
      hgt.fillRect(winX, wy, winW, wh);
      orm.fillStyle = ormRgb(0.0, 0.34, 0.82);
      orm.fillRect(winX, wy, winW, wh);

      // Tall recessed Art Deco window glass opening
      const gx = winX + 4;
      const gy = wy + 5;
      const gw = winW - 8;
      const gh = wh - 13;

      const gGrad = alb.createLinearGradient(gx, gy, gx, gy + gh);
      gGrad.addColorStop(0, '#141a20'); // deep shadowed lintel reflection at top
      gGrad.addColorStop(0.18, '#1f2831');
      gGrad.addColorStop(0.65, '#192128');
      gGrad.addColorStop(1, '#202120');
      alb.fillStyle = gGrad;
      alb.fillRect(gx, gy, gw, gh);
      hgt.fillStyle = grayRgb(0.08);
      hgt.fillRect(gx, gy, gw, gh);
      orm.fillStyle = ormRgb(1.0, 0.10, 0.10);
      orm.fillRect(gx, gy, gw, gh);

      // Subtle Art Deco office venetian blinds behind top of selected windows
      if (rng() < 0.42) {
        const drop = Math.round(gh * (0.16 + rng() * 0.34));
        for (let by = gy + 3; by < gy + drop; by += 4) {
          alb.fillStyle = 'rgba(136,130,118,0.18)';
          alb.fillRect(gx + 1, by, gw - 2, 1.5);
        }
      }

      // Warm golden Empire State / Chrysler office emissive base
      const eGrad = emi.createLinearGradient(gx, gy, gx, gy + gh);
      const tone = rng();
      if (tone < 0.62) {
        eGrad.addColorStop(0, '#ffe4a6');
        eGrad.addColorStop(0.55, '#e8ae58');
        eGrad.addColorStop(1, '#96652c');
      } else {
        eGrad.addColorStop(0, '#ffefd0');
        eGrad.addColorStop(0.55, '#d8b674');
        eGrad.addColorStop(1, '#84683a');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(gx, gy, gw, gh);

      // Razor-thin bronze center mullion (2px) & crisp upper transom bar (2px)
      const midX = Math.round(gx + gw * 0.5);
      const transY = Math.round(gy + gh * 0.22);
      alb.fillStyle = '#332d25';
      alb.fillRect(midX - 1, gy, 2.2, gh);
      alb.fillRect(gx, transY - 1, gw, 2.2);
      hgt.fillStyle = grayRgb(0.36);
      hgt.fillRect(midX - 1, gy, 2.2, gh);
      hgt.fillRect(gx, transY - 1, gw, 2.2);
      orm.fillStyle = ormRgb(0.0, 0.32, 0.84);
      orm.fillRect(midX - 1, gy, 2.2, gh);
      orm.fillRect(gx, transY - 1, gw, 2.2);
      emi.fillStyle = '#000000';
      emi.fillRect(midX - 1, gy, 2.2, gh);
      emi.fillRect(gx, transY - 1, gw, 2.2);

      // Crisp beveled limestone sill ledge with top highlight & shadow drip line
      const sillY = y0 + rowH - 8;
      const sillGrad = alb.createLinearGradient(0, sillY, 0, sillY + 8);
      sillGrad.addColorStop(0, '#cfc8bc');
      sillGrad.addColorStop(0.55, '#b2a99b');
      sillGrad.addColorStop(1, '#6c655b');
      alb.fillStyle = sillGrad;
      alb.fillRect(winX, sillY, winW, 8);
      hgt.fillStyle = grayRgb(0.84);
      hgt.fillRect(winX, sillY, winW, 6);
      hgt.fillStyle = grayRgb(0.50);
      hgt.fillRect(winX, sillY + 6, winW, 2);
      orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
      orm.fillRect(winX, sillY, winW, 8);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0.25, 13, 0.06, orm);
  applyRgbGrain(alb, S, fineNoise, 1.0, 9, 0.03, orm);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 12, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 14);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.8, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 2: Photographic Mid-Century Park Ave / 6th Ave Curtain Wall (1024x1024)
 * 4 structural bays x 4 stories (subdivided into 12 slender tall architectural lites):
 * Sleek anodized dark-bronze & brushed-aluminum structural mullions (NO chunky bars!),
 * cool slate-blue/smoke tinted reflective glass with realistic subtle office blinds,
 * and crisp brushed-aluminum mechanical louver spandrel bands.
 */
function generateMidCenturyCurtain(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(1958);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Anodized dark-bronze / charcoal structural curtain frame base
  alb.fillStyle = '#202124';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.54);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.30, 0.86);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  const rows = 4;
  const rowH = S / rows; // 256
  const bays = 4;
  const bayW = S / bays; // 256
  const litesPerBay = 3; // 12 crisp vertical Park Ave panes across 1024px!

  for (let row = 0; row < rows; row++) {
    const y0 = row * rowH;
    const spandrelH = 62;
    const winY = y0 + spandrelH;
    const winH = rowH - spandrelH - 5;

    // Sleek back-painted smoked slate spandrel glass + mechanical louver band
    const upperSpH = 34;
    const spGrad = alb.createLinearGradient(0, y0, 0, y0 + upperSpH);
    spGrad.addColorStop(0, '#161f28');
    spGrad.addColorStop(0.5, '#212e3a');
    spGrad.addColorStop(1, '#151d26');
    alb.fillStyle = spGrad;
    alb.fillRect(0, y0, S, upperSpH);
    hgt.fillStyle = grayRgb(0.42);
    hgt.fillRect(0, y0, S, upperSpH);
    orm.fillStyle = ormRgb(0.0, 0.16, 0.28);
    orm.fillRect(0, y0, S, upperSpH);

    // Fine brushed-aluminum mechanical intake louver slats (2px pitch — razor crisp!)
    const louverTop = y0 + upperSpH + 2;
    const louverH = spandrelH - upperSpH - 7;
    orm.fillStyle = ormRgb(0.0, 0.42, 0.78);
    orm.fillRect(0, louverTop, S, louverH);
    for (let ly = louverTop; ly < louverTop + louverH; ly += 4) {
      alb.fillStyle = '#484c52';
      alb.fillRect(0, ly, S, 1.5);
      alb.fillStyle = '#121417';
      alb.fillRect(0, ly + 1.5, S, 2.5);
      hgt.fillStyle = grayRgb(0.68);
      hgt.fillRect(0, ly, S, 1.5);
      hgt.fillStyle = grayRgb(0.20);
      hgt.fillRect(0, ly + 1.5, S, 2.5);
    }

    // Precision slender anodized bronze/aluminum horizontal transom caps (4px)
    const drawTransomCap = (ty: number, th: number): void => {
      const tGrad = alb.createLinearGradient(0, ty, 0, ty + th);
      tGrad.addColorStop(0, '#5a534c');
      tGrad.addColorStop(0.5, '#35312d');
      tGrad.addColorStop(1, '#181717');
      alb.fillStyle = tGrad;
      alb.fillRect(0, ty, S, th);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(0, ty, S, th);
      orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
      orm.fillRect(0, ty, S, th);
      emi.fillStyle = '#000000';
      emi.fillRect(0, ty, S, th);
    };
    drawTransomCap(y0, 4);
    drawTransomCap(y0 + upperSpH - 1, 3);
    drawTransomCap(y0 + spandrelH - 5, 5);
    drawTransomCap(y0 + rowH - 5, 5);

    // 4 structural bays x 3 tall smoked slate-blue curtain glass panes per bay
    for (let b = 0; b < bays; b++) {
      const bx0 = b * bayW + 8;
      const innerBayW = bayW - 16;
      const liteW = innerBayW / litesPerBay;

      for (let l = 0; l < litesPerBay; l++) {
        const lx = Math.round(bx0 + l * liteW) + (l > 0 ? 1 : 0);
        const lw = Math.round(liteW) - (l > 0 ? 2 : 1);
        const shift = (rng() - 0.5) * 9;

        // Cool desaturated slate-blue / smoke architectural curtain glass
        const gGrad = alb.createLinearGradient(lx, winY, lx, winY + winH);
        gGrad.addColorStop(
          0,
          `rgb(${clampByte(36 + shift)},${clampByte(50 + shift)},${clampByte(63 + shift)})`
        );
        gGrad.addColorStop(
          0.48,
          `rgb(${clampByte(26 + shift)},${clampByte(38 + shift)},${clampByte(49 + shift)})`
        );
        gGrad.addColorStop(
          1,
          `rgb(${clampByte(20 + shift)},${clampByte(29 + shift)},${clampByte(38 + shift)})`
        );
        alb.fillStyle = gGrad;
        alb.fillRect(lx, winY, lw, winH);

        // Subtle tempered glass micro-bulge in heightmap for authentic curtain-wall shimmer
        const cGrad = hgt.createRadialGradient(
          lx + lw * 0.5,
          winY + winH * 0.5,
          6,
          lx + lw * 0.5,
          winY + winH * 0.5,
          winH * 0.62
        );
        cGrad.addColorStop(0, grayRgb(0.18 + (rng() - 0.5) * 0.03));
        cGrad.addColorStop(1, grayRgb(0.13));
        hgt.fillStyle = cGrad;
        hgt.fillRect(lx, winY, lw, winH);

        orm.fillStyle = ormRgb(1.0, 0.095 + rng() * 0.02, 0.16);
        orm.fillRect(lx, winY, lw, winH);

        // Realistic subtle horizontal venetian office blinds behind top of glass
        if (rng() < 0.52) {
          const drop = Math.round(winH * (0.14 + rng() * 0.42));
          for (let by = winY + 3; by < winY + drop; by += 3.5) {
            alb.fillStyle = 'rgba(130,142,154,0.16)';
            alb.fillRect(lx + 1, by, lw - 2, 1.2);
          }
        }

        // Corporate office emissive gradient
        const eGrad = emi.createLinearGradient(lx, winY, lx, winY + winH);
        const t = rng();
        if (t < 0.45) {
          eGrad.addColorStop(0, '#eef4ff');
          eGrad.addColorStop(0.45, '#c4d5eb');
          eGrad.addColorStop(1, '#70849c');
        } else if (t < 0.80) {
          eGrad.addColorStop(0, '#fff1d4');
          eGrad.addColorStop(0.48, '#d4c19e');
          eGrad.addColorStop(1, '#7c705c');
        } else {
          eGrad.addColorStop(0, '#d4ecff');
          eGrad.addColorStop(0.48, '#96bdd6');
          eGrad.addColorStop(1, '#526b7e');
        }
        emi.fillStyle = eGrad;
        emi.fillRect(lx, winY, lw, winH);

        // Razor-thin 3px brushed aluminum/bronze intermediate curtain mullion
        if (l > 0) {
          const subMx = Math.round(bx0 + l * liteW);
          alb.fillStyle = '#484542';
          alb.fillRect(subMx - 1.5, winY, 3, winH);
          alb.fillStyle = '#18181a';
          alb.fillRect(subMx - 0.5, winY, 1, winH);
          hgt.fillStyle = grayRgb(0.68);
          hgt.fillRect(subMx - 1.5, winY, 3, winH);
          orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
          orm.fillRect(subMx - 1.5, winY, 3, winH);
          emi.fillStyle = '#000000';
          emi.fillRect(subMx - 1.5, winY, 3, winH);
        }
      }
    }
  }

  // Sleek projecting anodized dark-bronze / brushed-aluminum primary structural I-beam fins (halfW = 7.5px)
  for (let b = 0; b <= bays; b++) {
    const mx = b * bayW;
    const halfW = 7.5;
    const drawPrimaryFin = (cx: number): void => {
      const mGrad = alb.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
      mGrad.addColorStop(0, '#141416');
      mGrad.addColorStop(0.22, '#3a342e');
      mGrad.addColorStop(0.46, '#5c544b'); // crisp brushed bronze-aluminum catchlight ridge
      mGrad.addColorStop(0.54, '#24211f'); // slender architectural center flute
      mGrad.addColorStop(0.78, '#3b352f');
      mGrad.addColorStop(1, '#141416');
      alb.fillStyle = mGrad;
      alb.fillRect(cx - halfW, 0, halfW * 2, S);

      hgt.fillStyle = grayRgb(0.95);
      hgt.fillRect(cx - halfW + 2, 0, halfW * 2 - 4, S);
      hgt.fillStyle = grayRgb(0.68);
      hgt.fillRect(cx - halfW, 0, 2, S);
      hgt.fillRect(cx + halfW - 2, 0, 2, S);

      orm.fillStyle = ormRgb(0.0, 0.26, 0.88);
      orm.fillRect(cx - halfW, 0, halfW * 2, S);
      emi.fillStyle = '#000000';
      emi.fillRect(cx - halfW, 0, halfW * 2, S);
    };
    drawPrimaryFin(mx);
    if (b === 0) drawPrimaryFin(S);
  }

  applyRgbGrain(alb, S, fineNoise, 1.0, 5, 0.0, orm);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 5, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 9);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.0, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 3: Ultra-Crisp Hudson Yards / One Vanderbilt Low-Iron Supertall Glass (1024x1024)
 * 4 structural bays x 4 stories (subdivided into 12 tall floor-to-ceiling low-iron glass units):
 * Ultra-low glass roughness (0.06..0.11, envMapIntensity 2.2), razor-thin architectural silver
 * mullions & silicone weather-seals, sleek shadow-box floor slabs, subtle glass roller-wave
 * cushion normals for authentic gliding Manhattan skyline mirror reflections.
 */
function generateModernSupertallGlass(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(2021);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Clean low-iron architectural sky-mirror glass base
  alb.fillStyle = '#243647';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.42);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(1.0, 0.075, 0.22);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  const rows = 4;
  const rowH = S / rows; // 256
  const panes = 12; // 3 razor-crisp tall floor-to-ceiling lites per structural bay
  const paneW = S / panes; // ~85.33px

  for (let row = 0; row < rows; row++) {
    const y0 = row * rowH;
    const slabH = 28; // sleek thin Hudson Yards structural floor-slab shadow-box
    const winY = y0 + slabH;
    const winH = rowH - slabH;

    // 12 crisp low-iron glass curtain panes per floor with subtle coating tint & polish variation
    for (let p = 0; p < panes; p++) {
      const px = Math.round(p * paneW);
      const pw = Math.round((p + 1) * paneW) - px;
      const tintShift = (rng() - 0.5) * 11;
      const coolShift = (rng() - 0.5) * 8;

      const gGrad = alb.createLinearGradient(px, winY, px, winY + winH);
      gGrad.addColorStop(
        0,
        `rgb(${clampByte(42 + tintShift)},${clampByte(62 + tintShift)},${clampByte(80 + tintShift + coolShift)})`
      );
      gGrad.addColorStop(
        0.48,
        `rgb(${clampByte(30 + tintShift)},${clampByte(47 + tintShift)},${clampByte(64 + tintShift + coolShift)})`
      );
      gGrad.addColorStop(
        1,
        `rgb(${clampByte(22 + tintShift)},${clampByte(36 + tintShift)},${clampByte(50 + tintShift + coolShift)})`
      );
      alb.fillStyle = gGrad;
      alb.fillRect(px + 1, winY + 1, pw - 2, winH - 2);

      // Subtle visible interior dropped-ceiling soffit shadow strip right below floor slab
      const ceilSoffit = alb.createLinearGradient(0, winY + 1, 0, winY + 24);
      ceilSoffit.addColorStop(0, 'rgba(195,212,228,0.16)');
      ceilSoffit.addColorStop(1, 'rgba(195,212,228,0.0)');
      alb.fillStyle = ceilSoffit;
      alb.fillRect(px + 1, winY + 1, pw - 2, 23);

      // Subtle laminated glass oil-canning cushion wave in heightmap (breaks flat mirror look!)
      const cx = px + pw * (0.44 + rng() * 0.12);
      const cy = winY + winH * (0.44 + rng() * 0.12);
      const rGrad = hgt.createRadialGradient(cx, cy, 8, cx, cy, winH * 0.62);
      const bulge = 0.45 + (rng() - 0.5) * 0.05;
      rGrad.addColorStop(0, grayRgb(bulge));
      rGrad.addColorStop(1, grayRgb(0.39));
      hgt.fillStyle = rGrad;
      hgt.fillRect(px + 1, winY + 1, pw - 2, winH - 2);

      // Ultra-crisp low-iron glass roughness: 0.06..0.115
      const paneRough = 0.062 + rng() * 0.048;
      orm.fillStyle = ormRgb(1.0, paneRough, 0.22);
      orm.fillRect(px + 1, winY + 1, pw - 2, winH - 2);

      // Crisp Class-A architectural office ceiling & column glow
      const eGrad = emi.createLinearGradient(px, winY, px, winY + winH);
      const t = rng();
      if (t < 0.55) {
        eGrad.addColorStop(0, '#ffffff');
        eGrad.addColorStop(0.24, '#d8e8fa');
        eGrad.addColorStop(1, '#849cb5');
      } else if (t < 0.85) {
        eGrad.addColorStop(0, '#fff3dc');
        eGrad.addColorStop(0.28, '#e6d3b0');
        eGrad.addColorStop(1, '#948368');
      } else {
        eGrad.addColorStop(0, '#daf4ff');
        eGrad.addColorStop(0.28, '#a6d2ec');
        eGrad.addColorStop(1, '#64859c');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(px + 1, winY + 1, pw - 2, winH - 2);
    }

    // Sleek recessed shadow-box floor-slab spandrel strip (low-iron glass over silver-slate slab)
    const sGrad = alb.createLinearGradient(0, y0, 0, y0 + slabH);
    sGrad.addColorStop(0, '#1e2833');
    sGrad.addColorStop(0.24, '#4c5e6f');
    sGrad.addColorStop(0.76, '#344352');
    sGrad.addColorStop(1, '#182029');
    alb.fillStyle = sGrad;
    alb.fillRect(0, y0, S, slabH);
    hgt.fillStyle = grayRgb(0.50);
    hgt.fillRect(0, y0, S, slabH);
    orm.fillStyle = ormRgb(0.0, 0.13, 0.42);
    orm.fillRect(0, y0, S, slabH);
    emi.fillStyle = '#000000';
    emi.fillRect(0, y0, S, slabH);

    // Razor-thin precision brushed-silver horizontal mullion caps (2.5px)
    alb.fillStyle = '#c4ced8';
    alb.fillRect(0, y0, S, 2.5);
    alb.fillRect(0, y0 + slabH - 2.5, S, 2.5);
    hgt.fillStyle = grayRgb(0.76);
    hgt.fillRect(0, y0, S, 2.5);
    hgt.fillRect(0, y0 + slabH - 2.5, S, 2.5);
    orm.fillStyle = ormRgb(0.0, 0.22, 0.94);
    orm.fillRect(0, y0, S, 2.5);
    orm.fillRect(0, y0 + slabH - 2.5, S, 2.5);
  }

  // Razor-thin architectural silver-titanium vertical mullions & structural silicone glazing seams
  for (let p = 0; p <= panes; p++) {
    const mx = Math.round(p * paneW);
    const isMajor = p % 3 === 0; // structural bay boundary every 256px
    const w = isMajor ? 5 : 2.2;
    const drawSilverMullion = (cx: number): void => {
      if (isMajor) {
        // Sleek brushed-silver vertical fin cap + razor hairline shadow seam
        alb.fillStyle = '#bac4ce';
        alb.fillRect(cx - w * 0.5, 0, w, S);
        alb.fillStyle = '#242b33';
        alb.fillRect(cx - 0.6, 0, 1.2, S);
        hgt.fillStyle = grayRgb(0.78);
        hgt.fillRect(cx - w * 0.5, 0, w, S);
        orm.fillStyle = ormRgb(0.0, 0.22, 0.94);
        orm.fillRect(cx - w * 0.5, 0, w, S);
      } else {
        // Ultra-crisp structural silicone weather-seal + specular silver edge catch
        alb.fillStyle = '#1e252d';
        alb.fillRect(cx - 1.1, 0, 2.2, S);
        alb.fillStyle = '#8b97a4';
        alb.fillRect(cx - 1.1, 0, 0.8, S);
        hgt.fillStyle = grayRgb(0.56);
        hgt.fillRect(cx - 1.1, 0, 2.2, S);
        orm.fillStyle = ormRgb(0.0, 0.28, 0.84);
        orm.fillRect(cx - 1.1, 0, 2.2, S);
      }
      emi.fillStyle = '#000000';
      emi.fillRect(cx - w * 0.5, 0, w, S);
    };
    drawSilverMullion(mx);
    if (p === 0) drawSilverMullion(S);
  }

  applyRgbGrain(alb, S, fineNoise, 1.0, 3, 0.0, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 5);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 2.9, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 4: Monumental Beaux-Arts Civic Granite (1024x1024)
 * 4 arched classical bays x 3 monumental stories (pierStripU <= 0.045 = 46px solid granite!):
 * Desaturated Milford/Westerly ashlar granite with deeply chamfered rusticated joints,
 * sculpted radiating voussoirs, deeply shaded recessed window reveals, and fine bronze fanlights.
 */
function generateCivicGranite(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(1911);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Deeply shadowed rusticated granite mortar joint bed
  alb.fillStyle = '#524e48';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.24);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.94, 0.0);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Monumental rusticated ashlar granite courses (24 courses x 8 dressed blocks)
  const courses = 24;
  const cH = S / courses;
  const blocksPerRow = 8;
  const bW = S / blocksPerRow;

  for (let r = 0; r < courses; r++) {
    const y = r * cH;
    const off = (r & 1) === 1 ? bW * 0.5 : 0;
    for (let c = -1; c <= blocksPerRow; c++) {
      const x = c * bW + off;
      const v = (rng() - 0.5) * 18;
      // Desaturated architectural warm-cool grey granite (NO flat yellow/beige!)
      const baseR = 162 + v;
      const baseG = 158 + v * 0.97;
      const baseB = 151 + v * 0.94;
      alb.fillStyle = `rgb(${clampByte(baseR)},${clampByte(baseG)},${clampByte(baseB)})`;
      alb.fillRect(x + 2.5, y + 3, bW - 5, cH - 6);

      // Chiseled rusticated V-chamfer top catchlight & bottom undercut shadow
      alb.fillStyle = 'rgba(248,246,240,0.20)';
      alb.fillRect(x + 2.5, y + 3, bW - 5, 2.5);
      alb.fillStyle = 'rgba(24,22,19,0.28)';
      alb.fillRect(x + 2.5, y + cH - 5.5, bW - 5, 2.8);

      // Stepped bevel height profile for strong rusticated ashlar normal depth
      hgt.fillStyle = grayRgb(0.58);
      hgt.fillRect(x + 2, y + 2.5, bW - 4, cH - 5);
      hgt.fillStyle = grayRgb(0.80 + (rng() - 0.5) * 0.05);
      hgt.fillRect(x + 4.5, y + 5, bW - 9, cH - 10);

      orm.fillStyle = ormRgb(0.0, 0.78 + (rng() - 0.5) * 0.07, 0.0);
      orm.fillRect(x + 2.5, y + 3, bW - 5, cH - 6);
    }
  }

  // Classical entablatures, fluted granite pilasters & monumental arched windows (4 x 3)
  const cols = 4;
  const rows = 3;
  const cellW = S / cols; // 256
  const rowH = S / rows;

  for (let row = 0; row < rows; row++) {
    const y0 = Math.round(row * rowH);
    const bandH = row === 0 ? 28 : 18;

    const cGrad = alb.createLinearGradient(0, y0, 0, y0 + bandH);
    cGrad.addColorStop(0, '#c0bbb2');
    cGrad.addColorStop(0.55, '#a49f96');
    cGrad.addColorStop(1, '#635f58');
    alb.fillStyle = cGrad;
    alb.fillRect(0, y0, S, bandH);
    hgt.fillStyle = grayRgb(0.94);
    hgt.fillRect(0, y0, S, bandH - 3);
    orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
    orm.fillRect(0, y0, S, bandH);

    // Deep cornice shadow cast downward across ashlar frieze
    const frizGrad = alb.createLinearGradient(0, y0 + bandH, 0, y0 + bandH + 22);
    frizGrad.addColorStop(0, 'rgba(18,17,15,0.44)');
    frizGrad.addColorStop(1, 'rgba(18,17,15,0.0)');
    alb.fillStyle = frizGrad;
    alb.fillRect(0, y0 + bandH, S, 22);

    if (row === 0) {
      for (let dx = 6; dx < S; dx += 18) {
        alb.fillStyle = '#b4afa6';
        alb.fillRect(dx, y0 + bandH, 9, 10);
        alb.fillStyle = 'rgba(20,18,16,0.42)';
        alb.fillRect(dx, y0 + bandH + 10, 9, 4);
        hgt.fillStyle = grayRgb(0.88);
        hgt.fillRect(dx, y0 + bandH, 9, 10);
      }
    }

    for (let col = 0; col < cols; col++) {
      const x0 = col * cellW;
      const cx = x0 + cellW * 0.5;

      // Classical fluted vertical granite pilasters framing each bay
      const pilW = 24;
      const drawPilaster = (px: number): void => {
        alb.fillStyle = '#b0aba2';
        alb.fillRect(px, y0 + bandH, pilW, rowH - bandH);
        for (const fo of [5, 11, 17]) {
          alb.fillStyle = 'rgba(38,36,32,0.30)';
          alb.fillRect(px + fo, y0 + bandH + 12, 2.2, rowH - bandH - 24);
          alb.fillStyle = 'rgba(240,238,232,0.22)';
          alb.fillRect(px + fo + 2.2, y0 + bandH + 12, 1.2, rowH - bandH - 24);
          hgt.fillStyle = grayRgb(0.72);
          hgt.fillRect(px + fo, y0 + bandH + 12, 2.2, rowH - bandH - 24);
        }
        hgt.fillStyle = grayRgb(0.88);
        hgt.fillRect(px, y0 + bandH, 4, rowH - bandH);
        hgt.fillRect(px + pilW - 4, y0 + bandH, 4, rowH - bandH);
        orm.fillStyle = ormRgb(0.0, 0.76, 0.0);
        orm.fillRect(px, y0 + bandH, pilW, rowH - bandH);
      };
      drawPilaster(x0);
      drawPilaster(x0 + cellW - pilW);

      // Tall Beaux-Arts semicircular arched window (outer voussoirs start at x = 54px > 46px pierStripU!)
      const archR = 52;
      const archCy = y0 + bandH + 92;
      const winBot = y0 + rowH - 26;
      const winLeft = cx - archR;
      const winW = archR * 2;
      const voussoirOuter = archR + 21;

      const drawArchPath = (target: CanvasRenderingContext2D, r: number, bottomY: number): void => {
        target.beginPath();
        target.arc(cx, archCy, r, Math.PI, 0, false);
        target.lineTo(cx + r, bottomY);
        target.lineTo(cx - r, bottomY);
        target.closePath();
      };

      // Carved stone voussoir ring with radiating rusticated joints
      alb.save();
      alb.beginPath();
      alb.arc(cx, archCy, voussoirOuter, Math.PI, 0, false);
      alb.arc(cx, archCy, archR, 0, Math.PI, true);
      alb.closePath();
      alb.fillStyle = '#b4afa6';
      alb.fill();
      alb.strokeStyle = '#534f49';
      alb.lineWidth = 2;
      alb.stroke();

      for (let k = 1; k < 9; k++) {
        const ang = Math.PI + (k * Math.PI) / 9;
        alb.beginPath();
        alb.moveTo(cx + Math.cos(ang) * archR, archCy + Math.sin(ang) * archR);
        alb.lineTo(cx + Math.cos(ang) * voussoirOuter, archCy + Math.sin(ang) * voussoirOuter);
        alb.stroke();
      }
      alb.restore();

      hgt.beginPath();
      hgt.arc(cx, archCy, voussoirOuter, Math.PI, 0, false);
      hgt.arc(cx, archCy, archR, 0, Math.PI, true);
      hgt.closePath();
      hgt.fillStyle = grayRgb(0.90);
      hgt.fill();

      // Sculpted projecting granite keystone
      alb.fillStyle = '#c2bdb4';
      alb.fillRect(cx - 11, archCy - voussoirOuter - 5, 22, 28);
      alb.fillStyle = 'rgba(28,26,24,0.34)';
      alb.fillRect(cx - 11, archCy - voussoirOuter + 21, 22, 3);
      hgt.fillStyle = grayRgb(0.98);
      hgt.fillRect(cx - 11, archCy - voussoirOuter - 5, 22, 28);

      // Deeply shaded granite reveal (thick dark masonry jamb & arch soffit!)
      drawArchPath(alb, archR + 4, winBot + 2);
      alb.fillStyle = '#1b1917';
      alb.fill();
      drawArchPath(hgt, archR + 4, winBot + 2);
      hgt.fillStyle = grayRgb(0.14);
      hgt.fill();
      drawArchPath(orm, archR + 4, winBot + 2);
      orm.fillStyle = ormRgb(0.0, 0.88, 0.0);
      orm.fill();

      // Recessed classical glass pane with top arch soffit shadow gradient
      const glassR = archR - 6;
      const gGrad = alb.createLinearGradient(cx, archCy - glassR, cx, winBot - 6);
      gGrad.addColorStop(0, '#0f1318');
      gGrad.addColorStop(0.28, '#1a2128');
      gGrad.addColorStop(1, '#1d2226');
      drawArchPath(alb, glassR, winBot - 6);
      alb.fillStyle = gGrad;
      alb.fill();
      drawArchPath(hgt, glassR, winBot - 6);
      hgt.fillStyle = grayRgb(0.06);
      hgt.fill();
      drawArchPath(orm, glassR, winBot - 6);
      orm.fillStyle = ormRgb(1.0, 0.11, 0.09);
      orm.fill();

      // Warm institutional Beaux-Arts interior glow
      drawArchPath(emi, glassR, winBot - 6);
      const eGrad = emi.createRadialGradient(cx, archCy + 35, 10, cx, archCy + 35, 120);
      eGrad.addColorStop(0, '#ffe09c');
      eGrad.addColorStop(0.65, '#d49a4c');
      eGrad.addColorStop(1, '#704b1f');
      emi.fillStyle = eGrad;
      emi.fill();

      // Slender patinated dark bronze classical fanlight + multi-pane muntins (2.5px crisp!)
      const strokeMuntins = (
        target: CanvasRenderingContext2D,
        color: string,
        width: number
      ): void => {
        target.strokeStyle = color;
        target.lineWidth = width;
        target.beginPath();
        target.moveTo(cx - glassR, archCy);
        target.lineTo(cx + glassR, archCy);
        target.arc(cx, archCy, glassR * 0.45, Math.PI, 0, false);
        for (let s = 1; s <= 3; s++) {
          const a = Math.PI + (s * Math.PI) / 4;
          target.moveTo(cx + Math.cos(a) * glassR * 0.45, archCy + Math.sin(a) * glassR * 0.45);
          target.lineTo(cx + Math.cos(a) * glassR, archCy + Math.sin(a) * glassR);
        }
        const bodyH = winBot - 6 - archCy;
        target.moveTo(cx, archCy);
        target.lineTo(cx, winBot - 6);
        target.moveTo(cx - glassR * 0.5, archCy);
        target.lineTo(cx - glassR * 0.5, winBot - 6);
        target.moveTo(cx + glassR * 0.5, archCy);
        target.lineTo(cx + glassR * 0.5, winBot - 6);
        target.moveTo(cx - glassR, archCy + bodyH * 0.34);
        target.lineTo(cx + glassR, archCy + bodyH * 0.34);
        target.moveTo(cx - glassR, archCy + bodyH * 0.68);
        target.lineTo(cx + glassR, archCy + bodyH * 0.68);
        target.stroke();
      };

      strokeMuntins(alb, '#26231f', 2.6);
      strokeMuntins(hgt, grayRgb(0.36), 2.6);
      strokeMuntins(orm, ormRgb(0.0, 0.34, 0.80), 2.6);
      strokeMuntins(emi, '#000000', 2.6);

      // Projecting granite sill ledge + drip shadow underneath
      const sGrad = alb.createLinearGradient(0, winBot, 0, winBot + 14);
      sGrad.addColorStop(0, '#c0bbb2');
      sGrad.addColorStop(0.55, '#a19c93');
      sGrad.addColorStop(1, '#5d5952');
      alb.fillStyle = sGrad;
      alb.fillRect(winLeft - 10, winBot, winW + 20, 14);
      alb.fillStyle = 'rgba(20,18,16,0.34)';
      alb.fillRect(winLeft - 8, winBot + 14, winW + 16, 6);
      hgt.fillStyle = grayRgb(0.92);
      hgt.fillRect(winLeft - 10, winBot, winW + 20, 14);
      orm.fillStyle = ormRgb(0.0, 0.76, 0.0);
      orm.fillRect(winLeft - 10, winBot, winW + 20, 14);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0.25, 14, 0.03, orm);
  applyRgbGrain(alb, S, fineNoise, 1.0, 14, 0.0, orm);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 18, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 14);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 5.0, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 5: Sleek Dark Modern Midtown Glass & Charcoal-Steel Tower (1024x1024)
 * 4 bays x 4 stories (pierStripU <= 0.025 = 25.6px dark anodized steel pier!):
 * High-reflectance obsidian/smoked charcoal architectural glass (roughness 0.065..0.095,
 * envMapIntensity 2.05) + razor-thin dark-steel mullions so glowing Times Square Jumbotrons
 * & Broadway marquees pop with dramatic theatrical contrast!
 */
function generateTimesSquareNeon(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(2042);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Anodized obsidian charcoal-steel structural frame base
  alb.fillStyle = '#13161b';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.56);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.26, 0.90);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  const rows = 4;
  const cols = 4;
  const rowH = S / rows; // 256
  const bayW = S / cols; // 256
  const pierHalf = 11; // Extruded dark charcoal-steel structural column fin
  const jambW = 15; // Recessed matte-black steel jamb -> 26px (> 25.6px pierStripU) solid steel

  for (let row = 0; row < rows; row++) {
    const y0 = row * rowH;
    const spandrelH = 48;
    const winY = y0 + spandrelH;
    const winH = rowH - spandrelH - 5;

    // Dark smoked mirror shadow-box spandrel with precision gunmetal louver groove
    const spGrad = alb.createLinearGradient(0, y0, 0, y0 + spandrelH);
    spGrad.addColorStop(0, '#0c0f14');
    spGrad.addColorStop(0.32, '#161c26');
    spGrad.addColorStop(0.68, '#10151d');
    spGrad.addColorStop(1, '#090b0f');
    alb.fillStyle = spGrad;
    alb.fillRect(0, y0, S, spandrelH);
    hgt.fillStyle = grayRgb(0.46);
    hgt.fillRect(0, y0, S, spandrelH);
    orm.fillStyle = ormRgb(0.0, 0.14, 0.38);
    orm.fillRect(0, y0, S, spandrelH);

    // Fine recessed architectural steel ventilation reveal
    const grooveY = y0 + Math.round(spandrelH * 0.60);
    alb.fillStyle = '#07090d';
    alb.fillRect(0, grooveY, S, 5);
    hgt.fillStyle = grayRgb(0.28);
    hgt.fillRect(0, grooveY, S, 5);
    orm.fillStyle = ormRgb(0.0, 0.42, 0.82);
    orm.fillRect(0, grooveY, S, 5);

    // Crisp gunmetal anodized steel horizontal transom caps
    const drawTransom = (ty: number, th: number): void => {
      const tGrad = alb.createLinearGradient(0, ty, 0, ty + th);
      tGrad.addColorStop(0, '#363c48');
      tGrad.addColorStop(0.5, '#20242d');
      tGrad.addColorStop(1, '#0e1015');
      alb.fillStyle = tGrad;
      alb.fillRect(0, ty, S, th);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(0, ty, S, th);
      orm.fillStyle = ormRgb(0.0, 0.24, 0.90);
      orm.fillRect(0, ty, S, th);
      emi.fillStyle = '#000000';
      emi.fillRect(0, ty, S, th);
    };
    drawTransom(y0, 4);
    drawTransom(y0 + spandrelH - 4, 4);
    drawTransom(y0 + rowH - 5, 5);

    // 4 wide dark-glass executive curtain bays (each split into 2 razor-clean tall panes)
    for (let col = 0; col < cols; col++) {
      const bx = col * bayW;
      const gx = bx + pierHalf + jambW;
      const gw = bayW - (pierHalf + jambW) * 2;

      // Dark matte-steel recessed jamb reveal
      alb.fillStyle = '#101218';
      alb.fillRect(bx + pierHalf, winY, bayW - pierHalf * 2, winH);
      hgt.fillStyle = grayRgb(0.40);
      hgt.fillRect(bx + pierHalf, winY, bayW - pierHalf * 2, winH);
      orm.fillStyle = ormRgb(0.0, 0.30, 0.86);
      orm.fillRect(bx + pierHalf, winY, bayW - pierHalf * 2, winH);

      const subW = Math.floor(gw * 0.5);
      for (let sub = 0; sub < 2; sub++) {
        const lx = gx + sub * subW + (sub === 1 ? 1 : 0);
        const lw = sub === 0 ? subW - 1 : gw - subW - 1;
        const paneShift = (rng() - 0.5) * 7;

        // Deep obsidian smoked charcoal-navy architectural glass (high-contrast mirror!)
        const gGrad = alb.createLinearGradient(lx, winY, lx, winY + winH);
        gGrad.addColorStop(
          0,
          `rgb(${clampByte(20 + paneShift)},${clampByte(28 + paneShift)},${clampByte(38 + paneShift)})`
        );
        gGrad.addColorStop(
          0.52,
          `rgb(${clampByte(14 + paneShift)},${clampByte(20 + paneShift)},${clampByte(28 + paneShift)})`
        );
        gGrad.addColorStop(
          1,
          `rgb(${clampByte(10 + paneShift)},${clampByte(14 + paneShift)},${clampByte(21 + paneShift)})`
        );
        alb.fillStyle = gGrad;
        alb.fillRect(lx, winY + 1, lw, winH - 2);

        // Subtle tempered-glass cushion wave for sweeping Jumbotron & skyline reflections
        const cGrad = hgt.createRadialGradient(
          lx + lw * 0.5,
          winY + winH * 0.5,
          8,
          lx + lw * 0.5,
          winY + winH * 0.5,
          winH * 0.62
        );
        cGrad.addColorStop(0, grayRgb(0.20 + (rng() - 0.5) * 0.035));
        cGrad.addColorStop(1, grayRgb(0.14));
        hgt.fillStyle = cGrad;
        hgt.fillRect(lx, winY + 1, lw, winH - 2);

        // Ultra-smooth high-reflectance smoked glass (roughness 0.065..0.095, metalness 0.24)
        orm.fillStyle = ormRgb(1.0, 0.065 + rng() * 0.03, 0.24);
        orm.fillRect(lx, winY + 1, lw, winH - 2);

        // Warm modern Midtown executive office interior emissive base
        const eGrad = emi.createLinearGradient(lx, winY, lx, winY + winH);
        const tone = rng();
        if (tone < 0.58) {
          eGrad.addColorStop(0, '#ffe8b8');
          eGrad.addColorStop(0.36, '#e6b96e');
          eGrad.addColorStop(1, '#886330');
        } else if (tone < 0.86) {
          eGrad.addColorStop(0, '#fff4df');
          eGrad.addColorStop(0.36, '#ddd0b4');
          eGrad.addColorStop(1, '#807560');
        } else {
          eGrad.addColorStop(0, '#e4f2ff');
          eGrad.addColorStop(0.38, '#b5cfe8');
          eGrad.addColorStop(1, '#647990');
        }
        emi.fillStyle = eGrad;
        emi.fillRect(lx, winY + 1, lw, winH - 2);
      }

      // Razor-thin 2.4px dark charcoal-steel sub-mullion & hairline transom
      const midX = gx + subW;
      const transY = Math.round(winY + winH * 0.20);
      alb.fillStyle = '#1c2028';
      alb.fillRect(midX - 1.2, winY, 2.4, winH);
      alb.fillRect(gx, transY - 1, gw, 2);
      hgt.fillStyle = grayRgb(0.56);
      hgt.fillRect(midX - 1.2, winY, 2.4, winH);
      hgt.fillRect(gx, transY - 1, gw, 2);
      orm.fillStyle = ormRgb(0.0, 0.26, 0.90);
      orm.fillRect(midX - 1.2, winY, 2.4, winH);
      orm.fillRect(gx, transY - 1, gw, 2);
      emi.fillStyle = '#000000';
      emi.fillRect(midX - 1.2, winY, 2.4, winH);
      emi.fillRect(gx, transY - 1, gw, 2);
    }
  }

  // Sleek anodized matte-charcoal steel structural vertical columns
  for (let col = 0; col <= cols; col++) {
    const mx = col * bayW;
    const drawCharcoalSteelFin = (cx: number): void => {
      const fGrad = alb.createLinearGradient(cx - pierHalf, 0, cx + pierHalf, 0);
      fGrad.addColorStop(0, '#0c0e12');
      fGrad.addColorStop(0.24, '#1e222b');
      fGrad.addColorStop(0.5, '#303644');
      fGrad.addColorStop(0.76, '#1c2028');
      fGrad.addColorStop(1, '#0b0d11');
      alb.fillStyle = fGrad;
      alb.fillRect(cx - pierHalf, 0, pierHalf * 2, S);

      // Hairline center architectural groove
      alb.fillStyle = '#0d1016';
      alb.fillRect(cx - 1.0, 0, 2.0, S);

      hgt.fillStyle = grayRgb(0.92);
      hgt.fillRect(cx - pierHalf + 2.5, 0, pierHalf * 2 - 5, S);
      hgt.fillStyle = grayRgb(0.68);
      hgt.fillRect(cx - pierHalf, 0, 2.5, S);
      hgt.fillRect(cx + pierHalf - 2.5, 0, 2.5, S);

      orm.fillStyle = ormRgb(0.0, 0.24, 0.90);
      orm.fillRect(cx - pierHalf, 0, pierHalf * 2, S);
      emi.fillStyle = '#000000';
      emi.fillRect(cx - pierHalf, 0, pierHalf * 2, S);
    };
    drawCharcoalSteelFin(mx);
    if (col === 0) drawCharcoalSteelFin(S);
  }

  applyRgbGrain(alb, S, fineNoise, 1.0, 3, 0.0, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 6);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 3.6, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Ground-Floor Commercial Manhattan Podium (1024x1024)
 * Honed dark charcoal granite piers, slender patinated bronze storefront mullions,
 * classical cornice, mezzanine transoms, and warm inviting NYC storefronts.
 */
function generatePodium(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(1985);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Honed dark Manhattan charcoal granite masonry base
  alb.fillStyle = '#292b30';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.76);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.44, 0.08);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Large dressed honed granite blocks
  const rows = 12;
  const rH = S / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rH;
    const tone = (rng() - 0.5) * 9;
    alb.fillStyle = `rgb(${clampByte(42 + tone)},${clampByte(44 + tone)},${clampByte(49 + tone)})`;
    alb.fillRect(0, y, S, rH - 1.8);
    alb.fillStyle = '#17191d';
    alb.fillRect(0, y + rH - 1.8, S, 1.8);
    hgt.fillStyle = grayRgb(0.54);
    hgt.fillRect(0, y + rH - 1.8, S, 1.8);
  }

  // Stepped top entablature cornice molding (v = 0.946..0.996 -> top 60px)
  const corniceH = 60;
  const cGrad = alb.createLinearGradient(0, 0, 0, corniceH);
  cGrad.addColorStop(0, '#54565c');
  cGrad.addColorStop(0.5, '#3a3d43');
  cGrad.addColorStop(1, '#1c1e22');
  alb.fillStyle = cGrad;
  alb.fillRect(0, 0, S, corniceH);
  hgt.fillStyle = grayRgb(0.95);
  hgt.fillRect(0, 0, S, corniceH - 7);
  orm.fillStyle = ormRgb(0.0, 0.42, 0.10);
  orm.fillRect(0, 0, S, corniceH);

  // Patinated bronze architectural trim rail separating mezzanine from storefronts
  const trimY = 278;
  const trGrad = alb.createLinearGradient(0, trimY, 0, trimY + 16);
  trGrad.addColorStop(0, '#725f43');
  trGrad.addColorStop(0.5, '#544530');
  trGrad.addColorStop(1, '#2a2218');
  alb.fillStyle = trGrad;
  alb.fillRect(0, trimY, S, 16);
  hgt.fillStyle = grayRgb(0.90);
  hgt.fillRect(0, trimY, S, 16);
  orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
  orm.fillRect(0, trimY, S, 16);

  // Heavy granite sidewalk plinth base along bottom (v = 0.006..0.068 -> bottom 74px)
  const plinthY = S - 74;
  const plGrad = alb.createLinearGradient(0, plinthY, 0, S);
  plGrad.addColorStop(0, '#2c2e33');
  plGrad.addColorStop(0.35, '#222429');
  plGrad.addColorStop(1, '#16171a'); // subtle urban sidewalk splash darkening
  alb.fillStyle = plGrad;
  alb.fillRect(0, plinthY, S, 74);
  hgt.fillStyle = grayRgb(0.88);
  hgt.fillRect(0, plinthY, S, 74);
  orm.fillStyle = ormRgb(0.0, 0.42, 0.08);
  orm.fillRect(0, plinthY, S, 74);

  // 4 Grand Ground-Floor Storefront Bays + Upper Mezzanine Transoms
  const bays = 4;
  const bayW = S / bays; // 256
  const pierW = 26; // > PODIUM_PIER_U (24.6px)

  for (let b = 0; b < bays; b++) {
    const bx = b * bayW;
    const gx = bx + pierW;
    const gw = bayW - pierW * 2;

    // Honed granite vertical piers framing storefront
    for (const px of [bx, bx + bayW - pierW]) {
      const pGrad = alb.createLinearGradient(px, 0, px + pierW, 0);
      pGrad.addColorStop(0, '#1e2025');
      pGrad.addColorStop(0.5, '#363941');
      pGrad.addColorStop(1, '#1e2025');
      alb.fillStyle = pGrad;
      alb.fillRect(px, corniceH, pierW, S - corniceH);
      hgt.fillStyle = grayRgb(0.88);
      hgt.fillRect(px + 2, corniceH, pierW - 4, S - corniceH);
      orm.fillStyle = ormRgb(0.0, 0.36, 0.08);
      orm.fillRect(px, corniceH, pierW, S - corniceH);
    }

    // Upper mezzanine transom window (y = 82..256)
    const ty = 82;
    const th = 172;
    alb.fillStyle = '#192027';
    alb.fillRect(gx, ty, gw, th);
    hgt.fillStyle = grayRgb(0.12);
    hgt.fillRect(gx, ty, gw, th);
    orm.fillStyle = ormRgb(1.0, 0.095, 0.10);
    orm.fillRect(gx, ty, gw, th);

    const teGrad = emi.createLinearGradient(gx, ty, gx, ty + th);
    teGrad.addColorStop(0, '#ffe3ab');
    teGrad.addColorStop(1, '#9e6d32');
    emi.fillStyle = teGrad;
    emi.fillRect(gx, ty, gw, th);

    // Slender bronze mezzanine mullions (3px)
    for (const frac of [0.333, 0.666]) {
      const mx = Math.round(gx + gw * frac);
      alb.fillStyle = '#4e402d';
      alb.fillRect(mx - 1.5, ty, 3, th);
      hgt.fillStyle = grayRgb(0.46);
      hgt.fillRect(mx - 1.5, ty, 3, th);
      orm.fillStyle = ormRgb(0.0, 0.30, 0.86);
      orm.fillRect(mx - 1.5, ty, 3, th);
      emi.fillStyle = '#000000';
      emi.fillRect(mx - 1.5, ty, 3, th);
    }

    // Grand warm ground-floor storefront bay (y = 310..942)
    const sy = 310;
    const sh = plinthY - sy - 8;

    // Subtle dark architectural fabric awning valance bar
    alb.fillStyle = b % 2 === 0 ? '#241a18' : '#18222a';
    alb.fillRect(gx - 2, sy - 16, gw + 4, 24);
    hgt.fillStyle = grayRgb(0.92);
    hgt.fillRect(gx - 2, sy - 16, gw + 4, 24);
    orm.fillStyle = ormRgb(0.0, 0.76, 0.04);
    orm.fillRect(gx - 2, sy - 16, gw + 4, 24);

    // Recessed storefront plate glass
    const sfGrad = alb.createLinearGradient(gx, sy + 8, gx, sy + sh);
    sfGrad.addColorStop(0, '#161412');
    sfGrad.addColorStop(0.25, '#221f1b');
    sfGrad.addColorStop(1, '#1a1816');
    alb.fillStyle = sfGrad;
    alb.fillRect(gx, sy + 8, gw, sh - 8);
    hgt.fillStyle = grayRgb(0.08);
    hgt.fillRect(gx, sy + 8, gw, sh - 8);
    orm.fillStyle = ormRgb(1.0, 0.085, 0.10);
    orm.fillRect(gx, sy + 8, gw, sh - 8);

    // Inviting warm boutique / café / lobby storefront glow
    const seGrad = emi.createRadialGradient(
      gx + gw * 0.5,
      sy + sh * 0.38,
      16,
      gx + gw * 0.5,
      sy + sh * 0.52,
      sh * 0.7
    );
    const warm = rng();
    if (warm < 0.65) {
      seGrad.addColorStop(0, '#fff0c6');
      seGrad.addColorStop(0.55, '#edb25c');
      seGrad.addColorStop(1, '#925a20');
    } else {
      seGrad.addColorStop(0, '#fff6e4');
      seGrad.addColorStop(0.55, '#e2be82');
      seGrad.addColorStop(1, '#826336');
    }
    emi.fillStyle = seGrad;
    emi.fillRect(gx, sy + 8, gw, sh - 8);

    // Slender patinated bronze storefront door mullions (3.5px)
    const doorX1 = Math.round(gx + gw * 0.34);
    const doorX2 = Math.round(gx + gw * 0.66);
    const transY = Math.round(sy + sh * 0.23);
    alb.fillStyle = '#5c4b34';
    alb.fillRect(doorX1 - 1.8, sy + 8, 3.6, sh - 8);
    alb.fillRect(doorX2 - 1.8, sy + 8, 3.6, sh - 8);
    alb.fillRect(gx, transY - 1.8, gw, 3.6);
    hgt.fillStyle = grayRgb(0.48);
    hgt.fillRect(doorX1 - 1.8, sy + 8, 3.6, sh - 8);
    hgt.fillRect(doorX2 - 1.8, sy + 8, 3.6, sh - 8);
    hgt.fillRect(gx, transY - 1.8, gw, 3.6);
    orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
    orm.fillRect(doorX1 - 1.8, sy + 8, 3.6, sh - 8);
    orm.fillRect(doorX2 - 1.8, sy + 8, 3.6, sh - 8);
    orm.fillRect(gx, transY - 1.8, gw, 3.6);
    emi.fillStyle = '#000000';
    emi.fillRect(doorX1 - 1.8, sy + 8, 3.6, sh - 8);
    emi.fillRect(doorX2 - 1.8, sy + 8, 3.6, sh - 8);
    emi.fillRect(gx, transY - 1.8, gw, 3.6);
  }

  applyRgbGrain(alb, S, fineNoise, 1.0, 8, 0.0, orm);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 9, orm);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 11);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.4, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

// ============================================================================
// PS5 Photographic Street, Roof, Park & Spire Surface Generators
// ============================================================================

/**
 * PS5 Photorealistic Weathered Wet-Puddle Manhattan Asphalt (1024x1024)
 * Razor-crisp 1024px aggregate normal map (zero 4x4 blockiness!), twin darker glossy
 * tire-wear tracks per lane, subtle oil-stain centerline, fine branching tar-sealed crack
 * seams, utility repair patch seams, and realistic tire-abraded lane/crosswalk paint.
 */
function generateRoadAsphalt(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  macroNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 1024;
  const rng = mulberry32(3405);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  const albImg = alb.createImageData(S, S);
  const hgtImg = hgt.createImageData(S, S);
  const ormImg = orm.createImageData(S, S);
  const ad = albImg.data;
  const hd = hgtImg.data;
  const od = ormImg.data;

  for (let y = 0; y < S; y++) {
    const nyF = ((y << 1) & 255) << 8;
    const fyM = y * 0.5;
    const fyL = y * 0.25;
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const f = fineNoise[nyF | ((x << 1) & 255)];
      const m = sampleNoiseBilinear(medNoise, x * 0.5, fyM);
      const l = sampleNoiseBilinear(macroNoise, x * 0.25, fyL);
      // High-frequency crisp mineral pebble micro-hash
      const microH = (((x * 374761393 + y * 668265263) ^ ((x * y) << 3)) >>> 24) / 255;

      const uNorm = x / S;
      // Twin darker glossy tire-wear tracks across two Manhattan traffic lanes
      const wheelTrack =
        Math.exp(-Math.pow((uNorm - 0.19) * 14.5, 2)) +
        Math.exp(-Math.pow((uNorm - 0.37) * 14.5, 2)) +
        Math.exp(-Math.pow((uNorm - 0.63) * 14.5, 2)) +
        Math.exp(-Math.pow((uNorm - 0.81) * 14.5, 2));
      // Subtle dark motor-oil drip strip centered between wheel tracks
      const oilCenter =
        Math.exp(-Math.pow((uNorm - 0.28) * 18.0, 2)) +
        Math.exp(-Math.pow((uNorm - 0.72) * 18.0, 2));

      // Crisp exposed light-quartz / grey basalt aggregate pebble specks
      const pebble = f > 0.72 ? (f - 0.72) * 155 : 0;
      const microPebble = microH > 0.82 ? (microH - 0.82) * 85 : 0;

      // Photographic dark Manhattan asphalt base (desaturated cool-charcoal)
      const base =
        35 +
        (l - 0.5) * 16 +
        (m - 0.5) * 15 +
        (f - 0.5) * 20 -
        wheelTrack * 9.5 -
        oilCenter * 4.5 +
        pebble +
        microPebble;

      const idx = (row + x) << 2;
      ad[idx] = clampByte(base * 0.97);
      ad[idx + 1] = clampByte(base * 0.99);
      ad[idx + 2] = clampByte(base * 1.04);
      ad[idx + 3] = 255;

      // Deep crisp aggregate normal height (worn smoother inside tire ruts!)
      const rutSmooth = Math.max(0.45, 1.0 - wheelTrack * 0.42);
      const hVal = clampByte(
        128 +
          ((f - 0.5) * 96 + (microH - 0.5) * 44) * rutSmooth +
          (m - 0.5) * 40 -
          wheelTrack * 16 +
          pebble * 0.42
      );
      hd[idx] = hVal;
      hd[idx + 1] = hVal;
      hd[idx + 2] = hVal;
      hd[idx + 3] = 255;

      // Rough damp-ready base ~0.86..0.90, visibly polished & glossier (~0.58..0.64) in twin tire tracks
      const rough = clampByte(
        (0.88 - wheelTrack * 0.25 - oilCenter * 0.09 + (m - 0.5) * 0.10 - (f > 0.74 ? 0.06 : 0)) *
          255
      );
      od[idx] = 0;
      od[idx + 1] = rough;
      od[idx + 2] = 6;
      od[idx + 3] = 255;
    }
  }
  alb.putImageData(albImg, 0, 0);
  hgt.putImageData(hgtImg, 0, 0);
  orm.putImageData(ormImg, 0, 0);

  // Subtle weathered Manhattan asphalt resurfacing strip (organic soft edge — never tiles as a hard box!)
  const stripGrad = alb.createLinearGradient(560, 0, 820, 0);
  stripGrad.addColorStop(0, 'rgba(18,20,24,0.0)');
  stripGrad.addColorStop(0.12, 'rgba(18,20,24,0.18)');
  stripGrad.addColorStop(0.88, 'rgba(18,20,24,0.16)');
  stripGrad.addColorStop(1, 'rgba(18,20,24,0.0)');
  alb.fillStyle = stripGrad;
  alb.fillRect(560, 0, 260, S);
  // Subtle longitudinal asphalt paving-machine cold joint seam
  alb.fillStyle = 'rgba(12,13,16,0.48)';
  alb.fillRect(574, 0, 2.5, S);
  hgt.fillStyle = grayRgb(0.44);
  hgt.fillRect(574, 0, 2.5, S);
  orm.fillStyle = ormRgb(0.0, 0.42, 0.04);
  orm.fillRect(574, 0, 2.5, S);

  // Realistic worn, tire-abraded lane & crosswalk paint flecks (chipped so asphalt pokes through!)
  const drawWornPaintRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    rgb: [number, number, number],
    maxAlpha: number
  ): void => {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(S, Math.ceil(rx + rw));
    const y1 = Math.min(S, Math.ceil(ry + rh));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return;

    const aSlice = alb.getImageData(x0, y0, w, h);
    const oSlice = orm.getImageData(x0, y0, w, h);
    const adp = aSlice.data;
    const odp = oSlice.data;
    for (let py = 0; py < h; py++) {
      const wy = y0 + py;
      for (let px = 0; px < w; px++) {
        const wx = x0 + px;
        const wear =
          sampleNoiseBilinear(medNoise, wx * 0.65, wy * 0.65) * 0.6 +
          sampleNoiseBilinear(fineNoise, wx * 1.6, wy * 1.6) * 0.4;
        if (wear < 0.42) continue; // chipped paint reveals raw aggregate beneath
        const edgeFade = Math.min(1, (wear - 0.42) * 3.2) * maxAlpha;
        const i = (py * w + px) << 2;
        adp[i] = clampByte(adp[i] * (1 - edgeFade) + rgb[0] * edgeFade);
        adp[i + 1] = clampByte(adp[i + 1] * (1 - edgeFade) + rgb[1] * edgeFade);
        adp[i + 2] = clampByte(adp[i + 2] * (1 - edgeFade) + rgb[2] * edgeFade);
        odp[i + 1] = clampByte(odp[i + 1] * (1 - edgeFade * 0.35) + 178 * edgeFade * 0.35);
      }
    }
    alb.putImageData(aSlice, x0, y0);
    orm.putImageData(oSlice, x0, y0);
  };

  // Faint weathered lane-divider dash & subtle worn crosswalk paint abrasion near texture seam
  drawWornPaintRect(506, 80, 12, 240, [190, 186, 174], 0.24);
  drawWornPaintRect(506, 592, 12, 240, [190, 186, 174], 0.24);
  for (let b = 0; b < 5; b++) {
    drawWornPaintRect(68 + b * 188, 12, 92, 54, [186, 182, 172], 0.14);
  }

  // Fine organic NYC tar-sealed thermal crack seams (branching dark glossy bitumen ribbons)
  const drawTarCrack = (
    startX: number,
    startY: number,
    steps: number,
    angle: number,
    width: number
  ): void => {
    let cx = startX;
    let cy = startY;
    let a = angle;
    const pts: Array<[number, number]> = [[cx, cy]];
    for (let i = 0; i < steps; i++) {
      a += (rng() - 0.5) * 0.62;
      cx += Math.cos(a) * 15;
      cy += Math.sin(a) * 15;
      pts.push([cx, cy]);
    }
    const strokeWrapped = (
      target: CanvasRenderingContext2D,
      style: string,
      w: number
    ): void => {
      target.strokeStyle = style;
      target.lineWidth = w;
      target.lineCap = 'round';
      target.lineJoin = 'round';
      for (const ox of [-S, 0, S]) {
        for (const oy of [-S, 0, S]) {
          target.beginPath();
          target.moveTo(pts[0][0] + ox, pts[0][1] + oy);
          for (let i = 1; i < pts.length; i++) {
            target.lineTo(pts[i][0] + ox, pts[i][1] + oy);
          }
          target.stroke();
        }
      }
    };
    strokeWrapped(alb, 'rgba(11,12,15,0.82)', width);
    strokeWrapped(hgt, grayRgb(0.62), width * 0.9);
    strokeWrapped(hgt, grayRgb(0.32), Math.max(1.2, width * 0.32));
    strokeWrapped(orm, ormRgb(0.0, 0.34, 0.05), width);
  };

  for (let c = 0; c < 9; c++) {
    const sx = rng() * S;
    const sy = rng() * S;
    const baseAng = rng() * Math.PI * 2;
    drawTarCrack(sx, sy, 14 + Math.floor(rng() * 14), baseAng, 3.6 + rng() * 1.4);
    if (c < 5) {
      // Secondary fine branching fissure
      drawTarCrack(
        sx + Math.cos(baseAng) * 45,
        sy + Math.sin(baseAng) * 45,
        8 + Math.floor(rng() * 8),
        baseAng + (rng() < 0.5 ? 0.65 : -0.65),
        2.2
      );
    }
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.4, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

/**
 * NYC Concrete Sidewalk Paving Grid + Curbs (512x512)
 */
function generateSidewalk(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 512;
  const rng = mulberry32(4207);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  // Dark expansion joint grout bed
  alb.fillStyle = '#4e4c47';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.24);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.94, 0.0);
  orm.fillRect(0, 0, S, S);

  // 4x4 scored concrete Manhattan sidewalk slabs
  const grid = 4;
  const slab = S / grid;
  for (let r = 0; r < grid; r++) {
    for (let c = 0; c < grid; c++) {
      const x = c * slab;
      const y = r * slab;
      const v = (rng() - 0.5) * 16;
      alb.fillStyle = `rgb(${clampByte(138 + v)},${clampByte(136 + v)},${clampByte(131 + v)})`;
      alb.fillRect(x + 2.5, y + 2.5, slab - 5, slab - 5);

      alb.strokeStyle = 'rgba(62,59,54,0.24)';
      alb.lineWidth = 3.5;
      alb.strokeRect(x + 4.5, y + 4.5, slab - 9, slab - 9);

      hgt.fillStyle = grayRgb(0.76 + (rng() - 0.5) * 0.04);
      hgt.fillRect(x + 2.5, y + 2.5, slab - 5, slab - 5);

      orm.fillStyle = ormRgb(0.0, 0.86 + (rng() - 0.5) * 0.06, 0.0);
      orm.fillRect(x + 2.5, y + 2.5, slab - 5, slab - 5);
    }
  }

  // Dressed granite curb edge band along bottom edge
  const curbH = 24;
  alb.fillStyle = '#787670';
  alb.fillRect(0, S - curbH, S, curbH);
  alb.fillStyle = '#929089';
  alb.fillRect(0, S - curbH, S, 3.5);
  hgt.fillStyle = grayRgb(0.88);
  hgt.fillRect(0, S - curbH + 2, S, curbH - 2);
  hgt.fillStyle = grayRgb(0.30);
  hgt.fillRect(0, S - curbH - 2, S, 4);
  orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
  orm.fillRect(0, S - curbH, S, curbH);

  applyRgbGrain(alb, S, medNoise, 0.5, 14, 0.04);
  applyRgbGrain(alb, S, fineNoise, 1.0, 14, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 18);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 16);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 3.9, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

/**
 * NYC Tar & Gravel Rooftop Membrane + Overlapped Tar Seams (512x512)
 */
function generateRoof(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  macroNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 512;
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  const albImg = alb.createImageData(S, S);
  const hgtImg = hgt.createImageData(S, S);
  const ormImg = orm.createImageData(S, S);
  const ad = albImg.data;
  const hd = hgtImg.data;
  const od = ormImg.data;

  for (let y = 0; y < S; y++) {
    const nyF = ((y << 1) & 255) << 8;
    const fyM = y * 1.0;
    const fyL = y * 0.5;
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const f = fineNoise[nyF | ((x << 1) & 255)];
      const m = sampleNoiseBilinear(medNoise, x, fyM);
      const l = sampleNoiseBilinear(macroNoise, x * 0.5, fyL);

      const gravel = f > 0.62 ? (f - 0.62) * 85 : 0;
      const base = 54 + (l - 0.5) * 22 + (m - 0.5) * 18 + (f - 0.5) * 26 + gravel;
      const idx = (row + x) << 2;

      ad[idx] = clampByte(base * 1.01);
      ad[idx + 1] = clampByte(base);
      ad[idx + 2] = clampByte(base * 0.98);
      ad[idx + 3] = 255;

      const hv = clampByte(118 + (f - 0.5) * 95 + (m - 0.5) * 40 + gravel * 0.5);
      hd[idx] = hv;
      hd[idx + 1] = hv;
      hd[idx + 2] = hv;
      hd[idx + 3] = 255;

      const rv = clampByte((0.88 + (m - 0.5) * 0.10 - (l > 0.65 ? 0.12 : 0)) * 255);
      od[idx] = 0;
      od[idx + 1] = rv;
      od[idx + 2] = 4;
      od[idx + 3] = 255;
    }
  }
  alb.putImageData(albImg, 0, 0);
  hgt.putImageData(hgtImg, 0, 0);
  orm.putImageData(ormImg, 0, 0);

  // Overlapped rolled-bitumen roof membrane lap seams every 128px
  for (let sy = 64; sy < S; sy += 128) {
    alb.fillStyle = 'rgba(20,21,24,0.70)';
    alb.fillRect(0, sy, S, 6);
    alb.fillStyle = 'rgba(92,94,98,0.20)';
    alb.fillRect(0, sy - 2, S, 2);

    hgt.fillStyle = grayRgb(0.76);
    hgt.fillRect(0, sy, S, 4);
    hgt.fillStyle = grayRgb(0.38);
    hgt.fillRect(0, sy + 4, S, 3);

    orm.fillStyle = ormRgb(0.0, 0.44, 0.04);
    orm.fillRect(0, sy, S, 6);
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.0, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

/**
 * Natural Photographic Central Park Meadow Turf (1024x1024)
 * Muted realistic olive-emerald fescue, subtle dry clover & loamy soil speckles,
 * dappled shade pockets, and fine seamlessly wrapped grass-blade micro-relief
 * (ZERO neon-bright plastic green!).
 */
function generateParkGrass(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  macroNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 1024;
  const rng = mulberry32(1858);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  const albImg = alb.createImageData(S, S);
  const hgtImg = hgt.createImageData(S, S);
  const ormImg = orm.createImageData(S, S);
  const ad = albImg.data;
  const hd = hgtImg.data;
  const od = ormImg.data;

  for (let y = 0; y < S; y++) {
    const nyF = ((y << 1) & 255) << 8;
    const fyM = y * 0.5;
    const fyL = y * 0.25;
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const f = fineNoise[nyF | ((x << 1) & 255)];
      const m = sampleNoiseBilinear(medNoise, x * 0.5, fyM);
      const l = sampleNoiseBilinear(macroNoise, x * 0.25, fyL);
      const micro = (((x * 1664525 + y * 1013904223) ^ (x * 2654435761)) >>> 24) / 255;

      // Natural Central Park meadow variation: deep shaded olive-emerald <-> warm dry olive <-> loamy soil
      const oliveBlend = Math.max(0, Math.min(1, (l - 0.34) * 2.0 + (m - 0.5) * 0.72));
      const soilSpeck = m < 0.30 && f < 0.44 ? (0.30 - m) * 2.6 : 0.0;
      const dryClover = m > 0.72 && f > 0.62 ? (m - 0.72) * 2.4 : 0.0;

      // Deliberately muted photographic chlorophyll RGB (controlled G/R ratio ~1.25..1.38 — ZERO neon!)
      let r = 40 + oliveBlend * 26 + soilSpeck * 34 + dryClover * 26 + (m - 0.5) * 14 + (f - 0.5) * 12 + (micro - 0.5) * 8;
      let g = 55 + oliveBlend * 18 + soilSpeck * 10 + dryClover * 16 + (m - 0.5) * 16 + (f - 0.5) * 13 + (micro - 0.5) * 8;
      let b = 30 + oliveBlend * 11 + soilSpeck * 16 + dryClover * 11 + (m - 0.5) * 9 + (f - 0.5) * 7 + (micro - 0.5) * 5;

      // Subtle dappled micro-shade pockets
      const dapple = 0.84 + 0.28 * Math.max(0, Math.min(1, l * 0.62 + m * 0.38));
      r *= dapple;
      g *= dapple;
      b *= dapple;

      const idx = (row + x) << 2;
      ad[idx] = clampByte(r);
      ad[idx + 1] = clampByte(g);
      ad[idx + 2] = clampByte(b);
      ad[idx + 3] = 255;

      const hv = clampByte(
        114 + (f - 0.5) * 76 + (m - 0.5) * 50 + (micro - 0.5) * 28 - soilSpeck * 36
      );
      hd[idx] = hv;
      hd[idx + 1] = hv;
      hd[idx + 2] = hv;
      hd[idx + 3] = 255;

      // High matte turf roughness (0.87..0.97) -> zero plastic gloss!
      od[idx] = 0;
      od[idx + 1] = clampByte(
        (0.88 + oliveBlend * 0.04 + soilSpeck * 0.06 + (m - 0.5) * 0.07) * 255
      );
      od[idx + 2] = 0;
      od[idx + 3] = 255;
    }
  }
  alb.putImageData(albImg, 0, 0);
  hgt.putImageData(hgtImg, 0, 0);
  orm.putImageData(ormImg, 0, 0);

  // Soft seamlessly-wrapped dappled woodland shade, olive clover & subtle worn earth patches
  for (let p = 0; p < 48; p++) {
    const px = rng() * S;
    const py = rng() * S;
    const rad = 36 + rng() * 96;
    const kind = rng();
    const patchRgb =
      kind < 0.48
        ? '24, 36, 20' // dappled woodland-edge shade
        : kind < 0.82
          ? '68, 72, 40' // sun-warmed muted olive turf
          : '82, 72, 50'; // subtle dry clover & soil thatch
    const alpha = kind < 0.48 ? 0.14 + rng() * 0.12 : 0.10 + rng() * 0.11;

    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const cx = px + ox;
        const cy = py + oy;
        if (cx + rad < 0 || cx - rad > S || cy + rad < 0 || cy - rad > S) continue;
        const grad = alb.createRadialGradient(cx, cy, rad * 0.12, cx, cy, rad);
        grad.addColorStop(0, `rgba(${patchRgb},${alpha.toFixed(3)})`);
        grad.addColorStop(1, `rgba(${patchRgb},0)`);
        alb.fillStyle = grad;
        alb.beginPath();
        alb.arc(cx, cy, rad, 0, Math.PI * 2);
        alb.fill();
      }
    }
  }

  // Fine seamless photographic grass blades, dry thatch stems & sparse white/pale clover specks
  const shadePalettes = ['#21341b', '#283d20', '#2f4424', '#364526'];
  const midPalettes = ['#3a4e29', '#44572e', '#4f5e34', '#596338', '#63683d'];
  const dryPalettes = ['#736c48', '#6a6242', '#7c7450', '#5e553c'];

  alb.lineWidth = 1.15;
  hgt.lineWidth = 1.15;

  for (let i = 0; i < 13500; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const len = 4.0 + rng() * 10.5;
    const ang = -Math.PI * 0.5 + (rng() - 0.5) * 2.5;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;

    const layer = rng();
    const col =
      layer < 0.42
        ? shadePalettes[Math.floor(rng() * shadePalettes.length)]
        : layer < 0.86
          ? midPalettes[Math.floor(rng() * midPalettes.length)]
          : dryPalettes[Math.floor(rng() * dryPalettes.length)];
    const hShade = grayRgb(layer < 0.42 ? 0.40 + rng() * 0.24 : 0.58 + rng() * 0.34);

    alb.strokeStyle = col;
    hgt.strokeStyle = hShade;

    const drawBlade = (ox: number, oy: number): void => {
      alb.beginPath();
      alb.moveTo(x + ox, y + oy);
      alb.lineTo(x + ox + dx, y + oy + dy);
      alb.stroke();

      hgt.beginPath();
      hgt.moveTo(x + ox, y + oy);
      hgt.lineTo(x + ox + dx, y + oy + dy);
      hgt.stroke();
    };

    drawBlade(0, 0);
    if (x + dx < 0 || x < 16) drawBlade(S, 0);
    if (x + dx > S || x > S - 16) drawBlade(-S, 0);
    if (y + dy < 0 || y < 16) drawBlade(0, S);
    if (y + dy > S || y > S - 16) drawBlade(0, -S);
  }

  // Subtle scattered dry clover & fallen leaf / soil micro-speckles (zero loud colors)
  for (let s = 0; s < 520; s++) {
    const sx = rng() * S;
    const sy = rng() * S;
    const sr = 1.0 + rng() * 2.0;
    const isClover = rng() < 0.35;
    alb.fillStyle = isClover ? 'rgba(156,154,132,0.42)' : 'rgba(92,78,56,0.48)';
    alb.beginPath();
    alb.arc(sx, sy, sr, 0, Math.PI * 2);
    alb.fill();
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.0, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

/**
 * Manhattan Sandstone & Bluestone Park Plaza Paving (512x512)
 */
function generateParkPlaza(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 512;
  const rng = mulberry32(1873);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  alb.fillStyle = '#55514a';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.26);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.92, 0.0);
  orm.fillRect(0, 0, S, S);

  const rows = 8;
  const cols = 4;
  const rH = S / rows;
  const cW = S / cols;

  for (let r = 0; r < rows; r++) {
    const y = r * rH;
    const off = (r & 1) === 1 ? cW * 0.5 : 0;
    for (let c = -1; c <= cols; c++) {
      const x = c * cW + off;
      const warmStone = rng() < 0.52;
      const v = (rng() - 0.5) * 18;
      const red = (warmStone ? 138 : 118) + v;
      const grn = (warmStone ? 131 : 120) + v * 0.95;
      const blu = (warmStone ? 120 : 121) + v * 0.92;

      alb.fillStyle = `rgb(${clampByte(red)},${clampByte(grn)},${clampByte(blu)})`;
      alb.fillRect(x + 2.5, y + 2.5, cW - 5, rH - 5);

      alb.strokeStyle = 'rgba(255,248,236,0.14)';
      alb.lineWidth = 2;
      alb.strokeRect(x + 3.5, y + 3.5, cW - 7, rH - 7);

      hgt.fillStyle = grayRgb(0.76 + (rng() - 0.5) * 0.06);
      hgt.fillRect(x + 3, y + 3, cW - 6, rH - 6);
      orm.fillStyle = ormRgb(0.0, 0.80 + (rng() - 0.5) * 0.08, 0.0);
      orm.fillRect(x + 2.5, y + 2.5, cW - 5, rH - 5);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0.5, 14, 0.06);
  applyRgbGrain(alb, S, fineNoise, 1.0, 13, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1.0, 16);
  applyRoughnessGrain(orm, S, medNoise, 0.5, 14);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.0, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

/**
 * Brushed Architectural Stainless Steel & Spire Alloy (512x512)
 */
function generateSpireMetal(
  fineNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 512;
  const rng = mulberry32(1930);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  alb.fillStyle = '#c8cfd8';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.60);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.22, 0.94);
  orm.fillRect(0, 0, S, S);

  for (let x = 0; x < S; x++) {
    const n = (fineNoise[(x & 255) | (((x * 7) & 255) << 8)] - 0.5) * 18;
    alb.fillStyle = `rgb(${clampByte(200 + n)},${clampByte(207 + n)},${clampByte(216 + n)})`;
    alb.fillRect(x, 0, 1, S);

    const rv = 0.22 + (rng() - 0.5) * 0.08;
    orm.fillStyle = ormRgb(0.0, rv, 0.94);
    orm.fillRect(x, 0, 1, S);

    hgt.fillStyle = grayRgb(0.60 + (rng() - 0.5) * 0.05);
    hgt.fillRect(x, 0, 1, S);
  }

  for (let y = 0; y < S; y += 128) {
    alb.fillStyle = '#78808a';
    alb.fillRect(0, y, S, 2);
    hgt.fillStyle = grayRgb(0.32);
    hgt.fillRect(0, y, S, 2);
    orm.fillStyle = ormRgb(0.0, 0.44, 0.85);
    orm.fillRect(0, y, S, 2);

    for (let rx = 16; rx < S; rx += 32) {
      alb.fillStyle = '#aeb6c0';
      alb.fillRect(rx - 2, y + 6, 4, 4);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(rx - 2, y + 6, 4, 4);
    }
  }
  for (let x = 0; x < S; x += 128) {
    alb.fillStyle = '#7f8791';
    alb.fillRect(x, 0, 2, S);
    hgt.fillStyle = grayRgb(0.36);
    hgt.fillRect(x, 0, 2, S);
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 2.6, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

// ============================================================================
// Shared GLSL Snippets & Custom PS5 PBR onBeforeCompile Shader Hooks
// ============================================================================

const WORLD_POS_VERT_DECL = /* glsl */ `
#include <common>
varying vec3 vArchWorldPos;
varying vec3 vArchWorldNormal;
`;

/**
 * Bulletproof vertex color guard: honors geometry.attributes.color cleanly when present
 * (e.g. per-building architectural tint & baked height-AO from tileGeometryBuilder.ts),
 * while guarding unbound WebGL default (0,0,0) back to (1,1,1) so meshes without a color
 * buffer never render black!
 */
const SAFE_COLOR_VERT_BODY = /* glsl */ `
#if defined( USE_COLOR_ALPHA )
  vColor = vec4( 1.0 );
#elif defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
  vColor = vec3( 1.0 );
#endif
#ifdef USE_COLOR_ALPHA
  vec4 archSafeVertCol4 = ( color.r + color.g + color.b ) > 0.005 ? color : vec4( 1.0 );
  vColor *= archSafeVertCol4;
#elif defined( USE_COLOR )
  vec3 archSafeVertCol = ( color.r + color.g + color.b ) > 0.005 ? color.rgb : vec3( 1.0 );
  vColor *= archSafeVertCol;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor.xyz *= instanceColor.xyz;
#endif
#ifdef USE_BATCHING_COLOR
  vec3 batchingColor = getBatchingColor( getIndirectIndex( gl_DrawID ) );
  vColor.xyz *= batchingColor.xyz;
#endif
`;

const WORLD_POS_VERT_BODY = /* glsl */ `
#include <worldpos_vertex>
{
  vec4 archWp = vec4( transformed, 1.0 );
  vec3 archWn = objectNormal;
  #ifdef USE_BATCHING
    archWp = batchingMatrix * archWp;
    mat3 archBm = mat3( batchingMatrix );
    archWn /= max( vec3( dot( archBm[0], archBm[0] ), dot( archBm[1], archBm[1] ), dot( archBm[2], archBm[2] ) ), vec3( 1e-8 ) );
    archWn = archBm * archWn;
  #endif
  #ifdef USE_INSTANCING
    archWp = instanceMatrix * archWp;
    mat3 archIm = mat3( instanceMatrix );
    archWn /= max( vec3( dot( archIm[0], archIm[0] ), dot( archIm[1], archIm[1] ), dot( archIm[2], archIm[2] ) ), vec3( 1e-8 ) );
    archWn = archIm * archWn;
  #endif
  archWp = modelMatrix * archWp;
  vArchWorldPos = archWp.xyz;
  vec3 archWNorm = mat3( modelMatrix ) * archWn;
  float archWNLen = length( archWNorm );
  vArchWorldNormal = archWNLen > 1e-5 ? ( archWNorm / archWNLen ) : vec3( 0.0, 1.0, 0.0 );
}
`;

// Unified shared surface, weather & volumetric cloud-shadow helpers (all 13 materials — 100% Adreno 740 / ANGLE HLSL safe!)
const ARCH_GLSL_SURFACE_HELPERS = /* glsl */ `
varying vec3 vArchWorldPos;
varying vec3 vArchWorldNormal;

uniform float uTime;
uniform float uNightEmissive;
uniform float uWetness;
uniform float uQualityTier;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyAmbientColor;
uniform vec3 uCameraPos;
uniform vec2 uCloudWindOffset;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uCloudShadowStrength;
uniform float uSnowCover;
uniform float uFogHeightDensity;
uniform float uLightningFlash;
uniform vec3 uLightningDir;
uniform float uRainIntensity;

// Strictly GLSL ES spec-compliant inverted smoothstep (edge0 < edge1 guaranteed on Adreno 740)
float archRevSmoothstep( float lo, float hi, float x ) {
  return 1.0 - smoothstep( lo, hi, x );
}

float archHash21( vec2 p ) {
  p = fract( p * vec2( 123.34, 456.21 ) );
  p += dot( p, p + 45.32 );
  return fract( p.x * p.y );
}

float archNoise2D( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = archHash21( i );
  float b = archHash21( i + vec2( 1.0, 0.0 ) );
  float c = archHash21( i + vec2( 0.0, 1.0 ) );
  float d = archHash21( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}

float archFbm2( vec2 p ) {
  float v = archNoise2D( p ) * 0.65;
  v += archNoise2D( p * 2.13 + vec2( 17.3, 9.2 ) ) * 0.35;
  return v;
}

// Organic 3-octave domain-warped FBM for realistic Manhattan asphalt standing water puddles
float archPuddleFbm( vec2 p ) {
  vec2 warp = vec2(
    archNoise2D( p * 0.62 + vec2( 3.1, 7.4 ) ),
    archNoise2D( p * 0.62 + vec2( 11.7, 2.9 ) )
  ) - 0.5;
  vec2 wp = p + warp * 0.72;
  float v = archNoise2D( wp ) * 0.54;
  v += archNoise2D( wp * 2.17 + vec2( 19.4, -7.8 ) ) * 0.31;
  v += archNoise2D( wp * 4.53 + vec2( -13.2, 23.6 ) ) * 0.15;
  return v;
}

// Subtle view-dependent micro-crystal ice sparkle on sunlit & moonlit winter snow (Adreno-safe, zero pow)
vec3 archSnowCrystalGlint( vec3 worldPos, vec3 worldNorm, float snowMask, float cloudSunMul ) {
  vec3 glintOut = vec3( 0.0 );
  if ( snowMask > 0.12 ) {
    vec3 toCamS = uCameraPos - worldPos;
    float camDistS = length( toCamS );
    float glintFade = archRevSmoothstep( 18.0, 78.0, camDistS );
    if ( glintFade > 0.01 ) {
      vec3 Vs = camDistS > 1e-4 ? ( toCamS / camDistS ) : vec3( 0.0, 1.0, 0.0 );
      float nLenS = length( worldNorm );
      vec3 Ns = nLenS > 1e-4 ? ( worldNorm / nLenS ) : vec3( 0.0, 1.0, 0.0 );
      vec2 sparkCell = floor( worldPos.xz * 7.5 + Vs.xz * 1.8 );
      float sparkA = archHash21( sparkCell );
      float sparkB = archHash21( sparkCell + vec2( 41.7, 19.3 ) + floor( Vs.xz * 5.0 ) );
      float crystal = smoothstep( 0.945, 0.995, sparkA ) * smoothstep( 0.55, 0.95, sparkB );
      vec3 halfSun = uSunDir + Vs;
      float hLen = length( halfSun );
      float sunGlintAlign = hLen > 1e-4 ? max( dot( Ns, halfSun / hLen ), 0.0 ) : 0.0;
      float glintPower = crystal * glintFade * snowMask * ( 0.22 + 0.78 * sunGlintAlign );
      vec3 glintTint = mix(
        uSunColor * 1.15 + vec3( 0.18, 0.24, 0.34 ),
        vec3( 0.85, 0.92, 1.0 ),
        uNightEmissive * 0.65
      );
      glintOut = glintTint * ( glintPower * 0.42 * mix( 1.0, cloudSunMul, 0.65 ) );
    }
  }
  return glintOut;
}

${CLOUD_SHADOW_GLSL_SNIPPET}
`;

// Atmospheric street-canyon & Hudson River altitude-exponential height-fog (injected at #include <fog_fragment>)
const ARCH_GLSL_HEIGHT_FOG_FRAGMENT = /* glsl */ `
#include <fog_fragment>
if ( uFogHeightDensity > 0.005 ) {
  float hfDist = length( vViewPosition );
  float hfAltMist = exp( -max( vArchWorldPos.y - 4.0, 0.0 ) * 0.018 );
  float hfCamMist = exp( -max( uCameraPos.y - 4.0, 0.0 ) * 0.018 );
  float hfRange = max( hfDist - 14.0, 0.0 );
  float hfOptical = hfRange * ( 0.0024 * clamp( uFogHeightDensity, 0.0, 1.5 ) ) * hfAltMist * ( 0.68 + 0.32 * hfCamMist );
  float hfFactor = clamp( 1.0 - exp( -hfOptical ), 0.0, 0.86 );

  vec3 hfMistCol = vec3( 0.5 );
  #ifdef USE_FOG
    hfMistCol = fogColor;
  #else
    hfMistCol = pow( clamp( uSkyHorizonColor, vec3( 1e-5 ), vec3( 1.0 ) ), vec3( 0.454545 ) );
  #endif

  vec3 hfViewVec = vArchWorldPos - uCameraPos;
  float hfViewLen = length( hfViewVec );
  vec3 hfViewDir = hfViewLen > 1e-4 ? ( hfViewVec / hfViewLen ) : vec3( 0.0, 0.0, -1.0 );
  float hfSunDot = max( dot( hfViewDir, uSunDir ), 0.0 );
  float hfSunScatter = hfSunDot * hfSunDot * archRevSmoothstep( 0.40, 0.85, uNightEmissive ) * 0.14;
  vec3 hfSunSrgb = pow( clamp( uSunColor, vec3( 1e-5 ), vec3( 1.0 ) ), vec3( 0.454545 ) );
  hfMistCol = mix( hfMistCol, hfSunSrgb, hfSunScatter );

  if ( uLightningFlash > 0.01 ) {
    hfMistCol = min( hfMistCol + vec3( 0.28, 0.36, 0.50 ) * ( uLightningFlash * 0.32 ), vec3( 1.0 ) );
  }

  gl_FragColor.rgb = mix( gl_FragColor.rgb, hfMistCol, hfFactor );
}
`;

// Facade-only 3D parallax room-box helpers (ONLY compiled into building/podium shaders, never ground/grass/metal!)
const ARCH_GLSL_PARALLAX_HELPERS = /* glsl */ `

// Constant across every pixel of a flat vertical facade wall (never splits windows!)
vec2 archWallSeed( vec3 worldPos, vec3 worldNorm ) {
  vec2 result = floor( worldPos.xz * 0.08 + 0.371 );
  vec2 nXZ = worldNorm.xz;
  float nLen = length( nXZ );
  if ( nLen >= 0.05 ) {
    nXZ /= max( nLen, 0.05 );
    float planeD = dot( worldPos.xz, nXZ );
    float qDist = floor( planeD * 0.17 + 0.37123 );
    float qAng = floor( atan( nXZ.y, nLen >= 0.05 ? nXZ.x : 1.0 ) * 2.5 + 0.31 );
    result = vec2( qDist, qAng );
  }
  return result;
}

/**
 * 3D Interior Parallax Room-Box Mapping:
 *   - PC tier (uQualityTier >= 0.5): exact tangent-space ray-box intersection + architectural
 *     office ceiling baffles + structural interior columns + venetian blinds/curtains
 *   - Quest 3S Mobile VR tier (uQualityTier < 0.5): ultra-fast 1-sample planar depth approximation
 * Works in stereo WebXR VR via per-eye vViewPosition + View-Space TBN frame!
 */
vec3 archTraceParallaxRoom(
  vec2 uv,
  vec2 roomGrid,
  float baseDepth,
  float roomAspect,
  float styleId,
  float occupancy,
  float parallaxStrength,
  float parallaxLod,
  float worldY,
  vec2 wallSeed,
  mat3 viewTbn,
  vec3 geomViewNormal,
  vec3 viewPosVec,
  vec3 emissiveTex
) {
  vec2 gridUv = uv * roomGrid;
  vec2 cellId = floor( gridUv );
  vec2 roomUV = fract( gridUv );

  vec2 roomKey = cellId + wallSeed * 19.37;
  float rLit = archHash21( roomKey + vec2( 1.7, 3.1 ) );
  float rTemp = archHash21( roomKey + vec2( 7.3, 2.9 ) );
  float rBlind = archHash21( roomKey + vec2( 4.1, 9.7 ) );
  float rDepthVar = archHash21( roomKey + vec2( 11.2, 5.4 ) );
  float rLayout = archHash21( roomKey + vec2( 15.8, 8.3 ) );
  float rBright = archHash21( roomKey + vec2( 21.4, 13.9 ) );

  // Floor & multi-bay office suite coherence (replaces harsh binary checkerboard with realistic NYC suites)
  float floorHash = archHash21( vec2( cellId.y, wallSeed.x * 7.13 + wallSeed.y * 3.71 ) );
  float suiteSpan = ( styleId < 0.5 || styleId > 5.5 ) ? 1.0 : 2.6;
  float suiteHash = archHash21( vec2( floor( cellId.x / suiteSpan ), cellId.y ) + wallSeed * 13.73 );
  float suiteLit = ( styleId >= 1.5 && styleId < 5.5 )
    ? ( suiteHash * 0.52 + floorHash * 0.20 + rLit * 0.28 )
    : ( floorHash * 0.18 + rLit * 0.82 );

  // Non-linear daytime-to-night interior curve (NaN-free guarded pow):
  //   daytime: recessed deep architectural offices & ceilings behind Fresnel sky/sun glare
  //   dusk -> night: warm amber & executive office floors glow dramatically!
  float nightBase = smoothstep( 0.05, 1.0, uNightEmissive );
  float nightRamp = nightBase > 1e-4 ? pow( max( 1e-4, nightBase ), 1.48 ) : 0.0;
  float dayFactor = 1.0 - smoothstep( 0.14, 0.62, uNightEmissive );

  float effectiveOcc = occupancy * mix( 0.30, 1.0, smoothstep( 0.26, 0.84, uNightEmissive ) );
  float isLit = smoothstep( 1.0 - effectiveOcc - 0.06, 1.0 - effectiveOcc + 0.28, suiteLit );
  isLit *= ( 0.58 + 0.42 * rBright );

  // Subtle daytime interior ceiling/office visibility (richer depth in modern glass towers)
  float isModernGlass = step( 2.5, styleId ) * step( styleId, 3.5 );
  float dayOfficeSubtle = smoothstep( 0.52, 0.96, suiteLit ) * ( isModernGlass > 0.5 ? 0.068 : ( styleId >= 1.5 ? 0.048 : 0.024 ) ) * dayFactor;
  float podiumAlways = step( 5.5, styleId ) * mix( 0.14, 0.48, smoothstep( 0.12, 0.72, uNightEmissive ) );
  float timesSqPodium = ( abs( styleId - 5.0 ) < 0.25 )
    ? ( 1.0 - smoothstep( 10.0, 26.0, worldY ) ) * mix( 0.07, 0.34, smoothstep( 0.15, 0.75, uNightEmissive ) ) * ( 0.55 + 0.45 * suiteLit )
    : 0.0;

  float lightPower = max( isLit * nightRamp, max( dayOfficeSubtle, max( podiumAlways, timesSqPodium ) ) );

  // Physically dark-to-mid recessed interior ambient bounce behind exterior architectural glazing
  float ambientFloor = ( isModernGlass > 0.5 ? 0.032 : 0.020 ) + ( isModernGlass > 0.5 ? 0.034 : 0.022 ) * dayFactor;
  vec3 recessedTint = ( styleId < 1.5 || abs( styleId - 4.0 ) < 0.25 )
    ? vec3( 0.42, 0.39, 0.36 )
    : vec3( 0.32, 0.39, 0.46 );

  // Era-authentic interior light color temperature
  vec3 lightCol = vec3( 1.0, 0.76, 0.42 );
  if ( styleId < 0.5 ) {
    // Pre-War residential: warm tungsten 2500K - 3100K
    lightCol = mix( vec3( 1.0, 0.62, 0.28 ), vec3( 1.0, 0.80, 0.52 ), rTemp );
  } else if ( styleId < 1.5 ) {
    // Art Deco: warm golden 2800K - 3500K
    lightCol = mix( vec3( 1.0, 0.72, 0.34 ), vec3( 1.0, 0.88, 0.64 ), rTemp );
  } else if ( styleId < 2.5 ) {
    // Mid-Century corporate: warm-neutral to crisp fluorescent 3400K - 4600K
    lightCol = mix( vec3( 1.0, 0.88, 0.68 ), vec3( 0.78, 0.89, 1.0 ), rTemp );
  } else if ( styleId < 3.5 ) {
    // Modern Supertall Class-A: sleek architectural cool-white + warm executive amber suites
    lightCol = mix( vec3( 0.84, 0.92, 1.0 ), vec3( 1.0, 0.83, 0.58 ), smoothstep( 0.46, 0.92, rTemp ) );
  } else if ( styleId < 4.5 ) {
    // Civic Granite: monumental warm golden hall glow
    lightCol = mix( vec3( 1.0, 0.70, 0.35 ), vec3( 1.0, 0.84, 0.58 ), rTemp );
  } else if ( styleId < 5.5 ) {
    // Style 5: Sleek Times Square Midtown commercial tower — warm modern executive amber & studio white
    lightCol = mix( vec3( 1.0, 0.77, 0.44 ), vec3( 0.97, 0.93, 0.84 ), smoothstep( 0.48, 0.92, rTemp ) );
  } else {
    // Style 6: Ground-floor Manhattan Storefront Podium
    lightCol = mix( vec3( 1.0, 0.76, 0.42 ), vec3( 1.0, 0.92, 0.76 ), rTemp );
  }

  lightCol = mix( lightCol, vec3( 1.0, 0.85, 0.62 ), dayFactor * 0.38 );

  vec3 roomLight = recessedTint * ambientFloor + lightCol * ( lightPower * 1.18 );

  // Far-skyline fast LOD fallback
  vec3 farFallback =
    ( recessedTint * ( ambientFloor * 0.85 ) + lightCol * ( lightPower * 0.92 ) ) *
    mix( vec3( 1.0 ), clamp( emissiveTex * 1.05 + 0.18, 0.25, 1.30 ), 0.30 );

  vec3 outColor = farFallback;

  if ( parallaxLod >= 0.01 && parallaxStrength >= 0.01 ) {
    float viewPosLen = length( viewPosVec );
    vec3 viewIn = viewPosLen > 1e-4 ? ( -viewPosVec / viewPosLen ) : vec3( 0.0, 0.0, -1.0 );
    float tLen = length( viewTbn[0] );
    float bLen = length( viewTbn[1] );
    vec3 tAxis = tLen > 1e-4 ? ( viewTbn[0] / tLen ) : vec3( 1.0, 0.0, 0.0 );
    vec3 bAxis = bLen > 1e-4 ? ( viewTbn[1] / bLen ) : vec3( 0.0, 1.0, 0.0 );

    if ( uQualityTier < 0.5 ) {
      // --- QUEST 3S MOBILE VR FAST TIER (uQualityTier < 0.5): 1-sample interior depth approximation ---
      vec2 fastOffset = vec2(
        dot( viewIn, tAxis ) / max( roomAspect, 0.5 ),
        dot( viewIn, bAxis )
      ) * ( baseDepth * 0.28 * parallaxStrength );
      vec2 pUv = clamp( roomUV + fastOffset, 0.0, 1.0 );

      float vertGrad = 0.44 + 0.60 * smoothstep( 0.04, 0.92, pUv.y );
      float frameAO =
        ( 0.56 + 0.44 * smoothstep( 0.0, 0.14, pUv.x ) * archRevSmoothstep( 0.86, 1.0, pUv.x ) ) *
        ( 0.62 + 0.38 * smoothstep( 0.0, 0.14, pUv.y ) );
      float ceilStrip =
        smoothstep( 0.72, 0.94, pUv.y ) *
        ( 0.45 + 0.35 * smoothstep( 0.15, 0.5, 1.0 - abs( pUv.x - 0.5 ) * 2.0 ) );

      // Subtle architectural interior structural pillar silhouette on glass towers
      float fastPillar = ( isModernGlass > 0.5 || abs( styleId - 2.0 ) < 0.25 )
        ? archRevSmoothstep( 0.04, 0.075, abs( pUv.x - ( 0.25 + 0.5 * rTemp ) ) ) * step( 0.35, rLayout )
        : 0.0;

      vec3 fastCol = roomLight * vertGrad * frameAO;
      fastCol += lightCol * ceilStrip * ( lightPower * 0.88 + isModernGlass * 0.035 * dayFactor );
      fastCol = mix( fastCol, roomLight * vec3( 0.16, 0.18, 0.21 ), fastPillar * 0.65 );

      float blindDrop = rBlind > 0.46 ? ( rBlind - 0.46 ) * 0.76 : 0.0;
      if ( roomUV.y > 1.0 - blindDrop ) {
        vec3 blindTint = recessedTint * ( 0.04 + 0.04 * dayFactor ) + lightCol * ( lightPower * 0.42 );
        fastCol = mix( fastCol, blindTint, 0.62 );
      }

      fastCol *= mix( vec3( 1.0 ), clamp( emissiveTex * 0.95 + 0.30, 0.30, 1.30 ), 0.25 );
      outColor = mix( farFallback, fastCol, parallaxLod );
    } else {
      // --- PC HIGH-QUALITY TIER (uQualityTier >= 0.5): full tangent-space ray-box 3D interior parallax ---
      vec3 nAxis = geomViewNormal;
      vec3 rayTS = vec3(
        dot( viewIn, tAxis ) * parallaxStrength,
        dot( viewIn, bAxis ) * parallaxStrength,
        min( dot( viewIn, nAxis ), -0.08 )
      );

      float roomDepth = baseDepth * ( 0.80 + 0.44 * rDepthVar );
      vec3 rDir = vec3( rayTS.x / max( roomAspect, 0.5 ), rayTS.y, rayTS.z );

      float tX = rDir.x > 1e-4 ? ( 1.0 - roomUV.x ) / rDir.x : ( rDir.x < -1e-4 ? -roomUV.x / rDir.x : 1e5 );
      float tY = rDir.y > 1e-4 ? ( 1.0 - roomUV.y ) / rDir.y : ( rDir.y < -1e-4 ? -roomUV.y / rDir.y : 1e5 );
      float tZ = -roomDepth / rDir.z;

      float tHit = min( min( tX, tY ), tZ );
      vec3 hitPos = vec3( roomUV, 0.0 ) + rDir * tHit;
      float zNorm = clamp( -hitPos.z / max( roomDepth, 1e-4 ), 0.0, 1.0 );

      vec3 roomWallTint = styleId < 0.5
        ? mix( vec3( 0.78, 0.68, 0.58 ), vec3( 0.64, 0.53, 0.45 ), rLayout )
        : mix( vec3( 0.74, 0.77, 0.80 ), vec3( 0.84, 0.80, 0.74 ), rLayout );

      vec3 surfCol = roomWallTint;
      float fixtureGlow = 0.0;
      float dayCeilVis = 0.0;
      float cornerAO = 1.0;

      if ( tY <= tX && tY < tZ ) {
        if ( rDir.y > 0.0 ) {
          // ARCHITECTURAL CEILING (crisp suspended acoustic panels & linear light troffers!)
          vec2 ceilUv = vec2( hitPos.x, zNorm );
          surfCol = vec3( 0.80, 0.82, 0.84 );
          if ( styleId < 0.5 ) {
            float dCenter = length( ceilUv - vec2( 0.5, 0.45 ) );
            fixtureGlow = archRevSmoothstep( 0.05, 0.28, dCenter ) * 1.45;
          } else if ( styleId > 5.5 ) {
            vec2 spotGrid = fract( ceilUv * vec2( 3.0, 2.0 ) ) - 0.5;
            fixtureGlow = archRevSmoothstep( 0.08, 0.26, length( spotGrid ) ) * 1.85;
          } else if ( isModernGlass > 0.5 ) {
            // Hudson Yards / One Vanderbilt sleek architectural linear LED ceiling coves + acoustic baffles
            vec2 baffleGrid = abs( fract( ceilUv * vec2( 2.0, 4.0 ) ) - 0.5 );
            float linearLed = archRevSmoothstep( 0.28, 0.36, baffleGrid.x ) * archRevSmoothstep( 0.08, 0.16, baffleGrid.y );
            float acousticRib = smoothstep( 0.42, 0.48, abs( fract( ceilUv.y * 8.0 ) - 0.5 ) );
            surfCol *= mix( 1.0, 0.74, acousticRib );
            fixtureGlow = linearLed * 1.92;
            dayCeilVis = ( 0.35 + 0.65 * linearLed ) * 0.045 * dayFactor;
          } else {
            vec2 trof = abs( fract( ceilUv * vec2( 2.0, 3.0 ) ) - 0.5 );
            float panel = archRevSmoothstep( 0.26, 0.34, trof.x ) * archRevSmoothstep( 0.14, 0.24, trof.y );
            fixtureGlow = panel * 1.72;
            dayCeilVis = panel * 0.024 * dayFactor;
          }
          cornerAO = smoothstep( 0.0, 0.14, ceilUv.x ) * archRevSmoothstep( 0.86, 1.0, ceilUv.x ) * archRevSmoothstep( 0.84, 1.0, zNorm );
        } else {
          // FLOOR SLAB
          vec2 flrUv = vec2( hitPos.x, zNorm );
          vec3 floorMat = styleId < 0.5 ? vec3( 0.44, 0.30, 0.20 ) : vec3( 0.32, 0.35, 0.39 );
          vec2 deskCell = fract( flrUv * vec2( 2.0, 2.0 ) );
          float deskShadow = step( 0.24, deskCell.x ) * step( deskCell.x, 0.74 ) * step( 0.28, deskCell.y ) * step( deskCell.y, 0.70 );
          surfCol = floorMat * mix( 1.0, 0.60, deskShadow * ( styleId > 1.5 ? 0.70 : 0.35 ) );
          float lightPool = archRevSmoothstep( 0.05, 0.65, length( flrUv - vec2( 0.5, 0.42 ) ) );
          surfCol *= ( 0.64 + 0.56 * lightPool );
          cornerAO = smoothstep( 0.0, 0.12, flrUv.x ) * archRevSmoothstep( 0.88, 1.0, flrUv.x ) * archRevSmoothstep( 0.82, 1.0, zNorm );
        }
      } else if ( tZ <= tX ) {
        // BACK WALL
        vec2 bw = clamp( hitPos.xy, 0.0, 1.0 );
        float lowerWall = archRevSmoothstep( 0.33, 0.36, bw.y );
        surfCol = mix( roomWallTint, roomWallTint * 0.62, lowerWall );
        float doorMask = step( 0.56, bw.x ) * step( bw.x, 0.80 ) * step( bw.y, 0.74 );
        surfCol = mix( surfCol, roomWallTint * 0.46, doorMask * step( 0.45, rLayout ) );
        float accent = archRevSmoothstep( 0.03, 0.14, length( bw - vec2( 0.28 + 0.35 * rTemp, 0.42 ) ) );
        fixtureGlow = accent * ( styleId >= 2.0 ? 0.55 : 0.35 ) * step( 0.38, rLayout );
        surfCol *= ( 0.50 + 0.64 * smoothstep( 0.0, 0.92, bw.y ) );
        cornerAO =
          ( 0.58 + 0.42 * smoothstep( 0.0, 0.14, bw.x ) * archRevSmoothstep( 0.86, 1.0, bw.x ) ) *
          ( 0.62 + 0.38 * smoothstep( 0.0, 0.14, bw.y ) * archRevSmoothstep( 0.88, 1.0, bw.y ) );
      } else {
        // LEFT / RIGHT SIDE WALLS
        vec2 sw = vec2( zNorm, clamp( hitPos.y, 0.0, 1.0 ) );
        surfCol = roomWallTint * 0.84;
        float ribs = smoothstep( 0.78, 0.88, abs( sin( sw.x * 12.56 ) ) );
        surfCol *= mix( 1.0, 0.70, ribs * step( 0.35, rLayout ) * step( sw.y, 0.68 ) );
        surfCol *= ( 0.48 + 0.62 * smoothstep( 0.0, 0.90, sw.y ) );
        cornerAO = ( 0.62 + 0.38 * archRevSmoothstep( 0.82, 1.0, sw.x ) ) * ( 0.66 + 0.34 * smoothstep( 0.0, 0.14, sw.y ) );
      }

      // Intermediate mid-room architectural structural columns & glass/desk partitions
      float midT = ( -0.36 * roomDepth ) / rDir.z;
      float midOcc = 0.0;
      if ( midT < tHit && ( rLayout > 0.24 || isModernGlass > 0.5 ) ) {
        vec2 midP = roomUV + rDir.xy * midT;
        if ( midP.x > 0.0 && midP.x < 1.0 && midP.y > 0.0 && midP.y < 1.0 ) {
          float colX = 0.22 + 0.56 * rTemp;
          float colWidth = isModernGlass > 0.5 ? 0.062 : 0.048;
          float pillar = archRevSmoothstep( colWidth, colWidth + 0.018, abs( midP.x - colX ) );
          float deskDiv = archRevSmoothstep( 0.30, 0.33, midP.y ) * step( 0.18, midP.x ) * step( midP.x, 0.86 );
          midOcc = max( pillar * ( styleId >= 2.0 ? 0.82 : 0.46 ), deskDiv * 0.52 );
        }
      }

      float depthAtten = mix( 1.0, 0.58, zNorm * 0.88 );
      vec3 interiorCol = surfCol * roomLight * ( 0.40 + 0.60 * cornerAO ) * depthAtten;
      interiorCol += lightCol * ( fixtureGlow * ( lightPower * 1.24 ) + dayCeilVis );
      interiorCol = mix( interiorCol, roomLight * vec3( 0.12, 0.14, 0.17 ), midOcc );

      // Window blinds / Pre-War curtains right behind exterior glazing
      if ( styleId < 0.5 ) {
        float curtainEdge = archRevSmoothstep( 0.04, 0.24, min( roomUV.x, 1.0 - roomUV.x ) ) * step( 0.35, rBlind );
        float shadeDrop = step( 1.0 - rBlind * 0.42, roomUV.y ) * step( 0.50, rBlind );
        float fabric = max( curtainEdge * 0.65, shadeDrop * 0.55 );
        vec3 translucent = recessedTint * ( 0.045 + 0.045 * dayFactor ) + lightCol * ( lightPower * 0.56 );
        interiorCol = mix( interiorCol, translucent, fabric );
      } else if ( styleId < 3.5 || abs( styleId - 5.0 ) < 0.25 ) {
        float blindH = rBlind > 0.46 ? ( rBlind - 0.46 ) * 0.82 : 0.0;
        if ( roomUV.y > 1.0 - blindH ) {
          float slats = 0.74 + 0.26 * sin( roomUV.y * 140.0 );
          vec3 blindCol = ( recessedTint * ( 0.042 + 0.046 * dayFactor ) + lightCol * ( lightPower * 0.44 ) ) * slats;
          interiorCol = mix( interiorCol, blindCol, 0.68 );
        }
      }

      interiorCol *= mix( vec3( 1.0 ), clamp( emissiveTex * 0.95 + 0.30, 0.30, 1.30 ), 0.25 );
      outColor = mix( farFallback, interiorCol, parallaxLod );
    }
  }

  return outColor;
}
`;

function bindSharedArchUniforms(
  shader: THREE.WebGLProgramParametersWithUniforms,
  shared: SharedArchUniforms
): void {
  shader.uniforms.uTime = shared.uTime;
  shader.uniforms.uNightEmissive = shared.uNightEmissive;
  shader.uniforms.uWetness = shared.uWetness;
  shader.uniforms.uQualityTier = shared.uQualityTier;
  shader.uniforms.uSunDir = shared.uSunDir;
  shader.uniforms.uSunColor = shared.uSunColor;
  shader.uniforms.uSkyHorizonColor = shared.uSkyHorizonColor;
  shader.uniforms.uSkyAmbientColor = shared.uSkyAmbientColor;
  shader.uniforms.uCameraPos = shared.uCameraPos;
  shader.uniforms.uCloudWindOffset = shared.uCloudWindOffset;
  shader.uniforms.uCloudCoverage = shared.uCloudCoverage;
  shader.uniforms.uCloudDensity = shared.uCloudDensity;
  shader.uniforms.uCloudShadowStrength = shared.uCloudShadowStrength;
  shader.uniforms.uSnowCover = shared.uSnowCover;
  shader.uniforms.uFogHeightDensity = shared.uFogHeightDensity;
  shader.uniforms.uLightningFlash = shared.uLightningFlash;
  shader.uniforms.uLightningDir = shared.uLightningDir;
  shader.uniforms.uRainIntensity = shared.uRainIntensity;
}

/**
 * Unified PS5 Building & Podium Shader Hook (Styles 0..5 + Podium)
 * Single shared program (`arch-facade-parallax-v4`) with ZERO extra draw calls:
 *  - World-Space Manhattan Street-Canyon AO (0..28m: 0.48 -> 1.0) + Cool Blue Sky-Shadow Bounce
 *  - Urban Base Grime near sidewalks + Baked Per-Floor Cornice Overhang AO
 *  - Altitude Golden Sunlight Gradient on upper tower floors (28m -> 150m+)
 *  - Real-Time Moving Volumetric Atlantic Cloud Shadows + Winter Ledge Snow + Storm Lightning Glare + Street-Canyon Height-Fog
 *  - Bulletproof `vertexColors: true` support (honors tileGeometryBuilder.ts tint & height-AO)
 *  - Dual-Layer Physical Glazing (Fresnel Sky/Sunset Mirror + 3D Parallax Office Interiors)
 */
function attachBuildingParallaxShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms,
  cfg: BuildingShaderConfig
): void {
  // Enable vertexColors cleanly with safe white fallback when geometry omits `color` attribute
  material.vertexColors = true;
  (material as MaterialWithDefaultAttrs).defaultAttributeValues = { color: [1, 1, 1] };

  const localUniforms = {
    uStyleId: { value: cfg.styleId },
    uRoomGrid: { value: new THREE.Vector2(cfg.roomCols, cfg.roomRows) },
    uRoomDepth: { value: cfg.roomDepth },
    uRoomAspect: { value: cfg.roomAspect },
    uParallaxStrength: { value: cfg.parallaxStrength },
    uOccupancy: { value: cfg.occupancy },
    uEmissiveBoost: { value: cfg.emissiveBoost },
    uGlassReflectDarken: { value: cfg.glassReflectDarken },
    uGlassReflectStrength: { value: cfg.glassReflectStrength },
  };

  material.customProgramCacheKey = () => 'arch-facade-parallax-v4';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.uniforms.uStyleId = localUniforms.uStyleId;
    shader.uniforms.uRoomGrid = localUniforms.uRoomGrid;
    shader.uniforms.uRoomDepth = localUniforms.uRoomDepth;
    shader.uniforms.uRoomAspect = localUniforms.uRoomAspect;
    shader.uniforms.uParallaxStrength = localUniforms.uParallaxStrength;
    shader.uniforms.uOccupancy = localUniforms.uOccupancy;
    shader.uniforms.uEmissiveBoost = localUniforms.uEmissiveBoost;
    shader.uniforms.uGlassReflectDarken = localUniforms.uGlassReflectDarken;
    shader.uniforms.uGlassReflectStrength = localUniforms.uGlassReflectStrength;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WORLD_POS_VERT_DECL)
      .replace('#include <color_vertex>', SAFE_COLOR_VERT_BODY)
      .replace('#include <worldpos_vertex>', WORLD_POS_VERT_BODY);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${ARCH_GLSL_SURFACE_HELPERS}
${ARCH_GLSL_PARALLAX_HELPERS}
uniform float uStyleId;
uniform vec2 uRoomGrid;
uniform float uRoomDepth;
uniform float uRoomAspect;
uniform float uParallaxStrength;
uniform float uOccupancy;
uniform float uEmissiveBoost;
uniform float uGlassReflectDarken;
uniform float uGlassReflectStrength;
`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float archCanyonT = 1.0;
float archCanyonAO = 1.0;
float archCorniceAO = 1.0;
float archUpperSun = 0.0;
float archGlassMask = 0.0;
float archCloudSunMul = 1.0;
float archSnowMask = 0.0;
if ( uCloudShadowStrength > 0.005 && uCloudCoverage > 0.005 ) {
  archCloudSunMul = sampleWorldCloudShadow(
    vArchWorldPos.xz,
    uSunDir,
    uCloudWindOffset,
    uCloudCoverage,
    uCloudDensity,
    uCloudShadowStrength
  );
}
#if defined( USE_MAP ) && defined( USE_ROUGHNESSMAP ) && defined( USE_NORMALMAP_TANGENTSPACE )
{
  float glassMask = smoothstep( 0.55, 0.88, texelRoughness.r );
  archGlassMask = glassMask;

  vec2 wSeed = archWallSeed( vArchWorldPos, vArchWorldNormal );
  float bldgRand = archHash21( wSeed * 3.17 );
  float bldgWarm = archHash21( wSeed * 7.53 + vec2( 4.1, 2.9 ) );

  // Subtle photographic per-building architectural masonry/metal tone variation
  vec3 coolMasonry = vec3( 0.90, 0.92, 0.95 );
  vec3 warmMasonry = vec3( 1.06, 1.02, 0.97 );
  vec3 masonryTint = mix( coolMasonry, warmMasonry, bldgRand ) * mix( 0.94, 1.04, bldgWarm );
  diffuseColor.rgb *= mix( masonryTint, vec3( 1.0 ), glassMask );

  // --- WORLD-SPACE MANHATTAN STREET-CANYON AO + PER-FLOOR CORNICE AO + ALTITUDE GRADIENT ---
  float worldHeightM = max( vArchWorldPos.y - 3.5, 0.0 );
  float shaftHeightM = ( uStyleId > 5.5 )
    ? ( clamp( vMapUv.y, 0.0, 1.0 ) * 5.2 )
    : ( 5.2 + max( vMapUv.y, 0.0 ) * uRoomGrid.y * 3.8 );
  float effectiveCanyonH = ( uStyleId > 5.5 )
    ? min( worldHeightM, shaftHeightM + 2.0 )
    : mix( worldHeightM, min( worldHeightM, shaftHeightM ), 0.32 );

  archCanyonT = smoothstep( 0.0, 28.0, effectiveCanyonH );
  archCanyonAO = mix( 0.48, 1.0, archCanyonT );
  archUpperSun = smoothstep( 24.0, 145.0, worldHeightM );

  // Baked per-floor cornice & setback-ledge contact ambient occlusion (gives crisp 3D depth on PC & Quest 3S!)
  float floorV = fract( vMapUv.y * uRoomGrid.y );
  float corniceBand = smoothstep( 0.78, 0.96, floorV ) * archRevSmoothstep( 0.97, 1.0, floorV );
  float setbackBaseAO = ( uStyleId <= 5.5 ) ? mix( 0.86, 1.0, smoothstep( 0.0, 0.18, vMapUv.y ) ) : 1.0;
  archCorniceAO = mix( 1.0, 0.82, corniceBand * ( 1.0 - glassMask ) ) * setbackBaseAO;

  // Subtle urban base grime & street splash patina along lower 0..9m masonry walls
  float grimeH = archRevSmoothstep( 0.0, 9.5, effectiveCanyonH );
  float grimeNoise = archNoise2D( vec2( vArchWorldPos.x * 0.28 + vArchWorldPos.z * 0.28, vArchWorldPos.y * 0.45 ) );
  float baseGrime = grimeH * ( 0.58 + 0.42 * grimeNoise ) * ( 1.0 - glassMask );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.76, 0.75, 0.73 ), baseGrime * 0.65 );
  roughnessFactor = clamp( roughnessFactor + baseGrime * 0.10, 0.04, 0.98 );

  // Mid-Century (Style 2) & Midtown Times Square Tower (Style 5): periodic world-space mechanical louver floors
  if ( abs( uStyleId - 2.0 ) < 0.25 || ( abs( uStyleId - 5.0 ) < 0.25 && vArchWorldPos.y > 32.0 ) ) {
    float mechPeriod = abs( uStyleId - 5.0 ) < 0.25 ? 58.0 : 52.0;
    float mechCycle = fract( ( vArchWorldPos.y + ( abs( uStyleId - 5.0 ) < 0.25 ? 14.0 : 0.0 ) ) / mechPeriod );
    float isMechFloor = smoothstep( 0.45, 0.465, mechCycle ) * archRevSmoothstep( 0.520, 0.535, mechCycle );
    if ( isMechFloor > 0.01 ) {
      float louverRibs = 0.55 + 0.45 * sin( vArchWorldPos.y * 28.0 );
      diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.07, 0.08, 0.10 ) * louverRibs, isMechFloor * 0.94 );
      roughnessFactor = mix( roughnessFactor, 0.46, isMechFloor );
      metalnessFactor = mix( metalnessFactor, 0.74, isMechFloor );
      glassMask *= ( 1.0 - isMechFloor );
      archGlassMask = glassMask;
    }
  }

  // Wetness physics: porous darkening on stone/brick + slick rainwater specular sheen
  if ( uWetness > 0.005 ) {
    float streak = archNoise2D( vec2( vArchWorldPos.x * 0.35 + vArchWorldPos.z * 0.35, vArchWorldPos.y * 0.06 + uTime * 0.18 ) );
    float wetFactor = uWetness * ( 0.72 + 0.28 * streak );
    diffuseColor.rgb *= mix( 1.0, 0.70, wetFactor * ( 1.0 - glassMask ) );
    roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.16 ), wetFactor * 0.78 );
  }

  // Winter snow accumulation on upward-facing building ledges/setbacks & subtle frost rims on stone cornices
  if ( uSnowCover > 0.005 ) {
    float upMask = smoothstep( 0.52, 0.88, vArchWorldNormal.y );
    float snowFbm = archFbm2( vArchWorldPos.xz * 0.065 + vec2( vArchWorldPos.y * 0.03, -7.4 ) );
    float snowThresh = mix( 0.85, 0.08, uSnowCover );
    float ledgeSnow = smoothstep( snowThresh - 0.14, snowThresh + 0.14, snowFbm )
      * smoothstep( 0.0, 0.18, uSnowCover ) * upMask;
    float sillBand = smoothstep( 0.86, 0.95, floorV ) * archRevSmoothstep( 0.97, 1.0, floorV );
    float corniceSnow = sillBand * ( 1.0 - glassMask ) * smoothstep( 0.35, 0.95, uSnowCover )
      * smoothstep( 0.32, 0.78, snowFbm ) * 0.42;
    float snowMask = clamp( max( ledgeSnow, corniceSnow ), 0.0, 1.0 );
    if ( snowMask > 0.005 ) {
      vec3 snowAlbedo = mix( vec3( 0.82, 0.87, 0.95 ), vec3( 0.88, 0.92, 0.97 ), snowFbm );
      snowAlbedo = mix( snowAlbedo, vec3( 0.86, 0.90, 0.96 ), 0.5 );
      diffuseColor.rgb = mix( diffuseColor.rgb, snowAlbedo, snowMask * 0.92 );
      roughnessFactor = mix( roughnessFactor, 0.58, snowMask );
      metalnessFactor = mix( metalnessFactor, 0.0, snowMask );
      vec3 sNormMix = mix( normal, nonPerturbedNormal, ledgeSnow * 0.72 );
      float sNormLen = length( sNormMix );
      normal = sNormLen > 1e-4 ? ( sNormMix / sNormLen ) : nonPerturbedNormal;
      glassMask *= ( 1.0 - ledgeSnow );
      archGlassMask = glassMask;
      archSnowMask = snowMask;
    }
  }

  // Replace raw emissive with physically-coupled Dual-Layer Glazing (Sky/Sunset Fresnel + 3D Parallax Interior)
  vec3 rawEmissive = totalEmissiveRadiance;
  totalEmissiveRadiance = vec3( 0.0 );

  if ( glassMask > 0.02 ) {
    float viewDist = length( vViewPosition );
    float lodNear = mix( 95.0, 195.0, uQualityTier );
    float lodFar = mix( 185.0, 360.0, uQualityTier );
    float parallaxLod = archRevSmoothstep( lodNear, lodFar, viewDist );

    // Subtle per-pane curtain-wall tilt & architectural glass cushion wave
    vec2 paneId = floor( vMapUv * uRoomGrid );
    vec2 paneUv = fract( vMapUv * uRoomGrid ) - 0.5;
    float pTiltX = ( archHash21( paneId + wSeed * 11.3 ) - 0.5 ) * 0.048;
    float pTiltY = ( archHash21( paneId + wSeed * 23.7 + vec2( 5.1, 2.3 ) ) - 0.5 ) * 0.036;

    float wNLen = length( vArchWorldNormal );
    vec3 wN = wNLen > 1e-4 ? ( vArchWorldNormal / wNLen ) : vec3( 0.0, 0.0, 1.0 );
    vec3 upRef = abs( wN.y ) < 0.92 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
    vec3 wRightRaw = cross( upRef, wN );
    float wRLen = length( wRightRaw );
    vec3 wRight = wRLen > 1e-4 ? ( wRightRaw / wRLen ) : vec3( 1.0, 0.0, 0.0 );
    vec3 wUp = cross( wN, wRight );
    vec3 glassNMix = wN + wRight * ( pTiltX + paneUv.x * 0.028 ) + wUp * ( pTiltY + paneUv.y * 0.022 );
    float glassNLen = length( glassNMix );
    vec3 glassWorldN = glassNLen > 1e-4 ? ( glassNMix / glassNLen ) : wN;

    vec3 toCamW = uCameraPos - vArchWorldPos;
    float toCamWLen = length( toCamW );
    vec3 Vw = toCamWLen > 1e-4 ? ( toCamW / toCamWLen ) : vec3( 0.0, 0.0, 1.0 );
    float ndotvW = clamp( dot( glassWorldN, Vw ), 0.0, 1.0 );
    float oneMinusNdv = max( 0.0, 1.0 - ndotvW );
    float fresnelSq = oneMinusNdv * oneMinusNdv;
    float fresnel5 = fresnelSq * fresnelSq * oneMinusNdv;
    float f0 = mix( 0.05, 0.24, clamp( uGlassReflectStrength * 0.78, 0.0, 1.0 ) );
    float glassFresnel = f0 + ( 1.0 - f0 ) * fresnel5;

    // Analytical Sky/Horizon/Sunset Fresnel reflection mirror on low-iron architectural glass
    vec3 Rw = reflect( -Vw, glassWorldN );
    float skyGrad = sqrt( max( 0.0, clamp( Rw.y, 0.0, 1.0 ) ) );
    vec3 zenithTint = uSkyAmbientColor * mix( vec3( 0.36, 0.56, 0.96 ), vec3( 0.20, 0.30, 0.60 ), uNightEmissive );
    vec3 horizonTint = uSkyHorizonColor * mix( 0.98, 0.44, uNightEmissive );
    vec3 skyRefl = mix( horizonTint, zenithTint, skyGrad );

    // Warm sunset / Manhattanhenge golden horizon band in reflections (100% NaN-safe)
    float daySunWeight = archRevSmoothstep( 0.38, 0.85, uNightEmissive );
    vec2 rwXZ = Rw.xz;
    float rwXZLen = length( rwXZ );
    vec2 sunXZ = uSunDir.xz;
    float sunXZLen = length( sunXZ );
    float horizAlign = ( rwXZLen > 1e-4 && sunXZLen > 1e-4 )
      ? max( 0.0, dot( rwXZ / max( rwXZLen, 1e-4 ), sunXZ / max( sunXZLen, 1e-4 ) ) )
      : 0.0;
    float horizonGlow = archRevSmoothstep( 0.0, 0.35, abs( Rw.y - 0.06 ) ) * horizAlign;
    skyRefl += uSunColor * ( horizonGlow * 0.42 * daySunWeight );

    // Synchronized reflected Atlantic clouds on PC tier (skipped on Quest 3S fast tier for mobile GPU speed!)
    if ( uQualityTier > 0.5 && Rw.y > 0.01 && uCloudCoverage > 0.02 ) {
      vec2 cloudUv = Rw.xz / ( Rw.y + 0.24 ) * 0.85 - uCloudWindOffset * 0.45;
      float cThresh = mix( 0.74, 0.26, clamp( uCloudCoverage, 0.0, 1.0 ) );
      float cMask = smoothstep( cThresh - 0.14, cThresh + 0.18, archFbm2( cloudUv ) ) * smoothstep( 0.01, 0.22, Rw.y );
      vec3 cloudRefl = mix( uSunColor * 0.95, uSkyHorizonColor * 1.14, 0.45 ) * ( 1.0 - uNightEmissive * 0.74 );
      skyRefl = mix( skyRefl, cloudRefl, cMask * 0.42 );
    }

    // Downward reflection reflects shaded Manhattan urban canyon silhouette
    float downMask = archRevSmoothstep( -0.25, 0.06, Rw.y );
    vec3 urbanBounce = mix(
      uSkyHorizonColor * vec3( 0.20, 0.23, 0.28 ),
      vec3( 0.11, 0.09, 0.08 ) + vec3( 0.11, 0.06, 0.03 ) * uNightEmissive,
      0.55
    );
    skyRefl = mix( skyRefl, urbanBounce, downMask );

    // Direct solar mirror glare (modulated by drifting cloud shadows) + subtle moonlight glint at night (NaN-free!)
    float rDotSun = max( dot( Rw, uSunDir ), 0.0 );
    float sunBroad = 0.0;
    float sunSharp = 0.0;
    float moonGlint = 0.0;
    if ( rDotSun > 1e-3 ) {
      float r2 = rDotSun * rDotSun;
      float r4 = r2 * r2;
      float r8 = r4 * r4;
      float r16 = r8 * r8;
      float r32 = r16 * r16;
      sunBroad = r8 * rDotSun * 0.34;
      sunSharp = r32 * r16 * r4 * 0.92;
      moonGlint = r32 * r4 * 0.15 * uNightEmissive;
    }
    vec3 sunGlare = uSunColor * ( ( sunBroad + sunSharp ) * daySunWeight * archCloudSunMul + moonGlint );

    // Upper towers mirror open blazing sky; deep street canyons attenuate overhead sky glare organically
    float canyonGlassRefl = mix( 0.62, 1.0, archCanyonT );
    float reflDayScale = mix( 0.80, 0.22, smoothstep( 0.15, 0.85, uNightEmissive ) );
    vec3 glassGlare = ( skyRefl * reflDayScale + sunGlare * 0.62 ) * glassFresnel * uGlassReflectStrength * canyonGlassRefl;

    // Dynamic electric-blue-white storm lightning flash reflection blazing across glass skyscrapers!
    if ( uLightningFlash > 0.01 ) {
      float lDirLen = length( uLightningDir );
      vec3 safeLDir = lDirLen > 1e-5 ? ( uLightningDir / lDirLen ) : vec3( 0.0, 0.7071, 0.7071 );
      float rDotL = max( dot( Rw, safeLDir ), 0.0 );
      float l2 = rDotL * rDotL;
      float l4 = l2 * l2;
      float l16 = l4 * l4 * l4 * l4;
      float boltRefl = 0.28 + 0.50 * smoothstep( -0.08, 0.65, Rw.y ) + 1.45 * l4 + 1.65 * l16;
      glassGlare += vec3( 0.75, 0.88, 1.0 ) * ( uLightningFlash * boltRefl * ( 0.35 + 0.65 * glassFresnel ) * uGlassReflectStrength * canyonGlassRefl );
    }

    // Style 5 (Times Square dark Midtown towers): smooth lower-canyon ambient Broadway neon reflection
    if ( abs( uStyleId - 5.0 ) < 0.25 && uNightEmissive > 0.08 ) {
      float canyonFade = exp( -max( vArchWorldPos.y - 6.0, 0.0 ) / 40.0 );
      float sideHue = archHash21( wSeed * 2.71 );
      vec3 broadwayBounce = mix(
        vec3( 0.94, 0.30, 0.56 ),
        mix( vec3( 0.20, 0.74, 1.0 ), vec3( 1.0, 0.68, 0.26 ), step( 0.5, sideHue ) ),
        0.5 + 0.5 * sin( vArchWorldPos.x * 0.035 + vArchWorldPos.z * 0.035 + uTime * 0.35 )
      );
      glassGlare += broadwayBounce * ( 0.105 * canyonFade * uNightEmissive * ( 0.35 + 0.65 * glassFresnel ) );
    }

    vec3 interiorCol = archTraceParallaxRoom(
      vMapUv,
      uRoomGrid,
      uRoomDepth,
      uRoomAspect,
      uStyleId,
      uOccupancy,
      uParallaxStrength,
      parallaxLod,
      vArchWorldPos.y,
      wSeed,
      tbn,
      nonPerturbedNormal,
      vViewPosition,
      rawEmissive
    );

    diffuseColor.rgb *= mix( 1.0, uGlassReflectDarken, glassMask );
    float transmit = ( 1.0 - glassFresnel * 0.76 ) * glassMask;
    totalEmissiveRadiance = interiorCol * transmit * uEmissiveBoost + glassGlare * glassMask;
  }
}
#endif
`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
{
  // Apply World-Space Manhattan Street-Canyon AO, Cool Blue Sky-Shadow Bounce, Moving Cloud Shadows & Upper-Tower Sunlight!
  // Harmonizes smoothly with baked vertex height-AO in vColor (tileGeometryBuilder.ts) so street canyons
  // stay rich (~0.48 -> 1.0) with zero double-darkening crush!
  float bakedVColLuma = 1.0;
  #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
    bakedVColLuma = clamp( dot( vColor.rgb, vec3( 0.299, 0.587, 0.114 ) ), 0.35, 1.2 );
  #endif
  float hasBakedAO = archRevSmoothstep( 0.84, 0.98, bakedVColLuma );
  float residualCanyonAO = clamp( archCanyonAO / max( bakedVColLuma, 0.48 ), 0.72, 1.0 );
  float effectiveCanyonAO = mix( archCanyonAO, residualCanyonAO, hasBakedAO );
  float totalAO = effectiveCanyonAO * archCorniceAO;
  float daySunVis = archRevSmoothstep( 0.42, 0.88, uNightEmissive );

  // Lower 0..28m street canyons darken organically (0.48 -> 1.0) with cool blue sky-shadow bounce
  // Ambient sky bounce stays un-darkened by overhead cloud shadows for natural cool blue shadows!
  vec3 canyonBounceTint = mix( vec3( 0.78, 0.90, 1.14 ), vec3( 1.0 ), archCanyonT );
  reflectedLight.indirectDiffuse *= totalAO * canyonBounceTint;

  // Direct light attenuates gently in deep canyons + drifts organically under overhead Atlantic cloud shadows
  // while upper skyscraper floors open up into blazing golden sunlight
  float directCanyon = mix( mix( 0.66, 0.86, hasBakedAO ), 1.0, archCanyonT ) * mix( 0.86, 1.0, archCorniceAO );
  vec3 upperSunLift = mix( vec3( 1.0 ), max( uSunColor, vec3( 0.86 ) ) * 1.14, archUpperSun * 0.32 * daySunVis );
  reflectedLight.directDiffuse *= directCanyon * mix( 1.0, 1.16, archUpperSun * daySunVis ) * upperSunLift * archCloudSunMul;
  reflectedLight.directSpecular *= mix( 1.0, archCloudSunMul, 0.85 );

  // Specular occlusion keeps deep canyon masonry grounded while glass facades still gleam
  float specOcc = mix( mix( 0.52, 1.0, archCanyonT ) * archCorniceAO, mix( 0.78, 1.0, archCanyonT ), archGlassMask );
  reflectedLight.indirectSpecular *= specOcc;

  // Subtle winter snow crystal sparkle on horizontal building ledges & setbacks
  if ( archSnowMask > 0.12 ) {
    reflectedLight.indirectSpecular += archSnowCrystalGlint( vArchWorldPos, vArchWorldNormal, archSnowMask, archCloudSunMul );
  }

  // Directional sheet-lightning flash bounce on masonry & stone facades during thunderstorms
  if ( uLightningFlash > 0.01 ) {
    float lLenB = length( uLightningDir );
    vec3 safeLDirB = lLenB > 1e-5 ? ( uLightningDir / lLenB ) : vec3( 0.0, 0.7071, 0.7071 );
    float wNBlen = length( vArchWorldNormal );
    vec3 wNB = wNBlen > 1e-4 ? ( vArchWorldNormal / wNBlen ) : vec3( 0.0, 1.0, 0.0 );
    float nDotL = clamp( dot( wNB, safeLDirB ) * 0.65 + 0.35, 0.15, 1.0 );
    reflectedLight.directDiffuse += diffuseColor.rgb * ( 1.0 - metalnessFactor ) * vec3( 0.75, 0.88, 1.0 ) * ( uLightningFlash * 0.38 * nDotL * totalAO );
  }
}
`
      )
      .replace('#include <fog_fragment>', ARCH_GLSL_HEIGHT_FOG_FRAGMENT);
  };
}

/**
 * PS5 Photorealistic Wet-Puddle, Winter Snow & Cloud-Shadow Horizontal Surface Shader (roadAsphalt, sidewalk, roof, parkPlaza)
 * Features:
 *  - Organic 3-octave domain-warped FBM standing water puddles + tire-rut trough pooling on roads
 *  - Sharp roughness drop from 0.86 damp aggregate down to 0.03 mirror water inside puddles
 *  - Crisp analytical Sky / Golden-Hour Sun / Midtown Neon / Lightning Flash Fresnel reflections inside puddles (PC + Quest 3S!)
 *  - Active rain-driven concentric raindrop micro-ripples across puddles + real-time moving Atlantic cloud shadows
 *  - Winter snow accumulation with plowed Manhattan tire-rut channels, snowy curb banks, micro-crystal sparkle & street-canyon height-fog
 */
function attachWetGroundShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms,
  cfg: WetGroundShaderConfig
): void {
  const localUniforms = {
    uPuddleStrength: { value: cfg.puddleStrength },
    uPuddleScale: { value: cfg.puddleScale },
    uWetDarken: { value: cfg.wetDarken },
    uMinWetRoughness: { value: cfg.minWetRoughness },
    uPuddleRoughness: { value: cfg.puddleRoughness },
    uMacroVariation: { value: cfg.macroVariation },
    uRippleStrength: { value: cfg.rippleStrength },
    uBasePuddleFloor: { value: cfg.basePuddleFloor },
    uPuddleFresnelBoost: { value: cfg.puddleFresnelBoost },
    uIsRoadSurface: { value: cfg.isRoadSurface },
  };

  material.customProgramCacheKey = () => 'arch-ground-wet-v4';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.uniforms.uPuddleStrength = localUniforms.uPuddleStrength;
    shader.uniforms.uPuddleScale = localUniforms.uPuddleScale;
    shader.uniforms.uWetDarken = localUniforms.uWetDarken;
    shader.uniforms.uMinWetRoughness = localUniforms.uMinWetRoughness;
    shader.uniforms.uPuddleRoughness = localUniforms.uPuddleRoughness;
    shader.uniforms.uMacroVariation = localUniforms.uMacroVariation;
    shader.uniforms.uRippleStrength = localUniforms.uRippleStrength;
    shader.uniforms.uBasePuddleFloor = localUniforms.uBasePuddleFloor;
    shader.uniforms.uPuddleFresnelBoost = localUniforms.uPuddleFresnelBoost;
    shader.uniforms.uIsRoadSurface = localUniforms.uIsRoadSurface;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WORLD_POS_VERT_DECL)
      .replace('#include <color_vertex>', SAFE_COLOR_VERT_BODY)
      .replace('#include <worldpos_vertex>', WORLD_POS_VERT_BODY);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${ARCH_GLSL_SURFACE_HELPERS}
uniform float uPuddleStrength;
uniform float uPuddleScale;
uniform float uWetDarken;
uniform float uMinWetRoughness;
uniform float uPuddleRoughness;
uniform float uMacroVariation;
uniform float uRippleStrength;
uniform float uBasePuddleFloor;
uniform float uPuddleFresnelBoost;
uniform float uIsRoadSurface;
`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float archPuddleMask = 0.0;
float archWetDrive = 0.0;
float archCloudSunMul = 1.0;
float archSnowMask = 0.0;
if ( uCloudShadowStrength > 0.005 && uCloudCoverage > 0.005 ) {
  archCloudSunMul = sampleWorldCloudShadow(
    vArchWorldPos.xz,
    uSunDir,
    uCloudWindOffset,
    uCloudCoverage,
    uCloudDensity,
    uCloudShadowStrength
  );
}
{
  // World-space macro variation eliminates visible tiling along long Manhattan avenues & roofs
  float macro = archFbm2( vArchWorldPos.xz * 0.030 );
  float macroFine = archNoise2D( vArchWorldPos.xz * 0.14 + vec2( 13.7, -9.2 ) );
  diffuseColor.rgb *= mix( 1.0 - uMacroVariation, 1.0 + uMacroVariation, macro * 0.75 + macroFine * 0.25 );

  float upMask = smoothstep( 0.52, 0.88, vArchWorldNormal.y );

  // Road cross-section lane/rut/curb geometry (shared by standing rainwater puddles & plowed winter snow!)
  float rutBias = 0.0;
  float roadTireTrack = 0.0;
  float roadCurbBank = 0.0;
  float roadCenterRidge = 0.0;
  #ifdef USE_MAP
  if ( uIsRoadSurface > 0.5 ) {
    float uRoad = fract( vMapUv.x );
    float rutA = archRevSmoothstep( 0.0, 0.09, abs( uRoad - 0.19 ) ) + archRevSmoothstep( 0.0, 0.09, abs( uRoad - 0.37 ) );
    float rutB = archRevSmoothstep( 0.0, 0.09, abs( uRoad - 0.63 ) ) + archRevSmoothstep( 0.0, 0.09, abs( uRoad - 0.81 ) );
    rutBias = min( 1.0, rutA + rutB ) * 0.10;
    roadTireTrack = clamp(
      archRevSmoothstep( 0.02, 0.105, abs( uRoad - 0.19 ) ) +
      archRevSmoothstep( 0.02, 0.105, abs( uRoad - 0.37 ) ) +
      archRevSmoothstep( 0.02, 0.105, abs( uRoad - 0.63 ) ) +
      archRevSmoothstep( 0.02, 0.105, abs( uRoad - 0.81 ) ),
      0.0, 1.0
    );
    float curbDist = min( uRoad, 1.0 - uRoad );
    roadCurbBank = archRevSmoothstep( 0.04, 0.18, curbDist );
    roadCenterRidge = archRevSmoothstep( 0.012, 0.075, abs( uRoad - 0.50 ) ) * 0.55;
  }
  #endif

  // Active rain immediately drives concentric puddle ripples and sweeping wet mirrors!
  float rainRippleDrive = max( uRainIntensity, smoothstep( 0.45, 0.90, uWetness ) * 0.65 );
  float wetDrive = max( uWetness, max( uRainIntensity * 0.85, uBasePuddleFloor * 0.30 ) );
  if ( uSnowCover > 0.05 && uIsRoadSurface > 0.5 ) {
    wetDrive = max( wetDrive, uSnowCover * 0.55 * roadTireTrack );
  }
  archWetDrive = wetDrive;

  if ( wetDrive > 0.005 ) {
    // Organic multi-scale domain-warped FBM puddle mask
    float pNoise = archPuddleFbm( vArchWorldPos.xz * uPuddleScale );
    float pField = pNoise + rutBias;

    // Razor-crisp puddle shoreline + surrounding damp porous capillary halo
    float puddleThresh = 0.71 - wetDrive * 0.36;
    float puddle = smoothstep( puddleThresh, puddleThresh + 0.065, pField );
    float puddleHalo = smoothstep( puddleThresh - 0.09, puddleThresh + 0.01, pField );
    float activeAmt = smoothstep( 0.04, 0.38, wetDrive ) * uPuddleStrength * upMask;
    puddle *= activeAmt;
    puddleHalo *= activeAmt;
    archPuddleMask = puddle;

    // Porous wet absorption darkens damp asphalt rings & standing water realistically
    float surfaceWet = max( uWetness, uRainIntensity * 0.80 );
    float generalWet = surfaceWet * ( 0.62 + 0.38 * macro );
    float dampZone = max( generalWet, puddleHalo * 0.85 );
    if ( uSnowCover > 0.05 && uIsRoadSurface > 0.5 ) {
      dampZone = max( dampZone, uSnowCover * 0.72 * roadTireTrack );
    }
    float darkenAmt = clamp( dampZone * uWetDarken * ( 0.68 + 0.32 * puddle ), 0.0, 0.64 );
    diffuseColor.rgb *= ( 1.0 - darkenAmt );

    // Damp asphalt stays tactile rough (~0.62..0.86 outside puddles), dropping sharply to 0.03 mirror inside puddles!
    float dampRough = mix( roughnessFactor, max( uMinWetRoughness, roughnessFactor * mix( 0.88, 0.44, surfaceWet ) ), dampZone );
    roughnessFactor = mix( dampRough, uPuddleRoughness, puddle );

    // Standing water flattens rough aggregate normals into razor-flat mirror pools (guarded normalize)
    vec3 pNormMix = mix( normal, nonPerturbedNormal, puddle * 0.94 );
    float pNormLen = length( pNormMix );
    normal = pNormLen > 1e-4 ? ( pNormMix / pNormLen ) : nonPerturbedNormal;

    // Animated concentric raindrop micro-ripples driven by active rainfall & high wetness (PC 2-layer / Quest 3S fast near 1-layer)
    #if defined( USE_NORMALMAP_TANGENTSPACE )
    if ( puddle > 0.08 && rainRippleDrive > 0.02 && uRippleStrength > 0.01 ) {
      float viewDist = length( vViewPosition );
      float ripNear = mix( 8.0, 16.0, uQualityTier );
      float ripFar = mix( 32.0, 68.0, uQualityTier );
      float ripLod = archRevSmoothstep( ripNear, ripFar, viewDist ) * rainRippleDrive;
      if ( ripLod > 0.01 ) {
        float ripSpeed = 1.25 + 0.65 * clamp( uRainIntensity, 0.0, 1.0 );
        vec2 rp1 = vArchWorldPos.xz * 1.45;
        vec2 cell1 = floor( rp1 );
        vec2 f1 = fract( rp1 ) - 0.5;
        float tSeed1 = archHash21( cell1 );
        float cycle1 = fract( uTime * ripSpeed + tSeed1 );
        float dist1 = length( f1 );
        float ring1 = sin( ( dist1 - cycle1 * 0.48 ) * 48.0 ) * exp( -dist1 * 7.0 ) * ( 1.0 - cycle1 );
        vec2 grad = ( dist1 > 0.005 ? f1 / max( dist1, 0.005 ) : vec2( 0.0 ) ) * ring1;

        if ( uQualityTier > 0.5 ) {
          vec2 rp2 = vArchWorldPos.xz * 1.92 + vec2( 3.7, 5.1 );
          vec2 cell2 = floor( rp2 );
          vec2 f2 = fract( rp2 ) - 0.5;
          float tSeed2 = archHash21( cell2 + vec2( 19.1, 7.3 ) );
          float cycle2 = fract( uTime * ( ripSpeed * 1.18 ) + tSeed2 );
          float dist2 = length( f2 );
          float ring2 = sin( ( dist2 - cycle2 * 0.46 ) * 52.0 ) * exp( -dist2 * 7.5 ) * ( 1.0 - cycle2 );
          grad += ( dist2 > 0.005 ? f2 / max( dist2, 0.005 ) : vec2( 0.0 ) ) * ring2 * 0.72;
        }

        grad *= puddle * ripLod * uRippleStrength * ( 1.0 + 0.35 * clamp( uRainIntensity, 0.0, 1.0 ) );
        vec3 ripNorm = normal + tbn[0] * grad.x + tbn[1] * grad.y;
        float ripNormLen = length( ripNorm );
        normal = ripNormLen > 1e-4 ? ( ripNorm / ripNormLen ) : normal;
      }
    }
    #endif
  }

  // Winter snow dusting & accumulation (plowed dark wet tire channels on roads; organic drifts on roofs, sidewalks & plazas)
  if ( uSnowCover > 0.005 ) {
    float snowMacro = archFbm2( vArchWorldPos.xz * 0.045 + vec2( 7.3, -14.2 ) );
    float snowDetail = archNoise2D( vArchWorldPos.xz * 0.22 + vec2( -19.4, 28.1 ) );
    float snowField = snowMacro * 0.70 + snowDetail * 0.30;
    float snowMask = 0.0;

    if ( uIsRoadSurface > 0.5 ) {
      float curbAndMedian = clamp( roadCurbBank * 0.92 + roadCenterRidge, 0.0, 1.0 );
      float plowedTrackClear = roadTireTrack * ( 0.86 - 0.24 * uSnowCover );
      float roadSnowSignal = snowField + curbAndMedian * 0.38 - plowedTrackClear * 0.58;
      float roadThresh = mix( 0.88, 0.24, uSnowCover );
      snowMask = smoothstep( roadThresh - 0.14, roadThresh + 0.14, roadSnowSignal )
        * smoothstep( 0.0, 0.18, uSnowCover ) * upMask;
    } else {
      float snowThresh = mix( 0.86, 0.06, uSnowCover );
      snowMask = smoothstep( snowThresh - 0.14, snowThresh + 0.14, snowField )
        * smoothstep( 0.0, 0.18, uSnowCover ) * upMask;
    }

    if ( snowMask > 0.005 ) {
      vec3 snowAlbedo = mix( vec3( 0.80, 0.86, 0.94 ), vec3( 0.89, 0.92, 0.97 ), smoothstep( 0.25, 0.80, snowMacro ) );
      snowAlbedo = mix( snowAlbedo, vec3( 0.86, 0.90, 0.96 ), 0.5 );
      diffuseColor.rgb = mix( diffuseColor.rgb, snowAlbedo, snowMask * 0.94 );
      roughnessFactor = mix( roughnessFactor, 0.58, snowMask );
      metalnessFactor = mix( metalnessFactor, 0.0, snowMask );
      vec3 sNormMix = mix( normal, nonPerturbedNormal, snowMask * 0.72 );
      float sNormLen = length( sNormMix );
      normal = sNormLen > 1e-4 ? ( sNormMix / sNormLen ) : nonPerturbedNormal;
      archPuddleMask *= ( 1.0 - snowMask * 0.92 );
      archSnowMask = snowMask;
    }
  }
}
`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
{
  // Real-time moving volumetric Atlantic cloud shadows sweeping across roads, sidewalks, rooftops & plazas
  reflectedLight.directDiffuse *= archCloudSunMul;
  reflectedLight.directSpecular *= mix( 1.0, archCloudSunMul, 0.85 );

  if ( archPuddleMask > 0.01 && uPuddleFresnelBoost > 0.01 ) {
    // Analytical Sky / Golden-Hour Sun / Midtown Neon / Storm Lightning Fresnel mirror reflection inside asphalt puddles!
    vec3 toCamP = uCameraPos - vArchWorldPos;
    float toCamPLen = length( toCamP );
    vec3 Vp = toCamPLen > 1e-4 ? ( toCamP / toCamPLen ) : vec3( 0.0, 1.0, 0.0 );
    float flatNLen = length( vArchWorldNormal );
    vec3 flatN = flatNLen > 1e-4 ? ( vArchWorldNormal / flatNLen ) : vec3( 0.0, 1.0, 0.0 );
    float ndvP = clamp( dot( flatN, Vp ), 0.0, 1.0 );
    float omNdv = max( 0.0, 1.0 - ndvP );
    float om2 = omNdv * omNdv;
    float puddleF = 0.03 + 0.97 * ( om2 * om2 * omNdv );

    vec3 Rp = reflect( -Vp, flatN );
    float skyH = sqrt( max( 0.0, clamp( Rp.y, 0.0, 1.0 ) ) );
    vec3 pSkyZenith = uSkyAmbientColor * mix( vec3( 0.36, 0.56, 0.96 ), vec3( 0.16, 0.26, 0.54 ), uNightEmissive );
    vec3 pSkyHorizon = uSkyHorizonColor * mix( 0.98, 0.38, uNightEmissive );
    vec3 puddleRefl = mix( pSkyHorizon, pSkyZenith, skyH );

    // Crisp direct solar / golden-hour specular ribbon across wet street mirrors (modulated by moving cloud shadows)
    float daySunW = archRevSmoothstep( 0.38, 0.85, uNightEmissive );
    float rSunP = max( dot( Rp, uSunDir ), 0.0 );
    float pSunSpec = 0.0;
    if ( rSunP > 1e-3 ) {
      float s2 = rSunP * rSunP;
      float s4 = s2 * s2;
      float s8 = s4 * s4;
      float s16 = s8 * s8;
      float s32 = s16 * s16;
      pSunSpec = ( s8 * 0.28 + s32 * s16 * 1.15 ) * daySunW * archCloudSunMul;
    }
    puddleRefl += uSunColor * pSunSpec;

    // Electric-blue-white storm lightning flash reflection blazing across wet Manhattan puddles!
    if ( uLightningFlash > 0.01 ) {
      float lDirLenP = length( uLightningDir );
      vec3 safeLDirP = lDirLenP > 1e-5 ? ( uLightningDir / lDirLenP ) : vec3( 0.0, 0.7071, 0.7071 );
      float rDotLP = max( dot( Rp, safeLDirP ), 0.0 );
      float lp2 = rDotLP * rDotLP;
      float lp4 = lp2 * lp2;
      float lp16 = lp4 * lp4 * lp4 * lp4;
      float puddleBolt = 0.38 + 1.35 * lp4 + 1.90 * lp16;
      puddleRefl += vec3( 0.75, 0.88, 1.0 ) * ( uLightningFlash * puddleBolt );
    }

    // Manhattan streetlamp amber + Midtown cyan/magenta neon reflections shimmering in night/dusk puddles!
    if ( uNightEmissive > 0.08 ) {
      float nBand1 = archNoise2D( vArchWorldPos.xz * 0.075 + vec2( Rp.x * 1.2, Rp.z * 1.2 ) );
      float nBand2 = archNoise2D( vArchWorldPos.xz * 0.13 + vec2( 17.4, -11.8 ) );
      vec3 lampGold = vec3( 1.0, 0.68, 0.30 ) * smoothstep( 0.42, 0.86, nBand1 );
      vec3 neonAccent = mix( vec3( 0.20, 0.74, 1.0 ), vec3( 0.96, 0.28, 0.58 ), step( 0.52, nBand2 ) );
      float neonMask = smoothstep( 0.54, 0.88, nBand2 ) * ( uIsRoadSurface > 0.5 ? 1.0 : 0.45 );
      puddleRefl += ( lampGold * 0.42 + neonAccent * ( 0.36 * neonMask ) ) * uNightEmissive;
    }

    // Distance fade prevents grazing far-horizon aliasing while keeping near/mid streets razor-crisp
    float pDist = length( vViewPosition );
    float distAtten = archRevSmoothstep( 120.0, 420.0, pDist );
    reflectedLight.indirectSpecular += puddleRefl * ( archPuddleMask * puddleF * uPuddleFresnelBoost * ( 0.35 + 0.65 * distAtten ) );
  }

  // Subtle snow micro-crystal sparkle on winter rooftops, sidewalks, plazas & snowy curbs
  if ( archSnowMask > 0.12 ) {
    reflectedLight.indirectSpecular += archSnowCrystalGlint( vArchWorldPos, vArchWorldNormal, archSnowMask, archCloudSunMul );
  }

  // Subtle overhead storm lightning flash diffuse bounce on damp surfaces
  if ( uLightningFlash > 0.01 ) {
    reflectedLight.directDiffuse += diffuseColor.rgb * ( 1.0 - metalnessFactor ) * vec3( 0.75, 0.88, 1.0 ) * ( uLightningFlash * 0.30 );
  }
}
`
      )
      .replace('#include <fog_fragment>', ARCH_GLSL_HEIGHT_FOG_FRAGMENT);
  };
}

/**
 * Natural Photographic Central Park Meadow Biome, Moving Cloud Shadows, Winter Snow & Dew Shader (parkGrass)
 */
function attachParkGrassShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms
): void {
  material.customProgramCacheKey = () => 'arch-grass-v4';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WORLD_POS_VERT_DECL)
      .replace('#include <color_vertex>', SAFE_COLOR_VERT_BODY)
      .replace('#include <worldpos_vertex>', WORLD_POS_VERT_BODY);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${ARCH_GLSL_SURFACE_HELPERS}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float archCloudSunMul = 1.0;
float archSnowMask = 0.0;
if ( uCloudShadowStrength > 0.005 && uCloudCoverage > 0.005 ) {
  archCloudSunMul = sampleWorldCloudShadow(
    vArchWorldPos.xz,
    uSunDir,
    uCloudWindOffset,
    uCloudCoverage,
    uCloudDensity,
    uCloudShadowStrength
  );
}
{
  // Multi-scale photographic Central Park meadow biome (muted natural olive-emerald, dry clover/soil & canopy shade!)
  float broad = smoothstep( 0.22, 0.80, archFbm2( vArchWorldPos.xz * 0.0078 ) );
  float patchN = smoothstep( 0.20, 0.80, archFbm2( vArchWorldPos.xz * 0.027 + vec2( 37.4, -19.2 ) ) );
  float dryNoise = archFbm2( vArchWorldPos.xz * 0.055 + vec2( -61.3, 14.8 ) );
  float dryPatch = smoothstep( 0.58, 0.86, dryNoise ) * ( 0.38 + 0.62 * broad );
  float dapple = archNoise2D( vArchWorldPos.xz * 0.11 + vec2( -11.7, 43.2 ) );
  float canopyShade = smoothstep( 0.32, 0.74, archFbm2( vArchWorldPos.xz * 0.042 + vec2( 22.1, 51.3 ) ) );

  // Desaturated photographic Central Park palette — ZERO neon plastic green!
  vec3 deepWoodland = vec3( 0.64, 0.72, 0.56 );
  vec3 naturalMeadow = vec3( 0.82, 0.86, 0.68 );
  vec3 sunOlive = vec3( 0.96, 0.90, 0.68 );
  vec3 dryCloverSoil = vec3( 1.00, 0.88, 0.66 );

  vec3 meadowTint = mix( deepWoodland, naturalMeadow, patchN );
  meadowTint = mix( meadowTint, sunOlive, broad * 0.54 );
  meadowTint = mix( meadowTint, dryCloverSoil, dryPatch * 0.44 );
  meadowTint *= mix( 0.76, 1.06, canopyShade * 0.65 + dapple * 0.35 );

  diffuseColor.rgb *= meadowTint;
  roughnessFactor = clamp( roughnessFactor + dryPatch * 0.06 - ( 1.0 - patchN ) * 0.03, 0.84, 0.98 );

  if ( uWetness > 0.005 ) {
    diffuseColor.rgb *= mix( 1.0, 0.74, uWetness );
    roughnessFactor = mix( roughnessFactor, 0.58, uWetness );
  }

  // Winter snow drifts & frosty meadow cover across Central Park Great Lawn & Sheep Meadow
  if ( uSnowCover > 0.005 ) {
    float upMask = smoothstep( 0.52, 0.88, vArchWorldNormal.y );
    float snowDrift = archFbm2( vArchWorldPos.xz * 0.032 + vec2( 11.4, -23.7 ) );
    float snowPatch = archNoise2D( vArchWorldPos.xz * 0.16 + vec2( -8.2, 19.5 ) );
    float snowField = snowDrift * 0.72 + snowPatch * 0.28;
    float snowThresh = mix( 0.84, 0.04, uSnowCover );
    float snowMask = smoothstep( snowThresh - 0.15, snowThresh + 0.15, snowField )
      * smoothstep( 0.0, 0.16, uSnowCover ) * upMask;

    float frostMask = smoothstep( 0.02, 0.35, uSnowCover ) * ( 1.0 - snowMask ) * upMask;
    diffuseColor.rgb = mix(
      diffuseColor.rgb,
      diffuseColor.rgb * vec3( 0.82, 0.88, 0.96 ) + vec3( 0.06, 0.08, 0.10 ),
      frostMask * 0.45
    );

    if ( snowMask > 0.005 ) {
      vec3 snowAlbedo = mix( vec3( 0.81, 0.86, 0.94 ), vec3( 0.88, 0.92, 0.97 ), smoothstep( 0.25, 0.78, snowDrift ) );
      snowAlbedo = mix( snowAlbedo, vec3( 0.86, 0.90, 0.96 ), 0.5 );
      diffuseColor.rgb = mix( diffuseColor.rgb, snowAlbedo, snowMask * 0.96 );
      roughnessFactor = mix( roughnessFactor, 0.58, snowMask );
      metalnessFactor = mix( metalnessFactor, 0.0, snowMask );
      vec3 sNormMix = mix( normal, nonPerturbedNormal, snowMask * 0.75 );
      float sNormLen = length( sNormMix );
      normal = sNormLen > 1e-4 ? ( sNormMix / sNormLen ) : nonPerturbedNormal;
      archSnowMask = snowMask;
    }
  }
}
`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
{
  // Moving Atlantic volumetric cloud shadows sweeping organically across Central Park meadows
  reflectedLight.directDiffuse *= archCloudSunMul;
  reflectedLight.directSpecular *= mix( 1.0, archCloudSunMul, 0.85 );

  if ( archSnowMask > 0.12 ) {
    reflectedLight.indirectSpecular += archSnowCrystalGlint( vArchWorldPos, vArchWorldNormal, archSnowMask, archCloudSunMul );
  }

  if ( uLightningFlash > 0.01 ) {
    reflectedLight.directDiffuse += diffuseColor.rgb * vec3( 0.75, 0.88, 1.0 ) * ( uLightningFlash * 0.28 );
  }
}
`
      )
      .replace('#include <fog_fragment>', ARCH_GLSL_HEIGHT_FOG_FRAGMENT);
  };
}

/**
 * Architectural Spire Brushed Metal Wetness, Cloud Shadow, Snow & Storm Lightning Shader (spireMetal)
 */
function attachSpireMetalShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms
): void {
  material.vertexColors = true;
  (material as MaterialWithDefaultAttrs).defaultAttributeValues = { color: [1, 1, 1] };
  material.customProgramCacheKey = () => 'arch-metal-wet-v4';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WORLD_POS_VERT_DECL)
      .replace('#include <color_vertex>', SAFE_COLOR_VERT_BODY)
      .replace('#include <worldpos_vertex>', WORLD_POS_VERT_BODY);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${ARCH_GLSL_SURFACE_HELPERS}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float archCloudSunMul = 1.0;
float archSnowMask = 0.0;
if ( uCloudShadowStrength > 0.005 && uCloudCoverage > 0.005 ) {
  archCloudSunMul = sampleWorldCloudShadow(
    vArchWorldPos.xz,
    uSunDir,
    uCloudWindOffset,
    uCloudCoverage,
    uCloudDensity,
    uCloudShadowStrength
  );
}
{
  if ( uWetness > 0.005 ) {
    roughnessFactor = mix( roughnessFactor, max( 0.08, roughnessFactor * 0.52 ), uWetness );
  }

  if ( uSnowCover > 0.005 ) {
    float upMask = smoothstep( 0.52, 0.88, vArchWorldNormal.y );
    float snowFbm = archFbm2( vArchWorldPos.xz * 0.08 + vec2( vArchWorldPos.y * 0.04, 5.2 ) );
    float snowThresh = mix( 0.86, 0.14, uSnowCover );
    float snowMask = smoothstep( snowThresh - 0.14, snowThresh + 0.14, snowFbm )
      * smoothstep( 0.0, 0.18, uSnowCover ) * upMask;
    if ( snowMask > 0.005 ) {
      diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.86, 0.90, 0.96 ), snowMask * 0.92 );
      roughnessFactor = mix( roughnessFactor, 0.58, snowMask );
      metalnessFactor = mix( metalnessFactor, 0.0, snowMask );
      archSnowMask = snowMask;
    }
  }
}
`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
{
  reflectedLight.directDiffuse *= archCloudSunMul;
  reflectedLight.directSpecular *= mix( 1.0, archCloudSunMul, 0.85 );

  if ( archSnowMask > 0.12 ) {
    reflectedLight.indirectSpecular += archSnowCrystalGlint( vArchWorldPos, vArchWorldNormal, archSnowMask, archCloudSunMul );
  }

  // Crisp electric-blue-white storm lightning glint across brushed architectural spires
  if ( uLightningFlash > 0.01 ) {
    vec3 toCamM = uCameraPos - vArchWorldPos;
    float toCamMLen = length( toCamM );
    vec3 Vm = toCamMLen > 1e-4 ? ( toCamM / toCamMLen ) : vec3( 0.0, 0.0, 1.0 );
    float nMLen = length( vArchWorldNormal );
    vec3 Nm = nMLen > 1e-4 ? ( vArchWorldNormal / nMLen ) : vec3( 0.0, 1.0, 0.0 );
    vec3 Rm = reflect( -Vm, Nm );
    float lLenM = length( uLightningDir );
    vec3 safeLDirM = lLenM > 1e-5 ? ( uLightningDir / lLenM ) : vec3( 0.0, 0.7071, 0.7071 );
    float rDotLM = max( dot( Rm, safeLDirM ), 0.0 );
    float lm2 = rDotLM * rDotLM;
    float lm4 = lm2 * lm2;
    float lm16 = lm4 * lm4 * lm4 * lm4;
    reflectedLight.indirectSpecular += vec3( 0.75, 0.88, 1.0 ) * ( uLightningFlash * ( 0.25 + 1.40 * lm4 + 1.80 * lm16 ) * ( 1.0 - archSnowMask * 0.85 ) );
  }
}
`
      )
      .replace('#include <fog_fragment>', ARCH_GLSL_HEIGHT_FOG_FRAGMENT);
  };
}

// ============================================================================
// Public Factory: createArchitectureMaterials()
// ============================================================================

export function createArchitectureMaterials(): ArchitectureMaterialSet {
  const textureRegistry = new Set<THREE.Texture>();

  // Precompute shared seamless 256x256 tileable noise tables (~2ms total)
  const fineNoise = buildSeamlessNoise256(101, 32, 3, 0.55);
  const medNoise = buildSeamlessNoise256(202, 12, 3, 0.55);
  const macroNoise = buildSeamlessNoise256(303, 4, 3, 0.55);

  // Shared GPU uniform objects (O(1) zero-allocation per-frame updates across all 13 materials)
  const sharedUniforms: SharedArchUniforms = {
    uTime: { value: 0 },
    uNightEmissive: { value: 0.25 },
    uWetness: { value: 0.0 },
    uQualityTier: { value: 1.0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.72, 0.52).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.94, 0.84) },
    uSkyHorizonColor: { value: new THREE.Color(0xd49164) },
    uSkyAmbientColor: { value: new THREE.Color(0x736b8e) },
    uCameraPos: { value: new THREE.Vector3() },
    uCloudWindOffset: { value: new THREE.Vector2() },
    uCloudCoverage: { value: 0.48 },
    uCloudDensity: { value: 0.85 },
    uCloudShadowStrength: { value: 0.45 },
    uSnowCover: { value: 0.0 },
    uFogHeightDensity: { value: 0.0 },
    uLightningFlash: { value: 0.0 },
    uLightningDir: { value: new THREE.Vector3(0, 0.7, 0.7).normalize() },
    uRainIntensity: { value: 0.0 },
  };

  // --- Generate all 6 NYC Building Architectural Style Materials (index 0..5) ---

  // 0: PreWarBrickBrownstone (desaturated weathered Hudson brick & brownstone + fire escapes + AC units)
  const preWarMaps = generatePreWarBrickBrownstone(fineNoise, medNoise, macroNoise, textureRegistry);
  const matPreWar = new THREE.MeshStandardMaterial({
    map: preWarMaps.albedo,
    normalMap: preWarMaps.normal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: preWarMaps.orm,
    metalnessMap: preWarMaps.orm,
    emissiveMap: preWarMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 0.95,
    vertexColors: true,
  });
  attachBuildingParallaxShader(matPreWar, sharedUniforms, {
    styleId: 0,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 0.94,
    roomAspect: 1.0,
    parallaxStrength: 1.0,
    occupancy: 0.58,
    emissiveBoost: 1.15,
    glassReflectDarken: 0.28,
    glassReflectStrength: 0.48,
  });

  // 1: ArtDecoLimestone (razor-thin vertical flutes, recessed vertical-ribbed bronze spandrels, zero diamonds!)
  const artDecoMaps = generateArtDecoLimestone(fineNoise, medNoise, textureRegistry);
  const matArtDeco = new THREE.MeshStandardMaterial({
    map: artDecoMaps.albedo,
    normalMap: artDecoMaps.normal,
    normalScale: new THREE.Vector2(1.3, 1.3),
    roughnessMap: artDecoMaps.orm,
    metalnessMap: artDecoMaps.orm,
    emissiveMap: artDecoMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.15,
    vertexColors: true,
  });
  attachBuildingParallaxShader(matArtDeco, sharedUniforms, {
    styleId: 1,
    roomCols: 6,
    roomRows: 4,
    roomDepth: 1.12,
    roomAspect: 0.72,
    parallaxStrength: 1.0,
    occupancy: 0.65,
    emissiveBoost: 1.2,
    glassReflectDarken: 0.28,
    glassReflectStrength: 0.62,
  });

  // 2: MidCenturyCurtain (sleek Park Ave dark bronze & brushed aluminum curtain wall + louver bands)
  const midCenturyMaps = generateMidCenturyCurtain(fineNoise, medNoise, textureRegistry);
  const matMidCentury = new THREE.MeshStandardMaterial({
    map: midCenturyMaps.albedo,
    normalMap: midCenturyMaps.normal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: midCenturyMaps.orm,
    metalnessMap: midCenturyMaps.orm,
    emissiveMap: midCenturyMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.75,
    vertexColors: true,
  });
  attachBuildingParallaxShader(matMidCentury, sharedUniforms, {
    styleId: 2,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 1.26,
    roomAspect: 1.15,
    parallaxStrength: 1.0,
    occupancy: 0.68,
    emissiveBoost: 1.18,
    glassReflectDarken: 0.25,
    glassReflectStrength: 1.05,
  });

  // 3: ModernSupertallGlass (Hudson Yards / One Vanderbilt low-iron glass, roughness 0.06..0.11, envMapIntensity 2.2)
  const modernMaps = generateModernSupertallGlass(fineNoise, medNoise, textureRegistry);
  const matModernGlass = new THREE.MeshStandardMaterial({
    map: modernMaps.albedo,
    normalMap: modernMaps.normal,
    normalScale: new THREE.Vector2(0.88, 0.88),
    roughnessMap: modernMaps.orm,
    metalnessMap: modernMaps.orm,
    emissiveMap: modernMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 2.2,
    vertexColors: true,
  });
  attachBuildingParallaxShader(matModernGlass, sharedUniforms, {
    styleId: 3,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 1.48,
    roomAspect: 1.25,
    parallaxStrength: 1.08,
    occupancy: 0.72,
    emissiveBoost: 1.24,
    glassReflectDarken: 0.22,
    glassReflectStrength: 1.42,
  });

  // 4: CivicGranite (monumental Beaux-Arts ashlar granite with deeply shaded window reveals & rusticated joints)
  const civicMaps = generateCivicGranite(fineNoise, medNoise, textureRegistry);
  const matCivicGranite = new THREE.MeshStandardMaterial({
    map: civicMaps.albedo,
    normalMap: civicMaps.normal,
    normalScale: new THREE.Vector2(1.32, 1.32),
    roughnessMap: civicMaps.orm,
    metalnessMap: civicMaps.orm,
    emissiveMap: civicMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.0,
    vertexColors: true,
  });
  attachBuildingParallaxShader(matCivicGranite, sharedUniforms, {
    styleId: 4,
    roomCols: 4,
    roomRows: 3,
    roomDepth: 1.08,
    roomAspect: 0.85,
    parallaxStrength: 0.65,
    occupancy: 0.62,
    emissiveBoost: 1.16,
    glassReflectDarken: 0.26,
    glassReflectStrength: 0.52,
  });

  // 5: TimesSquareNeon (sleek dark modern Midtown glass & charcoal-steel tower so Jumbotrons pop!)
  const timesSqMaps = generateTimesSquareNeon(fineNoise, medNoise, textureRegistry);
  const matTimesSquare = new THREE.MeshStandardMaterial({
    map: timesSqMaps.albedo,
    normalMap: timesSqMaps.normal,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: timesSqMaps.orm,
    metalnessMap: timesSqMaps.orm,
    emissiveMap: timesSqMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 2.05,
    vertexColors: true,
  });
  attachBuildingParallaxShader(matTimesSquare, sharedUniforms, {
    styleId: 5,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 1.36,
    roomAspect: 1.2,
    parallaxStrength: 1.02,
    occupancy: 0.64,
    emissiveBoost: 1.18,
    glassReflectDarken: 0.16,
    glassReflectStrength: 1.32,
  });

  // --- Support Architectural & Urban Ground Materials ---

  // Ground-floor commercial podium with glowing storefronts & 3D storefront parallax
  const podiumMaps = generatePodium(fineNoise, medNoise, textureRegistry);
  const podium = new THREE.MeshStandardMaterial({
    map: podiumMaps.albedo,
    normalMap: podiumMaps.normal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: podiumMaps.orm,
    metalnessMap: podiumMaps.orm,
    emissiveMap: podiumMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.35,
    vertexColors: true,
  });
  attachBuildingParallaxShader(podium, sharedUniforms, {
    styleId: 6,
    roomCols: 4,
    roomRows: 1,
    roomDepth: 0.88,
    roomAspect: 0.65,
    parallaxStrength: 1.0,
    occupancy: 0.88,
    emissiveBoost: 1.32,
    glassReflectDarken: 0.24,
    glassReflectStrength: 0.58,
  });

  // Rooftop tar & gravel membrane (honors baked rooftop/parapet vertex AO from tileGeometryBuilder.ts)
  const roofMaps = generateRoof(fineNoise, medNoise, macroNoise, textureRegistry);
  const roof = new THREE.MeshStandardMaterial({
    map: roofMaps.albedo,
    normalMap: roofMaps.normal,
    normalScale: new THREE.Vector2(1.08, 1.08),
    roughnessMap: roofMaps.orm,
    metalnessMap: roofMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.0,
    vertexColors: true,
  });
  (roof as MaterialWithDefaultAttrs).defaultAttributeValues = { color: [1, 1, 1] };
  attachWetGroundShader(roof, sharedUniforms, {
    puddleStrength: 0.88,
    puddleScale: 0.095,
    wetDarken: 0.42,
    minWetRoughness: 0.22,
    puddleRoughness: 0.035,
    macroVariation: 0.11,
    rippleStrength: 0.14,
    basePuddleFloor: 0.45,
    puddleFresnelBoost: 0.72,
    isRoadSurface: 0.0,
  });

  // PS5 Photorealistic Wet-Puddle Manhattan Asphalt
  const roadMaps = generateRoadAsphalt(fineNoise, medNoise, macroNoise, textureRegistry);
  const roadAsphalt = new THREE.MeshStandardMaterial({
    map: roadMaps.albedo,
    normalMap: roadMaps.normal,
    normalScale: new THREE.Vector2(1.22, 1.22),
    roughnessMap: roadMaps.orm,
    metalnessMap: roadMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.45,
  });
  attachWetGroundShader(roadAsphalt, sharedUniforms, {
    puddleStrength: 1.0,
    puddleScale: 0.068,
    wetDarken: 0.52,
    minWetRoughness: 0.18,
    puddleRoughness: 0.03,
    macroVariation: 0.11,
    rippleStrength: 0.20,
    basePuddleFloor: 1.0,
    puddleFresnelBoost: 1.18,
    isRoadSurface: 1.0,
  });

  // Concrete Manhattan sidewalk paving grid + curbs
  const sidewalkMaps = generateSidewalk(fineNoise, medNoise, textureRegistry);
  const sidewalk = new THREE.MeshStandardMaterial({
    map: sidewalkMaps.albedo,
    normalMap: sidewalkMaps.normal,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: sidewalkMaps.orm,
    metalnessMap: sidewalkMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.05,
  });
  attachWetGroundShader(sidewalk, sharedUniforms, {
    puddleStrength: 0.72,
    puddleScale: 0.105,
    wetDarken: 0.36,
    minWetRoughness: 0.26,
    puddleRoughness: 0.05,
    macroVariation: 0.09,
    rippleStrength: 0.12,
    basePuddleFloor: 0.40,
    puddleFresnelBoost: 0.65,
    isRoadSurface: 0.0,
  });

  // Natural photographic Central Park meadow turf (matte olive-emerald, zero plastic shine!)
  const grassMaps = generateParkGrass(fineNoise, medNoise, macroNoise, textureRegistry);
  const parkGrass = new THREE.MeshStandardMaterial({
    map: grassMaps.albedo,
    normalMap: grassMaps.normal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: grassMaps.orm,
    metalnessMap: grassMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 0.48,
  });
  attachParkGrassShader(parkGrass, sharedUniforms);

  // Manhattan sandstone & bluestone park plaza paving
  const plazaMaps = generateParkPlaza(fineNoise, medNoise, textureRegistry);
  const parkPlaza = new THREE.MeshStandardMaterial({
    map: plazaMaps.albedo,
    normalMap: plazaMaps.normal,
    normalScale: new THREE.Vector2(1.08, 1.08),
    roughnessMap: plazaMaps.orm,
    metalnessMap: plazaMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.08,
  });
  attachWetGroundShader(parkPlaza, sharedUniforms, {
    puddleStrength: 0.78,
    puddleScale: 0.085,
    wetDarken: 0.38,
    minWetRoughness: 0.24,
    puddleRoughness: 0.045,
    macroVariation: 0.10,
    rippleStrength: 0.14,
    basePuddleFloor: 0.45,
    puddleFresnelBoost: 0.75,
    isRoadSurface: 0.0,
  });

  // Brushed architectural stainless steel / spire metal (honors spire/frame vertex AO)
  const spireMaps = generateSpireMetal(fineNoise, textureRegistry);
  const spireMetal = new THREE.MeshStandardMaterial({
    map: spireMaps.albedo,
    normalMap: spireMaps.normal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: spireMaps.orm,
    metalnessMap: spireMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.75,
    vertexColors: true,
  });
  attachSpireMetalShader(spireMetal, sharedUniforms);

  const styles: THREE.MeshStandardMaterial[] = [
    matPreWar,
    matArtDeco,
    matMidCentury,
    matModernGlass,
    matCivicGranite,
    matTimesSquare,
  ];

  const allMaterials: THREE.MeshStandardMaterial[] = [
    ...styles,
    roof,
    podium,
    roadAsphalt,
    sidewalk,
    parkGrass,
    parkPlaza,
    spireMetal,
  ];

  // Zero-allocation temporal state for smooth uniform interpolation
  let initialized = false;
  let lastTime = 0;

  function update(lighting: LightingState, time: number, cameraPos: THREE.Vector3): void {
    const targetNight = Math.max(0, Math.min(1, lighting.nightEmissive));
    const targetWet = Math.max(0, Math.min(1, lighting.wetness));
    const targetSnow = Math.max(0, Math.min(1, lighting.snowCover ?? 0));
    const targetFogHeight = Math.max(0, Math.min(1.5, lighting.fogHeightDensity ?? 0));
    const targetRain = Math.max(0, Math.min(1, lighting.rainIntensity ?? 0));
    const targetCloudCoverage = Math.max(0, Math.min(1, lighting.cloudCoverage ?? 0.48));
    const targetCloudDensity = Math.max(0, Math.min(2.5, lighting.cloudDensity ?? 0.85));
    const targetCloudShadow = Math.max(0, Math.min(1, lighting.cloudShadowStrength ?? 0.45));

    if (!initialized) {
      sharedUniforms.uNightEmissive.value = targetNight;
      sharedUniforms.uWetness.value = targetWet;
      sharedUniforms.uSnowCover.value = targetSnow;
      sharedUniforms.uFogHeightDensity.value = targetFogHeight;
      sharedUniforms.uRainIntensity.value = targetRain;
      sharedUniforms.uCloudCoverage.value = targetCloudCoverage;
      sharedUniforms.uCloudDensity.value = targetCloudDensity;
      sharedUniforms.uCloudShadowStrength.value = targetCloudShadow;
      initialized = true;
    } else {
      const dt = Math.max(0, Math.min(0.15, time - lastTime));
      if (dt === 0) {
        sharedUniforms.uNightEmissive.value = targetNight;
        sharedUniforms.uWetness.value = targetWet;
        sharedUniforms.uSnowCover.value = targetSnow;
        sharedUniforms.uFogHeightDensity.value = targetFogHeight;
        sharedUniforms.uRainIntensity.value = targetRain;
        sharedUniforms.uCloudCoverage.value = targetCloudCoverage;
        sharedUniforms.uCloudDensity.value = targetCloudDensity;
        sharedUniforms.uCloudShadowStrength.value = targetCloudShadow;
      } else {
        const blend = 1.0 - Math.exp(-dt * 6.0);
        sharedUniforms.uNightEmissive.value +=
          (targetNight - sharedUniforms.uNightEmissive.value) * blend;
        sharedUniforms.uWetness.value += (targetWet - sharedUniforms.uWetness.value) * blend;
        sharedUniforms.uSnowCover.value += (targetSnow - sharedUniforms.uSnowCover.value) * blend;
        sharedUniforms.uFogHeightDensity.value +=
          (targetFogHeight - sharedUniforms.uFogHeightDensity.value) * blend;
        sharedUniforms.uRainIntensity.value +=
          (targetRain - sharedUniforms.uRainIntensity.value) * blend;
        sharedUniforms.uCloudCoverage.value +=
          (targetCloudCoverage - sharedUniforms.uCloudCoverage.value) * blend;
        sharedUniforms.uCloudDensity.value +=
          (targetCloudDensity - sharedUniforms.uCloudDensity.value) * blend;
        sharedUniforms.uCloudShadowStrength.value +=
          (targetCloudShadow - sharedUniforms.uCloudShadowStrength.value) * blend;
      }
    }
    lastTime = time;

    sharedUniforms.uTime.value = time;
    if (lighting.sunDirection.lengthSq() > 1e-8) {
      sharedUniforms.uSunDir.value.copy(lighting.sunDirection).normalize();
    } else {
      sharedUniforms.uSunDir.value.set(0, 1, 0);
    }
    sharedUniforms.uSunColor.value.copy(lighting.sunColor);
    sharedUniforms.uSkyHorizonColor.value.copy(lighting.fogColor);
    sharedUniforms.uSkyAmbientColor.value.copy(lighting.ambientColor);
    sharedUniforms.uCameraPos.value.copy(cameraPos);

    if (lighting.cloudWindOffset) {
      sharedUniforms.uCloudWindOffset.value.copy(lighting.cloudWindOffset);
    } else {
      sharedUniforms.uCloudWindOffset.value.set(time * 0.0085, time * 0.0038);
    }

    // Sub-100ms storm lightning flash updates immediately (never smoothed away)
    const flash = Math.max(0, Math.min(2.0, lighting.lightningFlash ?? 0));
    sharedUniforms.uLightningFlash.value = flash;
    if (lighting.lightningDirection && lighting.lightningDirection.lengthSq() > 1e-8) {
      sharedUniforms.uLightningDir.value.copy(lighting.lightningDirection).normalize();
    } else {
      sharedUniforms.uLightningDir.value.set(0, 0.70710678, 0.70710678);
    }

    // Boost wet street & supertall glass envMap reflections dynamically during rain & lightning,
    // while tempering wet ground specular when blanketed under matte winter snow
    const w = sharedUniforms.uWetness.value;
    const sn = sharedUniforms.uSnowCover.value;
    const wetGroundFactor = w * (1.0 - sn * 0.55);
    roadAsphalt.envMapIntensity = 1.35 + wetGroundFactor * 1.20 + flash * 0.35;
    sidewalk.envMapIntensity = 0.95 + wetGroundFactor * 0.78;
    parkPlaza.envMapIntensity = 0.98 + wetGroundFactor * 0.85;
    roof.envMapIntensity = 0.88 + wetGroundFactor * 0.85;
    matMidCentury.envMapIntensity = 1.75 + w * 0.25 + flash * 0.28;
    matModernGlass.envMapIntensity = 2.2 + w * 0.28 + flash * 0.35;
    matTimesSquare.envMapIntensity = 2.05 + w * 0.30 + flash * 0.32;
  }

  function setQualityMode(highParallax: boolean): void {
    sharedUniforms.uQualityTier.value = highParallax ? 1.0 : 0.0;
  }

  function dispose(): void {
    for (const tex of textureRegistry) {
      tex.dispose();
    }
    textureRegistry.clear();
    for (const mat of allMaterials) {
      mat.dispose();
    }
  }

  return {
    styles,
    roof,
    podium,
    roadAsphalt,
    sidewalk,
    parkGrass,
    parkPlaza,
    spireMetal,
    update,
    setQualityMode,
    dispose,
  };
}
