import type {
  CameraMode,
  HeroPhysicsState,
  HeroSuitId,
  PointLaunchTarget,
  TimeOfDayPreset,
  WeatherPreset,
} from '../types';
import type { SpawnPoint } from '../world/worldCoords';

export type QualityTierOption = 'auto' | 'quest3s-mobile' | 'pc-balanced' | 'pc-ultra';

export interface HudCallbacks {
  onStartPlay: () => void;
  onSelectCamera: (mode: CameraMode) => void;
  onSelectSuit?: (suit: HeroSuitId) => void | Promise<boolean>;
  onEnterVR: () => void;
  onSelectTimeOfDay: (preset: TimeOfDayPreset) => void;
  onSelectWeather?: (weather: WeatherPreset) => void;
  onTeleportLandmark: (spawn: SpawnPoint) => void;
  onToggleMute: () => boolean;
  onToggleMusic?: () => boolean;
  onToggleVrComfort: () => boolean;
  onToggleMinimap: () => void;
  onSelectQuality?: (tier: 'auto' | 'quest3s-mobile' | 'pc-balanced' | 'pc-ultra') => void;
  onMenuOpenChange?: (open: boolean) => void;
  onSpawnEncounter?: (kind: 'street' | 'rooftop') => void;
}

const APP_VERSION = 'v2.6.0';

const SUIT_OPTIONS: ReadonlyArray<{
  id: HeroSuitId;
  label: string;
  sub: string;
  tooltip: string;
}> = [
  {
    id: 'ps5-advanced',
    label: 'PS5 Advanced',
    sub: 'Marvel Rivals',
    tooltip: 'Switch to Spider-Man PS5 Advanced Suit (Sketchfab CC-BY, 50-bone IK)',
  },
  {
    id: 'ps5-symbiote',
    label: 'PS5 Symbiote',
    sub: 'Black Suit',
    tooltip: 'Switch to Spider-Man Symbiote Black Suit PS5 (Sketchfab CC-BY, 50-bone IK)',
  },
  {
    id: 'classic-blender',
    label: 'Classic Suit',
    sub: 'Advanced 2.0',
    tooltip: 'Switch to Classic Blender Advanced 2.0 Suit with mechanical eye lenses',
  },
];

const CAMERA_LABELS: Record<CameraMode, string> = {
  'third-person': '3RD',
  'first-person': '1ST',
  vr: 'VR',
};

const CAMERA_CARDS: ReadonlyArray<{
  mode: CameraMode;
  title: string;
  desc: string;
  keyLabel: string;
}> = [
  { mode: 'third-person', title: '3rd Person', desc: 'Cinematic Follow', keyLabel: '1' },
  { mode: 'first-person', title: '1st Person', desc: 'Mask View', keyLabel: '2' },
  { mode: 'vr', title: 'VR / VR-Sim', desc: 'Dual-Hand Aim', keyLabel: '3' },
];

const TIME_PRESETS: ReadonlyArray<{
  preset: TimeOfDayPreset;
  title: string;
  subtitle: string;
}> = [
  { preset: 'golden-hour', title: 'Golden Hour', subtitle: 'Manhattanhenge Sun' },
  { preset: 'midday', title: 'Midday', subtitle: 'Crisp Azure Daylight' },
  { preset: 'neon-rain-night', title: 'Neon Rain Night', subtitle: 'Wet Midtown Reflections' },
  { preset: 'dawn', title: 'Dawn', subtitle: 'Hudson Sunrise Mist' },
];

const WEATHER_PRESETS: ReadonlyArray<{
  weather: WeatherPreset;
  label: string;
  tooltip: string;
}> = [
  { weather: 'clear', label: 'Clear', tooltip: 'Crisp Manhattan sky with light cirrus wisps (Y to cycle)' },
  { weather: 'partly-cloudy', label: 'Clouds', tooltip: 'Volumetric 3D cumulus & moving street cloud shadows' },
  { weather: 'overcast', label: 'Overcast', tooltip: 'Moody Atlantic cloud deck with soft diffuse light' },
  { weather: 'rain', label: 'Rain', tooltip: 'Multi-layered rain, puddles & neon reflections' },
  { weather: 'thunderstorm', label: 'Storm', tooltip: 'Cumulonimbus anvils, 3D lightning bolts & rolling thunder' },
  { weather: 'fog', label: 'Fog', tooltip: 'Low-altitude Hudson mist & crepuscular shafts' },
  { weather: 'snow', label: 'Snow', tooltip: 'Swirling NYC winter snowfall & frosted rooftops' },
];

const QUALITY_OPTIONS: ReadonlyArray<{
  tier: QualityTierOption;
  label: string;
  tooltip: string;
}> = [
  {
    tier: 'auto',
    label: 'Auto',
    tooltip: 'Auto-detect optimal settings for Meta Quest 3S VR or PC GPU (Alt+Q)',
  },
  {
    tier: 'quest3s-mobile',
    label: 'Quest 3S VR',
    tooltip: '72Hz Meta Quest 3S Mobile VR profile (hardware FFR, lean stereo draw budget)',
  },
  {
    tier: 'pc-balanced',
    label: 'PC Balanced',
    tooltip: '60 FPS Balanced PBR + shadows + HDR bloom for mid-range PC GPUs',
  },
  {
    tier: 'pc-ultra',
    label: 'PC Ultra',
    tooltip: 'Maximum Manhattan detail, 2K shadows & extended skyline draw distance',
  },
];

const QUALITY_LABELS: Record<QualityTierOption, string> = {
  auto: 'Auto',
  'quest3s-mobile': 'Quest 3S VR',
  'pc-balanced': 'PC Balanced',
  'pc-ultra': 'PC Ultra',
};

function parseQualityTier(raw: string): {
  selected: QualityTierOption | null;
  resolved: Exclude<QualityTierOption, 'auto'> | null;
  display: string;
} {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  const resolved: Exclude<QualityTierOption, 'auto'> | null =
    lower.includes('quest3s') || lower.includes('mobile')
      ? 'quest3s-mobile'
      : lower.includes('ultra')
        ? 'pc-ultra'
        : lower.includes('balanced')
          ? 'pc-balanced'
          : null;

  if (lower === 'auto' || lower.startsWith('auto')) {
    return {
      selected: 'auto',
      resolved,
      display: resolved ? `Auto · ${QUALITY_LABELS[resolved]}` : 'Auto',
    };
  }

  if (resolved) {
    return {
      selected: resolved,
      resolved,
      display: QUALITY_LABELS[resolved],
    };
  }

  return {
    selected: null,
    resolved: null,
    display: trimmed.length > 0 ? trimmed : 'Auto',
  };
}

const START_CONTROLS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'WASD', label: 'Move' },
  { key: 'LMB / RMB', label: 'Web-Swing' },
  { key: 'Space', label: 'Jump' },
  { key: 'Shift', label: 'Web-Zip' },
  { key: 'E', label: 'Point-Launch' },
  { key: 'Ctrl', label: 'Dive' },
  { key: 'F', label: 'Glide' },
  { key: '1 / 2 / 3', label: 'Camera' },
  { key: 'Tab', label: 'Menu' },
];

const CHEATSHEET_ITEMS: ReadonlyArray<{ action: string; keys: readonly string[] }> = [
  { action: 'Move / Carve / Wall-Run', keys: ['WASD'] },
  { action: 'Web-Swing (L/R in VR-Sim)', keys: ['LMB', 'RMB'] },
  { action: 'Jump / Release Launch', keys: ['Space'] },
  { action: 'Web-Zip / Sprint', keys: ['Shift'] },
  { action: 'Point-Launch to Perch', keys: ['E'] },
  { action: 'Dive-Bomb Boost', keys: ['Ctrl', 'C'] },
  { action: 'Toggle Web-Wings Glide', keys: ['F'] },
  { action: 'Camera Mode / Cycle', keys: ['1-3', 'V'] },
  { action: 'Cycle Time / Weather', keys: ['T', 'Y'] },
  { action: 'Toggle Minimap', keys: ['M'] },
  { action: 'Pause / Command Menu', keys: ['Tab', 'Esc'] },
];

const MOVEMENT_START_CODES = new Set<string>([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function createVrHeadsetSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const body = document.createElementNS(ns, 'path');
  body.setAttribute(
    'd',
    'M3 9.5A2.5 2.5 0 0 1 5.5 7h13A2.5 2.5 0 0 1 21 9.5v5a2.5 2.5 0 0 1-2.5 2.5h-3.1a1.5 1.5 0 0 1-1.3-.75l-.68-1.18a1.65 1.65 0 0 0-2.84 0l-.68 1.18a1.5 1.5 0 0 1-1.3.75H5.5A2.5 2.5 0 0 1 3 14.5v-5Z'
  );
  const leftLens = document.createElementNS(ns, 'circle');
  leftLens.setAttribute('cx', '8.25');
  leftLens.setAttribute('cy', '11.8');
  leftLens.setAttribute('r', '1.55');
  const rightLens = document.createElementNS(ns, 'circle');
  rightLens.setAttribute('cx', '15.75');
  rightLens.setAttribute('cy', '11.8');
  rightLens.setAttribute('r', '1.55');

  svg.append(body, leftLens, rightLens);
  return svg;
}

function createPointReticleSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'shny-point-svg');
  svg.setAttribute('viewBox', '0 0 42 42');
  svg.setAttribute('aria-hidden', 'true');

  // Outer precision diamond
  const outer = document.createElementNS(ns, 'polygon');
  outer.setAttribute('class', 'shny-point-outer');
  outer.setAttribute('points', '21,3 39,21 21,39 3,21');
  outer.setAttribute('stroke-width', '1.75');
  outer.setAttribute('stroke-linejoin', 'miter');

  // Inner corner ticks for sharp tactical legibility
  const innerFrame = document.createElementNS(ns, 'polygon');
  innerFrame.setAttribute('points', '21,10.5 31.5,21 21,31.5 10.5,21');
  innerFrame.setAttribute('fill', 'none');
  innerFrame.setAttribute('stroke', 'rgba(103, 232, 249, 0.72)');
  innerFrame.setAttribute('stroke-width', '1.1');

  // Center luminous diamond pip
  const core = document.createElementNS(ns, 'polygon');
  core.setAttribute('class', 'shny-point-inner');
  core.setAttribute('points', '21,17.2 24.8,21 21,24.8 17.2,21');

  svg.append(outer, innerFrame, core);
  return svg;
}

function createOptionIconSvg(kind: 'audio' | 'music' | 'vr-comfort' | 'minimap'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  if (kind === 'audio') {
    const p1 = document.createElementNS(ns, 'polygon');
    p1.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
    const p3 = document.createElementNS(ns, 'path');
    p3.setAttribute('d', 'M19.07 4.93a10 10 0 0 1 0 14.14');
    svg.append(p1, p2, p3);
  } else if (kind === 'music') {
    const stem = document.createElementNS(ns, 'path');
    stem.setAttribute('d', 'M9 18V5l12-2v13');
    const note1 = document.createElementNS(ns, 'circle');
    note1.setAttribute('cx', '6');
    note1.setAttribute('cy', '18');
    note1.setAttribute('r', '3');
    const note2 = document.createElementNS(ns, 'circle');
    note2.setAttribute('cx', '18');
    note2.setAttribute('cy', '16');
    note2.setAttribute('r', '3');
    svg.append(stem, note1, note2);
  } else if (kind === 'vr-comfort') {
    const c1 = document.createElementNS(ns, 'circle');
    c1.setAttribute('cx', '12');
    c1.setAttribute('cy', '12');
    c1.setAttribute('r', '9');
    const c2 = document.createElementNS(ns, 'circle');
    c2.setAttribute('cx', '12');
    c2.setAttribute('cy', '12');
    c2.setAttribute('r', '4');
    svg.append(c1, c2);
  } else {
    const p = document.createElementNS(ns, 'polygon');
    p.setAttribute('points', '3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21 3 6');
    const l1 = document.createElementNS(ns, 'line');
    l1.setAttribute('x1', '9');
    l1.setAttribute('y1', '3');
    l1.setAttribute('x2', '9');
    l1.setAttribute('y2', '18');
    const l2 = document.createElementNS(ns, 'line');
    l2.setAttribute('x1', '15');
    l2.setAttribute('y1', '6');
    l2.setAttribute('x2', '15');
    l2.setAttribute('y2', '21');
    svg.append(p, l1, l2);
  }

  return svg;
}

/**
 * Ultra-sleek minimalist glassmorphic Start Screen, In-Game HUD (< 3% viewport),
 * 3D-projected Point-Launch Diamond Reticle, and Tab/Esc Command & Fast-Travel Menu.
 *
 * Strictly zero trick banners, trick-name popups, or combo overlays (AGENTS.md).
 * Zero per-frame DOM thrashing or allocations inside `update()`.
 */
export class HudAndMenu {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly layer: HTMLDivElement;

  // Start Overlay elements
  private readonly startOverlay: HTMLDivElement;
  private readonly startVrBtn: HTMLButtonElement;
  private readonly startVrDot: HTMLSpanElement;

  // In-Game HUD elements
  private readonly hudContainer: HTMLDivElement;
  private readonly crosshairEl: HTMLDivElement;
  private readonly reticleEl: HTMLDivElement;
  private readonly reticleDistEl: HTMLSpanElement;
  private readonly quickZoneEl: HTMLDivElement;
  private readonly quickCamButtons = new Map<CameraMode, HTMLButtonElement>();
  private readonly quickFpsBadge: HTMLSpanElement;
  private readonly quickFpsValue: HTMLSpanElement;

  // Bottom-Right Telemetry Pill elements
  private readonly telemetryPill: HTMLDivElement;
  private readonly speedValEl: HTMLSpanElement;
  private readonly altValEl: HTMLSpanElement;
  private readonly districtEl: HTMLSpanElement;
  private readonly camBadgeEl: HTMLSpanElement;

  // Pause / Command Menu elements
  private readonly menuBackdrop: HTMLDivElement;
  private readonly menuStatusEl: HTMLSpanElement;
  private readonly menuCamCards = new Map<CameraMode, HTMLButtonElement>();
  private readonly menuSuitButtons = new Map<HeroSuitId, HTMLButtonElement>();
  private readonly menuTodCards = new Map<TimeOfDayPreset, HTMLButtonElement>();
  private readonly menuWeatherButtons = new Map<WeatherPreset, HTMLButtonElement>();
  private readonly menuQualityButtons = new Map<QualityTierOption, HTMLButtonElement>();
  private readonly qualityActiveBadgeEl: HTMLSpanElement;
  private readonly qualityActiveLabelEl: HTMLSpanElement;
  private readonly menuVrBtn: HTMLButtonElement;
  private readonly menuVrDot: HTMLSpanElement;
  private readonly menuVrStatusEl: HTMLSpanElement;
  private readonly muteRowBtn: HTMLButtonElement;
  private readonly muteStateEl: HTMLSpanElement;
  private readonly musicRowBtn: HTMLButtonElement;
  private readonly musicStateEl: HTMLSpanElement;
  private readonly vrComfortRowBtn: HTMLButtonElement;
  private readonly vrComfortStateEl: HTMLSpanElement;
  private readonly minimapRowBtn: HTMLButtonElement;
  private readonly minimapStateEl: HTMLSpanElement;

  // Runtime state
  private startVisible = true;
  private menuOpen = false;
  private vrAvailable = false;
  private isPointerLocked = false;
  private audioMuted = false;
  private musicEnabled = true;
  private vrComfortEnabled = true;
  private minimapEnabled = true;
  private disposed = false;

  // Cached viewport dimensions (updated on resize only — zero layout reads in update())
  private viewportW = typeof window !== 'undefined' ? window.innerWidth : 1920;
  private viewportH = typeof window !== 'undefined' ? window.innerHeight : 1080;

  // Cached HUD values to prevent redundant DOM mutations inside update()
  private lastSpeedKmh = -1;
  private lastAltM = -1;
  private lastDistrict = '';
  private lastCameraMode: CameraMode | null = null;
  private lastHeroSuit: HeroSuitId | null = null;
  private lastTimePreset: TimeOfDayPreset | null = null;
  private lastWeatherPreset: WeatherPreset | null = null;
  private lastQualityTier: string | null = null;
  private awaitingAutoResolution = false;
  private lastFps = -1;
  private lastLoadedTiles = -1;
  private lastFpsTier: 'ok' | 'warn' | 'low' = 'ok';
  private lastHighSpeed = false;
  private lastCrosshairVisible = false;
  private lastReticleVisible = false;
  private lastReticleDistM = -1;
  private lastReticleKind: PointLaunchTarget['kind'] | null = null;
  private reticleX = 0;
  private reticleY = 0;
  private lastRenderedReticleX = -9999;
  private lastRenderedReticleY = -9999;

  constructor(root: HTMLElement, spawns: SpawnPoint[], callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;

    this.layer = createEl('div', 'shny-ui-layer');

    // -----------------------------------------------------------------------
    // 1. Start Overlay
    // -----------------------------------------------------------------------
    this.startOverlay = createEl('div', 'shny-start-overlay');
    this.startOverlay.setAttribute('role', 'dialog');
    this.startOverlay.setAttribute('aria-label', 'Super Hero New York Start Screen');

    const topbar = createEl('div', 'shny-start-topbar');
    const eyebrow = createEl('div', 'shny-start-eyebrow');
    eyebrow.append(
      createEl('span', 'shny-live-dot'),
      document.createTextNode('Live 1:1 Manhattan Engine')
    );
    const versionBadge = createEl('div', 'shny-version-pill', APP_VERSION);
    topbar.append(eyebrow, versionBadge);

    const hero = createEl('div', 'shny-start-hero');
    const titleAccent = createEl('div', 'shny-title-accent');
    const title = createEl('h1', 'shny-start-title', 'SUPER HERO NEW YORK');
    const subtitle = createEl(
      'p',
      'shny-start-subtitle',
      '1:1 Photorealistic Manhattan · 3rd Person · 1st Person · WebXR VR'
    );

    const actions = createEl('div', 'shny-start-actions');

    const playBtn = createEl('button', 'shny-btn-primary');
    playBtn.type = 'button';
    playBtn.textContent = 'SWING INTO MANHATTAN';
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.triggerStartPlay();
    });

    this.startVrBtn = createEl('button', 'shny-btn-vr');
    this.startVrBtn.type = 'button';
    this.startVrDot = createEl('span', 'shny-vr-dot');
    this.startVrBtn.append(
      createVrHeadsetSvg(),
      document.createTextNode('Enter VR'),
      this.startVrDot
    );
    this.startVrBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!this.vrAvailable) return;
      this.hideStartScreen();
      this.callbacks.onEnterVR();
    });

    actions.append(playBtn, this.startVrBtn);
    hero.append(titleAccent, title, subtitle, actions);

    const startFooter = createEl('div', 'shny-start-footer');
    const controlsStrip = createEl('div', 'shny-controls-strip');
    for (const item of START_CONTROLS) {
      const chip = createEl('span', 'shny-ctrl-chip');
      chip.append(createEl('kbd', 'shny-kbd', item.key), document.createTextNode(item.label));
      controlsStrip.append(chip);
    }
    const startHint = createEl(
      'div',
      'shny-start-hint',
      `Click or press WASD to launch · ${APP_VERSION}`
    );
    startFooter.append(controlsStrip, startHint);

    this.startOverlay.append(topbar, hero, startFooter);

    // -----------------------------------------------------------------------
    // 2. Minimal In-Game HUD
    // -----------------------------------------------------------------------
    this.hudContainer = createEl('div', 'shny-hud');
    this.hudContainer.setAttribute('aria-hidden', 'true');

    // 2a. Subtle Crosshair Dot (1st-Person / VR-Sim ONLY)
    this.crosshairEl = createEl('div', 'shny-crosshair');
    this.crosshairEl.append(
      createEl('span', 'shny-crosshair-ring'),
      createEl('span', 'shny-crosshair-dot')
    );

    // 2b. 3D-Projected Point-Launch Diamond Reticle ([E])
    this.reticleEl = createEl('div', 'shny-point-reticle');
    const reticleAnchor = createEl('div', 'shny-point-reticle-anchor');
    const diamondWrap = createEl('div', 'shny-point-diamond-wrap');
    diamondWrap.append(createPointReticleSvg());
    const promptPill = createEl('div', 'shny-point-prompt');
    const keyBadge = createEl('span', 'shny-point-key', 'E');
    this.reticleDistEl = createEl('span', 'shny-point-dist', '0m');
    promptPill.append(keyBadge, this.reticleDistEl);
    reticleAnchor.append(diamondWrap, promptPill);
    this.reticleEl.append(reticleAnchor);

    // 2c. Compact Top-Right Quick-Action Strip
    this.quickZoneEl = createEl('div', 'shny-quick-zone');
    const quickStrip = createEl('div', 'shny-quick-strip');
    quickStrip.addEventListener('mousedown', (e) => e.stopPropagation());

    const quickModes: readonly CameraMode[] = ['third-person', 'first-person', 'vr'];
    for (const mode of quickModes) {
      const btn = createEl('button', 'shny-quick-btn', CAMERA_LABELS[mode]);
      btn.type = 'button';
      btn.title = `Switch camera to ${CAMERA_LABELS[mode]}`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.lastCameraMode = mode;
        this.syncCameraHighlight(mode);
        this.callbacks.onSelectCamera(mode);
      });
      this.quickCamButtons.set(mode, btn);
      quickStrip.append(btn);
    }

    const menuQuickBtn = createEl('button', 'shny-quick-btn shny-quick-menu-btn', 'Menu (Tab)');
    menuQuickBtn.type = 'button';
    menuQuickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setMenuOpen(!this.menuOpen);
    });

    this.quickFpsBadge = createEl('span', 'shny-fps-badge');
    const fpsDot = createEl('span', 'shny-fps-dot');
    this.quickFpsValue = createEl('span', undefined, '-- FPS');
    this.quickFpsBadge.append(fpsDot, this.quickFpsValue);

    quickStrip.append(
      createEl('span', 'shny-quick-sep'),
      menuQuickBtn,
      createEl('span', 'shny-quick-sep'),
      this.quickFpsBadge
    );
    this.quickZoneEl.append(quickStrip);

    // 2d. Bottom-Right Glass Telemetry Pill
    this.telemetryPill = createEl('div', 'shny-telemetry-pill');

    const speedMetric = createEl('span', 'shny-metric');
    this.speedValEl = createEl('span', 'shny-metric-val shny-speed-val', '0');
    speedMetric.append(this.speedValEl, createEl('span', 'shny-metric-unit', 'km/h'));

    const altMetric = createEl('span', 'shny-metric');
    this.altValEl = createEl('span', 'shny-metric-val', '0');
    altMetric.append(this.altValEl, createEl('span', 'shny-metric-unit', 'm'));

    this.districtEl = createEl('span', 'shny-district-name', 'Midtown South');
    this.camBadgeEl = createEl('span', 'shny-cam-badge', '3RD');
    this.camBadgeEl.dataset.mode = 'third-person';

    const tabHint = createEl('span', 'shny-tab-hint');
    tabHint.append(createEl('kbd', 'shny-kbd', 'Tab'), document.createTextNode('Menu'));

    this.telemetryPill.append(
      speedMetric,
      createEl('span', 'shny-pill-sep'),
      altMetric,
      createEl('span', 'shny-pill-sep'),
      this.districtEl,
      createEl('span', 'shny-pill-sep'),
      this.camBadgeEl,
      createEl('span', 'shny-pill-sep'),
      tabHint
    );

    this.hudContainer.append(
      this.crosshairEl,
      this.reticleEl,
      this.quickZoneEl,
      this.telemetryPill
    );

    // -----------------------------------------------------------------------
    // 3. Pause / Command Menu (Tab or Esc)
    // -----------------------------------------------------------------------
    this.menuBackdrop = createEl('div', 'shny-menu-backdrop');
    this.menuBackdrop.setAttribute('role', 'dialog');
    this.menuBackdrop.setAttribute('aria-modal', 'true');
    this.menuBackdrop.setAttribute('aria-label', 'Command Menu');
    this.menuBackdrop.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      if (e.target === this.menuBackdrop) {
        this.setMenuOpen(false);
      }
    });

    const menuPanel = createEl('div', 'shny-menu-panel');
    menuPanel.addEventListener('mousedown', (e) => e.stopPropagation());

    // Header
    const menuHeader = createEl('div', 'shny-menu-header');
    const brand = createEl('div', 'shny-menu-brand');
    const brandText = createEl('div');
    brandText.append(
      createEl('h2', 'shny-menu-title', 'Super Hero New York'),
      createEl('div', 'shny-menu-sub', 'Command Menu · 1:1 Manhattan')
    );
    brand.append(createEl('span', 'shny-menu-bar'), brandText);

    const headerRight = createEl('div', 'shny-menu-header-right');
    this.menuStatusEl = createEl('span', 'shny-menu-status', `-- FPS · 0 Tiles · ${APP_VERSION}`);

    const closeBtn = createEl('button', 'shny-menu-close');
    closeBtn.type = 'button';
    closeBtn.append(document.createTextNode('Resume'), createEl('kbd', 'shny-kbd', 'Tab'));
    closeBtn.addEventListener('click', () => this.setMenuOpen(false));

    headerRight.append(this.menuStatusEl, closeBtn);
    menuHeader.append(brand, headerRight);

    // Body (2 columns)
    const menuBody = createEl('div', 'shny-menu-body');
    const leftCol = createEl('div', 'shny-menu-col');
    const rightCol = createEl('div', 'shny-menu-col');

    // -- Left 1: Camera Mode --
    const camSection = createEl('section', 'shny-section');
    const camHead = createEl('div', 'shny-section-head');
    camHead.append(
      createEl('h3', 'shny-section-title', 'Camera Mode'),
      createEl('span', 'shny-section-meta', 'Keys 1 · 2 · 3')
    );

    const camGrid = createEl('div', 'shny-cam-grid');
    for (const card of CAMERA_CARDS) {
      const btn = createEl('button', 'shny-cam-card');
      btn.type = 'button';
      const top = createEl('div', 'shny-cam-card-top');
      top.append(
        createEl('span', 'shny-cam-card-name', card.title),
        createEl('kbd', 'shny-kbd', card.keyLabel)
      );
      btn.append(top, createEl('span', 'shny-cam-card-desc', card.desc));
      btn.addEventListener('click', () => {
        this.lastCameraMode = card.mode;
        this.syncCameraHighlight(card.mode);
        this.callbacks.onSelectCamera(card.mode);
      });
      this.menuCamCards.set(card.mode, btn);
      camGrid.append(btn);
    }

    this.menuVrBtn = createEl('button', 'shny-btn-vr shny-menu-vr-btn');
    this.menuVrBtn.type = 'button';
    const menuVrLeft = createEl('span', 'shny-menu-vr-left');
    this.menuVrDot = createEl('span', 'shny-vr-dot');
    menuVrLeft.append(
      createVrHeadsetSvg(),
      document.createTextNode('Enter WebXR VR'),
      this.menuVrDot
    );
    this.menuVrStatusEl = createEl('span', 'shny-menu-vr-status', 'No Headset · Press 3 for Sim');
    this.menuVrBtn.append(menuVrLeft, this.menuVrStatusEl);
    this.menuVrBtn.addEventListener('click', () => {
      if (!this.vrAvailable) return;
      this.setMenuOpen(false);
      this.callbacks.onEnterVR();
    });

    camSection.append(camHead, camGrid, this.menuVrBtn);

    // -- Left 1b: Hero Suit Selector (Command Menu ONLY — ZERO gameplay HUD overlays!) --
    const suitSection = createEl('section', 'shny-section');
    const suitHead = createEl('div', 'shny-section-head');
    suitHead.append(
      createEl('h3', 'shny-section-title', 'Hero Suit'),
      createEl('span', 'shny-section-meta', '50-Bone IK · Live Swap')
    );

    const suitRow = createEl('div', 'shny-suit-row');
    suitRow.setAttribute('role', 'radiogroup');
    suitRow.setAttribute('aria-label', 'Hero Suit');
    for (const opt of SUIT_OPTIONS) {
      const btn = createEl('button', 'shny-suit-btn');
      btn.type = 'button';
      btn.dataset.suit = opt.id;
      btn.title = opt.tooltip;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', opt.id === 'ps5-advanced' ? 'true' : 'false');
      btn.append(
        createEl('span', 'shny-suit-name', opt.label),
        createEl('span', 'shny-suit-sub', opt.sub)
      );
      btn.addEventListener('click', () => {
        this.lastHeroSuit = opt.id;
        this.syncSuitHighlight(opt.id);
        void this.callbacks.onSelectSuit?.(opt.id);
      });
      this.menuSuitButtons.set(opt.id, btn);
      suitRow.append(btn);
    }
    suitSection.append(suitHead, suitRow);

    // -- Left 2: Atmosphere / Time of Day --
    const todSection = createEl('section', 'shny-section');
    const todHead = createEl('div', 'shny-section-head');
    todHead.append(
      createEl('h3', 'shny-section-title', 'Atmosphere & Time of Day'),
      createEl('span', 'shny-section-meta', 'PBR Sky')
    );

    const todGrid = createEl('div', 'shny-tod-grid');
    for (const item of TIME_PRESETS) {
      const btn = createEl('button', 'shny-tod-card');
      btn.type = 'button';
      const swatch = createEl('span', 'shny-tod-swatch');
      swatch.dataset.preset = item.preset;
      const info = createEl('span', 'shny-tod-info');
      info.append(
        createEl('span', 'shny-tod-name', item.title),
        createEl('span', 'shny-tod-sub', item.subtitle)
      );
      btn.append(swatch, info);
      btn.addEventListener('click', () => {
        this.lastTimePreset = item.preset;
        this.syncTimeHighlight(item.preset);
        this.callbacks.onSelectTimeOfDay(item.preset);
      });
      this.menuTodCards.set(item.preset, btn);
      todGrid.append(btn);
    }
    todSection.append(todHead, todGrid);

    // -- Left 2b: Volumetric Weather & Clouds Selector --
    const weatherRow = createEl('div', 'shny-weather-row');
    weatherRow.setAttribute('role', 'radiogroup');
    weatherRow.setAttribute('aria-label', 'Weather & Volumetric Clouds');
    for (const w of WEATHER_PRESETS) {
      const btn = createEl('button', 'shny-weather-btn', w.label);
      btn.type = 'button';
      btn.dataset.weather = w.weather;
      btn.title = w.tooltip;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', w.weather === 'partly-cloudy' ? 'true' : 'false');
      btn.addEventListener('click', () => {
        this.lastWeatherPreset = w.weather;
        this.syncWeatherHighlight(w.weather);
        this.callbacks.onSelectWeather?.(w.weather);
      });
      this.menuWeatherButtons.set(w.weather, btn);
      weatherRow.append(btn);
    }
    todSection.append(weatherRow);

    // -- Left 3: Performance Profile Selector --
    const perfSection = createEl('section', 'shny-section');
    const perfHead = createEl('div', 'shny-section-head');
    this.qualityActiveBadgeEl = createEl('span', 'shny-quality-active-badge');
    this.qualityActiveBadgeEl.dataset.tier = 'auto';
    this.qualityActiveBadgeEl.title = 'Active performance tier (Alt+Q to cycle)';
    this.qualityActiveLabelEl = createEl('span', undefined, 'Auto');
    this.qualityActiveBadgeEl.append(
      createEl('span', 'shny-quality-dot'),
      this.qualityActiveLabelEl
    );
    perfHead.append(
      createEl('h3', 'shny-section-title', 'Performance Profile'),
      this.qualityActiveBadgeEl
    );

    const qualityRow = createEl('div', 'shny-quality-row');
    qualityRow.setAttribute('role', 'radiogroup');
    qualityRow.setAttribute('aria-label', 'Performance Profile');
    for (const opt of QUALITY_OPTIONS) {
      const btn = createEl('button', 'shny-quality-btn', opt.label);
      btn.type = 'button';
      btn.dataset.tier = opt.tier;
      btn.title = opt.tooltip;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', opt.tier === 'auto' ? 'true' : 'false');
      btn.addEventListener('click', () => {
        if (opt.tier === 'auto') {
          const currentResolved =
            this.lastQualityTier !== null ? parseQualityTier(this.lastQualityTier).resolved : null;
          this.awaitingAutoResolution = true;
          this.syncQualityHighlight(
            'auto',
            currentResolved,
            currentResolved ? `Auto · ${QUALITY_LABELS[currentResolved]}` : 'Auto'
          );
        } else {
          this.awaitingAutoResolution = false;
          this.lastQualityTier = opt.tier;
          this.syncQualityHighlight(opt.tier, opt.tier, QUALITY_LABELS[opt.tier]);
        }
        this.callbacks.onSelectQuality?.(opt.tier);
      });
      this.menuQualityButtons.set(opt.tier, btn);
      qualityRow.append(btn);
    }
    perfSection.append(perfHead, qualityRow);

    // -- Left 4: Options --
    const optSection = createEl('section', 'shny-section');
    const optHead = createEl('div', 'shny-section-head');
    optHead.append(createEl('h3', 'shny-section-title', 'Options'));

    const optList = createEl('div', 'shny-options-list');

    // Audio Mute toggle
    const muteRow = this.createToggleRow('Audio Mute', 'audio', 'Off', false);
    this.muteRowBtn = muteRow.button;
    this.muteStateEl = muteRow.stateEl;
    this.muteRowBtn.addEventListener('click', () => {
      const muted = this.callbacks.onToggleMute();
      this.audioMuted = Boolean(muted);
      this.syncToggleVisual(this.muteRowBtn, this.muteStateEl, this.audioMuted, 'Muted', 'Off');
    });

    // Adaptive Music toggle (Calm <-> Swing vertical soundtrack)
    const musicRow = this.createToggleRow('Adaptive Music', 'music', 'On', true);
    this.musicRowBtn = musicRow.button;
    this.musicStateEl = musicRow.stateEl;
    this.musicRowBtn.title = 'Toggle adaptive Blood Cultures-inspired Calm ↔ Swing soundtrack';
    this.musicRowBtn.addEventListener('click', () => {
      if (this.callbacks.onToggleMusic) {
        this.musicEnabled = Boolean(this.callbacks.onToggleMusic());
      } else {
        this.musicEnabled = !this.musicEnabled;
      }
      this.syncToggleVisual(this.musicRowBtn, this.musicStateEl, this.musicEnabled, 'On', 'Off');
    });

    // VR Comfort Vignette toggle
    const comfortRow = this.createToggleRow('VR Comfort Vignette', 'vr-comfort', 'On', true);
    this.vrComfortRowBtn = comfortRow.button;
    this.vrComfortStateEl = comfortRow.stateEl;
    this.vrComfortRowBtn.addEventListener('click', () => {
      const enabled = this.callbacks.onToggleVrComfort();
      this.vrComfortEnabled = Boolean(enabled);
      this.syncToggleVisual(
        this.vrComfortRowBtn,
        this.vrComfortStateEl,
        this.vrComfortEnabled,
        'On',
        'Off'
      );
    });

    // Minimap toggle (M)
    const minimapRow = this.createToggleRow('Manhattan Minimap', 'minimap', 'On', true, 'M');
    this.minimapRowBtn = minimapRow.button;
    this.minimapStateEl = minimapRow.stateEl;
    this.minimapRowBtn.addEventListener('click', () => {
      this.triggerToggleMinimap();
    });

    optList.append(this.muteRowBtn, this.musicRowBtn, this.vrComfortRowBtn, this.minimapRowBtn);
    optSection.append(optHead, optList);

    leftCol.append(camSection, suitSection, todSection, perfSection, optSection);

    // -- Right 1: Manhattan Fast Travel (10 Iconic Landmarks) --
    const travelSection = createEl('section', 'shny-section');
    const travelHead = createEl('div', 'shny-section-head');
    travelHead.append(
      createEl('h3', 'shny-section-title', 'Manhattan Fast Travel'),
      createEl(
        'span',
        'shny-section-meta',
        `${spawns.length} Iconic Landmark${spawns.length === 1 ? '' : 's'}`
      )
    );

    const landmarkGrid = createEl('div', 'shny-landmark-grid');
    for (const spawn of spawns) {
      const card = createEl('button', 'shny-landmark-card');
      card.type = 'button';
      const textWrap = createEl('span', 'shny-landmark-text');
      textWrap.append(
        createEl('span', 'shny-landmark-name', spawn.label),
        createEl('span', 'shny-landmark-district', spawn.district)
      );
      const altBadge = createEl('span', 'shny-landmark-alt', `${Math.max(0, Math.round(spawn.y))}m`);
      card.append(textWrap, altBadge);
      card.addEventListener('click', () => {
        this.callbacks.onTeleportLandmark(spawn);
        this.setMenuOpen(false);
      });
      landmarkGrid.append(card);
    }
    travelSection.append(travelHead, landmarkGrid);

    // -- Right 1b: On-Demand Crime Dispatch (Command Menu ONLY — never on gameplay HUD!) --
    const crimeSection = createEl('section', 'shny-section');
    const crimeHead = createEl('div', 'shny-section-head');
    crimeHead.append(
      createEl('h3', 'shny-section-title', 'Active Patrol'),
      createEl('span', 'shny-section-meta', 'Spawn Nearby')
    );

    const crimeGrid = createEl('div', 'shny-tod-grid');
    const crimePresets: ReadonlyArray<{
      kind: 'street' | 'rooftop';
      title: string;
      subtitle: string;
      badge: string;
      tooltip: string;
    }> = [
      {
        kind: 'street',
        title: 'Street Crime',
        subtitle: 'Avenue ambush nearby',
        badge: 'STREET',
        tooltip: 'Spawn a street-level crime encounter nearby in Manhattan',
      },
      {
        kind: 'rooftop',
        title: 'Rooftop Raid',
        subtitle: 'High-altitude ambush',
        badge: 'ROOFTOP',
        tooltip: 'Spawn a rooftop raid encounter on a nearby Manhattan tower',
      },
    ];

    for (const preset of crimePresets) {
      const btn = createEl('button', 'shny-landmark-card');
      btn.type = 'button';
      btn.title = preset.tooltip;
      btn.style.padding = '8px 11px';

      const leftWrap = createEl('span');
      leftWrap.style.display = 'inline-flex';
      leftWrap.style.alignItems = 'center';
      leftWrap.style.gap = '9px';
      leftWrap.style.minWidth = '0';

      const dot = createEl('span', 'shny-live-dot');
      dot.style.flexShrink = '0';

      const textWrap = createEl('span', 'shny-landmark-text');
      textWrap.append(
        createEl('span', 'shny-landmark-name', preset.title),
        createEl('span', 'shny-landmark-district', preset.subtitle)
      );
      leftWrap.append(dot, textWrap);

      const badge = createEl('span', 'shny-landmark-alt', preset.badge);
      badge.style.color = '#ffc8cf';
      badge.style.borderColor = 'rgba(255, 76, 82, 0.36)';
      badge.style.background = 'rgba(230, 36, 41, 0.16)';

      btn.append(leftWrap, badge);
      btn.addEventListener('click', () => {
        this.callbacks.onSpawnEncounter?.(preset.kind);
        this.setMenuOpen(false);
      });
      crimeGrid.append(btn);
    }
    crimeSection.append(crimeHead, crimeGrid);

    // -- Right 2: Controls Cheat-Sheet --
    const cheatSection = createEl('section', 'shny-section');
    const cheatHead = createEl('div', 'shny-section-head');
    cheatHead.append(
      createEl('h3', 'shny-section-title', 'Controls'),
      createEl('span', 'shny-section-meta', 'Keyboard · Mouse · Gamepad · VR')
    );

    const cheatGrid = createEl('div', 'shny-cheatsheet');
    for (const item of CHEATSHEET_ITEMS) {
      const row = createEl('div', 'shny-cheat-row');
      const action = createEl('span', 'shny-cheat-action', item.action);
      const keys = createEl('span', 'shny-cheat-keys');
      for (const k of item.keys) {
        keys.append(createEl('kbd', 'shny-kbd', k));
      }
      row.append(action, keys);
      cheatGrid.append(row);
    }

    // Clean 1-row Combat Controls line inside Command Menu cheatsheet ONLY
    const combatControlsRow = createEl('div', 'shny-cheat-row');
    combatControlsRow.style.gridColumn = '1 / -1';
    combatControlsRow.style.marginTop = '3px';
    combatControlsRow.style.paddingTop = '7px';
    combatControlsRow.style.borderTop = '1px solid rgba(255, 255, 255, 0.085)';
    combatControlsRow.style.flexWrap = 'wrap';
    combatControlsRow.style.gap = '6px 10px';

    const combatLabel = createEl('span', 'shny-cheat-action', 'Combat Controls');
    combatLabel.style.color = '#ff9da6';
    combatLabel.style.fontWeight = '700';

    const combatStrip = createEl('span', 'shny-cheat-keys');
    combatStrip.style.flexWrap = 'wrap';
    combatStrip.style.gap = '5px';
    combatStrip.style.fontSize = '10.5px';
    combatStrip.style.color = 'rgba(218, 228, 246, 0.86)';

    const appendCombatCue = (keyText: string | null, labelText: string, addSep: boolean): void => {
      if (addSep) {
        const sep = createEl('span', undefined, '·');
        sep.style.opacity = '0.45';
        combatStrip.append(sep);
      }
      if (keyText) {
        combatStrip.append(createEl('kbd', 'shny-kbd', keyText));
      }
      combatStrip.append(document.createTextNode(labelText));
    };

    appendCombatCue('F / LMB', 'Strike', false);
    appendCombatCue('Q', 'Web-Shot', true);
    appendCombatCue('C / Alt', 'Dodge', true);
    appendCombatCue(null, 'VR: Punch & Aim Web', true);

    combatControlsRow.append(combatLabel, combatStrip);
    cheatGrid.append(combatControlsRow);

    cheatSection.append(cheatHead, cheatGrid);

    rightCol.append(travelSection, crimeSection, cheatSection);
    menuBody.append(leftCol, rightCol);
    menuPanel.append(menuHeader, menuBody);
    this.menuBackdrop.append(menuPanel);

    // Mount all layers cleanly inside our owned wrapper (never clears sibling nodes in root)
    this.layer.append(this.hudContainer, this.menuBackdrop, this.startOverlay);
    this.root.append(this.layer);
    this.root.classList.add('shny-start-active');

    // Initialize default states
    this.setVrAvailable(false);
    this.syncCameraHighlight('third-person');
    this.syncSuitHighlight('ps5-advanced');
    this.syncTimeHighlight('golden-hour');
    this.syncWeatherHighlight('partly-cloudy');
    this.syncQualityHighlight('auto', null, 'Auto');
    this.syncPointerLockState();

    // Register global listeners
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('resize', this.onResize);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  public setVrAvailable(available: boolean): void {
    if (this.disposed) return;
    this.vrAvailable = available;

    this.startVrBtn.disabled = !available;
    this.startVrBtn.setAttribute('aria-disabled', available ? 'false' : 'true');
    this.startVrDot.classList.toggle('is-ready', available);
    this.startVrBtn.title = available
      ? 'Launch immersive WebXR VR session'
      : 'WebXR headset not detected — press 3 in-game for Desktop VR-Sim';

    this.menuVrBtn.disabled = !available;
    this.menuVrBtn.setAttribute('aria-disabled', available ? 'false' : 'true');
    this.menuVrDot.classList.toggle('is-ready', available);
    this.menuVrStatusEl.textContent = available
      ? 'WebXR Ready'
      : 'No Headset · Press 3 for Sim';
  }

  public setMenuOpen(open: boolean): void {
    if (this.disposed) return;
    if (open && this.startVisible) return;
    if (this.menuOpen === open) return;
    this.menuOpen = open;
    this.menuBackdrop.classList.toggle('is-open', open);

    if (open) {
      if (typeof document !== 'undefined' && document.pointerLockElement !== null) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore browser restrictions safely
        }
      }
      // Force fresh FPS + tile readout on the very next update (and immediately from cache)
      this.lastLoadedTiles = -1;
      const fpsLabel = this.lastFps > 0 ? `${this.lastFps} FPS` : '-- FPS';
      this.menuStatusEl.textContent = `${fpsLabel} · ${APP_VERSION}`;
      // Hide reticle & crosshair immediately while Command Menu is open
      if (this.lastReticleVisible) {
        this.lastReticleVisible = false;
        this.reticleEl.classList.remove('is-visible');
      }
      if (this.lastCrosshairVisible) {
        this.lastCrosshairVisible = false;
        this.crosshairEl.classList.remove('is-visible');
      }
    }

    this.callbacks.onMenuOpenChange?.(open);
  }

  public isMenuOpen(): boolean {
    return this.menuOpen;
  }

  public hideStartScreen(): void {
    if (this.disposed || !this.startVisible) return;
    this.startVisible = false;
    this.startOverlay.classList.add('is-hidden');
    this.hudContainer.classList.add('is-active');
    this.hudContainer.setAttribute('aria-hidden', 'false');
    this.root.classList.remove('shny-start-active');
  }

  public update(
    state: HeroPhysicsState,
    cameraMode: CameraMode,
    timePreset: TimeOfDayPreset,
    district: string,
    fps: number,
    loadedTiles: number,
    qualityTier?: string,
    weatherPreset?: WeatherPreset,
    heroSuit?: HeroSuitId
  ): void {
    if (this.disposed) return;

    // 1. Speed (km/h) & Altitude (m)
    const speedKmh = Number.isFinite(state.speed) ? Math.max(0, Math.round(state.speed * 3.6)) : 0;
    if (speedKmh !== this.lastSpeedKmh) {
      this.lastSpeedKmh = speedKmh;
      this.speedValEl.textContent = String(speedKmh);
    }

    const highSpeed = speedKmh >= 140;
    if (highSpeed !== this.lastHighSpeed) {
      this.lastHighSpeed = highSpeed;
      this.telemetryPill.classList.toggle('is-high-speed', highSpeed);
    }

    const altM = Number.isFinite(state.altitudeAGL)
      ? Math.max(0, Math.round(state.altitudeAGL))
      : 0;
    if (altM !== this.lastAltM) {
      this.lastAltM = altM;
      this.altValEl.textContent = String(altM);
    }

    // 2. District label
    const safeDistrict = district && district.length > 0 ? district : 'Manhattan';
    if (safeDistrict !== this.lastDistrict) {
      this.lastDistrict = safeDistrict;
      this.districtEl.textContent = safeDistrict;
    }

    // 3. Camera Mode & Hero Suit sync across HUD pill, quick strip & Command Menu
    if (cameraMode !== this.lastCameraMode) {
      this.lastCameraMode = cameraMode;
      this.syncCameraHighlight(cameraMode);
    }
    if (heroSuit !== undefined && heroSuit !== this.lastHeroSuit) {
      this.lastHeroSuit = heroSuit;
      this.syncSuitHighlight(heroSuit);
    }

    // 4. Time-of-day & Weather sync in Command Menu
    if (timePreset !== this.lastTimePreset) {
      this.lastTimePreset = timePreset;
      this.syncTimeHighlight(timePreset);
    }
    if (weatherPreset !== undefined && weatherPreset !== this.lastWeatherPreset) {
      this.lastWeatherPreset = weatherPreset;
      this.syncWeatherHighlight(weatherPreset);
    }

    // 4b. Performance Profile / Quality Tier sync in Command Menu
    if (qualityTier !== undefined) {
      if (qualityTier !== this.lastQualityTier) {
        this.lastQualityTier = qualityTier;
        const parsed = parseQualityTier(qualityTier);
        if (this.awaitingAutoResolution && parsed.selected !== 'auto' && parsed.resolved !== null) {
          this.syncQualityHighlight(
            'auto',
            parsed.resolved,
            `Auto · ${QUALITY_LABELS[parsed.resolved]}`
          );
        } else {
          this.syncQualityHighlight(parsed.selected, parsed.resolved, parsed.display);
        }
      }
      this.awaitingAutoResolution = false;
    } else if (this.awaitingAutoResolution) {
      this.awaitingAutoResolution = false;
    }

    // 5. FPS & Loaded Tiles (zero string churn unless integer changed)
    const safeFps = Number.isFinite(fps) && fps > 0 ? Math.min(999, Math.round(fps)) : 0;
    const safeTiles =
      Number.isFinite(loadedTiles) && loadedTiles >= 0 ? Math.round(loadedTiles) : 0;

    if (safeFps !== this.lastFps) {
      this.lastFps = safeFps;
      this.quickFpsValue.textContent = safeFps > 0 ? `${safeFps} FPS` : '-- FPS';

      const tier: 'ok' | 'warn' | 'low' =
        safeFps === 0 || safeFps >= 52 ? 'ok' : safeFps >= 32 ? 'warn' : 'low';
      if (tier !== this.lastFpsTier) {
        this.lastFpsTier = tier;
        this.quickFpsBadge.classList.toggle('is-warn', tier === 'warn');
        this.quickFpsBadge.classList.toggle('is-low', tier === 'low');
      }

      if (this.menuOpen) {
        this.lastLoadedTiles = safeTiles;
        const fpsLabel = safeFps > 0 ? `${safeFps} FPS` : '-- FPS';
        this.menuStatusEl.textContent = `${fpsLabel} · ${safeTiles} Tiles · ${APP_VERSION}`;
      }
    } else if (safeTiles !== this.lastLoadedTiles && this.menuOpen) {
      this.lastLoadedTiles = safeTiles;
      const fpsLabel = safeFps > 0 ? `${safeFps} FPS` : '-- FPS';
      this.menuStatusEl.textContent = `${fpsLabel} · ${safeTiles} Tiles · ${APP_VERSION}`;
    }

    // 6. Subtle Crosshair Dot (1st-Person & VR-Sim ONLY, hidden in Start/Menu)
    const showCrosshair =
      !this.startVisible && !this.menuOpen && (cameraMode === 'first-person' || cameraMode === 'vr');
    if (showCrosshair !== this.lastCrosshairVisible) {
      this.lastCrosshairVisible = showCrosshair;
      this.crosshairEl.classList.toggle('is-visible', showCrosshair);
    }

    // 7. 3D-Projected Point-Launch Diamond Reticle ([E])
    const pt = state.pointTarget;
    const targetValid =
      !this.startVisible &&
      !this.menuOpen &&
      pt.valid &&
      Number.isFinite(pt.screenX) &&
      Number.isFinite(pt.screenY) &&
      Math.abs(pt.screenX) <= 1.05 &&
      Math.abs(pt.screenY) <= 1.05;

    if (targetValid) {
      const margin = 32;
      const maxX = Math.max(margin, this.viewportW - margin);
      const maxY = Math.max(margin, this.viewportH - margin);
      const targetX = clamp((pt.screenX * 0.5 + 0.5) * this.viewportW, margin, maxX);
      const targetY = clamp((0.5 - pt.screenY * 0.5) * this.viewportH, margin, maxY);

      const dx = targetX - this.reticleX;
      const dy = targetY - this.reticleY;
      // Snap immediately on fresh lock or large jump to a new rooftop; smooth micro-jitter otherwise
      if (!this.lastReticleVisible || dx * dx + dy * dy > 22500) {
        this.reticleX = targetX;
        this.reticleY = targetY;
      } else {
        this.reticleX += dx * 0.44;
        this.reticleY += dy * 0.44;
      }

      const qx = Math.round(this.reticleX * 2) * 0.5;
      const qy = Math.round(this.reticleY * 2) * 0.5;
      if (qx !== this.lastRenderedReticleX || qy !== this.lastRenderedReticleY) {
        this.lastRenderedReticleX = qx;
        this.lastRenderedReticleY = qy;
        this.reticleEl.style.transform = `translate3d(${qx}px, ${qy}px, 0)`;
      }

      const distM = Number.isFinite(pt.distance) ? Math.max(1, Math.round(pt.distance)) : 0;
      if (distM !== this.lastReticleDistM) {
        this.lastReticleDistM = distM;
        this.reticleDistEl.textContent = `${distM}m`;
      }

      if (pt.kind !== this.lastReticleKind) {
        this.lastReticleKind = pt.kind;
        this.reticleEl.dataset.kind = pt.kind;
      }

      if (!this.lastReticleVisible) {
        this.lastReticleVisible = true;
        this.reticleEl.classList.add('is-visible');
      }
    } else if (this.lastReticleVisible) {
      this.lastReticleVisible = false;
      this.reticleEl.classList.remove('is-visible');
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.root.classList.remove('shny-start-active');

    if (this.layer.parentElement === this.root) {
      this.root.removeChild(this.layer);
    } else {
      this.layer.remove();
    }
  }

  // -------------------------------------------------------------------------
  // Private Helpers & Event Handlers
  // -------------------------------------------------------------------------

  private createToggleRow(
    label: string,
    iconKind: 'audio' | 'music' | 'vr-comfort' | 'minimap',
    initialStateText: string,
    initialOn: boolean,
    shortcutKey?: string
  ): { button: HTMLButtonElement; stateEl: HTMLSpanElement } {
    const button = createEl('button', initialOn ? 'shny-toggle-row is-on' : 'shny-toggle-row');
    button.type = 'button';
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', initialOn ? 'true' : 'false');

    const left = createEl('span', 'shny-toggle-left');
    left.append(createOptionIconSvg(iconKind), createEl('span', 'shny-toggle-label', label));
    if (shortcutKey) {
      left.append(createEl('kbd', 'shny-kbd', shortcutKey));
    }

    const right = createEl('span', 'shny-toggle-right');
    const stateEl = createEl('span', 'shny-toggle-state', initialStateText);
    const switchEl = createEl('span', 'shny-switch');
    right.append(stateEl, switchEl);

    button.append(left, right);
    return { button, stateEl };
  }

  private syncToggleVisual(
    button: HTMLButtonElement,
    stateEl: HTMLSpanElement,
    isOn: boolean,
    onLabel: string,
    offLabel: string
  ): void {
    button.classList.toggle('is-on', isOn);
    button.setAttribute('aria-checked', isOn ? 'true' : 'false');
    stateEl.textContent = isOn ? onLabel : offLabel;
  }

  private triggerStartPlay(): void {
    if (!this.startVisible) return;
    this.hideStartScreen();
    this.callbacks.onStartPlay();
  }

  private triggerToggleMinimap(): void {
    this.minimapEnabled = !this.minimapEnabled;
    this.syncToggleVisual(
      this.minimapRowBtn,
      this.minimapStateEl,
      this.minimapEnabled,
      'On',
      'Off'
    );
    this.callbacks.onToggleMinimap();
  }

  private syncCameraHighlight(mode: CameraMode): void {
    this.camBadgeEl.textContent = CAMERA_LABELS[mode];
    this.camBadgeEl.dataset.mode = mode;

    for (const [key, btn] of this.quickCamButtons) {
      btn.classList.toggle('is-active', key === mode);
    }
    for (const [key, btn] of this.menuCamCards) {
      btn.classList.toggle('is-active', key === mode);
    }
  }

  private syncSuitHighlight(suit: HeroSuitId): void {
    for (const [key, btn] of this.menuSuitButtons) {
      const active = key === suit;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  }

  private syncTimeHighlight(preset: TimeOfDayPreset): void {
    for (const [key, btn] of this.menuTodCards) {
      btn.classList.toggle('is-active', key === preset);
    }
  }

  private syncWeatherHighlight(weather: WeatherPreset): void {
    for (const [key, btn] of this.menuWeatherButtons) {
      const active = key === weather;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  }

  private syncQualityHighlight(
    selected: QualityTierOption | null,
    resolved: Exclude<QualityTierOption, 'auto'> | null,
    displayLabel: string
  ): void {
    const activeTier = selected ?? resolved;
    for (const [key, btn] of this.menuQualityButtons) {
      const isSelected = key === activeTier;
      const isResolved = selected === 'auto' && key === resolved;
      btn.classList.toggle('is-active', isSelected);
      btn.classList.toggle('is-resolved', isResolved);
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    }
    this.qualityActiveLabelEl.textContent = displayLabel;
    this.qualityActiveBadgeEl.dataset.tier = resolved ?? selected ?? 'auto';
  }

  private syncPointerLockState(): void {
    this.isPointerLocked =
      typeof document !== 'undefined' && document.pointerLockElement !== null;
    this.quickZoneEl.classList.toggle('is-locked', this.isPointerLocked);
  }

  private readonly onResize = (): void => {
    if (this.disposed) return;
    this.viewportW = window.innerWidth;
    this.viewportH = window.innerHeight;
  };

  private readonly onPointerLockChange = (): void => {
    if (this.disposed) return;
    this.syncPointerLockState();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.disposed) return;
    if (isEditableTarget(e.target)) return;

    const code = e.code;

    // 1. Start Overlay: pressing any movement key fades out the start overlay and launches play
    if (this.startVisible) {
      if (!e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && MOVEMENT_START_CODES.has(code)) {
        if (code === 'Space') e.preventDefault();
        this.triggerStartPlay();
      }
      return;
    }

    // 2. Command Menu toggle via Tab or Esc (only when Start Screen is dismissed)
    if (code === 'Tab' && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) {
        this.setMenuOpen(!this.menuOpen);
      }
      return;
    }

    if (code === 'Escape') {
      if (!e.repeat) {
        if (this.menuOpen) {
          this.setMenuOpen(false);
        } else {
          this.setMenuOpen(true);
        }
      }
      return;
    }

    // 3. Minimap shortcut (M) — only during active play (never on Start Screen or Command Menu)
    if (
      code === 'KeyM' &&
      !this.startVisible &&
      !this.menuOpen &&
      !e.repeat &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey
    ) {
      this.triggerToggleMinimap();
      return;
    }

    // 4. Direct camera selection hotkeys while Command Menu is open
    if (this.menuOpen && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (code === 'Digit1') {
        this.lastCameraMode = 'third-person';
        this.syncCameraHighlight('third-person');
        this.callbacks.onSelectCamera('third-person');
      } else if (code === 'Digit2') {
        this.lastCameraMode = 'first-person';
        this.syncCameraHighlight('first-person');
        this.callbacks.onSelectCamera('first-person');
      } else if (code === 'Digit3') {
        this.lastCameraMode = 'vr';
        this.syncCameraHighlight('vr');
        this.callbacks.onSelectCamera('vr');
      }
    }
  };
}
