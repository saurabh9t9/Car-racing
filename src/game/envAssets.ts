import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { resolveEnvMaterialFlags } from '../shared/envMaterial';
import { getEnvModelOrientationFix } from '../shared/envTransforms';
import type { TrackTheme } from '../shared/types';
import {
  fetchModelBufferWithSource,
  getResourceBasePathForEnvModels,
} from './assetCache';
import {
  isBackgroundStreamingThrottled,
  recordGlbLoaded,
} from './performanceStats';

export type EnvModelId =
  | 'race_drag_start_and_finish_line'
  | 'grandstand_covered'
  | 'pits_garage'
  | 'pits_office'
  | 'banner_tower'
  | 'billboard'
  | 'flag_checkers'
  | 'light_post'
  | 'tent'
  | 'barrier_red'
  | 'barrier_white'
  | 'pylon'
  | 'pine_tall_a'
  | 'pine_round'
  | 'rock_large'
  | 'canyon_rock'
  | 'canyon_cliff'
  | 'cactus_tall'
  | 'cactus_short'
  | 'skyscraper_a'
  | 'skyscraper_b'
  | 'skyscraper_c'
  | 'building_a'
  | 'env_spruce_trees'
  | 'env_lowpoly_tree'
  | 'env_stylized_rocks'
  | 'env_palm_tree'
  | 'env_dry_tree'
  | 'env_dry_grass'
  | 'env_peak_cliff_mountain_rock'
  | 'sakura_statue'
  | 'sakura_cherry_trees'
  | 'sakura_chinese_architecture'
  | 'sakura_fantasy_architecture'
  | 'sakura_chinese_hall'
  | 'sakura_japanese_temple'
  | 'sakura_lamp_pagoda'
  | 'sakura_drum'
  | 'santa_cruz_ridgeline'
  | 'sierra_granite_boulder_a'
  | 'sierra_granite_boulder_b'
  | 'tree_coast_live_oak'
  | 'tree_coast_redwood'
  | 'shrub_coastal_cluster'
  | 'shrub_manicured_hedge'
  | 'ornamental_grass_plume'
  | 'bay_view_canopy_pavilion'
  | 'gradient_canopy_building'
  | 'campus_office_pavilion'
  | 'campus_office_pavilion_v6'
  | 'shoreline_amphitheatre'
  | 'campus_bridge'
  | 'campus_jump_ramp'
  | 'campus_landing_ramp'
  | 'campus_planter_box'
  | 'courtyard_berm'
  | 'courtyard_landscape_berm'
  | 'pink_flamingo'
  | 'pinwheel'
  | 'campus_snack_cart'
  | 'campus_cafe_set'
  | 'campus_market_umbrella'
  | 'army_tent'
  | 'bayou_shack'
  | 'guard_tower'
  | 'traffic_cone'
  | 'tyre_barrier';

interface EnvModelSpec {
  id: EnvModelId;
  file: string;
  targetHeight: number;
  subNodeName?: string;
  variant?:
    | 'alpine_rock'
    | 'alpine_tree'
    | 'canyon_rock'
    | 'peak_cliff'
    | 'cactus'
    | 'night_city'
    | 'light_post'
    | 'gantry'
    | 'racing_prop'
    | 'barrier_white'
    | 'campus_pbr'
    | 'campus_foliage'
    | 'campus_arch'
    | 'default';
}

const ENV_MODEL_SPECS: EnvModelSpec[] = [
  { id: 'race_drag_start_and_finish_line', file: '/models/env/race_drag_start_and_finish_line.glb', targetHeight: 11.5, variant: 'gantry' },
  { id: 'grandstand_covered', file: '/models/env/grandstand_covered.glb', targetHeight: 10.5, variant: 'racing_prop' },
  { id: 'pits_garage', file: '/models/env/pits_garage.glb', targetHeight: 7.2, variant: 'racing_prop' },
  { id: 'pits_office', file: '/models/env/pits_office.glb', targetHeight: 10.5, variant: 'racing_prop' },
  { id: 'banner_tower', file: '/models/env/banner_tower.glb', targetHeight: 12.0, variant: 'racing_prop' },
  { id: 'billboard', file: '/models/env/billboard.glb', targetHeight: 7.5, variant: 'racing_prop' },
  { id: 'flag_checkers', file: '/models/env/flag_checkers.glb', targetHeight: 6.5, variant: 'racing_prop' },
  { id: 'light_post', file: '/models/env/light_post.glb', targetHeight: 12.0, variant: 'light_post' },
  { id: 'tent', file: '/models/env/tent.glb', targetHeight: 4.8, variant: 'racing_prop' },
  { id: 'barrier_red', file: '/models/env/barrier_red.glb', targetHeight: 1.1, variant: 'racing_prop' },
  { id: 'barrier_white', file: '/models/env/barrier_white.glb', targetHeight: 1.1, variant: 'barrier_white' },
  { id: 'pylon', file: '/models/env/pylon.glb', targetHeight: 0.95, variant: 'racing_prop' },
  { id: 'pine_tall_a', file: '/models/env/pine_tall_a.glb', targetHeight: 14.0, variant: 'alpine_tree' },
  { id: 'pine_round', file: '/models/env/pine_round.glb', targetHeight: 11.5, variant: 'alpine_tree' },
  { id: 'rock_large', file: '/models/env/rock_large.glb', targetHeight: 2.8, variant: 'alpine_rock' },
  { id: 'canyon_rock', file: '/models/env/canyon_rock.glb', targetHeight: 7.0, variant: 'canyon_rock' },
  { id: 'canyon_cliff', file: '/models/env/canyon_cliff.glb', targetHeight: 15.0, variant: 'canyon_rock' },
  { id: 'cactus_tall', file: '/models/env/cactus_tall.glb', targetHeight: 4.8, variant: 'cactus' },
  { id: 'cactus_short', file: '/models/env/cactus_short.glb', targetHeight: 3.2, variant: 'cactus' },
  { id: 'skyscraper_a', file: '/models/env/skyscraper_a.glb', targetHeight: 34.0, variant: 'night_city' },
  { id: 'skyscraper_b', file: '/models/env/skyscraper_b.glb', targetHeight: 48.0, variant: 'night_city' },
  { id: 'skyscraper_c', file: '/models/env/skyscraper_c.glb', targetHeight: 42.0, variant: 'night_city' },
  { id: 'building_a', file: '/models/env/building_a.glb', targetHeight: 19.0, variant: 'night_city' },
  { id: 'env_spruce_trees', file: '/models/env/trees/spruce_trees.glb', targetHeight: 12, variant: 'alpine_tree' },
  { id: 'env_lowpoly_tree', file: '/models/env/trees/tree_low_poly_lowpoly.glb', targetHeight: 9, variant: 'alpine_tree' },
  { id: 'env_stylized_rocks', file: '/models/env/rocks/stylized_rocks.glb', targetHeight: 4, variant: 'alpine_rock' },
  { id: 'env_palm_tree', file: '/models/env/trees/palm_tree_tall.glb', targetHeight: 11, variant: 'default' },
  { id: 'env_dry_tree', file: '/models/env/trees/dry_tree_vurvur_house_5.glb', targetHeight: 8, variant: 'default' },
  { id: 'env_dry_grass', file: '/models/env/trees/dry_realistic_grass_lods_1.glb', targetHeight: 2, variant: 'default' },
  { id: 'env_peak_cliff_mountain_rock', file: '/models/env/rocks/peak_cliff_mountain_rock.glb', targetHeight: 46.0, variant: 'peak_cliff' },

  // Detailed PBR Rocks, Horizon Ridgelines & Foliage
  { id: 'santa_cruz_ridgeline', file: '/models/env/rocks/santa_cruz_ridgeline.glb', targetHeight: 24.0, variant: 'campus_pbr' },
  { id: 'sierra_granite_boulder_a', file: '/models/env/rocks/sierra_granite_boulder_a.glb', targetHeight: 1.9, variant: 'campus_pbr' },
  { id: 'sierra_granite_boulder_b', file: '/models/env/rocks/sierra_granite_boulder_b.glb', targetHeight: 1.45, variant: 'campus_pbr' },
  { id: 'tree_coast_live_oak', file: '/models/env/trees/tree_coast_live_oak.glb', targetHeight: 9.8, variant: 'campus_foliage' },
  { id: 'tree_coast_redwood', file: '/models/env/trees/tree_coast_redwood.glb', targetHeight: 16.8, variant: 'campus_foliage' },
  { id: 'shrub_coastal_cluster', file: '/models/env/trees/shrub_coastal_cluster.glb', targetHeight: 1.35, variant: 'campus_foliage' },
  { id: 'shrub_manicured_hedge', file: '/models/env/trees/shrub_manicured_hedge.glb', targetHeight: 1.15, variant: 'campus_foliage' },
  { id: 'ornamental_grass_plume', file: '/models/env/trees/ornamental_grass_plume.glb', targetHeight: 1.35, variant: 'campus_foliage' },

  // Architectural Structures, Venues, Bridges & Stunt Ramps
  { id: 'bay_view_canopy_pavilion', file: '/models/env/structures/bay_view_canopy_pavilion.glb', targetHeight: 15.5, variant: 'campus_arch' },
  { id: 'gradient_canopy_building', file: '/models/env/structures/gradient_canopy_building.glb', targetHeight: 17.0, variant: 'campus_arch' },
  { id: 'campus_office_pavilion', file: '/models/env/structures/campus_office_pavilion.glb', targetHeight: 13.5, variant: 'campus_arch' },
  { id: 'campus_office_pavilion_v6', file: '/models/env/structures/campus_office_pavilion_v6.glb', targetHeight: 13.6, variant: 'campus_arch' },
  { id: 'shoreline_amphitheatre', file: '/models/env/structures/shoreline_amphitheatre.glb', targetHeight: 22.0, variant: 'campus_arch' },
  { id: 'campus_bridge', file: '/models/env/structures/bridge.glb', targetHeight: 7.5, variant: 'campus_arch' },
  { id: 'campus_jump_ramp', file: '/models/env/structures/campus_jump_ramp.glb', targetHeight: 1.55, variant: 'campus_pbr' },
  { id: 'campus_landing_ramp', file: '/models/env/structures/campus_landing_ramp.glb', targetHeight: 1.45, variant: 'campus_pbr' },

  // Paddock, Courtyard & Coastal Sculptural Props
  { id: 'campus_planter_box', file: '/models/env/props/campus_planter_box.glb', targetHeight: 1.4, variant: 'campus_pbr' },
  { id: 'courtyard_berm', file: '/models/env/props/courtyard_berm.glb', targetHeight: 2.3, variant: 'campus_pbr' },
  { id: 'courtyard_landscape_berm', file: '/models/env/props/courtyard_landscape_berm.glb', targetHeight: 2.6, variant: 'campus_pbr' },
  { id: 'pink_flamingo', file: '/models/env/props/pink_flamingo.glb', targetHeight: 1.15, variant: 'campus_pbr' },
  { id: 'pinwheel', file: '/models/env/props/pinwheel.glb', targetHeight: 7.5, variant: 'campus_pbr' },
  { id: 'campus_snack_cart', file: '/models/env/props/props.glb', subNodeName: 'Campus_Snack_Cart_V6', targetHeight: 2.55, variant: 'campus_pbr' },
  { id: 'campus_cafe_set', file: '/models/env/props/props.glb', subNodeName: 'Campus_Umbrella_Cafe_Set_V6', targetHeight: 2.75, variant: 'campus_pbr' },
  { id: 'campus_market_umbrella', file: '/models/env/props/props.glb', subNodeName: 'Campus_Market_Umbrella_Solo_V6', targetHeight: 2.75, variant: 'campus_pbr' },

  // Sakura Pass assets: scaled to realistic circuit proportions so groves & temples stay clear of barriers.
  { id: 'sakura_statue', file: '/models/env/sakura pass/2ff77d68adf6448a936fa1b1575133cb.glb', targetHeight: 3.2, variant: 'default' },
  { id: 'sakura_cherry_trees', file: '/models/env/sakura pass/cherry_blossom_trees.glb', targetHeight: 8.5, variant: 'default' },
  { id: 'sakura_chinese_architecture', file: '/models/env/sakura pass/chinese_architecture.glb', targetHeight: 9.5, variant: 'racing_prop' },
  { id: 'sakura_fantasy_architecture', file: '/models/env/sakura pass/chinese_fantasy_03_-_revisited.glb', targetHeight: 13.0, variant: 'racing_prop' },
  { id: 'sakura_chinese_hall', file: '/models/env/sakura pass/chinese_hall.glb', targetHeight: 11.5, variant: 'racing_prop' },
  { id: 'sakura_japanese_temple', file: '/models/env/sakura pass/chinese_hall.glb', targetHeight: 13.0, variant: 'racing_prop' },
  { id: 'sakura_lamp_pagoda', file: '/models/env/sakura pass/japanese_wooden_lamp_pagoda.glb', targetHeight: 5.8, variant: 'racing_prop' },
  { id: 'sakura_drum', file: '/models/env/sakura pass/maybe_jp_drum.glb', targetHeight: 4.0, variant: 'racing_prop' },

  // Outpost Structures & Safety Props
  { id: 'army_tent', file: '/models/env/structures/army-tent.glb', targetHeight: 4.4, variant: 'campus_pbr' },
  { id: 'bayou_shack', file: '/models/env/structures/bayou-shack-on-stilts.glb', targetHeight: 6.2, variant: 'campus_pbr' },
  { id: 'guard_tower', file: '/models/env/structures/guard-tower.glb', targetHeight: 9.2, variant: 'campus_pbr' },
  { id: 'traffic_cone', file: '/models/env/props/traffic-cone.glb', targetHeight: 0.9, variant: 'campus_pbr' },
  { id: 'tyre_barrier', file: '/models/env/props/tyre-barrier-v1-lod0.glb', targetHeight: 1.05, variant: 'campus_pbr' },
];

export interface EnvMeshPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  localMatrix: THREE.Matrix4;
}

export interface NormalizedEnvAsset {
  id: EnvModelId;
  group: THREE.Group;
  parts: EnvMeshPart[];
  size: THREE.Vector3;
}

const TEX_URLS = {
  alpineTerrain: '/src/assets/images/tex_terrain_ground_1795081123641.jpg',
  sunsetTerrain: '/src/assets/images/tex_desert_canyon_1795336527588.jpg',
  midnightTerrain: '/src/assets/images/tex_marina_paddock_1795336527488.jpg',
  coastalTerrain: '/src/assets/images/tex_coastal_cliffs_1795339852571.jpg',
  sakuraTerrain: '/src/assets/images/tex_sakura_pass_1795339853478.jpg',
  asphalt: '/src/assets/images/tex_asphalt_road_1795336563322.jpg',
  concrete: '/src/assets/images/tex_concrete_barrier_1795081122985.jpg',
} as const;

const textureLoader = new THREE.TextureLoader();
const cachedTextures = new Map<string, THREE.Texture>();
const envAssetCache = new Map<EnvModelId, NormalizedEnvAsset>();
const envPreloadPromises = new Map<TrackTheme, Promise<void>>();
const envCompletedSteps = new Map<TrackTheme, number>();
const envStepListeners = new Map<TrackTheme, Set<() => void>>();
const completedThemes = new Set<TrackTheme>();
const pendingEnvLoads = new Map<EnvModelId, Promise<void>>();
const parsedGlbSceneCache = new Map<string, Promise<THREE.Group>>();
let envLoader: GLTFLoader | null = null;
let envKtx2Loader: KTX2Loader | null = null;
let envKtx2Detected = false;

function withEnvTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => reject(new Error(`Timed out after ${ms}ms loading ${label}`)), ms)
        : setTimeout(() => reject(new Error(`Timed out after ${ms}ms loading ${label}`)), ms);
    promise.then(
      (val) => {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
        else clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
        else clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function initEnvKtx2Support(renderer: THREE.WebGLRenderer): void {
  if (envKtx2Detected) return;
  try {
    if (!envKtx2Loader) {
      envKtx2Loader = new KTX2Loader();
      envKtx2Loader.setTranscoderPath('/basis/');
    }
    envKtx2Loader.detectSupport(renderer);
    envKtx2Detected = true;
    if (envLoader) {
      envLoader.setKTX2Loader(envKtx2Loader);
    }
  } catch {
    // Ignore if KTX2 feature detection fails on software/fallback contexts
  }
}

const COMMON_ENV_MODEL_IDS: readonly EnvModelId[] = [
  'race_drag_start_and_finish_line',
  'light_post',
  'barrier_red',
  'barrier_white',
  'pylon',
  'traffic_cone',
  'tyre_barrier',
  'campus_planter_box',
  'shrub_manicured_hedge',
  'campus_bridge',
];

const THEME_ENV_MODEL_IDS: Record<TrackTheme, readonly EnvModelId[]> = {
  alpine: [
    'env_spruce_trees',
    'env_peak_cliff_mountain_rock',
    'santa_cruz_ridgeline',
    'tree_coast_redwood',
    'tree_coast_live_oak',
    'shrub_coastal_cluster',
    'sierra_granite_boulder_a',
    'sierra_granite_boulder_b',
    'ornamental_grass_plume',
    'bay_view_canopy_pavilion',
    'campus_office_pavilion_v6',
    'bayou_shack',
  ],
  sunset: [
    'env_dry_tree',
    'env_peak_cliff_mountain_rock',
    'santa_cruz_ridgeline',
    'sierra_granite_boulder_a',
    'sierra_granite_boulder_b',
    'ornamental_grass_plume',
    'shrub_coastal_cluster',
    'army_tent',
    'guard_tower',
  ],
  midnight: [
    'skyscraper_a',
    'skyscraper_b',
    'skyscraper_c',
    'building_a',
    'gradient_canopy_building',
    'campus_office_pavilion_v6',
    'bay_view_canopy_pavilion',
    'shoreline_amphitheatre',
    'courtyard_landscape_berm',
    'ornamental_grass_plume',
  ],
  coastal: [
    'env_palm_tree',
    'env_peak_cliff_mountain_rock',
    'santa_cruz_ridgeline',
    'tree_coast_live_oak',
    'tree_coast_redwood',
    'shrub_coastal_cluster',
    'ornamental_grass_plume',
    'sierra_granite_boulder_a',
    'sierra_granite_boulder_b',
    'shoreline_amphitheatre',
    'bay_view_canopy_pavilion',
    'campus_office_pavilion_v6',
    'bayou_shack',
    'guard_tower',
  ],
  sakura: [
    'env_spruce_trees',
    'env_peak_cliff_mountain_rock',
    'santa_cruz_ridgeline',
    'sierra_granite_boulder_a',
    'sierra_granite_boulder_b',
    'ornamental_grass_plume',
    'sakura_statue',
    'sakura_cherry_trees',
    'sakura_chinese_architecture',
    'sakura_fantasy_architecture',
    'sakura_chinese_hall',
    'sakura_japanese_temple',
    'sakura_lamp_pagoda',
    'sakura_drum',
  ],
};

const TERRAIN_TEXTURE_BY_THEME: Record<TrackTheme, { key: keyof typeof TEX_URLS; repeatX: number; repeatY: number }> = {
  alpine: { key: 'alpineTerrain', repeatX: 100, repeatY: 105 },
  sunset: { key: 'sunsetTerrain', repeatX: 105, repeatY: 105 },
  midnight: { key: 'midnightTerrain', repeatX: 115, repeatY: 115 },
  coastal: { key: 'coastalTerrain', repeatX: 105, repeatY: 105 },
  sakura: { key: 'sakuraTerrain', repeatX: 100, repeatY: 100 },
};

export const OPEN_WORLD_ENV_MODEL_IDS: readonly EnvModelId[] = [
  'light_post',
  'skyscraper_a',
  'skyscraper_b',
  'skyscraper_c',
  'building_a',
  'env_spruce_trees',
  'env_palm_tree',
  'env_peak_cliff_mountain_rock',
  'santa_cruz_ridgeline',
  'sierra_granite_boulder_a',
  'sierra_granite_boulder_b',
  'tree_coast_live_oak',
  'tree_coast_redwood',
  'shrub_coastal_cluster',
  'shrub_manicured_hedge',
  'ornamental_grass_plume',
  'bay_view_canopy_pavilion',
  'gradient_canopy_building',
  'campus_office_pavilion',
  'campus_office_pavilion_v6',
  'shoreline_amphitheatre',
  'campus_bridge',
  'campus_jump_ramp',
  'campus_landing_ramp',
  'campus_planter_box',
  'courtyard_landscape_berm',
  'sakura_statue',
  'sakura_cherry_trees',
  'sakura_chinese_architecture',
  'sakura_fantasy_architecture',
  'sakura_chinese_hall',
  'sakura_japanese_temple',
  'sakura_lamp_pagoda',
  'sakura_drum',
  'army_tent',
  'bayou_shack',
  'guard_tower',
];

function getEnvGltfLoader(): GLTFLoader {
  if (!envLoader) {
    const loader = new GLTFLoader();
    loader.setResourcePath('/models/env/');
    loader.setMeshoptDecoder(MeshoptDecoder);
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/');
    loader.setDRACOLoader(draco);
    if (envKtx2Loader && envKtx2Detected) {
      loader.setKTX2Loader(envKtx2Loader);
    }
    envLoader = loader;
  }
  return envLoader;
}

function configureTexture(
  tex: THREE.Texture,
  repeatX: number,
  repeatY: number,
  isColor = true,
): THREE.Texture {
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (tex.image) {
    tex.needsUpdate = true;
  }
  return tex;
}

async function loadTextureCached(
  key: string,
  url: string,
  repeatX: number,
  repeatY: number,
): Promise<THREE.Texture | null> {
  const existing = cachedTextures.get(key);
  if (existing) {
    configureTexture(existing, repeatX, repeatY, true);
    return existing;
  }
  try {
    const tex = await withEnvTimeout(textureLoader.loadAsync(url), 15_000, url);
    configureTexture(tex, repeatX, repeatY, true);
    cachedTextures.set(key, tex);
    return tex;
  } catch (err) {
    console.warn(`Failed to load environment texture ${url}:`, err);
    return null;
  }
}

function getOrStartSyncTexture(
  key: string,
  url: string,
  repeatX: number,
  repeatY: number,
  maxAnisotropy: number,
): THREE.Texture {
  let tex = cachedTextures.get(key);
  if (!tex) {
    tex = textureLoader.load(url, (loaded) => {
      loaded.needsUpdate = true;
    });
    configureTexture(tex, repeatX, repeatY, true);
    cachedTextures.set(key, tex);
  }
  tex.anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  return tex;
}

export function getBiomeTerrainTexture(theme: TrackTheme, maxAnisotropy: number): THREE.Texture {
  if (theme === 'sunset') {
    return getOrStartSyncTexture('sunsetTerrain', TEX_URLS.sunsetTerrain, 105, 105, maxAnisotropy);
  }
  if (theme === 'midnight') {
    return getOrStartSyncTexture('midnightTerrain', TEX_URLS.midnightTerrain, 115, 115, maxAnisotropy);
  }
  if (theme === 'coastal') {
    return getOrStartSyncTexture('coastalTerrain', TEX_URLS.coastalTerrain, 105, 105, maxAnisotropy);
  }
  if (theme === 'sakura') {
    return getOrStartSyncTexture('sakuraTerrain', TEX_URLS.sakuraTerrain, 100, 100, maxAnisotropy);
  }
  return getOrStartSyncTexture('alpineTerrain', TEX_URLS.alpineTerrain, 100, 100, maxAnisotropy);
}

export function getAsphaltRoadTexture(maxAnisotropy: number): THREE.Texture {
  return getOrStartSyncTexture('asphalt', TEX_URLS.asphalt, 2, 1, maxAnisotropy);
}

export function getConcreteBarrierTexture(maxAnisotropy: number): THREE.Texture {
  return getOrStartSyncTexture('concrete', TEX_URLS.concrete, 2, 1, maxAnisotropy);
}

export function getGaragePaddockTexture(maxAnisotropy: number): THREE.Texture {
  return getOrStartSyncTexture('garageFloor', TEX_URLS.midnightTerrain, 12, 12, maxAnisotropy);
}

function upgradeMaterialForPbr(
  origMat: THREE.Material,
  variant: EnvModelSpec['variant'],
  specId?: EnvModelId,
): THREE.Material {
  const stdOrig = origMat as THREE.MeshStandardMaterial;
  const name = (origMat.name || '').toLowerCase();
  const baseColor =
    'color' in origMat && origMat.color instanceof THREE.Color
      ? origMat.color.clone()
      : new THREE.Color(0xffffff);
  const map = 'map' in origMat && origMat.map ? (origMat.map as THREE.Texture) : null;
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
  }

  const isCampusPbr =
    variant === 'campus_pbr' || variant === 'campus_foliage' || variant === 'campus_arch';
  const normalMap = isCampusPbr && stdOrig.normalMap ? stdOrig.normalMap : null;
  const roughnessMap = isCampusPbr && stdOrig.roughnessMap ? stdOrig.roughnessMap : null;
  const metalnessMap = isCampusPbr && stdOrig.metalnessMap ? stdOrig.metalnessMap : null;
  const aoMap = isCampusPbr && stdOrig.aoMap ? stdOrig.aoMap : null;
  const origEmissiveMap =
    isCampusPbr && stdOrig.emissiveMap ? (stdOrig.emissiveMap as THREE.Texture) : null;
  if (origEmissiveMap) {
    origEmissiveMap.colorSpace = THREE.SRGBColorSpace;
  }

  let roughness = isCampusPbr ? (stdOrig.roughness ?? 0.88) : 0.86;
  let metalness = isCampusPbr ? (stdOrig.metalness ?? 0.03) : 0.04;
  let emissiveHex =
    isCampusPbr && stdOrig.emissive ? stdOrig.emissive.getHex() : 0x000000;
  let emissiveIntensity = isCampusPbr ? (stdOrig.emissiveIntensity ?? 1.0) : 0;
  let envMapIntensity = 0.16;

  if (variant === 'campus_foliage') {
    envMapIntensity = 0.08;
    roughness = Math.max(roughness, 0.88);
    metalness = Math.min(metalness, 0.02);
  } else if (variant === 'campus_pbr') {
    envMapIntensity = 0.18;
    if (!roughnessMap) roughness = Math.max(roughness, 0.78);
    if (!metalnessMap) metalness = Math.min(metalness, 0.08);
  } else if (variant === 'campus_arch') {
    envMapIntensity = 0.28;
    if (!roughnessMap) roughness = Math.max(roughness, 0.64);
    if (!metalnessMap) metalness = Math.min(metalness, 0.22);
    if (origEmissiveMap || (emissiveHex !== 0x000000 && specId !== 'santa_cruz_ridgeline')) {
      emissiveIntensity = Math.max(0.45, emissiveIntensity);
    }
  } else if (variant === 'alpine_tree') {
    envMapIntensity = 0.08;
    if (name.includes('leaf')) {
      baseColor.setHex(0x1b4729);
      roughness = 0.94;
      metalness = 0.0;
    } else if (name.includes('bark')) {
      baseColor.setHex(0x3d281b);
      roughness = 0.96;
      metalness = 0.0;
    }
  } else if (variant === 'alpine_rock') {
    envMapIntensity = 0.1;
    if (name.includes('grass')) {
      baseColor.setHex(0x2f4f28);
      roughness = 0.95;
      metalness = 0.01;
    } else {
      baseColor.setHex(0x4c5563);
      roughness = 0.94;
      metalness = 0.01;
    }
  } else if (variant === 'canyon_rock') {
    envMapIntensity = 0.1;
    if (name.includes('grass')) baseColor.setHex(0x914b27);
    else if (name.includes('dirt')) baseColor.setHex(0x75351b);
    else baseColor.setHex(0x522515);
    roughness = 0.95;
    metalness = 0.01;
  } else if (variant === 'peak_cliff') {
    baseColor.multiplyScalar(0.68);
    envMapIntensity = 0.06;
    roughness = 0.98;
    metalness = 0.0;
  } else if (variant === 'cactus') {
    envMapIntensity = 0.08;
    baseColor.setHex(0x295626);
    roughness = 0.9;
    metalness = 0.01;
  } else if (variant === 'gantry') {
    if (name.includes('grey') || name.includes('default')) {
      baseColor.setHex(0x252e3d);
      roughness = 0.52;
      metalness = 0.55;
      envMapIntensity = 0.34;
    } else if (name.includes('road')) {
      baseColor.setHex(0x161c26);
      roughness = 0.68;
      metalness = 0.25;
      envMapIntensity = 0.2;
    } else if (name.includes('red')) {
      baseColor.setHex(0xef4444);
      emissiveHex = 0xff2e1f;
      emissiveIntensity = 1.4;
      roughness = 0.32;
      envMapIntensity = 0.26;
    }
  } else if (variant === 'light_post') {
    envMapIntensity = 0.28;
    if (name.includes('grey')) {
      baseColor.setHex(0x2d3a4b);
      roughness = 0.52;
      metalness = 0.52;
    } else if (name.includes('default')) {
      baseColor.setHex(0x58667a);
      roughness = 0.6;
      metalness = 0.38;
    } else if (name.includes('pylon')) {
      baseColor.setHex(0xfffbeb);
      emissiveHex = 0xfff3cf;
      emissiveIntensity = 2.0;
      roughness = 0.22;
    }
  } else if (variant === 'racing_prop' || variant === 'barrier_white') {
    envMapIntensity = 0.18;
    if (name.includes('glass')) {
      baseColor.setHex(0x1e293b);
      roughness = 0.16;
      metalness = 0.68;
      envMapIntensity = 0.65;
    } else if (name.includes('red')) {
      baseColor.setHex(0xc92525);
      roughness = 0.68;
      metalness = 0.06;
    } else if (name.includes('pylon')) {
      baseColor.setHex(0xeb6714);
      roughness = 0.66;
      metalness = 0.04;
    } else if (name.includes('grey')) {
      baseColor.setHex(variant === 'barrier_white' ? 0xadb7c4 : 0x4c5969);
      roughness = 0.78;
      metalness = variant === 'barrier_white' ? 0.04 : 0.16;
    } else if (name.includes('default')) {
      baseColor.setHex(0xa3aebd);
      roughness = 0.82;
      metalness = 0.06;
    } else if (name.includes('road')) {
      baseColor.setHex(0x242a36);
      roughness = 0.86;
      metalness = 0.04;
    }
  } else if (variant === 'night_city') {
    roughness = 0.54;
    metalness = 0.26;
    envMapIntensity = 0.36;
    if (map) {
      baseColor.setHex(0xaab7c7);
      emissiveHex = 0x5ec2f5;
      emissiveIntensity = 0.25;
    }
  }

  const alphaMap = stdOrig.alphaMap ?? null;
  const flags = resolveEnvMaterialFlags({
    name: origMat.name || '',
    isTransparent: Boolean(origMat.transparent),
    alphaTest: origMat.alphaTest ?? 0,
    hasAlphaMap: Boolean(alphaMap),
    isDoubleSided: origMat.side === THREE.DoubleSide,
    vertexColors: Boolean(origMat.vertexColors),
    opacity: isCampusPbr ? origMat.opacity : undefined,
  });

  const std = new THREE.MeshStandardMaterial({
    name: origMat.name,
    color: map && variant !== 'night_city' ? 0xffffff : baseColor,
    map: map ?? null,
    normalMap,
    roughnessMap,
    metalnessMap,
    aoMap,
    alphaMap,
    alphaTest: flags.alphaTest,
    transparent: flags.transparent,
    depthWrite: flags.depthWrite,
    opacity: flags.opacity,
    side: flags.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    vertexColors: flags.vertexColors,
    roughness,
    metalness,
    emissive: emissiveHex,
    emissiveIntensity,
    emissiveMap: variant === 'night_city' && map ? map : origEmissiveMap,
    envMapIntensity,
  });
  if (normalMap && stdOrig.normalScale) {
    std.normalScale.copy(stdOrig.normalScale);
  }
  std.userData.sharedEnvMat = true;
  if (variant === 'light_post' && name.includes('pylon')) {
    std.userData.isLampBulb = true;
  }
  if (
    (variant === 'night_city' && map) ||
    (variant === 'campus_arch' && (origEmissiveMap || emissiveHex !== 0x000000))
  ) {
    std.userData.isCityWindow = true;
  }
  return std;
}

function normalizeEnvModel(
  spec: EnvModelSpec,
  sceneRoot: THREE.Group,
): NormalizedEnvAsset {
  const wrapper = new THREE.Group();
  const inner = sceneRoot;

  const orientationFix = getEnvModelOrientationFix(spec.id);
  if (orientationFix) {
    inner.rotation.order = 'YXZ';
    inner.rotation.set(orientationFix.rotX, orientationFix.rotY, orientationFix.rotZ);
  }

  inner.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      if (Array.isArray(m.material)) {
        m.material = m.material.map((mat) => upgradeMaterialForPbr(mat, spec.variant, spec.id));
      } else if (m.material) {
        m.material = upgradeMaterialForPbr(m.material, spec.variant, spec.id);
      }
      m.castShadow = false;
      m.receiveShadow = true;
    }
  });

  inner.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(inner);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);

  const scale = spec.targetHeight / Math.max(rawSize.y, 0.01);
  inner.scale.setScalar(scale);
  inner.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(inner);
  const scaledSize = new THREE.Vector3();
  scaledBox.getSize(scaledSize);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);

  // Center X/Z at 0 and sit bottom flush at Y = 0 (with optional scan-skirt sink for photogrammetry cliffs)
  const groundSink = orientationFix ? scaledSize.y * orientationFix.groundSinkRatio : 0;
  inner.position.x -= center.x;
  inner.position.z -= center.z;
  inner.position.y -= scaledBox.min.y + groundSink;

  wrapper.add(inner);
  wrapper.updateMatrixWorld(true);

  const finalBox = new THREE.Box3().setFromObject(wrapper);
  const finalSize = new THREE.Vector3();
  finalBox.getSize(finalSize);

  // Extract geometry + material + localMatrix relative to wrapper, then merge parts
  // sharing the exact same material to minimize InstancedMesh draw calls.
  const rawParts: EnvMeshPart[] = [];
  wrapper.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      if (!m.geometry.attributes.normal) {
        m.geometry.computeVertexNormals();
      }
      if (Array.isArray(m.material)) {
        const groups = m.geometry.groups;
        if (groups && groups.length > 0) {
          for (let gIdx = 0; gIdx < groups.length; gIdx++) {
            const grp = groups[gIdx];
            const mat = m.material[grp.materialIndex ?? 0];
            if (!mat) continue;
            const subGeo = m.geometry.clone();
            subGeo.clearGroups();
            subGeo.addGroup(grp.start, grp.count, 0);
            subGeo.setDrawRange(grp.start, grp.count);
            rawParts.push({
              geometry: subGeo,
              material: mat,
              localMatrix: m.matrixWorld.clone(),
            });
          }
        } else if (m.material[0]) {
          rawParts.push({
            geometry: m.geometry,
            material: m.material[0],
            localMatrix: m.matrixWorld.clone(),
          });
        }
      } else if (m.material) {
        rawParts.push({
          geometry: m.geometry,
          material: m.material,
          localMatrix: m.matrixWorld.clone(),
        });
      }
    }
  });

  const parts = mergeEnvPartsByMaterial(rawParts);

  return {
    id: spec.id,
    group: wrapper,
    parts,
    size: finalSize,
  };
}

const _identityMatrix = new THREE.Matrix4();

function toFloat32Attribute(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const count = attr.count;
  const itemSize = attr.itemSize;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const base = i * itemSize;
    out[base] = attr.getX(i);
    if (itemSize > 1) out[base + 1] = attr.getY(i);
    if (itemSize > 2) out[base + 2] = attr.getZ(i);
    if (itemSize > 3) out[base + 3] = attr.getW(i);
  }
  return new THREE.BufferAttribute(out, itemSize, false);
}

function normalizeGeometryForMerge(
  sourceGeo: THREE.BufferGeometry,
  localMatrix: THREE.Matrix4,
  includeUv: boolean,
  includeColor: boolean,
): THREE.BufferGeometry {
  let geo = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  if (geo.drawRange.count !== Infinity && geo.drawRange.count > 0) {
    const start = geo.drawRange.start;
    const end = start + geo.drawRange.count;
    for (const key of Object.keys(geo.attributes)) {
      const attr = geo.attributes[key];
      const itemSize = attr.itemSize;
      const sliced = new Float32Array((end - start) * itemSize);
      for (let i = start; i < end; i++) {
        const base = (i - start) * itemSize;
        sliced[base] = attr.getX(i);
        if (itemSize > 1) sliced[base + 1] = attr.getY(i);
        if (itemSize > 2) sliced[base + 2] = attr.getZ(i);
        if (itemSize > 3) sliced[base + 3] = attr.getW(i);
      }
      geo.setAttribute(key, new THREE.BufferAttribute(sliced, itemSize, false));
    }
    geo.setDrawRange(0, Infinity);
  }
  geo.applyMatrix4(localMatrix);

  const posCount = geo.attributes.position.count;
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  if (includeUv && !geo.attributes.uv) {
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  if (includeColor && !geo.attributes.color) {
    const white = new Float32Array(posCount * 3);
    white.fill(1);
    geo.setAttribute('color', new THREE.BufferAttribute(white, 3));
  }
  // Keep only canonical Float32 attributes so mergeGeometries never fails on mismatched extra or quantized types
  for (const attrName of Object.keys(geo.attributes)) {
    if (
      attrName !== 'position' &&
      attrName !== 'normal' &&
      !(includeUv && attrName === 'uv') &&
      !(includeColor && attrName === 'color')
    ) {
      geo.deleteAttribute(attrName);
      continue;
    }
    const attr = geo.attributes[attrName];
    if (!(attr.array instanceof Float32Array) || attr.normalized || (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
      geo.setAttribute(attrName, toFloat32Attribute(attr));
    }
  }
  geo.clearGroups();
  return geo;
}

function getEnvMaterialMergeKey(mat: THREE.Material): string {
  const std = mat as THREE.MeshStandardMaterial;
  const col = std.color ? std.color.getHexString() : 'ffffff';
  const em = std.emissive ? std.emissive.getHexString() : '000000';
  const mapId = std.map ? std.map.uuid : 'none';
  const alphaMapId = std.alphaMap ? std.alphaMap.uuid : 'none';
  const emMapId = std.emissiveMap ? std.emissiveMap.uuid : 'none';
  const normMapId = std.normalMap ? std.normalMap.uuid : 'none';
  const roughMapId = std.roughnessMap ? std.roughnessMap.uuid : 'none';
  const metalMapId = std.metalnessMap ? std.metalnessMap.uuid : 'none';
  const aoMapId = std.aoMap ? std.aoMap.uuid : 'none';
  const r = Math.round((std.roughness ?? 0.5) * 100);
  const m = Math.round((std.metalness ?? 0) * 100);
  const ei = Math.round((std.emissiveIntensity ?? 0) * 100);
  const envI = Math.round((std.envMapIntensity ?? 1) * 100);
  const op = Math.round((std.opacity ?? 1) * 100);
  const at = Math.round((std.alphaTest ?? 0) * 100);
  return `${mat.type}|${col}|${em}|${mapId}|${alphaMapId}|${emMapId}|${normMapId}|${roughMapId}|${metalMapId}|${aoMapId}|${r}|${m}|${ei}|${envI}|${std.transparent ? 1 : 0}|${op}|${at}|${std.depthWrite ? 1 : 0}|${std.vertexColors ? 1 : 0}|${std.side}`;
}

function mergeEnvPartsByMaterial(rawParts: EnvMeshPart[]): EnvMeshPart[] {
  if (rawParts.length <= 1) return rawParts;
  const byMat = new Map<string, { material: THREE.Material; parts: EnvMeshPart[] }>();
  for (const p of rawParts) {
    const key = getEnvMaterialMergeKey(p.material);
    let bucket = byMat.get(key);
    if (!bucket) {
      bucket = { material: p.material, parts: [] };
      byMat.set(key, bucket);
    }
    bucket.parts.push(p);
  }

  const mergedParts: EnvMeshPart[] = [];
  for (const { material, parts: groupParts } of byMat.values()) {
    if (groupParts.length === 1) {
      mergedParts.push(groupParts[0]);
      continue;
    }
    const stdMat = material as THREE.MeshStandardMaterial;
    const includeUv = Boolean(
      stdMat.map ||
        stdMat.alphaMap ||
        stdMat.emissiveMap ||
        stdMat.normalMap ||
        stdMat.roughnessMap ||
        stdMat.metalnessMap ||
        stdMat.aoMap,
    );
    const includeColor = Boolean(stdMat.vertexColors);
    const prepared: THREE.BufferGeometry[] = [];
    for (const p of groupParts) {
      if (p.geometry.attributes.position?.count > 0) {
        prepared.push(normalizeGeometryForMerge(p.geometry, p.localMatrix, includeUv, includeColor));
      }
    }
    if (prepared.length === 0) continue;
    const merged = mergeGeometries(prepared, false);
    for (const g of prepared) g.dispose();
    if (merged) {
      merged.computeBoundingSphere();
      mergedParts.push({
        geometry: merged,
        material,
        localMatrix: _identityMatrix.clone(),
      });
    } else {
      mergedParts.push(...groupParts);
    }
  }
  return mergedParts;
}

async function loadParsedGlbScene(file: string): Promise<{ scene: THREE.Group; relativePath: string }> {
  const cached = parsedGlbSceneCache.get(file);
  if (cached) {
    return {
      scene: await cached,
      relativePath: file.replace(/^\/models\//, ''),
    };
  }
  let resolvedRelPath = file.replace(/^\/models\//, '');
  const parsePromise = (async () => {
    const loader = getEnvGltfLoader();
    const { buffer, relativePath, fromCdn } = await fetchModelBufferWithSource(file, {
      validateGlb: true,
    });
    resolvedRelPath = relativePath;
    const resourcePath = getResourceBasePathForEnvModels(fromCdn);
    const gltf = await withEnvTimeout(
      new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.parse(buffer, resourcePath, (parsed) => resolve(parsed), reject);
      }),
      20_000,
      file,
    );
    return gltf.scene;
  })();
  parsedGlbSceneCache.set(file, parsePromise);
  try {
    const scene = await parsePromise;
    return { scene, relativePath: resolvedRelPath };
  } catch (err) {
    parsedGlbSceneCache.delete(file);
    throw err;
  }
}

async function loadEnvironmentModel(spec: EnvModelSpec): Promise<void> {
  if (envAssetCache.has(spec.id)) return;
  const pending = pendingEnvLoads.get(spec.id);
  if (pending) return pending;

  const load = (async () => {
    if (spec.subNodeName) {
      const { scene: bundleScene, relativePath } = await loadParsedGlbScene(spec.file);
      const targetNode = bundleScene.getObjectByName(spec.subNodeName);
      if (!targetNode) {
        throw new Error(`Sub-node "${spec.subNodeName}" missing in ${spec.file}`);
      }
      const rootGroup = new THREE.Group();
      rootGroup.add(targetNode.clone(true));
      const normalized = normalizeEnvModel(spec, rootGroup);
      envAssetCache.set(spec.id, normalized);
      recordGlbLoaded(`${relativePath}#${spec.subNodeName}`);
      return;
    }

    const loader = getEnvGltfLoader();
    const { buffer, relativePath, fromCdn } = await fetchModelBufferWithSource(spec.file, {
      validateGlb: true,
    });
    const resourcePath = getResourceBasePathForEnvModels(fromCdn);
    const gltf = await withEnvTimeout(
      new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.parse(buffer, resourcePath, (parsed) => resolve(parsed), reject);
      }),
      20_000,
      spec.file,
    );
    const normalized = normalizeEnvModel(spec, gltf.scene);
    envAssetCache.set(spec.id, normalized);
    recordGlbLoaded(relativePath);
  })();

  pendingEnvLoads.set(spec.id, load);
  try {
    await load;
  } finally {
    pendingEnvLoads.delete(spec.id);
  }
}

function getEnvironmentModelSpecs(theme: TrackTheme): EnvModelSpec[] {
  const ids = new Set<EnvModelId>([...COMMON_ENV_MODEL_IDS, ...THEME_ENV_MODEL_IDS[theme]]);
  return ENV_MODEL_SPECS.filter((spec) => ids.has(spec.id));
}

export function getEnvironmentPreloadStepCount(theme: TrackTheme): number {
  return 4 + getEnvironmentModelSpecs(theme).length;
}

export function isEnvironmentPreloaded(theme: TrackTheme): boolean {
  return completedThemes.has(theme);
}

export async function preloadEnvironmentAssets(
  theme: TrackTheme = 'alpine',
  onStep?: () => void,
): Promise<void> {
  if (completedThemes.has(theme)) {
    if (onStep) {
      const total = getEnvironmentPreloadStepCount(theme);
      for (let i = 0; i < total; i++) onStep();
    }
    return;
  }

  let listeners = envStepListeners.get(theme);
  if (!listeners) {
    listeners = new Set();
    envStepListeners.set(theme, listeners);
  }
  if (onStep) {
    const completedSoFar = envCompletedSteps.get(theme) ?? 0;
    for (let i = 0; i < completedSoFar; i++) {
      onStep();
    }
    listeners.add(onStep);
  }

  const existing = envPreloadPromises.get(theme);
  if (existing) {
    return existing.finally(() => {
      if (onStep) envStepListeners.get(theme)?.delete(onStep);
    });
  }

  envCompletedSteps.set(theme, 0);
  const emitStep = () => {
    envCompletedSteps.set(theme, (envCompletedSteps.get(theme) ?? 0) + 1);
    const activeListeners = envStepListeners.get(theme);
    if (!activeListeners) return;
    for (const cb of activeListeners) cb();
  };

  const promise = (async () => {
    const terrain = TERRAIN_TEXTURE_BY_THEME[theme];
    const textureTasks: Promise<unknown>[] = [
      loadTextureCached(terrain.key, TEX_URLS[terrain.key], terrain.repeatX, terrain.repeatY).then(() => emitStep()),
      loadTextureCached('garageFloor', TEX_URLS.midnightTerrain, 12, 12).then(() => emitStep()),
      loadTextureCached('asphalt', TEX_URLS.asphalt, 2, 1).then(() => emitStep()),
      loadTextureCached('concrete', TEX_URLS.concrete, 2, 1).then(() => emitStep()),
    ];

    const specs = getEnvironmentModelSpecs(theme);
    let cursor = 0;
    const worker = async () => {
      while (cursor < specs.length) {
        const spec = specs[cursor++];
        try {
          await loadEnvironmentModel(spec);
        } catch (err) {
          console.warn(`Failed to preload env GLB ${spec.file}:`, err);
        } finally {
          emitStep();
        }
      }
    };
    const modelTasks = Array.from(
      { length: Math.min(3, specs.length) },
      () => worker(),
    );
    await Promise.all([...textureTasks, ...modelTasks]);
    completedThemes.add(theme);
  })().finally(() => {
    envStepListeners.delete(theme);
  });

  envPreloadPromises.set(theme, promise);
  return promise.finally(() => {
    if (onStep) envStepListeners.get(theme)?.delete(onStep);
  });
}

let openWorldPreloadPromise: Promise<void> | null = null;
let openWorldPreloaded = false;

function getOpenWorldModelSpecs(): EnvModelSpec[] {
  const ids = new Set<EnvModelId>(OPEN_WORLD_ENV_MODEL_IDS);
  return ENV_MODEL_SPECS.filter((spec) => ids.has(spec.id));
}

export function getOpenWorldPreloadStepCount(): number {
  return 7 + getOpenWorldModelSpecs().length;
}

export function isOpenWorldAssetsPreloaded(): boolean {
  return openWorldPreloaded;
}

export async function preloadOpenWorldAssets(onStep?: () => void): Promise<void> {
  if (openWorldPreloaded) return;
  if (openWorldPreloadPromise) return openWorldPreloadPromise;

  openWorldPreloadPromise = (async () => {
    const textureTasks: Promise<unknown>[] = [
      loadTextureCached('alpineTerrain', TEX_URLS.alpineTerrain, 100, 105).then(() => onStep?.()),
      loadTextureCached('sunsetTerrain', TEX_URLS.sunsetTerrain, 105, 105).then(() => onStep?.()),
      loadTextureCached('midnightTerrain', TEX_URLS.midnightTerrain, 115, 115).then(() => onStep?.()),
      loadTextureCached('coastalTerrain', TEX_URLS.coastalTerrain, 105, 105).then(() => onStep?.()),
      loadTextureCached('sakuraTerrain', TEX_URLS.sakuraTerrain, 100, 100).then(() => onStep?.()),
      loadTextureCached('asphalt', TEX_URLS.asphalt, 2, 1).then(() => onStep?.()),
      loadTextureCached('concrete', TEX_URLS.concrete, 2, 1).then(() => onStep?.()),
    ];

    const specs = getOpenWorldModelSpecs();
    let cursor = 0;
    const worker = async () => {
      while (cursor < specs.length) {
        const spec = specs[cursor++];
        try {
          await loadEnvironmentModel(spec);
        } catch (err) {
          console.warn(`Failed to preload open-world GLB ${spec.file}:`, err);
        } finally {
          onStep?.();
        }
      }
    };
    const modelTasks = Array.from(
      { length: Math.min(4, specs.length) },
      () => worker(),
    );
    await Promise.all([...textureTasks, ...modelTasks]);
    openWorldPreloaded = true;
  })();

  return openWorldPreloadPromise;
}

export function getEnvAsset(id: EnvModelId): NormalizedEnvAsset | null {
  return envAssetCache.get(id) ?? null;
}

export function cloneEnvAssetGroup(id: EnvModelId): THREE.Group | null {
  const asset = envAssetCache.get(id);
  if (!asset) return null;
  const clone = asset.group.clone(true);
  clone.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.userData.sharedEnvGeo = true;
    }
  });
  return clone;
}

export function warmUpEnvTextures(renderer: THREE.WebGLRenderer): void {
  for (const tex of cachedTextures.values()) {
    if (!tex.userData._gpuInited) {
      tex.userData._gpuInited = true;
      renderer.initTexture(tex);
    }
  }
  for (const asset of envAssetCache.values()) {
    asset.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          const std = mat as THREE.MeshStandardMaterial;
          for (const tex of [
            std.map,
            std.alphaMap,
            std.emissiveMap,
            std.normalMap,
            std.roughnessMap,
            std.metalnessMap,
            std.aoMap,
          ]) {
            if (tex && !tex.userData._gpuInited) {
              tex.userData._gpuInited = true;
              renderer.initTexture(tex);
            }
          }
        }
      }
    });
  }
}

function waitForEnvBackgroundIdle(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    window.setTimeout(() => {
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(() => resolve(), { timeout: 350 });
      } else {
        resolve();
      }
    }, ms);
  });
}

export async function preloadRemainingEnvironmentBiomesInBackground(
  activeTheme: TrackTheme,
  isDisposed: () => boolean,
): Promise<void> {
  const remaining: TrackTheme[] = (['alpine', 'sunset', 'coastal', 'sakura', 'midnight'] as const)
    .filter((t) => t !== activeTheme);
  for (const theme of remaining) {
    if (isDisposed()) return;
    const terrain = TERRAIN_TEXTURE_BY_THEME[theme];
    try {
      while (isBackgroundStreamingThrottled()) {
        if (isDisposed()) return;
        await waitForEnvBackgroundIdle(320);
      }
      await loadTextureCached(terrain.key, TEX_URLS[terrain.key], terrain.repeatX, terrain.repeatY);
      const specs = getEnvironmentModelSpecs(theme);
      for (const spec of specs) {
        if (isDisposed()) return;
        if (envAssetCache.has(spec.id)) continue;
        while (isBackgroundStreamingThrottled()) {
          if (isDisposed()) return;
          await waitForEnvBackgroundIdle(320);
        }
        await loadEnvironmentModel(spec);
        await waitForEnvBackgroundIdle(180);
      }
    } catch {
      // Ignore transient preload errors for unselected biomes
    }
    await waitForEnvBackgroundIdle(220);
  }
}
