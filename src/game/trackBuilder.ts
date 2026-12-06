import * as THREE from 'three';
import { getEmbankmentSkirtSpread } from '../shared/propColliders';
import type { WaterRenderMode } from '../shared/graphicsQuality';
import {
  DEFAULT_SAKURA_FOOTPRINTS,
  generateSakuraSceneryPlacements,
  type PropFootprint,
  type SakuraModelKey,
} from '../shared/sceneryPlacement';
import { computeTrackTurnSignage, sampleTrackAt, sampleTrackSurfaceElevation } from '../shared/trackMath';
import type { CompiledTrack, ObstacleKind, TrackTheme, WeatherPreset } from '../shared/types';
import {
  computeTrackOuterRadius,
  findSafeWaterPockets,
  resolveWaterAppearance,
  type SafeWaterPocket,
} from '../shared/waterPlacement';
import {
  getDefaultWeatherForTheme,
  resolveEnvironmentLighting,
  type EnvironmentLightingProfile,
} from '../shared/weather';
import { glbFactory } from '../trackBuilder/engine/glbFactory';
import { buildBiomeLandmarksAndInfra } from './biomeLandmarks';
import { getCachedCustomEnv } from './customModels';
import {
  cloneEnvAssetGroup,
  getAsphaltRoadTexture,
  getBiomeTerrainTexture,
  getConcreteBarrierTexture,
  getEnvAsset,
  type EnvModelId,
} from './envAssets';
import { createManagedWater, type ManagedWaterSurface } from './waterUtils';
import type { RoadWeatherUniforms, TrackWeatherBindings } from './WeatherController';

export type { EnvironmentLightingProfile as ThemePalette };

export const TRACK_THEMES: Record<TrackTheme, EnvironmentLightingProfile> = {
  alpine: resolveEnvironmentLighting('alpine', 'sunny'),
  sunset: resolveEnvironmentLighting('sunset', 'sunny'),
  midnight: resolveEnvironmentLighting('midnight', getDefaultWeatherForTheme('midnight')),
  coastal: resolveEnvironmentLighting('coastal', 'sunny'),
  sakura: resolveEnvironmentLighting('sakura', 'sunny'),
};

function createAsphaltMicroBumpTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 128, 128);

  for (let i = 0; i < 1100; i++) {
    const x = Math.random() * 128;
    const y = Math.random() * 128;
    const bright = Math.random() > 0.5;
    ctx.fillStyle = bright ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.22)';
    ctx.fillRect(x, y, 2, 2);
  }

  const bumpMap = new THREE.CanvasTexture(canvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  return bumpMap;
}

function createDashedCenterTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 32, 128);
  ctx.fillStyle = 'rgba(245, 248, 252, 0.68)';
  ctx.fillRect(6, 12, 20, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  return tex;
}

function createCurbTexture(primary: string, secondary: string, maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = secondary;
  ctx.fillRect(0, 64, 64, 64);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  return tex;
}

function createCheckerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const sq = 16;
  for (let y = 0; y < 64; y += sq) {
    for (let x = 0; x < 128; x += sq) {
      ctx.fillStyle = (x / sq + y / sq) % 2 === 0 ? '#f8fafc' : '#111827';
      ctx.fillRect(x, y, sq, sq);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createBrakingBoardTexture(distanceLabel: '150' | '100' | '50'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 128, 192);
  ctx.strokeStyle = '#ff4d2e';
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, 116, 180);

  // Diagonal hazard header bar
  ctx.fillStyle = '#ff4d2e';
  ctx.fillRect(14, 16, 100, 22);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 54px "Oxanium", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(distanceLabel, 64, 108);
  ctx.font = '600 18px "JetBrains Mono", monospace';
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText('METERS', 64, 156);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createApexChevronTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, 248, 120);

  for (let i = 0; i < 3; i++) {
    const ox = 28 + i * 74;
    ctx.fillStyle = i % 2 === 0 ? '#ff4d2e' : '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(ox, 20);
    ctx.lineTo(ox + 34, 20);
    ctx.lineTo(ox + 60, 64);
    ctx.lineTo(ox + 34, 108);
    ctx.lineTo(ox, 108);
    ctx.lineTo(ox + 26, 64);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildRibbonGeometry(
  track: CompiledTrack,
  leftOffset: number,
  rightOffset: number,
  yHeight: number,
  vRepeatPerMeter: number,
  uRepeat = 1,
): THREE.BufferGeometry {
  const samples = track.samples;
  const n = samples.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const dist = i === n ? track.totalLength : s.s;
    const v = dist * vRepeatPerMeter;

    const lx = s.x + s.nx * leftOffset;
    const lz = s.z + s.nz * leftOffset;
    const rx = s.x + s.nx * rightOffset;
    const rz = s.z + s.nz * rightOffset;

    const base = i * 6;
    const sy = s.y ?? 0;
    positions[base] = lx;
    positions[base + 1] = yHeight + sy;
    positions[base + 2] = lz;
    positions[base + 3] = rx;
    positions[base + 4] = yHeight + sy;
    positions[base + 5] = rz;

    normals[base] = 0;
    normals[base + 1] = 1;
    normals[base + 2] = 0;
    normals[base + 3] = 0;
    normals[base + 4] = 1;
    normals[base + 5] = 0;

    const uvBase = i * 4;
    uvs[uvBase] = 0;
    uvs[uvBase + 1] = v;
    uvs[uvBase + 2] = uRepeat;
    uvs[uvBase + 3] = v;

    if (i < n) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildBarrierWallGeometry(
  track: CompiledTrack,
  offset: number,
  yBottom: number,
  yTop: number,
  faceOutwardSign: number,
  uRepeatPerMeter: number,
): THREE.BufferGeometry {
  const samples = track.samples;
  const n = samples.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const dist = i === n ? track.totalLength : s.s;
    const u = dist * uRepeatPerMeter;

    const wx = s.x + s.nx * offset;
    const wz = s.z + s.nz * offset;

    const base = i * 6;
    const sy = s.y ?? 0;
    positions[base] = wx;
    positions[base + 1] = yBottom + sy;
    positions[base + 2] = wz;
    positions[base + 3] = wx;
    positions[base + 4] = yTop + sy;
    positions[base + 5] = wz;

    normals[base] = s.nx * faceOutwardSign;
    normals[base + 1] = 0;
    normals[base + 2] = s.nz * faceOutwardSign;
    normals[base + 3] = s.nx * faceOutwardSign;
    normals[base + 4] = 0;
    normals[base + 5] = s.nz * faceOutwardSign;

    const uvBase = i * 4;
    uvs[uvBase] = u;
    uvs[uvBase + 1] = 0;
    uvs[uvBase + 2] = u;
    uvs[uvBase + 3] = 1;

    if (i < n) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      if (faceOutwardSign < 0) {
        indices.push(a, c, b, b, c, d);
      } else {
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildEmbankmentSkirtGeometry(
  track: CompiledTrack,
  innerEdgeWidth: number,
  sideSign: -1 | 1,
): THREE.BufferGeometry {
  const samples = track.samples;
  const n = samples.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const dist = i === n ? track.totalLength : s.s;
    const v = dist * 0.08;
    const roadY = s.y ?? 0;
    const spread = getEmbankmentSkirtSpread(roadY);

    const innerOff = sideSign * innerEdgeWidth;
    const outerOff = sideSign * (innerEdgeWidth + spread);

    const ix = s.x + s.nx * innerOff;
    const iz = s.z + s.nz * innerOff;
    const ox = s.x + s.nx * outerOff;
    const oz = s.z + s.nz * outerOff;

    const base = i * 6;
    const uvBase = i * 4;
    if (sideSign < 0) {
      // Left side: outerOffset < innerOffset so triangle winding (a,b,c, b,d,c) faces upward
      positions[base] = ox;
      positions[base + 1] = -0.05;
      positions[base + 2] = oz;
      positions[base + 3] = ix;
      positions[base + 4] = roadY + 0.015;
      positions[base + 5] = iz;
    } else {
      positions[base] = ix;
      positions[base + 1] = roadY + 0.015;
      positions[base + 2] = iz;
      positions[base + 3] = ox;
      positions[base + 4] = -0.05;
      positions[base + 5] = oz;
    }

    uvs[uvBase] = 0;
    uvs[uvBase + 1] = v;
    uvs[uvBase + 2] = 1;
    uvs[uvBase + 3] = v;

    if (i < n) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Sky atmosphere, clouds, sun halo, and night starfield are rendered procedurally by WeatherController.

let sharedBeaconMat: THREE.MeshStandardMaterial | null = null;
function getSharedBeaconMat(): THREE.MeshStandardMaterial {
  if (!sharedBeaconMat) {
    sharedBeaconMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    sharedBeaconMat.userData.sharedEnvMat = true;
  }
  return sharedBeaconMat;
}

function buildObstacleMesh(
  kind: ObstacleKind,
  concreteTex: THREE.Texture,
): THREE.Group {
  const obsGroup = new THREE.Group();

  if (kind === 'barricade') {
    const redBarrier = cloneEnvAssetGroup('barrier_red');
    const whiteBarrier = cloneEnvAssetGroup('barrier_white');
    if (redBarrier && whiteBarrier) {
      redBarrier.scale.setScalar(1.35);
      whiteBarrier.scale.setScalar(1.35);
      redBarrier.position.set(-1.1, 0, 0);
      whiteBarrier.position.set(1.1, 0, 0);
      obsGroup.add(redBarrier, whiteBarrier);

      const beaconMat = getSharedBeaconMat();
      for (const bx of [-1.1, 1.1]) {
        const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.2, 8), beaconMat);
        beacon.position.set(bx, 1.56, 0);
        obsGroup.add(beacon);
      }
      return obsGroup;
    }

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: concreteTex,
      roughness: 0.78,
      metalness: 0.08,
    });
    const wall = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.1, 0.9), concreteMat);
    wall.position.y = 0.55;
    wall.castShadow = true;
    wall.receiveShadow = true;
    obsGroup.add(wall);
    return obsGroup;
  }

  if (kind === 'tire_stack') {
    const tyreBarrier = cloneEnvAssetGroup('tyre_barrier');
    if (tyreBarrier) {
      tyreBarrier.scale.set(0.95, 1.05, 0.95);
      obsGroup.add(tyreBarrier);
      return obsGroup;
    }

    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x1a1e26,
      roughness: 0.86,
      metalness: 0.08,
    });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xe63928, roughness: 0.5 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });

    const ringPositions = [
      { x: -0.58, y: 0.28, z: 0.25, mat: redMat },
      { x: 0.58, y: 0.28, z: 0.25, mat: whiteMat },
      { x: 0, y: 0.28, z: -0.52, mat: redMat },
      { x: -0.35, y: 0.72, z: -0.1, mat: whiteMat },
      { x: 0.35, y: 0.72, z: -0.1, mat: redMat },
      { x: 0, y: 1.16, z: -0.08, mat: whiteMat },
    ];
    for (const rp of ringPositions) {
      const tire = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.22, 10, 18), rubberMat);
      tire.rotation.x = Math.PI * 0.5;
      tire.position.set(rp.x, rp.y, rp.z);
      tire.castShadow = true;
      tire.receiveShadow = true;
      obsGroup.add(tire);

      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.09, 16, 1, true), rp.mat);
      stripe.position.set(rp.x, rp.y, rp.z);
      obsGroup.add(stripe);
    }
    return obsGroup;
  }

  // cone_cluster: prefer new detailed traffic_cone GLB, fallback to pylon GLB or procedural cone
  const offsets = [
    { x: 0, z: 0.52 },
    { x: -0.55, z: -0.38 },
    { x: 0.55, z: -0.38 },
  ];
  for (const off of offsets) {
    const coneModel = cloneEnvAssetGroup('traffic_cone') ?? cloneEnvAssetGroup('pylon');
    if (coneModel) {
      coneModel.position.set(off.x, 0, off.z);
      coneModel.scale.setScalar(1.05);
      obsGroup.add(coneModel);
    } else {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, 0.92, 10),
        new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.4 }),
      );
      cone.position.set(off.x, 0.46, off.z);
      obsGroup.add(cone);
    }
  }
  return obsGroup;
}

interface SceneryPlacement {
  x: number;
  y?: number;
  z: number;
  scale: number;
  rotY: number;
}

interface SceneryLodChunk {
  group: THREE.Group;
  centerX: number;
  centerZ: number;
  radius: number;
}

function addInstancedGlbProps(
  group: THREE.Group,
  modelId: EnvModelId,
  placements: SceneryPlacement[],
  castShadows = false,
  lodChunks?: SceneryLodChunk[],
): boolean {
  if (placements.length === 0) return true;
  lodChunks ??= group.userData.sceneryLodChunks as SceneryLodChunk[] | undefined;
  const asset = getEnvAsset(modelId);
  if (!asset || asset.parts.length === 0) return false;

  const buckets = new Map<string, { placements: SceneryPlacement[]; x: number; z: number; radius: number }>();
  const chunkSize = 50;
  const assetHorizRadius = Math.hypot(asset.size.x, asset.size.z) * 0.5;
  if (!lodChunks || placements.length <= 2) {
    let sx = 0;
    let sz = 0;
    for (const p of placements) {
      sx += p.x;
      sz += p.z;
    }
    const cx = sx / placements.length;
    const cz = sz / placements.length;
    let maxR = 0;
    for (const p of placements) {
      const r = Math.hypot(p.x - cx, p.z - cz);
      if (r > maxR) maxR = r;
    }
    buckets.set('all', { placements, x: cx, z: cz, radius: maxR + assetHorizRadius });
  } else {
    for (const placement of placements) {
      const cellX = Math.floor(placement.x / chunkSize);
      const cellZ = Math.floor(placement.z / chunkSize);
      const key = `${cellX}:${cellZ}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          placements: [],
          x: 0,
          z: 0,
          radius: 0,
        };
        buckets.set(key, bucket);
      }
      bucket.placements.push(placement);
    }
    for (const bucket of buckets.values()) {
      let sx = 0;
      let sz = 0;
      for (const p of bucket.placements) {
        sx += p.x;
        sz += p.z;
      }
      bucket.x = sx / bucket.placements.length;
      bucket.z = sz / bucket.placements.length;
      let maxR = 0;
      for (const p of bucket.placements) {
        const r = Math.hypot(p.x - bucket.x, p.z - bucket.z);
        if (r > maxR) maxR = r;
      }
      bucket.radius = maxR + assetHorizRadius;
    }
  }

  const dummy = new THREE.Object3D();
  const finalMat = new THREE.Matrix4();
  for (const bucket of buckets.values()) {
    const batchRoot = lodChunks ? new THREE.Group() : group;
    if (lodChunks) {
      batchRoot.name = `scenery-${modelId}`;
      group.add(batchRoot);
      lodChunks.push({ group: batchRoot, centerX: bucket.x, centerZ: bucket.z, radius: bucket.radius });
    }

    for (const part of asset.parts) {
      const inst = new THREE.InstancedMesh(part.geometry, part.material, bucket.placements.length);
      inst.userData.sharedEnvGeo = true;
      inst.userData.sharedEnvMat = true;
      inst.castShadow = castShadows;
      inst.receiveShadow = true;

      for (let i = 0; i < bucket.placements.length; i++) {
        const pl = bucket.placements[i];
        dummy.position.set(pl.x, pl.y ?? 0, pl.z);
        dummy.rotation.set(0, pl.rotY, 0);
        dummy.scale.setScalar(pl.scale);
        dummy.updateMatrix();
        finalMat.multiplyMatrices(dummy.matrix, part.localMatrix);
        inst.setMatrixAt(i, finalMat);
      }

      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      batchRoot.add(inst);
    }
  }
  return true;
}

export interface BuiltTrackScene {
  group: THREE.Group;
  palette: EnvironmentLightingProfile;
  obstacleMeshes: Map<string, THREE.Group>;
  weatherBindings: TrackWeatherBindings;
  updateLod: (x: number, z: number, maxDistance: number) => void;
  setLowDetailMode: (lowDetail: boolean) => void;
  setWaterRenderMode: (mode: WaterRenderMode) => void;
  dispose: () => void;
}

function attachWetPuddleRoadShader(
  roadMat: THREE.MeshStandardMaterial,
  uniforms: RoadWeatherUniforms,
  roadURepeat: number,
): void {
  const safeURepeat = Math.max(1, roadURepeat);
  roadMat.customProgramCacheKey = () => `turbo-drifter-wet-road-v2-${safeURepeat}`;
  roadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uPuddleStrength = uniforms.uPuddleStrength;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uSnowCover = uniforms.uSnowCover;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vRoadWorldPos;
varying float vRoadAcross;`,
      )
      .replace(
        '#include <project_vertex>',
        `vRoadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vRoadAcross = uv.x / ${safeURepeat.toFixed(1)};
#include <project_vertex>`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWetness;
uniform float uPuddleStrength;
uniform float uTime;
uniform float uSnowCover;
varying vec3 vRoadWorldPos;
varying float vRoadAcross;

float roadHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float roadNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(roadHash(i), roadHash(i + vec2(1.0, 0.0)), f.x),
    mix(roadHash(i + vec2(0.0, 1.0)), roadHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float computeRoadPuddleMask(vec2 wp) {
  float n = roadNoise(wp * 0.085) * 0.65 + roadNoise(wp * 0.24 + vec2(5.3, 9.1)) * 0.35;
  return smoothstep(0.56 - uPuddleStrength * 0.24, 0.78 - uPuddleStrength * 0.16, n) * uPuddleStrength;
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float grooveL = exp(-pow((vRoadAcross - 0.30) * 10.0, 2.0));
float grooveR = exp(-pow((vRoadAcross - 0.70) * 10.0, 2.0));
float tireRubber = clamp(grooveL + grooveR, 0.0, 1.0) * (1.0 - uSnowCover * 0.85);
diffuseColor.rgb *= mix(1.0, 0.86, tireRubber);
float rwMask = computeRoadPuddleMask(vRoadWorldPos.xz);
float wetDarken = mix(1.0, 0.66, clamp(uWetness * 0.72 + rwMask * 0.36, 0.0, 1.0));
diffuseColor.rgb *= wetDarken;
if (uSnowCover > 0.05) {
  float frostN = roadNoise(vRoadWorldPos.xz * 0.22);
  float frostMask = smoothstep(0.52, 0.85, frostN) * uSnowCover * 0.42;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.91, 0.96), frostMask);
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float rpMask = computeRoadPuddleMask(vRoadWorldPos.xz);
float ripple = 0.0;
if (uWetness > 0.5 && rpMask > 0.2) {
  vec2 cell = floor(vRoadWorldPos.xz * 1.15);
  vec2 local = fract(vRoadWorldPos.xz * 1.15) - 0.5;
  float seed = roadHash(cell);
  float tPhase = fract(uTime * 1.65 + seed);
  float dRing = abs(length(local) - tPhase * 0.46);
  ripple = smoothstep(0.06, 0.0, dRing) * (1.0 - tPhase) * rpMask * 0.18;
}
roughnessFactor = clamp(mix(roughnessFactor, 0.05, rpMask * 0.9) + ripple, 0.04, 1.0);`,
      );
  };
}

export function buildTrackScene(
  track: CompiledTrack,
  maxAnisotropy: number,
  weather: WeatherPreset = getDefaultWeatherForTheme(track.def.theme),
  isSoftwareGl = false,
  waterRenderMode: WaterRenderMode = isSoftwareGl ? 'lightweight-flow' : 'planar-reflective',
): BuiltTrackScene {
  const group = new THREE.Group();
  let disposed = false;
  const palette = resolveEnvironmentLighting(track.def.theme, weather);
  const halfW = track.def.roadWidth * 0.5;
  const elevScale = track.def.elevationScale ?? track.def.builderTrack?.elevationScale ?? 0;
  const curbStyle = track.def.curbStyle ?? track.def.builderTrack?.curbStyle ?? 'red-white';
  const obstacleMeshes = new Map<string, THREE.Group>();
  const sceneryLodChunks: SceneryLodChunk[] = [];
  group.userData.sceneryLodChunks = sceneryLodChunks;

  const lampBulbMats: THREE.MeshStandardMaterial[] = [];
  const cityWindowMats: THREE.MeshStandardMaterial[] = [];
  const lightPostPositions: Array<{ x: number; y: number; z: number; rotY: number }> = [];
  const waters: ManagedWaterSurface[] = [];
  const oceanMat: THREE.MeshStandardMaterial | null = null;
  let boostMat: THREE.MeshStandardMaterial | null = null;

  const terrainTex = getBiomeTerrainTexture(track.def.theme, maxAnisotropy);
  const asphaltTex = getAsphaltRoadTexture(maxAnisotropy);
  const concreteTex = getConcreteBarrierTexture(maxAnisotropy);

  const trackOuterRadius = computeTrackOuterRadius(track.samples);
  const waterSunDir = new THREE.Vector3(...palette.sunDirection).normalize();
  const waterAppearance = resolveWaterAppearance(track.def.theme, palette.weather);
  const ringWaterInnerRadius =
    track.def.theme === 'coastal'
      ? Math.max(235, trackOuterRadius + 34)
      : track.def.theme === 'midnight'
        ? Math.max(245, trackOuterRadius + 38)
        : Number.POSITIVE_INFINITY;

  // 1. Extended Ground Terrain with biome-matched real photorealistic surface texture
  const terrainRadius = Number.isFinite(ringWaterInnerRadius) ? ringWaterInnerRadius + 1.5 : 750;
  const terrainGeo = new THREE.CircleGeometry(terrainRadius, 48);
  terrainGeo.rotateX(-Math.PI * 0.5);
  const terrainMat = new THREE.MeshStandardMaterial({
    color: palette.terrainColor,
    map: terrainTex,
    roughness: palette.hasRain ? 0.68 : 0.94,
    metalness: palette.hasRain ? 0.06 : 0.02,
    envMapIntensity: 0.35,
  });
  terrainMat.userData.sharedEnvTex = true;
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.position.y = 0;
  terrain.receiveShadow = true;
  group.add(terrain);

  // Water bodies via Three.js Water.js: coastal ocean, midnight marina harbor, and safe alpine/sakura ponds
  const waterPockets: SafeWaterPocket[] =
    track.def.theme === 'alpine' || track.def.theme === 'sakura'
      ? findSafeWaterPockets({
          samples: track.samples,
          roadWidth: track.def.roadWidth,
          elevScale,
          placedProps: track.def.placedProps,
          maxPockets: 2,
          minRadius: 17,
          maxRadius: 27,
        })
      : [];

  if (Number.isFinite(ringWaterInnerRadius)) {
    const seaGeo = new THREE.RingGeometry(ringWaterInnerRadius, 760, 48);
    const seaWater = createManagedWater(seaGeo, {
      sunDirection: waterSunDir,
      sunColor: palette.sunColor,
      waterColor: waterAppearance.waterColorHex,
      skyHorizonColor: palette.skyColor,
      skyZenithColor: palette.skyZenithColor,
      fogColor: palette.fogColor,
      fogDensity: palette.fogDensity,
      distortionScale: waterAppearance.distortionScale,
      rippleSize: waterAppearance.rippleSize,
      alpha: 1.0,
      fog: true,
      isSoftwareGl,
      renderMode: waterRenderMode,
    });
    seaWater.group.position.y = 0.016;
    group.add(seaWater.group);
    waters.push(seaWater);
  } else if (waterPockets.length > 0) {
    const rimMat = new THREE.MeshStandardMaterial({
      color: track.def.theme === 'sakura' ? 0x6e686b : 0x5c665f,
      roughness: 0.94,
      metalness: 0.02,
    });
    for (const pocket of waterPockets) {
      const rimGeo = new THREE.RingGeometry(Math.max(4, pocket.radius - 0.8), pocket.radius + 2.4, 36);
      rimGeo.rotateX(-Math.PI * 0.5);
      const rimMesh = new THREE.Mesh(rimGeo, rimMat);
      rimMesh.position.set(pocket.x, 0.016, pocket.z);
      rimMesh.receiveShadow = true;
      group.add(rimMesh);

      const pondGeo = new THREE.CircleGeometry(pocket.radius, 36);
      const pondWater = createManagedWater(pondGeo, {
        sunDirection: waterSunDir,
        sunColor: palette.sunColor,
        waterColor: waterAppearance.waterColorHex,
        skyHorizonColor: palette.skyColor,
        skyZenithColor: palette.skyZenithColor,
        fogColor: palette.fogColor,
        fogDensity: palette.fogDensity,
        distortionScale: waterAppearance.distortionScale,
        rippleSize: waterAppearance.rippleSize,
        alpha: 0.95,
        fog: true,
        isSoftwareGl,
        renderMode: waterRenderMode,
      });
      pondWater.group.position.set(pocket.x, 0.025, pocket.z);
      group.add(pondWater.group);
      waters.push(pondWater);
    }
  }

  // 2. Main Asphalt Road Ribbon with real motorsport tarmac texture + micro-relief bump + dynamic wet/puddle/racing-line shader
  const roadWeatherUniforms: RoadWeatherUniforms = {
    uWetness: { value: palette.roadWetness },
    uPuddleStrength: { value: palette.puddleIntensity },
    uTime: { value: 0 },
    uSnowCover: { value: palette.snowCover },
  };
  const asphaltBump = createAsphaltMicroBumpTexture(maxAnisotropy);
  const roadURepeat = Math.max(2, Math.round(track.def.roadWidth / 7));
  const roadGeo = buildRibbonGeometry(track, -halfW, halfW, 0.025, 0.14, roadURepeat);
  const roadMat = new THREE.MeshStandardMaterial({
    color: palette.roadColor,
    map: asphaltTex,
    bumpMap: asphaltBump,
    bumpScale: palette.hasRain ? 0.018 : 0.034,
    roughness: palette.roadRoughness,
    metalness: palette.roadMetalness,
    envMapIntensity: palette.roadEnvIntensity,
  });
  attachWetPuddleRoadShader(roadMat, roadWeatherUniforms, roadURepeat);
  roadMat.userData.sharedEnvTex = true;
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  // Crisp white shoulder lines & dashed centerline (disjoint Y + polygonOffset)
  const edgeLineMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.55,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const leftLineGeo = buildRibbonGeometry(track, -halfW + 0.25, -halfW + 0.52, 0.036, 0.1);
  const rightLineGeo = buildRibbonGeometry(track, halfW - 0.52, halfW - 0.25, 0.036, 0.1);
  group.add(new THREE.Mesh(leftLineGeo, edgeLineMat), new THREE.Mesh(rightLineGeo, edgeLineMat));

  const centerDashTex = createDashedCenterTexture(maxAnisotropy);
  const centerLineMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: centerDashTex,
    transparent: true,
    roughness: 0.55,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const centerLineGeo = buildRibbonGeometry(track, -0.14, 0.14, 0.038, 0.09);
  group.add(new THREE.Mesh(centerLineGeo, centerLineMat));

  // 3. Painted Apex Curbs on both shoulders (y = 0.05) + Optional Embankment Skirts
  const curbColors: [string, string] =
    curbStyle === 'blue-white'
      ? ['#2563eb', '#f8fafc']
      : curbStyle === 'yellow-black'
        ? ['#eab308', '#1e293b']
        : [palette.curbPrimary, palette.curbSecondary];
  const curbTex = createCurbTexture(curbColors[0], curbColors[1], maxAnisotropy);
  if (curbStyle !== 'none') {
    const curbMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: curbTex,
      roughness: 0.65,
      metalness: 0.08,
    });
    const leftCurbGeo = buildRibbonGeometry(track, -halfW - 1.35, -halfW + 0.05, 0.05, 0.22);
    const rightCurbGeo = buildRibbonGeometry(track, halfW - 0.05, halfW + 1.35, 0.05, 0.22);
    const leftCurb = new THREE.Mesh(leftCurbGeo, curbMat);
    const rightCurb = new THREE.Mesh(rightCurbGeo, curbMat);
    leftCurb.receiveShadow = true;
    rightCurb.receiveShadow = true;
    group.add(leftCurb, rightCurb);
  }

  if (elevScale > 0.05) {
    const skirtMat = new THREE.MeshStandardMaterial({
      color: palette.terrainColor,
      map: terrainTex,
      roughness: 0.92,
      metalness: 0.02,
    });
    skirtMat.userData.sharedEnvTex = true;
    const innerEdge = halfW + (curbStyle === 'none' ? 0.05 : 1.35);
    const leftSkirt = new THREE.Mesh(buildEmbankmentSkirtGeometry(track, innerEdge, -1), skirtMat);
    const rightSkirt = new THREE.Mesh(buildEmbankmentSkirtGeometry(track, innerEdge, 1), skirtMat);
    leftSkirt.receiveShadow = true;
    rightSkirt.receiveShadow = true;
    group.add(leftSkirt, rightSkirt);
  }

  // 4. Continuous Concrete & Armco Guardrail Barriers along outer boundaries
  const barrierOffset = halfW + 4.35;
  const barrierMat = new THREE.MeshStandardMaterial({
    color: 0xd0d8e2,
    map: concreteTex,
    roughness: 0.68,
    metalness: 0.18,
    envMapIntensity: 0.35,
    side: THREE.DoubleSide,
  });
  barrierMat.userData.sharedEnvTex = true;
  const leftWallGeo = buildBarrierWallGeometry(track, -barrierOffset, 0.0, 1.15, 1, 0.18);
  const rightWallGeo = buildBarrierWallGeometry(track, barrierOffset, 0.0, 1.15, -1, 0.18);
  const leftWall = new THREE.Mesh(leftWallGeo, barrierMat);
  const rightWall = new THREE.Mesh(rightWallGeo, barrierMat);
  leftWall.receiveShadow = true;
  rightWall.receiveShadow = true;
  group.add(leftWall, rightWall);

  // Steel Barrier Posts + Reflector Caps along the continuous wall
  const postCount = Math.min(180, Math.floor(track.samples.length / 2));
  const postGeo = new THREE.BoxGeometry(0.28, 1.32, 0.34);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.65, roughness: 0.35 });
  const capGeo = new THREE.BoxGeometry(0.32, 0.18, 0.42);
  const capMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.15 });
  const posts = new THREE.InstancedMesh(postGeo, postMat, postCount * 2);
  const caps = new THREE.InstancedMesh(capGeo, capMat, postCount * 2);
  const dummy = new THREE.Object3D();
  const colorHelper = new THREE.Color();

  let bIdx = 0;
  for (let i = 0; i < postCount; i++) {
    const s = track.samples[Math.floor((i / postCount) * track.samples.length)];
    const yaw = Math.atan2(s.tx, s.tz);
    const sy = s.y ?? 0;
    for (const side of [-1, 1]) {
      const offset = side * (barrierOffset + 0.12);
      dummy.position.set(s.x + s.nx * offset, 0.66 + sy, s.z + s.nz * offset);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      posts.setMatrixAt(bIdx, dummy.matrix);

      dummy.position.set(s.x + s.nx * (side * (barrierOffset - 0.05)), 1.24 + sy, s.z + s.nz * (side * (barrierOffset - 0.05)));
      dummy.updateMatrix();
      caps.setMatrixAt(bIdx, dummy.matrix);
      colorHelper.setHex(i % 2 === 0 ? 0xf8fafc : 0xff4d2e);
      caps.setColorAt(bIdx, colorHelper);
      bIdx++;
    }
  }
  posts.instanceMatrix.needsUpdate = true;
  caps.instanceMatrix.needsUpdate = true;
  if (caps.instanceColor) caps.instanceColor.needsUpdate = true;
  posts.computeBoundingSphere();
  caps.computeBoundingSphere();
  group.add(posts, caps);

  // 5. Start / Finish Checkered Line & Real .GLB Overhead Gantry + Paddock Complex
  const startSample = sampleTrackAt(track, 0);
  const startAngle = Math.atan2(startSample.tx, startSample.tz);

  const checkerTex = createCheckerTexture();
  checkerTex.repeat.set(Math.max(2, Math.round(track.def.roadWidth / 4)), 1);
  const checkerStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(track.def.roadWidth, 3.4),
    new THREE.MeshStandardMaterial({
      map: checkerTex,
      roughness: 0.6,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  checkerStrip.rotation.x = -Math.PI * 0.5;
  checkerStrip.rotation.z = startAngle;
  const startY = startSample.y ?? 0;
  checkerStrip.position.set(startSample.x, startY + 0.07, startSample.z);
  checkerStrip.receiveShadow = true;
  group.add(checkerStrip);

  const gantryAsset = getEnvAsset('race_drag_start_and_finish_line');
  const gantryModel = cloneEnvAssetGroup('race_drag_start_and_finish_line');
  if (gantryModel && gantryAsset) {
    const desiredSpan = track.def.roadWidth + 7.2;
    const xScale = desiredSpan / Math.max(gantryAsset.size.x, 1);
    gantryModel.scale.set(xScale, 1.0, 1.15);
    gantryModel.position.set(startSample.x, startY, startSample.z);
    gantryModel.rotation.y = startAngle;
    group.add(gantryModel);
  } else {
    // Graceful minimal fallback only before preload completes
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x2a313d, metalness: 0.72, roughness: 0.32 });
    const gantry = new THREE.Group();
    gantry.position.set(startSample.x, startY, startSample.z);
    gantry.rotation.y = startAngle;
    const span = track.def.roadWidth + 4.4;
    for (const sx of [-span * 0.5, span * 0.5]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.85, 8.2, 0.85), steelMat);
      pillar.position.set(sx, 4.1, 0);
      gantry.add(pillar);
    }
    const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(span + 1.4, 1.6, 1.15), steelMat);
    crossBeam.position.set(0, 7.6, 0);
    gantry.add(crossBeam);
    group.add(gantry);
  }

  // Real .GLB Grandstand & Pit Complex near Start/Finish (batched via InstancedMesh + LOD chunks)
  const tracksideBatches = new Map<EnvModelId, SceneryPlacement[]>();
  const queueTracksideProp = (
    modelId: EnvModelId,
    t: number,
    lateralOffset: number,
    faceInward: boolean,
    scale = 1,
    extraYaw = 0,
  ) => {
    const s = sampleTrackAt(track, t);
    const yaw = Math.atan2(s.tx, s.tz);
    const inwardRot = faceInward ? (lateralOffset >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5) : 0;
    let list = tracksideBatches.get(modelId);
    if (!list) {
      list = [];
      tracksideBatches.set(modelId, list);
    }
    const px = s.x + s.nx * lateralOffset;
    const pz = s.z + s.nz * lateralOffset;
    list.push({
      x: px,
      y: sampleTrackSurfaceElevation(px, pz, track, t),
      z: pz,
      scale,
      rotY: yaw + inwardRot + extraYaw,
    });
  };

  // Covered Grandstands + Race Control Pit Office + Pit Garages + Team Tents + Paddock Plaza Props around Start Straight
  const paddockLateral = halfW + 14.5;
  queueTracksideProp('grandstand_covered', 0.975, paddockLateral, true, 1.25);
  queueTracksideProp('grandstand_covered', 0.028, paddockLateral, true, 1.25);
  queueTracksideProp('pits_office', 0.942, paddockLateral + 1.5, true, 1.15);
  queueTracksideProp('pits_garage', 0.96, -paddockLateral, true, 1.1);
  queueTracksideProp('pits_garage', 0.005, -paddockLateral, true, 1.1);
  const tentModel: EnvModelId = track.def.theme === 'sunset' ? 'army_tent' : 'tent';
  queueTracksideProp(tentModel, 0.048, -paddockLateral, true, 1.15);
  queueTracksideProp(tentModel, 0.07, -paddockLateral, true, 1.15);
  if (track.def.theme === 'sunset') {
    queueTracksideProp('guard_tower', 0.935, -paddockLateral - 5.5, true, 1.0);
  }
  queueTracksideProp('flag_checkers', 0.012, halfW + 6.4, true, 1.0);

  // Paddock Planters, Manicured Hedges, Cafe Sets & Snack Carts in fan apron (safely behind barriers)
  for (const pt of [0.958, 0.992, 0.014, 0.044]) {
    queueTracksideProp('campus_planter_box', pt, paddockLateral - 5.4, true, 1.0);
  }
  for (const ht of [0.968, 0.984, 0.02, 0.036]) {
    queueTracksideProp('shrub_manicured_hedge', ht, paddockLateral - 5.8, false, 1.1);
  }
  queueTracksideProp('campus_snack_cart', 0.954, paddockLateral + 6.2, true, 1.05);
  queueTracksideProp('campus_cafe_set', 0.995, paddockLateral + 6.4, true, 1.05);
  queueTracksideProp('campus_market_umbrella', 0.008, paddockLateral + 6.6, true, 1.05);
  queueTracksideProp('campus_cafe_set', 0.048, paddockLateral + 6.2, true, 1.05);
  queueTracksideProp('courtyard_landscape_berm', 0.93, -paddockLateral - 9.0, true, 0.95);
  queueTracksideProp('courtyard_landscape_berm', 0.075, paddockLateral + 9.5, true, 0.95);
  // Off-track paddock exhibition stunt ramps aligned cleanly outside pit lane
  queueTracksideProp('campus_jump_ramp', 0.024, -paddockLateral - 12.5, false, 1.05);
  queueTracksideProp('campus_landing_ramp', 0.046, -paddockLateral - 12.5, false, 1.05, Math.PI);

  // Trackside Billboards, Banner Towers & Floodlight Posts along the circuit
  const circuitMarkers = [0.14, 0.28, 0.42, 0.56, 0.70, 0.84];
  circuitMarkers.forEach((mt, idx) => {
    const side = idx % 2 === 0 ? 1 : -1;
    queueTracksideProp(idx % 3 === 0 ? 'banner_tower' : 'billboard', mt, side * (halfW + 8.6), true, 1.0);
  });

  const SHADOW_CASTING_TRACKSIDE = new Set<EnvModelId>([
    'grandstand_covered',
    'pits_garage',
    'pits_office',
    'tent',
    'army_tent',
    'guard_tower',
    'banner_tower',
  ]);
  for (const [modelId, list] of tracksideBatches.entries()) {
    addInstancedGlbProps(
      group,
      modelId,
      list,
      SHADOW_CASTING_TRACKSIDE.has(modelId),
      sceneryLodChunks,
    );
  }

  // Stadium Light Posts via InstancedMesh along the track (26 evenly spaced posts ready for smooth weather switches)
  const lightPostCount = 26;
  const lightPostPlacements: SceneryPlacement[] = [];
  for (let i = 0; i < lightPostCount; i++) {
    const t = i / lightPostCount;
    const s = sampleTrackAt(track, t);
    const side = i % 2 === 0 ? 1 : -1;
    const yaw = Math.atan2(s.tx, s.tz) + (side >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
    const lat = side * (halfW + 5.9);
    const px = s.x + s.nx * lat;
    const pz = s.z + s.nz * lat;
    const py = sampleTrackSurfaceElevation(px, pz, track, t);
    lightPostPlacements.push({
      x: px,
      y: py,
      z: pz,
      scale: 1,
      rotY: yaw,
    });
    lightPostPositions.push({
      x: s.x + s.nx * (side * (halfW + 1.8)),
      y: py,
      z: s.z + s.nz * (side * (halfW + 1.8)),
      rotY: yaw,
    });
  }
  addInstancedGlbProps(group, 'light_post', lightPostPlacements, false, sceneryLodChunks);

  // Collect shared bulb & skyscraper window materials for WeatherController dynamic illumination
  const lightAsset = getEnvAsset('light_post');
  if (lightAsset) {
    for (const part of lightAsset.parts) {
      if (part.material.userData?.isLampBulb) {
        lampBulbMats.push(part.material as THREE.MeshStandardMaterial);
      }
    }
  }
  for (const cityId of [
    'skyscraper_a',
    'skyscraper_b',
    'skyscraper_c',
    'building_a',
    'campus_office_pavilion',
    'campus_office_pavilion_v6',
    'bay_view_canopy_pavilion',
    'gradient_canopy_building',
    'shoreline_amphitheatre',
  ] as const) {
    const cityAsset = getEnvAsset(cityId);
    if (!cityAsset) continue;
    for (const part of cityAsset.parts) {
      if (part.material.userData?.isCityWindow) {
        cityWindowMats.push(part.material as THREE.MeshStandardMaterial);
      }
    }
  }

  // 6. Boost Pads along track (2 InstancedMeshes total)
  if (track.def.boostPads.length > 0) {
    boostMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0ea5e9,
      emissiveIntensity: 1.15,
      roughness: 0.25,
    });
    const padFrameMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5, metalness: 0.4 });
    const frameGeo = new THREE.BoxGeometry(4.7, 0.06, 7.6);
    const coreGeo = new THREE.BoxGeometry(4.0, 0.09, 6.8);
    const framesInst = new THREE.InstancedMesh(frameGeo, padFrameMat, track.def.boostPads.length);
    const coresInst = new THREE.InstancedMesh(coreGeo, boostMat, track.def.boostPads.length);

    track.def.boostPads.forEach((padT, idx) => {
      const ps = sampleTrackAt(track, padT);
      const sPrev = sampleTrackAt(track, padT - 0.004);
      const sNext = sampleTrackAt(track, padT + 0.004);
      const ds = Math.max(0.5, track.totalLength * 0.008);
      const pitch = elevScale > 0.05 ? -Math.atan2((sNext.y ?? 0) - (sPrev.y ?? 0), ds) : 0;
      dummy.position.set(ps.x, (ps.y ?? 0) + 0.055, ps.z);
      dummy.rotation.order = 'YXZ';
      dummy.rotation.set(pitch, Math.atan2(ps.tx, ps.tz), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      framesInst.setMatrixAt(idx, dummy.matrix);
      coresInst.setMatrixAt(idx, dummy.matrix);
    });
    dummy.rotation.order = 'XYZ';
    framesInst.instanceMatrix.needsUpdate = true;
    coresInst.instanceMatrix.needsUpdate = true;
    framesInst.computeBoundingSphere();
    coresInst.computeBoundingSphere();
    group.add(framesInst, coresInst);
  }

  // 7. Interactive Track Obstacles (Real .GLB Barricades & Pylons + Tire Stacks)
  for (const obs of track.def.obstacles ?? []) {
    const s = sampleTrackAt(track, obs.t);
    const sPrev = sampleTrackAt(track, obs.t - 0.004);
    const sNext = sampleTrackAt(track, obs.t + 0.004);
    const ds = Math.max(0.5, track.totalLength * 0.008);
    const pitch = elevScale > 0.05 ? -Math.atan2((sNext.y ?? 0) - (sPrev.y ?? 0), ds) : 0;
    const mesh = buildObstacleMesh(obs.kind, concreteTex);
    mesh.position.set(s.x + s.nx * obs.lateral, s.y ?? 0, s.z + s.nz * obs.lateral);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.set(pitch, Math.atan2(s.tx, s.tz), 0);
    group.add(mesh);
    obstacleMeshes.set(obs.id, mesh);
  }

  // 8. Real .GLB Trackside Biome Scenery
  const placements: Array<{
    x: number;
    z: number;
    scale: number;
    rot: number;
    seed: number;
  }> = [];

  const placeWithFallback = (
    primaryId: EnvModelId,
    fallbackId: EnvModelId,
    list: SceneryPlacement[],
    castShadows = false,
  ) => {
    if (list.length === 0) return;
    if (!addInstancedGlbProps(group, primaryId, list, castShadows, sceneryLodChunks)) {
      addInstancedGlbProps(group, fallbackId, list, castShadows, sceneryLodChunks);
    }
  };

  const isSakura = track.def.theme === 'sakura';

  if (isSakura) {
    const liveFootprints: Partial<Record<SakuraModelKey, PropFootprint>> = {
      ...DEFAULT_SAKURA_FOOTPRINTS,
    };
    for (const key of Object.keys(DEFAULT_SAKURA_FOOTPRINTS) as SakuraModelKey[]) {
      const asset = getEnvAsset(key);
      if (asset) {
        liveFootprints[key] = { sizeX: asset.size.x, sizeZ: asset.size.z };
      }
    }

    const sakuraItems = generateSakuraSceneryPlacements(track, liveFootprints);
    const byModel = new Map<SakuraModelKey, SceneryPlacement[]>();
    for (const item of sakuraItems) {
      if (waterPockets.some((wp) => Math.hypot(item.x - wp.x, item.z - wp.z) < wp.radius + 6)) {
        continue;
      }
      let list = byModel.get(item.modelId);
      if (!list) {
        list = [];
        byModel.set(item.modelId, list);
      }
      list.push({
        x: item.x,
        z: item.z,
        scale: item.scale,
        rotY: item.rotY,
      });
    }

    for (const [modelId, list] of byModel.entries()) {
      const added = addInstancedGlbProps(group, modelId, list, false, sceneryLodChunks);
      if (!added) {
        const fallbackId: EnvModelId =
          modelId === 'sakura_cherry_trees' || modelId === 'sakura_japanese_temple' || modelId === 'sakura_chinese_hall'
            ? 'env_spruce_trees'
            : 'env_stylized_rocks';
        addInstancedGlbProps(group, fallbackId, list, false, sceneryLodChunks);
      }
    }

    if (waterPockets.length > 0) {
      const pondBouldersA: SceneryPlacement[] = [];
      const pondBouldersB: SceneryPlacement[] = [];
      const pondGrass: SceneryPlacement[] = [];
      waterPockets.forEach((wp, wpIdx) => {
        for (let j = 0; j < 6; j++) {
          const a = (j / 6) * Math.PI * 2 + wpIdx * 0.4;
          const r = wp.radius + 3.2 + (j % 2) * 1.4;
          const px = wp.x + Math.cos(a) * r;
          const pz = wp.z + Math.sin(a) * r;
          (j % 2 === 0 ? pondBouldersA : pondBouldersB).push({
            x: px,
            z: pz,
            scale: 1.15 + (j % 3) * 0.15,
            rotY: a * 1.3,
          });
          pondGrass.push({
            x: wp.x + Math.cos(a + 0.25) * (r + 1.1),
            z: wp.z + Math.sin(a + 0.25) * (r + 1.1),
            scale: 1.05,
            rotY: a,
          });
        }
      });
      placeWithFallback('sierra_granite_boulder_a', 'env_stylized_rocks', pondBouldersA);
      placeWithFallback('sierra_granite_boulder_b', 'env_stylized_rocks', pondBouldersB);
      placeWithFallback('ornamental_grass_plume', 'env_stylized_rocks', pondGrass);
    }
  } else {
    // General scenery placement pattern (keeps track corridor, placed props, and water bodies clear)
    let attempt = 0;
    const maxLandRadius = Number.isFinite(ringWaterInnerRadius) ? ringWaterInnerRadius - 8 : 275;

    while (placements.length < 108 && attempt < 1100) {
      attempt++;

      const angle = (attempt * 2.39996) % (Math.PI * 2);
      const span = Math.max(40, maxLandRadius - 34);
      const radius = 34 + ((attempt * 23.7) % span);

      const px = Math.cos(angle) * radius;
      const pz = Math.sin(angle) * radius;

      if (waterPockets.some((wp) => Math.hypot(px - wp.x, pz - wp.z) < wp.radius + 6)) {
        continue;
      }

      let minDistSq = Infinity;

      for (let k = 0; k < track.samples.length; k += 2) {
        const s = track.samples[k];

        const dx = px - s.x;
        const dz = pz - s.z;
        const d2 = dx * dx + dz * dz;

        if (d2 < minDistSq) {
          minDistSq = d2;
        }
      }

      const safeDist = halfW + 17.5 + (elevScale > 0.05 ? getEmbankmentSkirtSpread(elevScale) : 0);

      if (minDistSq < safeDist * safeDist) continue;

      const customProps = track.def.placedProps;
      if (customProps && customProps.length > 0) {
        let tooCloseToProp = false;
        for (const cp of customProps) {
          const pdx = px - cp.position[0];
          const pdz = pz - cp.position[2];
          if (pdx * pdx + pdz * pdz < 14 * 14) {
            tooCloseToProp = true;
            break;
          }
        }
        if (tooCloseToProp) continue;
      }

      placements.push({
        x: px,
        z: pz,
        scale: 0.85 + ((attempt * 0.37) % 0.65),
        rot: (attempt * 1.13) % (Math.PI * 2),
        seed: attempt,
      });
    }
  }

  if (placements.length > 0) {
    // ---------------------------------------------------------
    // ALPINE (actively mixes spruce, redwood, coast live oak, tall/round pine, lowpoly tree, ornamental grass & granite boulders)
    // ---------------------------------------------------------
    if (track.def.theme === 'alpine') {
      const spruceTrees: SceneryPlacement[] = [];
      const redwoods: SceneryPlacement[] = [];
      const liveOaks: SceneryPlacement[] = [];
      const tallPines: SceneryPlacement[] = [];
      const roundPines: SceneryPlacement[] = [];
      const lowPolyTrees: SceneryPlacement[] = [];
      const stylizedRocks: SceneryPlacement[] = [];
      const graniteA: SceneryPlacement[] = [];
      const graniteB: SceneryPlacement[] = [];
      const grassPlumes: SceneryPlacement[] = [];

      placements.forEach((pl, idx) => {
        const mod = idx % 12;
        if (mod === 0 || mod === 6) {
          spruceTrees.push({ x: pl.x, z: pl.z, scale: pl.scale, rotY: pl.rot });
        } else if (mod === 1 || mod === 8) {
          redwoods.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.92, rotY: pl.rot });
        } else if (mod === 2) {
          tallPines.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.92, rotY: pl.rot });
        } else if (mod === 4) {
          liveOaks.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.88, rotY: pl.rot });
        } else if (mod === 7) {
          roundPines.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.94, rotY: pl.rot });
        } else if (mod === 5) {
          lowPolyTrees.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.92, rotY: pl.rot });
        } else if (mod === 3) {
          graniteA.push({
            x: pl.x + Math.cos(pl.rot) * 2.2,
            z: pl.z + Math.sin(pl.rot) * 2.2,
            scale: pl.scale * 1.25,
            rotY: pl.rot * 0.7,
          });
          grassPlumes.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.05, rotY: pl.rot });
        } else if (mod === 9) {
          graniteB.push({
            x: pl.x + Math.cos(pl.rot) * 2.1,
            z: pl.z + Math.sin(pl.rot) * 2.1,
            scale: pl.scale * 1.25,
            rotY: pl.rot * 0.9,
          });
        } else {
          stylizedRocks.push({
            x: pl.x + Math.cos(pl.rot) * 2.4,
            z: pl.z + Math.sin(pl.rot) * 2.4,
            scale: pl.scale * 1.1,
            rotY: pl.rot * 0.9,
          });
        }
      });

      placeWithFallback('env_spruce_trees', 'pine_tall_a', spruceTrees, false);
      placeWithFallback('tree_coast_redwood', 'pine_tall_a', redwoods, false);
      placeWithFallback('tree_coast_live_oak', 'pine_round', liveOaks, false);
      placeWithFallback('pine_tall_a', 'env_spruce_trees', tallPines, false);
      placeWithFallback('pine_round', 'env_lowpoly_tree', roundPines, false);
      placeWithFallback('env_lowpoly_tree', 'pine_round', lowPolyTrees, false);
      placeWithFallback('sierra_granite_boulder_a', 'rock_large', graniteA, false);
      placeWithFallback('sierra_granite_boulder_b', 'env_stylized_rocks', graniteB, false);
      placeWithFallback('env_stylized_rocks', 'rock_large', stylizedRocks, false);
      placeWithFallback('ornamental_grass_plume', 'rock_large', grassPlumes, false);
    }

    // ---------------------------------------------------------
    // SUNSET (mixes dry trees, dry grass, ornamental plumes, coastal shrubs, cacti, granite boulders, canyon rocks & cliffs)
    // ---------------------------------------------------------
    else if (track.def.theme === 'sunset') {
      const dryTrees: SceneryPlacement[] = [];
      const dryGrass: SceneryPlacement[] = [];
      const plumes: SceneryPlacement[] = [];
      const desertShrubs: SceneryPlacement[] = [];
      const tallCacti: SceneryPlacement[] = [];
      const shortCacti: SceneryPlacement[] = [];
      const canyonRocks: SceneryPlacement[] = [];
      const graniteA: SceneryPlacement[] = [];
      const graniteB: SceneryPlacement[] = [];
      const canyonCliffs: SceneryPlacement[] = [];

      placements.forEach((pl, idx) => {
        const mod = idx % 12;
        if (mod === 0 || mod === 6) {
          dryTrees.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.95, rotY: pl.rot });
        } else if (mod === 1 || mod === 7) {
          tallCacti.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.96, rotY: pl.rot });
        } else if (mod === 2) {
          shortCacti.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.96, rotY: pl.rot });
        } else if (mod === 3) {
          dryGrass.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.9, rotY: pl.rot });
        } else if (mod === 4) {
          plumes.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.0, rotY: pl.rot });
        } else if (mod === 8) {
          desertShrubs.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.95, rotY: pl.rot });
        } else if (mod === 5) {
          graniteA.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.25, rotY: pl.rot });
        } else if (mod === 10) {
          graniteB.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.2, rotY: pl.rot });
        } else {
          const distFromOrigin = Math.hypot(pl.x, pl.z);
          if (idx % 24 === 11 || distFromOrigin > 145) {
            const cliffScale = pl.scale * 0.42;
            canyonCliffs.push({
              x: pl.x,
              y: -(42 * cliffScale) * 0.17,
              z: pl.z,
              scale: cliffScale,
              rotY: Math.atan2(-pl.x, -pl.z) + (((idx % 3) - 1) * 0.16),
            });
          } else {
            canyonRocks.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.1, rotY: pl.rot });
          }
        }
      });

      // Frame the outer canyon mesa horizon with peak cliff formations clear of the track
      const cliffRingCount = 14;
      const cliffRadius = Math.max(185, trackOuterRadius + 46);
      for (let i = 0; i < cliffRingCount; i++) {
        const a = (i / cliffRingCount) * Math.PI * 2 + 0.18;
        const r = cliffRadius + ((i * 19) % 34);
        const cx = Math.cos(a) * r;
        const cz = Math.sin(a) * r;
        let safe = true;
        for (let k = 0; k < track.samples.length; k += 4) {
          const s = track.samples[k];
          if (Math.hypot(cx - s.x, cz - s.z) < halfW + 30) {
            safe = false;
            break;
          }
        }
        if (safe) {
          const cliffScale = 0.46 + (i % 3) * 0.09;
          canyonCliffs.push({
            x: cx,
            y: -(42 * cliffScale) * 0.17,
            z: cz,
            scale: cliffScale,
            rotY: Math.atan2(-cx, -cz) + (((i % 3) - 1) * 0.16),
          });
        }
      }

      placeWithFallback('env_dry_tree', 'cactus_tall', dryTrees);
      placeWithFallback('cactus_tall', 'env_dry_tree', tallCacti);
      placeWithFallback('cactus_short', 'env_dry_grass', shortCacti);
      placeWithFallback('env_dry_grass', 'cactus_short', dryGrass);
      placeWithFallback('ornamental_grass_plume', 'env_dry_grass', plumes);
      placeWithFallback('shrub_coastal_cluster', 'env_dry_grass', desertShrubs);
      placeWithFallback('sierra_granite_boulder_a', 'canyon_rock', graniteA);
      placeWithFallback('sierra_granite_boulder_b', 'canyon_rock', graniteB);
      placeWithFallback('canyon_rock', 'env_peak_cliff_mountain_rock', canyonRocks);
      placeWithFallback('env_peak_cliff_mountain_rock', 'canyon_rock', canyonCliffs);
    }

    // ---------------------------------------------------------
    // COASTAL (mixes palms, coast live oaks, redwoods, coastal shrubs, grass plumes, granite boulders & headland cliffs)
    // ---------------------------------------------------------
    else if (track.def.theme === 'coastal') {
      const palms: SceneryPlacement[] = [];
      const liveOaks: SceneryPlacement[] = [];
      const redwoods: SceneryPlacement[] = [];
      const coastalShrubs: SceneryPlacement[] = [];
      const plumes: SceneryPlacement[] = [];
      const graniteA: SceneryPlacement[] = [];
      const graniteB: SceneryPlacement[] = [];
      const stylizedRocks: SceneryPlacement[] = [];
      const cliffs: SceneryPlacement[] = [];

      placements.forEach((pl, idx) => {
        const mod = idx % 12;
        if (mod === 0) {
          graniteA.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.25, rotY: pl.rot });
          coastalShrubs.push({
            x: pl.x + Math.cos(pl.rot) * 1.8,
            z: pl.z + Math.sin(pl.rot) * 1.8,
            scale: pl.scale,
            rotY: pl.rot + 0.8,
          });
        } else if (mod === 3) {
          graniteB.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.2, rotY: pl.rot });
        } else if (mod === 6) {
          stylizedRocks.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.15, rotY: pl.rot });
        } else if (mod === 9 && Math.hypot(pl.x, pl.z) > 125) {
          const cliffScale = pl.scale * 0.36;
          cliffs.push({
            x: pl.x,
            y: -(42 * cliffScale) * 0.17,
            z: pl.z,
            scale: cliffScale,
            rotY: Math.atan2(-pl.x, -pl.z) + (((idx % 3) - 1) * 0.16),
          });
        } else if (mod === 2 || mod === 8) {
          liveOaks.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.94, rotY: pl.rot });
        } else if (mod === 5) {
          redwoods.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.88, rotY: pl.rot });
        } else if (mod === 7) {
          plumes.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.05, rotY: pl.rot });
        } else if (mod === 11) {
          coastalShrubs.push({ x: pl.x, z: pl.z, scale: pl.scale * 1.05, rotY: pl.rot });
        } else {
          palms.push({ x: pl.x, z: pl.z, scale: pl.scale * 0.96, rotY: pl.rot });
        }
      });

      // Add a few headland cliffs bordering the coastal Water.js shoreline
      const shoreRadius = Math.max(170, ringWaterInnerRadius - 14);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + 0.35;
        const cx = Math.cos(a) * shoreRadius;
        const cz = Math.sin(a) * shoreRadius;
        let safe = true;
        for (let k = 0; k < track.samples.length; k += 4) {
          const s = track.samples[k];
          if (Math.hypot(cx - s.x, cz - s.z) < halfW + 26) {
            safe = false;
            break;
          }
        }
        if (safe) {
          const cliffScale = 0.4 + (i % 2) * 0.1;
          cliffs.push({
            x: cx,
            y: -(42 * cliffScale) * 0.17,
            z: cz,
            scale: cliffScale,
            rotY: Math.atan2(-cx, -cz) + (((i % 3) - 1) * 0.15),
          });
        }
      }

      placeWithFallback('env_palm_tree', 'pine_tall_a', palms, false);
      placeWithFallback('tree_coast_live_oak', 'pine_round', liveOaks, false);
      placeWithFallback('tree_coast_redwood', 'pine_tall_a', redwoods, false);
      placeWithFallback('shrub_coastal_cluster', 'rock_large', coastalShrubs, false);
      placeWithFallback('ornamental_grass_plume', 'rock_large', plumes, false);
      placeWithFallback('sierra_granite_boulder_a', 'rock_large', graniteA, false);
      placeWithFallback('sierra_granite_boulder_b', 'env_stylized_rocks', graniteB, false);
      placeWithFallback('env_stylized_rocks', 'rock_large', stylizedRocks, false);
      placeWithFallback('env_peak_cliff_mountain_rock', 'rock_large', cliffs, false);
    }

    // ---------------------------------------------------------
    // MIDNIGHT MARINA
    // Skyscrapers & harbor towers + manicured plaza berms, planters & ornamental grass
    // ---------------------------------------------------------
    else if (track.def.theme === 'midnight') {
      const skyscraperA: SceneryPlacement[] = [];
      const skyscraperB: SceneryPlacement[] = [];
      const skyscraperC: SceneryPlacement[] = [];
      const buildings: SceneryPlacement[] = [];
      const plazaBerms: SceneryPlacement[] = [];
      const planters: SceneryPlacement[] = [];
      const hedges: SceneryPlacement[] = [];
      const plumes: SceneryPlacement[] = [];

      placements.forEach((pl, idx) => {
        const item: SceneryPlacement = {
          x: pl.x,
          z: pl.z,
          scale: pl.scale,
          rotY: pl.rot,
        };

        const mod = idx % 12;

        if (mod < 3) {
          skyscraperA.push(item);
        } else if (mod < 6) {
          skyscraperB.push(item);
        } else if (mod < 8) {
          skyscraperC.push(item);
        } else if (mod === 8 || mod === 9) {
          buildings.push(item);
        } else if (mod === 10) {
          plazaBerms.push({ ...item, scale: pl.scale * 0.85 });
        } else {
          planters.push({ ...item, scale: pl.scale * 1.1 });
          hedges.push({ x: pl.x + Math.cos(pl.rot) * 2.2, z: pl.z + Math.sin(pl.rot) * 2.2, scale: pl.scale, rotY: pl.rot });
          plumes.push({ x: pl.x - Math.cos(pl.rot) * 2.0, z: pl.z - Math.sin(pl.rot) * 2.0, scale: pl.scale, rotY: pl.rot });
        }
      });

      addInstancedGlbProps(group, 'skyscraper_a', skyscraperA, false);
      addInstancedGlbProps(group, 'skyscraper_b', skyscraperB, false);
      addInstancedGlbProps(group, 'skyscraper_c', skyscraperC, false);
      addInstancedGlbProps(group, 'building_a', buildings, false);
      addInstancedGlbProps(group, 'courtyard_landscape_berm', plazaBerms, false, sceneryLodChunks);
      addInstancedGlbProps(group, 'campus_planter_box', planters, false, sceneryLodChunks);
      addInstancedGlbProps(group, 'shrub_manicured_hedge', hedges, false, sceneryLodChunks);
      addInstancedGlbProps(group, 'ornamental_grass_plume', plumes, false, sceneryLodChunks);
    }

    // ---------------------------------------------------------
    // USER-IMPORTED CUSTOM ENVIRONMENT MODELS
    // ---------------------------------------------------------
    const { proto: customEnvProto } = getCachedCustomEnv();

    if (customEnvProto) {
      const maxCustom = Math.min(
        24,
        Math.floor(placements.length / 3),
      );

      for (let i = 0; i < maxCustom; i++) {
        const pl = placements[i * 3];

        const envObj = customEnvProto.clone(true);

        envObj.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            child.userData.sharedCustomEnv = true;
          }
        });

        envObj.position.set(
          pl.x + 6.5,
          0,
          pl.z - 5.5,
        );

        envObj.rotation.y = pl.rot;
        envObj.scale.setScalar(pl.scale);

        const customChunk = new THREE.Group();
        customChunk.add(envObj);
        group.add(customChunk);
        sceneryLodChunks.push({
          group: customChunk,
          centerX: envObj.position.x,
          centerZ: envObj.position.z,
          radius: 9,
        });
      }
    }
  }

  // 9. Curvature-Driven Motorsport Signage (Instanced Apex Chevrons + 150m / 100m / 50m Braking Boards)
  const signage = computeTrackTurnSignage(track);
  const chevronTex = createApexChevronTexture();
  const boardTex150 = createBrakingBoardTexture('150');
  const boardTex100 = createBrakingBoardTexture('100');
  const boardTex50 = createBrakingBoardTexture('50');
  const signPostMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.35 });
  const signPostGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.9, 6);

  const postTransforms: THREE.Matrix4[] = [];
  const signDummy = new THREE.Object3D();
  const postOffsetObj = new THREE.Object3D();

  const pushPostAt = (x: number, y: number, z: number, yaw: number, localX: number) => {
    signDummy.position.set(x, y, z);
    signDummy.rotation.set(0, yaw, 0);
    signDummy.scale.set(1, 1, 1);
    signDummy.updateMatrix();
    postOffsetObj.position.set(localX, 0.95, 0);
    postOffsetObj.rotation.set(0, 0, 0);
    postOffsetObj.scale.set(1, 1, 1);
    postOffsetObj.updateMatrix();
    const m = new THREE.Matrix4().multiplyMatrices(signDummy.matrix, postOffsetObj.matrix);
    postTransforms.push(m);
  };

  if (signage.apexChevrons.length > 0) {
    const chevronMat = new THREE.MeshStandardMaterial({
      map: chevronTex,
      roughness: 0.42,
      metalness: 0.12,
      side: THREE.DoubleSide,
    });
    const chevronGeo = new THREE.BoxGeometry(2.9, 1.15, 0.12);
    const chevronInst = new THREE.InstancedMesh(chevronGeo, chevronMat, signage.apexChevrons.length);
    signage.apexChevrons.forEach((c, idx) => {
      const sy = sampleTrackSurfaceElevation(c.x, c.z, track, c.t);
      pushPostAt(c.x, sy, c.z, c.yaw, -0.95);
      pushPostAt(c.x, sy, c.z, c.yaw, 0.95);
      signDummy.position.set(c.x, sy + 1.55, c.z);
      signDummy.rotation.set(0, c.yaw, 0);
      signDummy.scale.set(1, 1, 1);
      signDummy.updateMatrix();
      chevronInst.setMatrixAt(idx, signDummy.matrix);
    });
    chevronInst.instanceMatrix.needsUpdate = true;
    chevronInst.computeBoundingSphere();
    group.add(chevronInst);
  }

  if (signage.brakingBoards.length > 0) {
    const boardGeo = new THREE.BoxGeometry(1.15, 1.7, 0.1);
    const boardMats = {
      '150': new THREE.MeshStandardMaterial({ map: boardTex150, roughness: 0.4, side: THREE.DoubleSide }),
      '100': new THREE.MeshStandardMaterial({ map: boardTex100, roughness: 0.4, side: THREE.DoubleSide }),
      '50': new THREE.MeshStandardMaterial({ map: boardTex50, roughness: 0.4, side: THREE.DoubleSide }),
    };
    const groupedBoards: Record<'150' | '100' | '50', typeof signage.brakingBoards> = {
      '150': [],
      '100': [],
      '50': [],
    };
    for (const b of signage.brakingBoards) {
      const sy = sampleTrackSurfaceElevation(b.x, b.z, track);
      pushPostAt(b.x, sy, b.z, b.yaw, 0);
      groupedBoards[b.distanceLabel].push(b);
    }
    for (const label of ['150', '100', '50'] as const) {
      const list = groupedBoards[label];
      if (list.length === 0) continue;
      const inst = new THREE.InstancedMesh(boardGeo, boardMats[label], list.length);
      list.forEach((b, idx) => {
        const sy = sampleTrackSurfaceElevation(b.x, b.z, track);
        signDummy.position.set(b.x, sy + 1.85, b.z);
        signDummy.rotation.set(0, b.yaw, 0);
        signDummy.scale.set(1, 1, 1);
        signDummy.updateMatrix();
        inst.setMatrixAt(idx, signDummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      group.add(inst);
    }
  }

  if (postTransforms.length > 0) {
    const postsInst = new THREE.InstancedMesh(signPostGeo, signPostMat, postTransforms.length);
    for (let i = 0; i < postTransforms.length; i++) {
      postsInst.setMatrixAt(i, postTransforms[i]);
    }
    postsInst.instanceMatrix.needsUpdate = true;
    postsInst.computeBoundingSphere();
    group.add(postsInst);
  } else {
    signPostGeo.dispose();
    signPostMat.dispose();
  }

  // 10. Custom Track-Builder Placed 3D GLB Props (grouped & GPU-instanced when repeated)
  const placedProps = track.def.placedProps ?? [];
  if (placedProps.length > 0) {
    const propsGroup = new THREE.Group();
    propsGroup.name = 'custom-placed-props';
    group.add(propsGroup);
    void glbFactory.initialize().then(async () => {
      if (disposed) return;

      const byAsset = new Map<string, typeof placedProps>();
      for (const prop of placedProps) {
        const list = byAsset.get(prop.assetId);
        if (list) list.push(prop);
        else byAsset.set(prop.assetId, [prop]);
      }

      const propDummy = new THREE.Object3D();
      const combinedMat = new THREE.Matrix4();

      for (const [assetId, instances] of byAsset.entries()) {
        if (disposed) return;
        const template = await glbFactory.instantiateAsset(assetId);
        if (!template || disposed) continue;

        template.updateMatrixWorld(true);
        const meshParts: Array<{ mesh: THREE.Mesh; localMatrix: THREE.Matrix4 }> = [];
        let canInstance = instances.length > 1;
        template.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const m = child as THREE.Mesh;
            if (Array.isArray(m.material) || !m.geometry || !m.material) {
              canInstance = false;
            }
            meshParts.push({ mesh: m, localMatrix: m.matrixWorld.clone() });
          }
        });

        if (canInstance && meshParts.length > 0) {
          for (const part of meshParts) {
            const mat = part.mesh.material as THREE.Material;
            part.mesh.geometry.userData.sharedEnvGeo = true;
            mat.userData.sharedEnvMat = true;
            const inst = new THREE.InstancedMesh(part.mesh.geometry, mat, instances.length);
            inst.castShadow = true;
            inst.receiveShadow = true;
            inst.userData.sharedEnvGeo = true;

            for (let idx = 0; idx < instances.length; idx++) {
              const p = instances[idx];
              propDummy.position.set(p.position[0], p.position[1], p.position[2]);
              propDummy.rotation.set(p.rotation[0], p.rotation[1], p.rotation[2]);
              propDummy.scale.set(p.scale[0], p.scale[1], p.scale[2]);
              propDummy.updateMatrix();
              combinedMat.multiplyMatrices(propDummy.matrix, part.localMatrix);
              inst.setMatrixAt(idx, combinedMat);
            }
            inst.instanceMatrix.needsUpdate = true;
            inst.computeBoundingSphere();
            inst.updateMatrix();
            inst.matrixAutoUpdate = false;
            propsGroup.add(inst);
          }
          continue;
        }

        for (let idx = 0; idx < instances.length; idx++) {
          const prop = instances[idx];
          const obj = idx === 0 ? template : await glbFactory.instantiateAsset(assetId);
          if (!obj) continue;
          obj.position.set(prop.position[0], prop.position[1], prop.position[2]);
          obj.rotation.set(prop.rotation[0], prop.rotation[1], prop.rotation[2]);
          obj.scale.set(prop.scale[0], prop.scale[1], prop.scale[2]);
          obj.traverse((child) => {
            const m = child as THREE.Mesh;
            if (m.isMesh) {
              m.castShadow = true;
              m.receiveShadow = true;
              m.userData.sharedEnvGeo = true;
              if (Array.isArray(m.material)) {
                m.material.forEach((mt) => {
                  if (mt) mt.userData.sharedEnvMat = true;
                });
              } else if (m.material) {
                m.material.userData.sharedEnvMat = true;
              }
            }
          });
          obj.updateMatrixWorld(true);
          obj.traverse((c) => {
            c.matrixAutoUpdate = false;
          });
          propsGroup.add(obj);
        }
      }
      propsGroup.updateMatrixWorld(true);
      propsGroup.matrixAutoUpdate = false;
    });
  }

  // 11. All-Biome Landmarks, Horizon Silhouettes, Corner Tire Stacks & Marshal Posts
  const biomeLandmarks = buildBiomeLandmarksAndInfra({
    track,
    trackOuterRadius,
    seaInnerRadius: ringWaterInnerRadius,
    waterPockets,
  });
  group.add(biomeLandmarks.group);

  // Freeze static world matrices on all immovable track geometry so Three.js skips thousands of matrix multiplies every frame
  group.updateMatrixWorld(true);
  group.traverse((obj) => {
    if (obj.userData.dynamicAnimated) return;
    obj.matrixAutoUpdate = false;
  });

  const dispose = () => {
    disposed = true;
    for (const water of waters) {
      water.dispose();
    }
    biomeLandmarks.dispose();
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || (obj as THREE.InstancedMesh).isInstancedMesh || (obj as THREE.Points).isPoints) {
        const m = obj as THREE.Mesh;
        if (m.userData.sharedCustomEnv || m.userData.isProceduralWater) return;
        if (!m.userData.sharedEnvGeo) {
          m.geometry?.dispose();
        }
        const disposeMat = (mat: THREE.Material | undefined) => {
          if (!mat || mat.userData.sharedEnvMat) return;
          mat.dispose();
        };
        if (Array.isArray(m.material)) {
          m.material.forEach(disposeMat);
        } else {
          disposeMat(m.material);
        }
      }
    });
    asphaltBump.dispose();
    centerDashTex.dispose();
    curbTex.dispose();
    checkerTex.dispose();
    chevronTex.dispose();
    boardTex150.dispose();
    boardTex100.dispose();
    boardTex50.dispose();
  };

  let lastLodX = Number.NaN;
  let lastLodZ = Number.NaN;
  let lastLodDistance = Number.NaN;
  const updateLod = (x: number, z: number, maxDistance: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (
      Math.abs(x - lastLodX) < 8 &&
      Math.abs(z - lastLodZ) < 8 &&
      maxDistance === lastLodDistance
    ) return;
    lastLodX = x;
    lastLodZ = z;
    lastLodDistance = maxDistance;
    for (const chunk of sceneryLodChunks) {
      const dx = chunk.centerX - x;
      const dz = chunk.centerZ - z;
      const paddedDist = maxDistance + chunk.radius + 6;
      chunk.group.visible = dx * dx + dz * dz <= paddedDist * paddedDist;
    }
  };

  let currentLowDetail: boolean | null = null;
  const setLowDetailMode = (lowDetail: boolean) => {
    if (currentLowDetail === lowDetail) return;
    currentLowDetail = lowDetail;
    const targetBump = lowDetail ? null : asphaltBump;
    if (roadMat.bumpMap !== targetBump) {
      roadMat.bumpMap = targetBump;
      roadMat.needsUpdate = true;
    }
  };

  const setWaterRenderMode = (mode: WaterRenderMode) => {
    for (let i = 0; i < waters.length; i++) {
      waters[i].setRenderMode(mode);
    }
  };

  const weatherBindings: TrackWeatherBindings = {
    theme: track.def.theme,
    oceanMat,
    waters,
    terrainMat,
    roadMat,
    roadWeatherUniforms,
    boostMat,
    lampBulbMats,
    cityWindowMats,
    lightPostPositions,
    updateBiomeLandmarks: biomeLandmarks.update,
  };

  return {
    group,
    palette,
    obstacleMeshes,
    weatherBindings,
    updateLod,
    setLowDetailMode,
    setWaterRenderMode,
    dispose,
  };
}
