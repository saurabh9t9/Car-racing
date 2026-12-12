import type { DrivingCameraMode } from './types';
import { getVehicleMetadata, type VehicleCameraAnchors } from './vehicleMetadata';
import { computeChaseCameraFraming } from './chaseCamera';
import { clamp } from './math';

export const DRIVING_CAMERA_MODES: readonly DrivingCameraMode[] = [
  'chase',
  'hood',
  'bumper',
  'far_chase',
] as const;

export const DRIVING_CAMERA_LABELS: Record<DrivingCameraMode, string> = {
  chase: 'Chase',
  hood: 'Hood',
  bumper: 'Bumper',
  far_chase: 'Far Chase',
};

export const DRIVING_CAMERA_STORAGE_KEY = 'td_camera_mode';

export function isDrivingCameraMode(value: unknown): value is DrivingCameraMode {
  return (
    value === 'chase' ||
    value === 'hood' ||
    value === 'bumper' ||
    value === 'far_chase'
  );
}

export function cycleDrivingCameraMode(current: DrivingCameraMode): DrivingCameraMode {
  const idx = DRIVING_CAMERA_MODES.indexOf(current);
  return DRIVING_CAMERA_MODES[(idx + 1) % DRIVING_CAMERA_MODES.length];
}

export function loadDrivingCameraMode(): DrivingCameraMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'chase';
    const saved = window.localStorage.getItem(DRIVING_CAMERA_STORAGE_KEY);
    return isDrivingCameraMode(saved) ? saved : 'chase';
  } catch {
    return 'chase';
  }
}

export function saveDrivingCameraMode(mode: DrivingCameraMode): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(DRIVING_CAMERA_STORAGE_KEY, mode);
  } catch {
    // Ignore restricted storage contexts
  }
}

export interface DrivingCameraInput {
  mode: DrivingCameraMode;
  modelId?: string;
  aspect: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  boostActive: boolean;
  steerAngle: number;
  driftFactor?: number;
  weightPitch?: number;
  weightRoll?: number;
  suspensionHeave?: number;
  slopePitch?: number;
  sampleGroundY: (x: number, z: number) => number;
}

export interface DrivingCameraPose {
  posX: number;
  posY: number;
  posZ: number;
  lookX: number;
  lookY: number;
  lookZ: number;
  fov: number;
  followDamp: number;
  lookDamp: number;
  rollRad: number;
}

const DEFAULT_ANCHORS: VehicleCameraAnchors = {
  hood: [0, 0.96, 0.72],
  cockpit: [0, 0.94, -0.18],
  bumper: [0, 0.44, 2.28],
  chaseOffset: [0, 2.15, -5.6],
  farChaseOffset: [0, 3.3, -8.8],
};

/**
 * Transforms a vehicle-local point (x = left, y = up, z = forward) into world coordinates
 * respecting car heading, chassis pitch, and suspension heave.
 */
function localToWorld(
  lx: number,
  ly: number,
  lz: number,
  carX: number,
  carY: number,
  carZ: number,
  heading: number,
  pitch: number,
): [number, number, number] {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  // Rotate around local X by pitch (+pitch noses car down in Three.js)
  const py = ly * cp - lz * sp;
  const pz = ly * sp + lz * cp;

  const sh = Math.sin(heading);
  const ch = Math.cos(heading);
  // Car forward is +Z => (sin h, 0, cos h); Car left is +X => (cos h, 0, -sin h)
  const wx = carX + lx * ch + pz * sh;
  const wy = carY + py;
  const wz = carZ - lx * sh + pz * ch;
  return [wx, wy, wz];
}

export function computeDrivingCameraPose(input: DrivingCameraInput): DrivingCameraPose {
  const safeAspect = Number.isFinite(input.aspect) && input.aspect > 0.25 ? input.aspect : 16 / 9;
  const isPortrait = safeAspect < 1.0;
  const speedRatio = clamp(Math.abs(input.speed) / 72, 0, 1.25);
  const meta = getVehicleMetadata(input.modelId);
  const anchors = meta?.cameraAnchors ?? DEFAULT_ANCHORS;
  const carHeight = meta?.dimensions.height ?? 1.28;
  const carLength = meta?.dimensions.length ?? 4.6;
  const heave = input.suspensionHeave ?? 0;
  const bodyPitch = (input.slopePitch ?? 0) + (input.weightPitch ?? 0) * 0.35;
  const bodyRoll = input.weightRoll ?? 0;
  const drift = clamp(input.driftFactor ?? 0, 0, 1);
  const fwdX = Math.sin(input.heading);
  const fwdZ = Math.cos(input.heading);
  const leftX = Math.cos(input.heading);
  const leftZ = -Math.sin(input.heading);

  if (input.mode === 'chase') {
    const framing = computeChaseCameraFraming(safeAspect, speedRatio, input.boostActive);
    // Gentle drift-angle swing so player sees cleanly into corners without jarring snap
    const lateralSwing = -input.steerAngle * (0.38 + drift * 0.58);
    const posX = input.x - fwdX * framing.chaseDist + leftX * lateralSwing;
    const posZ = input.z - fwdZ * framing.chaseDist + leftZ * lateralSwing;
    const camGround = input.sampleGroundY(posX, posZ);
    const posY = Math.max(
      input.y + framing.chaseHeight + heave * 0.2,
      camGround + framing.minGroundClearance,
    );
    const lookX = input.x + fwdX * framing.lookAheadDist - leftX * input.steerAngle * 0.32;
    const lookZ = input.z + fwdZ * framing.lookAheadDist - leftZ * input.steerAngle * 0.32;
    const aheadGround = input.sampleGroundY(lookX, lookZ);
    const lookY = input.y * 0.6 + aheadGround * 0.4 + framing.lookHeight;

    return {
      posX,
      posY,
      posZ,
      lookX,
      lookY,
      lookZ,
      fov: framing.fov + (input.boostActive ? 4.5 : 0),
      followDamp: 11.5,
      lookDamp: 14.5,
      rollRad: -bodyRoll * 0.11,
    };
  }

  if (input.mode === 'far_chase') {
    const baseDist = Math.abs(anchors.farChaseOffset[2] || 8.8);
    const baseHeight = anchors.farChaseOffset[1] || 3.3;
    const portraitBoost = isPortrait ? 1.24 : 1.0;
    const dist = baseDist * portraitBoost + speedRatio * 1.15 + (input.boostActive ? 0.65 : 0);
    const height = baseHeight * (isPortrait ? 1.14 : 1.0) + speedRatio * 0.25;
    const lateralSwing = -input.steerAngle * (0.48 + drift * 0.72);

    const posX = input.x - fwdX * dist + leftX * lateralSwing;
    const posZ = input.z - fwdZ * dist + leftZ * lateralSwing;
    const camGround = input.sampleGroundY(posX, posZ);
    const posY = Math.max(input.y + height, camGround + 1.45);
    const lookAhead = 16.0 + speedRatio * 5.0;
    const lookX = input.x + fwdX * lookAhead;
    const lookZ = input.z + fwdZ * lookAhead;
    const aheadGround = input.sampleGroundY(lookX, lookZ);
    const lookY = input.y * 0.55 + aheadGround * 0.45 + 1.1;
    const fov = (isPortrait ? 66 : 62) + speedRatio * 6 + (input.boostActive ? 4.5 : 0);

    return {
      posX,
      posY,
      posZ,
      lookX,
      lookY,
      lookZ,
      fov: clamp(fov, 58, 79),
      followDamp: 9.8,
      lookDamp: 13.5,
      rollRad: -bodyRoll * 0.08,
    };
  }

  if (input.mode === 'hood') {
    const [hx, hy, hz] = anchors.hood;
    // Mount cleanly above the hood crest, fenders, windshield cowl, and Formula halo on all 34 vehicles
    // so forward sightlines are 100% unobstructed while keeping the front nose edge subtly framed below.
    const hoodY = Math.max(hy + 0.36, carHeight * 0.96, 1.04);
    const hoodZ = Math.min(carLength * 0.31, Math.max(hz + 0.42, carLength * 0.28));
    // Damp nose-dive pitch on the hood mount so heavy braking never raises the hood into the center view
    const hoodPitch = (input.slopePitch ?? 0) + (input.weightPitch ?? 0) * 0.2;

    const [rawX, rawY, rawZ] = localToWorld(
      hx,
      hoodY + heave * 0.35,
      hoodZ,
      input.x,
      input.y,
      input.z,
      input.heading,
      hoodPitch,
    );
    const camGround = input.sampleGroundY(rawX, rawZ);
    const posY = Math.max(rawY, camGround + 0.85);

    const lookDist = 34;
    const [lookX, rawLookY, lookZ] = localToWorld(
      -input.steerAngle * 0.85,
      hoodY - 0.02,
      hoodZ + lookDist,
      input.x,
      input.y,
      input.z,
      input.heading,
      hoodPitch * 0.8,
    );
    const aheadGround = input.sampleGroundY(lookX, lookZ);
    const lookY = Math.max(rawLookY, aheadGround + 0.55);
    const fov = (isPortrait ? 74 : 66) + speedRatio * 7.5 + (input.boostActive ? 5.0 : 0);

    return {
      posX: rawX,
      posY,
      posZ: rawZ,
      lookX,
      lookY,
      lookZ,
      fov: clamp(fov, 64, 85),
      followDamp: 36.0,
      lookDamp: 32.0,
      rollRad: bodyRoll * 0.22,
    };
  }

  // Bumper camera mode — low front-mounted immersive racing view
  const [bx, by, bz] = anchors.bumper;
  const bumperZ = Math.max(bz + 0.14, carLength * 0.49);
  const bumperY = Math.max(0.46, by);
  const [rawX, rawY, rawZ] = localToWorld(
    bx,
    bumperY + heave * 0.45,
    bumperZ,
    input.x,
    input.y,
    input.z,
    input.heading,
    bodyPitch * 0.65,
  );
  const camGround = input.sampleGroundY(rawX, rawZ);
  const posY = Math.max(rawY, camGround + 0.36);

  const lookDist = 32;
  const [lookX, rawLookY, lookZ] = localToWorld(
    -input.steerAngle * 0.95,
    bumperY + 0.04,
    bumperZ + lookDist,
    input.x,
    input.y,
    input.z,
    input.heading,
    bodyPitch * 0.6,
  );
  const aheadGround = input.sampleGroundY(lookX, lookZ);
  const lookY = Math.max(rawLookY, aheadGround + 0.32);
  const fov = (isPortrait ? 78 : 72) + speedRatio * 9.0 + (input.boostActive ? 5.5 : 0);

  return {
    posX: rawX,
    posY,
    posZ: rawZ,
    lookX,
    lookY,
    lookZ,
    fov: clamp(fov, 70, 90),
    followDamp: 42.0,
    lookDamp: 36.0,
    rollRad: bodyRoll * 0.18,
  };
}
