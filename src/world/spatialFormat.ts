/**
 * Compact binary spatial format for 1:1 Manhattan streaming tiles,
 * terrain heightmap, island coastline, and 20km full-island skyline horizon LOD.
 *
 * Magic headers:
 *  - Tile binary: 'NYCT' (0x5443594E) version 1
 *  - Skyline LOD: 'NYCS' (0x5343594E) version 1
 *  - Terrain map: 'NYCH' (0x4843594E) version 1
 *  - Coastline:   'NYCC' (0x4343594E) version 1
 */

export const TILE_MAGIC = 0x5443594e;
export const SKYLINE_MAGIC = 0x5343594e;
export const TERRAIN_MAGIC = 0x4843594e;
export const COAST_MAGIC = 0x4343594e;

/** Architectural facade era & material class */
export const enum BuildingStyle {
  PreWarBrickBrownstone = 0, // < 1920 cast iron, brick, terracotta, brownstone
  ArtDecoLimestone = 1,      // 1920-1949 stepped limestone, fluted mullions
  MidCenturyCurtain = 2,     // 1950-1989 bronze/steel International style
  ModernSupertallGlass = 3,  // 1990+ reflective glass curtain wall
  CivicGranite = 4,          // Classical / institutional stone
  TimesSquareNeon = 5,       // Broadway / Times Square billboard facades
}

export const enum RoadClass {
  Local = 0,
  Avenue = 1,
  Highway = 2, // West Side Hwy / FDR Drive
  Bridge = 3,
}

/** One-way / two-way traffic flag from NYC LION trafdir */
export const enum TrafficDir {
  TwoWay = 0,
  WithGeom = 1,    // 'W'
  AgainstGeom = 2, // 'A'
  Pedestrian = 3,  // 'P' or non-vehicular
}

export interface BuildingRecord {
  id: number;
  cx: number; // world X center
  cz: number; // world Z center
  groundY: number; // meters above MSL
  height: number; // roof height above ground in meters
  style: BuildingStyle;
  year: number;
  /** Bitflags: 1 = hasSetback, 2 = hasWaterTower, 4 = hasSpire/Mast, 8 = hasNeonBillboard */
  flags: number;
  /** Flat array [x0, z0, x1, z1, ...] in world meters, CCW outer ring */
  ring: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface StreetRecord {
  width: number;
  lanes: number;
  roadClass: RoadClass;
  trafDir: TrafficDir;
  /** Flat array [x0, z0, x1, z1, ...] in world meters */
  points: Float32Array;
}

export interface ParkRecord {
  /** 0 = grass/park, 1 = water/reservoir/pond, 2 = plaza/concrete */
  kind: number;
  /** Flat array [x0, z0, ...] in world meters */
  ring: Float32Array;
}

export interface TreeRecord {
  x: number;
  z: number;
  species: number; // 0..5
  radiusM: number; // canopy radius in meters
}

export interface TileData {
  tx: number;
  tz: number;
  buildings: BuildingRecord[];
  streets: StreetRecord[];
  parks: ParkRecord[];
  trees: TreeRecord[];
}

export interface SkylineTower {
  cx: number;
  cz: number;
  groundY: number;
  height: number;
  halfW: number;
  halfD: number;
  angle: number;
  style: BuildingStyle;
}

export interface WorldManifest {
  version: number;
  tileSize: number;
  originLat: number;
  originLon: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  stats: {
    buildings: number;
    streets: number;
    parks: number;
    trees: number;
    skylineTowers: number;
    tiles: number;
  };
  /** List of existing tile keys "tx_tz" */
  tiles: string[];
}

export function decodeTileBinary(buffer: ArrayBuffer): TileData {
  const view = new DataView(buffer);
  let off = 0;

  const magic = view.getUint32(off, true);
  off += 4;
  if (magic !== TILE_MAGIC) {
    throw new Error(`Invalid tile magic: 0x${magic.toString(16)}`);
  }
  const _version = view.getUint16(off, true);
  off += 2;
  const tx = view.getInt16(off, true);
  off += 2;
  const tz = view.getInt16(off, true);
  off += 2;
  const bCount = view.getUint16(off, true);
  off += 2;
  const sCount = view.getUint16(off, true);
  off += 2;
  const pCount = view.getUint16(off, true);
  off += 2;
  const tCount = view.getUint16(off, true);
  off += 2;
  off += 2; // padding to 20 bytes

  const baseX = tx * 512;
  const baseZ = tz * 512;

  const buildings: BuildingRecord[] = new Array(bCount);
  for (let i = 0; i < bCount; i++) {
    const id = view.getUint32(off, true);
    off += 4;
    const groundY = view.getInt16(off, true) * 0.1;
    off += 2;
    const height = view.getUint16(off, true) * 0.1;
    off += 2;
    const year = view.getUint16(off, true);
    off += 2;
    const style = view.getUint8(off) as BuildingStyle;
    off += 1;
    const flags = view.getUint8(off);
    off += 1;
    const vCount = view.getUint16(off, true);
    off += 2;

    const ring = new Float32Array(vCount * 2);
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    let sumX = 0,
      sumZ = 0;
    for (let v = 0; v < vCount; v++) {
      const wx = baseX + view.getInt16(off, true) * 0.1;
      off += 2;
      const wz = baseZ + view.getInt16(off, true) * 0.1;
      off += 2;
      ring[v * 2] = wx;
      ring[v * 2 + 1] = wz;
      sumX += wx;
      sumZ += wz;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
    const inv = vCount > 0 ? 1 / vCount : 0;
    buildings[i] = {
      id,
      cx: sumX * inv,
      cz: sumZ * inv,
      groundY,
      height,
      style,
      year,
      flags,
      ring,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }

  const streets: StreetRecord[] = new Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const width = view.getUint8(off) * 0.25;
    off += 1;
    const packed = view.getUint8(off);
    off += 1;
    const lanes = packed & 0x0f;
    const roadClass = ((packed >> 4) & 0x03) as RoadClass;
    const trafDir = ((packed >> 6) & 0x03) as TrafficDir;
    const vCount = view.getUint16(off, true);
    off += 2;
    const points = new Float32Array(vCount * 2);
    for (let v = 0; v < vCount; v++) {
      points[v * 2] = baseX + view.getInt16(off, true) * 0.1;
      off += 2;
      points[v * 2 + 1] = baseZ + view.getInt16(off, true) * 0.1;
      off += 2;
    }
    streets[i] = { width, lanes, roadClass, trafDir, points };
  }

  const parks: ParkRecord[] = new Array(pCount);
  for (let i = 0; i < pCount; i++) {
    const kind = view.getUint8(off);
    off += 1;
    off += 1; // pad
    const vCount = view.getUint16(off, true);
    off += 2;
    const ring = new Float32Array(vCount * 2);
    for (let v = 0; v < vCount; v++) {
      ring[v * 2] = baseX + view.getInt16(off, true) * 0.2;
      off += 2;
      ring[v * 2 + 1] = baseZ + view.getInt16(off, true) * 0.2;
      off += 2;
    }
    parks[i] = { kind, ring };
  }

  const trees: TreeRecord[] = new Array(tCount);
  for (let i = 0; i < tCount; i++) {
    const x = baseX + view.getInt16(off, true) * 0.1;
    off += 2;
    const z = baseZ + view.getInt16(off, true) * 0.1;
    off += 2;
    const species = view.getUint8(off);
    off += 1;
    const radiusM = view.getUint8(off) * 0.05;
    off += 1;
    trees[i] = { x, z, species, radiusM };
  }

  return { tx, tz, buildings, streets, parks, trees };
}

export function decodeSkylineBinary(buffer: ArrayBuffer): SkylineTower[] {
  const view = new DataView(buffer);
  let off = 0;
  const magic = view.getUint32(off, true);
  off += 4;
  if (magic !== SKYLINE_MAGIC) {
    throw new Error(`Invalid skyline magic: 0x${magic.toString(16)}`);
  }
  const count = view.getUint32(off, true);
  off += 4;
  const towers: SkylineTower[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const cx = view.getFloat32(off, true);
    off += 4;
    const cz = view.getFloat32(off, true);
    off += 4;
    const groundY = view.getInt16(off, true) * 0.1;
    off += 2;
    const height = view.getUint16(off, true) * 0.1;
    off += 2;
    const halfW = view.getUint16(off, true) * 0.1;
    off += 2;
    const halfD = view.getUint16(off, true) * 0.1;
    off += 2;
    const angle = view.getInt16(off, true) * 0.0001;
    off += 2;
    const style = view.getUint8(off) as BuildingStyle;
    off += 2; // +1 pad
    towers[i] = { cx, cz, groundY, height, halfW, halfD, angle, style };
  }
  return towers;
}

export interface TerrainHeightmap {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cols: number;
  rows: number;
  /** Heights in meters (signed, water < 0, land >= 1.5) */
  heights: Float32Array;
  /** Land mask 0..255 (255 = land, 0 = water) */
  landMask: Uint8Array;
}

export function decodeTerrainBinary(buffer: ArrayBuffer): TerrainHeightmap {
  const view = new DataView(buffer);
  let off = 0;
  const magic = view.getUint32(off, true);
  off += 4;
  if (magic !== TERRAIN_MAGIC) {
    throw new Error(`Invalid terrain magic: 0x${magic.toString(16)}`);
  }
  const minX = view.getFloat32(off, true);
  off += 4;
  const maxX = view.getFloat32(off, true);
  off += 4;
  const minZ = view.getFloat32(off, true);
  off += 4;
  const maxZ = view.getFloat32(off, true);
  off += 4;
  const cols = view.getUint16(off, true);
  off += 2;
  const rows = view.getUint16(off, true);
  off += 2;
  const n = cols * rows;
  const heights = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    heights[i] = view.getInt16(off, true) * 0.05;
    off += 2;
  }
  const landMask = new Uint8Array(buffer, off, n);
  return { minX, maxX, minZ, maxZ, cols, rows, heights, landMask };
}

export function sampleTerrainHeight(map: TerrainHeightmap, x: number, z: number): number {
  const u = ((x - map.minX) / (map.maxX - map.minX)) * (map.cols - 1);
  const v = ((z - map.minZ) / (map.maxZ - map.minZ)) * (map.rows - 1);
  if (u < 0 || u >= map.cols - 1 || v < 0 || v >= map.rows - 1) return -4.0;
  const c0 = Math.floor(u);
  const r0 = Math.floor(v);
  const fx = u - c0;
  const fz = v - r0;
  const idx = r0 * map.cols + c0;
  const h00 = map.heights[idx];
  const h10 = map.heights[idx + 1];
  const h01 = map.heights[idx + map.cols];
  const h11 = map.heights[idx + map.cols + 1];
  const hx0 = h00 + (h10 - h00) * fx;
  const hx1 = h01 + (h11 - h01) * fx;
  return hx0 + (hx1 - hx0) * fz;
}

export function sampleLandMask(map: TerrainHeightmap, x: number, z: number): number {
  const u = ((x - map.minX) / (map.maxX - map.minX)) * (map.cols - 1);
  const v = ((z - map.minZ) / (map.maxZ - map.minZ)) * (map.rows - 1);
  if (u < 0 || u >= map.cols - 1 || v < 0 || v >= map.rows - 1) return 0;
  const c = Math.round(u);
  const r = Math.round(v);
  return map.landMask[r * map.cols + c] / 255;
}

export interface CoastPolygon {
  boroCode: number; // 1=Manhattan, 2=Bronx, 3=Brooklyn, 4=Queens, 5=Staten Island
  ring: Float32Array;
}

export function decodeCoastBinary(buffer: ArrayBuffer): CoastPolygon[] {
  const view = new DataView(buffer);
  let off = 0;
  const magic = view.getUint32(off, true);
  off += 4;
  if (magic !== COAST_MAGIC) {
    throw new Error(`Invalid coast magic: 0x${magic.toString(16)}`);
  }
  const count = view.getUint16(off, true);
  off += 2;
  off += 2; // pad
  const polys: CoastPolygon[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const boroCode = view.getUint8(off);
    off += 1;
    off += 1;
    const vCount = view.getUint16(off, true);
    off += 2;
    const ring = new Float32Array(vCount * 2);
    for (let v = 0; v < vCount; v++) {
      ring[v * 2] = view.getFloat32(off, true);
      off += 4;
      ring[v * 2 + 1] = view.getFloat32(off, true);
      off += 4;
    }
    polys[i] = { boroCode, ring };
  }
  return polys;
}
