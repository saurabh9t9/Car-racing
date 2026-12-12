# Turbo Drifter — Complete Application Audit

## 1. Executive Summary
- **Application:** Turbo Drifter — Full-stack 3D multiplayer arcade car racing web app, Open World free-roam sandbox, Track Builder Studio, and installable PWA.
- **Architecture:** React 19 + TypeScript + Tailwind CSS v4 + Three.js (`postprocessing`) SPA served by an Express + `ws` (WebSocket) server with Supabase Auth, Postgres RLS, Supabase Storage CDN, and a local JSON fallback store.
- **Verification Status:** All automated unit & integration tests pass (`server/*.test.ts` and `src/shared/*.test.ts`), `tsc --noEmit` passes with zero errors, and `vite build` succeeds cleanly.

---

## 2. System Architecture & Subsystem Inventory

| Subsystem | Primary Modules | Responsibility |
|---|---|---|
| **3D Game Engine** | `src/game/RaceEngine.ts`, `WeatherController.ts`, `carBuilder.ts`, `trackBuilder.ts`, `openWorldBuilder.ts`, `biomeLandmarks.ts`, `waterUtils.ts`, `threeUtils.ts` | Three.js WebGL renderer, chase/garage cameras, 5-tier adaptive graphics quality, 8 weather presets × 5 biomes, clamped `FilmicContrastGradeEffect` post-processing, shared GLB/Draco/KTX2/Meshopt loader pool, deterministic disposal |
| **Shared Domain Logic** | `src/shared/physics.ts`, `trackMath.ts`, `carCatalog.ts`, `carGeometryRepair.ts`, `weather.ts`, `graphicsQuality.ts`, `openWorld.ts`, `validation.ts`, `math.ts`, `format.ts` | Deterministic client/server physics, spline & elevation math, 34-vehicle catalog, GLB normal/winding repair, shared email & password rules, formatting & math primitives |
| **Track Builder Studio** | `src/trackBuilder/**` | 2D freehand spline editor, 3D live viewport, boost pad & prop placement, local/cloud drafts, map code publishing |
| **Frontend UI & Auth** | `src/App.tsx`, `src/components/**`, `src/context/AuthContext.tsx`, `src/lib/authApi.ts` | Portrait & landscape responsive HUD, Garage, Map Select, Multiplayer Lobby, Settings, Auth views (`AuthShell`, `AuthFormParts`, `LoginView`, `RegisterView`, `PasswordResetView`), CSRF-aware `apiFetch` |
| **Backend & Multiplayer** | `server.ts`, `server/auth.ts`, `authRoutes.ts`, `security.ts`, `jwt.ts`, `store.ts`, `supabase.ts`, `modelPipeline.ts`, `supabaseModels.ts`, `fsUtils.ts` | REST API (`/api/tracks`, `/api/drafts`, `/api/models/*`, `/api/auth/*`), authoritative `/ws` multiplayer rooms & open-world sync, CORS/CSP/HSTS/CSRF/rate-limiting, Supabase + JSON persistence |
| **Database & Storage** | `supabase/migrations/001..004*.sql` | `profiles`, `tracks`, `studio_drafts`, `revoked_sessions` tables with Row-Level Security (RLS) + `track-assets` and `game-models` storage buckets |
| **PWA & Caching** | `public/manifest.json`, `public/sw.js`, `src/game/assetCache.ts` | Offline shell caching with explicit bypasses for `/api/*`, `/ws`, `/models/*`, and HTTP Range requests; IndexedDB + CacheStorage GLB caching |

---

## 3. Architecture Refactoring and Code Reusability

### 3.1 Duplicate Code Discovered

A full repository audit across `src/`, `server/`, `server.ts`, `package.json`, and `vite.config.ts` identified the following genuine logical and structural duplications:

1. **Three.js GLB / DRACO / KTX2 / Meshopt Loader & Worker Pools (3 copies)**
   - `src/game/customModels.ts` (`getSharedLoader`, `initCustomModelKtx2Support`)
   - `src/game/envAssets.ts` (`getEnvGltfLoader`, `initEnvKtx2Support`)
   - `src/trackBuilder/engine/glbFactory.ts` (`GLBAssetFactory` constructor + `ensureKtx2Support`)
   - **Impact:** Instantiated 3 separate `DRACOLoader` (`/draco/`) and 3 separate `KTX2Loader` (`/basis/`) WebAssembly worker pools, increasing memory footprint and duplicating feature-detection logic.
2. **Promise Timeout Wrappers (2 identical copies)**
   - `withParseTimeout` in `src/game/customModels.ts`
   - `withEnvTimeout` in `src/game/envAssets.ts`
3. **BufferAttribute Float32 Unpacking (2 identical copies)**
   - `toFloat32Attr` in `src/game/customModels.ts`
   - `toFloat32Attribute` in `src/game/envAssets.ts`
4. **Three.js Object3D Subtree Disposal Traversals (4 copies)**
   - `disposeGroupMeshes` in `src/game/carBuilder.ts`
   - `garageGroup.traverse(...)` disposal in `src/game/RaceEngine.ts`
   - `group.traverse(...)` disposal in `src/game/trackBuilder.ts`
   - `templateCache` disposal loop in `src/trackBuilder/engine/glbFactory.ts`
5. **Password Validation & Strength Rules (Client/Server Drift)**
   - `validatePasswordStrength` in `server/authRoutes.ts` (enforced `8..128` chars + lower/upper/digit)
   - `evaluatePasswordStrength` in `src/lib/authApi.ts` (checked `>= 8` chars + lower/upper/digit, **missing** the `<= 128` max-length rule!)
6. **Duration / Timer Formatting (2 copies, 1 edge-case bug)**
   - `formatRaceTime` in `src/components/RaceHud.tsx` (`MM:SS.t`)
   - `formatLapTime` in `src/trackBuilder/TrackBuilderStudio.tsx` (`M:SS.hh`, which could yield negative hundredths if `ms < 0`)
7. **Math Primitives (`clamp`, `lerp`) (3 copies)**
   - `clamp` & `lerp` in `src/shared/chaseCamera.ts`
   - finite-safe `clamp` in `src/shared/hudSettings.ts`
   - `clampNum` in `src/shared/propColliders.ts`
8. **Auth Form UI Banners & Password Strength Meter (3 views)**
   - Identical `strengthColor` mapping + 4-bar meter JSX duplicated in `src/components/auth/RegisterView.tsx` and `src/components/auth/PasswordResetView.tsx`.
   - Identical error/success alert banner JSX duplicated across `LoginView.tsx`, `RegisterView.tsx`, and `PasswordResetView.tsx`.
9. **Inconsistent Frontend API Calls (`fetch` vs `apiFetch`)**
   - `src/App.tsx`, `src/components/MapSelectModal.tsx`, `src/components/SettingsModal.tsx`, and `src/trackBuilder/TrackBuilderStudio.tsx` called raw `fetch('/api/...')` directly instead of reusing the existing `apiFetch` helper in `src/lib/authApi.ts`.
10. **Server Recursive Directory Scanning (2 copies)**
    - `findGlbs` in `server/modelPipeline.ts`
    - `collectModelFiles` in `server/supabaseModels.ts`
11. **Server Community Track Payload Mapping (2 copies)**
    - Identical 12-field request body mapping repeated in `POST /api/tracks` and `PUT /api/tracks/:id` inside `server.ts`.
12. **Unused Dev Dependency**
    - `esbuild` in `package.json` `devDependencies` had zero imports or script references anywhere in the repository (Vite 8 uses Rolldown; `tsx` bundles its own internal runtime).

---

### 3.2 Duplicate Logic Removed & Shared Utilities / Components Created

#### Shared Utilities Created
- **`src/game/threeUtils.ts`** — Single authoritative Three.js resource lifecycle & loader utility exporting:
  - `DRACO_DECODER_PATH`, `BASIS_TRANSCODER_PATH`
  - `initSharedKtx2Support(renderer)` (detects KTX2/Basis support once and registers it on all active `GLTFLoader` instances)
  - `createConfiguredGltfLoader({ resourcePath? })` (reuses a single app-wide `DRACOLoader`, `KTX2Loader`, and `MeshoptDecoder`)
  - `withPromiseTimeout<T>(promise, ms, label)`
  - `toFloat32Attribute(attr)`
  - `disposeObject3D(root, options)` (deduplicates shared geometry/material/texture disposals via `Set` tracking and supports `shouldSkipObject`, `shouldSkipGeometry`, `shouldSkipMaterial`, `disposeTextures`, and `includePoints`)
- **`src/shared/math.ts`** — Canonical `clamp`, `clampFinite`, and `lerp`.
- **`src/shared/format.ts`** — Canonical `formatDurationMs`, `formatRaceTime`, and `formatLapTime` with safe clamping for negative and non-finite inputs.
- **`server/fsUtils.ts`** — Canonical `collectFilesByExtensions(directory, allowedExtensions)`.

#### Reusable UI Components Created
- **`src/components/auth/AuthFormParts.tsx`** — Reusable `AuthBanner` (`error` / `success`, preserves `role="alert"` and `data-testid`) and `PasswordStrengthMeter` (encapsulates score-to-color mapping and 4-bar visual meter).

#### Existing Utilities Reused & Single-Source-of-Truth Improvements
- **`src/shared/validation.ts`** — Promoted to single source of truth for both email **and** password validation (`PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`, `validatePasswordStrength`, `evaluatePasswordStrength`, `PasswordStrengthResult`), re-exported by `src/lib/authApi.ts` and `server/authRoutes.ts` for full backward compatibility.
- **`src/lib/authApi.ts` (`apiFetch`)** — Reused across `App.tsx`, `MapSelectModal.tsx`, `SettingsModal.tsx`, and `TrackBuilderStudio.tsx` for consistent `same-origin` credentials and API request behavior.
- **`server.ts` (`parseCommunityTrackBody`)** — Single request-body normalizer shared by `POST /api/tracks` and `PUT /api/tracks/:id`.

---

### 3.3 Before-and-After Explanations for Major Refactors

#### Refactor 1: Unified Three.js GLB Loader Pool & Disposal (`src/game/threeUtils.ts`)
- **Before:** `customModels.ts`, `envAssets.ts`, and `glbFactory.ts` each constructed private `DRACOLoader` and `KTX2Loader` instances, configured `/draco/` and `/basis/` separately, and required `RaceEngine` to call both `initCustomModelKtx2Support(renderer)` and `initEnvKtx2Support(renderer)`. Four separate files (`carBuilder.ts`, `RaceEngine.ts`, `trackBuilder.ts`, `glbFactory.ts`) manually implemented `.traverse()` disposal loops with varying deduplication and texture cleanup behavior.
- **After:** A single `createConfiguredGltfLoader` factory shares one `DRACOLoader` and one `KTX2Loader` across car loading, environment loading, and Track Studio asset loading, initialized once via `initSharedKtx2Support(this.renderer)`. All 4 disposal sites delegate to `disposeObject3D(root, options)` with declarative predicates for shared cached resources.

#### Refactor 2: Client-Server Single Source of Truth for Password Validation (`src/shared/validation.ts`)
- **Before:** `server/authRoutes.ts` validated `8 <= length <= 128` plus character classes, while `src/lib/authApi.ts` implemented a separate `evaluatePasswordStrength` that omitted the 128-character upper bound, allowing the client UI to mark an over-length password as valid before server rejection.
- **After:** Both `validatePasswordStrength` and `evaluatePasswordStrength` live in `src/shared/validation.ts` sharing `PASSWORD_MIN_LENGTH = 8` and `PASSWORD_MAX_LENGTH = 128`. Client UI and server auth routes enforce identical constraints.

#### Refactor 3: Reusable Auth UI Primitives (`src/components/auth/AuthFormParts.tsx`)
- **Before:** `RegisterView.tsx` and `PasswordResetView.tsx` duplicated `strengthColor` derivation and the 25-line 4-segment meter markup; all three auth views duplicated error/notice alert banners.
- **After:** `PasswordStrengthMeter` and `AuthBanner` encapsulate the markup and color thresholds once while preserving all existing accessibility roles (`role="alert"`) and `data-testid` hooks.

#### Refactor 4: Shared Duration Formatting & Math Primitives (`src/shared/format.ts`, `src/shared/math.ts`)
- **Before:** `RaceHud.tsx` and `TrackBuilderStudio.tsx` maintained separate timer formatters (with `formatLapTime` vulnerable to negative modulo on negative `ms`); `chaseCamera.ts`, `hudSettings.ts`, and `propColliders.ts` each defined private `clamp`/`lerp` helpers.
- **After:** All consumers use `src/shared/format.ts` and `src/shared/math.ts` (re-exporting legacy symbol names like `formatRaceTime` and `clampNum` where external modules depend on them).

#### Refactor 5: Server Model Directory Scanner & Track Payload Normalization
- **Before:** `server/modelPipeline.ts` (`findGlbs`) and `server/supabaseModels.ts` (`collectModelFiles`) implemented identical recursive `fs.readdir` walkers; `POST /api/tracks` and `PUT /api/tracks/:id` duplicated a 12-field request payload object.
- **After:** Both server model modules delegate to `collectFilesByExtensions` in `server/fsUtils.ts`, and both track mutation routes delegate to `parseCommunityTrackBody` in `server.ts`.

---

### 3.4 Unused Code & Dependency Cleanup
- **Removed unused npm devDependency:** `esbuild` removed from `package.json` (`devDependencies`) after confirming zero references in source, build config, or npm scripts.
- **Removed dead local helpers:** Eliminated redundant `toFloat32Attr`, `toFloat32Attribute` (local copy), `withParseTimeout` / `withEnvTimeout` inline bodies, `collectModelFiles`, `findGlbs` recursive body, local `clamp`/`lerp` copies, local `formatLapTime`, local `strengthColor` blocks, and unused Lucide icon imports (`AlertCircle`, `CheckCircle2`) across auth views.
- **Retained backward-compatible exports:** Kept thin delegates (`initCustomModelKtx2Support`, `initEnvKtx2Support`, `clampNum`, `formatRaceTime`, `validatePasswordStrength`) so external callers and existing tests experience zero breaking changes.

---

### 3.5 Files Created & Modified

**Created:**
- `src/game/threeUtils.ts`
- `src/shared/math.ts`
- `src/shared/format.ts`
- `src/components/auth/AuthFormParts.tsx`
- `server/fsUtils.ts`
- `src/shared/refactor.test.ts`
- `COMPLETE_APPLICATION_AUDIT.md`

**Modified:**
- `src/shared/validation.ts`
- `src/shared/chaseCamera.ts`
- `src/shared/hudSettings.ts`
- `src/shared/propColliders.ts`
- `src/lib/authApi.ts`
- `src/game/customModels.ts`
- `src/game/envAssets.ts`
- `src/game/carBuilder.ts`
- `src/game/RaceEngine.ts`
- `src/game/trackBuilder.ts`
- `src/trackBuilder/engine/glbFactory.ts`
- `src/trackBuilder/TrackBuilderStudio.tsx`
- `src/components/RaceHud.tsx`
- `src/components/SettingsModal.tsx`
- `src/components/MapSelectModal.tsx`
- `src/components/auth/LoginView.tsx`
- `src/components/auth/RegisterView.tsx`
- `src/components/auth/PasswordResetView.tsx`
- `src/App.tsx`
- `server/authRoutes.ts`
- `server/modelPipeline.ts`
- `server/supabaseModels.ts`
- `server.ts`
- `package.json`

---

### 3.6 Regression Tests Added
Added `src/shared/refactor.test.ts` (6 new test suites covering):
1. Client/server password validation parity (`PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`, `validatePasswordStrength`, `evaluatePasswordStrength`, including `>128`-char rejection).
2. Deterministic `clamp`, `clampFinite` (NaN/Infinity handling), and `lerp`.
3. `formatRaceTime`, `formatLapTime`, and `formatDurationMs` (zero, normal, rollover, negative, and `NaN` inputs).
4. `toFloat32Attribute` unpacking of normalized quantized `Uint8Array` attributes.
5. `disposeObject3D` deduplication of shared geometries/materials, texture disposal, and `sharedCustomGeo`/`sharedCustomMat` skip guards.
6. `withPromiseTimeout` resolution/rejection and `collectFilesByExtensions` nested case-insensitive directory filtering & missing-directory safety.

---

### 3.7 Performance Impact
- **Positive Memory & Startup Impact:** Consolidating 3 separate `DRACOLoader` + `KTX2Loader` pools into 1 shared pool in `src/game/threeUtils.ts` eliminates redundant WebAssembly worker allocations across car loading, environment loading, and Track Studio.
- **Zero Hot-Loop Overhead:** All physics, rendering, and frame-step loops (`RaceEngine.ts`, `physics.ts`, `WeatherController.ts`) remain allocation-free; `clamp`/`lerp` are trivially inlineable primitives and `disposeObject3D` only runs during scene teardown/memory release.
- **No Circular Dependencies or Client-Server Leakage:** `src/shared/*` contains zero server-only imports; `server/fsUtils.ts` stays strictly server-side; `src/game/threeUtils.ts` stays strictly browser/Three.js-side.

---

### 3.8 Intentional Duplication Retained (and Why)

1. **`src/game/trackBuilder.ts` vs. `src/trackBuilder/engine/trackBuilder.ts` (and `src/trackBuilder/utils/spline.ts` vs. `src/shared/trackMath.ts`)**
   - **Why retained:** The race-mode `trackBuilder.ts` builds high-performance merged/instanced biome scenes with LOD culling, weather bindings, and water pockets for 60 FPS racing, whereas the Track Builder Studio's `trackBuilder.ts` prioritizes instant interactive editing, live gizmo updates, and preview rebuilds on every spline drag. Merging them would couple editor responsiveness to race-engine complexity and risk regressions in both modes.
2. **Car vs. Environment Geometry Normalization (`normalizeCarGeometryForMerge` in `customModels.ts` vs. `normalizeGeometryForMerge` in `envAssets.ts`)**
   - **Why retained:** While both now share `toFloat32Attribute` from `threeUtils.ts`, car meshes intentionally run `repairCarGeometryNormalsAndWinding`, negative-determinant winding flips, and `uv1` preservation for metallic car clearcoat/AO, whereas environment meshes intentionally slice `drawRange` sub-ranges and strip `uv1` for instanced scenery batching.
3. **LoginView Custom Error Banner with Resend Verification Action**
   - **Why retained:** `LoginView.tsx` renders an interactive "Resend verification email" action button inside its error banner when `needsVerification` is true; keeping that interactive banner inline avoids over-abstracting `AuthBanner` with one-off slot props while reusing `AuthBanner` everywhere standard alerts appear.
4. **Raw `fetch()` for Binary Asset Streaming & Auth Bootstrap (`assetCache.ts`, `glbFactory.ts`, `AuthContext.tsx /api/auth/me`)**
   - **Why retained:** `assetCache.ts` and `glbFactory.ts` fetch external CDN/blob GLB streams using `ReadableStream` progress tracking where `apiFetch`'s same-origin cookie/CSRF wrapper does not apply; `AuthContext.tsx` bootstraps `/api/auth/me` with dedicated abort/hydration handling.
5. **Independent Test Harness Mocks (`server/auth.test.ts` vs. `server/audit.test.ts` JWT signers & Supabase mocks)**
   - **Why retained:** Each test file isolates distinct threat/audit scenarios (JWKS rotation, revocation, draft RLS, WebSocket origin enforcement) so modifying one suite's mock cannot silently alter coverage in another.
6. **Legacy Compatibility Exports (`clampNum`, `formatRaceTime` on `RaceHud.tsx`, `initCustomModelKtx2Support`, `initEnvKtx2Support`, `validatePasswordStrength` on `authRoutes.ts`)**
   - **Why retained:** Thin zero-cost re-exports/delegates preserve backward compatibility with all existing callers and test suites while pointing to a single underlying implementation.
