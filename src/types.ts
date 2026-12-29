import * as THREE from 'three';

export type CameraMode = 'third-person' | 'first-person' | 'vr';

export type HeroSuitId = 'ps5-advanced' | 'ps5-symbiote' | 'classic-blender';

export type TimeOfDayPreset = 'golden-hour' | 'midday' | 'neon-rain-night' | 'dawn';

export type WeatherPreset =
  | 'clear'
  | 'partly-cloudy'
  | 'overcast'
  | 'rain'
  | 'thunderstorm'
  | 'fog'
  | 'snow';

export type TraversalState =
  | 'grounded'
  | 'airborne'
  | 'swinging'
  | 'wall-running'
  | 'wall-crawling'
  | 'diving'
  | 'web-zipping'
  | 'point-launching'
  | 'perching'
  | 'gliding'
  | 'landing-roll';

export type HandSide = 'left' | 'right';

export interface WebLineState {
  active: boolean;
  side: HandSide;
  anchor: THREE.Vector3;
  handWorldPos: THREE.Vector3;
  restLength: number;
  currentLength: number;
  tension: number; // 0..1+
  shootProgress: number; // 0..1 rapid whip-out animation
  attachNormal: THREE.Vector3;
}

export interface PointLaunchTarget {
  valid: boolean;
  position: THREE.Vector3;
  normal: THREE.Vector3;
  screenX: number; // normalized -1..1
  screenY: number; // normalized -1..1
  distance: number;
  kind: 'rooftop-corner' | 'spire' | 'water-tower' | 'lamp' | 'bridge';
}

export interface InputSnapshot {
  moveX: number; // -1..1 right
  moveZ: number; // -1..1 forward
  lookDeltaX: number;
  lookDeltaY: number;
  swingHeld: boolean;
  swingPressed: boolean;
  swingReleased: boolean;
  /** Secondary VR/dual-hand left swing */
  swingLeftHeld: boolean;
  swingLeftPressed: boolean;
  swingLeftReleased: boolean;
  jumpHeld: boolean;
  jumpPressed: boolean;
  jumpReleased: boolean;
  sprintHeld: boolean;
  diveHeld: boolean;
  webZipPressed: boolean;
  pointLaunchPressed: boolean;
  glideTogglePressed: boolean;
  cameraCyclePressed: boolean;
  /** 1=3rd, 2=1st, 3=VR/VR-sim */
  cameraDirectSelect: CameraMode | null;
  /** Combat inputs (Desktop Keyboard/Mouse, Gamepad & Quest 3S VR) */
  attackPressed?: boolean;
  webShotPressed?: boolean;
  dodgePressed?: boolean;
  vrLeftAimOrigin: THREE.Vector3 | null;
  vrLeftAimDir: THREE.Vector3 | null;
  vrRightAimOrigin: THREE.Vector3 | null;
  vrRightAimDir: THREE.Vector3 | null;
  vrLeftHandVelocity: THREE.Vector3 | null;
  vrRightHandVelocity: THREE.Vector3 | null;
  vrLeftHandPos?: THREE.Vector3 | null;
  vrRightHandPos?: THREE.Vector3 | null;
}

export interface HeroPhysicsState {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  acceleration: THREE.Vector3;
  facingYaw: number;
  bodyQuat: THREE.Quaternion;
  state: TraversalState;
  stateTime: number;
  grounded: boolean;
  groundNormal: THREE.Vector3;
  wallNormal: THREE.Vector3;
  wallTangent: THREE.Vector3;
  wallRunVertical: boolean;
  wallRunLean?: number; // -1..1 horizontal wall-run body side lean (+1 = wall on right, -1 = wall on left)
  wallRunCornerWrapping?: boolean;
  speed: number;
  altitudeAGL: number; // meters above ground/water
  diveEnergy: number; // 0..1 stored kinetic energy from dive-bombing
  chargeJump: number; // 0..1 ground charge
  zipCharges: number; // 0..2
  lastSwingSide: HandSide;
  leftWeb: WebLineState;
  rightWeb: WebLineState;
  pointTarget: PointLaunchTarget;
  landingImpactSpeed: number;
  gForce: number;
  /** For procedural animation & camera */
  cameraForward: THREE.Vector3;
  cameraRight: THREE.Vector3;
  airSpinRate: THREE.Vector3;
  webWingsOpen: number; // 0..1 smooth deployment
}

export interface BuildingPenthouseOBB {
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  cosA: number;
  sinA: number;
  topY: number;
}

export interface BuildingCollider {
  id: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  groundY: number;
  topY: number;
  cx: number;
  cz: number;
  ring: Float32Array;
  flags: number;
  /** Actual upper rooftop polygon ring (inset on NYC 1916 zoning setback towers). */
  topRing?: Float32Array;
  /** Exact mechanical penthouse OBB footprint so rooftop squads stay strictly on open-sky deck. */
  penthouse?: BuildingPenthouseOBB;
}

export interface SpatialWorldQuery {
  getGroundHeight(x: number, z: number): number;
  isOverWater(x: number, z: number): boolean;
  queryBuildingsNear(x: number, z: number, radius: number, out: BuildingCollider[]): number;
  raycastWorld(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): { point: THREE.Vector3; normal: THREE.Vector3; distance: number; buildingId: number } | null;
  getPointLaunchCandidates(
    origin: THREE.Vector3,
    forward: THREE.Vector3,
    maxDist: number
  ): Array<{ position: THREE.Vector3; normal: THREE.Vector3; kind: PointLaunchTarget['kind'] }>;
  getDistrictName(x: number, z: number): string;
}

export interface LightingState {
  preset: TimeOfDayPreset;
  weather?: WeatherPreset;
  sunDirection: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  ambientColor: THREE.Color;
  hemiGroundColor?: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  fogHeightDensity?: number; // 0..1 low-altitude street-canyon / river mist density
  wetness: number; // 0..1 wet asphalt & specular boost
  snowCover?: number; // 0..1 winter snow dusting on roofs/parks/streets
  rainIntensity?: number; // 0..1 active rainfall intensity
  snowIntensity?: number; // 0..1 active snowfall intensity
  cloudCoverage?: number; // 0..1 volumetric cloud cover
  cloudDensity?: number; // 0..2 volumetric optical thickness / anvil mass
  cloudShadowStrength?: number; // 0..1 moving cloud shadows cast onto city
  cloudWindOffset?: THREE.Vector2; // synchronized world cloud drift for sky & ground shadows
  windVelocity?: THREE.Vector3; // live 3D NYC wind gust vector (m/s)
  lightningFlash?: number; // 0..1 live volumetric storm flash intensity
  lightningDirection?: THREE.Vector3; // unit world direction toward active lightning bolt
  exposure?: number; // physically-calibrated ACES tone-mapping exposure
  sunVisibility?: number; // 0..1 sun disk occlusion by cloud/storm deck
  nightEmissive: number; // 0..1 interior & neon window intensity
}

export type EnemyArchetype = 'brawler' | 'marksman' | 'heavy';

export type EncounterLocationKind = 'street' | 'rooftop';

export interface RadarEnemyBlip {
  x: number;
  z: number;
  archetype: EnemyArchetype;
  telegraphing: boolean;
}

export interface RadarEncounterMarker {
  x: number;
  y: number;
  z: number;
  kind: EncounterLocationKind;
  remaining: number;
}
