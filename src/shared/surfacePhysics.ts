import type {
  BuilderBiomePreset,
  OpenWorldZoneId,
  SurfaceType,
  TrackTheme,
  WeatherPreset,
} from './types';

export type SurfaceParticleKind =
  | 'none'
  | 'dust'
  | 'grass'
  | 'dirt'
  | 'sand'
  | 'snow'
  | 'water';

export interface SurfacePhysicsProfile {
  id: SurfaceType;
  label: string;
  /** Longitudinal traction multiplier for acceleration (1.0 = dry asphalt) */
  longitudinalGrip: number;
  /** Lateral cornering grip multiplier (1.0 = dry asphalt) */
  lateralGrip: number;
  /** Braking grip multiplier (lower = longer stopping distances) */
  brakeGrip: number;
  /** Natural rolling resistance coefficient (reduces steady-state coasting/accel smoothly without artificial speed caps) */
  rollingResistance: number;
  /** Hydrodynamic quadratic water drag coefficient (0 on dry land) */
  waterDragCoeff: number;
  /** Steering sharpness multiplier on this surface */
  steerResponse: number;
  /** Vertical suspension disturbance amplitude in meters */
  bumpAmplitude: number;
  /** Spatial frequency of terrain roughness (rad/m) */
  bumpFrequency: number;
  /** Visual particle effect category */
  particleKind: SurfaceParticleKind;
  /** Primary particle hex color */
  particleColor: number;
  /** Whether tire skid marks are laid down on this surface */
  leavesSkidMarks: boolean;
}

export const SURFACE_PROFILES: Record<SurfaceType, SurfacePhysicsProfile> = {
  asphalt: {
    id: 'asphalt',
    label: 'Asphalt',
    longitudinalGrip: 1.0,
    lateralGrip: 1.0,
    brakeGrip: 1.0,
    rollingResistance: 0.015,
    waterDragCoeff: 0,
    steerResponse: 1.0,
    bumpAmplitude: 0.006,
    bumpFrequency: 0.35,
    particleKind: 'none',
    particleColor: 0xdbe2ea,
    leavesSkidMarks: true,
  },
  wet_asphalt: {
    id: 'wet_asphalt',
    label: 'Wet Asphalt',
    longitudinalGrip: 0.85,
    lateralGrip: 0.78,
    brakeGrip: 0.78,
    rollingResistance: 0.02,
    waterDragCoeff: 0.0008,
    steerResponse: 0.94,
    bumpAmplitude: 0.007,
    bumpFrequency: 0.35,
    particleKind: 'water',
    particleColor: 0xcbe3f5,
    leavesSkidMarks: false,
  },
  grass: {
    id: 'grass',
    label: 'Grass',
    longitudinalGrip: 0.68,
    lateralGrip: 0.56,
    brakeGrip: 0.64,
    rollingResistance: 0.052,
    waterDragCoeff: 0,
    steerResponse: 0.82,
    bumpAmplitude: 0.042,
    bumpFrequency: 0.68,
    particleKind: 'grass',
    particleColor: 0x5f8f43,
    leavesSkidMarks: false,
  },
  dirt: {
    id: 'dirt',
    label: 'Dirt',
    longitudinalGrip: 0.74,
    lateralGrip: 0.61,
    brakeGrip: 0.69,
    rollingResistance: 0.046,
    waterDragCoeff: 0,
    steerResponse: 0.86,
    bumpAmplitude: 0.054,
    bumpFrequency: 0.82,
    particleKind: 'dirt',
    particleColor: 0x9b744d,
    leavesSkidMarks: false,
  },
  sand: {
    id: 'sand',
    label: 'Sand',
    longitudinalGrip: 0.58,
    lateralGrip: 0.52,
    brakeGrip: 0.65,
    rollingResistance: 0.145,
    waterDragCoeff: 0,
    steerResponse: 0.76,
    bumpAmplitude: 0.058,
    bumpFrequency: 0.56,
    particleKind: 'sand',
    particleColor: 0xd6b078,
    leavesSkidMarks: false,
  },
  snow: {
    id: 'snow',
    label: 'Snow',
    longitudinalGrip: 0.48,
    lateralGrip: 0.43,
    brakeGrip: 0.46,
    rollingResistance: 0.064,
    waterDragCoeff: 0,
    steerResponse: 0.74,
    bumpAmplitude: 0.036,
    bumpFrequency: 0.52,
    particleKind: 'snow',
    particleColor: 0xeaf4ff,
    leavesSkidMarks: false,
  },
  shallow_water: {
    id: 'shallow_water',
    label: 'Shallow Water',
    longitudinalGrip: 0.58,
    lateralGrip: 0.5,
    brakeGrip: 0.56,
    rollingResistance: 0.135,
    waterDragCoeff: 0.014,
    steerResponse: 0.72,
    bumpAmplitude: 0.025,
    bumpFrequency: 0.45,
    particleKind: 'water',
    particleColor: 0xbae6fd,
    leavesSkidMarks: false,
  },
  deep_water: {
    id: 'deep_water',
    label: 'Deep Water',
    longitudinalGrip: 0.34,
    lateralGrip: 0.32,
    brakeGrip: 0.4,
    rollingResistance: 0.32,
    waterDragCoeff: 0.052,
    steerResponse: 0.52,
    bumpAmplitude: 0.03,
    bumpFrequency: 0.38,
    particleKind: 'water',
    particleColor: 0x7dd3fc,
    leavesSkidMarks: false,
  },
};

export function getSurfaceProfile(surface: SurfaceType): SurfacePhysicsProfile {
  return SURFACE_PROFILES[surface] ?? SURFACE_PROFILES.asphalt;
}

/**
 * Classifies the ground surface on Circuit tracks (built-in & Track Builder).
 * Uses explicit road bounds, track theme, Track Builder biome, and weather.
 */
export function classifyCircuitSurface(
  onRoad: boolean,
  theme: TrackTheme,
  weather: WeatherPreset,
  builderBiome?: BuilderBiomePreset,
): SurfaceType {
  if (onRoad) {
    if (weather === 'snowy') return 'snow';
    if (weather === 'rainy' || weather === 'storm') return 'wet_asphalt';
    return 'asphalt';
  }

  if (weather === 'snowy') return 'snow';

  if (builderBiome) {
    switch (builderBiome) {
      case 'desert-canyon':
      case 'sunset':
      case 'coastal':
        return 'sand';
      case 'night-tarmac':
      case 'studio-concrete':
      case 'midnight':
        return 'dirt';
      case 'gp-turf':
      case 'alpine':
      case 'sakura':
        return 'grass';
    }
  }

  if (theme === 'sunset' || theme === 'coastal') return 'sand';
  if (theme === 'midnight') return 'dirt';
  return 'grass';
}

export interface OpenWorldSurfaceQuery {
  onRoad: boolean;
  onBridge: boolean;
  terrainY: number;
  zoneId: OpenWorldZoneId;
  desertWeight?: number;
  waterY?: number;
}

/**
 * Classifies the ground surface in the 7x7 km Open World using road/bridge masks,
 * water depth, biome zones, desert sandstorm field, alpine snow altitude, and weather.
 */
export function classifyOpenWorldSurface(
  sample: OpenWorldSurfaceQuery,
  weather: WeatherPreset,
): SurfaceType {
  if (sample.onRoad || sample.onBridge) {
    if (weather === 'snowy') return 'snow';
    if (weather === 'rainy' || weather === 'storm') return 'wet_asphalt';
    return 'asphalt';
  }

  const waterY = sample.waterY ?? -2.2;
  const depthBelowWater = waterY - sample.terrainY;
  if (depthBelowWater > 0.65) {
    return 'deep_water';
  }
  if (depthBelowWater > -0.25) {
    return 'shallow_water';
  }

  if (weather === 'snowy' || (sample.zoneId === 'alpine' && sample.terrainY > 22)) {
    return 'snow';
  }

  if (
    (sample.desertWeight ?? 0) > 0.32 ||
    sample.zoneId === 'sunset' ||
    (sample.zoneId === 'coastal' && sample.terrainY < 4.5)
  ) {
    return 'sand';
  }

  if (sample.zoneId === 'midnight' || sample.zoneId === 'highway') {
    return 'dirt';
  }

  return 'grass';
}
