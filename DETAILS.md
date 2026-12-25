# Mach Horizon — Technical Architecture & Feature Details

**Mach Horizon** is a procedural 3D coastal aerial combat simulator built with **React 19**, **TypeScript**, **Vite**, and **Three.js (r188)** with **zero external asset dependencies** (all terrain, cities, aircraft, PBR textures, shaders, and tactical audio are synthesized directly in code).

---

## 1. File Map & Responsibilities

| File | Purpose |
| :--- | :--- |
| `src/App.tsx` | Mounts the isolated WebGL canvas (`useRef`), manages React phase state (`title`, `playing`, `paused`, `victory`, `defeat`), and renders HUD/modals. |
| `src/sim/types.ts` | Shared TypeScript interfaces (`GamePhase`, `CameraMode`, `ShowcasePreset`, `ProjectedTarget`, `HudSnapshot`, `EndRunSummary`). |
| `src/sim/erosion.ts` | Deterministic droplet-based **hydraulic erosion** terrain heightfield (`256×256` across `12,288 m × 12,288 m`) with smooth analytical horizon extension. |
| `src/sim/wfc.ts` | **Wave Function Collapse (WFC)** street/block layout solver using directional road sockets (`N/E/S/W`). |
| `src/sim/combat.ts` | Pure, unit-tested flight/combat math: Mach conversions, Prandtl-Glauert vapor cone curve, shock diamond throttle curve, auto-targeting selector, proportional lock progress, and lead-angle intercept solver. |
| `src/world/clipmapTerrain.ts` | **6-ring nested Geometry Clipmaps** (`1,100 m` → `35,200 m`) with overlap skirts and `polygonOffset` anti-Z-fighting + `80 km` dynamic ocean mesh. |
| `src/world/shaders.ts` | Custom GLSL shaders for terrain splatting + aerial perspective, dynamic ocean swells/foam/glitter, parallax interior-mapped skyscraper windows, crepuscular bridge god rays, supersonic afterburner shock diamonds, vortex ribbons, and Mach 1 condensation cone. |
| `src/world/bridgeAndCity.ts` | Coastal suspension bridge (twin towers, catenary cables, deck lamps, animated commuter traffic, crepuscular god-ray shafts) + WFC city skyline with parallax interior-mapped windows, rooftop helipads/HVAC, trees, streetlamps, and solid `WorldCollider` boxes. |
| `src/world/aircraft.ts` | Composite PBR twin-tail fighter jet rig (`MeshPhysicalMaterial` clearcoat fuselage, titanium nozzles, gold-ITO canopy, cockpit interior, LERX strakes, nav lights/strobe), multi-layer afterburner plumes + incandescent nozzle core discs, vapor cone, and wingtip vortex ribbons. |
| `src/world/textures.ts` | Procedural `CanvasTexture` PBR library (albedo, roughness, bump maps for jets, weathered bridge steel, concrete, helipad decal, organic smoke cloud sprite, and radial flare/afterburner glow sprite). |
| `src/world/audio.ts` | Web Audio API procedural sound engine: turbine jet whine, afterburner roar, sonic boom, missile launch, M61 Vulcan cadence, lock-on tones, explosions, staggered double-thump flare pops, PTT radio squelch/voice synthesis, and **"Tango down"** confirmation. |
| `src/world/engine.ts` | Core simulation & render engine (`MachHorizonEngine`): game loop, software-WebGL pacing, physical `Sky` + HDR PMREM + `FogExp2` + `2048px` soft shadows, player flight physics, weapons, 12-pair flare salvos, randomized enemy waves, tactical AI, collisions, particle pools, radial motion blur, camera rigs, and HUD snapshots. |
| `src/components/TitleScreen.tsx` | Clean landing overlay with SVG emblem, Launch Sortie CTA, and control strip. |
| `src/components/HudOverlay.tsx` | Zero-occlusion combat HUD: score/wave/bandits, hull bar with delayed damage ghost trail, live radio transcript, target brackets & lead pipper, circular threat radar, Mach/ALT/throttle readout, weapons dock, and collapsible Viewpoints bar. |
| `src/components/StatusModal.tsx` | Pause, Mission Complete, and Sortie Failed debrief modal (including exact crash cause: `IMPACT · MOUNTAIN`, `IMPACT · OCEAN`, `IMPACT · SKYSCRAPER`, `IMPACT · BRIDGE TOWER`, or `IMPACT · BRIDGE DECK`). |
| `src/sim/*.test.ts` | `node:test` unit tests verifying hydraulic erosion, WFC constraint solving, vapor cone/afterburner curves, auto-targeting, and lead-angle math. |

---

## 2. The 12 Core Visual & World Systems

1. **Hydraulic Erosion (`src/sim/erosion.ts` — `generateErodedTerrain`)**
   - Simulates `38,000` virtual rain droplets over a `256×256` heightfield (`12.288 km` square).
   - Each droplet computes bilinear terrain height & gradient, accelerates downslope with inertia/friction, erodes sediment proportional to carrying capacity (`c = max(-dh, minSlope) * speed * water * capacity`), and deposits sediment in valleys to carve realistic alpine ridges, gullies, and alluvial fans.
   - `sampleTerrainHeightMeters(hf, x, z)` seamlessly transitions past the heightmap edge into a procedural far-horizon mountain ring.

2. **Geometry Clipmaps (`src/world/clipmapTerrain.ts` — `createClipmapTerrain`)**
   - 6 concentric GPU-snapped grid rings (`[1100, 2200, 4400, 8800, 17600, 35200]` m) follow the camera.
   - **Crack & Z-fight elimination**: inner holes shrink by 1 quad (`holeHalf - 1`) for clean overlap, outer rings use `polygonOffset` + ordered `renderOrder`, and vertices snap to `2 × cellStep` so terrain triangles never swim or tear.

3. **Texture Splatting (`src/world/shaders.ts` — `TERRAIN_FRAGMENT_SHADER`)**
   - Blends coastal sand, lush valley grass, alpine rock strata, and high-elevation snow by world elevation, slope normal, and precision-safe Dave Hoskins `hash12` fBm noise (preventing float shimmer at 35 km distances).

4. **Rayleigh Scattering & Physical Sky (`src/world/engine.ts` + `shaders.ts`)**
   - Uses Three.js r188's physically-based **`Sky` shader** (Preetham Rayleigh + Mie scattering, ozone absorption, and drifting volumetric clouds), calibrated with **`ACESFilmicToneMapping` (`exposure = 0.58`)**.
   - Horizon-matched **`THREE.FogExp2(0x7ca3ca, 0.00014)`** and terrain/ocean `applyAerialPerspective` shift distant peaks atmospheric blue away from the sun and warm amber toward it.

5. **HDR Environment Reflections / IBL (`src/world/engine.ts`)**
   - Bakes an HDR environment map through `PMREMGenerator.fromScene(...)` from a dedicated `Sky` instance (`showSunDisc = 0` to eliminate specular ringing) plus an emissive HDR solar lobe (`Color(7.5, 6.1, 4.2)`).
   - Feeds crisp sky and sun reflections across the fighter jet's `MeshPhysicalMaterial` clearcoat fuselage (`metalness: 0.88`, `clearcoat: 0.82`, `envMapIntensity: 2.05`), titanium nozzles, and gold-ITO canopy (`envMapIntensity: 2.8`).

6. **Crepuscular God Rays (`src/world/shaders.ts` — `GOD_RAY_FRAGMENT_SHADER`)**
   - Additive diagonal light shafts pour through the suspension bridge towers and suspender cables with animated shimmer streaks and view-angle soft fading.

7. **Wingtip Vortices & Aerodynamic Condensation (`src/world/aircraft.ts` + `engine.ts` — `updateVortices`)**
   - Camera-facing ribbon strips (`createVortexRibbon`) trail off both wingtips with exponential age fade.
   - Real-life **wingtip vortex smoke & LERX over-wing condensation sheets** billow dynamically during:
     - Hard turns, banks, and pitch pulls (`gForce`, `rollVel`, `pitchVel`).
     - Rapid acceleration or deceleration (`playerAccel = |Δspeed| / dt`), afterburner engagement, and transonic flight (`Mach > 0.78`).

8. **Supersonic Afterburner Shock Diamonds (`src/world/shaders.ts` + `aircraft.ts`)**
   - Multi-layer exhaust system combining inner and outer tapered flame cones, **incandescent turbine throat core discs** directly visible from the rear chase camera, and animated **`SHOCK_DIAMOND_FRAGMENT_SHADER`** compression nodes pulsing downstream (`white-blue root → violet-cyan shock → white-gold Mach diamonds → flickering amber-orange shear tail`).
   - Uses a view-balanced Fresnel falloff (`mix(0.68, 1.0, pow(abs(vNormalView.z), 0.45))`) so plumes stay bright both side-on and straight down the pipe from chase view.

9. **Transonic Mach 1 Vapor Cone (`src/sim/combat.ts` + `shaders.ts`)**
   - `computeVaporConeIntensity(mach)` peaks smoothly near Mach `1.0` (`0.90–1.08`).
   - Renders a rippling translucent Prandtl-Glauert condensation cone around the fuselage and triggers a procedural sonic boom + subtle camera trauma when breaking through the threshold.

10. **WFC Street & Skyline Layout (`src/sim/wfc.ts` — `generateWfcCity`)**
    - Solves a `9×9` coastal grid (`64 m` cells) using Wave Function Collapse with minimum-entropy selection and directional road-socket compatibility (`N/E/S/W`), generating connected boulevards, intersections, plazas, and skyscraper blocks deterministically.

11. **Interior-Mapped Skyscraper Windows (`src/world/shaders.ts` — `INTERIOR_MAPPING_FRAGMENT_SHADER`)**
    - Uses analytic **ray-box intersection** in local tangent room space behind every glass window pane to fake 3D ceilings, floors, walls, lit/unlit offices, and warm evening furniture depth with zero extra geometry.

12. **Dynamic Ocean (`src/world/shaders.ts` — `OCEAN_VERTEX_SHADER` & `OCEAN_FRAGMENT_SHADER`)**
    - `80 km` animated plane displaced by multi-directional rolling swells, shaded with 4-layer organic traveling wave normals, vibrant turquoise coastal tint, Fresnel sky reflections, drifting foam whitecaps, and an animated golden solar glitter path.

---

## 3. Core Gameplay & Simulation Logic (`src/world/engine.ts` + `src/sim/combat.ts`)

### Flight Physics (`updatePlayerFlight`)
- **Inputs**: `WASD` / Arrows for pitch & bank-to-turn roll (optional cursor steering via `X`), `Shift` / `B` afterburner, `Ctrl` / `C` airbrake, `Space` / LMB Vulcan cannon, `F` / RMB missile, `Tab` switch target, `G` deploy flares, `V` cycle camera (`chase`, `cockpit`, `orbit`), `M` mute, `P` pause, `R` restart.
- **Energy Aerodynamics**: Thrust interpolates smoothly between min speed, military max, and afterburner max, modified by gravity climb bleed / dive gain (`-sin(pitch) * 62 * dt`) and high-G induced drag. Roll and pitch rates use weighted exponential inertia.
- **Dynamic Acceleration Tracking**: Computes smoothed `playerAccel` every tick to drive afterburner/speed-change wing condensation vapor and subtle radial motion blur.
- **Theater Boundary & Lethal Collisions**: Soft turn-back boundary at `7,600 m` radius. Flying below terrain/water surface (`surfaceY + 3.2 m`) or into any `WorldCollider` (`building`, `bridge_tower`, `bridge_deck`, leaving open air *under* the bridge for fly-unders!) calls `triggerPlayerCrash(reason, isWater)`, hiding the jet, spawning a colossal fireball or water geyser splash, playing radio mayday audio, and delaying `1.55 s` before showing the debrief modal.

### Auto-Targeting, Lock-On & Lead Solver (`updateTargeting`, `src/sim/combat.ts`)
- **`pickAutoTarget`**: Scores alive candidates by forward cone alignment dot product and proximity.
- **`stepLockProgress`**: Smoothly ramps radar lock (`0..1`) inside the lock cone (`lockRange = 4,200 m`) with alignment-quality weighting and decay hysteresis; plays lock-confirm tone at `>= 97%`.
- **`computeLeadPoint`**: Solves intercept lead point for the gun pipper and proportional-navigation missile homing based on projectile speed and target velocity.
- **HUD Smoothing**: Screen-space target brackets and lead pipper use exponential damping so symbols glide cleanly without jitter.

### Weapons & 12-Pair Countermeasure Flares (`fireMissile`, `deployFlares`, `popSingleFlare`)
- **Missiles**: Alternating left/right underwing pylon drops with 2-stage flight — cold rail separation (`0.14 s` gravity drop) followed by supersonic rocket ignition, sunlit volumetric smoke ribbon, and proportional lead homing. Enemy missiles lock onto nearby player flares; player missiles can be decoyed by enemy flares.
- **M61 Vulcan Cannon**: Rapid `0.055 s` cadence with heat buildup, metallic impact sparks, and subtle magnetic lead assist inside tight boresight.
- **12-Pair Flare Salvo (24 Flares Total)**:
  - Triggered by pressing **G** (or HUD button).
  - Fires **12 simultaneous left + right pairs** at **`0.10 s` (1/10 second)** intervals between pairs.
  - Each flare launches outward and downward in a wide angel-wing fan with bright white-hot magnesium cores, golden amber halos, falling sparks, dynamic `weaponLight` flashes, and dense interpolated silky smoke ribbons.
  - Enemy jets across all archetypes dynamically deploy **paired defensive flares** at the same `0.10 s` interval when targeted by incoming missiles or sustained radar lock.

### Randomized Dynamic Enemy Waves & Tactical AI (`spawnWave`, `updateEnemies`)
- **Fresh Spawns Every Sortie**: `spawnWave` randomizes bearing, distance (`640–2,070 m`), altitude (guaranteed `>= groundY + 115 m` above mountains), initial heading, orbit phase, orbit radius, break direction, and opening cooldowns. Wave 1's first bandit spawns inside the forward coastal sector with randomized side/range/altitude for immediate action that never repeats identically.
- **4-State AI Machine**:
  - `orbit`: Sweeping patrols around the bay/bridge/mountains.
  - `pursue`: Intercepts the player when within engagement envelope (aces & nearby interceptors).
  - `break_evade`: High-G perpendicular jink + climb/dive + paired flare salvo when under radar lock or incoming missile threat.
  - `climb_extend`: Disengages upward after close merges (`< 260 m`) to regain energy.
- **Kill Sequence**: Destroyed enemies spiral downward streaming thick black oil smoke and orange flames until impacting the water (geyser splash + foam ring) or terrain (fireball explosion).

### Post-Processing & Software-WebGL Safety
- **Radial Afterburner Motion Blur**: Copies the already tone-mapped framebuffer via `FramebufferTexture` (`copyFramebufferToTexture`) into a lightweight radial blur shader (`RADIAL_BLUR_FRAGMENT_SHADER`) so the jet stays razor-sharp in the center while speed blur and subtle chromatic edges radiate outward during afterburner & Mach breaks (with exact color/tone-mapping fidelity).
- **Soft Shadows (`2048×2048` `PCFSoftShadowMap`)**: Tight player-following orthographic frustum (`±140 m`) keeps aircraft self-shadows and nearby bridge shadows crisp.
- **Software-WebGL Guard (`detectSoftwareWebGL`)**: Adjusts only rendering cost (`pixelRatio`, `antialias`, `shadowMap`, `afterDraw` pacing) without altering scene geometry, effects, UI, or gameplay logic.

### Procedural Web Audio & Radio (`src/world/audio.ts`)
- Continuous jet turbine + bandpass noise roar driven by throttle, Mach, and G-force.
- Layered tactical cues: lock-on pulse/tone, missile alert, sonic boom, Vulcan cannon bursts, missile launch clunk-to-ignition, scaled explosions.
- **`playFlarePop(pairIdx)`**: Staggered double pyrotechnic thump + magnesium hiss rip.
- **`playRadioCall(kind)` & `playTangoDown()`**: PTT squelch click, bandpass helmet-mic radio static bed, formant-synthesized voice syllables, live HUD transcript callouts (`FOX TWO`, `FLARES OUT`, `MISSILE INBOUND`, wingman chatter, and **"Tango down"** splash confirmation chime).

---

## 4. Controls Reference

| Action | Key / Input |
| :--- | :--- |
| Pitch / Roll | `W A S D` or Arrow Keys (toggle Mouse Steer with `X`) |
| Afterburner / Brake | `Shift` or `B` / `Ctrl` or `C` |
| Vulcan Cannon | `Space` or Left Mouse Button |
| Fire Missile | `F` or Right Mouse Button |
| Switch Target | `Tab` (or click enemy bracket directly) |
| Deploy 12-Pair Flares | `G` |
| Cycle Camera | `V` (`Chase` / `Cockpit` / `Orbit`) |
| Mute / Pause / Restart | `M` / `P` / `R` |

---

## 5. Planned Next Photorealism Steps (One System at a Time)
1. **Completed** — Physical Three.js `Sky` shader + drifting volumetric clouds, HDR PMREM environment map, `ACESFilmicToneMapping` (`0.58`), `FogExp2`, and player-following `2048×2048` soft shadows.
2. **Next** — Full procedural PBR texture maps (`normalMap`, `roughnessMap`, `metalnessMap`, `aoMap`) with linear data color spaces and anisotropy across jet, bridge steel, and concrete.
3. **Next** — `EffectComposer` post-processing (`RenderPass` → `UnrealBloomPass` → `SMAAPass` → `OutputPass`, integrated with radial afterburner blur).
4. **Next** — UV/tangent refinement (`computeTangents()`) across extruded procedural wings, fins, and structures.
