/**
 * Exact 1:1 Manhattan tangent-plane coordinate projection.
 * Origin (0, 0, 0) is Empire State Building (34th St & 5th Ave).
 * 1 unit = 1.000 meter. +X = East, +Y = Up (meters above MSL), -Z = North.
 */

export const ORIGIN_LAT = 40.7484405;
export const ORIGIN_LON = -73.9856644;

// Exact WGS84 ellipsoid local arc lengths at 40.7484405° N
export const METERS_PER_DEG_LAT = 111048.0;
export const METERS_PER_DEG_LON = 111319.49 * Math.cos((ORIGIN_LAT * Math.PI) / 180);

export const TILE_SIZE = 512; // meters per spatial streaming tile
export const FT_TO_M = 0.3048;

// Manhattanhenge grid angle: Avenues run ~29° east of true north
export const MANHATTAN_GRID_ANGLE_RAD = (29.0 * Math.PI) / 180;

export function latLonToXZ(lat: number, lon: number): [number, number] {
  const x = (lon - ORIGIN_LON) * METERS_PER_DEG_LON;
  const z = -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT;
  return [x, z];
}

export function xzToLatLon(x: number, z: number): [number, number] {
  const lon = ORIGIN_LON + x / METERS_PER_DEG_LON;
  const lat = ORIGIN_LAT - z / METERS_PER_DEG_LAT;
  return [lat, lon];
}

export function worldToTile(x: number, z: number): [number, number] {
  return [Math.floor(x / TILE_SIZE), Math.floor(z / TILE_SIZE)];
}

export function tileKey(tx: number, tz: number): string {
  return `${tx}_${tz}`;
}

export interface LandmarkDef {
  id: string;
  name: string;
  district: string;
  lat: number;
  lon: number;
  /** Exact architectural height in meters (including spire if applicable) */
  heightM: number;
  /** Footprint exclusion radius in meters to suppress raw extruded building(s) underneath */
  excludeRadiusM: number;
  /** Rotation in radians around Y axis to align with Manhattan street grid */
  rotationY: number;
  /** Optional GLB file path under /assets/landmarks/ */
  glbPath: string;
  /** Iconic spawn perch position offset [dx, dy, dz] relative to landmark base */
  spawnOffset: [number, number, number];
  /** Initial facing yaw in radians when spawning here */
  spawnYaw: number;
}

export const MANHATTAN_LANDMARKS: LandmarkDef[] = [
  {
    id: 'empire_state',
    name: 'Empire State Building',
    district: 'Midtown South',
    lat: 40.7484405,
    lon: -73.9856644,
    heightM: 443.2,
    excludeRadiusM: 64,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD,
    glbPath: './assets/landmarks/empire_state.glb',
    spawnOffset: [28, 215.0, 42],
    spawnYaw: Math.PI + 0.12,
  },
  {
    id: 'one_wtc',
    name: 'One World Trade Center',
    district: 'Financial District',
    lat: 40.712742,
    lon: -74.013382,
    heightM: 541.3,
    excludeRadiusM: 58,
    rotationY: -0.29,
    glbPath: './assets/landmarks/one_wtc.glb',
    spawnOffset: [36, 390.0, 38],
    spawnYaw: 0.95,
  },
  {
    id: 'chrysler_building',
    name: 'Chrysler Building',
    district: 'Midtown East',
    lat: 40.75165,
    lon: -73.97532,
    heightM: 318.9,
    excludeRadiusM: 44,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD,
    glbPath: './assets/landmarks/chrysler_building.glb',
    spawnOffset: [-26, 262.0, 28],
    spawnYaw: 2.35,
  },
  {
    id: 'flatiron_building',
    name: 'Flatiron Building',
    district: 'Flatiron District',
    lat: 40.7410605,
    lon: -73.9896986,
    heightM: 86.9,
    excludeRadiusM: 38,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI,
    glbPath: './assets/landmarks/flatiron_building.glb',
    spawnOffset: [4, 92.0, -36],
    spawnYaw: 0.25,
  },
  {
    id: 'one_vanderbilt',
    name: 'One Vanderbilt',
    district: 'Midtown East',
    lat: 40.75294,
    lon: -73.97852,
    heightM: 427.0,
    excludeRadiusM: 46,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD,
    glbPath: './assets/landmarks/one_vanderbilt.glb',
    spawnOffset: [0, 398.0, 14],
    spawnYaw: 2.5,
  },
  {
    id: 'times_square',
    name: 'Times Square',
    district: 'Theater District',
    lat: 40.75645,
    lon: -73.98643,
    heightM: 120.0,
    excludeRadiusM: 28,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI,
    glbPath: './assets/landmarks/times_square_one.glb',
    spawnOffset: [0, 96.0, -26],
    spawnYaw: 0.15,
  },
  {
    id: 'hudson_yards',
    name: '30 Hudson Yards & Vessel',
    district: 'Hudson Yards',
    lat: 40.75382,
    lon: -74.00145,
    heightM: 387.1,
    excludeRadiusM: 58,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD,
    glbPath: './assets/landmarks/hudson_yards.glb',
    spawnOffset: [56, 342.0, 22],
    spawnYaw: -1.1,
  },
  {
    id: 'rockefeller_center',
    name: '30 Rockefeller Plaza',
    district: 'Midtown',
    lat: 40.75913,
    lon: -73.97959,
    heightM: 259.1,
    excludeRadiusM: 52,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD,
    glbPath: './assets/landmarks/rockefeller_30.glb',
    spawnOffset: [0, 261.0, 10],
    spawnYaw: 3.1,
  },
  {
    id: 'wtc_oculus',
    name: 'WTC Oculus',
    district: 'Financial District',
    lat: 40.71158,
    lon: -74.01143,
    heightM: 49.0,
    excludeRadiusM: 48,
    rotationY: -0.35,
    glbPath: './assets/landmarks/wtc_oculus.glb',
    spawnOffset: [0, 50.5, 0],
    spawnYaw: 0.4,
  },
  {
    id: 'statue_of_liberty',
    name: 'Statue of Liberty',
    district: 'New York Harbor',
    lat: 40.689249,
    lon: -74.0445,
    heightM: 93.0,
    excludeRadiusM: 60,
    rotationY: -0.65,
    glbPath: './assets/landmarks/statue_of_liberty.glb',
    spawnOffset: [24, 98.0, 24],
    spawnYaw: 0.65,
  },
  {
    id: 'brooklyn_bridge',
    name: 'Brooklyn Bridge',
    district: 'Lower East Side',
    lat: 40.706086,
    lon: -73.996864,
    heightM: 84.3,
    excludeRadiusM: 36,
    rotationY: -0.807,
    glbPath: './assets/landmarks/brooklyn_bridge.glb',
    spawnOffset: [-96, 66.0, -90],
    spawnYaw: -0.807,
  },
  {
    id: 'manhattan_bridge',
    name: 'Manhattan Bridge',
    district: 'Chinatown / DUMBO',
    lat: 40.707496,
    lon: -73.990774,
    heightM: 102.4,
    excludeRadiusM: 36,
    rotationY: -1.168,
    glbPath: './assets/landmarks/manhattan_bridge.glb',
    spawnOffset: [-60, 104.0, -180],
    spawnYaw: -1.168,
  },
  {
    id: 'queensboro_bridge',
    name: 'Queensboro Bridge',
    district: 'Midtown East / 59th St',
    lat: 40.75699,
    lon: -73.9546,
    heightM: 107.0,
    excludeRadiusM: 20,
    rotationY: -0.49,
    glbPath: './assets/landmarks/queensboro_bridge.glb',
    spawnOffset: [-260, 108.0, -140],
    spawnYaw: -0.49,
  },
  {
    id: 'gw_bridge',
    name: 'George Washington Bridge',
    district: 'Washington Heights',
    lat: 40.8517,
    lon: -73.9542,
    heightM: 184.0,
    excludeRadiusM: 20,
    rotationY: -0.25,
    glbPath: './assets/landmarks/gw_bridge.glb',
    spawnOffset: [220, 186.0, 50],
    spawnYaw: 1.5,
  },
  {
    id: 'central_park_bow',
    name: 'Central Park — Bethesda & Bow Bridge',
    district: 'Central Park',
    lat: 40.774,
    lon: -73.9708,
    heightM: 12.0,
    excludeRadiusM: 32,
    rotationY: -MANHATTAN_GRID_ANGLE_RAD + Math.PI,
    glbPath: './assets/landmarks/central_park_bethesda.glb',
    spawnOffset: [0, 26.0, 20],
    spawnYaw: 2.8,
  },
  {
    id: 'woolworth_building',
    name: 'Woolworth Building',
    district: 'Tribeca / Civic Center',
    lat: 40.71244,
    lon: -74.00831,
    heightM: 241.4,
    excludeRadiusM: 42,
    rotationY: -0.44 + Math.PI * 0.5,
    glbPath: './assets/landmarks/woolworth_building.glb',
    spawnOffset: [0, 243.0, 12],
    spawnYaw: 0.3,
  },
];

export interface SpawnPoint {
  id: string;
  label: string;
  district: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export function getDefaultSpawnPoints(): SpawnPoint[] {
  const list: SpawnPoint[] = [
    {
      id: 'midtown_avenue_dive',
      label: '5th Ave — Empire State Spire',
      district: 'Midtown South',
      ...(() => {
        const [x, z] = latLonToXZ(40.7484405, -73.9856644);
        return { x: x + 28, y: 215, z: z + 42, yaw: Math.PI + 0.12 };
      })(),
    },
    {
      id: 'times_square_swing',
      label: 'Times Square — Broadway Canyon',
      district: 'Theater District',
      ...(() => {
        const [x, z] = latLonToXZ(40.7579, -73.9855);
        return { x, y: 68, z, yaw: Math.PI - 0.12 };
      })(),
    },
    {
      id: 'one_wtc_summit',
      label: 'One World Trade Center Roof',
      district: 'Financial District',
      ...(() => {
        const [x, z] = latLonToXZ(40.712742, -74.013382);
        return { x: x + 36, y: 390, z: z + 38, yaw: 0.95 };
      })(),
    },
    {
      id: 'chrysler_gargoyle',
      label: 'Chrysler Building Crown',
      district: 'Midtown East',
      ...(() => {
        const [x, z] = latLonToXZ(40.75165, -73.97532);
        return { x: x - 26, y: 262, z: z + 28, yaw: 2.35 };
      })(),
    },
    {
      id: 'flatiron_rooftop',
      label: 'Flatiron Building Prow',
      district: 'Flatiron District',
      ...(() => {
        const [x, z] = latLonToXZ(40.7410605, -73.9896986);
        return { x: x + 4, y: 92, z: z - 36, yaw: 0.25 };
      })(),
    },
    {
      id: 'central_park_south',
      label: "Central Park South — Billionaires' Row",
      district: 'Central Park',
      ...(() => {
        const [x, z] = latLonToXZ(40.7668, -73.9755);
        return { x, y: 115, z, yaw: 0.25 };
      })(),
    },
    {
      id: 'hudson_yards_edge',
      label: '30 Hudson Yards — The Edge',
      district: 'Hudson Yards',
      ...(() => {
        const [x, z] = latLonToXZ(40.75382, -74.00145);
        return { x: x + 56, y: 342, z: z + 22, yaw: -1.1 };
      })(),
    },
    {
      id: 'brooklyn_bridge_tower',
      label: 'Brooklyn Bridge — Manhattan Tower',
      district: 'East River',
      ...(() => {
        const [x, z] = latLonToXZ(40.7069, -73.998);
        return { x, y: 66, z, yaw: -0.807 };
      })(),
    },
    {
      id: 'washington_heights',
      label: 'George Washington Bridge Tower',
      district: 'Washington Heights',
      ...(() => {
        const [x, z] = latLonToXZ(40.8515, -73.9442);
        return { x, y: 175, z, yaw: 2.85 };
      })(),
    },
    {
      id: 'statue_of_liberty_torch',
      label: 'Statue of Liberty — NY Harbor',
      district: 'New York Harbor',
      ...(() => {
        const [x, z] = latLonToXZ(40.689249, -74.0445);
        return { x: x + 24, y: 98, z: z + 24, yaw: 0.65 };
      })(),
    },
  ];
  return list;
}
