import * as THREE from 'three';
import type { LightingState } from '../types';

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
 *   R = Window / Feature mask (0 = masonry/metal, 0.5 = Times Sq LED, 1 = glass pane)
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
  freqShift: number,
  strength: number,
  warmBias = 0
): void {
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const ny = ((y << freqShift) & 255) << 8;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const n = (noise[ny | ((x << freqShift) & 255)] - 0.5) * strength;
      const idx = (row + x) << 2;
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
  freqShift: number,
  amplitude: number,
  ormCtx?: CanvasRenderingContext2D
): void {
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  const ormData = ormCtx ? ormCtx.getImageData(0, 0, size, size).data : null;

  for (let y = 0; y < size; y++) {
    const ny = ((y << freqShift) & 255) << 8;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      // Preserve smooth glass panes when an ORM mask is supplied
      if (ormData && ormData[idx] > 180) continue;
      const n = (noise[ny | ((x << freqShift) & 255)] - 0.5) * amplitude;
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
  freqShift: number,
  amplitude: number
): void {
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const ny = ((y << freqShift) & 255) << 8;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (row + x) << 2;
      if (data[idx] > 180) continue; // keep glass roughness ultra-clean
      const n = (noise[ny | ((x << freqShift) & 255)] - 0.5) * amplitude;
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
// Procedural PBR Architectural Facade Generators (1024x1024)
// ============================================================================

/**
 * Style 0: Pre-War NYC Brick & Brownstone (< 1920)
 * 4 bays x 4 stories: running-bond red/ochre brick, carved sandstone lintels &
 * sills with keystones, recessed double-hung sash windows, warm apartment glow.
 */
function generatePreWarBrickBrownstone(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  registry: Set<THREE.Texture>
): FacadeTextureBundle {
  const S = 1024;
  const rng = mulberry32(1904);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);
  const { canvas: emiC, ctx: emi } = createCanvas2D(S);

  // Base mortar bed
  alb.fillStyle = '#978a7a';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.42);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.91, 0.0);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Running-bond NYC brick courses (64 courses x 16 bricks)
  const courses = 64;
  const bricksPerRow = 16;
  const courseH = S / courses;
  const brickW = S / bricksPerRow;
  const mortar = 2.2;

  for (let row = 0; row < courses; row++) {
    const y = row * courseH;
    const offset = (row & 1) === 1 ? brickW * 0.5 : 0;
    for (let col = -1; col <= bricksPerRow; col++) {
      const x = col * brickW + offset;
      const v = rng();
      // Warm NYC terracotta / red / ochre / aged clinker palette
      let r = 136 + (v - 0.5) * 38;
      let g = 67 + (v - 0.5) * 24;
      let b = 48 + (v - 0.5) * 18;
      if (rng() < 0.09) {
        // Occasional dark kiln-fired clinker brick
        r *= 0.68;
        g *= 0.66;
        b *= 0.68;
      } else if (rng() < 0.14) {
        // Warm ochre sandstone-clay variation
        r += 18;
        g += 15;
        b += 6;
      }
      alb.fillStyle = `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
      alb.fillRect(x + mortar * 0.5, y + mortar * 0.5, brickW - mortar, courseH - mortar);

      const bh = 0.66 + (rng() - 0.5) * 0.09;
      hgt.fillStyle = grayRgb(bh);
      hgt.fillRect(x + mortar * 0.5, y + mortar * 0.5, brickW - mortar, courseH - mortar);

      const br = 0.82 + (rng() - 0.5) * 0.09;
      orm.fillStyle = ormRgb(0.0, br, 0.0);
      orm.fillRect(x + mortar * 0.5, y + mortar * 0.5, brickW - mortar, courseH - mortar);
    }
  }

  // Horizontal Indiana sandstone belt courses & top dentil cornice
  const cell = S / 4;
  for (let floor = 0; floor < 4; floor++) {
    const bandY = floor * cell;
    const isCornice = floor === 0;
    const bandH = isCornice ? 26 : 14;

    const grad = alb.createLinearGradient(0, bandY, 0, bandY + bandH);
    grad.addColorStop(0, '#c6b196');
    grad.addColorStop(0.55, '#ad977d');
    grad.addColorStop(1, '#7c6a56');
    alb.fillStyle = grad;
    alb.fillRect(0, bandY, S, bandH);

    hgt.fillStyle = grayRgb(isCornice ? 0.92 : 0.84);
    hgt.fillRect(0, bandY, S, bandH - 3);
    hgt.fillStyle = grayRgb(0.52);
    hgt.fillRect(0, bandY + bandH - 3, S, 3);

    orm.fillStyle = ormRgb(0.0, 0.76, 0.0);
    orm.fillRect(0, bandY, S, bandH);

    if (isCornice) {
      // Carved sandstone dentils under top cornice
      for (let dx = 8; dx < S; dx += 24) {
        alb.fillStyle = '#b49e83';
        alb.fillRect(dx, bandY + bandH, 12, 10);
        alb.fillStyle = 'rgba(25,18,12,0.38)';
        alb.fillRect(dx, bandY + bandH + 10, 12, 5);
        hgt.fillStyle = grayRgb(0.86);
        hgt.fillRect(dx, bandY + bandH, 12, 10);
        orm.fillStyle = ormRgb(0.0, 0.78, 0.0);
        orm.fillRect(dx, bandY + bandH, 12, 10);
      }
    }
  }

  // 4x4 Recessed Double-Hung Sash Windows
  const winW = 118;
  const winH = 152;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const cx = col * cell + cell * 0.5;
      const cy = row * cell + cell * 0.54;
      const wx = Math.round(cx - winW * 0.5);
      const wy = Math.round(cy - winH * 0.5);

      // Subtle rain-wash vertical stain under stone sill
      const stainGrad = alb.createLinearGradient(0, wy + winH + 14, 0, wy + winH + 46);
      stainGrad.addColorStop(0, 'rgba(32,24,18,0.28)');
      stainGrad.addColorStop(1, 'rgba(32,24,18,0.0)');
      alb.fillStyle = stainGrad;
      alb.fillRect(wx - 4, wy + winH + 14, winW + 8, 32);

      // Carved sandstone header lintel with beveled center keystone
      const lintelH = 22;
      const lGrad = alb.createLinearGradient(0, wy - lintelH - 2, 0, wy);
      lGrad.addColorStop(0, '#cbb79c');
      lGrad.addColorStop(0.75, '#b19b80');
      lGrad.addColorStop(1, '#7a6855');
      alb.fillStyle = lGrad;
      alb.fillRect(wx - 12, wy - lintelH, winW + 24, lintelH);
      hgt.fillStyle = grayRgb(0.88);
      hgt.fillRect(wx - 12, wy - lintelH, winW + 24, lintelH);
      orm.fillStyle = ormRgb(0.0, 0.76, 0.0);
      orm.fillRect(wx - 12, wy - lintelH, winW + 24, lintelH);

      // Keystone protrusion
      alb.fillStyle = '#d2bfa5';
      alb.fillRect(cx - 14, wy - lintelH - 5, 28, lintelH + 7);
      hgt.fillStyle = grayRgb(0.96);
      hgt.fillRect(cx - 14, wy - lintelH - 5, 28, lintelH + 7);
      orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
      orm.fillRect(cx - 14, wy - lintelH - 5, 28, lintelH + 7);

      // Protruding sandstone window sill + twin corbel brackets
      const sillH = 15;
      const sGrad = alb.createLinearGradient(0, wy + winH, 0, wy + winH + sillH);
      sGrad.addColorStop(0, '#d4c1a8');
      sGrad.addColorStop(0.55, '#b39d82');
      sGrad.addColorStop(1, '#6f5d4b');
      alb.fillStyle = sGrad;
      alb.fillRect(wx - 14, wy + winH, winW + 28, sillH);
      hgt.fillStyle = grayRgb(0.95);
      hgt.fillRect(wx - 14, wy + winH, winW + 28, sillH);
      orm.fillStyle = ormRgb(0.0, 0.75, 0.0);
      orm.fillRect(wx - 14, wy + winH, winW + 28, sillH);

      // Corbels
      for (const side of [-1, 1]) {
        const bx = side < 0 ? wx - 10 : wx + winW - 4;
        alb.fillStyle = '#9c866d';
        alb.fillRect(bx, wy + winH + sillH, 14, 10);
        hgt.fillStyle = grayRgb(0.82);
        hgt.fillRect(bx, wy + winH + sillH, 14, 10);
      }

      // Deep recessed masonry reveal
      alb.fillStyle = '#2d241d';
      alb.fillRect(wx - 4, wy - 2, winW + 8, winH + 4);
      hgt.fillStyle = grayRgb(0.24);
      hgt.fillRect(wx - 4, wy - 2, winW + 8, winH + 4);
      orm.fillStyle = ormRgb(0.0, 0.85, 0.0);
      orm.fillRect(wx - 4, wy - 2, winW + 8, winH + 4);

      // Painted dark wood sash frame
      alb.fillStyle = '#2b2d29';
      alb.fillRect(wx, wy, winW, winH);
      hgt.fillStyle = grayRgb(0.32);
      hgt.fillRect(wx, wy, winW, winH);
      orm.fillStyle = ormRgb(0.0, 0.44, 0.04);
      orm.fillRect(wx, wy, winW, winH);

      // Glass aperture (recessed)
      const gx = wx + 8;
      const gy = wy + 8;
      const gw = winW - 16;
      const gh = winH - 16;

      // Dark reflective glass base + subtle warm interior curtain edge
      const gGrad = alb.createLinearGradient(gx, gy, gx, gy + gh);
      gGrad.addColorStop(0, '#242c33');
      gGrad.addColorStop(0.5, '#1c2329');
      gGrad.addColorStop(1, '#262421');
      alb.fillStyle = gGrad;
      alb.fillRect(gx, gy, gw, gh);
      hgt.fillStyle = grayRgb(0.08);
      hgt.fillRect(gx, gy, gw, gh);
      orm.fillStyle = ormRgb(1.0, 0.11, 0.06);
      orm.fillRect(gx, gy, gw, gh);

      // Warm cozy apartment emissive base with gentle curtain vignette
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
        eGrad.addColorStop(0, '#ffd48a');
        eGrad.addColorStop(0.7, '#e89d4e');
        eGrad.addColorStop(1, '#854e24');
      } else if (warmShift < 0.85) {
        eGrad.addColorStop(0, '#ffe4b0');
        eGrad.addColorStop(0.7, '#d99e5b');
        eGrad.addColorStop(1, '#7a522a');
      } else {
        eGrad.addColorStop(0, '#ffbd6e');
        eGrad.addColorStop(0.7, '#cc7735');
        eGrad.addColorStop(1, '#663416');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(gx, gy, gw, gh);

      // Double-hung center meeting rail & thin 2-over-2 muntins
      const railY = Math.round(gy + gh * 0.48);
      alb.fillStyle = '#333430';
      alb.fillRect(gx, railY - 4, gw, 8);
      alb.fillRect(Math.round(cx - 2), gy, 4, gh);
      hgt.fillStyle = grayRgb(0.36);
      hgt.fillRect(gx, railY - 4, gw, 8);
      hgt.fillRect(Math.round(cx - 2), gy, 4, gh);
      orm.fillStyle = ormRgb(0.0, 0.46, 0.04);
      orm.fillRect(gx, railY - 4, gw, 8);
      orm.fillRect(Math.round(cx - 2), gy, 4, gh);
      emi.fillStyle = '#000000';
      emi.fillRect(gx, railY - 4, gw, 8);
      emi.fillRect(Math.round(cx - 2), gy, 4, gh);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0, 16, 0.2);
  applyRgbGrain(alb, S, fineNoise, 1, 11, 0.1);
  applyHeightGrain(hgt, S, fineNoise, 1, 18, orm);
  applyRoughnessGrain(orm, S, medNoise, 0, 16);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.4, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 1: Art Deco Indiana Limestone (1920-1949)
 * 6 deeply fluted vertical piers x 4 stories, patinated bronze chevron/fluted
 * spandrels, warm golden Empire State / Chrysler / Rockefeller office windows.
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

  // Warm buff Indiana limestone base
  alb.fillStyle = '#cfc1ab';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.74);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.72, 0.0);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Subtle cut-limestone ashlar horizontal coursing across the entire facade
  const stoneCourses = 32;
  const cH = S / stoneCourses;
  for (let i = 0; i < stoneCourses; i++) {
    const y = i * cH;
    const tone = (rng() - 0.5) * 14;
    alb.fillStyle = `rgb(${clampByte(207 + tone)},${clampByte(193 + tone)},${clampByte(171 + tone * 0.9)})`;
    alb.fillRect(0, y, S, cH - 1.5);
    alb.fillStyle = 'rgba(72,62,48,0.34)';
    alb.fillRect(0, y + cH - 1.5, S, 1.5);
    hgt.fillStyle = grayRgb(0.56);
    hgt.fillRect(0, y + cH - 1.5, S, 1.5);
  }

  const cols = 6;
  const rows = 4;
  const rowH = S / rows;

  for (let col = 0; col < cols; col++) {
    const x0 = Math.round((col * S) / cols);
    const x1 = Math.round(((col + 1) * S) / cols);
    const bayW = x1 - x0;
    const pierW = 28;
    const winX = x0 + pierW;
    const winW = bayW - pierW * 2;

    // Stepped fluted vertical limestone pilasters on both sides of the bay
    const drawFlutedPier = (px: number, w: number, mirror: boolean): void => {
      // Outer prominent limestone face
      const pGrad = alb.createLinearGradient(px, 0, px + w, 0);
      if (!mirror) {
        pGrad.addColorStop(0, '#dfd3be');
        pGrad.addColorStop(0.5, '#cfc1ab');
        pGrad.addColorStop(0.78, '#b5a68f');
        pGrad.addColorStop(1, '#8c7e6a');
      } else {
        pGrad.addColorStop(0, '#8c7e6a');
        pGrad.addColorStop(0.22, '#b5a68f');
        pGrad.addColorStop(0.5, '#cfc1ab');
        pGrad.addColorStop(1, '#dfd3be');
      }
      alb.fillStyle = pGrad;
      alb.fillRect(px, 0, w, S);

      // Multi-step height profile: raised ridge -> middle flute -> stepped reveal
      const step1 = mirror ? px + w * 0.35 : px;
      const step2 = mirror ? px + w * 0.14 : px + w * 0.65;
      hgt.fillStyle = grayRgb(0.95);
      hgt.fillRect(step1, 0, w * 0.65, S);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(step2, 0, w * 0.21, S);

      // Decorative vertical fluted channels carved into limestone pier
      const fluteX = mirror ? px + w - 10 : px + 6;
      alb.fillStyle = 'rgba(70,58,45,0.28)';
      alb.fillRect(fluteX, 0, 4, S);
      hgt.fillStyle = grayRgb(0.66);
      hgt.fillRect(fluteX, 0, 4, S);
    };

    drawFlutedPier(x0, pierW, false);
    drawFlutedPier(x1 - pierW, pierW, true);

    for (let row = 0; row < rows; row++) {
      const y0 = row * rowH;

      // Art Deco recessed patinated-bronze spandrel panel (top 72px of each floor)
      const spH = 72;
      const spY = y0;
      const spGrad = alb.createLinearGradient(winX, spY, winX, spY + spH);
      spGrad.addColorStop(0, '#272420');
      spGrad.addColorStop(0.5, '#363029');
      spGrad.addColorStop(1, '#211e1a');
      alb.fillStyle = spGrad;
      alb.fillRect(winX, spY, winW, spH);
      hgt.fillStyle = grayRgb(0.36);
      hgt.fillRect(winX, spY, winW, spH);
      orm.fillStyle = ormRgb(0.0, 0.37, 0.74);
      orm.fillRect(winX, spY, winW, spH);

      // Geometric Art Deco vertical bronze ribs + central chevron medallion relief
      const ribCount = 7;
      for (let r = 0; r < ribCount; r++) {
        const rx = winX + 8 + (r * (winW - 16)) / (ribCount - 1);
        alb.fillStyle = '#6c583c';
        alb.fillRect(rx - 2, spY + 8, 4, spH - 16);
        hgt.fillStyle = grayRgb(0.54);
        hgt.fillRect(rx - 2, spY + 8, 4, spH - 16);
        orm.fillStyle = ormRgb(0.0, 0.30, 0.82);
        orm.fillRect(rx - 2, spY + 8, 4, spH - 16);
      }

      // Stepped Art Deco diamond/chevron center ornament
      const mcx = winX + winW * 0.5;
      const mcy = spY + spH * 0.5;
      alb.fillStyle = '#826b48';
      alb.beginPath();
      alb.moveTo(mcx, spY + 12);
      alb.lineTo(mcx + 24, mcy);
      alb.lineTo(mcx, spY + spH - 12);
      alb.lineTo(mcx - 24, mcy);
      alb.closePath();
      alb.fill();

      hgt.fillStyle = grayRgb(0.62);
      hgt.beginPath();
      hgt.moveTo(mcx, spY + 12);
      hgt.lineTo(mcx + 24, mcy);
      hgt.lineTo(mcx, spY + spH - 12);
      hgt.lineTo(mcx - 24, mcy);
      hgt.closePath();
      hgt.fill();

      // Cast-bronze horizontal cornice bar separating spandrel & window
      alb.fillStyle = '#5c4d39';
      alb.fillRect(winX, spY + spH - 6, winW, 6);
      hgt.fillStyle = grayRgb(0.68);
      hgt.fillRect(winX, spY + spH - 6, winW, 6);

      // Tall recessed Art Deco window frame
      const wy = spY + spH;
      const wh = rowH - spH;
      alb.fillStyle = '#252320';
      alb.fillRect(winX, wy, winW, wh);
      hgt.fillStyle = grayRgb(0.24);
      hgt.fillRect(winX, wy, winW, wh);
      orm.fillStyle = ormRgb(0.0, 0.32, 0.80);
      orm.fillRect(winX, wy, winW, wh);

      // Glass opening
      const gx = winX + 6;
      const gy = wy + 6;
      const gw = winW - 12;
      const gh = wh - 14;

      const gGrad = alb.createLinearGradient(gx, gy, gx, gy + gh);
      gGrad.addColorStop(0, '#27313a');
      gGrad.addColorStop(0.55, '#1d252c');
      gGrad.addColorStop(1, '#262724');
      alb.fillStyle = gGrad;
      alb.fillRect(gx, gy, gw, gh);
      hgt.fillStyle = grayRgb(0.08);
      hgt.fillRect(gx, gy, gw, gh);
      orm.fillStyle = ormRgb(1.0, 0.12, 0.07);
      orm.fillRect(gx, gy, gw, gh);

      // Warm golden Art Deco office/lobby emissive
      const eGrad = emi.createLinearGradient(gx, gy, gx, gy + gh);
      const tone = rng();
      if (tone < 0.6) {
        eGrad.addColorStop(0, '#ffe39e');
        eGrad.addColorStop(0.6, '#f0b65c');
        eGrad.addColorStop(1, '#a67232');
      } else {
        eGrad.addColorStop(0, '#fff0c4');
        eGrad.addColorStop(0.6, '#e2be78');
        eGrad.addColorStop(1, '#947440');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(gx, gy, gw, gh);

      // Slender bronze vertical center mullion + upper transom bar
      const midX = Math.round(gx + gw * 0.5);
      const transY = Math.round(gy + gh * 0.24);
      alb.fillStyle = '#3f382e';
      alb.fillRect(midX - 2, gy, 4, gh);
      alb.fillRect(gx, transY - 2, gw, 4);
      hgt.fillStyle = grayRgb(0.34);
      hgt.fillRect(midX - 2, gy, 4, gh);
      hgt.fillRect(gx, transY - 2, gw, 4);
      orm.fillStyle = ormRgb(0.0, 0.32, 0.80);
      orm.fillRect(midX - 2, gy, 4, gh);
      orm.fillRect(gx, transY - 2, gw, 4);
      emi.fillStyle = '#000000';
      emi.fillRect(midX - 2, gy, 4, gh);
      emi.fillRect(gx, transY - 2, gw, 4);

      // Limestone sill ledge at bottom of window
      alb.fillStyle = '#b9ab94';
      alb.fillRect(winX, y0 + rowH - 8, winW, 8);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(winX, y0 + rowH - 8, winW, 8);
      orm.fillStyle = ormRgb(0.0, 0.72, 0.0);
      orm.fillRect(winX, y0 + rowH - 8, winW, 8);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0, 14, 0.15);
  applyRgbGrain(alb, S, fineNoise, 1, 9, 0.05);
  applyHeightGrain(hgt, S, fineNoise, 1, 14, orm);
  applyRoughnessGrain(orm, S, medNoise, 0, 15);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.6, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 2: Mid-Century International Style Curtain Wall (1950-1989)
 * Bronze/charcoal extruded aluminum I-beam mullions, tinted reflective steel-blue
 * architectural glass, crisp mechanical louver spandrel stripes.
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

  // Dark bronze-charcoal structural curtain frame base
  alb.fillStyle = '#25262a';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.55);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.34, 0.82);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  const rows = 4;
  const rowH = S / rows; // 256
  const subCols = 8;
  const subW = S / subCols; // 128

  for (let row = 0; row < rows; row++) {
    const y0 = row * rowH;
    const spandrelH = 74;
    const winY = y0 + spandrelH;
    const winH = rowH - spandrelH - 8;

    // Horizontal dark spandrel band with tinted smoked steel-blue glass & louver stripe
    const spGrad = alb.createLinearGradient(0, y0, 0, y0 + spandrelH);
    spGrad.addColorStop(0, '#1c242d');
    spGrad.addColorStop(0.52, '#24313f');
    spGrad.addColorStop(0.56, '#1a1c20');
    spGrad.addColorStop(1, '#262524');
    alb.fillStyle = spGrad;
    alb.fillRect(0, y0, S, spandrelH);

    hgt.fillStyle = grayRgb(0.42);
    hgt.fillRect(0, y0, S, spandrelH);
    orm.fillStyle = ormRgb(0.0, 0.22, 0.22);
    orm.fillRect(0, y0, S, spandrelH * 0.54);

    // Brushed aluminum mechanical air-intake louver slats in lower half of spandrel
    const louverTop = y0 + Math.round(spandrelH * 0.56);
    const louverH = spandrelH - Math.round(spandrelH * 0.56) - 6;
    orm.fillStyle = ormRgb(0.0, 0.56, 0.68);
    orm.fillRect(0, louverTop, S, louverH);
    for (let ly = louverTop; ly < louverTop + louverH; ly += 5) {
      alb.fillStyle = '#383a3e';
      alb.fillRect(0, ly, S, 2);
      alb.fillStyle = '#15171a';
      alb.fillRect(0, ly + 2, S, 3);
      hgt.fillStyle = grayRgb(0.64);
      hgt.fillRect(0, ly, S, 2);
      hgt.fillStyle = grayRgb(0.24);
      hgt.fillRect(0, ly + 2, S, 3);
    }

    // Horizontal extruded bronze-charcoal transom bars
    alb.fillStyle = '#36322f';
    alb.fillRect(0, y0 + spandrelH - 6, S, 6);
    alb.fillRect(0, y0 + rowH - 8, S, 8);
    hgt.fillStyle = grayRgb(0.76);
    hgt.fillRect(0, y0 + spandrelH - 6, S, 6);
    hgt.fillRect(0, y0 + rowH - 8, S, 8);
    orm.fillStyle = ormRgb(0.0, 0.30, 0.85);
    orm.fillRect(0, y0 + spandrelH - 6, S, 6);
    orm.fillRect(0, y0 + rowH - 8, S, 8);

    // 8 crisp tinted steel-blue glass bays per floor
    for (let c = 0; c < subCols; c++) {
      const bx = c * subW;
      const isPrimary = (c & 1) === 0;
      const padL = isPrimary ? 10 : 6;
      const padR = ((c + 1) & 1) === 0 ? 10 : 6;
      const gx = bx + padL;
      const gw = subW - padL - padR;

      const gGrad = alb.createLinearGradient(gx, winY, gx, winY + winH);
      gGrad.addColorStop(0, '#304960');
      gGrad.addColorStop(0.45, '#25394c');
      gGrad.addColorStop(1, '#1d2d3d');
      alb.fillStyle = gGrad;
      alb.fillRect(gx, winY, gw, winH);
      hgt.fillStyle = grayRgb(0.16);
      hgt.fillRect(gx, winY, gw, winH);
      orm.fillStyle = ormRgb(1.0, 0.125, 0.14);
      orm.fillRect(gx, winY, gw, winH);

      // Corporate fluorescent office glow (neutral / cool-white / warm-white mix)
      const eGrad = emi.createLinearGradient(gx, winY, gx, winY + winH);
      const t = rng();
      if (t < 0.45) {
        eGrad.addColorStop(0, '#f4f7ff');
        eGrad.addColorStop(0.5, '#cddcf0');
        eGrad.addColorStop(1, '#788ca3');
      } else if (t < 0.8) {
        eGrad.addColorStop(0, '#fff2d6');
        eGrad.addColorStop(0.5, '#d9c8a8');
        eGrad.addColorStop(1, '#857a66');
      } else {
        eGrad.addColorStop(0, '#d8f0ff');
        eGrad.addColorStop(0.5, '#9ec4db');
        eGrad.addColorStop(1, '#587285');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(gx, winY, gw, winH);
    }
  }

  // Proudly projecting vertical extruded I-beam bronze/charcoal aluminum mullions
  for (let c = 0; c <= subCols; c++) {
    const mx = c * subW;
    const isPrimary = (c & 1) === 0;
    const halfW = isPrimary ? 9 : 5;
    const drawMullion = (xCenter: number): void => {
      const mGrad = alb.createLinearGradient(xCenter - halfW, 0, xCenter + halfW, 0);
      mGrad.addColorStop(0, '#191819');
      mGrad.addColorStop(0.3, '#3b3530');
      mGrad.addColorStop(0.5, '#4c453e');
      mGrad.addColorStop(0.7, '#342f2a');
      mGrad.addColorStop(1, '#18181a');
      alb.fillStyle = mGrad;
      alb.fillRect(xCenter - halfW, 0, halfW * 2, S);

      hgt.fillStyle = grayRgb(isPrimary ? 0.96 : 0.84);
      hgt.fillRect(xCenter - halfW + 2, 0, Math.max(2, halfW * 2 - 4), S);
      hgt.fillStyle = grayRgb(0.68);
      hgt.fillRect(xCenter - halfW, 0, 2, S);
      hgt.fillRect(xCenter + halfW - 2, 0, 2, S);

      orm.fillStyle = ormRgb(0.0, 0.30, 0.86);
      orm.fillRect(xCenter - halfW, 0, halfW * 2, S);
      emi.fillStyle = '#000000';
      emi.fillRect(xCenter - halfW, 0, halfW * 2, S);
    };
    drawMullion(mx);
    if (c === 0) drawMullion(S);
  }

  applyRgbGrain(alb, S, fineNoise, 1, 6, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1, 6, orm);
  applyRoughnessGrain(orm, S, medNoise, 0, 10);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.2, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 3: Modern Supertall Reflective Curtain Glass (1990+)
 * Ultra-clear sky-mirror glass (low roughness ~0.11, high envMapIntensity ~1.85),
 * subtle brushed silver titanium mullions, shadow-box floor slabs, subtle glass
 * roller-wave normal distortion for realistic moving skyline reflections.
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

  // Ultra-clear sky-mirror curtain glass base (deep low-E architectural blue-slate tint)
  alb.fillStyle = '#334d63';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.42);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(1.0, 0.10, 0.18);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  const rows = 4;
  const rowH = S / rows; // 256
  const panes = 8;
  const paneW = S / panes; // 128

  for (let row = 0; row < rows; row++) {
    const y0 = row * rowH;
    const slabH = 34;
    const winY = y0 + slabH;
    const winH = rowH - slabH;

    // Glass panes with subtle pane-to-pane architectural reflectance variance
    for (let p = 0; p < panes; p++) {
      const px = p * paneW;
      const tintShift = (rng() - 0.5) * 12;
      const gGrad = alb.createLinearGradient(px, winY, px, winY + winH);
      gGrad.addColorStop(
        0,
        `rgb(${clampByte(58 + tintShift)},${clampByte(86 + tintShift)},${clampByte(109 + tintShift)})`
      );
      gGrad.addColorStop(
        0.5,
        `rgb(${clampByte(43 + tintShift)},${clampByte(66 + tintShift)},${clampByte(87 + tintShift)})`
      );
      gGrad.addColorStop(
        1,
        `rgb(${clampByte(33 + tintShift)},${clampByte(52 + tintShift)},${clampByte(71 + tintShift)})`
      );
      alb.fillStyle = gGrad;
      alb.fillRect(px + 3, winY + 2, paneW - 6, winH - 4);

      // Subtle architectural laminated glass oil-canning cushion bulge in heightmap
      const rGrad = hgt.createRadialGradient(
        px + paneW * 0.5,
        winY + winH * 0.5,
        10,
        px + paneW * 0.5,
        winY + winH * 0.5,
        winH * 0.65
      );
      const bulge = 0.44 + (rng() - 0.5) * 0.04;
      rGrad.addColorStop(0, grayRgb(bulge));
      rGrad.addColorStop(1, grayRgb(0.40));
      hgt.fillStyle = rGrad;
      hgt.fillRect(px + 3, winY + 2, paneW - 6, winH - 4);

      orm.fillStyle = ormRgb(1.0, 0.095 + rng() * 0.018, 0.18);
      orm.fillRect(px + 3, winY + 2, paneW - 6, winH - 4);

      // Sleek Class-A lit glass office floor emissive
      const eGrad = emi.createLinearGradient(px, winY, px, winY + winH);
      const t = rng();
      if (t < 0.55) {
        eGrad.addColorStop(0, '#ffffff');
        eGrad.addColorStop(0.28, '#dce9f8');
        eGrad.addColorStop(1, '#8ea4ba');
      } else if (t < 0.85) {
        eGrad.addColorStop(0, '#fff4dc');
        eGrad.addColorStop(0.32, '#e8d7b7');
        eGrad.addColorStop(1, '#9c8c72');
      } else {
        eGrad.addColorStop(0, '#def5ff');
        eGrad.addColorStop(0.32, '#aed5eb');
        eGrad.addColorStop(1, '#6d8ca0');
      }
      emi.fillStyle = eGrad;
      emi.fillRect(px + 3, winY + 2, paneW - 6, winH - 4);
    }

    // Sleek shadow-box floor-slab spandrel strip (low-iron glass over concrete/silver slab)
    const sGrad = alb.createLinearGradient(0, y0, 0, y0 + slabH);
    sGrad.addColorStop(0, '#2a3540');
    sGrad.addColorStop(0.25, '#596b7c');
    sGrad.addColorStop(0.75, '#425261');
    sGrad.addColorStop(1, '#222b34');
    alb.fillStyle = sGrad;
    alb.fillRect(0, y0, S, slabH);
    hgt.fillStyle = grayRgb(0.52);
    hgt.fillRect(0, y0, S, slabH);
    orm.fillStyle = ormRgb(0.0, 0.16, 0.36);
    orm.fillRect(0, y0, S, slabH);
    emi.fillStyle = '#000000';
    emi.fillRect(0, y0, S, slabH);

    // Thin precision silver-titanium horizontal mullion caps
    alb.fillStyle = '#bcc6d0';
    alb.fillRect(0, y0, S, 4);
    alb.fillRect(0, y0 + slabH - 4, S, 4);
    hgt.fillStyle = grayRgb(0.76);
    hgt.fillRect(0, y0, S, 4);
    hgt.fillRect(0, y0 + slabH - 4, S, 4);
    orm.fillStyle = ormRgb(0.0, 0.25, 0.92);
    orm.fillRect(0, y0, S, 4);
    orm.fillRect(0, y0 + slabH - 4, S, 4);
  }

  // Subtle thin anodized silver vertical mullions & structural silicone seams
  for (let p = 0; p <= panes; p++) {
    const mx = p * paneW;
    const isMajor = (p & 1) === 0;
    const w = isMajor ? 8 : 4;
    const drawSilverCap = (cx: number): void => {
      alb.fillStyle = isMajor ? '#aeb8c2' : '#7b8794';
      alb.fillRect(cx - w * 0.5, 0, w, S);
      // Center hairline shadow seam
      alb.fillStyle = '#2c343d';
      alb.fillRect(cx - 0.75, 0, 1.5, S);

      hgt.fillStyle = grayRgb(isMajor ? 0.78 : 0.64);
      hgt.fillRect(cx - w * 0.5, 0, w, S);
      orm.fillStyle = ormRgb(0.0, 0.26, 0.92);
      orm.fillRect(cx - w * 0.5, 0, w, S);
      emi.fillStyle = '#000000';
      emi.fillRect(cx - w * 0.5, 0, w, S);
    };
    drawSilverCap(mx);
    if (p === 0) drawSilverCap(S);
  }

  applyRgbGrain(alb, S, fineNoise, 1, 4, 0.0);
  applyRoughnessGrain(orm, S, medNoise, 0, 6);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 2.8, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 4: Monumental Beaux-Arts Civic Granite
 * Rusticated Milford granite ashlar courses, classical dentil cornices, and tall
 * semicircular-arched windows with radiating stone voussoirs & keystones.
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

  // Deep mortar joint background
  alb.fillStyle = '#6f6a61';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.36);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.92, 0.0);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Monumental rusticated granite ashlar block courses
  const courses = 24;
  const cH = S / courses;
  const blocksPerRow = 8;
  const bW = S / blocksPerRow;

  for (let r = 0; r < courses; r++) {
    const y = r * cH;
    const off = (r & 1) === 1 ? bW * 0.5 : 0;
    for (let c = -1; c <= blocksPerRow; c++) {
      const x = c * bW + off;
      const v = (rng() - 0.5) * 20;
      const baseR = 183 + v;
      const baseG = 176 + v * 0.96;
      const baseB = 164 + v * 0.9;
      alb.fillStyle = `rgb(${clampByte(baseR)},${clampByte(baseG)},${clampByte(baseB)})`;
      alb.fillRect(x + 2, y + 2.5, bW - 4, cH - 5);

      // Chiseled upper highlight bevel & bottom shadow bevel
      alb.fillStyle = 'rgba(255,250,240,0.16)';
      alb.fillRect(x + 2, y + 2.5, bW - 4, 3);
      alb.fillStyle = 'rgba(40,36,30,0.20)';
      alb.fillRect(x + 2, y + cH - 5.5, bW - 4, 3);

      hgt.fillStyle = grayRgb(0.76 + (rng() - 0.5) * 0.05);
      hgt.fillRect(x + 3, y + 3.5, bW - 6, cH - 7);
      orm.fillStyle = ormRgb(0.0, 0.76 + (rng() - 0.5) * 0.06, 0.0);
      orm.fillRect(x + 2, y + 2.5, bW - 4, cH - 5);
    }
  }

  // Classical pilasters & entablature cornice bands (4 bays x 3 monumental stories)
  const cols = 4;
  const rows = 3;
  const cellW = S / cols; // 256
  const rowH = S / rows;

  for (let row = 0; row < rows; row++) {
    const y0 = Math.round(row * rowH);
    const bandH = row === 0 ? 30 : 20;

    const cGrad = alb.createLinearGradient(0, y0, 0, y0 + bandH);
    cGrad.addColorStop(0, '#d2cbc0');
    cGrad.addColorStop(0.6, '#b7b0a3');
    cGrad.addColorStop(1, '#787268');
    alb.fillStyle = cGrad;
    alb.fillRect(0, y0, S, bandH);
    hgt.fillStyle = grayRgb(0.94);
    hgt.fillRect(0, y0, S, bandH - 3);
    orm.fillStyle = ormRgb(0.0, 0.72, 0.0);
    orm.fillRect(0, y0, S, bandH);

    if (row === 0) {
      // Classical dentil cornice frieze
      for (let dx = 6; dx < S; dx += 20) {
        alb.fillStyle = '#c4bdb0';
        alb.fillRect(dx, y0 + bandH, 10, 11);
        hgt.fillStyle = grayRgb(0.88);
        hgt.fillRect(dx, y0 + bandH, 10, 11);
      }
    }

    for (let col = 0; col < cols; col++) {
      const x0 = col * cellW;
      const cx = x0 + cellW * 0.5;

      // Classical vertical stone pilaster between arched bays
      const pilW = 24;
      const drawPilaster = (px: number): void => {
        alb.fillStyle = '#c3bcb0';
        alb.fillRect(px, y0 + bandH, pilW, rowH - bandH);
        alb.fillStyle = 'rgba(55,50,44,0.22)';
        alb.fillRect(px + 6, y0 + bandH + 12, 4, rowH - bandH - 24);
        alb.fillRect(px + 14, y0 + bandH + 12, 4, rowH - bandH - 24);
        hgt.fillStyle = grayRgb(0.88);
        hgt.fillRect(px, y0 + bandH, pilW, rowH - bandH);
        hgt.fillStyle = grayRgb(0.72);
        hgt.fillRect(px + 6, y0 + bandH + 12, 4, rowH - bandH - 24);
        hgt.fillRect(px + 14, y0 + bandH + 12, 4, rowH - bandH - 24);
        orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
        orm.fillRect(px, y0 + bandH, pilW, rowH - bandH);
      };
      drawPilaster(x0);
      drawPilaster(x0 + cellW - pilW);

      // Tall arched classical window
      const archR = 54;
      const archCy = y0 + bandH + 92;
      const winBot = y0 + rowH - 26;
      const winLeft = cx - archR;
      const winW = archR * 2;

      // Radiating carved stone voussoirs ring around the semicircular arch
      const voussoirOuter = archR + 22;
      const drawArchPath = (target: CanvasRenderingContext2D, r: number, bottomY: number): void => {
        target.beginPath();
        target.arc(cx, archCy, r, Math.PI, 0, false);
        target.lineTo(cx + r, bottomY);
        target.lineTo(cx - r, bottomY);
        target.closePath();
      };

      // Voussoir arch surround
      alb.save();
      alb.beginPath();
      alb.arc(cx, archCy, voussoirOuter, Math.PI, 0, false);
      alb.arc(cx, archCy, archR, 0, Math.PI, true);
      alb.closePath();
      alb.fillStyle = '#c9c2b5';
      alb.fill();
      alb.strokeStyle = '#6d675d';
      alb.lineWidth = 2;
      alb.stroke();

      // Radiating voussoir stone joint lines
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

      // Central protruding carved keystone at arch apex
      alb.fillStyle = '#d4cdc0';
      alb.fillRect(cx - 12, archCy - voussoirOuter - 6, 24, 30);
      hgt.fillStyle = grayRgb(0.98);
      hgt.fillRect(cx - 12, archCy - voussoirOuter - 6, 24, 30);

      // Deep recessed granite reveal
      drawArchPath(alb, archR + 3, winBot + 2);
      alb.fillStyle = '#2d2a26';
      alb.fill();
      drawArchPath(hgt, archR + 3, winBot + 2);
      hgt.fillStyle = grayRgb(0.20);
      hgt.fill();
      drawArchPath(orm, archR + 3, winBot + 2);
      orm.fillStyle = ormRgb(0.0, 0.84, 0.0);
      orm.fill();

      // Recessed arched glass pane
      const glassR = archR - 6;
      drawArchPath(alb, glassR, winBot - 6);
      alb.fillStyle = '#20272e';
      alb.fill();
      drawArchPath(hgt, glassR, winBot - 6);
      hgt.fillStyle = grayRgb(0.08);
      hgt.fill();
      drawArchPath(orm, glassR, winBot - 6);
      orm.fillStyle = ormRgb(1.0, 0.14, 0.07);
      orm.fill();

      // Warm institutional Beaux-Arts golden interior glow
      drawArchPath(emi, glassR, winBot - 6);
      const eGrad = emi.createRadialGradient(cx, archCy + 35, 10, cx, archCy + 35, 120);
      eGrad.addColorStop(0, '#ffe09c');
      eGrad.addColorStop(0.65, '#d69d4c');
      eGrad.addColorStop(1, '#7a5222');
      emi.fillStyle = eGrad;
      emi.fill();

      // Classical dark bronze multi-pane grid + fanlight radial muntins
      const strokeMuntins = (
        target: CanvasRenderingContext2D,
        color: string,
        width: number
      ): void => {
        target.strokeStyle = color;
        target.lineWidth = width;
        // Impost horizontal bar
        target.beginPath();
        target.moveTo(cx - glassR, archCy);
        target.lineTo(cx + glassR, archCy);
        // Inner fanlight semicircle
        target.arc(cx, archCy, glassR * 0.45, Math.PI, 0, false);
        // Radial spokes
        for (let s = 1; s <= 3; s++) {
          const a = Math.PI + (s * Math.PI) / 4;
          target.moveTo(cx + Math.cos(a) * glassR * 0.45, archCy + Math.sin(a) * glassR * 0.45);
          target.lineTo(cx + Math.cos(a) * glassR, archCy + Math.sin(a) * glassR);
        }
        // Lower vertical & horizontal panes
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

      strokeMuntins(alb, '#2c2924', 4);
      strokeMuntins(hgt, grayRgb(0.36), 4);
      strokeMuntins(orm, ormRgb(0.0, 0.34, 0.78), 4);
      strokeMuntins(emi, '#000000', 4);

      // Granite sill bar
      alb.fillStyle = '#c8c1b4';
      alb.fillRect(winLeft - 10, winBot, winW + 20, 14);
      hgt.fillStyle = grayRgb(0.92);
      hgt.fillRect(winLeft - 10, winBot, winW + 20, 14);
      orm.fillStyle = ormRgb(0.0, 0.74, 0.0);
      orm.fillRect(winLeft - 10, winBot, winW + 20, 14);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0, 15, 0.05);
  applyRgbGrain(alb, S, fineNoise, 1, 14, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1, 18, orm);
  applyRoughnessGrain(orm, S, medNoise, 0, 14);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.8, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Style 5: Sleek Dark Reflective Midtown Commercial Glass & Black-Aluminum Skyscraper Facade
 * Authentic Times Square / Broadway corporate tower cladding (like 1515 Broadway & 7 Times Square
 * above the 8th floor): anodized matte-black aluminum curtain mullions, dark smoked shadow-box
 * spandrels, ultra-reflective smoked charcoal glass with warm modern office interiors (ORM R = 1.0).
 * Eliminates repetitive neon-wallpaper tiling so dedicated TimesSquareNeonSystem curved/angled
 * hero Jumbotrons & Broadway marquees shine with true photographic contrast against dark glass!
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

  // Anodized matte-black / charcoal aluminum curtain-wall structural frame base
  alb.fillStyle = '#171a20';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.56);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.31, 0.86);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  const rows = 4;
  const cols = 4;
  const rowH = S / rows; // 256px per story (matches STYLE_ATLAS_METRICS[5])
  const bayW = S / cols; // 256px per wide structural commercial bay
  const pierHalf = 14; // Primary extruded black-aluminum column fin
  const jambW = 12; // Recessed gasket/jamb reveal -> 26px (> pierStripU 0.025 = 25.6px) solid pier strip

  for (let row = 0; row < rows; row++) {
    const y0 = row * rowH;
    const spandrelH = 54;
    const winY = y0 + spandrelH;
    const winH = rowH - spandrelH - 6;

    // Dark smoked shadow-box floor-slab spandrel band with recessed graphite aluminum micro-louvers
    const spGrad = alb.createLinearGradient(0, y0, 0, y0 + spandrelH);
    spGrad.addColorStop(0, '#10141a');
    spGrad.addColorStop(0.28, '#1a212b');
    spGrad.addColorStop(0.66, '#141a22');
    spGrad.addColorStop(1, '#0e1116');
    alb.fillStyle = spGrad;
    alb.fillRect(0, y0, S, spandrelH);

    hgt.fillStyle = grayRgb(0.48);
    hgt.fillRect(0, y0, S, spandrelH);
    orm.fillStyle = ormRgb(0.0, 0.17, 0.34);
    orm.fillRect(0, y0, S, spandrelH);

    // Subtle dark brushed-aluminum architectural reveal line inside shadow-box spandrel
    const grooveY = y0 + Math.round(spandrelH * 0.62);
    alb.fillStyle = '#0b0d11';
    alb.fillRect(0, grooveY, S, 6);
    hgt.fillStyle = grayRgb(0.30);
    hgt.fillRect(0, grooveY, S, 6);
    orm.fillStyle = ormRgb(0.0, 0.44, 0.78);
    orm.fillRect(0, grooveY, S, 6);

    // Precision dark-gunmetal anodized aluminum horizontal transom caps
    const drawTransom = (ty: number, th: number): void => {
      const tGrad = alb.createLinearGradient(0, ty, 0, ty + th);
      tGrad.addColorStop(0, '#3a404c');
      tGrad.addColorStop(0.45, '#252932');
      tGrad.addColorStop(1, '#12151a');
      alb.fillStyle = tGrad;
      alb.fillRect(0, ty, S, th);
      hgt.fillStyle = grayRgb(0.78);
      hgt.fillRect(0, ty, S, th);
      orm.fillStyle = ormRgb(0.0, 0.27, 0.88);
      orm.fillRect(0, ty, S, th);
      emi.fillStyle = '#000000';
      emi.fillRect(0, ty, S, th);
    };
    drawTransom(y0, 5);
    drawTransom(y0 + spandrelH - 5, 5);
    drawTransom(y0 + rowH - 6, 6);

    // 4 wide executive smoked-glass curtain bays per floor (each split into twin architectural lites)
    for (let col = 0; col < cols; col++) {
      const bx = col * bayW;
      const gx = bx + pierHalf + jambW;
      const gw = bayW - (pierHalf + jambW) * 2;

      // Dark anodized recessed window frame jamb surround
      alb.fillStyle = '#12141a';
      alb.fillRect(bx + pierHalf, winY, bayW - pierHalf * 2, winH);
      hgt.fillStyle = grayRgb(0.40);
      hgt.fillRect(bx + pierHalf, winY, bayW - pierHalf * 2, winH);
      orm.fillStyle = ormRgb(0.0, 0.34, 0.82);
      orm.fillRect(bx + pierHalf, winY, bayW - pierHalf * 2, winH);

      // Twin high-rise low-E smoked charcoal glass lites per bay
      const subW = Math.floor(gw * 0.5);
      for (let sub = 0; sub < 2; sub++) {
        const lx = gx + sub * subW + (sub === 1 ? 2 : 0);
        const lw = sub === 0 ? subW - 2 : gw - subW - 2;
        const paneShift = (rng() - 0.5) * 9;

        // Deep smoked charcoal-navy reflective architectural glass base
        const gGrad = alb.createLinearGradient(lx, winY, lx, winY + winH);
        gGrad.addColorStop(
          0,
          `rgb(${clampByte(28 + paneShift)},${clampByte(38 + paneShift)},${clampByte(50 + paneShift)})`
        );
        gGrad.addColorStop(
          0.52,
          `rgb(${clampByte(20 + paneShift)},${clampByte(28 + paneShift)},${clampByte(38 + paneShift)})`
        );
        gGrad.addColorStop(
          1,
          `rgb(${clampByte(15 + paneShift)},${clampByte(21 + paneShift)},${clampByte(30 + paneShift)})`
        );
        alb.fillStyle = gGrad;
        alb.fillRect(lx, winY + 2, lw, winH - 4);

        // Subtle tempered-glass oil-canning cushion bulge for realistic skyline & neon mirror reflections
        const cGrad = hgt.createRadialGradient(
          lx + lw * 0.5,
          winY + winH * 0.5,
          8,
          lx + lw * 0.5,
          winY + winH * 0.5,
          winH * 0.62
        );
        const bulge = 0.20 + (rng() - 0.5) * 0.035;
        cGrad.addColorStop(0, grayRgb(bulge));
        cGrad.addColorStop(1, grayRgb(0.15));
        hgt.fillStyle = cGrad;
        hgt.fillRect(lx, winY + 2, lw, winH - 4);

        // Ultra-smooth reflective smoked low-E glass (R = 1.0 -> full 3D Interior Parallax + Sky/Neon Fresnel!)
        orm.fillStyle = ormRgb(1.0, 0.09 + rng() * 0.018, 0.20);
        orm.fillRect(lx, winY + 2, lw, winH - 4);

        // Warm modern Midtown executive office interior emissive base
        const eGrad = emi.createLinearGradient(lx, winY, lx, winY + winH);
        const tone = rng();
        if (tone < 0.58) {
          eGrad.addColorStop(0, '#ffe8b8');
          eGrad.addColorStop(0.36, '#e8bc72');
          eGrad.addColorStop(1, '#8c6734');
        } else if (tone < 0.86) {
          eGrad.addColorStop(0, '#fff4df');
          eGrad.addColorStop(0.36, '#dfd0b4');
          eGrad.addColorStop(1, '#867a64');
        } else {
          eGrad.addColorStop(0, '#e8f4ff');
          eGrad.addColorStop(0.38, '#bdd3ea');
          eGrad.addColorStop(1, '#6c8096');
        }
        emi.fillStyle = eGrad;
        emi.fillRect(lx, winY + 2, lw, winH - 4);
      }

      // Razor-crisp slender anodized black center sub-mullion & subtle upper transom hairline
      const midX = gx + subW;
      const transY = Math.round(winY + winH * 0.22);
      alb.fillStyle = '#20242c';
      alb.fillRect(midX - 2, winY, 4, winH);
      alb.fillRect(gx, transY - 1, gw, 3);
      hgt.fillStyle = grayRgb(0.58);
      hgt.fillRect(midX - 2, winY, 4, winH);
      hgt.fillRect(gx, transY - 1, gw, 3);
      orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
      orm.fillRect(midX - 2, winY, 4, winH);
      orm.fillRect(gx, transY - 1, gw, 3);
      emi.fillStyle = '#000000';
      emi.fillRect(midX - 2, winY, 4, winH);
      emi.fillRect(gx, transY - 1, gw, 3);
    }
  }

  // Proudly projecting vertical anodized matte-black aluminum structural mullions (c = 0..4)
  for (let col = 0; col <= cols; col++) {
    const mx = col * bayW;
    const drawBlackAluminumFin = (cx: number): void => {
      const fGrad = alb.createLinearGradient(cx - pierHalf, 0, cx + pierHalf, 0);
      fGrad.addColorStop(0, '#0f1116');
      fGrad.addColorStop(0.24, '#232730');
      fGrad.addColorStop(0.5, '#333946');
      fGrad.addColorStop(0.76, '#21252e');
      fGrad.addColorStop(1, '#0e1015');
      alb.fillStyle = fGrad;
      alb.fillRect(cx - pierHalf, 0, pierHalf * 2, S);

      // Subtle architectural center shadow flute on extruded column cap
      alb.fillStyle = '#11141a';
      alb.fillRect(cx - 1.5, 0, 3, S);

      hgt.fillStyle = grayRgb(0.92);
      hgt.fillRect(cx - pierHalf + 3, 0, pierHalf * 2 - 6, S);
      hgt.fillStyle = grayRgb(0.68);
      hgt.fillRect(cx - pierHalf, 0, 3, S);
      hgt.fillRect(cx + pierHalf - 3, 0, 3, S);

      orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
      orm.fillRect(cx - pierHalf, 0, pierHalf * 2, S);
      emi.fillStyle = '#000000';
      emi.fillRect(cx - pierHalf, 0, pierHalf * 2, S);
    };
    drawBlackAluminumFin(mx);
    if (col === 0) drawBlackAluminumFin(S);
  }

  applyRgbGrain(alb, S, fineNoise, 1, 4, 0.0);
  applyRoughnessGrain(orm, S, medNoise, 0, 7);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 3.6, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

/**
 * Ground-Floor Commercial Manhattan Podium (1024x1024)
 * Polished dark charcoal granite piers, bronze storefront mullions, classical cornice,
 * transom mezzanine windows, and warm glowing Manhattan ground-floor storefronts.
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

  // Dark polished Manhattan granite masonry base
  alb.fillStyle = '#2e3036';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.76);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.48, 0.06);
  orm.fillRect(0, 0, S, S);
  emi.fillStyle = '#000000';
  emi.fillRect(0, 0, S, S);

  // Large dressed polished granite blocks
  const rows = 12;
  const rH = S / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rH;
    const tone = (rng() - 0.5) * 10;
    alb.fillStyle = `rgb(${clampByte(46 + tone)},${clampByte(48 + tone)},${clampByte(54 + tone)})`;
    alb.fillRect(0, y, S, rH - 2);
    alb.fillStyle = '#1b1d22';
    alb.fillRect(0, y + rH - 2, S, 2);
    hgt.fillStyle = grayRgb(0.56);
    hgt.fillRect(0, y + rH - 2, S, 2);
  }

  // Stepped top entablature cornice molding
  const corniceH = 62;
  const cGrad = alb.createLinearGradient(0, 0, 0, corniceH);
  cGrad.addColorStop(0, '#5a5c62');
  cGrad.addColorStop(0.5, '#3f4248');
  cGrad.addColorStop(1, '#202227');
  alb.fillStyle = cGrad;
  alb.fillRect(0, 0, S, corniceH);
  hgt.fillStyle = grayRgb(0.95);
  hgt.fillRect(0, 0, S, corniceH - 8);
  orm.fillStyle = ormRgb(0.0, 0.44, 0.08);
  orm.fillRect(0, 0, S, corniceH);

  // Brushed brass/bronze architectural trim rail separating mezzanine from storefronts
  const trimY = 278;
  alb.fillStyle = '#7c6544';
  alb.fillRect(0, trimY, S, 18);
  hgt.fillStyle = grayRgb(0.90);
  hgt.fillRect(0, trimY, S, 18);
  orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
  orm.fillRect(0, trimY, S, 18);

  // Heavy granite sidewalk plinth base along bottom
  const plinthY = S - 76;
  alb.fillStyle = '#24262b';
  alb.fillRect(0, plinthY, S, 76);
  hgt.fillStyle = grayRgb(0.88);
  hgt.fillRect(0, plinthY, S, 76);
  orm.fillStyle = ormRgb(0.0, 0.40, 0.08);
  orm.fillRect(0, plinthY, S, 76);

  // 4 Grand Ground-Floor Storefront Bays + Upper Mezzanine Transoms
  const bays = 4;
  const bayW = S / bays; // 256
  const pierW = 28;

  for (let b = 0; b < bays; b++) {
    const bx = b * bayW;
    const gx = bx + pierW;
    const gw = bayW - pierW * 2;

    // Polished granite vertical piers framing storefront
    for (const px of [bx, bx + bayW - pierW]) {
      const pGrad = alb.createLinearGradient(px, 0, px + pierW, 0);
      pGrad.addColorStop(0, '#222429');
      pGrad.addColorStop(0.5, '#3b3e46');
      pGrad.addColorStop(1, '#222429');
      alb.fillStyle = pGrad;
      alb.fillRect(px, corniceH, pierW, S - corniceH);
      hgt.fillStyle = grayRgb(0.88);
      hgt.fillRect(px + 2, corniceH, pierW - 4, S - corniceH);
      orm.fillStyle = ormRgb(0.0, 0.36, 0.08);
      orm.fillRect(px, corniceH, pierW, S - corniceH);
    }

    // Upper mezzanine transom window (y = 84..256)
    const ty = 84;
    const th = 170;
    alb.fillStyle = '#20262e';
    alb.fillRect(gx, ty, gw, th);
    hgt.fillStyle = grayRgb(0.14);
    hgt.fillRect(gx, ty, gw, th);
    orm.fillStyle = ormRgb(1.0, 0.12, 0.07);
    orm.fillRect(gx, ty, gw, th);

    const teGrad = emi.createLinearGradient(gx, ty, gx, ty + th);
    teGrad.addColorStop(0, '#ffe3ab');
    teGrad.addColorStop(1, '#a87638');
    emi.fillStyle = teGrad;
    emi.fillRect(gx, ty, gw, th);

    // Mezzanine bronze mullions
    alb.fillStyle = '#5c4b34';
    alb.fillRect(gx + gw * 0.5 - 3, ty, 6, th);
    hgt.fillStyle = grayRgb(0.46);
    hgt.fillRect(gx + gw * 0.5 - 3, ty, 6, th);
    orm.fillStyle = ormRgb(0.0, 0.30, 0.85);
    orm.fillRect(gx + gw * 0.5 - 3, ty, 6, th);
    emi.fillStyle = '#000000';
    emi.fillRect(gx + gw * 0.5 - 3, ty, 6, th);

    // Grand warm glowing ground-floor storefront bay (y = 312..940)
    const sy = 312;
    const sh = plinthY - sy - 8;

    // Subtle dark architectural awning valance bar at top of storefront
    alb.fillStyle = b % 2 === 0 ? '#2b1e1c' : '#1b2730';
    alb.fillRect(gx - 2, sy - 16, gw + 4, 24);
    hgt.fillStyle = grayRgb(0.92);
    hgt.fillRect(gx - 2, sy - 16, gw + 4, 24);
    orm.fillStyle = ormRgb(0.0, 0.72, 0.05);
    orm.fillRect(gx - 2, sy - 16, gw + 4, 24);

    // Recessed storefront glass
    alb.fillStyle = '#29241e';
    alb.fillRect(gx, sy + 8, gw, sh - 8);
    hgt.fillStyle = grayRgb(0.10);
    hgt.fillRect(gx, sy + 8, gw, sh - 8);
    orm.fillStyle = ormRgb(1.0, 0.10, 0.06);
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
      seGrad.addColorStop(0, '#fff1c9');
      seGrad.addColorStop(0.55, '#f2b863');
      seGrad.addColorStop(1, '#9e6224');
    } else {
      seGrad.addColorStop(0, '#fff7e6');
      seGrad.addColorStop(0.55, '#e8c488');
      seGrad.addColorStop(1, '#8c6b3b');
    }
    emi.fillStyle = seGrad;
    emi.fillRect(gx, sy + 8, gw, sh - 8);

    // Brass storefront glass-door vertical & horizontal mullions
    const doorX1 = Math.round(gx + gw * 0.34);
    const doorX2 = Math.round(gx + gw * 0.66);
    const transY = Math.round(sy + sh * 0.24);
    alb.fillStyle = '#6c583c';
    alb.fillRect(doorX1 - 3, sy + 8, 6, sh - 8);
    alb.fillRect(doorX2 - 3, sy + 8, 6, sh - 8);
    alb.fillRect(gx, transY - 3, gw, 6);
    hgt.fillStyle = grayRgb(0.48);
    hgt.fillRect(doorX1 - 3, sy + 8, 6, sh - 8);
    hgt.fillRect(doorX2 - 3, sy + 8, 6, sh - 8);
    hgt.fillRect(gx, transY - 3, gw, 6);
    orm.fillStyle = ormRgb(0.0, 0.28, 0.88);
    orm.fillRect(doorX1 - 3, sy + 8, 6, sh - 8);
    orm.fillRect(doorX2 - 3, sy + 8, 6, sh - 8);
    orm.fillRect(gx, transY - 3, gw, 6);
    emi.fillStyle = '#000000';
    emi.fillRect(doorX1 - 3, sy + 8, 6, sh - 8);
    emi.fillRect(doorX2 - 3, sy + 8, 6, sh - 8);
    emi.fillRect(gx, transY - 3, gw, 6);
  }

  applyRgbGrain(alb, S, fineNoise, 1, 9, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1, 10, orm);
  applyRoughnessGrain(orm, S, medNoise, 0, 12);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.4, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
    emissive: configureTexture(emiC, THREE.SRGBColorSpace, registry),
  };
}

// ============================================================================
// Procedural PBR Street, Roof, Park & Spire Surface Generators
// ============================================================================

/**
 * Dark wet-reactive Manhattan Asphalt (1024x1024)
 * Fine basalt/quartz aggregate, tire-track polish lanes, tar-sealed thermal cracks,
 * subtle weathered crosswalk/lane mineral grit.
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

  // Direct pixel pass for crisp multi-scale asphalt mineral aggregate
  const albImg = alb.createImageData(S, S);
  const hgtImg = hgt.createImageData(S, S);
  const ormImg = orm.createImageData(S, S);
  const ad = albImg.data;
  const hd = hgtImg.data;
  const od = ormImg.data;

  for (let y = 0; y < S; y++) {
    const nyF = ((y << 1) & 255) << 8;
    const nyM = (y & 255) << 8;
    const nyL = ((y >> 2) & 255) << 8;
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const f = fineNoise[nyF | ((x << 1) & 255)];
      const m = medNoise[nyM | (x & 255)];
      const l = macroNoise[nyL | ((x >> 2) & 255)];

      // Subtle longitudinal Manhattan wheel-track wear & faint lane/crosswalk grit
      const uNorm = x / S;
      const wheelTrack =
        Math.exp(-Math.pow((uNorm - 0.28) * 11, 2)) +
        Math.exp(-Math.pow((uNorm - 0.72) * 11, 2));
      const gritBand = 0.5 + 0.5 * Math.sin(uNorm * Math.PI * 8.0) * 0.25;

      // Occasional crisp light-quartz mineral pebble speck
      const pebble = f > 0.76 ? (f - 0.76) * 145 : 0;
      const base = 37 + (l - 0.5) * 16 + (m - 0.5) * 14 + (f - 0.5) * 20 - wheelTrack * 7 + pebble;
      const idx = (row + x) << 2;

      ad[idx] = clampByte(base * 0.98 + gritBand * 2);
      ad[idx + 1] = clampByte(base + gritBand * 2);
      ad[idx + 2] = clampByte(base * 1.05 + gritBand * 2);
      ad[idx + 3] = 255;

      const hVal = clampByte(126 + (f - 0.5) * 90 + (m - 0.5) * 44 - wheelTrack * 12 + pebble * 0.4);
      hd[idx] = hVal;
      hd[idx + 1] = hVal;
      hd[idx + 2] = hVal;
      hd[idx + 3] = 255;

      // Dry roughness ~0.82, slightly polished in wheel tracks (~0.66)
      const rough = clampByte((0.84 - wheelTrack * 0.16 + (m - 0.5) * 0.12 - (f > 0.76 ? 0.08 : 0)) * 255);
      od[idx] = 0;
      od[idx + 1] = rough;
      od[idx + 2] = 6;
      od[idx + 3] = 255;
    }
  }
  alb.putImageData(albImg, 0, 0);
  hgt.putImageData(hgtImg, 0, 0);
  orm.putImageData(ormImg, 0, 0);

  // Subtle weathered lane grit streaks & faint worn crosswalk abrasion marks
  alb.save();
  alb.globalAlpha = 0.055;
  alb.fillStyle = '#c8c4b8';
  for (let i = 0; i < 6; i++) {
    const lx = 70 + i * 168;
    alb.fillRect(lx, 0, 48, S);
  }
  alb.restore();

  // Realistic NYC tar-sealed thermal cracks (slightly raised glossy black bitumen ribbons)
  const drawTarCrack = (startX: number, startY: number, steps: number, angle: number): void => {
    let cx = startX;
    let cy = startY;
    let a = angle;
    const pts: Array<[number, number]> = [[cx, cy]];
    for (let i = 0; i < steps; i++) {
      a += (rng() - 0.5) * 0.55;
      cx += Math.cos(a) * 18;
      cy += Math.sin(a) * 18;
      pts.push([cx, cy]);
    }
    const strokeWrapped = (
      target: CanvasRenderingContext2D,
      style: string,
      width: number
    ): void => {
      target.strokeStyle = style;
      target.lineWidth = width;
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
    strokeWrapped(alb, 'rgba(14,15,18,0.72)', 5.5);
    strokeWrapped(hgt, grayRgb(0.58), 5.0);
    strokeWrapped(orm, ormRgb(0.0, 0.44, 0.04), 5.5);
  };

  for (let c = 0; c < 6; c++) {
    drawTarCrack(rng() * S, rng() * S, 16 + Math.floor(rng() * 14), rng() * Math.PI * 2);
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 3.6, registry),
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
  alb.fillStyle = '#53514b';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.26);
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
      const v = (rng() - 0.5) * 18;
      alb.fillStyle = `rgb(${clampByte(147 + v)},${clampByte(144 + v)},${clampByte(137 + v)})`;
      alb.fillRect(x + 3, y + 3, slab - 6, slab - 6);

      // Subtle bevel edge brightening + slight urban grime along joint borders
      alb.strokeStyle = 'rgba(72,68,62,0.22)';
      alb.lineWidth = 4;
      alb.strokeRect(x + 5, y + 5, slab - 10, slab - 10);

      hgt.fillStyle = grayRgb(0.76 + (rng() - 0.5) * 0.04);
      hgt.fillRect(x + 3, y + 3, slab - 6, slab - 6);

      orm.fillStyle = ormRgb(0.0, 0.85 + (rng() - 0.5) * 0.06, 0.0);
      orm.fillRect(x + 3, y + 3, slab - 6, slab - 6);
    }
  }

  // Dressed granite curb edge band along bottom edge (tiles cleanly along curb length)
  const curbH = 26;
  alb.fillStyle = '#7e7c76';
  alb.fillRect(0, S - curbH, S, curbH);
  alb.fillStyle = '#9a9790';
  alb.fillRect(0, S - curbH, S, 4);
  hgt.fillStyle = grayRgb(0.88);
  hgt.fillRect(0, S - curbH + 2, S, curbH - 2);
  hgt.fillStyle = grayRgb(0.32);
  hgt.fillRect(0, S - curbH - 2, S, 4);
  orm.fillStyle = ormRgb(0.0, 0.72, 0.0);
  orm.fillRect(0, S - curbH, S, curbH);

  // Fine broom-brushed concrete mineral grain
  applyRgbGrain(alb, S, medNoise, 0, 15, 0.05);
  applyRgbGrain(alb, S, fineNoise, 1, 14, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1, 18);
  applyRoughnessGrain(orm, S, medNoise, 0, 16);

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 3.8, registry),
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
    const nyM = (y & 255) << 8;
    const nyL = ((y >> 1) & 255) << 8;
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const f = fineNoise[nyF | ((x << 1) & 255)];
      const m = medNoise[nyM | (x & 255)];
      const l = macroNoise[nyL | ((x >> 1) & 255)];

      // Ballast gravel over dark weathered bitumen roof membrane
      const gravel = f > 0.62 ? (f - 0.62) * 85 : 0;
      const base = 58 + (l - 0.5) * 24 + (m - 0.5) * 20 + (f - 0.5) * 26 + gravel;
      const idx = (row + x) << 2;

      ad[idx] = clampByte(base * 1.02);
      ad[idx + 1] = clampByte(base);
      ad[idx + 2] = clampByte(base * 0.97);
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
    alb.fillStyle = 'rgba(20,21,24,0.68)';
    alb.fillRect(0, sy, S, 7);
    alb.fillStyle = 'rgba(92,94,98,0.22)';
    alb.fillRect(0, sy - 2, S, 2);

    hgt.fillStyle = grayRgb(0.76);
    hgt.fillRect(0, sy, S, 5);
    hgt.fillStyle = grayRgb(0.40);
    hgt.fillRect(0, sy + 5, S, 3);

    // Smooth glossy tar bead at seam
    orm.fillStyle = ormRgb(0.0, 0.48, 0.04);
    orm.fillRect(0, sy, S, 7);
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 4.0, registry),
    orm: configureTexture(ormC, THREE.NoColorSpace, registry),
  };
}

/**
 * Photographic Organic Central Park Meadow Turf (512x512)
 * Deep emerald woodland-edge fescue, natural sun-warmed olive patches, subtle loamy thatch
 * underlayer, and seamlessly wrapped dappled multi-tone meadow blades (zero neon green!).
 */
function generateParkGrass(
  fineNoise: Float32Array,
  medNoise: Float32Array,
  macroNoise: Float32Array,
  registry: Set<THREE.Texture>
): SurfaceTextureBundle {
  const S = 512;
  const rng = mulberry32(1858);
  const { canvas: albC, ctx: alb } = createCanvas2D(S);
  const { canvas: hgtC, ctx: hgt } = createCanvas2D(S);
  const { canvas: ormC, ctx: orm } = createCanvas2D(S);

  // Organic multi-tone Central Park meadow soil, deep emerald moss & olive fescue underlayer
  const albImg = alb.createImageData(S, S);
  const hgtImg = hgt.createImageData(S, S);
  const ormImg = orm.createImageData(S, S);
  const ad = albImg.data;
  const hd = hgtImg.data;
  const od = ormImg.data;

  for (let y = 0; y < S; y++) {
    const nyF = ((y << 1) & 255) << 8;
    const nyM = (y & 255) << 8;
    const nyL = ((y >> 1) & 255) << 8;
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const f = fineNoise[nyF | ((x << 1) & 255)];
      const m = medNoise[nyM | (x & 255)];
      const l = macroNoise[nyL | ((x >> 1) & 255)];

      // Blend organically between deep shaded emerald clover and sun-warmed olive meadow
      const oliveBlend = Math.max(0, Math.min(1, (l - 0.36) * 2.1 + (m - 0.5) * 0.65));
      const thatch = m < 0.34 ? (0.34 - m) * 2.4 : 0.0;

      // Deep emerald base (~33, 59, 25) -> warm natural olive (~65, 77, 36) + subtle earthy loam
      let r = 34 + oliveBlend * 32 + thatch * 20 + (m - 0.5) * 16 + (f - 0.5) * 14;
      let g = 60 + oliveBlend * 18 - thatch * 10 + (m - 0.5) * 20 + (f - 0.5) * 16;
      let b = 25 + oliveBlend * 11 + thatch * 6 + (m - 0.5) * 10 + (f - 0.5) * 8;

      // Subtle dappled micro-shade pockets
      const dapple = 0.88 + 0.24 * Math.max(0, Math.min(1, l * 0.6 + m * 0.4));
      r *= dapple;
      g *= dapple;
      b *= dapple;

      const idx = (row + x) << 2;
      ad[idx] = clampByte(r);
      ad[idx + 1] = clampByte(g);
      ad[idx + 2] = clampByte(b);
      ad[idx + 3] = 255;

      const hv = clampByte(112 + (f - 0.5) * 78 + (m - 0.5) * 54 - thatch * 32);
      hd[idx] = hv;
      hd[idx + 1] = hv;
      hd[idx + 2] = hv;
      hd[idx + 3] = 255;

      od[idx] = 0;
      od[idx + 1] = clampByte((0.85 + oliveBlend * 0.05 + thatch * 0.08 + (m - 0.5) * 0.09) * 255);
      od[idx + 2] = 0;
      od[idx + 3] = 255;
    }
  }
  alb.putImageData(albImg, 0, 0);
  hgt.putImageData(hgtImg, 0, 0);
  orm.putImageData(ormImg, 0, 0);

  // Soft seamlessly-wrapped dappled emerald & olive-clover organic meadow patches
  for (let p = 0; p < 34; p++) {
    const px = rng() * S;
    const py = rng() * S;
    const rad = 24 + rng() * 54;
    const isDarkEmerald = rng() < 0.52;
    const patchRgb = isDarkEmerald ? '22, 44, 18' : '78, 84, 38';
    const alpha = isDarkEmerald ? 0.14 + rng() * 0.14 : 0.12 + rng() * 0.12;

    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const cx = px + ox;
        const cy = py + oy;
        if (cx + rad < 0 || cx - rad > S || cy + rad < 0 || cy - rad > S) continue;
        const grad = alb.createRadialGradient(cx, cy, rad * 0.1, cx, cy, rad);
        grad.addColorStop(0, `rgba(${patchRgb},${alpha.toFixed(3)})`);
        grad.addColorStop(1, `rgba(${patchRgb},0)`);
        alb.fillStyle = grad;
        alb.beginPath();
        alb.arc(cx, cy, rad, 0, Math.PI * 2);
        alb.fill();
      }
    }
  }

  // Seamless layered photographic grass-blade tufts (deep emerald shade, olive midtones, sparse dry thatch)
  const shadePalettes = ['#1c3816', '#24421c', '#2c4c21', '#354823'];
  const midPalettes = ['#345424', '#41612a', '#4d672f', '#596b34', '#667139'];
  const dryPalettes = ['#757343', '#6b673c', '#807a49'];

  alb.lineWidth = 1.2;
  hgt.lineWidth = 1.2;

  for (let i = 0; i < 8500; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const len = 3.5 + rng() * 8.5;
    const ang = -Math.PI * 0.5 + (rng() - 0.5) * 2.4;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;

    const layer = rng();
    const col =
      layer < 0.42
        ? shadePalettes[Math.floor(rng() * shadePalettes.length)]
        : layer < 0.90
          ? midPalettes[Math.floor(rng() * midPalettes.length)]
          : dryPalettes[Math.floor(rng() * dryPalettes.length)];
    const hShade = grayRgb(layer < 0.42 ? 0.42 + rng() * 0.24 : 0.58 + rng() * 0.34);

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
    if (x + dx < 0 || x < 12) drawBlade(S, 0);
    if (x + dx > S || x > S - 12) drawBlade(-S, 0);
    if (y + dy < 0 || y < 12) drawBlade(0, S);
    if (y + dy > S || y > S - 12) drawBlade(0, -S);
  }

  return {
    albedo: configureTexture(albC, THREE.SRGBColorSpace, registry),
    normal: heightCanvasToNormalTexture(hgtC, 3.6, registry),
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

  // Mortar bed
  alb.fillStyle = '#5c5850';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.28);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.92, 0.0);
  orm.fillRect(0, 0, S, S);

  // Running-bond Manhattan bluestone & warm sandstone plaza pavers
  const rows = 8;
  const cols = 4;
  const rH = S / rows;
  const cW = S / cols;

  for (let r = 0; r < rows; r++) {
    const y = r * rH;
    const off = (r & 1) === 1 ? cW * 0.5 : 0;
    for (let c = -1; c <= cols; c++) {
      const x = c * cW + off;
      const warmStone = rng() < 0.55;
      const v = (rng() - 0.5) * 20;
      const red = (warmStone ? 148 : 126) + v;
      const grn = (warmStone ? 138 : 126) + v * 0.95;
      const blu = (warmStone ? 123 : 124) + v * 0.9;

      alb.fillStyle = `rgb(${clampByte(red)},${clampByte(grn)},${clampByte(blu)})`;
      alb.fillRect(x + 2.5, y + 2.5, cW - 5, rH - 5);

      // Subtle dressed stone bevel
      alb.strokeStyle = 'rgba(255,248,236,0.14)';
      alb.lineWidth = 2;
      alb.strokeRect(x + 3.5, y + 3.5, cW - 7, rH - 7);

      hgt.fillStyle = grayRgb(0.76 + (rng() - 0.5) * 0.06);
      hgt.fillRect(x + 3, y + 3, cW - 6, rH - 6);
      orm.fillStyle = ormRgb(0.0, 0.78 + (rng() - 0.5) * 0.08, 0.0);
      orm.fillRect(x + 2.5, y + 2.5, cW - 5, rH - 5);
    }
  }

  applyRgbGrain(alb, S, medNoise, 0, 14, 0.08);
  applyRgbGrain(alb, S, fineNoise, 1, 13, 0.0);
  applyHeightGrain(hgt, S, fineNoise, 1, 16);
  applyRoughnessGrain(orm, S, medNoise, 0, 14);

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

  alb.fillStyle = '#cdd4dc';
  alb.fillRect(0, 0, S, S);
  hgt.fillStyle = grayRgb(0.60);
  hgt.fillRect(0, 0, S, S);
  orm.fillStyle = ormRgb(0.0, 0.24, 0.94);
  orm.fillRect(0, 0, S, S);

  // Fine directional vertical brushed metal sheen
  for (let x = 0; x < S; x++) {
    const n = (fineNoise[(x & 255) | (((x * 7) & 255) << 8)] - 0.5) * 18;
    alb.fillStyle = `rgb(${clampByte(205 + n)},${clampByte(212 + n)},${clampByte(220 + n)})`;
    alb.fillRect(x, 0, 1, S);

    const rv = 0.23 + (rng() - 0.5) * 0.08;
    orm.fillStyle = ormRgb(0.0, rv, 0.94);
    orm.fillRect(x, 0, 1, S);

    hgt.fillStyle = grayRgb(0.60 + (rng() - 0.5) * 0.05);
    hgt.fillRect(x, 0, 1, S);
  }

  // Cladding panel seams & subtle flush rivets
  for (let y = 0; y < S; y += 128) {
    alb.fillStyle = '#7e8690';
    alb.fillRect(0, y, S, 2);
    hgt.fillStyle = grayRgb(0.32);
    hgt.fillRect(0, y, S, 2);
    orm.fillStyle = ormRgb(0.0, 0.44, 0.85);
    orm.fillRect(0, y, S, 2);

    for (let rx = 16; rx < S; rx += 32) {
      alb.fillStyle = '#b4bcc6';
      alb.fillRect(rx - 2, y + 6, 4, 4);
      hgt.fillStyle = grayRgb(0.76);
      hgt.fillRect(rx - 2, y + 6, 4, 4);
    }
  }
  for (let x = 0; x < S; x += 128) {
    alb.fillStyle = '#858d97';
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
// Shared GLSL Snippets & Custom PBR onBeforeCompile Shader Hooks
// ============================================================================

const WORLD_POS_VERT_DECL = /* glsl */ `
#include <common>
varying vec3 vArchWorldPos;
varying vec3 vArchWorldNormal;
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

// Lightweight shared surface helpers (used by ground, grass, and building shaders — zero parallax bloat!)
const ARCH_GLSL_SURFACE_HELPERS = /* glsl */ `
varying vec3 vArchWorldPos;
varying vec3 vArchWorldNormal;

uniform float uTime;
uniform float uWetness;
uniform float uQualityTier;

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
`;

// Facade-only 3D parallax room-box helpers (ONLY compiled into building/podium shaders, never ground/grass/metal!)
const ARCH_GLSL_PARALLAX_HELPERS = /* glsl */ `
uniform float uNightEmissive;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyAmbientColor;
uniform vec3 uCameraPos;

// Strictly GLSL ES spec-compliant inverted smoothstep (edge0 < edge1 guaranteed on Adreno 740)
float archRevSmoothstep( float lo, float hi, float x ) {
  return 1.0 - smoothstep( lo, hi, x );
}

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
 *   - PC tier (uQualityTier >= 0.5): exact tangent-space ray-box intersection + mid-room layer + blinds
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

  // Non-linear daytime-to-night interior curve:
  //   daytime (uNightEmissive < 0.35): deeply recessed dark-to-mid offices behind Fresnel sky/sun glare
  //   dusk -> night (0.35 -> 1.0): warm amber & executive office rooms glow dramatically!
  float nightBase = smoothstep( 0.05, 1.0, uNightEmissive );
  float nightRamp = nightBase > 1e-4 ? pow( max( 1e-4, nightBase ), 1.48 ) : 0.0;
  float dayFactor = 1.0 - smoothstep( 0.14, 0.62, uNightEmissive );

  float effectiveOcc = occupancy * mix( 0.30, 1.0, smoothstep( 0.26, 0.84, uNightEmissive ) );
  float isLit = smoothstep( 1.0 - effectiveOcc - 0.06, 1.0 - effectiveOcc + 0.28, suiteLit );
  isLit *= ( 0.58 + 0.42 * rBright );

  // Subtle daytime interior variance (never blows out into bright white checkerboard squares!)
  float dayOfficeSubtle = smoothstep( 0.58, 0.96, suiteLit ) * ( styleId >= 1.5 ? 0.052 : 0.026 ) * dayFactor;
  float podiumAlways = step( 5.5, styleId ) * mix( 0.14, 0.48, smoothstep( 0.12, 0.72, uNightEmissive ) );
  // Subtle lower commercial podium glow ONLY on lower floors of Style 5 Times Square Midtown towers
  float timesSqPodium = ( abs( styleId - 5.0 ) < 0.25 )
    ? ( 1.0 - smoothstep( 10.0, 26.0, worldY ) ) * mix( 0.07, 0.34, smoothstep( 0.15, 0.75, uNightEmissive ) ) * ( 0.55 + 0.45 * suiteLit )
    : 0.0;

  float lightPower = max( isLit * nightRamp, max( dayOfficeSubtle, max( podiumAlways, timesSqPodium ) ) );

  // Physically dark-to-mid recessed interior ambient bounce behind exterior architectural glazing
  float ambientFloor = 0.022 + 0.024 * dayFactor;
  vec3 recessedTint = ( styleId < 1.5 || abs( styleId - 4.0 ) < 0.25 )
    ? vec3( 0.42, 0.39, 0.36 )
    : vec3( 0.30, 0.38, 0.46 );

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

  // Gently warm daytime/golden-hour office accents so glass towers never look chalky white in warm sunlight
  lightCol = mix( lightCol, vec3( 1.0, 0.84, 0.60 ), dayFactor * 0.40 );

  vec3 roomLight = recessedTint * ambientFloor + lightCol * ( lightPower * 1.18 );

  // Far-skyline fast LOD fallback (zero aliasing & seamless tonal match with close parallax)
  vec3 farFallback =
    ( recessedTint * ( ambientFloor * 0.85 ) + lightCol * ( lightPower * 0.92 ) ) *
    mix( vec3( 1.0 ), clamp( emissiveTex * 1.05 + 0.18, 0.25, 1.30 ), 0.30 );

  vec3 outColor = farFallback;

  if ( parallaxLod >= 0.01 && parallaxStrength >= 0.01 ) {
    // Incoming view ray from eye INTO the window in view space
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
      ) * ( baseDepth * 0.26 * parallaxStrength );
      vec2 pUv = clamp( roomUV + fastOffset, 0.0, 1.0 );

      float vertGrad = 0.46 + 0.58 * smoothstep( 0.04, 0.92, pUv.y );
      float frameAO =
        ( 0.58 + 0.42 * smoothstep( 0.0, 0.14, pUv.x ) * archRevSmoothstep( 0.86, 1.0, pUv.x ) ) *
        ( 0.62 + 0.38 * smoothstep( 0.0, 0.14, pUv.y ) );
      float ceilStrip =
        smoothstep( 0.74, 0.94, pUv.y ) *
        ( 0.45 + 0.35 * smoothstep( 0.15, 0.5, 1.0 - abs( pUv.x - 0.5 ) * 2.0 ) );

      vec3 fastCol = roomLight * vertGrad * frameAO;
      fastCol += lightCol * ceilStrip * ( lightPower * 0.85 );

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

      float roomDepth = baseDepth * ( 0.78 + 0.44 * rDepthVar );
      vec3 rDir = vec3( rayTS.x / max( roomAspect, 0.5 ), rayTS.y, rayTS.z );

      float tX = rDir.x > 1e-4 ? ( 1.0 - roomUV.x ) / rDir.x : ( rDir.x < -1e-4 ? -roomUV.x / rDir.x : 1e5 );
      float tY = rDir.y > 1e-4 ? ( 1.0 - roomUV.y ) / rDir.y : ( rDir.y < -1e-4 ? -roomUV.y / rDir.y : 1e5 );
      float tZ = -roomDepth / rDir.z;

      float tHit = min( min( tX, tY ), tZ );
      vec3 hitPos = vec3( roomUV, 0.0 ) + rDir * tHit;
      float zNorm = clamp( -hitPos.z / roomDepth, 0.0, 1.0 );

      // Base interior surface albedo & emissive fixture shading
      vec3 roomWallTint = styleId < 0.5
        ? mix( vec3( 0.78, 0.68, 0.58 ), vec3( 0.65, 0.54, 0.46 ), rLayout )
        : mix( vec3( 0.72, 0.75, 0.78 ), vec3( 0.84, 0.80, 0.74 ), rLayout );

      vec3 surfCol = roomWallTint;
      float fixtureGlow = 0.0;
      float cornerAO = 1.0;

      if ( tY <= tX && tY < tZ ) {
        if ( rDir.y > 0.0 ) {
          // CEILING (crucial when swinging low & looking up at Manhattan towers!)
          vec2 ceilUv = vec2( hitPos.x, zNorm );
          surfCol = vec3( 0.78, 0.79, 0.80 );
          if ( styleId < 0.5 ) {
            // Pre-War plaster ceiling with central warm pendant/chandelier glow
            float dCenter = length( ceilUv - vec2( 0.5, 0.45 ) );
            fixtureGlow = archRevSmoothstep( 0.05, 0.28, dCenter ) * 1.45;
          } else if ( styleId > 5.5 ) {
            // Storefront recessed retail track spotlight rows
            vec2 spotGrid = fract( ceilUv * vec2( 3.0, 2.0 ) ) - 0.5;
            fixtureGlow = archRevSmoothstep( 0.08, 0.26, length( spotGrid ) ) * 1.85;
          } else {
            // Office recessed architectural linear LED / fluorescent troffer grid
            vec2 trof = abs( fract( ceilUv * vec2( 2.0, 3.0 ) ) - 0.5 );
            float panel = archRevSmoothstep( 0.26, 0.34, trof.x ) * archRevSmoothstep( 0.14, 0.24, trof.y );
            fixtureGlow = panel * 1.72;
          }
          cornerAO = smoothstep( 0.0, 0.14, ceilUv.x ) * archRevSmoothstep( 0.86, 1.0, ceilUv.x ) * archRevSmoothstep( 0.84, 1.0, zNorm );
        } else {
          // FLOOR SLAB (crucial when diving or perched high looking down!)
          vec2 flrUv = vec2( hitPos.x, zNorm );
          vec3 floorMat = styleId < 0.5 ? vec3( 0.44, 0.30, 0.20 ) : vec3( 0.34, 0.36, 0.39 );
          // Subtle office carpet / desk grid footprints
          vec2 deskCell = fract( flrUv * vec2( 2.0, 2.0 ) );
          float deskShadow = step( 0.25, deskCell.x ) * step( deskCell.x, 0.72 ) * step( 0.30, deskCell.y ) * step( deskCell.y, 0.68 );
          surfCol = floorMat * mix( 1.0, 0.62, deskShadow * ( styleId > 1.5 ? 0.65 : 0.35 ) );
          // Overhead light pool on floor
          float lightPool = archRevSmoothstep( 0.05, 0.65, length( flrUv - vec2( 0.5, 0.42 ) ) );
          surfCol *= ( 0.65 + 0.55 * lightPool );
          cornerAO = smoothstep( 0.0, 0.12, flrUv.x ) * archRevSmoothstep( 0.88, 1.0, flrUv.x ) * archRevSmoothstep( 0.82, 1.0, zNorm );
        }
      } else if ( tZ <= tX ) {
        // BACK WALL
        vec2 bw = clamp( hitPos.xy, 0.0, 1.0 );
        // Architectural wainscoting / office partition horizontal band
        float lowerWall = archRevSmoothstep( 0.33, 0.36, bw.y );
        surfCol = mix( roomWallTint, roomWallTint * 0.64, lowerWall );
        // Framed art / interior doorway / glass conference partition silhouette
        float doorMask = step( 0.56, bw.x ) * step( bw.x, 0.80 ) * step( bw.y, 0.74 );
        surfCol = mix( surfCol, roomWallTint * 0.48, doorMask * step( 0.45, rLayout ) );
        // Subtle backlit desk monitor / wall sconce accent
        float accent = archRevSmoothstep( 0.03, 0.14, length( bw - vec2( 0.28 + 0.35 * rTemp, 0.42 ) ) );
        fixtureGlow = accent * ( styleId >= 2.0 ? 0.55 : 0.35 ) * step( 0.38, rLayout );
        // Vertical gradient from ceiling light downward
        surfCol *= ( 0.52 + 0.62 * smoothstep( 0.0, 0.92, bw.y ) );
        cornerAO =
          ( 0.58 + 0.42 * smoothstep( 0.0, 0.14, bw.x ) * archRevSmoothstep( 0.86, 1.0, bw.x ) ) *
          ( 0.62 + 0.38 * smoothstep( 0.0, 0.14, bw.y ) * archRevSmoothstep( 0.88, 1.0, bw.y ) );
      } else {
        // LEFT / RIGHT SIDE WALLS
        vec2 sw = vec2( zNorm, clamp( hitPos.y, 0.0, 1.0 ) );
        surfCol = roomWallTint * 0.84;
        // Bookshelf / cubicle / office partition ribs receding into depth
        float ribs = smoothstep( 0.78, 0.88, abs( sin( sw.x * 12.56 ) ) );
        surfCol *= mix( 1.0, 0.72, ribs * step( 0.35, rLayout ) * step( sw.y, 0.68 ) );
        surfCol *= ( 0.50 + 0.60 * smoothstep( 0.0, 0.90, sw.y ) );
        cornerAO = ( 0.62 + 0.38 * archRevSmoothstep( 0.82, 1.0, sw.x ) ) * ( 0.66 + 0.34 * smoothstep( 0.0, 0.14, sw.y ) );
      }

      // Intermediate mid-room depth plane (structural column / partition silhouette for multi-layer parallax)
      float midT = ( -0.38 * roomDepth ) / rDir.z;
      float midOcc = 0.0;
      if ( midT < tHit && rLayout > 0.32 ) {
        vec2 midP = roomUV + rDir.xy * midT;
        if ( midP.x > 0.0 && midP.x < 1.0 && midP.y > 0.0 && midP.y < 1.0 ) {
          float colX = 0.25 + 0.50 * rTemp;
          float pillar = archRevSmoothstep( 0.045, 0.065, abs( midP.x - colX ) );
          float deskDiv = archRevSmoothstep( 0.31, 0.34, midP.y ) * step( 0.2, midP.x ) * step( midP.x, 0.85 );
          midOcc = max( pillar * ( styleId >= 2.0 ? 0.72 : 0.42 ), deskDiv * 0.48 );
        }
      }

      // Depth attenuation & interior radiance composition (fixtures ONLY glow when room is actually lit!)
      float depthAtten = mix( 1.0, 0.62, zNorm * 0.85 );
      vec3 interiorCol = surfCol * roomLight * ( 0.42 + 0.58 * cornerAO ) * depthAtten;
      interiorCol += lightCol * fixtureGlow * ( lightPower * 1.22 );
      interiorCol = mix( interiorCol, roomLight * vec3( 0.14, 0.15, 0.17 ), midOcc );

      // Window blinds / Pre-War curtains just behind the exterior glass plane (z = 0)
      // Physically shaded dark-to-mid when unlit in daylight, softly backlit when lit at night!
      if ( styleId < 0.5 ) {
        float curtainEdge = archRevSmoothstep( 0.04, 0.24, min( roomUV.x, 1.0 - roomUV.x ) ) * step( 0.35, rBlind );
        float shadeDrop = step( 1.0 - rBlind * 0.42, roomUV.y ) * step( 0.50, rBlind );
        float fabric = max( curtainEdge * 0.65, shadeDrop * 0.55 );
        vec3 translucent = recessedTint * ( 0.045 + 0.045 * dayFactor ) + lightCol * ( lightPower * 0.56 );
        interiorCol = mix( interiorCol, translucent, fabric );
      } else if ( styleId < 3.5 || abs( styleId - 5.0 ) < 0.25 ) {
        // Office horizontal venetian / roller blinds pulled down to varied heights
        float blindH = rBlind > 0.44 ? ( rBlind - 0.44 ) * 0.84 : 0.0;
        if ( roomUV.y > 1.0 - blindH ) {
          float slats = 0.74 + 0.26 * sin( roomUV.y * 140.0 );
          vec3 blindCol = ( recessedTint * ( 0.042 + 0.046 * dayFactor ) + lightCol * ( lightPower * 0.44 ) ) * slats;
          interiorCol = mix( interiorCol, blindCol, 0.70 );
        }
      }

      // Harmonize gently with authored emissive window shading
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
}

/**
 * Unified Building & Podium Shader Hook (Styles 0..5 + Podium)
 * Compiled once and reused across all 7 facade materials via customProgramCacheKey = 'arch-facade-parallax-v2'.
 * Combines physically-grounded Sky/Sun Fresnel architectural glazing glare, daytime dark-to-mid recessed
 * interior control, night office bloom, and PC vs. Quest 3S Mobile VR quality tiering.
 */
function attachBuildingParallaxShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms,
  cfg: BuildingShaderConfig
): void {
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

  material.customProgramCacheKey = () => 'arch-facade-parallax-v2';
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
#if defined( USE_MAP ) && defined( USE_ROUGHNESSMAP ) && defined( USE_NORMALMAP_TANGENTSPACE )
{
  float glassMask = smoothstep( 0.55, 0.88, texelRoughness.r );
  vec2 wSeed = archWallSeed( vArchWorldPos, vArchWorldNormal );
  float bldgRand = archHash21( wSeed * 3.17 );

  // Subtle per-building masonry/metal tint variation so adjacent Manhattan towers look distinct
  vec3 masonryTint = mix( vec3( 0.91, 0.93, 0.96 ), vec3( 1.07, 1.03, 0.97 ), bldgRand );
  diffuseColor.rgb *= mix( masonryTint, vec3( 1.0 ), glassMask );

  // Mid-Century (Style 2) & Midtown Times Square Tower (Style 5): periodic world-space mechanical louver floors
  if ( abs( uStyleId - 2.0 ) < 0.25 || ( abs( uStyleId - 5.0 ) < 0.25 && vArchWorldPos.y > 32.0 ) ) {
    float mechPeriod = abs( uStyleId - 5.0 ) < 0.25 ? 58.0 : 52.0;
    float mechCycle = fract( ( vArchWorldPos.y + ( abs( uStyleId - 5.0 ) < 0.25 ? 14.0 : 0.0 ) ) / mechPeriod );
    float isMechFloor = smoothstep( 0.45, 0.465, mechCycle ) * ( 1.0 - smoothstep( 0.520, 0.535, mechCycle ) );
    if ( isMechFloor > 0.01 ) {
      float louverRibs = 0.55 + 0.45 * sin( vArchWorldPos.y * 28.0 );
      diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.07, 0.08, 0.10 ) * louverRibs, isMechFloor * 0.94 );
      roughnessFactor = mix( roughnessFactor, 0.48, isMechFloor );
      metalnessFactor = mix( metalnessFactor, 0.72, isMechFloor );
      glassMask *= ( 1.0 - isMechFloor );
    }
  }

  // Wetness physics: porous darkening on stone/brick + slick rainwater specular sheen
  if ( uWetness > 0.005 ) {
    float streak = archNoise2D( vec2( vArchWorldPos.x * 0.35 + vArchWorldPos.z * 0.35, vArchWorldPos.y * 0.06 + uTime * 0.18 ) );
    float wetFactor = uWetness * ( 0.72 + 0.28 * streak );
    diffuseColor.rgb *= mix( 1.0, 0.70, wetFactor * ( 1.0 - glassMask ) );
    roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.16 ), wetFactor * 0.78 );
  }

  // Replace raw emissive with physically-coupled Dual-Layer Glazing (Sky/Sun Fresnel + 3D Parallax Interior)
  vec3 rawEmissive = totalEmissiveRadiance;
  totalEmissiveRadiance = vec3( 0.0 );

  if ( glassMask > 0.02 ) {
    float viewDist = length( vViewPosition );
    float lodNear = mix( 95.0, 185.0, uQualityTier );
    float lodFar = mix( 180.0, 340.0, uQualityTier );
    float parallaxLod = 1.0 - smoothstep( lodNear, lodFar, viewDist );

    // Subtle per-pane architectural curtain-wall tilt & laminated glass cushion wave
    vec2 paneId = floor( vMapUv * uRoomGrid );
    vec2 paneUv = fract( vMapUv * uRoomGrid ) - 0.5;
    float pTiltX = ( archHash21( paneId + wSeed * 11.3 ) - 0.5 ) * 0.052;
    float pTiltY = ( archHash21( paneId + wSeed * 23.7 + vec2( 5.1, 2.3 ) ) - 0.5 ) * 0.040;

    vec3 wN = normalize( vArchWorldNormal );
    vec3 upRef = abs( wN.y ) < 0.92 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
    vec3 wRight = normalize( cross( upRef, wN ) );
    vec3 wUp = cross( wN, wRight );
    vec3 glassWorldN = normalize( wN + wRight * ( pTiltX + paneUv.x * 0.030 ) + wUp * ( pTiltY + paneUv.y * 0.024 ) );

    vec3 toCamW = uCameraPos - vArchWorldPos;
    float toCamWLen = length( toCamW );
    vec3 Vw = toCamWLen > 1e-4 ? ( toCamW / toCamWLen ) : vec3( 0.0, 0.0, 1.0 );
    float ndotvW = clamp( dot( glassWorldN, Vw ), 0.0, 1.0 );
    float oneMinusNdv = max( 0.0, 1.0 - ndotvW );
    float fresnelSq = oneMinusNdv * oneMinusNdv;
    float fresnelPow = fresnelSq * fresnelSq;
    float f0 = mix( 0.05, 0.21, clamp( uGlassReflectStrength * 0.85, 0.0, 1.0 ) );
    float glassFresnel = f0 + ( 1.0 - f0 ) * fresnelPow;

    // Analytical Sky/Horizon/Sun Fresnel reflection glare on coated architectural glass
    vec3 Rw = reflect( -Vw, glassWorldN );
    float skyGrad = sqrt( max( 0.0, clamp( Rw.y, 0.0, 1.0 ) ) );
    vec3 zenithTint = uSkyAmbientColor * mix( vec3( 0.34, 0.52, 0.92 ), vec3( 0.22, 0.32, 0.62 ), uNightEmissive );
    vec3 horizonTint = uSkyHorizonColor * mix( 0.92, 0.46, uNightEmissive );
    vec3 skyRefl = mix( horizonTint, zenithTint, skyGrad );

    // Subtle reflected sky clouds on PC tier (skipped on Quest 3S fast tier for mobile GPU speed!)
    if ( uQualityTier > 0.5 && Rw.y > 0.01 ) {
      vec2 cloudUv = Rw.xz / ( Rw.y + 0.24 ) * 0.85 + vec2( uTime * 0.004, -uTime * 0.002 );
      float cMask = smoothstep( 0.44, 0.76, archFbm2( cloudUv ) ) * smoothstep( 0.01, 0.22, Rw.y );
      vec3 cloudRefl = mix( uSunColor * 0.92, uSkyHorizonColor * 1.12, 0.45 ) * ( 1.0 - uNightEmissive * 0.74 );
      skyRefl = mix( skyRefl, cloudRefl, cMask * 0.40 );
    }

    // Downward reflection reflects dark Manhattan urban canyon silhouette
    float downMask = archRevSmoothstep( -0.25, 0.06, Rw.y );
    vec3 urbanBounce = mix(
      uSkyHorizonColor * vec3( 0.22, 0.24, 0.28 ),
      vec3( 0.12, 0.09, 0.08 ) + vec3( 0.11, 0.06, 0.03 ) * uNightEmissive,
      0.55
    );
    skyRefl = mix( skyRefl, urbanBounce, downMask );

    // Direct solar specular glare during midday/golden hour + subtle moonlight glint at night (NaN-free!)
    float daySunWeight = 1.0 - smoothstep( 0.38, 0.85, uNightEmissive );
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
      sunBroad = r8 * rDotSun * 0.30;
      sunSharp = r32 * r16 * r4 * 0.82;
      moonGlint = r32 * r4 * 0.14 * uNightEmissive;
    }
    vec3 sunGlare = uSunColor * ( ( sunBroad + sunSharp ) * daySunWeight + moonGlint );

    float reflDayScale = mix( 0.74, 0.22, smoothstep( 0.15, 0.85, uNightEmissive ) );
    vec3 glassGlare = ( skyRefl * reflDayScale + sunGlare * 0.56 ) * glassFresnel * uGlassReflectStrength;

    // Style 5 (Times Square dark Midtown towers): smooth world-space lower-canyon ambient Broadway reflection
    // (zero repetitive neon tiles — lets dedicated TimesSquareNeonSystem hero Jumbotrons own the skyline!)
    if ( abs( uStyleId - 5.0 ) < 0.25 && uNightEmissive > 0.08 ) {
      float canyonFade = exp( -max( vArchWorldPos.y - 6.0, 0.0 ) / 38.0 );
      float sideHue = archHash21( wSeed * 2.71 );
      vec3 broadwayBounce = mix(
        vec3( 0.90, 0.34, 0.56 ),
        mix( vec3( 0.24, 0.70, 1.0 ), vec3( 1.0, 0.66, 0.28 ), step( 0.5, sideHue ) ),
        0.5 + 0.5 * sin( vArchWorldPos.x * 0.035 + vArchWorldPos.z * 0.035 + uTime * 0.35 )
      );
      glassGlare += broadwayBounce * ( 0.085 * canyonFade * uNightEmissive * ( 0.35 + 0.65 * glassFresnel ) );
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

    // Physical dual-layer glass composition:
    // specular sky/sun reflection dominates in daylight & grazing angles; warm/cool rooms shine at dusk/night
    diffuseColor.rgb *= mix( 1.0, uGlassReflectDarken, glassMask );
    float transmit = ( 1.0 - glassFresnel * 0.78 ) * glassMask;
    totalEmissiveRadiance = interiorCol * transmit * uEmissiveBoost + glassGlare * glassMask;
  }
}
#endif
`
      );
  };
}

/**
 * Wet-Reactive Horizontal Surface Shader (roadAsphalt, sidewalk, roof, parkPlaza)
 * Multi-octave world-space rain puddles, porous darkening, mirror-like wet specular sheen,
 * puddle normal flattening + subtle animated raindrop ripples (PC tier), and macro anti-tiling variation.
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
  };

  material.customProgramCacheKey = () => 'arch-ground-wet-v2';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.uniforms.uPuddleStrength = localUniforms.uPuddleStrength;
    shader.uniforms.uPuddleScale = localUniforms.uPuddleScale;
    shader.uniforms.uWetDarken = localUniforms.uWetDarken;
    shader.uniforms.uMinWetRoughness = localUniforms.uMinWetRoughness;
    shader.uniforms.uPuddleRoughness = localUniforms.uPuddleRoughness;
    shader.uniforms.uMacroVariation = localUniforms.uMacroVariation;
    shader.uniforms.uRippleStrength = localUniforms.uRippleStrength;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WORLD_POS_VERT_DECL)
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
`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  // World-space macro variation eliminates visible tiling along long Manhattan avenues & roofs
  float macro = archFbm2( vArchWorldPos.xz * 0.032 );
  diffuseColor.rgb *= mix( 1.0 - uMacroVariation, 1.0 + uMacroVariation, macro );

  if ( uWetness > 0.005 ) {
    float upMask = smoothstep( 0.55, 0.92, vArchWorldNormal.y );
    float pNoise = archFbm2( vArchWorldPos.xz * uPuddleScale );
    float puddle = smoothstep( 0.64 - uWetness * 0.34, 0.76 - uWetness * 0.28, pNoise );
    puddle *= smoothstep( 0.10, 0.55, uWetness ) * uPuddleStrength * upMask;

    // Porous wet absorption darkens asphalt, concrete & stone realistically
    float darkenAmt = uWetness * uWetDarken * ( 0.65 + 0.35 * puddle );
    diffuseColor.rgb *= ( 1.0 - darkenAmt );

    // Wet sheen roughness drop + mirror-slick standing puddles
    float dampRough = mix( roughnessFactor, max( uMinWetRoughness, roughnessFactor * 0.38 ), uWetness );
    roughnessFactor = mix( dampRough, uPuddleRoughness, puddle );

    // Standing water flattens rough surface aggregate normals into crisp reflections
    normal = normalize( mix( normal, nonPerturbedNormal, puddle * 0.88 ) );

    // Subtle animated concentric raindrop micro-ripples on nearby wet puddles (PC tier)
    #if defined( USE_NORMALMAP_TANGENTSPACE )
    if ( uQualityTier > 0.5 && puddle > 0.08 && uWetness > 0.32 && uRippleStrength > 0.01 ) {
      float viewDist = length( vViewPosition );
      float ripLod = ( 1.0 - smoothstep( 12.0, 52.0, viewDist ) ) * smoothstep( 0.32, 0.85, uWetness );
      if ( ripLod > 0.01 ) {
        vec2 rp = vArchWorldPos.xz * 1.45;
        vec2 cell = floor( rp );
        vec2 f = fract( rp ) - 0.5;
        float tSeed = archHash21( cell );
        float cycle = fract( uTime * 1.35 + tSeed );
        float dist = length( f );
        float ring = sin( ( dist - cycle * 0.48 ) * 48.0 ) * exp( -dist * 7.0 ) * ( 1.0 - cycle );
        vec2 grad = ( dist > 0.005 ? f / max( dist, 0.005 ) : vec2( 0.0 ) ) * ring * puddle * ripLod * uRippleStrength;
        normal = normalize( normal + tbn[0] * grad.x + tbn[1] * grad.y );
      }
    }
    #endif
  }
}
`
      );
  };
}

/**
 * Central Park Organic Meadow Biome, Dappled Canopy Tone & Dew/Rain Shader (parkGrass)
 */
function attachParkGrassShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms
): void {
  material.customProgramCacheKey = () => 'arch-grass-v2';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WORLD_POS_VERT_DECL)
      .replace('#include <worldpos_vertex>', WORLD_POS_VERT_BODY);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${ARCH_GLSL_SURFACE_HELPERS}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  // Multi-scale photographic Central Park meadow biome (deep emerald woodland edges -> sun-warmed olive lawns)
  float broad = smoothstep( 0.24, 0.78, archFbm2( vArchWorldPos.xz * 0.0082 ) );
  float patchN = smoothstep( 0.22, 0.78, archFbm2( vArchWorldPos.xz * 0.029 + vec2( 37.4, -19.2 ) ) );
  float dryNoise = archFbm2( vArchWorldPos.xz * 0.052 + vec2( -61.3, 14.8 ) );
  float dryPatch = smoothstep( 0.62, 0.88, dryNoise ) * ( 0.35 + 0.65 * broad );
  float dapple = archNoise2D( vArchWorldPos.xz * 0.115 + vec2( -11.7, 43.2 ) );

  // Rich natural emerald/olive palette — eliminates flat bright green carpet look!
  vec3 deepEmerald = vec3( 0.64, 0.80, 0.58 );
  vec3 lushMeadow = vec3( 0.84, 0.92, 0.68 );
  vec3 warmOlive = vec3( 1.04, 0.94, 0.64 );
  vec3 wornStraw = vec3( 1.12, 0.96, 0.66 );

  vec3 meadowTint = mix( deepEmerald, lushMeadow, patchN );
  meadowTint = mix( meadowTint, warmOlive, broad * 0.58 );
  meadowTint = mix( meadowTint, wornStraw, dryPatch * 0.42 );
  meadowTint *= mix( 0.84, 1.08, dapple );

  diffuseColor.rgb *= meadowTint;
  roughnessFactor = clamp( roughnessFactor + dryPatch * 0.08 - ( 1.0 - patchN ) * 0.05, 0.74, 0.98 );

  if ( uWetness > 0.005 ) {
    diffuseColor.rgb *= mix( 1.0, 0.74, uWetness );
    roughnessFactor = mix( roughnessFactor, 0.52, uWetness );
  }
}
`
      );
  };
}

/**
 * Architectural Spire Brushed Metal Wetness Shader (spireMetal)
 */
function attachSpireMetalShader(
  material: THREE.MeshStandardMaterial,
  shared: SharedArchUniforms
): void {
  material.customProgramCacheKey = () => 'arch-metal-wet-v2';
  material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    bindSharedArchUniforms(shader, shared);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uWetness;\n')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  if ( uWetness > 0.005 ) {
    roughnessFactor = mix( roughnessFactor, max( 0.08, roughnessFactor * 0.52 ), uWetness );
  }
}
`
      );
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
  };

  // --- Generate all 6 NYC Building Architectural Style Materials (index 0..5) ---

  // 0: PreWarBrickBrownstone
  const preWarMaps = generatePreWarBrickBrownstone(fineNoise, medNoise, textureRegistry);
  const matPreWar = new THREE.MeshStandardMaterial({
    map: preWarMaps.albedo,
    normalMap: preWarMaps.normal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: preWarMaps.orm,
    metalnessMap: preWarMaps.orm,
    emissiveMap: preWarMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.05,
  });
  attachBuildingParallaxShader(matPreWar, sharedUniforms, {
    styleId: 0,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 0.92,
    roomAspect: 1.0,
    parallaxStrength: 1.0,
    occupancy: 0.58,
    emissiveBoost: 1.15,
    glassReflectDarken: 0.30,
    glassReflectStrength: 0.44,
  });

  // 1: ArtDecoLimestone
  const artDecoMaps = generateArtDecoLimestone(fineNoise, medNoise, textureRegistry);
  const matArtDeco = new THREE.MeshStandardMaterial({
    map: artDecoMaps.albedo,
    normalMap: artDecoMaps.normal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: artDecoMaps.orm,
    metalnessMap: artDecoMaps.orm,
    emissiveMap: artDecoMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.2,
  });
  attachBuildingParallaxShader(matArtDeco, sharedUniforms, {
    styleId: 1,
    roomCols: 6,
    roomRows: 4,
    roomDepth: 1.1,
    roomAspect: 0.72,
    parallaxStrength: 1.0,
    occupancy: 0.65,
    emissiveBoost: 1.2,
    glassReflectDarken: 0.30,
    glassReflectStrength: 0.58,
  });

  // 2: MidCenturyCurtain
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
    envMapIntensity: 1.5,
  });
  attachBuildingParallaxShader(matMidCentury, sharedUniforms, {
    styleId: 2,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 1.22,
    roomAspect: 1.15,
    parallaxStrength: 1.0,
    occupancy: 0.68,
    emissiveBoost: 1.16,
    glassReflectDarken: 0.28,
    glassReflectStrength: 0.88,
  });

  // 3: ModernSupertallGlass (ultra-clear reflective sky-mirror glass, roughness ~0.10, envMapIntensity 1.85)
  const modernMaps = generateModernSupertallGlass(fineNoise, medNoise, textureRegistry);
  const matModernGlass = new THREE.MeshStandardMaterial({
    map: modernMaps.albedo,
    normalMap: modernMaps.normal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: modernMaps.orm,
    metalnessMap: modernMaps.orm,
    emissiveMap: modernMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.85,
  });
  attachBuildingParallaxShader(matModernGlass, sharedUniforms, {
    styleId: 3,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 1.38,
    roomAspect: 1.25,
    parallaxStrength: 1.05,
    occupancy: 0.72,
    emissiveBoost: 1.22,
    glassReflectDarken: 0.26,
    glassReflectStrength: 1.16,
  });

  // 4: CivicGranite
  const civicMaps = generateCivicGranite(fineNoise, medNoise, textureRegistry);
  const matCivicGranite = new THREE.MeshStandardMaterial({
    map: civicMaps.albedo,
    normalMap: civicMaps.normal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: civicMaps.orm,
    metalnessMap: civicMaps.orm,
    emissiveMap: civicMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.05,
  });
  attachBuildingParallaxShader(matCivicGranite, sharedUniforms, {
    styleId: 4,
    roomCols: 4,
    roomRows: 3,
    roomDepth: 1.05,
    roomAspect: 0.85,
    parallaxStrength: 0.6,
    occupancy: 0.62,
    emissiveBoost: 1.15,
    glassReflectDarken: 0.28,
    glassReflectStrength: 0.48,
  });

  // 5: TimesSquareNeon -> Sleek Dark Reflective Midtown Commercial Glass & Black-Aluminum Skyscraper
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
    envMapIntensity: 1.72,
  });
  attachBuildingParallaxShader(matTimesSquare, sharedUniforms, {
    styleId: 5,
    roomCols: 4,
    roomRows: 4,
    roomDepth: 1.32,
    roomAspect: 1.2,
    parallaxStrength: 1.0,
    occupancy: 0.64,
    emissiveBoost: 1.18,
    glassReflectDarken: 0.20,
    glassReflectStrength: 1.10,
  });

  // --- Support Architectural & Urban Ground Materials ---

  // Ground-floor commercial podium with glowing storefronts & 3D storefront parallax
  const podiumMaps = generatePodium(fineNoise, medNoise, textureRegistry);
  const podium = new THREE.MeshStandardMaterial({
    map: podiumMaps.albedo,
    normalMap: podiumMaps.normal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: podiumMaps.orm,
    metalnessMap: podiumMaps.orm,
    emissiveMap: podiumMaps.emissive,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 1.0,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.3,
  });
  attachBuildingParallaxShader(podium, sharedUniforms, {
    styleId: 6,
    roomCols: 4,
    roomRows: 1,
    roomDepth: 0.85,
    roomAspect: 0.65,
    parallaxStrength: 1.0,
    occupancy: 0.88,
    emissiveBoost: 1.32,
    glassReflectDarken: 0.26,
    glassReflectStrength: 0.52,
  });

  // Rooftop tar & gravel membrane
  const roofMaps = generateRoof(fineNoise, medNoise, macroNoise, textureRegistry);
  const roof = new THREE.MeshStandardMaterial({
    map: roofMaps.albedo,
    normalMap: roofMaps.normal,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: roofMaps.orm,
    metalnessMap: roofMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.0,
  });
  attachWetGroundShader(roof, sharedUniforms, {
    puddleStrength: 0.85,
    puddleScale: 0.095,
    wetDarken: 0.42,
    minWetRoughness: 0.22,
    puddleRoughness: 0.04,
    macroVariation: 0.1,
    rippleStrength: 0.14,
  });

  // Dark wet-reactive Manhattan road asphalt
  const roadMaps = generateRoadAsphalt(fineNoise, medNoise, macroNoise, textureRegistry);
  const roadAsphalt = new THREE.MeshStandardMaterial({
    map: roadMaps.albedo,
    normalMap: roadMaps.normal,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: roadMaps.orm,
    metalnessMap: roadMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.35,
  });
  attachWetGroundShader(roadAsphalt, sharedUniforms, {
    puddleStrength: 1.0,
    puddleScale: 0.075,
    wetDarken: 0.50,
    minWetRoughness: 0.16,
    puddleRoughness: 0.03,
    macroVariation: 0.09,
    rippleStrength: 0.18,
  });

  // Concrete Manhattan sidewalk paving grid + curbs
  const sidewalkMaps = generateSidewalk(fineNoise, medNoise, textureRegistry);
  const sidewalk = new THREE.MeshStandardMaterial({
    map: sidewalkMaps.albedo,
    normalMap: sidewalkMaps.normal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap: sidewalkMaps.orm,
    metalnessMap: sidewalkMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.1,
  });
  attachWetGroundShader(sidewalk, sharedUniforms, {
    puddleStrength: 0.72,
    puddleScale: 0.11,
    wetDarken: 0.36,
    minWetRoughness: 0.24,
    puddleRoughness: 0.06,
    macroVariation: 0.08,
    rippleStrength: 0.12,
  });

  // Central Park lush multi-tone turf
  const grassMaps = generateParkGrass(fineNoise, medNoise, macroNoise, textureRegistry);
  const parkGrass = new THREE.MeshStandardMaterial({
    map: grassMaps.albedo,
    normalMap: grassMaps.normal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: grassMaps.orm,
    metalnessMap: grassMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 0.75,
  });
  attachParkGrassShader(parkGrass, sharedUniforms);

  // Manhattan sandstone & bluestone park plaza paving
  const plazaMaps = generateParkPlaza(fineNoise, medNoise, textureRegistry);
  const parkPlaza = new THREE.MeshStandardMaterial({
    map: plazaMaps.albedo,
    normalMap: plazaMaps.normal,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: plazaMaps.orm,
    metalnessMap: plazaMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.1,
  });
  attachWetGroundShader(parkPlaza, sharedUniforms, {
    puddleStrength: 0.78,
    puddleScale: 0.085,
    wetDarken: 0.38,
    minWetRoughness: 0.22,
    puddleRoughness: 0.05,
    macroVariation: 0.09,
    rippleStrength: 0.14,
  });

  // Brushed architectural stainless steel / spire metal
  const spireMaps = generateSpireMetal(fineNoise, textureRegistry);
  const spireMetal = new THREE.MeshStandardMaterial({
    map: spireMaps.albedo,
    normalMap: spireMaps.normal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: spireMaps.orm,
    metalnessMap: spireMaps.orm,
    roughness: 1.0,
    metalness: 1.0,
    envMapIntensity: 1.65,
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

    if (!initialized) {
      sharedUniforms.uNightEmissive.value = targetNight;
      sharedUniforms.uWetness.value = targetWet;
      initialized = true;
    } else {
      const dt = Math.max(0, Math.min(0.15, time - lastTime));
      if (dt === 0) {
        sharedUniforms.uNightEmissive.value = targetNight;
        sharedUniforms.uWetness.value = targetWet;
      } else {
        const blend = 1.0 - Math.exp(-dt * 6.0);
        sharedUniforms.uNightEmissive.value +=
          (targetNight - sharedUniforms.uNightEmissive.value) * blend;
        sharedUniforms.uWetness.value += (targetWet - sharedUniforms.uWetness.value) * blend;
      }
    }
    lastTime = time;

    sharedUniforms.uTime.value = time;
    sharedUniforms.uSunDir.value.copy(lighting.sunDirection).normalize();
    sharedUniforms.uSunColor.value.copy(lighting.sunColor);
    sharedUniforms.uSkyHorizonColor.value.copy(lighting.fogColor);
    sharedUniforms.uSkyAmbientColor.value.copy(lighting.ambientColor);
    sharedUniforms.uCameraPos.value.copy(cameraPos);

    // Boost wet street & glass envMap reflections dynamically during rain
    const w = sharedUniforms.uWetness.value;
    roadAsphalt.envMapIntensity = 1.15 + w * 1.15;
    sidewalk.envMapIntensity = 0.95 + w * 0.75;
    parkPlaza.envMapIntensity = 0.95 + w * 0.85;
    roof.envMapIntensity = 0.85 + w * 0.85;
    matModernGlass.envMapIntensity = 1.85 + w * 0.25;
    matTimesSquare.envMapIntensity = 1.72 + w * 0.28;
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
