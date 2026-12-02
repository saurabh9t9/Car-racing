import type { TrackTheme, WeatherPreset } from './types';

export interface WeatherPresetOption {
  id: WeatherPreset;
  label: string;
}

export const WEATHER_PRESETS: readonly WeatherPresetOption[] = [
  { id: 'sunny', label: 'Sunny' },
  { id: 'cloudy', label: 'Cloudy' },
  { id: 'rainy', label: 'Rainy' },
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
  roadClearcoat: number;
  roadClearcoatRoughness: number;
  roadEnvIntensity: number;
  snowCover: number;
  lampIntensity: number;
  lampColor: number;
  hasRain: boolean;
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
    value === 'foggy' ||
    value === 'snowy'
  );
}

export function normalizeWeatherPreset(
  value: unknown,
  fallbackTheme: TrackTheme = 'alpine',
): WeatherPreset {
  if (isWeatherPreset(value)) return value;
  if (value === 'night') return 'rainy';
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
  return theme === 'midnight' ? 'rainy' : 'sunny';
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

  if (weather === 'cloudy') {
    return {
      theme,
      weather,
      skyMode: 'cloudy',
      skyColor: isSunset ? 0x625a60 : isMidnight ? 0x3b485c : isCoastal ? 0x5d7285 : isSakura ? 0x696478 : 0x5c6a78,
      skyZenithColor: isSunset ? 0x35323b : isMidnight ? 0x1d2536 : isCoastal ? 0x2f3e4f : isSakura ? 0x383647 : 0x2c3742,
      cloudBaseColor: isSunset ? 0x2f2b33 : 0x252d38,
      cloudHighlightColor: isSunset ? 0xbdb2b0 : 0xc2ccd6,
      cloudCoverage: 0.88,
      fogType: 'linear',
      fogColor: isSunset ? 0x7a7175 : isMidnight ? 0x48566b : isCoastal ? 0x73889b : isSakura ? 0x817d91 : 0x768494,
      fogNear: 95,
      fogFar: 390,
      fogDensity: 0,
      terrainColor: isSunset ? 0xbba899 : isMidnight ? 0x8fa1b5 : isCoastal ? 0xaab8c2 : isSakura ? 0xbab0c2 : 0xa5b3a6,
      curbPrimary,
      curbSecondary,
      ambientSky: isSunset ? 0xa6a8b8 : 0x9aaec2,
      ambientGround: isSunset ? 0x382d28 : 0x242c36,
      hemiIntensity: 0.82,
      sunColor: 0xd4dde6,
      sunIntensity: 1.05,
      sunDirection: [0.42, 0.56, 0.45],
      toneMappingExposure: 0.98,
      roadColor: 0xa2acb8,
      roadRoughness: 0.34,
      roadMetalness: 0.24,
      roadWetness: 0.48,
      roadClearcoat: 0.45,
      roadClearcoatRoughness: 0.24,
      roadEnvIntensity: 1.25,
      snowCover: 0,
      lampIntensity: isMidnight ? 0.85 : 0.42,
      lampColor,
      hasRain: false,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [-2.5, -1.5],
      mountainColor: isSunset ? 0x453b3d : isCoastal ? 0x3b4d5c : 0x36434f,
      mountainPeakColor: isSunset ? 0x6f6468 : 0x6f7f8c,
      showStars: false,
      lightPostCount: 20,
      skyTurbidity: 7,
      skyRayleigh: 1.1,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.72,
    };
  }

  if (weather === 'rainy') {
    return {
      theme,
      weather,
      skyMode: 'rainy',
      skyColor: isSunset ? 0x383642 : isMidnight ? 0x1a2638 : isCoastal ? 0x26394a : isSakura ? 0x2f3142 : 0x243242,
      skyZenithColor: isSunset ? 0x1d1c24 : isMidnight ? 0x0b121e : isCoastal ? 0x14212e : isSakura ? 0x191a26 : 0x121c26,
      cloudBaseColor: 0x141d28,
      cloudHighlightColor: 0x64788c,
      cloudCoverage: 0.96,
      fogType: 'linear',
      fogColor: isSunset ? 0x454452 : isMidnight ? 0x223042 : isCoastal ? 0x33495c : isSakura ? 0x3e4054 : 0x344657,
      fogNear: 52,
      fogFar: 255,
      fogDensity: 0,
      terrainColor: isSunset ? 0x998b85 : isMidnight ? 0x708299 : isCoastal ? 0x8698a6 : isSakura ? 0x94899c : 0x85968a,
      curbPrimary,
      curbSecondary,
      ambientSky: isSunset ? 0x768399 : 0x67809e,
      ambientGround: isSunset ? 0x292120 : 0x17202b,
      hemiIntensity: 0.76,
      sunColor: 0xaec5de,
      sunIntensity: 0.78,
      sunDirection: [0.35, 0.58, 0.42],
      toneMappingExposure: 0.94,
      roadColor: 0x7a8899,
      roadRoughness: 0.14,
      roadMetalness: 0.36,
      roadWetness: 0.96,
      roadClearcoat: 1.0,
      roadClearcoatRoughness: 0.08,
      roadEnvIntensity: 1.85,
      snowCover: 0,
      lampIntensity: 1.0,
      lampColor,
      hasRain: true,
      hasSnow: false,
      hasMist: true,
      hasLightning: true,
      precipitationWind: [-5.5, -2.8],
      mountainColor: isSunset ? 0x292630 : 0x1f2d3b,
      mountainPeakColor: 0x45596b,
      showStars: false,
      lightPostCount: 28,
      skyTurbidity: 9,
      skyRayleigh: 1.3,
      skyMieCoefficient: 0.012,
      skyMieDirectionalG: 0.7,
    };
  }

  if (weather === 'foggy') {
    return {
      theme,
      weather,
      skyMode: 'foggy',
      skyColor: isSunset ? 0x8d898e : isMidnight ? 0x6f7e91 : isCoastal ? 0x8a9aa8 : isSakura ? 0x9992a3 : 0x8b98a6,
      skyZenithColor: isSunset ? 0x6f6e78 : isMidnight ? 0x546275 : isCoastal ? 0x6b7c8c : isSakura ? 0x797587 : 0x6f7d8c,
      cloudBaseColor: 0x687685,
      cloudHighlightColor: 0xd0dae3,
      cloudCoverage: 0.82,
      fogType: 'exp2',
      fogColor: isSunset ? 0x99959c : isMidnight ? 0x788799 : isCoastal ? 0x92a2b0 : isSakura ? 0xa39cad : 0x95a3b0,
      fogNear: 20,
      fogFar: 135,
      fogDensity: 0.0138,
      terrainColor: isSunset ? 0xb5a8a3 : isMidnight ? 0x8a99ab : isCoastal ? 0xa4b3bf : isSakura ? 0xb8adbd : 0xa3b0a8,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xc2d0de,
      ambientGround: 0x2e3742,
      hemiIntensity: 0.88,
      sunColor: 0xdce6f2,
      sunIntensity: 0.62,
      sunDirection: [0.3, 0.52, 0.48],
      toneMappingExposure: 0.98,
      roadColor: 0x8a96a6,
      roadRoughness: 0.22,
      roadMetalness: 0.28,
      roadWetness: 0.74,
      roadClearcoat: 0.78,
      roadClearcoatRoughness: 0.14,
      roadEnvIntensity: 1.5,
      snowCover: 0,
      lampIntensity: 1.0,
      lampColor: 0xfff0c4,
      hasRain: false,
      hasSnow: false,
      hasMist: true,
      hasLightning: false,
      precipitationWind: [-1.2, -0.8],
      mountainColor: 0x5a6875,
      mountainPeakColor: 0x8694a1,
      showStars: false,
      lightPostCount: 28,
      skyTurbidity: 10,
      skyRayleigh: 0.9,
      skyMieCoefficient: 0.015,
      skyMieDirectionalG: 0.65,
    };
  }

  if (weather === 'snowy') {
    return {
      theme,
      weather,
      skyMode: 'snowy',
      skyColor: isSunset ? 0x9fb0c4 : isMidnight ? 0x798fa8 : isCoastal ? 0x94acc4 : isSakura ? 0xa8b0c7 : 0x9cb4cf,
      skyZenithColor: isSunset ? 0x526b8c : isMidnight ? 0x3b5270 : isCoastal ? 0x456991 : isSakura ? 0x566c96 : 0x466d99,
      cloudBaseColor: 0x627a96,
      cloudHighlightColor: 0xedf4fc,
      cloudCoverage: 0.8,
      fogType: 'exp2',
      fogColor: isSunset ? 0xb5c2d4 : isMidnight ? 0x93a8bf : isCoastal ? 0xb0c4d9 : isSakura ? 0xc2c8db : 0xbad0e6,
      fogNear: 45,
      fogFar: 260,
      fogDensity: 0.0056,
      terrainColor: 0xedf4fc,
      curbPrimary,
      curbSecondary: '#f8fafc',
      ambientSky: 0xd9ebff,
      ambientGround: 0x596b80,
      hemiIntensity: 1.05,
      sunColor: 0xf2f7ff,
      sunIntensity: 1.35,
      sunDirection: [0.46, 0.44, 0.52],
      toneMappingExposure: 1.06,
      roadColor: 0xd4e2f2,
      roadRoughness: 0.42,
      roadMetalness: 0.14,
      roadWetness: 0.28,
      roadClearcoat: 0.35,
      roadClearcoatRoughness: 0.32,
      roadEnvIntensity: 1.1,
      snowCover: 1.0,
      lampIntensity: isMidnight ? 0.9 : 0.62,
      lampColor: 0xffe8ba,
      hasRain: false,
      hasSnow: true,
      hasMist: true,
      hasLightning: false,
      precipitationWind: [-6.8, -3.2],
      mountainColor: 0x798ea6,
      mountainPeakColor: 0xf2f7ff,
      showStars: false,
      lightPostCount: 22,
      skyTurbidity: 4.5,
      skyRayleigh: 1.2,
      skyMieCoefficient: 0.008,
      skyMieDirectionalG: 0.78,
    };
  }

  // weather === 'sunny'
  if (isSunset) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0xe38f59,
      skyZenithColor: 0x2b62a6,
      cloudBaseColor: 0xc27b68,
      cloudHighlightColor: 0xffe4bd,
      cloudCoverage: 0.42,
      fogType: 'linear',
      fogColor: 0xe09869,
      fogNear: 165,
      fogFar: 560,
      fogDensity: 0,
      terrainColor: 0xffffff,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xffb380,
      ambientGround: 0x6b3e26,
      hemiIntensity: 0.9,
      sunColor: 0xffd49e,
      sunIntensity: 2.15,
      sunDirection: [0.64, 0.22, 0.48],
      toneMappingExposure: 1.1,
      roadColor: 0xffffff,
      roadRoughness: 0.46,
      roadMetalness: 0.14,
      roadWetness: 0.34,
      roadClearcoat: 0.36,
      roadClearcoatRoughness: 0.28,
      roadEnvIntensity: 1.25,
      snowCover: 0,
      lampIntensity: 0,
      lampColor,
      hasRain: false,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [0, 0],
      mountainColor: 0x8c5238,
      mountainPeakColor: 0xd4966e,
      showStars: false,
      lightPostCount: 12,
      skyTurbidity: 5.8,
      skyRayleigh: 2.2,
      skyMieCoefficient: 0.006,
      skyMieDirectionalG: 0.84,
    };
  }

  if (isCoastal) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0x70bff2,
      skyZenithColor: 0x155eb0,
      cloudBaseColor: 0xb6d2eb,
      cloudHighlightColor: 0xffffff,
      cloudCoverage: 0.38,
      fogType: 'linear',
      fogColor: 0xb0dcf7,
      fogNear: 180,
      fogFar: 580,
      fogDensity: 0,
      terrainColor: 0xffffff,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xd4f0ff,
      ambientGround: 0x5c5342,
      hemiIntensity: 0.96,
      sunColor: 0xfff5de,
      sunIntensity: 2.18,
      sunDirection: [0.46, 0.42, 0.52],
      toneMappingExposure: 1.1,
      roadColor: 0xffffff,
      roadRoughness: 0.44,
      roadMetalness: 0.14,
      roadWetness: 0.35,
      roadClearcoat: 0.38,
      roadClearcoatRoughness: 0.26,
      roadEnvIntensity: 1.3,
      snowCover: 0,
      lampIntensity: 0,
      lampColor,
      hasRain: false,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [0, 0],
      mountainColor: 0x4b6a7a,
      mountainPeakColor: 0xc2d9e8,
      showStars: false,
      lightPostCount: 14,
      skyTurbidity: 1.9,
      skyRayleigh: 0.92,
      skyMieCoefficient: 0.0028,
      skyMieDirectionalG: 0.74,
    };
  }

  if (isSakura) {
    return {
      theme,
      weather,
      skyMode: 'sunny',
      skyColor: 0xebbfd6,
      skyZenithColor: 0x2d5fa8,
      cloudBaseColor: 0xcbb9d4,
      cloudHighlightColor: 0xfff5fa,
      cloudCoverage: 0.4,
      fogType: 'linear',
      fogColor: 0xe3c6d6,
      fogNear: 165,
      fogFar: 540,
      fogDensity: 0,
      terrainColor: 0xffffff,
      curbPrimary,
      curbSecondary,
      ambientSky: 0xfadce9,
      ambientGround: 0x3b353e,
      hemiIntensity: 0.92,
      sunColor: 0xffebd9,
      sunIntensity: 2.05,
      sunDirection: [0.58, 0.28, 0.46],
      toneMappingExposure: 1.08,
      roadColor: 0xffffff,
      roadRoughness: 0.46,
      roadMetalness: 0.14,
      roadWetness: 0.32,
      roadClearcoat: 0.34,
      roadClearcoatRoughness: 0.28,
      roadEnvIntensity: 1.22,
      snowCover: 0,
      lampIntensity: 0,
      lampColor,
      hasRain: false,
      hasSnow: false,
      hasMist: false,
      hasLightning: false,
      precipitationWind: [0, 0],
      mountainColor: 0x574c66,
      mountainPeakColor: 0xe3dae8,
      showStars: false,
      lightPostCount: 14,
      skyTurbidity: 4.1,
      skyRayleigh: 1.65,
      skyMieCoefficient: 0.0045,
      skyMieDirectionalG: 0.8,
    };
  }

  // Alpine or Midnight Track under Sunny preset
  return {
    theme,
    weather,
    skyMode: 'sunny',
    skyColor: 0x60a5eb,
    skyZenithColor: 0x1653a8,
    cloudBaseColor: 0xb8cee6,
    cloudHighlightColor: 0xffffff,
    cloudCoverage: 0.38,
    fogType: 'linear',
    fogColor: 0x9ec8f0,
    fogNear: 170,
    fogFar: 560,
    fogDensity: 0,
    terrainColor: 0xffffff,
    curbPrimary,
    curbSecondary,
    ambientSky: 0xc2e2ff,
    ambientGround: isMidnight ? 0x334155 : 0x3b4d36,
    hemiIntensity: 0.94,
    sunColor: 0xfff5e0,
    sunIntensity: 2.12,
    sunDirection: [0.48, 0.42, 0.52],
    toneMappingExposure: 1.08,
    roadColor: 0xffffff,
    roadRoughness: 0.44,
    roadMetalness: 0.14,
    roadWetness: 0.34,
    roadClearcoat: 0.38,
    roadClearcoatRoughness: 0.26,
    roadEnvIntensity: 1.28,
    snowCover: 0,
    lampIntensity: 0,
    lampColor,
    hasRain: false,
    hasSnow: false,
    hasMist: false,
    hasLightning: false,
    precipitationWind: [0, 0],
    mountainColor: isMidnight ? 0x3b4d63 : 0x3f5446,
    mountainPeakColor: 0xe8f1fa,
    showStars: false,
    lightPostCount: 14,
    skyTurbidity: 2.2,
    skyRayleigh: 1.05,
    skyMieCoefficient: 0.003,
    skyMieDirectionalG: 0.76,
  };
}

export type AmbientAudioMode =
  | 'breeze'
  | 'wind_gust'
  | 'rain_storm'
  | 'fog_hush'
  | 'blizzard_wind';
export type AmbientEventKind = 'none' | 'thunder' | 'wind_howl';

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
