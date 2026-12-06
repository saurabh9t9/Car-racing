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

export interface LandmarkSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  clearance: number;
}

export interface SeaVesselSpot {
  x: number;
  z: number;
  yaw: number;
  scale: number;
  phase: number;
}

export interface TrackInfraSample extends TrackWaterSample {
  t: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
}

export interface TrackInfraPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  side: -1 | 1;
}

export interface RacingInfraPlacements {
  tireStacks: TrackInfraPlacement[];
  marshalPosts: TrackInfraPlacement[];
}

export function findSafeOffTrackLandmarkSpots(opts: {
  samples: readonly TrackWaterSample[];
  roadWidth: number;
  elevScale: number;
  waterPockets?: readonly SafeWaterPocket[];
  placedProps?: readonly PublishedPlacedProp[];
  seaInnerRadius?: number;
  count?: number;
  landmarkRadius?: number;
}): LandmarkSpot[] {
  const {
    samples,
    roadWidth,
    elevScale,
    waterPockets = [],
    placedProps = [],
    seaInnerRadius = Number.POSITIVE_INFINITY,
    count = 3,
    landmarkRadius = 11,
  } = opts;

  if (samples.length === 0 || count <= 0) return [];

  const halfW = roadWidth * 0.5;
  const skirtSpread = elevScale > 0.05 ? getEmbankmentSkirtSpread(elevScale) : 0;
  const minTrackDist = halfW + 17.5 + skirtSpread + landmarkRadius;
  const maxLandR = Number.isFinite(seaInnerRadius) ? Math.max(48, seaInnerRadius - landmarkRadius - 6) : 250;

  const candidates: LandmarkSpot[] = [];

  for (let i = 1; i <= 240; i++) {
    const angle = (i * 2.39996) % (Math.PI * 2);
    const radial = 36 + ((i * 21.7) % Math.max(24, maxLandR - 36));
    const cx = Math.cos(angle) * radial;
    const cz = Math.sin(angle) * radial;

    if (Number.isFinite(seaInnerRadius) && Math.hypot(cx, cz) > maxLandR) continue;

    let minDist = Infinity;
    let nearest = samples[0];
    for (let k = 0; k < samples.length; k += 2) {
      const s = samples[k];
      const d = Math.hypot(cx - s.x, cz - s.z);
      if (d < minDist) {
        minDist = d;
        nearest = s;
      }
    }
    if (minDist < minTrackDist) continue;

    // Avoid paddock straight zone near index 0 / end
    const nearStart = samples[0];
    if (Math.hypot(cx - nearStart.x, cz - nearStart.z) < 42) continue;

    if (waterPockets.some((wp) => Math.hypot(cx - wp.x, cz - wp.z) < wp.radius + landmarkRadius + 5)) {
      continue;
    }

    if (placedProps.some((cp) => Math.hypot(cx - cp.position[0], cz - cp.position[2]) < landmarkRadius + 14)) {
      continue;
    }

    candidates.push({
      x: cx,
      y: 0,
      z: cz,
      yaw: Math.atan2(nearest.x - cx, nearest.z - cz),
      clearance: minDist,
    });
  }

  // Prefer visible medium-distance spots (not right on top of walls, not hidden far away)
  candidates.sort((a, b) => a.clearance - b.clearance);

  const accepted: LandmarkSpot[] = [];
  for (const c of candidates) {
    if (accepted.length >= count) break;
    if (accepted.some((prev) => Math.hypot(c.x - prev.x, c.z - prev.z) < landmarkRadius * 3.5)) {
      continue;
    }
    accepted.push(c);
  }
  return accepted;
}

export function findSafeCoastalSeaSpots(opts: {
  seaInnerRadius: number;
  count?: number;
  minRadiusPadding?: number;
  maxOuterBand?: number;
}): SeaVesselSpot[] {
  const {
    seaInnerRadius,
    count = 6,
    minRadiusPadding = 22,
    maxOuterBand = 125,
  } = opts;

  if (!Number.isFinite(seaInnerRadius) || count <= 0) return [];

  const spots: SeaVesselSpot[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + 0.28 + (i % 2) * 0.19;
    const radius = seaInnerRadius + minRadiusPadding + ((i * 29) % Math.max(20, maxOuterBand));
    spots.push({
      x: Math.cos(angle) * radius,
      z: Math.sin(angle) * radius,
      yaw: angle + Math.PI * 0.5 + ((i % 3) - 1) * 0.25,
      scale: 0.9 + (i % 3) * 0.22,
      phase: i * 1.37,
    });
  }
  return spots;
}

export function computeRacingInfraPlacements(opts: {
  samples: readonly TrackInfraSample[];
  roadWidth: number;
  elevScale: number;
  maxTireStacks?: number;
  maxMarshalPosts?: number;
}): RacingInfraPlacements {
  const {
    samples,
    roadWidth,
    elevScale,
    maxTireStacks = 10,
    maxMarshalPosts = 8,
  } = opts;

  const tireStacks: TrackInfraPlacement[] = [];
  const marshalPosts: TrackInfraPlacement[] = [];
  const n = samples.length;
  if (n < 24) return { tireStacks, marshalPosts };

  const halfW = roadWidth * 0.5;
  const skirtSpread = elevScale > 0.05 ? getEmbankmentSkirtSpread(elevScale) : 0;
  // Place safely behind concrete guardrail wall (barrier wall is at halfW + 4.35)
  const tireLateral = halfW + 5.6;
  const marshalLateral = halfW + 8.8 + Math.min(4.5, skirtSpread * 0.35);

  const isTrackCleared = (px: number, pz: number, minRequired: number): boolean => {
    for (let k = 0; k < n; k += 2) {
      const s = samples[k];
      if (Math.hypot(px - s.x, pz - s.z) < minRequired) return false;
    }
    return true;
  };

  // Detect sharp corners for outer apex tire cushions
  for (let i = 0; i < n && tireStacks.length < maxTireStacks; i += 6) {
    const prev = samples[(i - 4 + n) % n];
    const curr = samples[i];
    const next = samples[(i + 4) % n];

    // Skip paddock straight zone
    if (curr.t < 0.095 || curr.t > 0.905) continue;

    const cross = prev.tx * next.tz - prev.tz * next.tx;
    const turnStrength = Math.abs(cross);
    if (turnStrength < 0.22) continue;

    // Outside of bend
    const outsideSign: -1 | 1 = cross >= 0 ? -1 : 1;
    const px = curr.x + curr.nx * outsideSign * tireLateral;
    const pz = curr.z + curr.nz * outsideSign * tireLateral;

    if (!isTrackCleared(px, pz, halfW + 5.0)) continue;
    if (tireStacks.some((t) => Math.hypot(px - t.x, pz - t.z) < 26)) continue;

    const yaw = Math.atan2(curr.tx, curr.tz);
    tireStacks.push({
      x: px,
      y: curr.y ?? 0,
      z: pz,
      yaw,
      side: outsideSign,
    });
  }

  // Place corner marshal flag posts evenly around circuit on alternating sides
  const step = Math.max(10, Math.floor(n / (maxMarshalPosts + 2)));
  for (let i = Math.floor(n * 0.12); i < Math.floor(n * 0.89) && marshalPosts.length < maxMarshalPosts; i += step) {
    const s = samples[i % n];
    const side: -1 | 1 = marshalPosts.length % 2 === 0 ? 1 : -1;
    const px = s.x + s.nx * side * marshalLateral;
    const pz = s.z + s.nz * side * marshalLateral;

    if (!isTrackCleared(px, pz, halfW + 7.2)) continue;
    if (tireStacks.some((t) => Math.hypot(px - t.x, pz - t.z) < 9.5)) continue;

    const inwardRot = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
    marshalPosts.push({
      x: px,
      y: s.y ?? 0,
      z: pz,
      yaw: Math.atan2(s.tx, s.tz) + inwardRot,
      side,
    });
  }

  return { tireStacks, marshalPosts };
}
