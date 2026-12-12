# Turbo Drifter — Performance & Optimization Report

## 1. Simulation CPU Performance (Measured)

Measured in Node.js v22 via `npx tsx` running the shared TypeScript physics engine directly:

| Workload | Simulated Duration | Total Elapsed | Per-Tick Latency | Per-Car Step | % of 16.67 ms (60 FPS) Frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Circuit Racing (6 racers, 60 Hz) | 100 s (6,000 ticks) | 312.03 ms | **52.01 µs** | **8.67 µs** | **0.31%** |
| 7×7 km Open World (2 racers, 60 Hz) | 50 s (3,000 ticks) | 307.74 ms | **102.58 µs** | **51.29 µs** | **0.62%** |

The physics loop leaves >99.3% of each 60 FPS frame budget available for WebGL rendering, audio synthesis, and UI updates.

---

## 2. 3D Vehicle Asset & Loading Pipeline

- **Fleet Size**: 34 normalized, Meshopt-compressed GLB vehicles in `public/models/` (34/34 passed `scripts/verify-vehicles.mjs`).
- **Disk Footprint**:
  - Original untouched backups (`.vehicle-pipeline/originals/`): **33.76 MB** across 34 files.
  - Processed & normalized GLBs (`public/models/`): **37.45 MB** across 34 files (+3.69 MB total across 34 cars due to preserving crisp separated wheel meshes, un-quantized spin pivot nodes, and semantic material splits while retaining `EXT_meshopt_compression` on all 34 files).
- **Pre-Normalized Fast Path (`src/game/customModels.ts`)**:
  - Processed GLBs carry `gltf.asset.extras.turboDrifterRig.normalized = true`, eliminating redundant runtime bounding-box re-centering, re-scaling, and re-orientation work on load.
  - Static chassis meshes are still merged in `batchCarStaticMeshes` while preserving articulated wheel spin nodes, front steering pivots, brake calipers, and stock spoiler nodes.
- **Prioritized Startup Preloading**:
  - Startup eagerly loads the player's active car plus top 5 showcase/grid vehicles (`preloadStartupAssets`), then streams the remaining 28 models lazily in the background (pausing background streaming during active racing via `setBackgroundStreamingPaused(true)` to prevent frame hitches).

---

## 3. Rendering & Memory Hygiene

1. **Zero-GC Pooled Surface Particle System (`src/game/surfaceParticles.ts`)**:
   - Single `THREE.InstancedMesh` capped at **96 pooled instances** (`1 draw call` total for dirt, grass, sand, snow, water spray, and tire drift smoke).
   - Zero per-frame `Vector3`, `Matrix4`, `Color`, or geometry allocations inside the render loop.
2. **Lightweight Customization Overlays (`src/game/vehicleCustomization.ts`)**:
   - Body paint, trim, rims, calipers, headlights, and taillights mutate per-instance cloned GLB materials directly with zero extra geometry.
   - Aftermarket wheel rims, tire accents, spoilers, body kits, and procedural decals use cached shared geometries/textures and lightweight additive floor quads for underglow (zero expensive real-time `PointLight` or `SpotLight` allocations per car).
   - `disposeVehicleCustomization` tracks and disposes every per-instance cloned material and overlay group cleanly on car swap or race teardown.
3. **Honest Lightweight Procedural Cockpit Rig (`src/game/cockpitRig.ts`)**:
   - Created lazily only when the local player enters `cockpit` camera mode and disposed cleanly on teardown.
   - Dashboard telemetry `<canvas>` texture redraws **only** when quantized telemetry (`speed`, `gear`, `RPM bucket`, `nitro bucket`) changes, avoiding redundant GPU texture uploads.
4. **Build & Bundle Verification (`npm run build` / `compile_applet`)**:
   - Clean TypeScript compilation (`tsc --noEmit`: 0 errors) and Vite production bundle build succeeded.
   - Lazy code-split chunks verified in `dist/assets/`: `GarageModal` (57 KB), `LobbyModal` (29 KB), `MapSelectModal` (26 KB), `PauseResultsModal` (9.7 KB), main CSS (140 KB).

---

## 4. Verification Scope & Environment Notes

- **Verified Automatically**:
  - `npx tsx --test src/shared/*.test.ts server/*.test.ts`: **89 / 89 tests passed** (unit physics, surface profiles, driving camera math/clearance/cycling, HUD settings, multiplayer WebSocket sync/input validation/recovery, auth/security, track store, 34-vehicle catalog & GLB verification).
  - `compile_applet` (`vite build`) and `lint_applet` (`tsc --noEmit`): **0 errors**.
  - Live Express + Vite server restarted and verified responding `HTTP 200` on `/` and `/api/tracks`.
- **Environment Limitation**:
  - Headless Chromium / Playwright is not installed in this container environment (`which chromium` / `playwright` unavailable), so live GPU frame-rate counters and browser screenshots could not be captured directly inside the container. All WebGL resource lifecycles, responsive portrait (`390×844`) & short-landscape (`844×390`, `max-height: 540px`) CSS layouts, touch pointer tracking, and camera framing math were audited in code and covered by unit/integration tests.
