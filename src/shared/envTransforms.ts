export interface EnvOrientationFix {
  rotX: number;
  rotY: number;
  rotZ: number;
  /** Fraction of normalized bounding height to sink below y = 0 so irregular scan skirts embed cleanly into terrain. */
  groundSinkRatio: number;
}

/**
 * Photogrammetry scan `peak_cliff_mountain_rock.glb` is exported pitched forward ~48.8 deg
 * around X (avgN = [0.057, 0.659, 0.750]), causing its back/side rim to hover diagonally in mid-air.
 * Rotating -36.7 deg around X and +2.3 deg around Z levels the rocky massif upright while keeping a
 * steep dramatic cliff face toward +Z, and sinking 24% of total height buries its uneven base rim
 * solidly into the terrain with zero floating edges or exposed hollow underside.
 */
export const PEAK_CLIFF_ORIENTATION_FIX: EnvOrientationFix = {
  rotX: -0.64,
  rotY: 0,
  rotZ: 0.04,
  groundSinkRatio: 0.24,
};

/**
 * Returns deterministic orientation & grounding corrections for environment GLB models
 * that require coordinate-frame normalization in both gameplay and Track Studio.
 */
export function getEnvModelOrientationFix(idOrFile: string): EnvOrientationFix | null {
  const key = idOrFile.toLowerCase();
  if (key.includes('peak_cliff_mountain_rock')) {
    return PEAK_CLIFF_ORIENTATION_FIX;
  }
  if (key === 'race_drag_start_and_finish_line' || key.endsWith('/race_drag_start_and_finish_line.glb')) {
    return { rotX: 0, rotY: Math.PI / 2, rotZ: 0, groundSinkRatio: 0 };
  }
  if (key === 'campus_jump_ramp' || key.endsWith('/campus_jump_ramp.glb')) {
    return { rotX: 0, rotY: Math.PI, rotZ: 0, groundSinkRatio: 0 };
  }
  return null;
}

/**
 * Ultra-low-poly or untextured legacy models and unnecessary clutter props that must not be
 * spawned in gameplay circuits or the Open World.
 */
export const DISALLOWED_SCENERY_MODEL_IDS = [
  'pine_tall_a',
  'pine_round',
  'rock_large',
  'canyon_rock',
  'canyon_cliff',
  'cactus_tall',
  'cactus_short',
  'env_lowpoly_tree',
  'env_dry_grass',
  'tent',
  'grandstand_covered',
  'pits_garage',
  'pits_office',
  'banner_tower',
  'billboard',
  'flag_checkers',
  'pink_flamingo',
  'pinwheel',
  'campus_snack_cart',
  'campus_cafe_set',
  'campus_market_umbrella',
] as const;
