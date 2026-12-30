# Super Hero New York (`v3.0.0` — Native Godot 4.8 Vulkan Edition)

Photorealistisches **1:1 Manhattan** Web-Swinging, Wall-Running & Combat — nativ gebaut in **Godot 4.8 (Vulkan Forward+ / Mobile, Jolt Physics, OpenXR)** für **PC (GTX 1650+)** und **Meta Quest 3S (PCVR & Standalone OpenXR)**. Kein Browser, keine Web-App.

---

## Highlights (`v3.0.0`)

- **Native Godot 4.8 Vulkan App + Async-Ladebildschirm:**
  - Startet sofort nativ auf der dedizierten NVIDIA-GPU (Vulkan 1.4 Forward+ auf PC, Vulkan Mobile + Foveated OpenXR auf Meta Quest 3S) mit animiertem Manhattan-Ladebildschirm (`7` Phasen ohne Freeze).
- **1:1 Offizielles NYC Open Data Manhattan (`public/world/`):**
  - **45.153** echte Gebäude über **393** asynchron per `WorkerThreadPool` gestreamte `512 m × 512 m` Kacheln, **17.580** Straßen, **703** Parks, **80.050** Bäume und **6.255** Skyline-Horizont-Türme in einem GPU-Draw-Call.
- **16 Manhattan-Wahrzeichen & Brücken (`public/assets/landmarks/`):**
  - Empire State Building, One WTC, Chrysler Building, Flatiron, One Vanderbilt, Times Square, 30 Hudson Yards, 30 Rockefeller Plaza, WTC Oculus, Statue of Liberty, Woolworth Building, Brooklyn/Manhattan/Queensboro/GW Bridge und Central Park Bethesda/Bow Bridge.
- **Insomniac-Web-Swinging, vertikales & horizontales Wall-Running & 50-Bone-IK:**
  - 120-Hz-Pendelphysik, Dive-Bomb-Slingshot, Web-Zip, vertikales & horizontales Hochhaus-Wall-Running, 3 spielbare PS5/Symbiote/Classic Suits (`hero_spider_ps5.glb`, `hero_spider_symbiote.glb`, `hero_spider.glb`), umschaltbar zwischen **3rd Person (`1`)**, **1st Person (`2`)** und **OpenXR VR (`3`)**.
- **Lebendiges NYC (`MultiMeshInstance3D`):**
  - **Modulare dekonstruierte CC-BY-Sketchfab-Passanten** (`13` Köpfe × `9` Oberteile × `10` Unterteile × `9` Hüte/Frisuren/Brillen/Rucksäcke = `200.000+` Kombinationen mit Kleidungs-/Haar-Umfärbe- & Hautton-Harmonisierungsshader auf getrennten Gehwegspuren).
  - **8-Klassen-NYC-Fuhrpark** (Yellow Cabs, NYPD, MTA Busse, Ambulanzen, Lieferwagen, Zivilautos in nur `8` Draw Calls) + Manhattan-Helikopter & Flussfähren.
  - **Zufällige Straßen- & Dach-Gegner** mit VR- & PC-Nahkampf, Laser-Telegraphen und 3D-Netz-Kokons.
- **Dynamisches Wetter, Wolkenhimmel & Blood-Cultures-inspirierter Adaptiv-Soundtrack:**
  - 5 Tageszeiten, 4 Wetterlagen inkl. Regensturm & nasser Asphalt-Reflexion sowie flüssigem Crossfade zwischen ruhiger Straßen-Version (E-Piano & Drums) und energiegeladener Swing-Version.

---

## Starten auf Windows PC

**Voraussetzung:** Godot `4.8` (`C:\Users\roese\Tools\Godot48\Godot_v4.8-stable_win64.exe`).

- **Desktop / Startmenü:** Direkt auf **Super Hero New York** klicken *(oder `PLAY_SUPER_HERO_NYC.bat` starten)*.
- **VR (PCVR / Quest Link / Air Link):** `PLAY_SUPER_HERO_NYC_VR.bat` starten oder im Spiel `3` / `VR` wählen.

---

## Steuerung

| Aktion | Tastatur & Maus | Meta Quest 3S / OpenXR VR |
| :--- | :--- | :--- |
| **Bewegen / Steuern** | `W A S D` | Linker Thumbstick |
| **Umschauen / Drehen** | Maus | 6DoF Kopfbewegung + Rechter Thumbstick |
| **Web-Schwingen** | `LMB` gedrückt halten | Linker / Rechter `Trigger` |
| **Web-Zip** | `E` oder `RMB` | Linker / Rechter `Grip` |
| **Sturzflug / Sprint & Wall-Run** | `Shift` | Automatisch an Wand / Abwärtsflug |
| **Sprung / Apex-Release-Boost** | `Space` | `A` / `X` |
| **Nahkampf / Netz-Schuss** | `F` (Schlag) / `Q` (Netz-Schuss) | Physischer Schlag / `B` (`Y`) |
| **Kamera (`3RD` / `1ST` / `VR`)** | `1` / `2` / `3` | Automatisch in VR |
| **Menü, Grafik, Wetter & Schnellreise** | `Tab` oder `Esc` | Menü-Taste |

---

## Lizenz & Credits

Alle verwendeten CC-BY-4.0 Sketchfab-Assets sind vollständig mit Autor, Titel, Link und Änderungen in [CREDITS_CC_BY.md](CREDITS_CC_BY.md) aufgeführt.
