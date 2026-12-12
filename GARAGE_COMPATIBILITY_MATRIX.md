# GARAGE CUSTOMIZATION COMPATIBILITY MATRIX (ALL 34 VEHICLES)

Generated: 2026-12-12T11:13:29.036Z
Source of Truth: `src/shared/vehicleMetadata.ts` (auto-generated from verified GLB rigging)

Every Garage customization option is strictly capability-gated per vehicle to guarantee zero mesh clipping, zero broken materials, and accurate wheel/spoiler/body-kit placement across all 34 vehicles.

## Capability Summary Across Fleet

- **Paint & Colors (Primary, Secondary, Accent, 6 Finishes)**: 34/34
- **Wheels (8 Rim Styles, Rim Color, Brake Calipers, 5 Tire Styles)**: 34/34 (all 34 wheel-rigged with rotating overlays)
- **Spoilers (Rear Wings / Stock Spoiler Toggle)**: 27/34 aftermarket wings (7 Formula open-wheel cars preserve fixed authentic aero)
- **Body Kits (Splitters, Side Skirts, Canards, Diffusers)**: 27/34
- **Decals & Liveries (6 Patterns + Color + Race Number)**: 34/34
- **Lighting (Headlight Color, Taillight Tint, Underglow)**: 34/34
- **Cockpit Camera Style**: 7 Formula Open-Cockpit + Halo, 27 Closed GT/Touring/SUV Cabin

## Per-Vehicle Customization Matrix

| Model ID | Vehicle Name | Class | Paint | Wheels & Tires | Spoilers | Body Kits | Decals | Lighting | Cockpit Rig |
| --- | --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| `bmw_m4_gt3_2025` | BMW M4 GT3 Evo | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `bmw_m3_gtr_e46` | BMW M3 GTR E46 | Touring | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `ferrari_sf26_2026` | Ferrari SF-26 | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `redbull_rb16b_2021` | Red Bull RB16B | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `mclaren_mcl40_2026` | McLaren MCL40 | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `mercedes_w17_2026` | Mercedes-AMG W17 | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `redbull_rb22_2026` | Red Bull RB22 | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `mclaren_650s_gt3_2015` | McLaren 650S GT3 | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `audi_r8_lms_2020` | Audi R8 LMS Evo | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `bmw_m8_gte_2018` | BMW M8 GTE | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `mclaren_f1_longtail` | McLaren F1 GTR Longtail | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `jaguar_xj220_1993` | Jaguar XJ220 GT1 | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `audi_r8c_1999` | Audi R8C LMGTP | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `panoz_gtr1_1997` | Panoz Esperante GTR-1 | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `cadillac_ctsv_2004` | Cadillac CTS-V Race Car | Touring | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `mclaren_w1_2025` | McLaren W1 | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `koenigsegg_jesko_attack_2023` | Koenigsegg Jesko Attack | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `pagani_huayra_r_2025` | Pagani Huayra R | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `pagani_imola_2021` | Pagani Imola | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `mclaren_p1_gtr_2015` | McLaren P1 GTR | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `lamborghini_veneno_2013` | Lamborghini Veneno | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `pagani_zonda_revolucion_2013` | Pagani Zonda Revolucion | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `koenigsegg_agera_2011` | Koenigsegg Agera | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `koenigsegg_ccxr_2007` | Koenigsegg CCXR | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `lamborghini_centenario_roadster` | Lamborghini Centenario Roadster | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `koenigsegg_gemera` | Koenigsegg Gemera | GT1 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `mclaren_765lt_2022` | McLaren 765LT | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `mclaren_p1_2014` | McLaren P1 | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `lamborghini_aventador` | Lamborghini Aventador | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `lamborghini_huracan` | Lamborghini Huracan | GT3 | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `mclaren_mp421_2006` | McLaren MP4-21 | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `mclaren_mp45_1989` | McLaren MP4/5 Honda | Formula | Yes | Yes | Locked | Locked | Yes | Yes | formula_open |
| `lamborghini_urus_2019` | Lamborghini Urus | Touring | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
| `police_interceptor` | Highway Patrol Cruiser | Touring | Yes | Yes | Yes | Yes | Yes | Yes | closed_cabin |
