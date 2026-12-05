import type { TrackTheme, WeatherPreset } from './types';

export interface WeatherPresetOption {
  id: WeatherPreset;
  label: string;
}

export const WEATHER_PRESETS: readonly WeatherPresetOption[] = [
  { id: 'sunny', label: 'Sunny' },
  { id: 'cloudy', label: 'Cloudy' },
  { id: 'rainy', label: 'Rainy' },
  { id: 'storm', label: 'Storm' },
  { id: 'sunset', label: 'Sunset' },
  { id: 'night', label: 'Night' },
  { id: 'foggy', label: 'Foggy' },
  { id: 'snowy', label: 'Snowy' },
] as const;

export interface EnvironmentLightingProfile {
  theme: TrackTheme;
  weather: WeatherPreset;
  skyMode: WeatherPreset;
  skyColor: number;
  skyZenithColor: number;
  cloudBaseColor: number;
  cloudHighlightColor: number;
  cloudCoverage: number;
  cloudDarkness: number;
  cloudSpeed: number;
  sunDiscIntensity: number;
  fogType: 'linear' | 'exp2';
  fogColor: number;
  fogNear: number;
  fogFar: number;
  fogDensity: number;
  terrainColor: number;
  curbPrimary: string;
  curbSecondary: string;
  ambientSky: number;
  ambientGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  sunDirection: [number, number, number];
  toneMappingExposure: number;
  roadColor: number;
  roadRoughness: number;
  roadMetalness: number;
  roadWetness: number;
  puddleIntensity: number;
  roadClearcoat: number;
  roadClearcoatRoughness: number;
  roadEnvIntensity: number;
  snowCover: number;
  lampIntensity: number;
  lampColor: number;
  headlightIntensity: number;
  floodlightIntensity: number;
  hasRain: boolean;
  rainIntensity: number;
  hasSnow: boolean;
  hasMist: boolean;
  hasLightning: boolean;
  precipitationWind: [number, number];
  mountainColor: number;
  mountainPeakColor: number;
  showStars: boolean;
  lightPostCount: number;
  skyTurbidity: number;
  skyRayleigh: number;
  skyMieCoefficient: number;
  skyMieDirectionalG: number;
  // Post-processing & cinematic color grading
  bloomIntensity: number;
  bloomThreshold: number;
  bloomRadius: number;
  contrast: number;
  brightness: number;
  saturation: number;
  vignetteDarkness: number;
  vignetteOffset: number;
}

export interface WeatherHandlingProfile {
  weather: WeatherPreset;
  gripMult: number;
  accelMult: number;
  brakeMult: number;
  steerMult: number;
  topSpeedMult: number;
  dragMult: number;
}

export function isWeatherPreset(value: unknown): value is WeatherPreset {
  return (
    value === 'sunny' ||
    value === 'cloudy' ||
    value === 'rainy' ||
    value === 'storm' ||
    value === 'sunset' ||
    value === 'night' ||
    value === 'foggy' ||
    value === 'snowy'
  );
}

export function normalizeWeatherPreset(
  value: unknown,
  fallbackTheme: TrackTheme = 'alpine',
): WeatherPreset {
  if (isWeatherPreset(value)) return value;
  return getDefaultWeatherForTheme(fallbackTheme);
}

export function isTrackTheme(value: unknown): value is TrackTheme {
  return (
    value === 'alpine' ||
    value === 'sunset' ||
    value === 'midnight' ||
    value === 'coastal' ||
    value === 'sakura'
  );
}

export function getDefaultWeatherForTheme(theme: TrackTheme): WeatherPreset {
  if (theme === 'midnight') return 'night';
  if (theme === 'sunset') return 'sunset';
  return 'sunny';
}

export function resolveWeatherHandling(weather: WeatherPreset): WeatherHandlingProfile {
  switch (weather) {
    case 'cloudy':
      return {
        weather,
        gripMult: 0.96,
        accelMult: 0.99,
        brakeMult: 0.98,
        steerMult: 1.0,
        topSpeedMult: 1.0,
        dragMult: 1.0,
      };
    case 'sunset':
      return {
        weather,
        gripMult: 0.99,
        accelMult: 1.0,
        brakeMult: 1.0,
        steerMult: 1.0,
        topSpeedMult: 1.0,
        dragMult: 1.0,
      };
    case 'night':
      return {
        weather,
        gripMult: 0.95,
        accelMult: 1.0,
        brakeMult: 0.98,
        steerMult: 1.0,
        topSpeedMult: 1.0,
        dragMult: 1.0,
      };
    case 'foggy':
      return {
        weather,
        gripMult: 0.9,
        accelMult: 0.98,
        brakeMult: 0.95,
        steerMult: 0.98,
        topSpeedMult: 0.99,
        dragMult: 1.01,
      };
    case 'rainy':
      return {
        weather,
        gripMult: 0.78,
        accelMult: 0.95,
        brakeMult: 0.88,
        steerMult: 0.96,
        topSpeedMult: 0.98,
        dragMult: 1.03,
      };
    case 'storm':
      return {
        weather,
        gripMult: 0.71,
        accelMult: 0.93,
        brakeMult: 0.83,
        steerMult: 0.94,
        topSpeedMult: 0.96,
        dragMult: 1.05,
      };
    case 'snowy':
      return {
        weather,
        gripMult: 0.68,
        accelMult: 0.92,
        brakeMult: 0.82,
        steerMult: 0.93,
        topSpeedMult: 0.96,
        dragMult: 1.06,
      };
    case 'sunny':
    default:
      return {
        weather: 'sunny',
        gripMult: 1.0,
        accelMult: 1.0,
        brakeMult: 1.0,
        steerMult: 1.0,
        topSpeedMult: 1.0,
        dragMult: 1.0,
      };
  }
}

export function resolveEnvironmentLighting(
  theme: TrackTheme,
  weather: WeatherPreset,
): EnvironmentLightingProfile {
  const isSunset = theme === 'sunset';
  const isMidnight = theme === 'midnight';
  const isCoastal = theme === 'coastal';
  const isSakura = theme === 'sakura';

  const curbPrimary = isSunset
    ? '#e65322'
    : isMidnight
      ? '#0ea5e9'
      : isCoastal
        ? '#0284c7'
        : isSakura
          ? '#ec4899'
          : '#dc2626';
  const curbSecondary = '#f8fafc';

  const lampColor = isMidnight
    ? 0xd6f2ff
    : isSakura
      ? 0xffdfc4
      : isCoastal
        ? 0xfff1cc
        : 0xffe0a3;

  if (weather === 'storm') {
    return {
      theme,
      weather,
      skyMode: 'storm',
      skyColor: isSunset ? 0x262633 : isMidnight ? 0x101826 : 0x1c2736,
      skyZenithColor: isSunset ? 0x0e0f17 : isMidnight ? 0x060a12 : 0x0b121c,
      cloudBaseColor: 0x0c131c,
      cloudHighlightColor: 0x3b4d61,
      cloudCoverage: 0.98,
      cloudDarkness: 0.92,
      cloudSpeed: 0.042,
      sunDiscIntensity: 0.12,
      fogType: 'exp2',
      fogColor: isSunset ? 0x2b2d3b : isMidnight ? 0x151f2e : 0x233140,
      fogNear: 32,
      fogFar: 185,
      fogDensity: 0.0086,
      terrainColor: isSunset ? 0x736866 : isMidnight ? 0x566478 : 0x61706b,
      curbPrimary,
      curbSecondary,
      ambientSky: 0x4b6078,
      ambientGround: 0x10161e,
      hemiIntensity: 0.44,
      sunColor: 0x8da6c2,
      sunIntensity: 0.56,
      sunDirection: [0.32, 0.54, 0.44],
      toneMappingExposure: 0.9,
      roadColor: 0x7f8e9e,
      roadRoughness: 0.09,
      roadMetalness: 0.44,
      roadWetness: 1.0,
      puddleIntensity: 1.0,
      roadClearcoat: 1.0,
      roadClearcoatRoughness: 0.05,
      roadEnvIntensity: 1.9,
      snowCover: 0,
      lampIntensity: 1.15,
      lampColor,
      headlightIntensity: 1.8,
      floodlightIntensity: 1.55,
      hasRain: true,
      rainIntensity: 1.0,
      hasSnow: false,
      hasMist: true,
      hasLightning: true,
      precipitationWind: [-8.5, -4.2],
      mountainColor: 0x131c26,
      mountainPeakColor: 0x2e3e4f,
      showStars: false,
      lightPostCount: 30,
      skyTurbidity: 10,
      skyRayleigh: 1.4,
      skyMieCoefficient: 0.015,
      skyMieDirectionalG: 0.68,
      bloomIntensity: 0.52,
      bloomThreshold: 0.82,
      bloomRadius: 0.62,
      contrast: 0.14,
      brightness: -0.02,
      saturation: 0.04,
      vignetteDarkness: 0.46,
      vignetteOffset: 0.34,
    };
  }

  if (weather === 'rainy') {
    return {
      theme,
      weather,
      skyMode: 'rainy',
      skyColor: isSunset ? 0x353545 : isMidnight ? 0x172436 : isCoastal ? 0x26394d : isSakura ? 0x2e3145 : 0x263647,
      skyZenithColor: isSunset ? 0x171822 : isMidnight ? 0x09101c : isCoastal ? 0x111d2b : isSakura ? 0x161724 : 0x111b26,
      cloudBaseColor: 0x131d29,
      cloudHighlightColor: 0x5c7287,
      cloudCoverage: 0.94,
      cloudDarkness: 0.72,
      cloudSpeed: 0.028,
      sunDiscIntensity: 0.22,
      fogType: 'linear',
      fogColor: isSunset ? 0x424252 : isMidnight ? 0x202e40 : isCoastal ? 0x32485c : isSakura ? 0x3c3f54 : 0x324557,
      fogNear: 52,
      fogFar: 255,
      fogDensity: 0.0056,
      terrainColor: isSunset ? 0x877b76 : isMidnight ? 0x67788f : isCoastal ? 0x778996 : isSakura ? 0x857b8f : 0x76877b,
      curbPrimary,
      curbSecondary,
      ambientSky: isSunset ? 0x6d7d94 : 0x5f7896,
      ambientGround: isSunset ? 0x211b1b : 0x141d26,
      hemiIntensity: 0.52,
      sunColor: 0xa4bdd9,
      sunIntensity: 0.86,
      sunDirection: [0.35, 0.58, 0.42],
      toneMappingExposure: 0.93,
      roadColor: 0x9aa8b8,
      roadRoughness: 0.13,
      roadMetalness: 0.38,
      roadWetness: 0.94,
      puddleIntensity: 0.88,
      roadClearcoat: 1.0,
      roadClearcoatRoughness: 0.08,
      roadEnvIntensity: 1.75,
      snowCover: 0,
      lampIntensity: 1.0,
      lampColor,
      headlightIntensity: 1.35,
      floodlightIntensity: 1.15,
      hasRain: true,
      rainIntensity: 0.72,
      hasSnow: false,
      hasMist: true,
      hasLightning: true,
      precipitationWind: [-5.5, -2.8],
      mountainColor: isSunset ? 0x26242e : 0x1c2a38,
      mountainPeakColor: 0x3f5366,
      showStars: false,
      lightPostCount: 28,
      skyTurbidity: 9,
      skyRayleigh: 1.3,
      skyMieCoefficient: 0.012,
      skyMieDirectionalG: 0.7,
      bloomIntensity: 0.42,
      bloomThreshold: 0.84,
      bloomRadius: 0.56,
      contrast: 0.12,
      brightness: -0.015,
      saturation: 0.05,
      vignetteDarkness: 0.4,
      vignetteOffset: 0.36,
    };
  }

  if (weather === 'cloudy') {
    return {
      theme,
      weather,
      skyMode: 'cloudy',
      skyColor: isSunset ? 0x665e66 : isMidnight ? 0x3b4a61 : isCoastal ? 0x5a738a : isSakura ? 0x6a677d : 0x5d6e80,
      skyZenithColor: isSunset ? 0x31303b : isMidnight ? 0x1a2333 : isCoastal ? 0x2b3c4d : isSakura ? 0x353447 : 0x2a3745,
      cloudBaseColor: isSunset ? 0x322e38 : 0x2a3542,
      cloudHighlightColor: isSunset ? 0xc4b8b5 : 0xc5d0db,
      cloudCoverage: 0.84,
      cloudDarkness: 0.5,
      cloudSpeed: 0.018,
      sunDiscIntensity: 0.38,
      fogType: 'linear',
      fogColor: isSunset ? 0x756d73 : isMidnight ? 0x47556b : isCoastal ? 0x6d8499 : isSakura ? 0x7d7a91 : 0x708091,
      fogNear: 95,
      fogFar: 390,
      fogDensity: 0.0028,
      terrainColor: isSunset ? 0xa39387 : isMidnight ? 0x8192a6 : isCoastal ? 0x95a5b0 : isSakura ? 0xa69cb0 : 0x8fa190,
      curbPrimary,
      curbSecondary,
      ambientSky: isSunset ? 0x989cad : 0x8fa6bd,
      ambientGround: isSunset ? 0x2e2420 : 0x1e2630,
      hemiIntensity: 0.56,
      sunColor: 0xd8e2ec,
      sunIntensity: 1.18,
      sunDirection: [0.42, 0.56, 0.45],
      toneMappingExposure: 0.96,
      roadColor: 0xc2cbd6,
      roadRoughness: 0.4,
      roadMetalness: 0.18,
      roadWetness: 0.25,
      puddleIntensity: 0.18,
      roadClearcoat: 0.35,
      roadClearcoatRoughness: 0.28,
      roadEnvIntensity: 1.15,
      snowCover: 0,
      lampIntensity: isMidnight ? 0.85 : 0.36,
      lampColor,
      headlightIntensity: isMidnight ? 0.9 : 0.25,
      floodlightIntensity: isMidnight ? 0.8 : 0.25,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-2.5, -1.5],
      mountainColor: isSunset ? 0x3f3638 : isCoastal ? 0x354757 : 0x313e4a,
      mountainPeakColor: isSunset ? 0x695f63 : 0x6b7c8a,
      showStars: false,
      lightPostCount: 20,
      skyTurbidity: 7,
      skyRayleigh: 1.1,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.72,
      bloomIntensity: 0.28,
      bloomThreshold: 0.88,
      bloomRadius: 0.48,
      contrast: 0.09,
      brightness: -0.01,
      saturation: 0.02,
      vignetteDarkness: 0.34,
      vignetteOffset: 0.38,
    };
  }

  if (weather === 'sunset') {
    return {
      theme,
      weather,
      skyMode: 'sunset',
      skyColor: isMidnight ? 0xc25d40 : 0xe87b43,
      skyZenithColor: isMidnight ? 0x1b244a : 0x1d4078,
      cloudBaseColor: 0x703940,
      cloudHighlightColor: 0xffc680,
      cloudCoverage: 0.52,
      cloudDarkness: 0.28,
      cloudSpeed: 0.012,
      sunDiscIntensity: 1.85,
      fogType: 'linear',
      fogColor: isMidnight ? 0x8f5348 : 0xd67c54,
      fogNear: 145,
      fogFar: 520,
      fogDensity: 0.0022,
      terrainColor: 0xebdcd1,
      curbPrimary: '#f97316',
      curbSecondary,
      ambientSky: 0xffa870,
      ambientGround: 0x3d2219,
      hemiIntensity: 0.56,
      sunColor: 0xffb36b,
      sunIntensity: 2.25,
      sunDirection: [0.76, 0.16, 0.42],
      toneMappingExposure: 1.0,
      roadColor: 0xd1bdb4,
      roadRoughness: 0.48,
      roadMetalness: 0.16,
      roadWetness: 0.22,
      puddleIntensity: 0.14,
      roadClearcoat: 0.32,
      roadClearcoatRoughness: 0.28,
      roadEnvIntensity: 1.22,
      snowCover: 0,
      lampIntensity: 0.52,
      lampColor: 0xffcfa1,
      headlightIntensity: 0.65,
      floodlightIntensity: 0.45,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-1.4, -0.6],
      mountainColor: 0x5c3329,
      mountainPeakColor: 0xd1865e,
      showStars: false,
      lightPostCount: 16,
      skyTurbidity: 6.4,
      skyRayleigh: 2.4,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.86,
      bloomIntensity: 0.46,
      bloomThreshold: 0.83,
      bloomRadius: 0.6,
      contrast: 0.12,
      brightness: -0.01,
      saturation: 0.12,
      vignetteDarkness: 0.36,
      vignetteOffset: 0.37,
    };
  }

  if (weather === 'night') {
    return {
      theme,
      weather,
      skyMode: 'night',
      skyColor: isSunset ? 0x161b33 : isSakura ? 0x161c36 : 0x0f1a30,
      skyZenithColor: 0x03060f,
      cloudBaseColor: 0x0a101d,
      cloudHighlightColor: 0x263959,
      cloudCoverage: 0.42,
      cloudDarkness: 0.68,
      cloudSpeed: 0.01,
      sunDiscIntensity: 0.9,
      fogType: 'exp2',
      fogColor: isSakura ? 0x161a30 : 0x0e182b,
      fogNear: 80,
      fogFar: 340,
      fogDensity: 0.0036,
      terrainColor: 0x62728a,
      curbPrimary: isMidnight ? '#0ea5e9' : curbPrimary,
      curbSecondary,
      ambientSky: 0x3b537a,
      ambientGround: 0x0d121c,
      hemiIntensity: 0.42,
      sunColor: 0x9ec0f0,
      sunIntensity: 0.54,
      sunDirection: [-0.45, 0.56, -0.48],
      toneMappingExposure: 0.98,
      roadColor: 0x9eb0c4,
      roadRoughness: 0.28,
      roadMetalness: 0.28,
      roadWetness: 0.52,
      puddleIntensity: 0.36,
      roadClearcoat: 0.55,
      roadClearcoatRoughness: 0.18,
      roadEnvIntensity: 1.35,
      snowCover: 0,
      lampIntensity: 1.35,
      lampColor: isMidnight ? 0xd9f4ff : 0xffe2ab,
      headlightIntensity: 2.15,
      floodlightIntensity: 1.85,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-0.8, -0.4],
      mountainColor: 0x101829,
      mountainPeakColor: 0x2a3b59,
      showStars: true,
      lightPostCount: 30,
      skyTurbidity: 2.0,
      skyRayleigh: 0.65,
      skyMieCoefficient: 0.004,
      skyMieDirectionalG: 0.72,
      bloomIntensity: 0.62,
      bloomThreshold: 0.78,
      bloomRadius: 0.64,
      contrast: 0.15,
      brightness: 0.0,
      saturation: 0.08,
      vignetteDarkness: 0.48,
      vignetteOffset: 0.33,
    };
  }

  if (weather === 'foggy') {
    return {
      theme,
      weather,
      skyMode: 'foggy',
      skyColor: isSunset ? 0x87838a : isMidnight ? 0x66768a : isCoastal ? 0x8091a1 : isSakura ? 0x918a9c : 0x8291a1,
      skyZenithColor: isSunset ? 0x646470 : isMidnight ? 0x485669 : isCoastal ? 0x5d7082 : isSakura ? 0x6e6a7d : 0x627182,
      cloudBaseColor: 0x5d6c7d,
      cloudHighlightColor: 0xc8d4de,
      cloudCoverage: 0.82,
      cloudDarkness: 0.35,
      cloudSpeed: 0.01,
      sunDiscIntensity: 0.45,
      fogType: 'exp2',
      fogColor: isSunset ? 0x918d96 : isMidnight ? 0x6f7f94 : isCoastal ? 0x899aa8 : isSakura ? 0x9992a6 : 0x8c9ba8,
      fogNear: 20,
      fogFar: 135,
      fogDensity: 0.0138,
      terrainColor: isSunset ? 0xa39792 : isMidnight ? 0x7d8c9e : isCoastal ? 0x94a3b0 : isSakura ? 0xa69cab : 0x92a199,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xb0c0d1,
      ambientGround: 0x26303b,
      hemiIntensity: 0.66,
      sunColor: 0xdce6f2,
      sunIntensity: 0.68,
      sunDirection: [0.3, 0.52, 0.48],
      toneMappingExposure: 0.94,
      roadColor: 0x9eaab8,
      roadRoughness: 0.24,
      roadMetalness: 0.26,
      roadWetness: 0.68,
      puddleIntensity: 0.48,
      roadClearcoat: 0.72,
      roadClearcoatRoughness: 0.16,
      roadEnvIntensity: 1.4,
      snowCover: 0,
      lampIntensity: 1.05,
      lampColor: 0xfff0c4,
      headlightIntensity: 1.5,
      floodlightIntensity: 1.2,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: true,
      hasLightning: false,
      precipitationWind: [-1.2, -0.8],
      mountainColor: 0x52616e,
      mountainPeakColor: 0x7e8d9c,
      showStars: false,
      lightPostCount: 28,
      skyTurbidity: 10,
      skyRayleigh: 0.9,
      skyMieCoefficient: 0.015,
      skyMieDirectionalG: 0.65,
      bloomIntensity: 0.36,
      bloomThreshold: 0.85,
      bloomRadius: 0.56,
      contrast: 0.06,
      brightness: -0.01,
      saturation: -0.04,
      vignetteDarkness: 0.36,
      vignetteOffset: 0.36,
    };
  }

  if (weather === 'snowy') {
    return {
      theme,
      weather,
      skyMode: 'snowy',
      skyColor: isSunset ? 0x96a8bd : isMidnight ? 0x6f86a1 : isCoastal ? 0x8aa4bd : isSakura ? 0x9ea8c2 : 0x91acc9,
      skyZenithColor: isSunset ? 0x486285 : isMidnight ? 0x334a69 : isCoastal ? 0x3c608a : isSakura ? 0x4c628c : 0x3c6391,
      cloudBaseColor: 0x5a7391,
      cloudHighlightColor: 0xe6effa,
      cloudCoverage: 0.8,
      cloudDarkness: 0.24,
      cloudSpeed: 0.022,
      sunDiscIntensity: 0.55,
      fogType: 'exp2',
      fogColor: isSunset ? 0xaab9cc : isMidnight ? 0x869db5 : isCoastal ? 0xa3b9cf : isSakura ? 0xb5bdd4 : 0xaec6de,
      fogNear: 45,
      fogFar: 260,
      fogDensity: 0.0054,
      terrainColor: 0xe1ebf7,
      curbPrimary,
      curbSecondary: '#f8fafc',
      ambientSky: 0xcce0f7,
      ambientGround: 0x4b5e73,
      hemiIntensity: 0.72,
      sunColor: 0xf2f7ff,
      sunIntensity: 1.48,
      sunDirection: [0.46, 0.44, 0.52],
      toneMappingExposure: 0.98,
      roadColor: 0xcad9eb,
      roadRoughness: 0.42,
      roadMetalness: 0.14,
      roadWetness: 0.26,
      puddleIntensity: 0.16,
      roadClearcoat: 0.35,
      roadClearcoatRoughness: 0.32,
      roadEnvIntensity: 1.1,
      snowCover: 1.0,
      lampIntensity: isMidnight ? 0.95 : 0.65,
      lampColor: 0xffe8ba,
      headlightIntensity: 0.85,
      floodlightIntensity: 0.7,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: true,
      hasMist: true,
      hasLightning: false,
      precipitationWind: [-6.8, -3.2],
      mountainColor: 0x6f859e,
      mountainPeakColor: 0xeaf2fc,
      showStars: false,
      lightPostCount: 22,
      skyTurbidity: 4.5,
      skyRayleigh: 1.2,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.78,
      bloomIntensity: 0.32,
      bloomThreshold: 0.88,
      bloomRadius: 0.48,
      contrast: 0.09,
      brightness: -0.01,
      saturation: 0.02,
      vignetteDarkness: 0.32,
      vignetteOffset: 0.38,
    };
  }

  // weather === 'sunny'
  if (isSunset) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0xe08951,
      skyZenithColor: 0x225599,
      cloudBaseColor: 0xb36c59,
      cloudHighlightColor: 0xffdfad,
      cloudCoverage: 0.42,
      cloudDarkness: 0.18,
      cloudSpeed: 0.011,
      sunDiscIntensity: 1.35,
      fogType: 'linear',
      fogColor: 0xd98f62,
      fogNear: 165,
      fogFar: 560,
      fogDensity: 0.0014,
      terrainColor: 0xf0e5dc,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xf7a874,
      ambientGround: 0x4a291a,
      hemiIntensity: 0.58,
      sunColor: 0xffcf94,
      sunIntensity: 2.35,
      sunDirection: [0.64, 0.24, 0.48],
      toneMappingExposure: 1.0,
      roadColor: 0xdad0cb,
      roadRoughness: 0.5,
      roadMetalness: 0.14,
      roadWetness: 0.16,
      puddleIntensity: 0.06,
      roadClearcoat: 0.28,
      roadClearcoatRoughness: 0.32,
      roadEnvIntensity: 1.12,
      snowCover: 0,
      lampIntensity: 0.18,
      lampColor,
      headlightIntensity: 0.2,
      floodlightIntensity: 0.15,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [0, 0],
      mountainColor: 0x7a442d,
      mountainPeakColor: 0xc98a63,
      showStars: false,
      lightPostCount: 12,
      skyTurbidity: 5.8,
      skyRayleigh: 2.2,
      skyMieCoefficient: 0.006,
      skyMieDirectionalG: 0.84,
      bloomIntensity: 0.34,
      bloomThreshold: 0.86,
      bloomRadius: 0.52,
      contrast: 0.11,
      brightness: -0.01,
      saturation: 0.1,
      vignetteDarkness: 0.32,
      vignetteOffset: 0.39,
    };
  }

  if (isCoastal) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0x5ab2eb,
      skyZenithColor: 0x0e4c9c,
      cloudBaseColor: 0xa6c4de,
      cloudHighlightColor: 0xffffff,
      cloudCoverage: 0.36,
      cloudDarkness: 0.12,
      cloudSpeed: 0.012,
      sunDiscIntensity: 1.15,
      fogType: 'linear',
      fogColor: 0x99cef2,
      fogNear: 180,
      fogFar: 580,
      fogDensity: 0.0011,
      terrainColor: 0xf2f4f0,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xbce3fc,
      ambientGround: 0x3b352a,
      hemiIntensity: 0.58,
      sunColor: 0xfff3db,
      sunIntensity: 2.45,
      sunDirection: [0.46, 0.44, 0.52],
      toneMappingExposure: 1.0,
      roadColor: 0xdce2e8,
      roadRoughness: 0.48,
      roadMetalness: 0.14,
      roadWetness: 0.14,
      puddleIntensity: 0.05,
      roadClearcoat: 0.28,
      roadClearcoatRoughness: 0.32,
      roadEnvIntensity: 1.15,
      snowCover: 0,
      lampIntensity: 0,
      lampColor,
      headlightIntensity: 0,
      floodlightIntensity: 0,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [0, 0],
      mountainColor: 0x3e5b6b,
      mountainPeakColor: 0xb5cfe0,
      showStars: false,
      lightPostCount: 14,
      skyTurbidity: 1.9,
      skyRayleigh: 0.92,
      skyMieCoefficient: 0.0028,
      skyMieDirectionalG: 0.74,
      bloomIntensity: 0.28,
      bloomThreshold: 0.88,
      bloomRadius: 0.46,
      contrast: 0.1,
      brightness: -0.01,
      saturation: 0.09,
      vignetteDarkness: 0.3,
      vignetteOffset: 0.4,
    };
  }

  if (isSakura) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0xe3b3cc,
      skyZenithColor: 0x225199,
      cloudBaseColor: 0xbfa9c9,
      cloudHighlightColor: 0xfff2f8,
      cloudCoverage: 0.4,
      cloudDarkness: 0.14,
      cloudSpeed: 0.01,
      sunDiscIntensity: 1.1,
      fogType: 'linear',
      fogColor: 0xd9bad0,
      fogNear: 165,
      fogFar: 540,
      fogDensity: 0.0012,
      terrainColor: 0xf2ecf0,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xf5cfe1,
      ambientGround: 0x2d2730,
      hemiIntensity: 0.56,
      sunColor: 0xffe8d6,
      sunIntensity: 2.3,
      sunDirection: [0.58, 0.3, 0.46],
      toneMappingExposure: 0.98,
      roadColor: 0xdad6de,
      roadRoughness: 0.5,
      roadMetalness: 0.14,
      roadWetness: 0.14,
      puddleIntensity: 0.05,
      roadClearcoat: 0.26,
      roadClearcoatRoughness: 0.32,
      roadEnvIntensity: 1.12,
      snowCover: 0,
      lampIntensity: 0,
      lampColor,
      headlightIntensity: 0,
      floodlightIntensity: 0,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [0, 0],
      mountainColor: 0x4b4059,
      mountainPeakColor: 0xd8cee0,
      showStars: false,
      lightPostCount: 14,
      skyTurbidity: 4.1,
      skyRayleigh: 1.65,
      skyMieCoefficient: 0.0045,
      skyMieDirectionalG: 0.8,
      bloomIntensity: 0.3,
      bloomThreshold: 0.87,
      bloomRadius: 0.48,
      contrast: 0.1,
      brightness: -0.01,
      saturation: 0.08,
      vignetteDarkness: 0.3,
      vignetteOffset: 0.4,
    };
  }

  // Alpine or Midnight Track under Sunny preset
  return {
    theme,
    weather,
    skyMode: 'sunny',
    skyColor: 0x5299e3,
    skyZenithColor: 0x0f4799,
    cloudBaseColor: 0xa7c0d9,
    cloudHighlightColor: 0xffffff,
    cloudCoverage: 0.38,
    cloudDarkness: 0.12,
    cloudSpeed: 0.012,
    sunDiscIntensity: 1.15,
    fogType: 'linear',
    fogColor: 0x8dbce8,
    fogNear: 170,
    fogFar: 560,
    fogDensity: 0.0011,
    terrainColor: 0xf0f2ee,
    curbPrimary,
    curbSecondary,
    ambientSky: 0xb2d8fa,
    ambientGround: isMidnight ? 0x243040 : 0x293824,
    hemiIntensity: 0.56,
    sunColor: 0xfff2db,
    sunIntensity: 2.4,
    sunDirection: [0.48, 0.44, 0.52],
    toneMappingExposure: 0.99,
    roadColor: 0xd8dee6,
    roadRoughness: 0.48,
    roadMetalness: 0.14,
    roadWetness: 0.15,
    puddleIntensity: 0.05,
    roadClearcoat: 0.28,
    roadClearcoatRoughness: 0.32,
    roadEnvIntensity: 1.15,
    snowCover: 0,
    lampIntensity: 0,
    lampColor,
    headlightIntensity: 0,
    floodlightIntensity: 0,
    hasRain: false,
    rainIntensity: 0,
    hasSnow: false,
    hasMist: false,
    hasLightning: false,
    precipitationWind: [0, 0],
    mountainColor: isMidnight ? 0x2f4054 : 0x324739,
    mountainPeakColor: 0xdfe9f5,
    showStars: false,
    lightPostCount: 14,
    skyTurbidity: 2.2,
    skyRayleigh: 1.05,
    skyMieCoefficient: 0.003,
    skyMieDirectionalG: 0.76,
    bloomIntensity: 0.28,
    bloomThreshold: 0.88,
    bloomRadius: 0.46,
    contrast: 0.11,
    brightness: -0.01,
    saturation: 0.08,
    vignetteDarkness: 0.3,
    vignetteOffset: 0.4,
  };
}

export type AmbientAudioMode =
  | 'breeze'
  | 'wind_gust'
  | 'rain_storm'
  | 'night_crickets'
  | 'fog_hush'
  | 'blizzard_wind';
export type AmbientEventKind = 'none' | 'thunder' | 'wind_howl' | 'crickets';

export interface AmbientAudioProfile {
  weather: WeatherPreset;
  mode: AmbientAudioMode;
  bedVolume: number;
  bedFilterType: 'bandpass' | 'lowpass';
  bedFilterFreq: number;
  bedFilterQ: number;
  eventKind: AmbientEventKind;
  eventMinIntervalMs: number;
  eventMaxIntervalMs: number;
}

export function resolveAmbientAudioProfile(weather: WeatherPreset): AmbientAudioProfile {
  if (weather === 'storm') {
    return {
      weather,
      mode: 'rain_storm',
      bedVolume: 0.135,
      bedFilterType: 'lowpass',
      bedFilterFreq: 1850,
      bedFilterQ: 0.5,
      eventKind: 'thunder',
      eventMinIntervalMs: 3800,
      eventMaxIntervalMs: 8500,
    };
  }
  if (weather === 'rainy') {
    return {
      weather,
      mode: 'rain_storm',
      bedVolume: 0.105,
      bedFilterType: 'lowpass',
      bedFilterFreq: 1550,
      bedFilterQ: 0.55,
      eventKind: 'thunder',
      eventMinIntervalMs: 6500,
      eventMaxIntervalMs: 13000,
    };
  }
  if (weather === 'cloudy') {
    return {
      weather,
      mode: 'wind_gust',
      bedVolume: 0.042,
      bedFilterType: 'bandpass',
      bedFilterFreq: 620,
      bedFilterQ: 0.9,
      eventKind: 'none',
      eventMinIntervalMs: 0,
      eventMaxIntervalMs: 0,
    };
  }
  if (weather === 'night') {
    return {
      weather,
      mode: 'night_crickets',
      bedVolume: 0.024,
      bedFilterType: 'lowpass',
      bedFilterFreq: 380,
      bedFilterQ: 0.7,
      eventKind: 'crickets',
      eventMinIntervalMs: 3200,
      eventMaxIntervalMs: 7500,
    };
  }
  if (weather === 'sunset') {
    return {
      weather,
      mode: 'breeze',
      bedVolume: 0.025,
      bedFilterType: 'bandpass',
      bedFilterFreq: 500,
      bedFilterQ: 0.85,
      eventKind: 'none',
      eventMinIntervalMs: 0,
      eventMaxIntervalMs: 0,
    };
  }
  if (weather === 'foggy') {
    return {
      weather,
      mode: 'fog_hush',
      bedVolume: 0.036,
      bedFilterType: 'lowpass',
      bedFilterFreq: 310,
      bedFilterQ: 0.75,
      eventKind: 'none',
      eventMinIntervalMs: 0,
      eventMaxIntervalMs: 0,
    };
  }
  if (weather === 'snowy') {
    return {
      weather,
      mode: 'blizzard_wind',
      bedVolume: 0.068,
      bedFilterType: 'bandpass',
      bedFilterFreq: 780,
      bedFilterQ: 1.35,
      eventKind: 'wind_howl',
      eventMinIntervalMs: 4500,
      eventMaxIntervalMs: 9500,
    };
  }
  return {
    weather: 'sunny',
    mode: 'breeze',
    bedVolume: 0.022,
    bedFilterType: 'bandpass',
    bedFilterFreq: 480,
    bedFilterQ: 0.85,
    eventKind: 'none',
    eventMinIntervalMs: 0,
    eventMaxIntervalMs: 0,
  };
}

export function computeNextAmbientDelayMs(
  profile: AmbientAudioProfile,
  rand = Math.random(),
): number {
  if (profile.eventKind === 'none' || profile.eventMaxIntervalMs <= 0) {
    return 0;
  }
  const r = Math.max(0, Math.min(1, Number.isFinite(rand) ? rand : 0.5));
  const min = Math.max(250, profile.eventMinIntervalMs);
  const max = Math.max(min, profile.eventMaxIntervalMs);
  return Math.round(min + (max - min) * r);
}
