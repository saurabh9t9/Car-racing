import type { LocalOBB, WorldOBB } from './types';

export const WORLD_BOUNDARY_RADIUS = 450;

export interface TrackSurfaceMetrics {
  surfaceSize: number;
  worldBoundaryRadius: number;
  defaultMountainDistance: number;
  trackExtent: number;
}

export function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function getEmbankmentSkirtSpread(elevationY: number): number {
  return 4.5 + Math.max(0, elevationY) * 0.65;
}

/**
 * Deterministic organic elevation height along normalized track t in [0..1].
 */
export function computeTrackElevation(t: number, elevationScale: number): number {
  if (elevationScale <= 0.05) return 0;
  const angle = t * Math.PI * 2;
  // Smooth periodic waves so start/end match with C1 continuity
  const wave =
    Math.sin(angle * 2 - 0.5) * 0.55 +
    Math.cos(angle * 3 + 0.8) * 0.3 +
    Math.sin(angle + 1.2) * 0.15;
  return Math.max(0, (wave + 1.0) * 0.5 * elevationScale);
}

/**
 * Computes 3D ground surface dimensions, playable arena bounds, and horizon ring distance
 * proportionally from the built track's length and outer spatial extent.
 */
export function computeSurfaceMetricsForTrack(
  totalLength: number,
  trackExtent: number,
): TrackSurfaceMetrics {
  const safeLength = Math.max(40, totalLength);
  const safeExtent = Math.max(30, trackExtent);
  const minPlayableHalf = safeExtent + 48;
  const surfaceSize = Math.round(
    clampNum(Math.max(safeLength * 2.6, minPlayableHalf * 3.2), 480, 6400),
  );
  const worldBoundaryRadius = Math.round(Math.max(minPlayableHalf, surfaceSize * 0.28));
  const defaultMountainDistance = Math.round(
    clampNum(worldBoundaryRadius * 0.86, safeExtent + 32, surfaceSize * 0.43),
  );
  return {
    surfaceSize,
    worldBoundaryRadius,
    defaultMountainDistance,
    trackExtent: safeExtent,
  };
}

/**
 * Builds world-space OBBs for a placed prop given its local OBBs and transform.
 */
export function buildWorldOBBs(
  instanceId: string,
  localBoxes: LocalOBB[],
  position: [number, number, number],
  rotationY: number,
  scale: [number, number, number],
): WorldOBB[] {
  const cosY = Math.cos(rotationY);
  const sinY = Math.sin(rotationY);
  const sx = Math.abs(scale[0]);
  const sy = Math.abs(scale[1]);
  const sz = Math.abs(scale[2]);
  const out: WorldOBB[] = [];

  for (const lb of localBoxes) {
    const lx = lb.offsetX * scale[0];
    const lz = lb.offsetZ * scale[2];
    const cx = position[0] + lx * cosY + lz * sinY;
    const cz = position[2] - lx * sinY + lz * cosY;

    out.push({
      instanceId,
      cx,
      cz,
      halfW: Math.max(0.25, lb.halfW * sx),
      halfD: Math.max(0.25, lb.halfD * sz),
      cosY,
      sinY,
      minY: position[1] + lb.minY * sy,
      maxY: position[1] + lb.maxY * sy,
    });
  }
  return out;
}

/**
 * 2D Separating Axis Theorem (SAT) overlap test between two horizontal OBBs.
 * Returns the minimum translation vector [pushX, pushZ] to move A out of B, or null if separated.
 */
export function testOBBOverlap(
  a: WorldOBB,
  b: WorldOBB,
  padding = 0.25,
): [number, number] | null {
  if (a.maxY < b.minY - 0.1 || a.minY > b.maxY + 0.1) return null;

  const dx = a.cx - b.cx;
  const dz = a.cz - b.cz;

  const axes: [number, number][] = [
    [a.cosY, -a.sinY],
    [a.sinY, a.cosY],
    [b.cosY, -b.sinY],
    [b.sinY, b.cosY],
  ];

  let minOverlap = Infinity;
  let bestAxisX = 1;
  let bestAxisZ = 0;

  for (const [ax, az] of axes) {
    const projDist = Math.abs(dx * ax + dz * az);

    const aAxisXx = a.cosY;
    const aAxisXz = -a.sinY;
    const aAxisZx = a.sinY;
    const aAxisZz = a.cosY;

    const bAxisXx = b.cosY;
    const bAxisXz = -b.sinY;
    const bAxisZx = b.sinY;
    const bAxisZz = b.cosY;

    const rA =
      (a.halfW + padding * 0.5) * Math.abs(aAxisXx * ax + aAxisXz * az) +
      (a.halfD + padding * 0.5) * Math.abs(aAxisZx * ax + aAxisZz * az);
    const rB =
      (b.halfW + padding * 0.5) * Math.abs(bAxisXx * ax + bAxisXz * az) +
      (b.halfD + padding * 0.5) * Math.abs(bAxisZx * ax + bAxisZz * az);

    const overlap = rA + rB - projDist;
    if (overlap <= 0) {
      return null;
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = dx * ax + dz * az >= 0 ? 1 : -1;
      bestAxisX = ax * sign;
      bestAxisZ = az * sign;
    }
  }

  return [bestAxisX * minOverlap, bestAxisZ * minOverlap];
}

/**
 * Clamps a prop inside the playable terrain bounds and optionally resolves solid overlap
 * against all other placed props (skipped when `allowOverlap` is true for scenery blending).
 */
export function resolvePropPlacementAndBounds(
  candidatePos: [number, number, number],
  candidateRotY: number,
  candidateScale: [number, number, number],
  candidateLocalBoxes: LocalOBB[],
  otherWorldBoxes: WorldOBB[],
  minGroundY = 0,
  allowOverlap = false,
  boundaryRadius = WORLD_BOUNDARY_RADIUS,
): [number, number, number] {
  let x = candidatePos[0];
  const y = Math.max(minGroundY, candidatePos[1]);
  let z = candidatePos[2];

  let maxHalf = 1.5;
  for (const lb of candidateLocalBoxes) {
    const ext = Math.max(
      Math.abs(lb.offsetX) + lb.halfW * Math.abs(candidateScale[0]),
      Math.abs(lb.offsetZ) + lb.halfD * Math.abs(candidateScale[2]),
    );
    maxHalf = Math.max(maxHalf, ext);
  }
  const boundLimit = Math.max(20, boundaryRadius - Math.min(80, maxHalf));
  x = clampNum(x, -boundLimit, boundLimit);
  z = clampNum(z, -boundLimit, boundLimit);

  if (allowOverlap || otherWorldBoxes.length === 0) {
    return [x, y, z];
  }

  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    const candWorld = buildWorldOBBs(
      '__candidate__',
      candidateLocalBoxes,
      [x, y, z],
      candidateRotY,
      candidateScale,
    );
    for (const cBox of candWorld) {
      for (const oBox of otherWorldBoxes) {
        const mtv = testOBBOverlap(cBox, oBox, 0.35);
        if (mtv) {
          x = clampNum(x + mtv[0], -boundLimit, boundLimit);
          z = clampNum(z + mtv[1], -boundLimit, boundLimit);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  return [x, y, z];
}
