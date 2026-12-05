import * as THREE from 'three';
import {
  buildWorldOBBs,
  computeSurfaceMetricsForTrack,
  getEmbankmentSkirtSpread,
  resolvePropPlacementAndBounds,
  testOBBOverlap,
  WORLD_BOUNDARY_RADIUS,
  type TrackSurfaceMetrics,
} from '../../shared/propColliders';
import type { LocalOBB, WorldOBB } from '../../shared/types';
import type { TrackSample } from '../utils/spline';

export {
  buildWorldOBBs,
  computeSurfaceMetricsForTrack,
  getEmbankmentSkirtSpread,
  resolvePropPlacementAndBounds,
  testOBBOverlap,
  WORLD_BOUNDARY_RADIUS,
};
export type { LocalOBB, TrackSurfaceMetrics, WorldOBB };

export type TrackSurfaceType = 'road' | 'curb' | 'shoulder' | 'terrain';

export interface SurfaceSample {
  height: number;
  surfaceType: TrackSurfaceType;
  distFromCenter: number;
  closestIndex: number;
  tangent: THREE.Vector3;
}

/**
 * Samples the exact continuous height (meters) of the road, curb, sloped embankment,
 * or surrounding terrain at world (x, z), matching trackBuilder.ts geometry.
 */
export function sampleTrackSurfaceAt(
  x: number,
  z: number,
  lut: TrackSample[],
  trackWidth: number,
  hasCurbs: boolean,
  referenceY?: number,
): SurfaceSample {
  const fallbackTan = new THREE.Vector3(0, 0, 1);
  if (!lut || lut.length === 0) {
    return {
      height: 0,
      surfaceType: 'terrain',
      distFromCenter: Infinity,
      closestIndex: 0,
      tangent: fallbackTan,
    };
  }

  const n = lut.length;
  const halfW = trackWidth * 0.5;
  const curbW = hasCurbs ? 1.15 : 0;
  const edgeW = halfW + curbW;

  let bestScore = Infinity;
  let bestDist = Infinity;
  let bestCy = 0;
  let bestIdx = 0;
  let bestU = 0;

  for (let i = 0; i < n; i++) {
    const a = lut[i].position;
    const b = lut[(i + 1) % n].position;
    const abX = b.x - a.x;
    const abZ = b.z - a.z;
    const abLenSq = abX * abX + abZ * abZ;

    let u = 0;
    if (abLenSq > 1e-6) {
      u = THREE.MathUtils.clamp(((x - a.x) * abX + (z - a.z) * abZ) / abLenSq, 0, 1);
    }

    const cx = a.x + abX * u;
    const cz = a.z + abZ * u;
    const cy = a.y + (b.y - a.y) * u;
    const dist = Math.hypot(x - cx, z - cz);

    const outerLimit = edgeW + getEmbankmentSkirtSpread(cy);
    let score = dist;
    if (referenceY !== undefined && dist <= outerLimit) {
      score = dist * 0.25 + Math.abs(cy - referenceY) * 2.5;
    } else if (referenceY !== undefined) {
      score = dist + outerLimit;
    }

    if (score < bestScore) {
      bestScore = score;
      bestDist = dist;
      bestCy = cy;
      bestIdx = i;
      bestU = u;
    }
  }

  const t0 = lut[bestIdx].tangent;
  const t1 = lut[(bestIdx + 1) % n].tangent;
  const tangent = new THREE.Vector3().lerpVectors(t0, t1, bestU).normalize();

  const skirtSpread = getEmbankmentSkirtSpread(bestCy);
  const outerW = edgeW + skirtSpread;

  if (bestDist <= halfW) {
    return {
      height: bestCy + 0.08,
      surfaceType: 'road',
      distFromCenter: bestDist,
      closestIndex: bestIdx,
      tangent,
    };
  }
  if (hasCurbs && bestDist <= edgeW) {
    return {
      height: bestCy + 0.1,
      surfaceType: 'curb',
      distFromCenter: bestDist,
      closestIndex: bestIdx,
      tangent,
    };
  }
  if (bestDist <= outerW) {
    const alpha = THREE.MathUtils.clamp((bestDist - edgeW) / skirtSpread, 0, 1);
    const shoulderTop = Math.max(-0.02, bestCy + 0.04);
    return {
      height: THREE.MathUtils.lerp(shoulderTop, 0, alpha),
      surfaceType: 'shoulder',
      distFromCenter: bestDist,
      closestIndex: bestIdx,
      tangent,
    };
  }

  return {
    height: 0,
    surfaceType: 'terrain',
    distFromCenter: bestDist,
    closestIndex: bestIdx,
    tangent,
  };
}

const localBoxCache = new Map<string, LocalOBB[]>();

export function getCachedLocalColliders(assetId: string): LocalOBB[] {
  return (
    localBoxCache.get(assetId) ?? [
      { offsetX: 0, offsetZ: 0, halfW: 1.5, halfD: 1.5, minY: 0, maxY: 2 },
    ]
  );
}

function accumulateTriangleInBand(
  v0: THREE.Vector3,
  v1: THREE.Vector3,
  v2: THREE.Vector3,
  yLow: number,
  yHigh: number,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number; hit: boolean },
) {
  const triMinY = Math.min(v0.y, v1.y, v2.y);
  const triMaxY = Math.max(v0.y, v1.y, v2.y);
  if (triMaxY < yLow - 1e-4 || triMinY > yHigh + 1e-4) return;

  const verts = [v0, v1, v2];
  for (const v of verts) {
    if (v.y >= yLow - 1e-4 && v.y <= yHigh + 1e-4) {
      bounds.minX = Math.min(bounds.minX, v.x);
      bounds.maxX = Math.max(bounds.maxX, v.x);
      bounds.minZ = Math.min(bounds.minZ, v.z);
      bounds.maxZ = Math.max(bounds.maxZ, v.z);
      bounds.hit = true;
    }
  }

  const edges: Array<[THREE.Vector3, THREE.Vector3]> = [
    [v0, v1],
    [v1, v2],
    [v2, v0],
  ];
  for (const planeY of [yLow, yHigh]) {
    for (const [a, b] of edges) {
      const da = a.y - planeY;
      const db = b.y - planeY;
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = (planeY - a.y) / (b.y - a.y);
        const ix = a.x + (b.x - a.x) * t;
        const iz = a.z + (b.z - a.z) * t;
        bounds.minX = Math.min(bounds.minX, ix);
        bounds.maxX = Math.max(bounds.maxX, ix);
        bounds.minZ = Math.min(bounds.minZ, iz);
        bounds.maxZ = Math.max(bounds.maxZ, iz);
        bounds.hit = true;
      }
    }
  }
}

/**
 * Extracts solid ground-level and height-sliced local OBBs from any 3D GLB group.
 */
export function extractLocalColliders(assetId: string, group: THREE.Group): LocalOBB[] {
  const cached = localBoxCache.get(assetId);
  if (cached) return cached;

  group.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const colliders: LocalOBB[] = [];

  const isArchLike =
    assetId.includes('start_and_finish_line') || assetId.includes('banner_tower');
  if (isArchLike) {
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const geoBox = mesh.geometry.boundingBox;
        if (!geoBox) return;
        const mat = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
        const box = geoBox.clone().applyMatrix4(mat);
        if (box.min.y < 2.3) {
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);
          colliders.push({
            offsetX: center.x,
            offsetZ: center.z,
            halfW: Math.max(0.3, size.x * 0.5),
            halfD: Math.max(0.3, size.z * 0.5),
            minY: box.min.y,
            maxY: box.max.y,
          });
        }
      }
    });
  }

  if (colliders.length === 0) {
    const fullBox = new THREE.Box3();
    const meshEntries: Array<{ mesh: THREE.Mesh; mat: THREE.Matrix4 }> = [];
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const geoBox = mesh.geometry.boundingBox;
        if (!geoBox) return;
        const mat = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
        const box = geoBox.clone().applyMatrix4(mat);
        fullBox.union(box);
        meshEntries.push({ mesh, mat });
      }
    });

    if (meshEntries.length > 0 && !fullBox.isEmpty()) {
      const totalH = fullBox.max.y - fullBox.min.y;
      if (totalH >= 2.0) {
        const numBands = 5;
        const bands = Array.from({ length: numBands }, (_, bi) => ({
          yLow: fullBox.min.y + (bi / numBands) * totalH,
          yHigh: fullBox.min.y + ((bi + 1) / numBands) * totalH,
          minX: Infinity,
          maxX: -Infinity,
          minZ: Infinity,
          maxZ: -Infinity,
          hit: false,
        }));
        const vA = new THREE.Vector3();
        const vB = new THREE.Vector3();
        const vC = new THREE.Vector3();

        for (const { mesh, mat } of meshEntries) {
          const posAttr = mesh.geometry.getAttribute('position');
          if (!posAttr) continue;
          const idx = mesh.geometry.getIndex();
          const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);
          const stride = Math.max(1, Math.floor(triCount / 3000));
          for (let t = 0; t < triCount; t += stride) {
            const i0 = idx ? idx.getX(t * 3) : t * 3;
            const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
            const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
            vA.fromBufferAttribute(posAttr, i0).applyMatrix4(mat);
            vB.fromBufferAttribute(posAttr, i1).applyMatrix4(mat);
            vC.fromBufferAttribute(posAttr, i2).applyMatrix4(mat);
            for (const b of bands) {
              accumulateTriangleInBand(vA, vB, vC, b.yLow, b.yHigh, b);
            }
          }
        }

        for (const b of bands) {
          if (!b.hit) continue;
          const halfW = Math.max(0.35, (b.maxX - b.minX) * 0.5);
          const halfD = Math.max(0.35, (b.maxZ - b.minZ) * 0.5);
          colliders.push({
            offsetX: (b.minX + b.maxX) * 0.5,
            offsetZ: (b.minZ + b.maxZ) * 0.5,
            halfW,
            halfD,
            minY: b.yLow,
            maxY: b.yHigh,
          });
        }
      }

      if (colliders.length === 0) {
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        fullBox.getSize(size);
        fullBox.getCenter(center);
        colliders.push({
          offsetX: center.x,
          offsetZ: center.z,
          halfW: Math.max(0.45, size.x * 0.5),
          halfD: Math.max(0.45, size.z * 0.5),
          minY: fullBox.min.y,
          maxY: fullBox.max.y,
        });
      }
    } else {
      colliders.push({
        offsetX: 0,
        offsetZ: 0,
        halfW: 1.5,
        halfD: 1.5,
        minY: 0,
        maxY: 2,
      });
    }
  }

  localBoxCache.set(assetId, colliders);
  return colliders;
}

/**
 * Resolves solid hard collisions between the driven car and all placed WorldOBBs + perimeter.
 */
export function resolveCarPhysicsCollisions(
  carPos: THREE.Vector3,
  carYaw: number,
  carSpeed: number,
  worldBoxes: WorldOBB[],
  boundaryRadius = WORLD_BOUNDARY_RADIUS,
): { speed: number; yaw: number; collided: boolean } {
  let speed = carSpeed;
  let yaw = carYaw;
  let collided = false;
  const carRadius = 1.25;

  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);
  const velX = fwdX * speed;
  const velZ = fwdZ * speed;

  const bumperOffsets = [1.2, -1.2];

  for (let iter = 0; iter < 2; iter++) {
    for (const offset of bumperOffsets) {
      const sx = carPos.x + fwdX * offset;
      const sz = carPos.z + fwdZ * offset;

      for (const box of worldBoxes) {
        if (box.minY > carPos.y + 1.55 || box.maxY < carPos.y - 0.5) continue;

        const dx = sx - box.cx;
        const dz = sz - box.cz;
        const localX = dx * box.cosY - dz * box.sinY;
        const localZ = dx * box.sinY + dz * box.cosY;

        const clampedX = THREE.MathUtils.clamp(localX, -box.halfW, box.halfW);
        const clampedZ = THREE.MathUtils.clamp(localZ, -box.halfD, box.halfD);
        const diffX = localX - clampedX;
        const diffZ = localZ - clampedZ;
        const distSq = diffX * diffX + diffZ * diffZ;

        if (distSq < carRadius * carRadius) {
          collided = true;
          let pushLocalX = 0;
          let pushLocalZ = 0;
          let normalLocalX = 0;
          let normalLocalZ = 0;

          if (distSq > 1e-6) {
            const dist = Math.sqrt(distSq);
            const pen = carRadius - dist;
            normalLocalX = diffX / dist;
            normalLocalZ = diffZ / dist;
            pushLocalX = normalLocalX * pen;
            pushLocalZ = normalLocalZ * pen;
          } else {
            const penX = box.halfW - Math.abs(localX) + carRadius;
            const penZ = box.halfD - Math.abs(localZ) + carRadius;
            if (penX < penZ) {
              normalLocalX = localX >= 0 ? 1 : -1;
              pushLocalX = normalLocalX * penX;
            } else {
              normalLocalZ = localZ >= 0 ? 1 : -1;
              pushLocalZ = normalLocalZ * penZ;
            }
          }

          const pushWorldX = pushLocalX * box.cosY + pushLocalZ * box.sinY;
          const pushWorldZ = -pushLocalX * box.sinY + pushLocalZ * box.cosY;
          const nx = normalLocalX * box.cosY + normalLocalZ * box.sinY;
          const nz = -normalLocalX * box.sinY + normalLocalZ * box.cosY;

          carPos.x += pushWorldX;
          carPos.z += pushWorldZ;

          const vn = velX * nx + velZ * nz;
          if (vn < 0) {
            const impactAlignment = Math.abs(fwdX * nx + fwdZ * nz);
            if (impactAlignment > 0.68 && Math.abs(speed) > 6) {
              speed = -speed * 0.25;
            } else {
              speed *= 0.84;
              const cross = fwdX * nz - fwdZ * nx;
              yaw += Math.sign(cross) * 0.045;
            }
          }
        }
      }
    }
  }

  const bound = Math.max(20, boundaryRadius - 2);
  if (Math.abs(carPos.x) > bound) {
    carPos.x = THREE.MathUtils.clamp(carPos.x, -bound, bound);
    speed *= -0.25;
    collided = true;
  }
  if (Math.abs(carPos.z) > bound) {
    carPos.z = THREE.MathUtils.clamp(carPos.z, -bound, bound);
    speed *= -0.25;
    collided = true;
  }

  return { speed, yaw, collided };
}
