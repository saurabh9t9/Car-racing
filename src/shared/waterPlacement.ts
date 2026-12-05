import { getEmbankmentSkirtSpread } from './propColliders';
import type { PublishedPlacedProp, TrackTheme, WeatherPreset } from './types';

export interface TrackWaterSample {
  x: number;
  z: number;
  y?: number;
}

export interface SafeWaterPocket {
  x: number;
  z: number;
  radius: number;
  clearance: number;
}

export interface WaterAppearanceSpec {
  waterColorHex: number;
  distortionScale: number;
  waveSpeed: number;
  rippleSize: number;
}

export function computeTrackOuterRadius(samples: readonly TrackWaterSample[]): number {
  let maxR = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const r = Math.hypot(s.x, s.z);
    if (r > maxR) maxR = r;
  }
  return maxR > 0 ? maxR : 120;
}

export function findSafeWaterPockets(opts: {
  samples: readonly TrackWaterSample[];
  roadWidth: number;
  elevScale: number;
  placedProps?: readonly PublishedPlacedProp[];
  maxPockets?: number;
  minRadius?: number;
  maxRadius?: number;
}): SafeWaterPocket[] {
  const {
    samples,
    roadWidth,
    elevScale,
    placedProps = [],
    maxPockets = 2,
    minRadius = 18,
    maxRadius = 28,
  } = opts;

  if (samples.length === 0 || maxPockets <= 0) return [];

  const halfW = roadWidth * 0.5;
  const skirtSpread = elevScale > 0.05 ? getEmbankmentSkirtSpread(elevScale) : 0;
  const baseBuffer = halfW + 30 + skirtSpread;
  const candidates: SafeWaterPocket[] = [];

  for (let attempt = 1; attempt <= 260; attempt++) {
    const angle = (attempt * 2.39996) % (Math.PI * 2);
    const radialDist = 36 + ((attempt * 19.3) % 190);
    const cx = Math.cos(angle) * radialDist;
    const cz = Math.sin(angle) * radialDist;

    let minDist = Infinity;
    for (let k = 0; k < samples.length; k += 2) {
      const s = samples[k];
      const d = Math.hypot(cx - s.x, cz - s.z);
      if (d < minDist) minDist = d;
    }

    const availableRadius = minDist - baseBuffer;
    if (availableRadius < minRadius) continue;

    // Also keep off-track water clear of user-placed solid/custom props
    let propBlocked = false;
    const clampedRadius = Math.min(maxRadius, Math.floor(availableRadius));
    for (let p = 0; p < placedProps.length; p++) {
      const cp = placedProps[p];
      const pd = Math.hypot(cx - cp.position[0], cz - cp.position[2]);
      if (pd < clampedRadius + 18) {
        propBlocked = true;
        break;
      }
    }
    if (propBlocked) continue;

    candidates.push({
      x: cx,
      z: cz,
      radius: clampedRadius,
      clearance: minDist,
    });
  }

  // Prefer scenic pockets close enough to view from the circuit (without hugging barriers)
  candidates.sort((a, b) => a.clearance - b.clearance);

  const accepted: SafeWaterPocket[] = [];
  for (const cand of candidates) {
    if (accepted.length >= maxPockets) break;
    let overlapsExisting = false;
    for (const prev of accepted) {
      if (Math.hypot(cand.x - prev.x, cand.z - prev.z) < cand.radius + prev.radius + 30) {
        overlapsExisting = true;
        break;
      }
    }
    if (!overlapsExisting) {
      accepted.push(cand);
    }
  }

  return accepted;
}

export function resolveWaterAppearance(
  theme: TrackTheme,
  weather: WeatherPreset,
): WaterAppearanceSpec {
  const isStorm = weather === 'storm';
  const isRain = weather === 'rainy';
  const isNight = weather === 'night';
  const isSunset = weather === 'sunset';
  const isCloudy = weather === 'cloudy';
  const isFoggy = weather === 'foggy';
  const isSnowy = weather === 'snowy';

  const distortionScale = isStorm
    ? 4.0
    : isRain
      ? 3.0
      : isCloudy || isSunset
        ? 2.2
        : 1.65;

  const waveSpeed = isStorm
    ? 1.35
    : isRain
      ? 1.05
      : theme === 'coastal'
        ? 0.78
        : 0.55;

  const rippleSize = theme === 'coastal' || theme === 'midnight' ? 2.4 : 3.4;

  let waterColorHex = 0x0c789e;
  if (theme === 'midnight') {
    waterColorHex = isStorm
      ? 0x0b1f33
      : isRain
        ? 0x0e2a42
        : isSunset
          ? 0x1d3557
          : 0x09223b;
  } else if (theme === 'alpine') {
    waterColorHex = isStorm
      ? 0x162f3d
      : isRain
        ? 0x1c4559
        : isSnowy
          ? 0x2f6078
          : isNight
            ? 0x0b2538
            : isSunset
              ? 0x274c66
              : isFoggy
                ? 0x2e586e
                : 0x105d82;
  } else if (theme === 'sakura') {
    waterColorHex = isStorm
      ? 0x152c3b
      : isRain
        ? 0x1c4254
        : isNight
          ? 0x0c2136
          : isSunset
            ? 0x294661
            : isCloudy
              ? 0x1f4d63
              : 0x135970;
  } else {
    // coastal & general
    waterColorHex = isStorm
      ? 0x152e3f
      : isRain
        ? 0x1f4961
        : isNight
          ? 0x0b223b
          : isSunset
            ? 0x2e4e6e
            : isCloudy
              ? 0x1e506e
              : isFoggy
                ? 0x3b647a
                : isSnowy
                  ? 0x45748f
                  : 0x0a779e;
  }

  return {
    waterColorHex,
    distortionScale,
    waveSpeed,
    rippleSize,
  };
}
