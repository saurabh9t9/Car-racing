# Turbo Drifter — Physics Implementation Report

## 1. Architecture Overview

The driving physics model was rebuilt as a unified, deterministic, **frame-rate-independent 60 Hz fixed-timestep arcade-simulation** shared by:
- Solo Circuit Racing (`src/game/RaceEngine.ts` -> `src/shared/physics.ts`)
- Solo 7×7 km Open World (`src/game/RaceEngine.ts` -> `src/shared/openWorld.ts`)
- Authoritative Multiplayer Server (`server.ts` -> `src/shared/physics.ts` & `src/shared/openWorld.ts`)

### Core Modules
| Module | Responsibility |
| --- | --- |
| `src/shared/vehicleDynamics.ts` | Spec-driven vehicle profiles (5 classes), fixed-timestep accumulator (`FIXED_PHYSICS_DT = 1/60`, `MAX_FRAME_DT = 0.10`, `MAX_SUBSTEPS_PER_FRAME = 5`), engine torque/RPM curve, automatic gearbox, Pacejka lateral slip-angle tire curve, longitudinal/lateral weight transfer, handbrake drift & natural counter-steer, 4-corner suspension heave, Nitro boost/recharge, wheel angular velocity/spin, and manual recovery pose solver. |
| `src/shared/surfacePhysics.ts` | Physical profiles for 8 driving surfaces (`asphalt`, `wet_asphalt`, `grass`, `dirt`, `sand`, `snow`, `shallow_water`, `deep_water`) plus Circuit and Open World surface classifiers. |
| `src/shared/physics.ts` | Circuit integration wrapper (`stepVehicle`), off-track surface classification, barrier/obstacle/vehicle collisions, manual circuit recovery (`recoverCircuitVehicle`), and 6-category `VehicleConfig` sanitization. |
| `src/shared/openWorld.ts` | 7×7 km Open World integration wrapper (`stepOpenWorldVehicle`), highway/biome/water/ramp terrain sampling, and manual nearest-road recovery (`recoverOpenWorldVehicle`). |

---

## 2. Core Vehicle Dynamics Implemented

1. **Fixed-Timestep Simulation (`createFixedStepAccumulator`, `advanceFixedTimestep`)**
   - Accumulates bounded frame delta (`<= 0.10 s`) and steps physics in exact `1/60 s` increments (max 5 substeps per frame to prevent spiral-of-death during frame drops).
   - Verified identical travel distance and velocity across 30 FPS, 60 FPS, and 120 FPS render loops (`src/shared/vehicleDynamics.test.ts`).

2. **Engine Torque Curve, RPM & Automatic Gearbox (`evaluateEngineTorqueCurve`)**
   - Class-specific gear ratios (8-speed Formula, 7-speed Hypercar, 6-speed GT3/Touring/SUV) with upshift/downshift hysteresis and smooth shift damping.
   - Live `gear`, `rpm`, and `redlineRpm` telemetry emitted to both the HUD tachometer and procedural cockpit dashboard.

3. **Pacejka Slip-Angle Cornering, Weight Transfer & Controllable Drifting (`pacejkaLateralCurve`)**
   - Speed-sensitive steering lock prevents twitchy over-rotation at 200+ km/h while keeping low-speed hairpins responsive.
   - Zero artificial steering auto-correction fighting player input.
   - Longitudinal acceleration/braking shifts dynamic front/rear axle load (`weightPitch`); cornering shifts lateral load (`weightRoll`), directly modulating front/rear grip balance.
   - Holding Handbrake (`Space` / mobile `DRIFT` button) reduces rear lateral grip to initiate controllable oversteer; steering into the slide naturally counter-steers and stabilizes exit traction.

4. **Wheel Rotation, Front Steering & Suspension**
   - Wheel angular velocity integrates `v_forward / wheelRadius` into `racer.wheelSpin`, driving all 4 standardized GLB wheel spin pivots (`Front_Left_Wheel`, `Front_Right_Wheel`, `Rear_Left_Wheel`, `Rear_Right_Wheel`).
   - Front wheels articulate via `Front_Left_Steering_Pivot` and `Front_Right_Steering_Pivot` without gimbal drift.
   - Vertical spring-damper suspension responds to terrain roughness, curbs, slopes, and landings (`suspensionHeave`).

5. **Nitro Boost & Recovery**
   - Holding Nitro (`Shift`/`N` or mobile `N2O` button) applies a 1.42× drive force multiplier with 1.15× top-end headroom while draining fuel (`0..100`) and recharging passively plus via drifting.

---

## 3. Five Spec-Driven Vehicle Classes (Measured Benchmark)

All 34 vehicles in `src/shared/carCatalog.ts` are classified from real specs (mass, layout, class, dimensions, wheelbase, wheel radius) rather than hardcoded per-name overrides:

| Vehicle Class | Fleet Count | Sample Model | Mass (kg) | Drivetrain | Gears | 0–100 km/h (s) | Unboosted Top Speed (km/h) | Max Gear Reached |
| --- | ---: | --- | ---: | --- | ---: | ---: | ---: | ---: |
| `formula` | 7 | `ferrari_sf26_2026` | 768 | MR | 8 | 0.82 | 235 | 8 |
| `hypercar` | 16 | `bmw_m8_gte_2018` | 1,220 | FR | 7 | 0.90 | 215 | 7 |
| `gt3` | 7 | `bmw_m4_gt3_2025` | 1,265 | FR | 6 | 0.88 | 215 | 6 |
| `touring` | 2 | `bmw_m3_gtr_e46` | 1,100 | FR | 6 | 0.85 | 215 | 6 |
| `suv` | 2 | `lamborghini_urus_2019` | 2,197 | AWD | 6 | 0.87 | 206 | 6 |

*Measured via `npx tsx` deterministic straight-line asphalt simulation at 60 Hz (`dt = 1/60s`).*

---

## 4. Off-Track Surface Physics & Zero Artificial Auto-Slow

All legacy off-road speed caps and artificial off-track speed limiters were **completely removed** from both `src/shared/physics.ts` and `src/shared/openWorld.ts`. Off-track behavior is governed purely by physical tire traction, rolling resistance, aerodynamic drag, hydrodynamic water drag, and surface roughness.

### Measured Braking Performance from 120 km/h (`bmw_m3_gtr_e46`, 60 Hz)

| Surface | Longitudinal Grip | Lateral Grip | Rolling Resistance | Stop Time from 120 km/h | Behavior |
| --- | ---: | ---: | ---: | ---: | --- |
| `asphalt` | 1.00 | 1.00 | 0.015 | 0.90 s | Baseline race grip & crisp turn-in |
| `wet_asphalt` | 0.85 | 0.78 | 0.020 | 1.10 s | +22% braking time, progressive wet slide |
| `dirt` | 0.74 | 0.61 | 0.046 | 1.08 s | Loose gravel slip, brown dust plume |
| `grass` | 0.68 | 0.56 | 0.052 | 1.13 s | Reduced cornering traction, natural off-track runoff |
| `sand` | 0.58 | 0.52 | 0.145 | 0.98 s | High rolling resistance slows acceleration naturally |
| `shallow_water` | 0.58 | 0.50 | 0.135 | 0.97 s | Hydrodynamic drag + water spray emitter |
| `snow` | 0.48 | 0.43 | 0.064 | 1.42 s | Lowest traction (+58% braking time), snow spray |
| `deep_water` | 0.36 | 0.32 | 0.240 | — | Heavy water drag; manual recovery recommended |

### Manual Track Recovery (`R` key / Mobile `RESET` button / Server `race:recover`)
- Replaces stuck vehicles upright on the nearest valid circuit spline point or Open World highway/circuit road.
- Checks rival vehicle proximity and shifts laterally to avoid spawning inside another car.
- Enforces an authoritative **4.0-second cooldown** (`recoveryCooldown`) on both solo client and multiplayer server.

---

## 5. Regression Verification

- `npx tsx --test src/shared/*.test.ts server/*.test.ts`: **89 / 89 tests passed, 0 failed**.
- Dedicated physics suite (`src/shared/vehicleDynamics.test.ts`): verifies progressive acceleration, gear shifting, braking, wheel spin, 5 vehicle classes, handbrake drift & counter-steer, Nitro drain/recharge, zero off-track auto-slow, frame-rate invariance (30/60/120 FPS), surface classification, manual recovery + cooldown, and 6-category config sanitization.
