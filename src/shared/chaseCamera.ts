export interface ChaseCameraFraming {
  chaseDist: number;
  chaseHeight: number;
  lookAheadDist: number;
  lookHeight: number;
  fov: number;
  minGroundClearance: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Computes close arcade chase-camera framing (Asphalt-style low, tight rear perspective)
 * where the player car fills the lower-center foreground heroically while keeping
 * road sightlines clear over the roof, and adapts smoothly for portrait mobile screens
 * so the car never clips horizontally or hides behind bottom touch controls.
 */
export function computeChaseCameraFraming(
  aspect: number,
  speedRatio: number,
  boosting = false,
): ChaseCameraFraming {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.2 ? aspect : 16 / 9;
  const clampedSpeed = clamp(speedRatio, 0, 1.35);

  // Portrait / narrow viewports (< 1.15 aspect) widen vertical FOV and pull back slightly
  // so the 2.08m-wide car retains clean horizontal margins and clears bottom touch buttons.
  const portraitBlend = clamp((1.15 - safeAspect) / (1.15 - 0.46), 0, 1);

  const baseDist = lerp(5.8, 6.75, portraitBlend);
  const baseHeight = lerp(2.06, 2.16, portraitBlend);
  const lookAheadDist = 9.2;
  const lookHeight = lerp(0.85, 0.95, portraitBlend);
  const baseFov = lerp(54, 70, portraitBlend);

  const boostPull = boosting ? 0.25 : 0;
  const boostFov = boosting ? 4.5 : 0;

  return {
    chaseDist: baseDist + clampedSpeed * 0.55 + boostPull,
    chaseHeight: baseHeight + clampedSpeed * 0.12,
    lookAheadDist,
    lookHeight,
    fov: baseFov + clampedSpeed * 8 + boostFov,
    minGroundClearance: 1.45,
  };
}

/**
 * Projects a car-local point (x, y, z) where +Z is car forward and y=0 is road surface
 * into normalized screen coordinates (u in [0,1] left-to-right, v in [0,1] top-to-bottom).
 */
export function projectPointInChaseCam(
  x: number,
  y: number,
  z: number,
  aspect: number,
  framing: ChaseCameraFraming,
): { u: number; v: number; depth: number } {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.2 ? aspect : 16 / 9;
  const theta = Math.atan2(
    framing.chaseHeight - framing.lookHeight,
    framing.lookAheadDist + framing.chaseDist,
  );
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const dy = y - framing.chaseHeight;
  const dz = z + framing.chaseDist;
  const zCam = dz * cosT - dy * sinT;
  const yCam = dy * cosT + dz * sinT;
  const tanHalfV = Math.tan((framing.fov * Math.PI) / 360);

  const u = 0.5 + (x / (zCam * tanHalfV * safeAspect)) * 0.5;
  const v = 0.5 - (yCam / (zCam * tanHalfV)) * 0.5;
  return { u, v, depth: zCam };
}
