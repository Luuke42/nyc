import type {
  HeroPhysicsState,
  RadarEncounterMarker,
  RadarEnemyBlip,
  WebLineState,
} from '../types';
import type { CoastPolygon } from '../world/spatialFormat';
import {
  MANHATTAN_GRID_ANGLE_RAD,
  MANHATTAN_LANDMARKS,
  latLonToXZ,
} from '../world/worldCoords';

// ---------------------------------------------------------------------------
// Constants & Tuning Parameters
// ---------------------------------------------------------------------------

/** Visual diameter of the circular radar minimap in CSS pixels. */
const RADAR_SIZE_PX = 148;
const RADAR_HALF_PX = RADAR_SIZE_PX * 0.5; // 74
const RADAR_CLIP_RADIUS_PX = RADAR_HALF_PX - 1.5; // 72.5 (flush with circular bezel)
const COMPASS_ORBIT_RADIUS_PX = RADAR_HALF_PX - 11.5; // 62.5 (clean air gap inside bezel & heading pip)
const COMPASS_BADGE_RADIUS_PX = 6.2;
const MAX_DPR = 2.5;
const COMPASS_FONT =
  '700 8.5px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** Dynamic world-space view radius (meters): shows both Hudson & East Rivers in Midtown. */
const BASE_VIEW_RADIUS_M = 1950;
const MAX_SPEED_VIEW_RADIUS_M = 2550;
const SPEED_ZOOM_START_MPS = 12;
const SPEED_ZOOM_END_MPS = 62;

/** Manhattan street grid overlay spacing (meters, aligned to 29° Manhattanhenge grid). */
const GRID_SPACING_M = 340;
const COS_GRID = Math.cos(MANHATTAN_GRID_ANGLE_RAD);
const SIN_GRID = Math.sin(MANHATTAN_GRID_ANGLE_RAD);

/** Web anchor vector indicator bounds (CSS px inside radar). */
const WEB_LINE_MIN_PX = 13;
const WEB_LINE_MAX_PX = 34;

/** Pre-allocated constant palette strings (zero per-frame string allocations). */
const COLOR_LAND_OUTER_FILL = 'rgba(20, 32, 48, 0.72)';
const COLOR_LAND_OUTER_STROKE = 'rgba(116, 166, 214, 0.28)';
const COLOR_LAND_MANHATTAN_FILL = 'rgba(36, 56, 80, 0.88)';
const COLOR_LAND_MANHATTAN_STROKE = 'rgba(164, 218, 255, 0.68)';
const COLOR_GRID_STROKE = 'rgba(172, 218, 255, 0.085)';
const COLOR_PARK_FILL = 'rgba(38, 114, 84, 0.54)';
const COLOR_PARK_STROKE = 'rgba(98, 206, 152, 0.34)';
const COLOR_RESERVOIR_FILL = 'rgba(14, 46, 78, 0.78)';
const COLOR_BRIDGE_STROKE = 'rgba(182, 220, 255, 0.38)';
const COLOR_RING_STROKE = 'rgba(168, 212, 255, 0.11)';
const COLOR_BEZEL_OUTER = 'rgba(208, 232, 255, 0.34)';
const COLOR_BEZEL_INNER = 'rgba(154, 204, 255, 0.14)';
const COLOR_TICK_MAJOR = 'rgba(200, 228, 255, 0.34)';
const COLOR_TICK_MINOR = 'rgba(175, 210, 245, 0.16)';
const COLOR_HEADING_PIP = 'rgba(235, 246, 255, 0.78)';
const COLOR_NORTH_BG = 'rgba(8, 15, 26, 0.90)';
const COLOR_NORTH_RING = 'rgba(255, 96, 96, 0.78)';
const COLOR_NORTH_TEXT = '#ff6b6b';
const COLOR_WEB_GLOW = 'rgba(200, 234, 255, 0.34)';
const COLOR_WEB_CORE = 'rgba(255, 255, 255, 0.95)';
const COLOR_ARROW_SHADOW = 'rgba(4, 10, 18, 0.72)';
const COLOR_ARROW_FILL = '#f7fbff';
const COLOR_ARROW_ACCENT = '#e63946';

/** Crime / Enemy radar palette (zero per-frame string allocations). */
const MAX_RADAR_ENEMIES = 48;
const COLOR_CRIME_RING = 'rgba(255, 59, 82, 0.88)';
const COLOR_CRIME_RING_INNER = 'rgba(255, 92, 112, 0.76)';
const COLOR_CRIME_FILL = 'rgba(255, 59, 82, 0.15)';
const COLOR_CRIME_GLYPH = '#ff3b52';
const COLOR_CRIME_CORE = '#ffe3e7';
const COLOR_CRIME_CHEVRON_SHADOW = 'rgba(10, 3, 8, 0.82)';
const COLOR_ENEMY_DOT = '#ff3b52';
const COLOR_ENEMY_TELEGRAPH_CORE = '#ffd2d8';
const COLOR_ENEMY_TELEGRAPH_RING = 'rgba(255, 206, 214, 0.92)';

const SPRITE_SIZE = 32;
const SPRITE_HALF = SPRITE_SIZE * 0.5;

// ---------------------------------------------------------------------------
// Exact WGS84 Geographic Geometry (1:1 Manhattan Tangent Plane)
// ---------------------------------------------------------------------------

/** Central Park exact WGS84 perimeter (SW, SE, NE, NW). */
const CENTRAL_PARK_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.7681, -73.9819],
  [40.7644, -73.9730],
  [40.7968, -73.9493],
  [40.8006, -73.9582],
];

/** Jacqueline Kennedy Onassis Reservoir inside Central Park. */
const RESERVOIR_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.7832, -73.9660],
  [40.7819, -73.9628],
  [40.7850, -73.9592],
  [40.7891, -73.9585],
  [40.7902, -73.9614],
  [40.7873, -73.9648],
];

/** Major East River & Hudson River bridge spans [latA, lonA, latB, lonB]. */
const BRIDGES_LATLON: ReadonlyArray<readonly [number, number, number, number]> = [
  [40.7082, -74.0005, 40.7010, -73.9912], // Brooklyn Bridge
  [40.7136, -73.9940, 40.7013, -73.9873], // Manhattan Bridge
  [40.7176, -73.9810, 40.7115, -73.9633], // Williamsburg Bridge
  [40.7590, -73.9625, 40.7547, -73.9465], // Queensboro Bridge
  [40.8505, -73.9445, 40.8528, -73.9615], // George Washington Bridge
];

/** Real-world WGS84 New Jersey Hudson shoreline (frames Hudson River west bank). */
const NJ_HUDSON_SHORE_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.646, -74.118],
  [40.654, -74.085],
  [40.671, -74.072],
  [40.688, -74.060],
  [40.694, -74.054],
  [40.703, -74.045],
  [40.716, -74.032],
  [40.728, -74.030],
  [40.736, -74.027],
  [40.745, -74.023],
  [40.755, -74.023],
  [40.766, -74.017],
  [40.778, -74.009],
  [40.790, -74.002],
  [40.803, -73.994],
  [40.820, -73.984],
  [40.836, -73.974],
  [40.852, -73.964],
  [40.875, -73.952],
  [40.898, -73.942],
  [40.898, -74.220],
  [40.646, -74.220],
];

/** Contextual Brooklyn / Queens East River shore (used only if outer boroughs aren't in coastPolys). */
const BROOKLYN_QUEENS_FALLBACK_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.655, -74.026],
  [40.677, -74.018],
  [40.692, -74.001],
  [40.704, -73.992],
  [40.704, -73.970],
  [40.713, -73.968],
  [40.722, -73.961],
  [40.733, -73.960],
  [40.742, -73.960],
  [40.752, -73.955],
  [40.764, -73.944],
  [40.775, -73.934],
  [40.784, -73.920],
  [40.784, -73.840],
  [40.655, -73.840],
];

/** Contextual Bronx Harlem River shore (used only if Bronx isn't in coastPolys). */
const BRONX_FALLBACK_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.880, -73.924],
  [40.872, -73.912],
  [40.855, -73.921],
  [40.838, -73.930],
  [40.822, -73.932],
  [40.808, -73.931],
  [40.800, -73.920],
  [40.800, -73.904],
  [40.815, -73.875],
  [40.910, -73.875],
  [40.910, -73.924],
];

/** Real-world WGS84 Manhattan silhouette fallback until `setCoastPolys` loads exact coast.bin. */
const MANHATTAN_FALLBACK_LATLON: ReadonlyArray<readonly [number, number]> = [
  [40.7010, -74.0155], // Battery Park
  [40.7115, -74.0176], // Battery Park City / WTC West
  [40.7265, -74.0122], // Tribeca / Hudson River Park
  [40.7415, -74.0095], // Meatpacking / Chelsea Piers
  [40.7565, -74.0068], // Hudson Yards / Midtown West
  [40.7715, -73.9960], // Lincoln Square / Riverside South
  [40.7895, -73.9825], // Upper West Side / Riverside Park
  [40.8125, -73.9665], // Morningside / West Harlem
  [40.8355, -73.9515], // Hamilton Heights / Washington Heights
  [40.8515, -73.9465], // George Washington Bridge
  [40.8715, -73.9310], // Fort Tryon / Inwood Hill
  [40.8778, -73.9225], // Spuyten Duyvil North Tip
  [40.8710, -73.9110], // Inwood East
  [40.8520, -73.9255], // Harlem River Drive North
  [40.8300, -73.9355], // Polo Grounds / Harlem River
  [40.8085, -73.9345], // East Harlem / 125th St
  [40.7930, -73.9300], // Carl Schurz North / 106th
  [40.7775, -73.9430], // Gracie Mansion / 86th St
  [40.7610, -73.9585], // Upper East Side / 63rd St
  [40.7465, -73.9690], // Midtown East / UN
  [40.7330, -73.9735], // Stuyvesant Town / East 20th
  [40.7155, -73.9765], // Corlears Hook / Lower East Side
  [40.7080, -73.9965], // Two Bridges / Brooklyn Bridge
  [40.7032, -74.0065], // Seaport / Pier 11
];

// ---------------------------------------------------------------------------
// Utility Functions
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function appendLatLonRing(path: Path2D, coords: ReadonlyArray<readonly [number, number]>): void {
  const len = coords.length;
  if (len < 3) return;
  for (let i = 0; i < len; i++) {
    const [x, z] = latLonToXZ(coords[i][0], coords[i][1]);
    if (i === 0) {
      path.moveTo(x, z);
    } else {
      path.lineTo(x, z);
    }
  }
  path.closePath();
}

function appendFlatRing(path: Path2D, ring: Float32Array): void {
  const vCount = ring.length >> 1;
  if (vCount < 3) return;
  let started = false;
  for (let i = 0; i < vCount; i++) {
    const x = ring[i * 2];
    const z = ring[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (!started) {
      path.moveTo(x, z);
      started = true;
    } else {
      path.lineTo(x, z);
    }
  }
  if (started) {
    path.closePath();
  }
}

/**
 * Pre-renders a crisp radial glow sprite onto a 32x32 offscreen canvas once
 * so landmark dots blit at native GPU speed with zero per-frame gradients or shadowBlur.
 */
function createLandmarkGlowSprite(
  coreHex: string,
  midRgba: string,
  outerRgba: string
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = SPRITE_SIZE;
  c.height = SPRITE_SIZE;
  const g = c.getContext('2d');
  if (!g) return c;

  const grad = g.createRadialGradient(
    SPRITE_HALF,
    SPRITE_HALF,
    0.5,
    SPRITE_HALF,
    SPRITE_HALF,
    SPRITE_HALF
  );
  grad.addColorStop(0.0, '#ffffff');
  grad.addColorStop(0.18, coreHex);
  grad.addColorStop(0.45, midRgba);
  grad.addColorStop(0.82, outerRgba);
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');

  g.fillStyle = grad;
  g.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
  return c;
}

function buildArrowPath(): Path2D {
  const p = new Path2D();
  p.moveTo(0, -7.2);
  p.lineTo(4.9, 5.1);
  p.lineTo(0, 2.3);
  p.lineTo(-4.9, 5.1);
  p.closePath();
  return p;
}

function buildArrowTailAccentPath(): Path2D {
  const p = new Path2D();
  p.moveTo(0, 1.5);
  p.lineTo(3.4, 4.1);
  p.lineTo(0, 2.7);
  p.lineTo(-3.4, 4.1);
  p.closePath();
  return p;
}

function buildCrimeChevronPath(): Path2D {
  const p = new Path2D();
  p.moveTo(0, -5.6);
  p.lineTo(4.6, 3.6);
  p.lineTo(0, 1.15);
  p.lineTo(-4.6, 3.6);
  p.closePath();
  return p;
}

function buildRooftopDiamondPath(): Path2D {
  const p = new Path2D();
  p.moveTo(0, -3.7);
  p.lineTo(3.7, 0);
  p.lineTo(0, 3.7);
  p.lineTo(-3.7, 0);
  p.closePath();
  return p;
}

// ---------------------------------------------------------------------------
// ManhattanMinimap
// ---------------------------------------------------------------------------

/**
 * Ultra-clean translucent circular 148x148px Canvas2D heading-up radar minimap
 * anchored in the bottom-left corner of Manhattan.
 *
 * - Real 1:1 Manhattan Island coastline silhouette + Hudson/East/Harlem rivers
 * - Subtle Manhattanhenge street-grid texture & Central Park silhouette
 * - Rotating heading-up orientation with orbiting upright `N` compass badge
 * - Glowing landmark dots for nearby iconic Manhattan landmarks (`MANHATTAN_LANDMARKS`)
 * - Centered directional player arrow + thin white vector lines toward active left/right web anchors
 * - Zero visual clutter, zero per-frame heap allocations, smooth toggle with `M`
 */
export class ManhattanMinimap {
  private _visible = true;
  private disposed = false;

  private readonly root: HTMLElement;
  private readonly container: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly districtEl: HTMLDivElement;

  private dpr = 1;
  private currentRadiusM = BASE_VIEW_RADIUS_M;
  private lastDistrict = '';
  private lastFrameMs = 0;

  // Cached world-space Path2D layers (built once / on setCoastPolys)
  private manhattanPath: Path2D;
  private outerLandPath: Path2D;
  private readonly centralParkPath: Path2D;
  private readonly reservoirPath: Path2D;
  private readonly bridgesPath: Path2D;
  private readonly clipCirclePath: Path2D;
  private readonly arrowPath: Path2D;
  private readonly arrowTailPath: Path2D;
  private readonly crimeChevronPath: Path2D;
  private readonly rooftopDiamondPath: Path2D;

  // Cached static gradients & offscreen glow sprites (zero per-frame allocations)
  private waterGrad: CanvasGradient | null = null;
  private vignetteGrad: CanvasGradient | null = null;
  private viewConeGrad: CanvasGradient | null = null;
  private readonly majorLandmarkSprite: HTMLCanvasElement;
  private readonly minorLandmarkSprite: HTMLCanvasElement;
  private readonly enemyGlowSprite: HTMLCanvasElement;
  private readonly enemyTelegraphSprite: HTMLCanvasElement;

  // Pre-projected landmark coordinates in world meters (flat typed arrays, zero GC)
  private readonly landmarkCount: number;
  private readonly landmarkX: Float32Array;
  private readonly landmarkZ: Float32Array;
  private readonly landmarkMajor: Uint8Array;

  // Pre-allocated flat typed crime/enemy radar buffers (zero per-frame GC allocations)
  private hasEncounter = false;
  private encounterX = 0;
  private encounterZ = 0;
  private encounterIsRooftop = false;
  private enemyCount = 0;
  private readonly enemyX = new Float32Array(MAX_RADAR_ENEMIES);
  private readonly enemyZ = new Float32Array(MAX_RADAR_ENEMIES);
  /** 0 = brawler, 1 = marksman, 2 = heavy */
  private readonly enemyArchetype = new Uint8Array(MAX_RADAR_ENEMIES);
  private readonly enemyTelegraphing = new Uint8Array(MAX_RADAR_ENEMIES);

  public get visible(): boolean {
    return this._visible;
  }

  public set visible(value: boolean) {
    this.setVisible(value);
  }

  constructor(root: HTMLElement) {
    this.root = root;

    // 1. Build self-contained translucent bottom-left DOM wrapper (zero CSS dependency)
    const container = document.createElement('div');
    container.className = 'shny-minimap-root';
    container.setAttribute('aria-label', 'Manhattan Radar Minimap');
    const cs = container.style;
    cs.position = 'fixed';
    cs.left = '22px';
    cs.bottom = '20px';
    cs.zIndex = '40';
    cs.display = 'flex';
    cs.flexDirection = 'column';
    cs.alignItems = 'center';
    cs.pointerEvents = 'none';
    cs.userSelect = 'none';
    cs.willChange = 'opacity, transform';
    cs.transition =
      'opacity 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
    cs.opacity = '1';
    cs.transform = 'scale(1) translateY(0px)';

    // Circular radar canvas (exact 148x148px)
    const canvas = document.createElement('canvas');
    canvas.className = 'shny-minimap-canvas';
    const cv = canvas.style;
    cv.width = `${RADAR_SIZE_PX}px`;
    cv.height = `${RADAR_SIZE_PX}px`;
    cv.display = 'block';
    cv.borderRadius = '50%';
    cv.backdropFilter = 'blur(8px)';
    cv.setProperty('-webkit-backdrop-filter', 'blur(8px)');
    cv.boxShadow =
      '0 8px 26px rgba(0, 6, 16, 0.56), inset 0 0 0 1px rgba(210, 234, 255, 0.14)';

    // Whisper-quiet district caption neatly centered underneath the radar circle
    const districtEl = document.createElement('div');
    districtEl.className = 'shny-minimap-district';
    const ds = districtEl.style;
    ds.marginTop = '6px';
    ds.maxWidth = '164px';
    ds.overflow = 'hidden';
    ds.textOverflow = 'ellipsis';
    ds.whiteSpace = 'nowrap';
    ds.fontFamily =
      'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ds.fontSize = '10px';
    ds.fontWeight = '600';
    ds.letterSpacing = '0.14em';
    ds.textTransform = 'uppercase';
    ds.color = 'rgba(232, 243, 255, 0.80)';
    ds.textShadow = '0 1px 4px rgba(0, 0, 0, 0.88)';
    ds.transition = 'opacity 180ms ease';
    ds.opacity = '0';

    container.appendChild(canvas);
    container.appendChild(districtEl);
    this.root.appendChild(container);

    this.container = container;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.districtEl = districtEl;

    // 2. Precompute static vector geometry & sprites
    this.clipCirclePath = new Path2D();
    this.clipCirclePath.arc(RADAR_HALF_PX, RADAR_HALF_PX, RADAR_CLIP_RADIUS_PX, 0, Math.PI * 2);

    this.arrowPath = buildArrowPath();
    this.arrowTailPath = buildArrowTailAccentPath();
    this.crimeChevronPath = buildCrimeChevronPath();
    this.rooftopDiamondPath = buildRooftopDiamondPath();

    this.centralParkPath = new Path2D();
    appendLatLonRing(this.centralParkPath, CENTRAL_PARK_LATLON);

    this.reservoirPath = new Path2D();
    appendLatLonRing(this.reservoirPath, RESERVOIR_LATLON);

    this.bridgesPath = new Path2D();
    for (let i = 0; i < BRIDGES_LATLON.length; i++) {
      const b = BRIDGES_LATLON[i];
      const [x0, z0] = latLonToXZ(b[0], b[1]);
      const [x1, z1] = latLonToXZ(b[2], b[3]);
      this.bridgesPath.moveTo(x0, z0);
      this.bridgesPath.lineTo(x1, z1);
    }

    // Initial accurate WGS84 fallback coastlines until real coast.bin polygons arrive
    this.manhattanPath = new Path2D();
    this.outerLandPath = new Path2D();
    this.buildFallbackCoastPaths();

    // Pre-project MANHATTAN_LANDMARKS into flat typed arrays (zero per-frame projection)
    this.landmarkCount = MANHATTAN_LANDMARKS.length;
    this.landmarkX = new Float32Array(this.landmarkCount);
    this.landmarkZ = new Float32Array(this.landmarkCount);
    this.landmarkMajor = new Uint8Array(this.landmarkCount);
    for (let i = 0; i < this.landmarkCount; i++) {
      const lm = MANHATTAN_LANDMARKS[i];
      const [lx, lz] = latLonToXZ(lm.lat, lm.lon);
      this.landmarkX[i] = lx;
      this.landmarkZ[i] = lz;
      this.landmarkMajor[i] = lm.heightM >= 240 ? 1 : 0;
    }

    // Pre-render landmark radial glow sprites once
    this.majorLandmarkSprite = createLandmarkGlowSprite(
      '#ffd97d',
      'rgba(255, 198, 92, 0.52)',
      'rgba(255, 174, 58, 0.14)'
    );
    this.minorLandmarkSprite = createLandmarkGlowSprite(
      '#84ecff',
      'rgba(102, 218, 255, 0.48)',
      'rgba(66, 186, 255, 0.12)'
    );
    this.enemyGlowSprite = createLandmarkGlowSprite(
      '#ff3b52',
      'rgba(255, 59, 82, 0.56)',
      'rgba(230, 30, 56, 0.14)'
    );
    this.enemyTelegraphSprite = createLandmarkGlowSprite(
      '#ff9ea8',
      'rgba(255, 72, 92, 0.78)',
      'rgba(255, 36, 62, 0.24)'
    );

    // 3. Configure crisp HiDPI backing store & cached CanvasGradients
    this.configureCanvasResolution();

    // 4. Listen for DPR changes (`M` hotkey is owned solely by HudAndMenu to avoid Start-Screen desync)
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onWindowResize);
    }
  }

  /**
   * Supplies the real 1:1 NYC coastline polygons (from `coast.bin` or `TerrainAndCoast`).
   * Supports either Manhattan-only (`boroCode === 1`) or full multi-borough sets,
   * automatically framing the Hudson, East, and Harlem rivers with contextual opposite banks.
   */
  public setCoastPolys(polys: CoastPolygon[]): void {
    if (this.disposed) return;

    if (!polys || polys.length === 0) {
      this.buildFallbackCoastPaths();
      return;
    }

    const manhattan = new Path2D();
    const outer = new Path2D();
    let hasManhattan = false;
    let hasBrooklynOrQueens = false;
    let hasBronx = false;
    let hasNJ = false;

    for (let i = 0; i < polys.length; i++) {
      const poly = polys[i];
      if (!poly || !poly.ring || poly.ring.length < 6) continue;

      if (poly.boroCode === 1) {
        appendFlatRing(manhattan, poly.ring);
        hasManhattan = true;
      } else {
        appendFlatRing(outer, poly.ring);
        if (poly.boroCode === 3 || poly.boroCode === 4) hasBrooklynOrQueens = true;
        else if (poly.boroCode === 2) hasBronx = true;
        else if (poly.boroCode === 6) hasNJ = true;
      }
    }

    if (!hasManhattan) {
      appendLatLonRing(manhattan, MANHATTAN_FALLBACK_LATLON);
    }
    if (!hasNJ) {
      appendLatLonRing(outer, NJ_HUDSON_SHORE_LATLON);
    }
    if (!hasBrooklynOrQueens) {
      appendLatLonRing(outer, BROOKLYN_QUEENS_FALLBACK_LATLON);
    }
    if (!hasBronx) {
      appendLatLonRing(outer, BRONX_FALLBACK_LATLON);
    }

    this.manhattanPath = manhattan;
    this.outerLandPath = outer;
  }

  /**
   * Copies active crime encounter & hostile radar blips into pre-allocated typed buffers.
   * Zero per-frame GC allocations.
   */
  public setCrimeRadar(
    encounter: RadarEncounterMarker | null,
    enemies: ReadonlyArray<RadarEnemyBlip>
  ): void {
    if (this.disposed) return;

    if (encounter && Number.isFinite(encounter.x) && Number.isFinite(encounter.z)) {
      this.hasEncounter = true;
      this.encounterX = encounter.x;
      this.encounterZ = encounter.z;
      this.encounterIsRooftop = encounter.kind === 'rooftop';
    } else {
      this.hasEncounter = false;
    }

    let count = 0;
    if (enemies && enemies.length > 0) {
      const limit = enemies.length < MAX_RADAR_ENEMIES ? enemies.length : MAX_RADAR_ENEMIES;
      for (let i = 0; i < limit; i++) {
        const blip = enemies[i];
        if (!blip || !Number.isFinite(blip.x) || !Number.isFinite(blip.z)) continue;
        this.enemyX[count] = blip.x;
        this.enemyZ[count] = blip.z;
        this.enemyArchetype[count] =
          blip.archetype === 'heavy' ? 2 : blip.archetype === 'marksman' ? 1 : 0;
        this.enemyTelegraphing[count] = blip.telegraphing ? 1 : 0;
        count++;
      }
    }
    this.enemyCount = count;
  }

  /** Smoothly shows or hides the radar minimap. */
  public setVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (this._visible === next) return;
    this._visible = next;
    this.applyVisibilityStyle();
  }

  /** Smoothly toggles radar visibility on/off. */
  public toggle(): void {
    this.setVisible(!this._visible);
  }

  /**
   * Renders one frame of the heading-up Manhattan radar minimap.
   * Zero per-frame heap allocations; skips work automatically when hidden.
   */
  public update(state: HeroPhysicsState, cameraYaw: number, district: string): void {
    if (this.disposed) return;

    // Update district micro-label only when text actually changes
    const cleanDistrict = typeof district === 'string' ? district.trim() : '';
    if (cleanDistrict !== this.lastDistrict) {
      this.lastDistrict = cleanDistrict;
      this.districtEl.textContent = cleanDistrict;
      this.districtEl.style.opacity = cleanDistrict.length > 0 ? '1' : '0';
    }

    if (!this._visible) return;

    const ctx = this.ctx;
    if (!ctx) return;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt =
      this.lastFrameMs > 0 && nowMs > this.lastFrameMs
        ? Math.min((nowMs - this.lastFrameMs) * 0.001, 0.1)
        : 0.0167;
    this.lastFrameMs = nowMs;

    const px = Number.isFinite(state.position.x) ? state.position.x : 0;
    const pz = Number.isFinite(state.position.z) ? state.position.z : 0;
    const yaw = Number.isFinite(cameraYaw) ? cameraYaw : 0;
    const facingYaw = Number.isFinite(state.facingYaw) ? state.facingYaw : yaw;
    const speed = Number.isFinite(state.speed) ? state.speed : 0;

    // Smooth speed-adaptive radar zoom so high-speed swings open slightly wider horizon
    const speedT = clamp(
      (speed - SPEED_ZOOM_START_MPS) / (SPEED_ZOOM_END_MPS - SPEED_ZOOM_START_MPS),
      0,
      1
    );
    const targetRadiusM =
      BASE_VIEW_RADIUS_M + speedT * (MAX_SPEED_VIEW_RADIUS_M - BASE_VIEW_RADIUS_M);
    const zoomAlpha = 1 - Math.exp(-3.2 * dt);
    this.currentRadiusM += (targetRadiusM - this.currentRadiusM) * zoomAlpha;

    const scale = RADAR_CLIP_RADIUS_PX / this.currentRadiusM;
    const invScale = 1 / scale;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);

    // Reset backing transform to HiDPI CSS pixel space
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, RADAR_SIZE_PX, RADAR_SIZE_PX);

    // -----------------------------------------------------------------------
    // 1. Clipped Circular Radar Disc (Water, Coastlines, Grid, Central Park)
    // -----------------------------------------------------------------------
    ctx.save();
    ctx.clip(this.clipCirclePath);

    // Deep translucent harbor water base
    if (this.waterGrad) {
      ctx.fillStyle = this.waterGrad;
      ctx.fillRect(0, 0, RADAR_SIZE_PX, RADAR_SIZE_PX);
    }

    // World-space heading-up transform:
    // Forward (-sinY, -cosY) maps to screen UP (0, -1); Right (cosY, -sinY) maps to screen RIGHT (+1, 0)
    ctx.save();
    ctx.translate(RADAR_HALF_PX, RADAR_HALF_PX);
    ctx.rotate(yaw);
    ctx.scale(scale, scale);
    ctx.translate(-px, -pz);

    // Outer neighboring shorelines (New Jersey, Brooklyn, Queens, Bronx) framing the rivers
    ctx.fillStyle = COLOR_LAND_OUTER_FILL;
    ctx.fill(this.outerLandPath);
    ctx.strokeStyle = COLOR_LAND_OUTER_STROKE;
    ctx.lineWidth = 0.9 * invScale;
    ctx.stroke(this.outerLandPath);

    // Iconic bridges crossing East River & Hudson River
    ctx.strokeStyle = COLOR_BRIDGE_STROKE;
    ctx.lineWidth = 1.05 * invScale;
    ctx.lineCap = 'round';
    ctx.stroke(this.bridgesPath);

    // Real Manhattan Island coastline silhouette
    ctx.fillStyle = COLOR_LAND_MANHATTAN_FILL;
    ctx.fill(this.manhattanPath);

    // Subtle Manhattanhenge street grid & Central Park clipped strictly inside Manhattan landmass
    ctx.save();
    ctx.clip(this.manhattanPath);

    // Subtle avenue/crosstown grid aligned to 29° Manhattan street angle
    this.drawManhattanStreetGrid(ctx, px, pz, this.currentRadiusM, invScale);

    // Central Park emerald silhouette + reservoir water jewel
    ctx.fillStyle = COLOR_PARK_FILL;
    ctx.fill(this.centralParkPath);
    ctx.strokeStyle = COLOR_PARK_STROKE;
    ctx.lineWidth = 0.75 * invScale;
    ctx.stroke(this.centralParkPath);

    ctx.fillStyle = COLOR_RESERVOIR_FILL;
    ctx.fill(this.reservoirPath);

    ctx.restore(); // end Manhattan interior clip

    // Crisp luminous Manhattan shoreline outline
    ctx.strokeStyle = COLOR_LAND_MANHATTAN_STROKE;
    ctx.lineWidth = 1.25 * invScale;
    ctx.lineJoin = 'round';
    ctx.stroke(this.manhattanPath);

    ctx.restore(); // back to CSS pixel space

    // Subtle tactical concentric range rings
    ctx.strokeStyle = COLOR_RING_STROKE;
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.arc(RADAR_HALF_PX, RADAR_HALF_PX, 26, 0, Math.PI * 2);
    ctx.moveTo(RADAR_HALF_PX + 50, RADAR_HALF_PX);
    ctx.arc(RADAR_HALF_PX, RADAR_HALF_PX, 50, 0, Math.PI * 2);
    ctx.stroke();

    // Soft upward camera heading cone (subtle orientation cue)
    if (this.viewConeGrad) {
      ctx.fillStyle = this.viewConeGrad;
      ctx.beginPath();
      ctx.moveTo(RADAR_HALF_PX, RADAR_HALF_PX);
      ctx.arc(RADAR_HALF_PX, RADAR_HALF_PX, 34, -Math.PI * 0.5 - 0.36, -Math.PI * 0.5 + 0.36);
      ctx.closePath();
      ctx.fill();
    }

    // -----------------------------------------------------------------------
    // 2. Nearby Iconic Manhattan Landmarks (Glowing Dots)
    // -----------------------------------------------------------------------
    const pulse = 0.9 + 0.1 * Math.sin(nowMs * 0.0028);
    const maxLandmarkR = RADAR_CLIP_RADIUS_PX - 4;
    const fadeStartR = RADAR_CLIP_RADIUS_PX - 15;
    const fadeInv = 1 / (maxLandmarkR - fadeStartR);

    for (let i = 0; i < this.landmarkCount; i++) {
      const dx = this.landmarkX[i] - px;
      const dz = this.landmarkZ[i] - pz;

      // Quick world-space rejection before trig projection
      const distSqM = dx * dx + dz * dz;
      const maxDistM = this.currentRadiusM * 1.02;
      if (distSqM > maxDistM * maxDistM) continue;

      const rx = (dx * cosY - dz * sinY) * scale;
      const ry = (dx * sinY + dz * cosY) * scale;
      const distPx = Math.hypot(rx, ry);
      if (distPx > maxLandmarkR) continue;

      // Smooth fade near rim so landmarks glide in/out cleanly
      let alpha = 1.0;
      if (distPx > fadeStartR) {
        alpha = clamp((maxLandmarkR - distPx) * fadeInv, 0, 1);
      }

      const isMajor = this.landmarkMajor[i] === 1;
      const nearBoost = distSqM < 32400 ? 1.18 : 1.0; // gentle highlight within 180m
      const radiusPx = (isMajor ? 6.8 : 5.4) * pulse * nearBoost;

      ctx.globalAlpha = alpha * (isMajor ? 0.95 : 0.86);
      ctx.drawImage(
        isMajor ? this.majorLandmarkSprite : this.minorLandmarkSprite,
        RADAR_HALF_PX + rx - radiusPx,
        RADAR_HALF_PX + ry - radiusPx,
        radiusPx * 2,
        radiusPx * 2
      );
    }
    ctx.globalAlpha = 1;

    // -----------------------------------------------------------------------
    // 2b. Active Crime Encounter Marker & Hostile Radar Blips
    // -----------------------------------------------------------------------
    if (this.hasEncounter || this.enemyCount > 0) {
      this.drawCrimeAndEnemyRadar(ctx, px, pz, sinY, cosY, scale, nowMs);
    }

    // -----------------------------------------------------------------------
    // 3. Active Left / Right Web Anchor Vector Line(s)
    // -----------------------------------------------------------------------
    if (state.leftWeb.active) {
      this.drawWebAnchorLine(ctx, state.leftWeb, px, pz, sinY, cosY, scale);
    }
    if (state.rightWeb.active) {
      this.drawWebAnchorLine(ctx, state.rightWeb, px, pz, sinY, cosY, scale);
    }

    // -----------------------------------------------------------------------
    // 4. Center Player Directional Arrow
    // -----------------------------------------------------------------------
    const arrowRelAngle = yaw - facingYaw;
    ctx.save();
    ctx.translate(RADAR_HALF_PX, RADAR_HALF_PX);
    ctx.rotate(arrowRelAngle);

    // Subtle dark halo outline for high legibility over landmarks & shorelines
    ctx.strokeStyle = COLOR_ARROW_SHADOW;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.stroke(this.arrowPath);

    ctx.fillStyle = COLOR_ARROW_FILL;
    ctx.fill(this.arrowPath);

    ctx.fillStyle = COLOR_ARROW_ACCENT;
    ctx.fill(this.arrowTailPath);
    ctx.restore();

    // Soft glass edge vignette inside disc
    if (this.vignetteGrad) {
      ctx.fillStyle = this.vignetteGrad;
      ctx.fillRect(0, 0, RADAR_SIZE_PX, RADAR_SIZE_PX);
    }

    ctx.restore(); // end circular disc clip

    // -----------------------------------------------------------------------
    // 5. Outer Glass Bezel, Rotating Heading Ticks & Orbiting `N` Compass Marker
    // -----------------------------------------------------------------------
    this.drawCompassAndBezel(ctx, yaw, sinY, cosY);
  }

  /** Removes DOM nodes and detaches all event listeners cleanly. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.onWindowResize);
    }

    if (this.container.parentNode) {
      this.container.parentNode.removeChild(this.container);
    }
  }

  // -------------------------------------------------------------------------
  // Private Rendering Helpers (Zero Per-Frame Allocations)
  // -------------------------------------------------------------------------

  private drawManhattanStreetGrid(
    ctx: CanvasRenderingContext2D,
    px: number,
    pz: number,
    radiusM: number,
    invScale: number
  ): void {
    // Project player world position into Manhattan 29°-rotated grid coordinates
    const uCenter = px * COS_GRID + pz * SIN_GRID;
    const vCenter = -px * SIN_GRID + pz * COS_GRID;
    const extent = radiusM * 1.32;

    const uMin = Math.floor((uCenter - extent) / GRID_SPACING_M) * GRID_SPACING_M;
    const uMax = Math.ceil((uCenter + extent) / GRID_SPACING_M) * GRID_SPACING_M;
    const vMin = Math.floor((vCenter - extent) / GRID_SPACING_M) * GRID_SPACING_M;
    const vMax = Math.ceil((vCenter + extent) / GRID_SPACING_M) * GRID_SPACING_M;

    ctx.save();
    ctx.rotate(MANHATTAN_GRID_ANGLE_RAD);
    ctx.strokeStyle = COLOR_GRID_STROKE;
    ctx.lineWidth = 0.7 * invScale;
    ctx.beginPath();

    for (let u = uMin; u <= uMax; u += GRID_SPACING_M) {
      ctx.moveTo(u, vMin);
      ctx.lineTo(u, vMax);
    }
    for (let v = vMin; v <= vMax; v += GRID_SPACING_M) {
      ctx.moveTo(uMin, v);
      ctx.lineTo(uMax, v);
    }

    ctx.stroke();
    ctx.restore();
  }

  private drawCrimeAndEnemyRadar(
    ctx: CanvasRenderingContext2D,
    px: number,
    pz: number,
    sinY: number,
    cosY: number,
    scale: number,
    nowMs: number
  ): void {
    const ringCycle = (nowMs * 0.00105) % 1;
    const breathe = 0.5 + 0.5 * Math.sin(nowMs * 0.0056);
    const telePulse = 0.5 + 0.5 * Math.sin(nowMs * 0.018);

    // 1. Active Crime Encounter Ring (or Rim-Clamped Directional Chevron if beyond radar radius)
    if (this.hasEncounter) {
      const dx = this.encounterX - px;
      const dz = this.encounterZ - pz;
      const rx = (dx * cosY - dz * sinY) * scale;
      const ry = (dx * sinY + dz * cosY) * scale;
      const distPx = Math.hypot(rx, ry);
      const maxInDiscR = RADAR_CLIP_RADIUS_PX - 8.5;

      if (distPx <= maxInDiscR) {
        const cx = RADAR_HALF_PX + rx;
        const cy = RADAR_HALF_PX + ry;

        // Subtle crimson tactical zone tint
        ctx.fillStyle = COLOR_CRIME_FILL;
        ctx.beginPath();
        ctx.arc(cx, cy, 9.2 + breathe * 1.1, 0, Math.PI * 2);
        ctx.fill();

        // Expanding subtle crimson radar ping ring
        ctx.globalAlpha = (1 - ringCycle) * 0.72;
        ctx.strokeStyle = COLOR_CRIME_RING;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.arc(cx, cy, 7.2 + ringCycle * 11.5, 0, Math.PI * 2);
        ctx.stroke();

        // Inner breathing perimeter ring
        ctx.globalAlpha = 0.62 + 0.28 * breathe;
        ctx.strokeStyle = COLOR_CRIME_RING_INNER;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.arc(cx, cy, 5.8 + breathe * 0.9, 0, Math.PI * 2);
        ctx.stroke();

        if (this.encounterIsRooftop) {
          // Tiny crisp rooftop square-diamond glyph
          ctx.save();
          ctx.translate(cx, cy);
          const glyphScale = 0.94 + 0.1 * breathe;
          ctx.scale(glyphScale, glyphScale);
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = COLOR_CRIME_GLYPH;
          ctx.fill(this.rooftopDiamondPath);
          ctx.strokeStyle = COLOR_CRIME_CORE;
          ctx.lineWidth = 0.85;
          ctx.stroke(this.rooftopDiamondPath);
          ctx.fillStyle = COLOR_CRIME_CORE;
          ctx.beginPath();
          ctx.arc(0, 0, 1.15, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          // Circular street crime pulse glyph
          ctx.globalAlpha = 0.72 + 0.24 * breathe;
          ctx.strokeStyle = COLOR_CRIME_GLYPH;
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.arc(cx, cy, 3.3 + breathe * 0.75, 0, Math.PI * 2);
          ctx.stroke();

          ctx.globalAlpha = 0.96;
          ctx.fillStyle = COLOR_CRIME_CORE;
          ctx.beginPath();
          ctx.arc(cx, cy, 1.65, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      } else if (distPx > 1e-4) {
        // Clamped pulsing crimson directional chevron right inside the radar rim
        const ux = rx / distPx;
        const uy = ry / distPx;
        const rimR = RADAR_CLIP_RADIUS_PX - 6.8;
        const ex = RADAR_HALF_PX + ux * rimR;
        const ey = RADAR_HALF_PX + uy * rimR;
        const angle = Math.atan2(uy, ux) + Math.PI * 0.5;

        // Soft pulsing crimson glow sprite behind rim chevron
        const haloR = 8.2 + 2.0 * breathe;
        ctx.globalAlpha = 0.42 + 0.34 * breathe;
        ctx.drawImage(this.enemyGlowSprite, ex - haloR, ey - haloR, haloR * 2, haloR * 2);

        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(angle);
        const chevScale = 0.94 + 0.12 * breathe;
        ctx.scale(chevScale, chevScale);

        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = COLOR_CRIME_CHEVRON_SHADOW;
        ctx.lineWidth = 2.0;
        ctx.lineJoin = 'round';
        ctx.stroke(this.crimeChevronPath);

        ctx.globalAlpha = 0.86 + 0.14 * breathe;
        ctx.fillStyle = COLOR_CRIME_GLYPH;
        ctx.fill(this.crimeChevronPath);

        // Tiny rooftop diamond pip tucked in chevron notch when encounter is on a rooftop
        if (this.encounterIsRooftop) {
          ctx.fillStyle = COLOR_CRIME_CORE;
          ctx.beginPath();
          ctx.moveTo(0, 1.9);
          ctx.lineTo(1.8, 3.7);
          ctx.lineTo(0, 5.5);
          ctx.lineTo(-1.8, 3.7);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
        ctx.globalAlpha = 1;
      }
    }

    // 2. Active Enemy Blips (crisp glowing #ff3b52 dots, brighter pulse when telegraphing)
    const maxBlipR = RADAR_CLIP_RADIUS_PX - 4.5;
    for (let i = 0; i < this.enemyCount; i++) {
      const dx = this.enemyX[i] - px;
      const dz = this.enemyZ[i] - pz;
      const distM = Math.hypot(dx, dz);

      const rotX = dx * cosY - dz * sinY;
      const rotY = dx * sinY + dz * cosY;

      let bx: number;
      let by: number;
      if (distM > 0.25) {
        // Monotonic near-field clarity offset clears the center player arrow in melee fights
        // while converging seamlessly to exact 1:1 Manhattan scale at city distances!
        const linPx = distM * scale;
        const nearBoostPx = 6.8 * (1 - Math.exp(-distM * 0.2)) * Math.exp(-distM * 0.00385);
        const mappedPx = linPx + nearBoostPx;
        if (mappedPx > maxBlipR) continue;
        const invDist = mappedPx / distM;
        bx = RADAR_HALF_PX + rotX * invDist;
        by = RADAR_HALF_PX + rotY * invDist;
      } else {
        bx = RADAR_HALF_PX + rotX * scale;
        by = RADAR_HALF_PX + rotY * scale;
      }

      const isHeavy = this.enemyArchetype[i] === 2;
      const isTelegraphing = this.enemyTelegraphing[i] === 1;

      if (isTelegraphing) {
        const glowR = (isHeavy ? 7.2 : 6.2) + 2.1 * telePulse;
        ctx.globalAlpha = 0.72 + 0.28 * telePulse;
        ctx.drawImage(this.enemyTelegraphSprite, bx - glowR, by - glowR, glowR * 2, glowR * 2);

        ctx.globalAlpha = 0.65 + 0.35 * telePulse;
        ctx.strokeStyle = COLOR_ENEMY_TELEGRAPH_RING;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(bx, by, (isHeavy ? 3.5 : 3.0) + 1.1 * telePulse, 0, Math.PI * 2);
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.fillStyle = COLOR_ENEMY_DOT;
        ctx.beginPath();
        ctx.arc(bx, by, isHeavy ? 2.6 : 2.15, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = COLOR_ENEMY_TELEGRAPH_CORE;
        ctx.beginPath();
        ctx.arc(bx, by, 1.05, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const glowR = (isHeavy ? 5.6 : 4.7) + 0.6 * breathe;
        ctx.globalAlpha = 0.78 + 0.16 * breathe;
        ctx.drawImage(this.enemyGlowSprite, bx - glowR, by - glowR, glowR * 2, glowR * 2);

        ctx.globalAlpha = 0.96;
        ctx.fillStyle = COLOR_ENEMY_DOT;
        ctx.beginPath();
        ctx.arc(bx, by, isHeavy ? 2.4 : 1.95, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawWebAnchorLine(
    ctx: CanvasRenderingContext2D,
    web: WebLineState,
    px: number,
    pz: number,
    sinY: number,
    cosY: number,
    scale: number
  ): void {
    const ax = web.anchor.x;
    const az = web.anchor.z;
    if (!Number.isFinite(ax) || !Number.isFinite(az)) return;

    const dx = ax - px;
    const dz = az - pz;
    const rx = dx * cosY - dz * sinY;
    const ry = dx * sinY + dz * cosY;
    const distM = Math.hypot(rx, ry);

    const shoot = clamp(web.shootProgress > 0 ? web.shootProgress : 1, 0.18, 1);

    // Anchor almost directly overhead -> crisp subtle overhead ring indicator
    if (distM < 0.25) {
      ctx.strokeStyle = COLOR_WEB_CORE;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(RADAR_HALF_PX, RADAR_HALF_PX, 9.5 * shoot, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    const ux = rx / distM;
    const uy = ry / distM;

    // Preserve exact bearing while keeping short 30-140m swings cleanly readable past the center arrow
    const truePx = distM * scale;
    const readablePx = WEB_LINE_MIN_PX + clamp(distM, 0, 160) * 0.125;
    const lineLen = Math.min(RADAR_CLIP_RADIUS_PX - 8, Math.max(truePx, Math.min(readablePx, WEB_LINE_MAX_PX)));
    const drawnLen = lineLen * shoot;

    const endX = RADAR_HALF_PX + ux * drawnLen;
    const endY = RADAR_HALF_PX + uy * drawnLen;
    const tensionBoost = clamp(web.tension, 0, 1) * 0.18;

    ctx.lineCap = 'round';

    // Subtle soft atmospheric aura behind the thin white silk line
    ctx.strokeStyle = COLOR_WEB_GLOW;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(RADAR_HALF_PX, RADAR_HALF_PX);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    // Crisp thin white web vector toward active anchor
    ctx.globalAlpha = clamp(0.84 + tensionBoost, 0, 1);
    ctx.strokeStyle = COLOR_WEB_CORE;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(RADAR_HALF_PX, RADAR_HALF_PX);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    // Crisp anchor point pip at tip
    ctx.fillStyle = COLOR_WEB_CORE;
    ctx.beginPath();
    ctx.arc(endX, endY, 1.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  private drawCompassAndBezel(
    ctx: CanvasRenderingContext2D,
    yaw: number,
    sinY: number,
    cosY: number
  ): void {
    // Rotating compass ticks (every 30°, skipping immediate neighborhood of `N` badge)
    const tickOuter = RADAR_CLIP_RADIUS_PX - 0.9;
    for (let i = 1; i < 12; i++) {
      // Base angle in world frame: 0 = North (-PI/2 on canvas), step 30° clockwise
      const angle = -Math.PI * 0.5 + yaw + (i * Math.PI) / 6;
      const isCardinal = i % 3 === 0;
      const tickInner = tickOuter - (isCardinal ? 4.2 : 2.2);
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);

      ctx.strokeStyle = isCardinal ? COLOR_TICK_MAJOR : COLOR_TICK_MINOR;
      ctx.lineWidth = isCardinal ? 1.1 : 0.8;
      ctx.beginPath();
      ctx.moveTo(RADAR_HALF_PX + ca * tickInner, RADAR_HALF_PX + sa * tickInner);
      ctx.lineTo(RADAR_HALF_PX + ca * tickOuter, RADAR_HALF_PX + sa * tickOuter);
      ctx.stroke();
    }

    // Crisp outer glass bezel ring + subtle inner rim highlight
    ctx.strokeStyle = COLOR_BEZEL_OUTER;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(RADAR_HALF_PX, RADAR_HALF_PX, RADAR_CLIP_RADIUS_PX + 0.25, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = COLOR_BEZEL_INNER;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.arc(RADAR_HALF_PX, RADAR_HALF_PX, RADAR_CLIP_RADIUS_PX - 1.3, 0, Math.PI * 2);
    ctx.stroke();

    // Fixed 12-o'clock forward camera heading micro-notch
    ctx.fillStyle = COLOR_HEADING_PIP;
    ctx.beginPath();
    ctx.moveTo(RADAR_HALF_PX, 1.0);
    ctx.lineTo(RADAR_HALF_PX - 2.4, 4.2);
    ctx.lineTo(RADAR_HALF_PX + 2.4, 4.2);
    ctx.closePath();
    ctx.fill();

    // Orbiting upright `N` compass marker along true North bearing (0, -1)
    const nx = RADAR_HALF_PX + sinY * COMPASS_ORBIT_RADIUS_PX;
    const ny = RADAR_HALF_PX - cosY * COMPASS_ORBIT_RADIUS_PX;

    ctx.fillStyle = COLOR_NORTH_BG;
    ctx.beginPath();
    ctx.arc(nx, ny, COMPASS_BADGE_RADIUS_PX, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = COLOR_NORTH_RING;
    ctx.lineWidth = 1.0;
    ctx.stroke();

    ctx.fillStyle = COLOR_NORTH_TEXT;
    ctx.fillText('N', nx, ny + 0.45);
  }

  private buildFallbackCoastPaths(): void {
    const manhattan = new Path2D();
    appendLatLonRing(manhattan, MANHATTAN_FALLBACK_LATLON);

    const outer = new Path2D();
    appendLatLonRing(outer, NJ_HUDSON_SHORE_LATLON);
    appendLatLonRing(outer, BROOKLYN_QUEENS_FALLBACK_LATLON);
    appendLatLonRing(outer, BRONX_FALLBACK_LATLON);

    this.manhattanPath = manhattan;
    this.outerLandPath = outer;
  }

  private configureCanvasResolution(): void {
    const nextDpr =
      typeof window !== 'undefined'
        ? clamp(window.devicePixelRatio || 1, 1, MAX_DPR)
        : 1;

    const pixelSize = Math.round(RADAR_SIZE_PX * nextDpr);
    if (this.canvas.width !== pixelSize || this.canvas.height !== pixelSize) {
      this.canvas.width = pixelSize;
      this.canvas.height = pixelSize;
    }
    this.dpr = nextDpr;

    const ctx = this.ctx;
    if (!ctx) return;

    // Configure compass font state once per backing-store resize (zero per-frame font parsing)
    ctx.font = COMPASS_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Pre-build static CanvasGradients once
    const waterGrad = ctx.createRadialGradient(
      RADAR_HALF_PX,
      RADAR_HALF_PX - 12,
      6,
      RADAR_HALF_PX,
      RADAR_HALF_PX,
      RADAR_CLIP_RADIUS_PX
    );
    waterGrad.addColorStop(0.0, 'rgba(13, 28, 48, 0.78)');
    waterGrad.addColorStop(0.65, 'rgba(8, 19, 34, 0.84)');
    waterGrad.addColorStop(1.0, 'rgba(4, 11, 22, 0.90)');
    this.waterGrad = waterGrad;

    const vignetteGrad = ctx.createRadialGradient(
      RADAR_HALF_PX,
      RADAR_HALF_PX,
      RADAR_CLIP_RADIUS_PX * 0.68,
      RADAR_HALF_PX,
      RADAR_HALF_PX,
      RADAR_CLIP_RADIUS_PX
    );
    vignetteGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0)');
    vignetteGrad.addColorStop(1.0, 'rgba(2, 7, 15, 0.44)');
    this.vignetteGrad = vignetteGrad;

    const viewConeGrad = ctx.createRadialGradient(
      RADAR_HALF_PX,
      RADAR_HALF_PX,
      4,
      RADAR_HALF_PX,
      RADAR_HALF_PX,
      34
    );
    viewConeGrad.addColorStop(0.0, 'rgba(214, 238, 255, 0.14)');
    viewConeGrad.addColorStop(1.0, 'rgba(214, 238, 255, 0.0)');
    this.viewConeGrad = viewConeGrad;
  }

  private applyVisibilityStyle(): void {
    const cs = this.container.style;
    if (this._visible) {
      cs.opacity = '1';
      cs.transform = 'scale(1) translateY(0px)';
    } else {
      cs.opacity = '0';
      cs.transform = 'scale(0.92) translateY(6px)';
    }
  }

  // -------------------------------------------------------------------------
  // Event Listeners (stable arrow references for clean teardown)
  // -------------------------------------------------------------------------

  private readonly onWindowResize = (): void => {
    if (this.disposed) return;
    this.configureCanvasResolution();
  };
}
