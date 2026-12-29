import * as THREE from 'three';
import type {
  CameraMode,
  EncounterLocationKind,
  HeroPhysicsState,
  HeroSuitId,
  InputSnapshot,
  TimeOfDayPreset,
  WeatherPreset,
} from './types';
import {
  getDefaultSpawnPoints,
  MANHATTAN_LANDMARKS,
  type SpawnPoint,
} from './world/worldCoords';
import { createArchitectureMaterials } from './textures/pbrArchitectureAtlas';
import { SkyAndAtmosphere } from './rendering/skyAndAtmosphere';
import { WaterSystem } from './rendering/waterSystem';
import { PostProcessingPipeline } from './rendering/postProcessing';
import { WeatherAndVfxSystem } from './rendering/weatherAndVfx';
import {
  applyRendererProfile,
  detectQuestOrMobile,
  pulseXrHaptics,
  resolvePerformanceProfile,
  type QualityTier,
  type ResolvedPerformanceProfile,
} from './rendering/performanceProfile';
import { TerrainAndCoast } from './world/terrainAndCoast';
import { SkylineHorizon } from './world/skylineHorizon';
import { TileStreamManager } from './world/tileStreamManager';
import { LandmarkManager } from './world/landmarkManager';
import { SketchfabCityProps } from './world/sketchfabCityProps';
import { FoliageAndPropsInstancer } from './world/foliageAndPropsInstancer';
import { TimesSquareNeonSystem } from './world/timesSquareNeon';
import { WebAnchorFinder } from './physics/webAnchorFinder';
import { HeroTraversalController } from './physics/swingPhysics';
import { ProceduralHeroAnimator } from './animation/proceduralAnimator';
import { WebLineRenderer } from './animation/webLineRenderer';
import { CameraSystem } from './camera/cameraSystem';
import { WebXRSystem } from './vr/webxrSystem';
import { InputManager } from './input/inputManager';
import { TrafficSystem } from './simulation/trafficSystem';
import { LivingCityExtras } from './simulation/pedestrianAndAirTraffic';
import { SoundEngine } from './audio/soundEngine';
import { EnemyManager, type CombatTelemetry } from './combat/enemyManager';
import { HudAndMenu } from './ui/hudAndMenu';
import { ManhattanMinimap } from './ui/minimap';

// ---------------------------------------------------------------------------
// QA / Robot-Swinger Automation Interface
// ---------------------------------------------------------------------------

export interface SuperHeroNycDebugApi {
  version: string;
  isReady: () => boolean;
  startNow: () => void;
  setCameraMode: (mode: CameraMode) => void;
  setHeroSuit: (suit: HeroSuitId) => Promise<boolean>;
  setTimeOfDay: (preset: TimeOfDayPreset, instant?: boolean) => void;
  setWeather: (weather: WeatherPreset, instant?: boolean) => void;
  triggerLightning: () => void;
  setQualityTier: (tier: QualityTier) => void;
  teleportSpawn: (spawnId: string) => boolean;
  teleport: (x: number, y: number, z: number, yaw?: number) => void;
  setCameraAngles: (yaw: number, pitch: number) => void;
  setSyntheticInput: (override: Partial<InputSnapshot> | null) => void;
  spawnEncounter: (kind?: EncounterLocationKind) => boolean;
  clearEncounter: () => void;
  getCombatTelemetry: () => CombatTelemetry;
  getNearestPedestrians?: (
    maxCount?: number
  ) => Array<{ x: number; y: number; z: number; yaw: number; archetype: number }>;
  getSpawns: () => SpawnPoint[];
  getLandmarks: () => typeof MANHATTAN_LANDMARKS;
  getTelemetry: () => {
    ready: boolean;
    fps: number;
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
    loadedTiles: number;
    loadedLandmarks: number;
    totalLandmarks: number;
    activeVehicles: number;
    district: string;
    cameraMode: CameraMode;
    heroSuit: HeroSuitId;
    timePreset: TimeOfDayPreset;
    weatherPreset: WeatherPreset;
    qualityTier: string;
    cloudCoverage: number;
    rainIntensity: number;
    snowIntensity: number;
    lightningFlash: number;
    xrSupported: boolean;
    xrPresenting: boolean;
    pos: [number, number, number];
    vel: [number, number, number];
    speed: number;
    altitudeAGL: number;
    state: HeroPhysicsState['state'];
    grounded: boolean;
    wallRunVertical: boolean;
    wallRunLean: number;
    wallRunCornerWrapping: boolean;
    diveEnergy: number;
    gForce: number;
    leftWebActive: boolean;
    leftWebAnchor: [number, number, number];
    rightWebActive: boolean;
    rightWebAnchor: [number, number, number];
    pointTargetValid: boolean;
    webWingsOpen: number;
  };
  getSceneAudit?: () => Array<{
    name: string;
    tris: number;
    instances: number;
    castShadow: boolean;
  }>;
}

declare global {
  interface Window {
    __SUPER_HERO_NYC__?: SuperHeroNycDebugApi;
  }
}

const TIME_ORDER: readonly TimeOfDayPreset[] = [
  'golden-hour',
  'midday',
  'neon-rain-night',
  'dawn',
];

const WEATHER_ORDER: readonly WeatherPreset[] = [
  'clear',
  'partly-cloudy',
  'overcast',
  'rain',
  'thunderstorm',
  'fog',
  'snow',
];

const QUALITY_ORDER: readonly QualityTier[] = [
  'auto',
  'quest3s-mobile',
  'pc-balanced',
  'pc-ultra',
];

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root');
  if (!canvas || !uiRoot) {
    throw new Error('Missing #game-canvas or #ui-root in index.html');
  }

  const isMobileOrQuest = detectQuestOrMobile();

  // 1. WebGL2 + WebXR Renderer tuned for PC GTX 1650 AND Meta Quest 3S Mobile VR
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !isMobileOrQuest,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
    alpha: false,
  });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = !isMobileOrQuest;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.xr.enabled = true;
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();

  // 2. Camera & WebXR System
  const cameraSystem = new CameraSystem(window.innerWidth / Math.max(1, window.innerHeight));
  const webxr = new WebXRSystem(renderer, scene, cameraSystem.camera);

  let requestedQuality: QualityTier = 'auto';
  let activeProfile: ResolvedPerformanceProfile = resolvePerformanceProfile(
    requestedQuality,
    false
  );
  applyRendererProfile(renderer, activeProfile);

  // 3. Atmosphere, Sky, Water, Post-Processing, PBR Architecture
  const sky = new SkyAndAtmosphere(scene, renderer);
  let currentTimePreset: TimeOfDayPreset = 'golden-hour';
  let currentWeather: WeatherPreset = sky.getWeather();
  let lighting = sky.getLightingState();

  const water = new WaterSystem(scene);
  const archMats = createArchitectureMaterials();
  const post = new PostProcessingPipeline(renderer, scene, cameraSystem.camera);
  post.setEnabled(activeProfile.enablePostProcessing);
  const vfx = new WeatherAndVfxSystem(scene);

  // 4. 1:1 Manhattan World Systems
  const terrain = new TerrainAndCoast();
  const skyline = new SkylineHorizon();
  const foliageProps = new FoliageAndPropsInstancer(scene, terrain);
  const timesSquareNeon = new TimesSquareNeonSystem(scene);
  const traffic = new TrafficSystem(scene, terrain);
  const livingCity = new LivingCityExtras(scene, terrain);

  let streetsDirty = true;
  let lastStreetRebuildPos = new THREE.Vector3(1e9, 0, 1e9);

  const streamer = new TileStreamManager(scene, terrain, archMats, {
    onTileLoaded: (key, tile, built) => {
      foliageProps.addTileProps(key, tile, built);
      if (built.billboardSpots.length > 0) {
        timesSquareNeon.addTileBillboards(key, built.billboardSpots);
      }
      streetsDirty = true;
    },
    onTileUnloaded: (key) => {
      foliageProps.removeTileProps(key);
      timesSquareNeon.removeTileBillboards(key);
      streetsDirty = true;
    },
  });

  const landmarks = new LandmarkManager(scene, terrain, streamer);
  const sketchfabProps = new SketchfabCityProps(scene, terrain, streamer);

  // 5. Audio, Physics, Combat Enemies, 100% Procedural IK Animator & Web-Line Renderer
  const sound = new SoundEngine();
  vfx.setLightningCallback((distanceM, intensity) => {
    sound.playThunder(distanceM, intensity);
  });
  const anchorFinder = new WebAnchorFinder();
  const heroAnimator = new ProceduralHeroAnimator(scene);
  const webLines = new WebLineRenderer(scene);
  const inputManager = new InputManager(canvas);

  const combatUpScratch = new THREE.Vector3(0, 1, 0);
  const enemyManager = new EnemyManager(scene, streamer, {
    onPunchHit: (pos, normal, heavy, comboStep, handSide) => {
      sound.playPunchImpact(heavy, comboStep);
      vfx.spawnCombatImpactSparks(pos, normal, heavy);
      pulseXrHaptics(renderer, handSide ?? 'both', heavy ? 0.92 : 0.62, heavy ? 55 : 32);
    },
    onWebShotFired: (side) => {
      sound.playWebShoot(side);
      pulseXrHaptics(renderer, side, 0.45, 24);
    },
    onWebShotHit: (pos, normal, cocooned) => {
      if (cocooned) {
        sound.playWebCocoonWrap();
        pulseXrHaptics(renderer, 'both', 0.72, 48);
      } else {
        sound.playWebShotImpact();
      }
      vfx.spawnWebCocoonBurst(pos, normal);
    },
    onEnemyDefeated: (pos, archetype) => {
      if (archetype === 'heavy') {
        vfx.spawnHeavyShockwave(pos);
      } else {
        vfx.spawnCombatImpactSparks(pos, combatUpScratch, true);
      }
    },
    onSpiderSense: (_threatDir, urgency) => {
      sound.playSpiderSenseWarn();
      pulseXrHaptics(renderer, 'both', Math.min(0.45, urgency * 0.45), 22);
    },
    onPerfectDodge: () => {
      sound.playPerfectDodge();
      pulseXrHaptics(renderer, 'both', 0.55, 36);
    },
    onEnemyBlasterShot: () => {
      sound.playEnemyBlasterShot();
    },
    onHeroDamaged: () => {
      sound.playLanding(14);
      pulseXrHaptics(renderer, 'both', 0.88, 65);
    },
    onEncounterCleared: () => {
      sound.playEncounterCleared();
      pulseXrHaptics(renderer, 'both', 0.65, 60);
    },
    onHeroCombatPose: (kind, targetPos) => {
      heroAnimator.triggerCombatPose(kind, targetPos);
    },
  });

  const spawns = getDefaultSpawnPoints();
  const initialSpawn = spawns[0]; // Empire State Building — iconic 5th Ave view

  const heroController = new HeroTraversalController(streamer, anchorFinder, {
    onWebShoot: (side, anchor, normal) => {
      sound.playWebShoot(side);
      vfx.spawnWebAttachBurst(anchor, normal);
      pulseXrHaptics(renderer, side, 0.72, 42);
    },
    onWebRelease: (side, boost) => {
      sound.playWebRelease(boost);
      if (boost > 4) {
        pulseXrHaptics(renderer, side, Math.min(0.65, boost / 20), 28);
      }
    },
    onLand: (pos, impactSpeed) => {
      sound.playLanding(impactSpeed);
      if (impactSpeed > 4.5) {
        vfx.spawnLandingDust(pos, Math.min(1.5, impactSpeed / 18));
        pulseXrHaptics(renderer, 'both', Math.min(0.95, impactSpeed / 24), 75);
      }
    },
    onWebZip: () => {
      sound.playWebZip();
      pulseXrHaptics(renderer, 'both', 0.58, 36);
    },
    onPointLaunch: () => {
      sound.playPointLaunch();
      pulseXrHaptics(renderer, 'both', 0.85, 55);
    },
    onFootstep: (pos, isWall) => {
      sound.playFootstep(isWall);
      if (isWall) {
        vfx.spawnWallRunStepVfx(pos, heroController.state.wallNormal, heroController.state.speed);
        pulseXrHaptics(renderer, 'both', 0.16, 16);
      }
    },
    onWallAttach: (pos, normal, speed) => {
      sound.playWallAttach(speed);
      vfx.spawnWallAttachBurst(pos, normal, speed);
      pulseXrHaptics(renderer, 'both', Math.min(0.45, 0.18 + speed / 50), 26);
    },
    onWallVault: (pos, normal) => {
      sound.playWallVault();
      vfx.spawnWallVaultBurst(pos, normal);
      pulseXrHaptics(renderer, 'both', 0.38, 30);
    },
    onWallKick: (pos, normal) => {
      sound.playWallKick();
      vfx.spawnWallVaultBurst(pos, normal);
      pulseXrHaptics(renderer, 'both', 0.48, 32);
    },
  });

  // 6. UI (Minimalist HUD, Command Menu, Radar Minimap — ZERO trick banners!)
  const minimap = new ManhattanMinimap(uiRoot);
  let playing = false;
  let lastDistrict = 'Midtown South';
  let contextLost = false;
  let disposed = false;

  const applyAllBudgets = (profile: ResolvedPerformanceProfile) => {
    applyRendererProfile(renderer, profile);
    sky.setShadowBudget(profile.shadowsEnabled, profile.shadowMapSize, profile.shadowExtent);
    sky.setCloudQuality(profile.tier !== 'quest3s-mobile');
    archMats.setQualityMode(profile.enableFullInteriorParallax);
    streamer.setBudget(
      profile.tileLoadRadius,
      profile.tileUnloadRadius,
      profile.maxTileBuildsPerFrame
    );
    skyline.setLowPolyMode(profile.tier === 'quest3s-mobile');
    landmarks.setDrawDistance(profile.landmarkDrawDistanceM);
    sketchfabProps.setBudget(profile.tier === 'quest3s-mobile');
    foliageProps.setBudget(
      profile.maxTrees,
      profile.maxWaterTowers,
      profile.maxHvac,
      profile.maxStreetlamps
    );
    traffic.setBudget(profile.maxVehicles);
    livingCity.setBudget(profile.maxPedestrians);
    vfx.setBudget(profile.maxRainParticles, profile.maxSteamPlumes);
    enemyManager.setBudget(profile.tier === 'quest3s-mobile');
    const presenting = webxr.isPresenting();
    post.setEnabled(profile.enablePostProcessing && !presenting);
    if (!presenting) {
      post.resize(window.innerWidth, window.innerHeight);
    }
  };

  const setQualityTier = (tier: QualityTier) => {
    requestedQuality = tier;
    activeProfile = resolvePerformanceProfile(requestedQuality, webxr.isPresenting());
    applyAllBudgets(activeProfile);
  };

  // Apply initial resolved hardware profile across all subsystems immediately
  applyAllBudgets(activeProfile);

  const setCameraMode = (mode: CameraMode) => {
    cameraSystem.setMode(mode);
    heroAnimator.setVisibilityMode(mode);
    if (mode === 'vr') {
      cameraSystem.resetBehindHero(heroController.state.facingYaw);
    }
  };

  const setTimeOfDay = (preset: TimeOfDayPreset, instant = false) => {
    currentTimePreset = preset;
    lighting = sky.setPreset(preset, instant);
    currentWeather = sky.getWeather();
  };

  const setWeather = (weather: WeatherPreset, instant = false) => {
    currentWeather = weather;
    lighting = sky.setWeather(weather, instant);
  };

  const teleportTo = (x: number, y: number, z: number, yaw = 0) => {
    heroController.teleportTo(x, y, z, yaw);
    cameraSystem.resetBehindHero(yaw);
    streamer.update(heroController.state.position, heroController.state.velocity);
    lastDistrict = streamer.getDistrictName(x, z);
    streetsDirty = true;
  };

  const hud = new HudAndMenu(uiRoot, spawns, {
    onStartPlay: () => {
      playing = true;
      sound.unlock();
      hud.hideStartScreen();
      hud.setMenuOpen(false);
      if (!webxr.isPresenting()) {
        inputManager.requestPointerLock();
      }
    },
    onSelectCamera: (mode) => {
      setCameraMode(mode);
    },
    onSelectSuit: (suit) => heroAnimator.setSuit(suit),
    onEnterVR: () => {
      playing = true;
      sound.unlock();
      hud.hideStartScreen();
      hud.setMenuOpen(false);
      if (webxr.vrSupported) {
        void webxr.enterVR().then((entered) => {
          setCameraMode('vr');
          if (entered) {
            setQualityTier(requestedQuality);
          }
        });
      } else {
        // Fallback smoothly into Desktop VR Simulator mode if no headset is attached
        setCameraMode('vr');
        inputManager.requestPointerLock();
      }
    },
    onSelectTimeOfDay: (preset) => {
      setTimeOfDay(preset);
    },
    onSelectWeather: (weather) => {
      setWeather(weather);
    },
    onSpawnEncounter: (kind) => {
      cameraSystem.camera.getWorldDirection(camFwdScratch);
      enemyManager.forceSpawnEncounter(kind, heroController.state.position, camFwdScratch);
      hud.setMenuOpen(false);
      if (playing && !webxr.isPresenting()) {
        inputManager.requestPointerLock();
      }
    },
    onTeleportLandmark: (spawn) => {
      teleportTo(spawn.x, spawn.y, spawn.z, spawn.yaw);
      hud.setMenuOpen(false);
      if (playing && !webxr.isPresenting()) {
        inputManager.requestPointerLock();
      }
    },
    onToggleMute: () => {
      sound.setMuted(!sound.muted);
      return sound.muted;
    },
    onToggleMusic: () => {
      sound.setMusicEnabled(!sound.musicEnabled);
      return sound.musicEnabled;
    },
    onToggleVrComfort: () => {
      webxr.comfortVignetteEnabled = !webxr.comfortVignetteEnabled;
      return webxr.comfortVignetteEnabled;
    },
    onToggleMinimap: () => {
      minimap.toggle();
    },
    onSelectQuality: (tier) => {
      setQualityTier(tier);
    },
    onMenuOpenChange: (open) => {
      if (open) {
        inputManager.clearHeldInputs();
        inputManager.exitPointerLock();
      } else if (playing && !webxr.isPresenting()) {
        inputManager.requestPointerLock();
      }
    },
  });

  const onWindowResize = () => {
    if (!webxr.isPresenting()) {
      const w = window.innerWidth;
      const h = Math.max(1, window.innerHeight);
      renderer.setSize(w, h, false);
      cameraSystem.resize(w / h);
      post.resize(w, h);
    }
  };
  window.addEventListener('resize', onWindowResize);

  // React to WebXR session start/end for Meta Quest 3S & PCVR
  const onXrSessionStart = () => {
    playing = true;
    setCameraMode('vr');
    setQualityTier(requestedQuality);
    hud.hideStartScreen();
    hud.setMenuOpen(false);
    sound.unlock();
  };
  const onXrSessionEnd = () => {
    setCameraMode('third-person');
    setQualityTier(requestedQuality);
    onWindowResize();
  };
  renderer.xr.addEventListener('sessionstart', onXrSessionStart);
  renderer.xr.addEventListener('sessionend', onXrSessionEnd);

  // Global gameplay hotkeys (T time-of-day, Y weather cycle, Alt+Q quality tier; Tab/Esc owned by HudAndMenu)
  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (!playing || hud.isMenuOpen()) return;
    if (e.code === 'KeyT' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const idx = (TIME_ORDER.indexOf(currentTimePreset) + 1) % TIME_ORDER.length;
      setTimeOfDay(TIME_ORDER[idx]);
    } else if (e.code === 'KeyY' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const idx = (WEATHER_ORDER.indexOf(currentWeather) + 1) % WEATHER_ORDER.length;
      setWeather(WEATHER_ORDER[idx]);
    } else if (e.code === 'KeyQ' && e.altKey && !e.ctrlKey && !e.metaKey) {
      const idx = (QUALITY_ORDER.indexOf(requestedQuality) + 1) % QUALITY_ORDER.length;
      setQualityTier(QUALITY_ORDER[idx]);
    }
  };
  window.addEventListener('keydown', onWindowKeyDown);

  // Re-lock pointer when clicking canvas during active play
  const onCanvasMouseDown = () => {
    if (playing && !hud.isMenuOpen() && !inputManager.pointerLocked && !webxr.isPresenting()) {
      sound.unlock();
      inputManager.requestPointerLock();
    }
  };
  canvas.addEventListener('mousedown', onCanvasMouseDown);

  // 7. Load Core 1:1 Manhattan World Data & Priority Assets
  let worldReady = false;
  let lastTimeMs = performance.now();
  let elapsedSec = 0;
  let smoothedDt = 1 / 60;
  let fpsSmoothed = 60;
  let frameCounter = 0;
  let lastTensionHapticTime = 0;
  let lastFrameDrawCalls = 0;
  let lastFrameTriangles = 0;
  let renderLoopFn: ((nowMs: number) => void) | null = null;

  // WebGL context loss / restoration resilience
  const onContextLost = (e: Event) => {
    e.preventDefault();
    contextLost = true;
    renderer.setAnimationLoop(null);
    inputManager.clearHeldInputs();
    console.warn('[Super Hero New York] WebGL context lost — pausing render loop.');
  };
  const onContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    console.info('[Super Hero New York] WebGL context restored — reinitializing GPU state.');
    applyAllBudgets(activeProfile);
    onWindowResize();
    lighting = sky.setPreset(currentTimePreset, true);
    lighting = sky.setWeather(currentWeather, true);
    lastTimeMs = performance.now();
    if (renderLoopFn) {
      renderer.setAnimationLoop(renderLoopFn);
    }
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  // Clean pagehide lifecycle teardown (zero leaked listeners, timers, or GPU buffers)
  const onPageHide = () => {
    if (disposed) return;
    disposed = true;
    renderer.setAnimationLoop(null);

    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('keydown', onWindowKeyDown);
    window.removeEventListener('resize', onWindowResize);
    canvas.removeEventListener('mousedown', onCanvasMouseDown);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
    renderer.xr.removeEventListener('sessionstart', onXrSessionStart);
    renderer.xr.removeEventListener('sessionend', onXrSessionEnd);

    delete window.__SUPER_HERO_NYC__;

    try {
      hud.dispose();
      minimap.dispose();
      inputManager.dispose();
      sound.dispose();
      webxr.dispose();
      enemyManager.dispose();
      heroAnimator.dispose();
      webLines.dispose();
      landmarks.dispose();
      sketchfabProps.dispose();
      streamer.dispose();
      foliageProps.dispose();
      timesSquareNeon.dispose();
      traffic.dispose();
      livingCity.dispose();
      skyline.dispose();
      terrain.dispose();
      vfx.dispose();
      water.dispose();
      archMats.dispose();
      sky.dispose();
      post.dispose();
    } finally {
      renderer.dispose();
    }
  };
  window.addEventListener('pagehide', onPageHide);

  await Promise.all([
    terrain.load(scene, './world'),
    skyline.load(scene, './world'),
    streamer.init('./world'),
    webxr.checkSupport().then((ok) => hud.setVrAvailable(ok)),
  ]);
  if (disposed) return;

  minimap.setCoastPolys(terrain.getManhattanCoastPolys());

  // Place hero at Empire State Building spire & start streaming immediate tiles + priority landmarks
  const groundAtSpawn = terrain.getHeight(initialSpawn.x, initialSpawn.z);
  const spawnY = Math.max(initialSpawn.y, groundAtSpawn + 4);
  heroController.teleportTo(initialSpawn.x, spawnY, initialSpawn.z, initialSpawn.yaw);
  cameraSystem.resetBehindHero(initialSpawn.yaw);
  streamer.update(heroController.state.position, heroController.state.velocity);
  lastDistrict = streamer.getDistrictName(initialSpawn.x, initialSpawn.z);

  // Load Hero Suit + priority nearby landmarks + props + traffic in parallel!
  const heroLoadPromise = heroAnimator.load();
  const propsLoadPromise = foliageProps.init();
  const trafficLoadPromise = traffic.init();
  const livingLoadPromise = livingCity.init();
  const landmarksLoadPromise = landmarks.loadAllPriority(heroController.state.position);
  const sketchfabLoadPromise = sketchfabProps.init();

  // Await Hero + essential props quickly; landmarks, cranes, subways & vehicles stream seamlessly as they arrive
  await Promise.all([heroLoadPromise, propsLoadPromise]);
  if (disposed) return;
  void Promise.all([trafficLoadPromise, livingLoadPromise, landmarksLoadPromise, sketchfabLoadPromise]).then(() => {
    if (!disposed) {
      streetsDirty = true;
    }
  });

  // Warm up several streaming ticks so surrounding Midtown blocks build immediately
  for (let i = 0; i < 12; i++) {
    streamer.update(heroController.state.position, heroController.state.velocity);
  }
  worldReady = true;

  // 8. Scratch Vectors (Zero Per-Frame GC Allocations!)
  const headPos = new THREE.Vector3();
  const headQuat = new THREE.Quaternion();
  const leftHandWorld = new THREE.Vector3();
  const rightHandWorld = new THREE.Vector3();
  const camWorldPos = new THREE.Vector3();
  const camFwdScratch = new THREE.Vector3(0, 0, -1);
  const vrEnemyTargetScratch = new THREE.Vector3();
  const lightningDirScratch = new THREE.Vector3(0, 0.5, -0.866);
  const sunScreenProj = { x: 0.5, y: 0.5, visible: 0 };

  lastTimeMs = performance.now();

  // 9. Expose Automation / Robot-Swinger Debug API
  window.__SUPER_HERO_NYC__ = {
    version: '2.6.0',
    isReady: () => worldReady && streamer.getLoadedTileCount() > 0,
    startNow: () => {
      playing = true;
      hud.hideStartScreen();
      hud.setMenuOpen(false);
    },
    setCameraMode,
    setHeroSuit: (suit: HeroSuitId) => heroAnimator.setSuit(suit),
    setTimeOfDay,
    setWeather,
    triggerLightning: () => {
      vfx.triggerLightning(heroController.state.position);
      const flash = vfx.getLightningState(lightningDirScratch);
      sky.setLightningFlash(flash, lightningDirScratch);
    },
    setQualityTier,
    teleportSpawn: (spawnId: string) => {
      const sp = spawns.find((s) => s.id === spawnId);
      if (!sp) return false;
      const g = terrain.getHeight(sp.x, sp.z);
      teleportTo(sp.x, Math.max(sp.y, g + 2), sp.z, sp.yaw);
      return true;
    },
    teleport: (x: number, y: number, z: number, yaw = 0) => {
      teleportTo(x, y, z, yaw);
    },
    setCameraAngles: (yaw: number, pitch: number) => {
      cameraSystem.yaw = yaw;
      cameraSystem.pitch = pitch;
    },
    setSyntheticInput: (override) => {
      inputManager.setSyntheticOverride(override);
    },
    spawnEncounter: (kind?: EncounterLocationKind) => {
      cameraSystem.camera.getWorldDirection(camFwdScratch);
      return enemyManager.forceSpawnEncounter(kind, heroController.state.position, camFwdScratch);
    },
    clearEncounter: () => {
      enemyManager.clearEncounter();
    },
    getCombatTelemetry: () => enemyManager.getCombatTelemetry(),
    getNearestPedestrians: (maxCount = 12) =>
      livingCity.getNearestPedestrians(heroController.state.position, maxCount),
    getSpawns: () => spawns,
    getLandmarks: () => MANHATTAN_LANDMARKS,
    getTelemetry: () => {
      const st = heroController.state;
      const info = renderer.info;
      return {
        ready: worldReady,
        fps: Math.round(fpsSmoothed),
        drawCalls: lastFrameDrawCalls,
        triangles: lastFrameTriangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        loadedTiles: streamer.getLoadedTileCount(),
        loadedLandmarks: landmarks.getLoadedCount(),
        totalLandmarks: landmarks.getTotalCount(),
        activeVehicles: traffic.getActiveVehicleCount(),
        district: lastDistrict,
        cameraMode: cameraSystem.mode,
        heroSuit: heroAnimator.getCurrentSuit(),
        timePreset: currentTimePreset,
        weatherPreset: currentWeather,
        qualityTier: activeProfile.tier,
        cloudCoverage: lighting.cloudCoverage ?? 0,
        rainIntensity: lighting.rainIntensity ?? 0,
        snowIntensity: lighting.snowIntensity ?? 0,
        lightningFlash: lighting.lightningFlash ?? 0,
        xrSupported: webxr.vrSupported,
        xrPresenting: webxr.isPresenting(),
        pos: [st.position.x, st.position.y, st.position.z],
        vel: [st.velocity.x, st.velocity.y, st.velocity.z],
        speed: st.speed,
        altitudeAGL: st.altitudeAGL,
        state: st.state,
        grounded: st.grounded,
        wallRunVertical: st.wallRunVertical,
        wallRunLean: st.wallRunLean ?? 0,
        wallRunCornerWrapping: Boolean(st.wallRunCornerWrapping),
        diveEnergy: st.diveEnergy,
        gForce: st.gForce,
        leftWebActive: st.leftWeb.active,
        leftWebAnchor: [st.leftWeb.anchor.x, st.leftWeb.anchor.y, st.leftWeb.anchor.z],
        rightWebActive: st.rightWeb.active,
        rightWebAnchor: [st.rightWeb.anchor.x, st.rightWeb.anchor.y, st.rightWeb.anchor.z],
        pointTargetValid: st.pointTarget.valid,
        webWingsOpen: st.webWingsOpen,
      };
    },
    getSceneAudit: () => {
      const entries: Array<{
        name: string;
        tris: number;
        instances: number;
        castShadow: boolean;
      }> = [];

      scene.traverseVisible((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;

        const mat = obj.material;
        if (Array.isArray(mat)) {
          if (mat.length === 0 || mat.every((m) => !m || !m.visible)) return;
        } else if (mat && !mat.visible) {
          return;
        }

        const geom = obj.geometry;
        if (!geom) return;

        let instances = 1;
        if (obj instanceof THREE.InstancedMesh) {
          instances = obj.count;
        } else if (
          geom instanceof THREE.InstancedBufferGeometry &&
          Number.isFinite(geom.instanceCount)
        ) {
          instances = geom.instanceCount;
        }
        if (instances <= 0) return;

        const indexAttr = geom.getIndex();
        const posAttr = geom.getAttribute('position');
        const rawCount = indexAttr ? indexAttr.count : posAttr ? posAttr.count : 0;
        if (rawCount <= 0) return;

        const drawStart = Math.max(0, geom.drawRange.start);
        const available = Math.max(0, rawCount - drawStart);
        const effectiveCount = Number.isFinite(geom.drawRange.count)
          ? Math.min(available, Math.max(0, geom.drawRange.count))
          : available;

        const tris = Math.floor(effectiveCount / 3) * instances;
        if (tris <= 0) return;

        const ownName = obj.name.trim();
        let ancestorName = '';
        let p = obj.parent;
        while (p && p !== scene) {
          const pn = p.name.trim();
          if (pn && pn !== 'Scene' && pn !== 'RootNode') {
            ancestorName = pn;
            break;
          }
          p = p.parent;
        }
        const name = ownName
          ? ancestorName && !ownName.includes(ancestorName)
            ? `${ancestorName}/${ownName}`
            : ownName
          : ancestorName || geom.name.trim() || obj.type;

        entries.push({
          name,
          tris,
          instances,
          castShadow: obj.castShadow,
        });
      });

      entries.sort((a, b) => b.tris - a.tris);
      return entries.slice(0, 15);
    },
  };

  // 10. Main WebXR-Compatible 60/72/90/144Hz Frame Loop
  const renderLoop = (nowMs: number) => {
    if (disposed || contextLost) return;

    const rawDt = (nowMs - lastTimeMs) * 0.001;
    lastTimeMs = nowMs;
    const validRawDt = Number.isFinite(rawDt) && rawDt > 0 ? rawDt : 1 / 60;
    const clampedRawDt = Math.min(0.25, Math.max(0.004, validRawDt));
    const dt = Math.min(0.05, Math.max(0.001, validRawDt));
    elapsedSec += dt;
    frameCounter++;
    smoothedDt = smoothedDt * 0.92 + clampedRawDt * 0.08;
    fpsSmoothed = 1 / Math.max(0.004, smoothedDt);

    const isXr = webxr.isPresenting();
    const isMenuPaused = hud.isMenuOpen() && !isXr;

    // Poll unified input (Keyboard/Mouse + Gamepad + WebXR controllers)
    const input = inputManager.poll(dt, cameraSystem.mode);
    webxr.sampleIntoInput(dt, input, cameraSystem.mode, cameraSystem.camera, streamer, anchorFinder);

    // Handle direct camera hot-switching (1/2/3/V) only during active unpaused gameplay
    if (playing && !hud.isMenuOpen()) {
      if (input.cameraDirectSelect) {
        setCameraMode(input.cameraDirectSelect);
      } else if (input.cameraCyclePressed) {
        const nextMode = cameraSystem.cycleMode();
        heroAnimator.setVisibilityMode(nextMode);
      }
    }

    const st = heroController.state;

    // Step 120Hz Insomniac Physics when playing & not paused; on Start Screen hold cinematic perch!
    if (!playing && !isXr) {
      st.velocity.set(0, 0, 0);
      st.speed = 0;
      st.state = 'perching';
      st.grounded = true;
    } else if (!isMenuPaused) {
      // Combat input priority before web-swinging (VR wrist aimed at enemy -> Impact Web; close-range grounded LMB -> Punch!)
      if (enemyManager.shouldConsumeSwingForCombat(input, st, cameraSystem.mode)) {
        if (cameraSystem.mode === 'vr') {
          if (
            input.swingPressed &&
            input.vrRightAimOrigin &&
            input.vrRightAimDir &&
            enemyManager.findVrEnemyTarget(
              input.vrRightAimOrigin,
              input.vrRightAimDir,
              45.0,
              vrEnemyTargetScratch
            )
          ) {
            enemyManager.fireVrWebShot('right', input);
            input.swingPressed = false;
            input.swingHeld = false;
          }
          if (
            input.swingLeftPressed &&
            input.vrLeftAimOrigin &&
            input.vrLeftAimDir &&
            enemyManager.findVrEnemyTarget(
              input.vrLeftAimOrigin,
              input.vrLeftAimDir,
              45.0,
              vrEnemyTargetScratch
            )
          ) {
            enemyManager.fireVrWebShot('left', input);
            input.swingLeftPressed = false;
            input.swingLeftHeld = false;
          }
        } else {
          input.attackPressed = true;
          input.swingPressed = false;
          input.swingHeld = false;
        }
      }
      // Prioritize combat strike/dodge over glide/web-zip when fighting an active nearby squad
      const combatTelQuick = enemyManager.getCombatTelemetry();
      const nearEnemies = combatTelQuick.encounterActive && combatTelQuick.encounterDistanceM < 32.0;
      if (nearEnemies) {
        if (input.attackPressed) {
          input.glideTogglePressed = false;
          input.pointLaunchPressed = false;
        }
        if (input.dodgePressed) {
          input.webZipPressed = false;
        }
      }
      heroController.step(dt, input, cameraSystem.camera, cameraSystem.mode === 'vr');
    }

    // Subtle Quest 3S Touch Plus tension haptic rumble during high-G bottom-of-swing pullout
    if (
      isXr &&
      st.state === 'swinging' &&
      st.gForce > 2.2 &&
      elapsedSec - lastTensionHapticTime > 0.09
    ) {
      lastTensionHapticTime = elapsedSec;
      const side = st.leftWeb.active && st.rightWeb.active ? 'both' : st.leftWeb.active ? 'left' : 'right';
      pulseXrHaptics(renderer, side, Math.min(0.35, (st.gForce - 2.0) * 0.14), 55);
    }

    // Step 100% Procedural Physics-Based 48-Bone IK Animator
    heroAnimator.update(dt, elapsedSec, st, streamer);
    heroAnimator.getHeadWorldTransform(headPos, headQuat);

    // Update Camera (3rd Person / 1st Person / WebXR VR)
    cameraSystem.update(
      dt,
      st,
      input,
      headPos,
      headQuat,
      streamer,
      webxr.rig,
      isXr
    );

    // Exact Wrist Origins for Web-Line Renderer (tracks real VR controllers in VR mode!)
    if (cameraSystem.mode === 'vr') {
      webxr.getHandOriginWorld('left', leftHandWorld);
      webxr.getHandOriginWorld('right', rightHandWorld);
    } else {
      heroAnimator.getHandWorldPos('left', leftHandWorld);
      heroAnimator.getHandWorldPos('right', rightHandWorld);
    }
    webLines.update(elapsedSec, st, leftHandWorld, rightHandWorld);

    // Update Dynamic Manhattan Street & Rooftop Enemies, VR Physical Punches & Spider-Sense!
    const combatRes = enemyManager.update(
      dt,
      elapsedSec,
      st,
      input,
      cameraSystem.camera,
      cameraSystem.mode,
      playing && !isMenuPaused,
      leftHandWorld,
      rightHandWorld
    );
    if (cameraSystem.mode === 'vr') {
      webxr.setCombatTargetVisual(
        'left',
        combatRes.vrLeftTargetLocked ? combatRes.vrLeftTargetPos : null
      );
      webxr.setCombatTargetVisual(
        'right',
        combatRes.vrRightTargetLocked ? combatRes.vrRightTargetPos : null
      );
    }
    minimap.setCrimeRadar(enemyManager.getRadarEncounter(), enemyManager.getRadarEnemies());

    // Stream 1:1 Manhattan Tiles & Rebuild Traffic/Pedestrian Street Lanes When Needed
    streamer.update(st.position, st.velocity);
    if (
      streetsDirty ||
      st.position.distanceToSquared(lastStreetRebuildPos) > 180 * 180
    ) {
      const streets = streamer.getLoadedStreets();
      if (streets.length > 0) {
        traffic.rebuildLanesFromStreets(streets, st.position);
        livingCity.updateStreets(streets, st.position);
        lastStreetRebuildPos.copy(st.position);
        streetsDirty = false;
      }
    }

    // Update Atmosphere, Volumetric Clouds, Lightning Flash Lockstep, Water, PBR Shaders, VFX & Audio
    const diveAmount =
      st.state === 'diving' ? Math.max(0.35, st.diveEnergy) : st.diveEnergy * 0.35;

    // Step VFX first (or query live bolt flash) so storm lightning illuminates sky, clouds, lights,
    // architecture puddles, river waves & post-processing on the exact same frame!
    vfx.update(dt, elapsedSec, st.position, st.velocity, lighting, diveAmount);
    const liveLightningFlash = vfx.getLightningState(lightningDirScratch);
    sky.setLightningFlash(liveLightningFlash, lightningDirScratch);
    sky.update(st.position, dt);
    lighting = sky.getLightingState();
    cameraSystem.camera.getWorldPosition(camWorldPos);
    archMats.update(lighting, elapsedSec, camWorldPos);
    water.update(elapsedSec, lighting, camWorldPos);
    skyline.update(st.position, activeProfile.skylineDetailCutoutM, lighting);
    landmarks.update(elapsedSec, lighting, st.position);
    sketchfabProps.update(elapsedSec, lighting, st.position);
    foliageProps.update(elapsedSec, lighting);
    timesSquareNeon.update(elapsedSec, lighting, st.position);
    traffic.update(dt, st.position, lighting);
    livingCity.update(dt, elapsedSec, st.position, lighting);
    sound.update(dt, st, lighting);

    // Update District, Minimalist HUD & Radar Minimap (throttled district lookup)
    if (frameCounter % 12 === 0) {
      lastDistrict = streamer.getDistrictName(st.position.x, st.position.z);
    }
    if (!isXr) {
      hud.update(
        st,
        cameraSystem.mode,
        currentTimePreset,
        lastDistrict,
        fpsSmoothed,
        streamer.getLoadedTileCount(),
        requestedQuality,
        currentWeather,
        heroAnimator.getCurrentSuit()
      );
      minimap.update(st, cameraSystem.yaw, lastDistrict);
    }

    // Project Sun into Screen Space & Sync Weather-Aware Post-Processing!
    sky.projectSunToScreen(cameraSystem.camera, sunScreenProj);
    const shaftBoost =
      currentTimePreset === 'golden-hour'
        ? 1.15
        : currentTimePreset === 'dawn'
          ? 0.95
          : currentTimePreset === 'midday'
            ? 0.55
            : 0.0;
    post.setSunScreenPosition(
      sunScreenProj.x,
      sunScreenProj.y,
      sunScreenProj.visible * shaftBoost,
      lighting.sunColor
    );
    post.updateFromLighting(lighting);

    // Render Frame (PS5 GTAO + Volumetric Sun-Shafts + HDR Bloom + CAS on PC; Direct Stereo Swapchain on Quest 3S!)
    const vrVignette =
      cameraSystem.mode === 'vr'
        ? webxr.getComfortVignetteAmount(st.speed, st.gForce)
        : 0;
    renderer.info.reset();
    post.render(dt, st.speed, diveAmount, lighting.nightEmissive, vrVignette);
    lastFrameDrawCalls = renderer.info.render.calls;
    lastFrameTriangles = renderer.info.render.triangles;
  };

  renderLoopFn = renderLoop;
  if (!disposed && !contextLost) {
    renderer.setAnimationLoop(renderLoop);
  }
}

bootstrap().catch((err) => {
  console.error('[Super Hero New York] Fatal bootstrap error:', err);
  const root = document.getElementById('ui-root');
  if (root) {
    root.innerHTML = `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#0a0e18;color:#fff;font-family:system-ui;padding:24px;text-align:center"><div><h2>Super Hero New York — Startup Error</h2><pre style="text-align:left;max-width:720px;overflow:auto;background:#161d2e;padding:16px;border-radius:8px">${String(err)}</pre></div></div>`;
  }
});
