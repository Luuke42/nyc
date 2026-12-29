# Super Hero New York (`v1.0.0`)

Photorealistic **1:1 Manhattan** web-swinging engine built with Three.js, TypeScript, Vite, and WebXR — engineered for buttery-smooth performance on **PC** and standalone **Meta Quest 3S**.

---

## Highlights

- **1:1 Official NYC Open Data Manhattan (`3.22 MB` compiled):**
  - **45,155** real Manhattan buildings across **393** streaming spatial tiles (`512 m × 512 m`)
  - **17,580** directional streets with live traffic & pedestrian lanes
  - **80,050** street & park trees and **703** parks
  - **6,257** outer-borough & midtown horizon skyline towers
- **16 Film-Reference Blender 5.3 Landmarks & Bridges:**
  Empire State Building, One World Trade Center, Chrysler Building, Flatiron Building, One Vanderbilt, One Times Square, 30 Hudson Yards & Vessel, 30 Rockefeller Plaza, WTC Oculus, Statue of Liberty, Woolworth Building, Brooklyn Bridge, Manhattan Bridge, Queensboro Bridge, George Washington Bridge, and Central Park (Bethesda Terrace & Bow Bridge) — each with multi-tier swing/perch colliders and animated FAA beacons.
- **Insomniac-Inspired 120 Hz Web-Swinging Physics:**
  Fixed-timestep pendulum dynamics, dive-bomb kinetic energy transfer, street skimming, wall-running, Web-Zip, 3D Point-Launch perches, Web-Wings gliding, and Dual-Web Slingshot launches.
- **100% Procedural 48-Bone IK Character Animation:**
  Zero baked animation clips — real-time spring dynamics, pose synthesis, limb IK, and tensioned web lines driven directly by velocity, G-force, and building geometry.
- **3rd-Person · 1st-Person · Native WebXR VR:**
  Hot-switch between cinematic 3rd-Person (`1`), immersive 1st-Person mask view (`2`), Desktop Dual-Hand VR Simulator (`3`), and native 6DoF **WebXR VR** (`Enter VR`) with Touch Plus controllers, hand-tracking pinch/thwip gesture support, diegetic wrist targeting beams, and 3D facade lock reticles.
- **Dynamic PBR Atmosphere & Clean HUD:**
  4 Time-of-Day presets (*Golden Hour*, *Midday*, *Neon Rain Night*, *Dawn*), 10 iconic fast-travel perches, radar minimap, and a minimalist telemetry HUD.

---

## PC Quick Start

**Requirements:** Node.js 18+ and a modern WebGL2 browser (Chrome, Edge, or Firefox).

```bash
npm install
npm run dev
```

Open **`http://localhost:5175`** in your browser and click **SWING INTO MANHATTAN** (or press `WASD`).

To run an optimized production build instead:

```bash
npm run build
npm run preview
```

Then open **`http://localhost:4175`**.

---

## Controls

| Action | Keyboard + Mouse | PS5 DualSense / Xbox Gamepad | Meta Quest 3S Touch Plus (WebXR) |
| :--- | :--- | :--- | :--- |
| **Move / Carve / Air-Steer** | `W A S D` / Arrow Keys | Left Stick | Left Thumbstick *(full push / `L3` sprints)* |
| **Look / Turn** | Mouse *(Pointer Lock, or drag `RMB`/`MMB`)* | Right Stick | 6DoF Head Look + Right Thumbstick *(30° Snap / Smooth Turn)* |
| **Web-Swing (Primary / Right)** | Hold `LMB` *(locked)* or `RMB` *(VR-Sim: `RMB`)* | Hold `R2` / `RT` | Right `Trigger` or `Grip` *(or Right Pinch/Thwip)* |
| **Web-Swing (Left Hand)** | Hold `LMB` *(in VR-Sim mode `3`)* | Hold `L2` / `LT` | Left `Trigger` or `Grip` *(or Left Pinch/Thwip)* |
| **Jump / Swing Release Boost** | `Space` | `×` / `A` | `A` / `X` |
| **Web-Zip / Sprint & Wall-Run** | `Shift` *(tap mid-air: Zip · hold: Sprint/Wall-Run)* | `○` / `B` *(Zip)* · Hold `R2`/`RT` *(Sprint/Wall-Run)* | Right Stick Click (`R3`) *(Zip)* · Left Stick full push (`L3`) |
| **Point-Launch / Dual Slingshot** | `E` *(or `LMB + RMB` in VR-Sim)* | `□` / `X` or `L1 + R1` (`LB + RB`) | Pull **Both Triggers** simultaneously |
| **Dive-Bomb Boost** | Hold `Ctrl` or `C` | Hold `L3` | Hold Left Stick Click (L3) |
| **Toggle Web-Wings Glide** | `F` | `△` / `Y` | `B` / `Y` |
| **Camera Mode (`3rd` / `1st` / `VR-Sim`)** | `1` / `2` / `3` or `V` *(cycle)* | `R3` *(cycle)* | Native 6DoF WebXR (`Enter VR`) |
| **Command & Fast-Travel Menu** | `Tab` or `Esc` | — | Desktop menu prior to VR launch |
| **Cycle Time of Day** | `T` | — | — |
| **Toggle Minimap** | `M` | — | — |
| **Cycle Performance Profile** | `Alt + Q` | — | Auto-selected (`quest3s-mobile`) |

---

## Meta Quest 3S Standalone Quick Start

WebXR requires a secure origin (`localhost` or `https://`). Choose either the zero-cert USB-C method or wireless Wi-Fi LAN:

### Option 1: Fastest USB-C Method *(Recommended — No HTTPS Cert Warnings)*

1. Start the dev server on your PC:
   ```bash
   npm run dev
   ```
2. Connect your **Meta Quest 3S** to your PC via USB-C *(Developer Mode / USB Debugging enabled)*.
3. Reverse-forward the Vite port over ADB:
   ```bash
   adb reverse tcp:5175 tcp:5175
   ```
   *(If running `npm run preview`, forward port `4175` instead: `adb reverse tcp:4175 tcp:4175`.)*
4. Open **Meta Quest Browser** on your headset and go to:
   ```text
   http://localhost:5175
   ```
5. Tap **ENTER VR**!

### Option 2: Wireless Wi-Fi LAN Method *(HTTPS)*

1. Expose Vite on your local network:
   ```bash
   npx vite --host
   ```
2. Serve it over **HTTPS** using a reverse proxy or instant tunnel so Meta Quest Browser enables WebXR:
   - **Cloudflare Tunnel (quickest):** `cloudflared tunnel --url http://localhost:5175`
   - **Caddy / mkcert:** reverse-proxy `https://<your-lan-host>` to `http://localhost:5175` with a trusted cert.
3. Open the `https://` URL in **Meta Quest Browser** on your Quest 3S.
4. Tap **ENTER VR**!

### Automatic Quest 3S Mobile VR Optimizations

When launched on Meta Quest 3S (or any WebXR headset under the default `auto` tier), the engine automatically activates the **`quest3s-mobile`** profile:

- **Hardware Fixed Foveated Rendering (`1.0`)** via `renderer.xr.setFoveation(1.0)`
- **Optimized Stereo Budgets:** `0.88` XR framebuffer scale, direct XR swapchain rendering (bypassing heavy post-processing), and tuned 512 m tile streaming, foliage, vehicle, and VFX caps targeting smooth **72 Hz** stereo frame pacing
- **Touch Plus Haptics:** tactile feedback on web shoot, building anchor lock, high-G bottom-of-swing tension, web-zip, point-launch, wall footsteps, and heavy landings
- **VR Comfort:** dynamic stereo comfort vignette (toggleable in the Command Menu) and 30° snap turning

---

## Performance Tiers

Cycle profiles live on PC with **`Alt + Q`** (or via `window.__SUPER_HERO_NYC__.setQualityTier(tier)`):

| Tier | Target Hardware | Key Settings |
| :--- | :--- | :--- |
| `auto` *(default)* | Auto-detects Quest 3S / WebXR vs. PC | Selects `quest3s-mobile` on Quest/WebXR, `pc-balanced` on desktop |
| `quest3s-mobile` | Meta Quest 3S (XR2 Gen 2) / PCVR | FFR `1.0`, `0.88–0.92` XR scale, direct swapchain, lean tile/prop budgets, 72 Hz target |
| `pc-balanced` | Mid-range GPUs (e.g., GTX 1650) | `1.5×` max DPR, 2048px shadows, HDR bloom + speed FX, 60 FPS target |
| `pc-ultra` | High-end Desktop GPUs | `2.0×` max DPR, maximum foliage/traffic/draw distance, full interior parallax |

---

## Re-Compiling Official NYC Open Data

The compiled 1:1 Manhattan dataset (`3.22 MB` across `public/world/`) is already included in the repository — you do **not** need to run the compiler to play.

To re-fetch live datasets from the official NYC Open Data APIs and regenerate `public/world/` directly in memory (with zero raw GeoJSON dumps written to disk):

```bash
node scripts/build-nyc-world.mjs
```

---

## License & Credits

- **Version:** `v1.0.0`
- **Map Data:** Official NYC Open Data (Building Footprints, Street Centerlines, Parks Properties, Street Tree Census, Borough Boundaries).
