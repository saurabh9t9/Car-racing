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
  envMapIntensity: number;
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
      skyColor: isSunset ? 0x1d1e2b : isMidnight ? 0x0b121f : 0x141e2b,
      skyZenithColor: isSunset ? 0x090a12 : isMidnight ? 0x04070d : 0x070d14,
      cloudBaseColor: 0x080d14,
      cloudHighlightColor: 0x2c3c4f,
      cloudCoverage: 0.98,
      cloudDarkness: 0.94,
      cloudSpeed: 0.042,
      sunDiscIntensity: 0.08,
      fogType: 'exp2',
      fogColor: isSunset ? 0x202230 : isMidnight ? 0x0f1724 : 0x182430,
      fogNear: 36,
      fogFar: 205,
      fogDensity: 0.0078,
      terrainColor: isSunset ? 0x5c514f : isMidnight ? 0x435061 : 0x4c5c56,
      curbPrimary,
      curbSecondary,
      ambientSky: 0x4b6582,
      ambientGround: 0x161f2b,
      hemiIntensity: 0.5,
      sunColor: 0x91acc9,
      sunIntensity: 0.9,
      sunDirection: [0.36, 0.48, 0.44],
      envMapIntensity: 0.42,
      toneMappingExposure: 0.98,
      roadColor: 0x626f80,
      roadRoughness: 0.16,
      roadMetalness: 0.34,
      roadWetness: 0.95,
      puddleIntensity: 0.94,
      roadClearcoat: 0.85,
      roadClearcoatRoughness: 0.08,
      roadEnvIntensity: 0.82,
      snowCover: 0,
      lampIntensity: 1.25,
      lampColor,
      headlightIntensity: 1.9,
      floodlightIntensity: 1.65,
      hasRain: true,
      rainIntensity: 1.0,
      hasSnow: false,
      hasMist: true,
      hasLightning: true,
      precipitationWind: [-8.5, -4.2],
      mountainColor: 0x0e151f,
      mountainPeakColor: 0x243342,
      showStars: false,
      lightPostCount: 30,
      skyTurbidity: 10,
      skyRayleigh: 1.4,
      skyMieCoefficient: 0.015,
      skyMieDirectionalG: 0.68,
      bloomIntensity: 0.32,
      bloomThreshold: 0.88,
      bloomRadius: 0.52,
      contrast: 0.2,
      brightness: 0.0,
      saturation: 0.1,
      vignetteDarkness: 0.3,
      vignetteOffset: 0.42,
    };
  }

  if (weather === 'rainy') {
    return {
      theme,
      weather,
      skyMode: 'rainy',
      skyColor: isSunset ? 0x282938 : isMidnight ? 0x111c2b : isCoastal ? 0x1d2e40 : isSakura ? 0x232638 : 0x1d2b3b,
      skyZenithColor: isSunset ? 0x11121c : isMidnight ? 0x060c17 : isCoastal ? 0x0b1521 : isSakura ? 0x0f111c : 0x0b141f,
      cloudBaseColor: 0x0e1621,
      cloudHighlightColor: 0x4b6075,
      cloudCoverage: 0.94,
      cloudDarkness: 0.78,
      cloudSpeed: 0.028,
      sunDiscIntensity: 0.16,
      fogType: 'linear',
      fogColor: isSunset ? 0x333442 : isMidnight ? 0x182436 : isCoastal ? 0x263a4d : isSakura ? 0x2f3245 : 0x263747,
      fogNear: 58,
      fogFar: 270,
      fogDensity: 0.0048,
      terrainColor: isSunset ? 0x70635d : isMidnight ? 0x526175 : isCoastal ? 0x5f717d : isSakura ? 0x6e6478 : 0x5d6e62,
      curbPrimary,
      curbSecondary,
      ambientSky: isSunset ? 0x6f819c : 0x627e9e,
      ambientGround: isSunset ? 0x241b1a : 0x1a2533,
      hemiIntensity: 0.56,
      sunColor: 0xaac4e0,
      sunIntensity: 1.25,
      sunDirection: [0.4, 0.5, 0.44],
      envMapIntensity: 0.46,
      toneMappingExposure: 0.98,
      roadColor: 0x707d8e,
      roadRoughness: 0.22,
      roadMetalness: 0.3,
      roadWetness: 0.85,
      puddleIntensity: 0.76,
      roadClearcoat: 0.8,
      roadClearcoatRoughness: 0.12,
      roadEnvIntensity: 0.76,
      snowCover: 0,
      lampIntensity: 1.1,
      lampColor,
      headlightIntensity: 1.45,
      floodlightIntensity: 1.25,
      hasRain: true,
      rainIntensity: 0.72,
      hasSnow: false,
      hasMist: true,
      hasLightning: true,
      precipitationWind: [-5.5, -2.8],
      mountainColor: isSunset ? 0x1f1d26 : 0x152230,
      mountainPeakColor: 0x344759,
      showStars: false,
      lightPostCount: 28,
      skyTurbidity: 9,
      skyRayleigh: 1.3,
      skyMieCoefficient: 0.012,
      skyMieDirectionalG: 0.7,
      bloomIntensity: 0.26,
      bloomThreshold: 0.9,
      bloomRadius: 0.48,
      contrast: 0.19,
      brightness: 0.0,
      saturation: 0.12,
      vignetteDarkness: 0.28,
      vignetteOffset: 0.42,
    };
  }

  if (weather === 'cloudy') {
    return {
      theme,
      weather,
      skyMode: 'cloudy',
      skyColor: isSunset ? 0x544d57 : isMidnight ? 0x2d3b52 : isCoastal ? 0x48627a : isSakura ? 0x59566e : 0x4b5d70,
      skyZenithColor: isSunset ? 0x22212e : isMidnight ? 0x111a29 : isCoastal ? 0x1d2f42 : isSakura ? 0x252538 : 0x1d2b3a,
      cloudBaseColor: isSunset ? 0x26232e : 0x1f2a38,
      cloudHighlightColor: isSunset ? 0xb3a5a1 : 0xb3c0cf,
      cloudCoverage: 0.84,
      cloudDarkness: 0.58,
      cloudSpeed: 0.018,
      sunDiscIntensity: 0.32,
      fogType: 'linear',
      fogColor: isSunset ? 0x615961 : isMidnight ? 0x38465c : isCoastal ? 0x597087 : isSakura ? 0x69667d : 0x5c6d80,
      fogNear: 110,
      fogFar: 420,
      fogDensity: 0.0022,
      terrainColor: isSunset ? 0x87776b : isMidnight ? 0x68788c : isCoastal ? 0x7b8c96 : isSakura ? 0x8a8094 : 0x758777,
      curbPrimary,
      curbSecondary,
      ambientSky: isSunset ? 0x8c93a8 : 0x849eba,
      ambientGround: isSunset ? 0x2c221d : 0x222c3a,
      hemiIntensity: 0.62,
      sunColor: 0xdfe8f2,
      sunIntensity: 1.65,
      sunDirection: [0.48, 0.48, 0.48],
      envMapIntensity: 0.34,
      toneMappingExposure: 0.98,
      roadColor: 0x9aa4b5,
      roadRoughness: 0.78,
      roadMetalness: 0.03,
      roadWetness: 0.06,
      puddleIntensity: 0.04,
      roadClearcoat: 0.1,
      roadClearcoatRoughness: 0.52,
      roadEnvIntensity: 0.26,
      snowCover: 0,
      lampIntensity: isMidnight ? 0.9 : 0.38,
      lampColor,
      headlightIntensity: isMidnight ? 0.95 : 0.25,
      floodlightIntensity: isMidnight ? 0.85 : 0.25,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-2.5, -1.5],
      mountainColor: isSunset ? 0x32292c : isCoastal ? 0x283947 : 0x24313d,
      mountainPeakColor: isSunset ? 0x594e52 : 0x586978,
      showStars: false,
      lightPostCount: 20,
      skyTurbidity: 7,
      skyRayleigh: 1.1,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.72,
      bloomIntensity: 0.18,
      bloomThreshold: 0.93,
      bloomRadius: 0.42,
      contrast: 0.18,
      brightness: 0.0,
      saturation: 0.09,
      vignetteDarkness: 0.24,
      vignetteOffset: 0.44,
    };
  }

  if (weather === 'sunset') {
    return {
      theme,
      weather,
      skyMode: 'sunset',
      skyColor: isMidnight ? 0xb54b2f : 0xe36629,
      skyZenithColor: isMidnight ? 0x0f1636 : 0x10295c,
      cloudBaseColor: 0x4f232c,
      cloudHighlightColor: 0xffb866,
      cloudCoverage: 0.5,
      cloudDarkness: 0.42,
      cloudSpeed: 0.012,
      sunDiscIntensity: 1.65,
      fogType: 'linear',
      fogColor: isMidnight ? 0x733c34 : 0xc7663e,
      fogNear: 170,
      fogFar: 580,
      fogDensity: 0.00145,
      terrainColor: 0xd1bba9,
      curbPrimary: '#f97316',
      curbSecondary,
      ambientSky: 0xeb9260,
      ambientGround: 0x362017,
      hemiIntensity: 0.56,
      sunColor: 0xffab57,
      sunIntensity: 2.65,
      sunDirection: [0.78, 0.2, -0.42],
      envMapIntensity: 0.36,
      toneMappingExposure: 0.98,
      roadColor: 0xaa9c96,
      roadRoughness: 0.88,
      roadMetalness: 0.02,
      roadWetness: 0.0,
      puddleIntensity: 0.0,
      roadClearcoat: 0.0,
      roadClearcoatRoughness: 0.65,
      roadEnvIntensity: 0.18,
      snowCover: 0,
      lampIntensity: 0.62,
      lampColor: 0xffc68f,
      headlightIntensity: 0.72,
      floodlightIntensity: 0.52,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-1.4, -0.6],
      mountainColor: 0x45221a,
      mountainPeakColor: 0xc27046,
      showStars: false,
      lightPostCount: 16,
      skyTurbidity: 6.4,
      skyRayleigh: 2.4,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.86,
      bloomIntensity: 0.26,
      bloomThreshold: 0.91,
      bloomRadius: 0.48,
      contrast: 0.22,
      brightness: 0.0,
      saturation: 0.18,
      vignetteDarkness: 0.26,
      vignetteOffset: 0.43,
    };
  }

  if (weather === 'night') {
    return {
      theme,
      weather,
      skyMode: 'night',
      skyColor: isSunset ? 0x10152b : isSakura ? 0x10162e : 0x0a1326,
      skyZenithColor: 0x02040a,
      cloudBaseColor: 0x060b14,
      cloudHighlightColor: 0x1c2d4a,
      cloudCoverage: 0.42,
      cloudDarkness: 0.76,
      cloudSpeed: 0.01,
      sunDiscIntensity: 0.85,
      fogType: 'exp2',
      fogColor: isSakura ? 0x101426 : 0x091121,
      fogNear: 90,
      fogFar: 380,
      fogDensity: 0.0029,
      terrainColor: 0x4e5d73,
      curbPrimary: isMidnight ? '#0ea5e9' : curbPrimary,
      curbSecondary,
      ambientSky: 0x3b5887,
      ambientGround: 0x12192b,
      hemiIntensity: 0.42,
      sunColor: 0x90b6ed,
      sunIntensity: 0.72,
      sunDirection: [-0.45, 0.52, -0.48],
      envMapIntensity: 0.3,
      toneMappingExposure: 1.0,
      roadColor: 0x768396,
      roadRoughness: 0.56,
      roadMetalness: 0.08,
      roadWetness: 0.16,
      puddleIntensity: 0.12,
      roadClearcoat: 0.25,
      roadClearcoatRoughness: 0.32,
      roadEnvIntensity: 0.44,
      snowCover: 0,
      lampIntensity: 1.45,
      lampColor: isMidnight ? 0xd9f4ff : 0xffdf9e,
      headlightIntensity: 2.25,
      floodlightIntensity: 1.9,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-0.8, -0.4],
      mountainColor: 0x0b1221,
      mountainPeakColor: 0x21304d,
      showStars: true,
      lightPostCount: 30,
      skyTurbidity: 2.0,
      skyRayleigh: 0.65,
      skyMieCoefficient: 0.004,
      skyMieDirectionalG: 0.72,
      bloomIntensity: 0.42,
      bloomThreshold: 0.85,
      bloomRadius: 0.54,
      contrast: 0.2,
      brightness: 0.0,
      saturation: 0.14,
      vignetteDarkness: 0.32,
      vignetteOffset: 0.41,
    };
  }

  if (weather === 'foggy') {
    return {
      theme,
      weather,
      skyMode: 'foggy',
      skyColor: isSunset ? 0x736f78 : isMidnight ? 0x526278 : isCoastal ? 0x6b7e91 : isSakura ? 0x7c768a : 0x6d7e91,
      skyZenithColor: isSunset ? 0x4f505e : isMidnight ? 0x374559 : isCoastal ? 0x495c70 : isSakura ? 0x595569 : 0x4e5e70,
      cloudBaseColor: 0x4a596b,
      cloudHighlightColor: 0xb0bfcc,
      cloudCoverage: 0.82,
      cloudDarkness: 0.45,
      cloudSpeed: 0.01,
      sunDiscIntensity: 0.36,
      fogType: 'exp2',
      fogColor: isSunset ? 0x7d7982 : isMidnight ? 0x5c6c82 : isCoastal ? 0x748799 : isSakura ? 0x857f94 : 0x778899,
      fogNear: 24,
      fogFar: 155,
      fogDensity: 0.0124,
      terrainColor: isSunset ? 0x877b75 : isMidnight ? 0x657487 : isCoastal ? 0x798996 : isSakura ? 0x8a8091 : 0x77877f,
      curbPrimary,
      curbSecondary,
      ambientSky: 0x94a7bd,
      ambientGround: 0x242e3b,
      hemiIntensity: 0.52,
      sunColor: 0xd4e0ed,
      sunIntensity: 0.98,
      sunDirection: [0.34, 0.48, 0.48],
      envMapIntensity: 0.3,
      toneMappingExposure: 0.96,
      roadColor: 0x768291,
      roadRoughness: 0.56,
      roadMetalness: 0.06,
      roadWetness: 0.42,
      puddleIntensity: 0.28,
      roadClearcoat: 0.35,
      roadClearcoatRoughness: 0.28,
      roadEnvIntensity: 0.48,
      snowCover: 0,
      lampIntensity: 1.15,
      lampColor: 0xffedc0,
      headlightIntensity: 1.55,
      floodlightIntensity: 1.25,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: false,
      hasMist: true,
      hasLightning: false,
      precipitationWind: [-1.2, -0.8],
      mountainColor: 0x414f5c,
      mountainPeakColor: 0x6a7a8a,
      showStars: false,
      lightPostCount: 28,
      skyTurbidity: 10,
      skyRayleigh: 0.9,
      skyMieCoefficient: 0.015,
      skyMieDirectionalG: 0.65,
      bloomIntensity: 0.24,
      bloomThreshold: 0.91,
      bloomRadius: 0.48,
      contrast: 0.16,
      brightness: 0.0,
      saturation: 0.03,
      vignetteDarkness: 0.38,
      vignetteOffset: 0.37,
    };
  }

  if (weather === 'snowy') {
    return {
      theme,
      weather,
      skyMode: 'snowy',
      skyColor: isSunset ? 0x7d92ab : isMidnight ? 0x58718f : isCoastal ? 0x708da8 : isSakura ? 0x8591ad : 0x7896b8,
      skyZenithColor: isSunset ? 0x334e75 : isMidnight ? 0x223857 : isCoastal ? 0x254975 : isSakura ? 0x354b78 : 0x254d7d,
      cloudBaseColor: 0x455f7d,
      cloudHighlightColor: 0xd9e6f5,
      cloudCoverage: 0.78,
      cloudDarkness: 0.36,
      cloudSpeed: 0.022,
      sunDiscIntensity: 0.48,
      fogType: 'exp2',
      fogColor: isSunset ? 0x91a3b8 : isMidnight ? 0x6f87a3 : isCoastal ? 0x8aa3bd : isSakura ? 0x9ca6bf : 0x93aec9,
      fogNear: 52,
      fogFar: 280,
      fogDensity: 0.0046,
      terrainColor: 0xcbd8e8,
      curbPrimary,
      curbSecondary: '#f8fafc',
      ambientSky: 0xb3cce8,
      ambientGround: 0x3f5266,
      hemiIntensity: 0.54,
      sunColor: 0xf0f6ff,
      sunIntensity: 2.15,
      sunDirection: [0.52, 0.38, 0.52],
      envMapIntensity: 0.34,
      toneMappingExposure: 0.95,
      roadColor: 0x8694a6,
      roadRoughness: 0.72,
      roadMetalness: 0.04,
      roadWetness: 0.12,
      puddleIntensity: 0.08,
      roadClearcoat: 0.14,
      roadClearcoatRoughness: 0.44,
      roadEnvIntensity: 0.32,
      snowCover: 1.0,
      lampIntensity: isMidnight ? 1.0 : 0.7,
      lampColor: 0xffe4b0,
      headlightIntensity: 0.9,
      floodlightIntensity: 0.75,
      hasRain: false,
      rainIntensity: 0,
      hasSnow: true,
      hasMist: true,
      hasLightning: false,
      precipitationWind: [-6.8, -3.2],
      mountainColor: 0x556c85,
      mountainPeakColor: 0xdbe7f5,
      showStars: false,
      lightPostCount: 22,
      skyTurbidity: 4.5,
      skyRayleigh: 1.2,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.78,
      bloomIntensity: 0.2,
      bloomThreshold: 0.94,
      bloomRadius: 0.44,
      contrast: 0.2,
      brightness: 0.0,
      saturation: 0.08,
      vignetteDarkness: 0.34,
      vignetteOffset: 0.38,
    };
  }

  // weather === 'sunny' — Asphalt 8 crisp high-contrast sunlit realism (bold cross-key/shadow ratio, dark matte tarmac, zero glare)
  if (isSunset) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0xe68445,
      skyZenithColor: 0x1a4da0,
      cloudBaseColor: 0x8a5248,
      cloudHighlightColor: 0xffe0a8,
      cloudCoverage: 0.46,
      cloudDarkness: 0.28,
      cloudSpeed: 0.011,
      sunDiscIntensity: 1.2,
      fogType: 'linear',
      fogColor: 0xd17e4f,
      fogNear: 210,
      fogFar: 660,
      fogDensity: 0.00085,
      terrainColor: 0xc28661,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xe39c68,
      ambientGround: 0x382217,
      hemiIntensity: 0.58,
      sunColor: 0xffc882,
      sunIntensity: 2.65,
      sunDirection: [0.76, 0.24, -0.44],
      envMapIntensity: 0.34,
      toneMappingExposure: 0.98,
      roadColor: 0xbaafa8,
      roadRoughness: 0.94,
      roadMetalness: 0.0,
      roadWetness: 0.0,
      puddleIntensity: 0.0,
      roadClearcoat: 0.0,
      roadClearcoatRoughness: 0.75,
      roadEnvIntensity: 0.14,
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
      mountainColor: 0x572a18,
      mountainPeakColor: 0xa66640,
      showStars: false,
      lightPostCount: 12,
      skyTurbidity: 5.8,
      skyRayleigh: 2.2,
      skyMieCoefficient: 0.006,
      skyMieDirectionalG: 0.84,
      bloomIntensity: 0.2,
      bloomThreshold: 0.94,
      bloomRadius: 0.44,
      contrast: 0.2,
      brightness: 0.0,
      saturation: 0.16,
      vignetteDarkness: 0.24,
      vignetteOffset: 0.44,
    };
  }

  if (isCoastal) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0x62b4f2,
      skyZenithColor: 0x1152b8,
      cloudBaseColor: 0x7a9cc2,
      cloudHighlightColor: 0xffffff,
      cloudCoverage: 0.46,
      cloudDarkness: 0.26,
      cloudSpeed: 0.012,
      sunDiscIntensity: 1.0,
      fogType: 'linear',
      fogColor: 0x7cbceb,
      fogNear: 220,
      fogFar: 680,
      fogDensity: 0.00072,
      terrainColor: 0x93b284,
      curbPrimary,
      curbSecondary,
      ambientSky: 0x8cc8f8,
      ambientGround: 0x332e24,
      hemiIntensity: 0.62,
      sunColor: 0xffefd4,
      sunIntensity: 2.7,
      sunDirection: [-0.72, 0.5, -0.44],
      envMapIntensity: 0.34,
      toneMappingExposure: 0.98,
      roadColor: 0xb6c0cf,
      roadRoughness: 0.94,
      roadMetalness: 0.0,
      roadWetness: 0.0,
      puddleIntensity: 0.0,
      roadClearcoat: 0.0,
      roadClearcoatRoughness: 0.75,
      roadEnvIntensity: 0.14,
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
      mountainColor: 0x243d4c,
      mountainPeakColor: 0x8ba9bd,
      showStars: false,
      lightPostCount: 14,
      skyTurbidity: 1.9,
      skyRayleigh: 0.92,
      skyMieCoefficient: 0.0028,
      skyMieDirectionalG: 0.74,
      bloomIntensity: 0.16,
      bloomThreshold: 0.95,
      bloomRadius: 0.4,
      contrast: 0.2,
      brightness: 0.0,
      saturation: 0.16,
      vignetteDarkness: 0.22,
      vignetteOffset: 0.44,
    };
  }

  if (isSakura) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0xdfa3c2,
      skyZenithColor: 0x1d54b0,
      cloudBaseColor: 0x947ea8,
      cloudHighlightColor: 0xfff3f9,
      cloudCoverage: 0.48,
      cloudDarkness: 0.26,
      cloudSpeed: 0.01,
      sunDiscIntensity: 1.0,
      fogType: 'linear',
      fogColor: 0xd0a2bf,
      fogNear: 205,
      fogFar: 640,
      fogDensity: 0.0008,
      terrainColor: 0xa69ba3,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xe3b5cf,
      ambientGround: 0x2e2734,
      hemiIntensity: 0.6,
      sunColor: 0xffe0c9,
      sunIntensity: 2.65,
      sunDirection: [-0.7, 0.34, -0.46],
      envMapIntensity: 0.34,
      toneMappingExposure: 0.98,
      roadColor: 0xb8afbf,
      roadRoughness: 0.94,
      roadMetalness: 0.0,
      roadWetness: 0.0,
      puddleIntensity: 0.0,
      roadClearcoat: 0.0,
      roadClearcoatRoughness: 0.75,
      roadEnvIntensity: 0.14,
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
      mountainColor: 0x31263d,
      mountainPeakColor: 0xb0a1bd,
      showStars: false,
      lightPostCount: 14,
      skyTurbidity: 4.1,
      skyRayleigh: 1.65,
      skyMieCoefficient: 0.0045,
      skyMieDirectionalG: 0.8,
      bloomIntensity: 0.18,
      bloomThreshold: 0.95,
      bloomRadius: 0.42,
      contrast: 0.19,
      brightness: 0.0,
      saturation: 0.15,
      vignetteDarkness: 0.22,
      vignetteOffset: 0.44,
    };
  }

  // Alpine or Midnight Track under Sunny preset
  return {
    theme,
    weather,
    skyMode: 'sunny',
    skyColor: 0x62aef0,
    skyZenithColor: 0x1254b8,
    cloudBaseColor: 0x7a99bd,
    cloudHighlightColor: 0xffffff,
    cloudCoverage: 0.48,
    cloudDarkness: 0.26,
    cloudSpeed: 0.012,
    sunDiscIntensity: 1.0,
    fogType: 'linear',
    fogColor: 0x7cb6e6,
    fogNear: 215,
    fogFar: 660,
    fogDensity: 0.00074,
    terrainColor: 0x82ad74,
    curbPrimary,
    curbSecondary,
    ambientSky: 0x8bc2f5,
    ambientGround: isMidnight ? 0x253245 : 0x2d3b2b,
    hemiIntensity: 0.62,
    sunColor: 0xffefd4,
    sunIntensity: 2.65,
    sunDirection: [-0.72, 0.5, -0.44],
    envMapIntensity: 0.34,
    toneMappingExposure: 0.98,
    roadColor: 0xb8c0cc,
    roadRoughness: 0.94,
    roadMetalness: 0.0,
    roadWetness: 0.0,
    puddleIntensity: 0.0,
    roadClearcoat: 0.0,
    roadClearcoatRoughness: 0.75,
    roadEnvIntensity: 0.14,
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
    mountainColor: isMidnight ? 0x1c2838 : 0x1b2e21,
    mountainPeakColor: 0xb8cadb,
    showStars: false,
    lightPostCount: 14,
    skyTurbidity: 2.2,
    skyRayleigh: 1.05,
    skyMieCoefficient: 0.003,
    skyMieDirectionalG: 0.76,
    bloomIntensity: 0.16,
    bloomThreshold: 0.95,
    bloomRadius: 0.4,
    contrast: 0.2,
    brightness: 0.0,
    saturation: 0.16,
    vignetteDarkness: 0.22,
    vignetteOffset: 0.44,
  };
}

/**
 * Pure reference implementation of FilmicContrastGradeEffect (mirrors the exact GLSL shader).
 * Operates in perceptual sRGB space with strict [0, 1] clamping and smooth Hermite S-curve
 * contrast so shadows deepen naturally without crushing to black or producing negative-pow NaNs.
 */
export function applyFilmicContrastGrade(
  linearRgb: readonly [number, number, number],
  brightness: number,
  contrast: number,
  saturation: number,
): [number, number, number] {
  const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const cWeight = Math.min(0.85, Math.max(-0.5, Number.isFinite(contrast) ? contrast : 0));
  const bShift = Number.isFinite(brightness) ? brightness : 0;
  const satMult = 1 + (Number.isFinite(saturation) ? saturation : 0);

  const s: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const lin = clamp01(linearRgb[i]);
    let p = lin <= 1e-5 ? 0 : Math.pow(lin, 1 / 2.2);
    p = clamp01(p + bShift);
    const sCurve = p * p * (3 - 2 * p);
    s[i] = clamp01(p + (sCurve - p) * cWeight);
  }

  const lum = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const graded = clamp01(lum + (s[i] - lum) * satMult);
    out[i] = graded <= 1e-4 ? 0 : Math.pow(graded, 2.2);
  }
  return out;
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
