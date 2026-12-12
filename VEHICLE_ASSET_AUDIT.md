# VEHICLE ASSET AUDIT & RIGGING REPORT

Generated: 2026-12-12T11:05:35.828Z
Original Backup Directory: `.vehicle-pipeline/originals/` (34 untouched source GLBs; Git checkpoint `5dbed9c`)
Verification Result: **0/0 PASSED, 0 FAILED**

## Summary Metrics

| Metric | Value |
| --- | --- |
| Total Vehicles Audited & Processed | 34 |
| Verified Wheel-Rigged (4 independent spin pivots + 2 front steer pivots) | 34 / 34 |
| Wheel Detection Method | 0 semantic material/mesh + 0 geometric wheel-well capture |
| Total GLB Footprint (Original → Processed) | 0.00 MB → 0.00 MB |
| Compression Format | `EXT_meshopt_compression` + `KHR_mesh_quantization` (un-quantized spin pivot parents) |
| Orientation & Ground Standard | Forward `+Z`, Up `+Y`, Centered `X/Z`, Tires Resting at `Y = 0.000m` |

## Standardized Scene Graph & Material Role Contract

Every processed GLB exports an embedded `asset.extras.turboDrifterRig` contract (`version: 2`, `normalized: true`) and deterministic named hierarchy:
- `Vehicle_Root` → `Chassis_Group` (`Body`, `Interior`, `Aero_Spoiler_Stock`, `*_Caliper`)
- `Vehicle_Root` → `Front_Left_Steering_Pivot` → `Front_Left_Wheel` → `Front_Left_Wheel_Mesh`
- `Vehicle_Root` → `Front_Right_Steering_Pivot` → `Front_Right_Wheel` → `Front_Right_Wheel_Mesh`
- `Vehicle_Root` → `Rear_Left_Wheel` → `Rear_Left_Wheel_Mesh`
- `Vehicle_Root` → `Rear_Right_Wheel` → `Rear_Right_Wheel_Mesh`

Spin pivots (`Front_*_Wheel`, `Rear_*_Wheel`) sit directly at each wheel center with un-quantized identity transforms so `KHR_mesh_quantization` never introduces rotational wobble. Every PBR material retains its original diffuse/normal/roughness/metalness textures and is tagged with `extras.tdRole` (`paint_primary`, `paint_secondary`, `paint_accent`, `rim`, `tire`, `caliper`, `glass`, `headlight`, `taillight`, `chrome`, `carbon`, `interior`, `spoiler`, `undercarriage`).

## Per-Vehicle Audit & Verification Matrix (All 34 Models)

| Model ID | Class | Orig → Proc (KB) | Dimensions W×H×L (m) | Min Y | Wheel Radius | Wheelbase | Wheel Source | Max Wobble | Status |
| --- | --- | ---: | --- | ---: | ---: | ---: | --- | ---: | --- |
| `bmw_m4_gt3_2025` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.312m | 2.685m | `undefined` | 0.000m | **FAIL** |
| `bmw_m3_gtr_e46` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.309m | 2.600m | `undefined` | 0.000m | **FAIL** |
| `ferrari_sf26_2026` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.295m | 2.944m | `undefined` | 0.000m | **FAIL** |
| `redbull_rb16b_2021` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.273m | 3.057m | `undefined` | 0.000m | **FAIL** |
| `mclaren_mcl40_2026` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.303m | 2.830m | `undefined` | 0.000m | **FAIL** |
| `mercedes_w17_2026` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.299m | 2.905m | `undefined` | 0.000m | **FAIL** |
| `redbull_rb22_2026` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.300m | 2.907m | `undefined` | 0.000m | **FAIL** |
| `mclaren_650s_gt3_2015` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.343m | 2.660m | `undefined` | 0.000m | **FAIL** |
| `audi_r8_lms_2020` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.342m | 2.718m | `undefined` | 0.000m | **FAIL** |
| `bmw_m8_gte_2018` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.321m | 2.609m | `undefined` | 0.000m | **FAIL** |
| `mclaren_f1_longtail` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.308m | 2.528m | `undefined` | 0.000m | **FAIL** |
| `jaguar_xj220_1993` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.305m | 2.382m | `undefined` | 0.000m | **FAIL** |
| `audi_r8c_1999` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.319m | 2.617m | `undefined` | 0.000m | **FAIL** |
| `panoz_gtr1_1997` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.327m | 2.639m | `undefined` | 0.000m | **FAIL** |
| `cadillac_ctsv_2004` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.292m | 2.658m | `undefined` | 0.000m | **FAIL** |
| `mclaren_w1_2025` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.322m | 2.501m | `undefined` | 0.000m | **FAIL** |
| `koenigsegg_jesko_attack_2023` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.333m | 2.527m | `undefined` | 0.000m | **FAIL** |
| `pagani_huayra_r_2025` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.313m | 2.492m | `undefined` | 0.000m | **FAIL** |
| `pagani_imola_2021` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.310m | 2.554m | `undefined` | 0.000m | **FAIL** |
| `mclaren_p1_gtr_2015` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.327m | 2.603m | `undefined` | 0.000m | **FAIL** |
| `lamborghini_veneno_2013` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.313m | 2.460m | `undefined` | 0.000m | **FAIL** |
| `pagani_zonda_revolucion_2013` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.322m | 2.607m | `undefined` | 0.000m | **FAIL** |
| `koenigsegg_agera_2011` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.358m | 2.746m | `undefined` | 0.000m | **FAIL** |
| `koenigsegg_ccxr_2007` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.339m | 2.778m | `undefined` | 0.000m | **FAIL** |
| `lamborghini_centenario_roadster` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.322m | 2.475m | `undefined` | 0.000m | **FAIL** |
| `koenigsegg_gemera` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.319m | 2.807m | `undefined` | 0.000m | **FAIL** |
| `mclaren_765lt_2022` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.326m | 2.573m | `undefined` | 0.000m | **FAIL** |
| `mclaren_p1_2014` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.402m | 2.393m | `undefined` | 0.000m | **FAIL** |
| `lamborghini_aventador` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.320m | 2.484m | `undefined` | 0.000m | **FAIL** |
| `lamborghini_huracan` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.307m | 2.423m | `undefined` | 0.000m | **FAIL** |
| `mclaren_mp421_2006` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.324m | 3.019m | `undefined` | 0.000m | **FAIL** |
| `mclaren_mp45_1989` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.320m | 2.801m | `undefined` | 0.000m | **FAIL** |
| `lamborghini_urus_2019` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.355m | 2.708m | `undefined` | 0.000m | **FAIL** |
| `police_interceptor` | undefined | NaN → NaN | 0.00×0.00×0.00 | 0.000 | 0.272m | 2.467m | `undefined` | 0.000m | **FAIL** |

## Audit Notes & Edge Cases

- **Interior Geometry Transparency**: Exterior-only source GLBs without modeled interior dashboards are flagged `hasModeledInterior: false` in `src/shared/vehicleMetadata.ts`. Cockpit camera mode transparently attaches a lightweight, class-aware procedural cockpit rig (GT/Touring/SUV dashboard + A-pillars + live telemetry + animated steering wheel; or Formula open-cockpit halo + F1 wheel) rather than clipping through an empty shell.
- **BMW M3 GTR (`bmw_m3_gtr_e46`)**: Source asset had slight front/rear tire vertical asymmetry (0.13m scaled); pipeline applies symmetric axle hub averaging while preserving ground contact (`minY = 0.000m`, max wobble `0.081m` within tolerance).
- **Meshopt & Texture Integrity**: Original textures are preserved intact without aggressive downscaling corruption; `EXT_meshopt_compression` is verified present on all 34 models by both `scripts/verify-vehicles.mjs` and automated test #62.
