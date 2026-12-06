import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { WaterRenderMode } from '../shared/graphicsQuality';
import {
  getEastCoastShoreX,
  getOpenWorldTerrainHeight,
  getSouthCoastShoreZ,
  isPointInOceanOrWater,
  OPEN_WORLD_BRIDGES,
  OPEN_WORLD_CIRCUITS,
  OPEN_WORLD_HIGHWAYS,
  OPEN_WORLD_RAMPS,
  OPEN_WORLD_SIZE,
  OPEN_WORLD_WATER_CHANNELS,
  OPEN_WORLD_WATER_Y,
  OPEN_WORLD_ZONES,
  sampleOpenWorldSurface,
  type OpenWorldRoadSample,
} from '../shared/openWorld';
import type { TrackTheme, WeatherPreset } from '../shared/types';
import { resolveWaterAppearance } from '../shared/waterPlacement';
import { resolveEnvironmentLighting } from '../shared/weather';
import {
  getAsphaltRoadTexture,
  getBiomeTerrainTexture,
  getConcreteBarrierTexture,
  getEnvAsset,
  type EnvModelId,
} from './envAssets';
import type { BuiltTrackScene } from './trackBuilder';
import { createManagedWater, type ManagedWaterSurface } from './waterUtils';
import type { RoadWeatherUniforms } from './WeatherController';

type ChunkLodTier = 'near' | 'forest' | 'horizon';

interface SceneryChunk {
  group: THREE.Group;
  centerX: number;
  centerZ: number;
  radius: number;
  lodTier: ChunkLodTier;
}

interface PlacementSpec {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  tintHex?: number;
}

function seededRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s * 1664525 + 1013904223) | 0;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function createDashedLaneTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 32, 128);
  ctx.fillStyle = 'rgba(248, 250, 252, 0.65)';
  ctx.fillRect(10, 14, 12, 62);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  return tex;
}

function createDoubleYellowCenterTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 64, 64);
  ctx.fillStyle = 'rgba(250, 204, 21, 0.88)';
  ctx.fillRect(16, 0, 10, 64);
  ctx.fillRect(38, 0, 10, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  return tex;
}

function attachOpenWorldTerrainShader(terrainMat: THREE.MeshStandardMaterial): void {
  terrainMat.customProgramCacheKey = () => 'turbo-drifter-ow-terrain-v2';
  terrainMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerrainWorldPos;`,
      )
      .replace(
        '#include <project_vertex>',
        `vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#include <project_vertex>`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerrainWorldPos;

float owTerrainHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float owTerrainNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(owTerrainHash(i), owTerrainHash(i + vec2(1.0, 0.0)), f.x),
    mix(owTerrainHash(i + vec2(0.0, 1.0)), owTerrainHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float owMacro = owTerrainNoise(vTerrainWorldPos.xz * 0.014);
float owDetail = owTerrainNoise(vTerrainWorldPos.xz * 0.085);
float owFine = owTerrainNoise(vTerrainWorldPos.xz * 0.32);
float desertMask = clamp((-720.0 - vTerrainWorldPos.x) / 520.0, 0.0, 1.0) * clamp((vTerrainWorldPos.z + 1200.0) / 520.0, 0.0, 1.0);
float duneRipple = sin(vTerrainWorldPos.x * 0.09 + owMacro * 4.5) * 0.5 + 0.5;
float shadeVariation = mix(0.86, 1.14, owMacro * 0.55 + owDetail * 0.30 + owFine * 0.15);
diffuseColor.rgb *= mix(shadeVariation, mix(0.88, 1.16, duneRipple), desertMask * 0.72);
if (vTerrainWorldPos.y < -1.1) {
  float wetShore = clamp((-1.1 - vTerrainWorldPos.y) / 1.2, 0.0, 1.0);
  diffuseColor.rgb *= mix(1.0, 0.72, wetShore);
}`,
      );
  };
}

function attachOpenWorldRoadShader(
  roadMat: THREE.MeshStandardMaterial,
  uniforms: RoadWeatherUniforms,
  roadURepeat: number,
): void {
  const safeURepeat = Math.max(1, roadURepeat);
  roadMat.customProgramCacheKey = () => `turbo-drifter-openworld-road-v2-${safeURepeat}`;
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

float owHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float owNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(owHash(i), owHash(i + vec2(1.0, 0.0)), f.x),
    mix(owHash(i + vec2(0.0, 1.0)), owHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float computeOwPuddle(vec2 wp) {
  float n = owNoise(wp * 0.075) * 0.65 + owNoise(wp * 0.21 + vec2(5.3, 9.1)) * 0.35;
  return smoothstep(0.56 - uPuddleStrength * 0.24, 0.78 - uPuddleStrength * 0.16, n) * uPuddleStrength;
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float grooveL = exp(-pow((vRoadAcross - 0.30) * 10.0, 2.0));
float grooveR = exp(-pow((vRoadAcross - 0.70) * 10.0, 2.0));
float tireRubber = clamp(grooveL + grooveR, 0.0, 1.0) * (1.0 - uSnowCover * 0.85);
diffuseColor.rgb *= mix(1.0, 0.88, tireRubber);
float rwMask = computeOwPuddle(vRoadWorldPos.xz);
diffuseColor.rgb *= mix(1.0, 0.68, clamp(uWetness * 0.72 + rwMask * 0.36, 0.0, 1.0));
if (uSnowCover > 0.05) {
  float frostN = owNoise(vRoadWorldPos.xz * 0.18);
  float frostMask = smoothstep(0.52, 0.85, frostN) * uSnowCover * 0.36;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.91, 0.96), frostMask);
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float rpMask = computeOwPuddle(vRoadWorldPos.xz);
roughnessFactor = clamp(mix(roughnessFactor, 0.06, rpMask * 0.88), 0.05, 1.0);`,
      );
  };
}

function buildSampleRibbonGeometry(
  samples: OpenWorldRoadSample[],
  closed: boolean,
  leftOffset: number,
  rightOffset: number,
  yOffset: number,
  vRepeatPerMeter: number,
  uRepeat = 1,
): THREE.BufferGeometry {
  const segs = closed ? samples.length : samples.length - 1;
  const vertRows = segs + 1;
  const positions = new Float32Array(vertRows * 2 * 3);
  const normals = new Float32Array(vertRows * 2 * 3);
  const uvs = new Float32Array(vertRows * 2 * 2);
  const indices: number[] = [];

  let cumDist = 0;
  for (let i = 0; i < vertRows; i++) {
    const s = samples[i % samples.length];
    if (i > 0) {
      const prev = samples[(i - 1) % samples.length];
      cumDist += Math.hypot(s.x - prev.x, s.z - prev.z);
    }
    const v = cumDist * vRepeatPerMeter;
    const lx = s.x + s.nx * leftOffset;
    const lz = s.z + s.nz * leftOffset;
    const rx = s.x + s.nx * rightOffset;
    const rz = s.z + s.nz * rightOffset;
    const sy = s.y + yOffset;

    const base = i * 6;
    positions[base] = lx;
    positions[base + 1] = sy;
    positions[base + 2] = lz;
    positions[base + 3] = rx;
    positions[base + 4] = sy;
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

    if (i < segs) {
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

/**
 * Builds an embankment/berm skirt along road shoulders so paved roads sit cleanly
 * embedded into hilly terrain without floating edges, while keeping bridge spans sleek.
 */
function buildRoadSkirtGeometry(
  samples: OpenWorldRoadSample[],
  closed: boolean,
  sideSign: -1 | 1,
  innerDist: number,
  outerDist: number,
  topYOffset: number,
): THREE.BufferGeometry {
  const segs = closed ? samples.length : samples.length - 1;
  const vertRows = segs + 1;
  const positions = new Float32Array(vertRows * 2 * 3);
  const normals = new Float32Array(vertRows * 2 * 3);
  const uvs = new Float32Array(vertRows * 2 * 2);
  const indices: number[] = [];

  let cumDist = 0;
  for (let i = 0; i < vertRows; i++) {
    const s = samples[i % samples.length];
    if (i > 0) {
      const prev = samples[(i - 1) % samples.length];
      cumDist += Math.hypot(s.x - prev.x, s.z - prev.z);
    }
    const v = cumDist * 0.08;
    const ix = s.x + s.nx * sideSign * innerDist;
    const iz = s.z + s.nz * sideSign * innerDist;
    const ox = s.x + s.nx * sideSign * outerDist;
    const oz = s.z + s.nz * sideSign * outerDist;
    const innerY = s.y + topYOffset;
    const outerY = s.isBridge
      ? s.y - 0.55
      : Math.min(s.y - 0.45, getOpenWorldTerrainHeight(ox, oz) - 0.65);

    const base = i * 6;
    if (sideSign > 0) {
      positions[base] = ix;
      positions[base + 1] = innerY;
      positions[base + 2] = iz;
      positions[base + 3] = ox;
      positions[base + 4] = outerY;
      positions[base + 5] = oz;
    } else {
      positions[base] = ox;
      positions[base + 1] = outerY;
      positions[base + 2] = oz;
      positions[base + 3] = ix;
      positions[base + 4] = innerY;
      positions[base + 5] = iz;
    }

    normals[base] = s.nx * sideSign * 0.35;
    normals[base + 1] = 0.92;
    normals[base + 2] = s.nz * sideSign * 0.35;
    normals[base + 3] = s.nx * sideSign * 0.35;
    normals[base + 4] = 0.92;
    normals[base + 5] = s.nz * sideSign * 0.35;

    const uvBase = i * 4;
    uvs[uvBase] = 0;
    uvs[uvBase + 1] = v;
    uvs[uvBase + 2] = 1;
    uvs[uvBase + 3] = v;

    if (i < segs) {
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

function buildOpenWorldTerrainGeometry(): THREE.BufferGeometry {
  const segs = 320;
  const geo = new THREE.PlaneGeometry(OPEN_WORLD_SIZE, OPEN_WORLD_SIZE, segs, segs);
  geo.rotateX(-Math.PI * 0.5);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  const cAlpine = new THREE.Color(0x3e6b40);
  const cSunset = new THREE.Color(0xc26a3b);
  const cMidnight = new THREE.Color(0x384454);
  const cCoastal = new THREE.Color(0x4b7a53);
  const cSand = new THREE.Color(0xdfca9a);
  const cRiverBank = new THREE.Color(0x7c8669);
  const cSakura = new THREE.Color(0x5d7351);
  const cSnow = new THREE.Color(0xe6f0fa);
  const tmp = new THREE.Color();

  const zoneColors: Record<TrackTheme, THREE.Color> = {
    alpine: cAlpine,
    sunset: cSunset,
    midnight: cMidnight,
    coastal: cCoastal,
    sakura: cSakura,
  };

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = getOpenWorldTerrainHeight(x, z);
    pos.setY(i, y);

    let wSum = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const zone of OPEN_WORLD_ZONES) {
      const dx = x - zone.centerX;
      const dz = z - zone.centerZ;
      const d = Math.hypot(dx, dz);
      const w = 1 / Math.pow(Math.max(140, d), 2.25);
      const col = zoneColors[zone.id];
      r += col.r * w;
      g += col.g * w;
      b += col.b * w;
      wSum += w;
    }
    tmp.setRGB(r / wSum, g / wSum, b / wSum);

    // Golden beach sand near South & East Ocean coasts or sunken beds
    const nearOcean =
      x > getEastCoastShoreX(z) - 105 || z > getSouthCoastShoreZ(x) - 110;
    if (nearOcean && y < 1.35) {
      const beachT = Math.min(1, (1.35 - y) / 1.9);
      tmp.lerp(cSand, beachT * 0.92);
    } else if (y < -0.45) {
      const bankT = Math.min(1, (-0.45 - y) / 1.7);
      tmp.lerp(cRiverBank, bankT * 0.78);
    }

    // Snow-capped Alpine mountains along the northern peaks
    const snowThresh = z < -1150 ? 6.8 : 11.5;
    if (y > snowThresh) {
      const snowT = Math.min(1, (y - snowThresh) / 11.0);
      tmp.lerp(cSnow, snowT * 0.88);
    }

    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function addChunkedInstancedModels(opts: {
  group: THREE.Group;
  chunks: SceneryChunk[];
  modelId: EnvModelId;
  placements: PlacementSpec[];
  chunkSize?: number;
  lodTier?: ChunkLodTier;
  lampBulbMats?: THREE.MeshStandardMaterial[];
  cityWindowMats?: THREE.MeshStandardMaterial[];
  rotorsOut?: Array<{ obj: THREE.Object3D; axis: 'y' | 'z'; speed: number }>;
}): void {
  const asset = getEnvAsset(opts.modelId);
  if (!asset || opts.placements.length === 0) return;

  if (opts.modelId === 'pinwheel' && opts.rotorsOut) {
    for (const pl of opts.placements) {
      const clone = asset.group.clone(true);
      clone.position.set(pl.x, pl.y, pl.z);
      clone.rotation.y = pl.rotY;
      clone.scale.set(pl.scaleX, pl.scaleY, pl.scaleZ);
      clone.updateMatrix();
      clone.matrixAutoUpdate = false;
      opts.group.add(clone);
      opts.rotorsOut.push({ obj: clone, axis: 'y', speed: 0.72 });
    }
    return;
  }

  for (const part of asset.parts) {
    const std = part.material as THREE.MeshStandardMaterial;
    if (opts.lampBulbMats && std.userData?.isLampBulb && !opts.lampBulbMats.includes(std)) {
      opts.lampBulbMats.push(std);
    }
    if (opts.cityWindowMats && std.userData?.isCityWindow && !opts.cityWindowMats.includes(std)) {
      opts.cityWindowMats.push(std);
    }
  }

  const lodTier: ChunkLodTier = opts.lodTier ?? 'near';
  const chunkSize = lodTier === 'horizon' ? 920 : lodTier === 'forest' ? 360 : (opts.chunkSize ?? 320);
  const assetRadius = Math.max(asset.size.x, asset.size.z) * 0.5;
  const buckets = new Map<string, { list: PlacementSpec[]; cx: number; cz: number; r: number }>();

  for (const pl of opts.placements) {
    const cellX = Math.floor(pl.x / chunkSize);
    const cellZ = Math.floor(pl.z / chunkSize);
    const key = `${cellX}:${cellZ}`;
    let b = buckets.get(key);
    if (!b) {
      b = { list: [], cx: 0, cz: 0, r: 0 };
      buckets.set(key, b);
    }
    b.list.push(pl);
  }

  const dummy = new THREE.Object3D();
  const finalMat = new THREE.Matrix4();
  const color = new THREE.Color();

  for (const bucket of buckets.values()) {
    let sx = 0;
    let sz = 0;
    let maxScale = 1;
    for (const pl of bucket.list) {
      sx += pl.x;
      sz += pl.z;
      maxScale = Math.max(maxScale, pl.scaleX, pl.scaleZ);
    }
    bucket.cx = sx / bucket.list.length;
    bucket.cz = sz / bucket.list.length;
    let maxR = 0;
    for (const pl of bucket.list) {
      const dist = Math.hypot(pl.x - bucket.cx, pl.z - bucket.cz);
      if (dist > maxR) maxR = dist;
    }
    bucket.r = maxR + assetRadius * maxScale;

    const batchGroup = new THREE.Group();
    batchGroup.name = `ow-${opts.modelId}`;
    batchGroup.matrixAutoUpdate = false;
    opts.group.add(batchGroup);
    opts.chunks.push({
      group: batchGroup,
      centerX: bucket.cx,
      centerZ: bucket.cz,
      radius: bucket.r,
      lodTier,
    });

    for (const part of asset.parts) {
      part.geometry.userData.sharedEnvGeo = true;
      part.material.userData.sharedEnvMat = true;
      const inst = new THREE.InstancedMesh(part.geometry, part.material, bucket.list.length);
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.userData.sharedEnvGeo = true;
      inst.userData.sharedEnvMat = true;
      inst.matrixAutoUpdate = false;

      let hasTint = false;
      for (let i = 0; i < bucket.list.length; i++) {
        const pl = bucket.list[i];
        dummy.position.set(pl.x, pl.y, pl.z);
        dummy.rotation.set(0, pl.rotY, 0);
        dummy.scale.set(pl.scaleX, pl.scaleY, pl.scaleZ);
        dummy.updateMatrix();
        finalMat.multiplyMatrices(dummy.matrix, part.localMatrix);
        inst.setMatrixAt(i, finalMat);
        if (pl.tintHex !== undefined) {
          hasTint = true;
          inst.setColorAt(i, color.setHex(pl.tintHex));
        } else {
          inst.setColorAt(i, color.setHex(0xffffff));
        }
      }
      if (!hasTint && inst.instanceColor) {
        inst.instanceColor = null;
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      batchGroup.add(inst);
    }
  }
}

export function buildOpenWorldScene(
  maxAnisotropy: number,
  weather: WeatherPreset = 'sunny',
  isSoftwareGl = false,
  waterRenderMode: WaterRenderMode = isSoftwareGl ? 'lightweight-flow' : 'planar-reflective',
): BuiltTrackScene {
  const group = new THREE.Group();
  group.name = 'open-world-7k-scene';
  let disposed = false;

  const palette = resolveEnvironmentLighting('alpine', weather);
  const sceneryChunks: SceneryChunk[] = [];
  const disposables: Array<{ dispose: () => void }> = [];
  const trackRes = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const lampBulbMats: THREE.MeshStandardMaterial[] = [];
  const cityWindowMats: THREE.MeshStandardMaterial[] = [];
  const rotatingObjects: Array<{ obj: THREE.Object3D; axis: 'y' | 'z'; speed: number }> = [];
  const waters: ManagedWaterSurface[] = [];

  const terrainTex = getBiomeTerrainTexture('alpine', maxAnisotropy);
  terrainTex.repeat.set(160, 160);
  const asphaltTex = getAsphaltRoadTexture(maxAnisotropy);
  const concreteTex = getConcreteBarrierTexture(maxAnisotropy);
  const dashTex = trackRes(createDashedLaneTexture(maxAnisotropy));
  const doubleYellowTex = trackRes(createDoubleYellowCenterTexture(maxAnisotropy));

  // 1. Continuous 7000m x 7000m High-Res Biome Terrain
  const terrainGeo = trackRes(buildOpenWorldTerrainGeometry());
  const terrainMat = trackRes(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: terrainTex,
      roughness: palette.hasRain ? 0.68 : 0.94,
      metalness: palette.hasRain ? 0.05 : 0.02,
      envMapIntensity: 0.34,
    }),
  );
  terrainMat.userData.sharedEnvTex = true;
  attachOpenWorldTerrainShader(terrainMat);
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.matrixAutoUpdate = false;
  group.add(terrainMesh);

  // 2. Single Unified Ocean, Harbor, Alpine-Canyon River & Sakura Canal Water Sheet (zero overlap Z-fighting, 1 render pass)
  const waterSunDir = new THREE.Vector3(...palette.sunDirection).normalize();
  const waterAppearance = resolveWaterAppearance('coastal', palette.weather);
  const unifiedWaterGeo = new THREE.PlaneGeometry(8200, 8200, 64, 64);
  const unifiedWater = createManagedWater(unifiedWaterGeo, {
    sunDirection: waterSunDir,
    sunColor: palette.sunColor,
    waterColor: waterAppearance.waterColorHex,
    skyHorizonColor: palette.skyColor,
    skyZenithColor: palette.skyZenithColor,
    fogColor: palette.fogColor,
    fogDensity: palette.fogDensity,
    distortionScale: waterAppearance.distortionScale,
    rippleSize: waterAppearance.rippleSize,
    alpha: 0.94,
    fog: true,
    isSoftwareGl,
    renderMode: waterRenderMode,
  });
  unifiedWater.group.position.set(0, OPEN_WORLD_WATER_Y, 0);
  unifiedWater.group.updateMatrix();
  unifiedWater.group.matrixAutoUpdate = false;
  group.add(unifiedWater.group);
  waters.push(unifiedWater);

  // 3. Clean Scenic Road Network (Staggered intersection heights + grounded embankment skirts)
  const roadWeatherUniforms: RoadWeatherUniforms = {
    uWetness: { value: 0 },
    uPuddleStrength: { value: 0 },
    uTime: { value: 0 },
    uSnowCover: { value: 0 },
  };
  const roadMat = trackRes(
    new THREE.MeshStandardMaterial({
      color: palette.roadColor,
      map: asphaltTex,
      roughness: 0.72,
      metalness: 0.08,
      envMapIntensity: 0.45,
    }),
  );
  roadMat.userData.sharedEnvTex = true;
  attachOpenWorldRoadShader(roadMat, roadWeatherUniforms, 2);

  const roadGeos: THREE.BufferGeometry[] = [];
  const shoulderGeos: THREE.BufferGeometry[] = [];
  const skirtGeos: THREE.BufferGeometry[] = [];
  const doubleYellowGeos: THREE.BufferGeometry[] = [];
  const dashGeos: THREE.BufferGeometry[] = [];

  for (const circuit of OPEN_WORLD_CIRCUITS) {
    const halfW = circuit.zone.roadWidth * 0.5;
    const s = circuit.samples;
    const baseYOff = 0.04;
    roadGeos.push(buildSampleRibbonGeometry(s, true, -halfW, halfW, baseYOff, 0.085, 2));
    shoulderGeos.push(buildSampleRibbonGeometry(s, true, -halfW - 1.8, -halfW, baseYOff - 0.022, 0.12, 1));
    shoulderGeos.push(buildSampleRibbonGeometry(s, true, halfW, halfW + 1.8, baseYOff - 0.022, 0.12, 1));
    skirtGeos.push(buildRoadSkirtGeometry(s, true, -1, halfW + 1.75, halfW + 7.2, baseYOff - 0.025));
    skirtGeos.push(buildRoadSkirtGeometry(s, true, 1, halfW + 1.75, halfW + 7.2, baseYOff - 0.025));
    doubleYellowGeos.push(buildSampleRibbonGeometry(s, true, -0.32, 0.32, baseYOff + 0.028, 0.09, 1));
  }

  for (let hwIdx = 0; hwIdx < OPEN_WORLD_HIGHWAYS.length; hwIdx++) {
    const hw = OPEN_WORLD_HIGHWAYS[hwIdx];
    const halfW = hw.spec.roadWidth * 0.5;
    const s = hw.samples;
    const isTrailOrLane =
      hw.spec.kind === 'forest_lane' ||
      hw.spec.kind === 'canyon_trail' ||
      hw.spec.kind === 'boardwalk';
    // Micro-stagger road ribbons at crossings to eliminate Z-fighting between intersecting routes
    const baseYOff = 0.048 + (hwIdx % 4) * 0.005;
    roadGeos.push(buildSampleRibbonGeometry(s, false, -halfW, halfW, baseYOff, 0.085, 2));
    shoulderGeos.push(buildSampleRibbonGeometry(s, false, -halfW - 1.8, -halfW, baseYOff - 0.02, 0.12, 1));
    shoulderGeos.push(buildSampleRibbonGeometry(s, false, halfW, halfW + 1.8, baseYOff - 0.02, 0.12, 1));
    skirtGeos.push(buildRoadSkirtGeometry(s, false, -1, halfW + 1.75, halfW + 7.2, baseYOff - 0.022));
    skirtGeos.push(buildRoadSkirtGeometry(s, false, 1, halfW + 1.75, halfW + 7.2, baseYOff - 0.022));
    if (isTrailOrLane) {
      dashGeos.push(buildSampleRibbonGeometry(s, false, -0.22, 0.22, baseYOff + 0.028, 0.085, 1));
    } else {
      doubleYellowGeos.push(buildSampleRibbonGeometry(s, false, -0.32, 0.32, baseYOff + 0.028, 0.09, 1));
    }
  }

  const addMergedMesh = (
    geos: THREE.BufferGeometry[],
    mat: THREE.Material,
    name: string,
    receiveShadow = true,
  ) => {
    if (geos.length === 0) return;
    const merged = trackRes(mergeGeometries(geos, false));
    for (const g of geos) g.dispose();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    mesh.receiveShadow = receiveShadow;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  };

  const shoulderMat = trackRes(
    new THREE.MeshStandardMaterial({
      color: 0x5b6472,
      map: concreteTex,
      roughness: 0.9,
      metalness: 0.05,
    }),
  );
  shoulderMat.userData.sharedEnvTex = true;
  const skirtMat = trackRes(
    new THREE.MeshStandardMaterial({
      color: 0x596352,
      map: terrainTex,
      roughness: 0.95,
      metalness: 0.02,
    }),
  );
  skirtMat.userData.sharedEnvTex = true;
  const doubleYellowMat = trackRes(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: doubleYellowTex,
      transparent: true,
      roughness: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  const dashMat = trackRes(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: dashTex,
      transparent: true,
      roughness: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );

  addMergedMesh(roadGeos, roadMat, 'ow-roads');
  addMergedMesh(shoulderGeos, shoulderMat, 'ow-shoulders');
  addMergedMesh(skirtGeos, skirtMat, 'ow-embankments');
  addMergedMesh(doubleYellowGeos, doubleYellowMat, 'ow-centerlines', false);
  addMergedMesh(dashGeos, dashMat, 'ow-dashes', false);

  // 4. Properly Oriented Bridges & Off-Shoulder Stunt Ramps
  const bridgeAsset = getEnvAsset('campus_bridge');
  const bridgePlacements: PlacementSpec[] = OPEN_WORLD_BRIDGES.map((b) => {
    const sx = bridgeAsset ? bridgeAsset.size.x : 8;
    const sz = bridgeAsset ? bridgeAsset.size.z : 14;
    const scaleX = Math.max(1.25, b.width / Math.max(1, sx));
    const scaleZ = Math.max(1.8, b.length / Math.max(1, sz));
    return {
      x: b.x,
      // bridge.glb deck sits ~2.08m above model bottom at scaleY = 1
      y: b.y - 2.08 - 0.08,
      z: b.z,
      rotY: b.yaw,
      scaleX,
      scaleY: 1.0,
      scaleZ,
    };
  });
  addChunkedInstancedModels({
    group,
    chunks: sceneryChunks,
    modelId: 'campus_bridge',
    placements: bridgePlacements,
    lodTier: 'horizon',
  });

  const jumpAsset = getEnvAsset('campus_jump_ramp');
  const landAsset = getEnvAsset('campus_landing_ramp');
  const jumpPlacements: PlacementSpec[] = [];
  const landPlacements: PlacementSpec[] = [];
  for (const r of OPEN_WORLD_RAMPS) {
    const asset = r.kind === 'jump' ? jumpAsset : landAsset;
    const sx = asset ? Math.max(0.5, asset.size.x) : 4.2;
    const sy = asset ? Math.max(0.5, asset.size.y) : 1.5;
    const sz = asset ? Math.max(0.5, asset.size.z) : 8.0;
    const spec: PlacementSpec = {
      x: r.x,
      y: r.y,
      z: r.z,
      // jump ramp is pre-normalized to +Z in envAssets; landing ramp peaks at +Z so flip Math.PI
      rotY: r.kind === 'landing' ? r.yaw + Math.PI : r.yaw,
      scaleX: (r.halfWidth * 2) / sx,
      scaleY: r.peakHeight / sy,
      scaleZ: r.length / sz,
    };
    if (r.kind === 'jump') jumpPlacements.push(spec);
    else landPlacements.push(spec);
  }
  addChunkedInstancedModels({ group, chunks: sceneryChunks, modelId: 'campus_jump_ramp', placements: jumpPlacements, chunkSize: 520 });
  addChunkedInstancedModels({ group, chunks: sceneryChunks, modelId: 'campus_landing_ramp', placements: landPlacements, chunkSize: 520 });

  // Clean Streetlamps ONLY on urban Marina/Coast/Sakura roads & highway bridges (no racing gantries/garages/flags/billboards)
  const lightPostPlacements: PlacementSpec[] = [];
  const lightPostCoords: Array<{ x: number; y: number; z: number; rotY: number }> = [];

  for (const circuit of OPEN_WORLD_CIRCUITS) {
    if (circuit.zone.id === 'alpine' || circuit.zone.id === 'sunset') continue;
    for (let i = 0; i < circuit.samples.length; i += 24) {
      const s = circuit.samples[i];
      if (s.isBridge || isPointInOceanOrWater(s.x, s.z)) continue;
      const side = i % 48 === 0 ? 1 : -1;
      const dist = circuit.zone.roadWidth * 0.5 + 3.4;
      const lx = s.x + s.nx * side * dist;
      const lz = s.z + s.nz * side * dist;
      if (isPointInOceanOrWater(lx, lz)) continue;
      const rotY = Math.atan2(-s.nx * side, -s.nz * side);
      lightPostPlacements.push({ x: lx, y: s.y, z: lz, rotY, scaleX: 1, scaleY: 1, scaleZ: 1 });
      lightPostCoords.push({ x: lx, y: s.y, z: lz, rotY });
    }
  }

  for (const hw of OPEN_WORLD_HIGHWAYS) {
    if (hw.spec.kind === 'forest_lane' || hw.spec.kind === 'canyon_trail') continue;
    for (let i = 16; i < hw.samples.length - 16; i += 26) {
      const s = hw.samples[i];
      const side = i % 52 === 0 ? 1 : -1;
      const dist = hw.spec.roadWidth * 0.5 + 3.0;
      const lx = s.x + s.nx * side * dist;
      const lz = s.z + s.nz * side * dist;
      if (!s.isBridge && isPointInOceanOrWater(lx, lz)) continue;
      const rotY = Math.atan2(-s.nx * side, -s.nz * side);
      lightPostPlacements.push({ x: lx, y: s.y, z: lz, rotY, scaleX: 1, scaleY: 1, scaleZ: 1 });
      lightPostCoords.push({ x: lx, y: s.y, z: lz, rotY });
    }
  }

  addChunkedInstancedModels({
    group,
    chunks: sceneryChunks,
    modelId: 'light_post',
    placements: lightPostPlacements,
    chunkSize: 400,
    lampBulbMats,
  });

  // 5. Dense, Properly Oriented Biome Landmarks, Forests, City Blocks, Temples & Oceanfront
  const nearByModel = new Map<EnvModelId, PlacementSpec[]>();
  const forestByModel = new Map<EnvModelId, PlacementSpec[]>();
  const horizonByModel = new Map<EnvModelId, PlacementSpec[]>();

  const FOREST_MODELS = new Set<EnvModelId>([
    'tree_coast_redwood',
    'env_spruce_trees',
    'tree_coast_live_oak',
    'env_palm_tree',
    'sakura_cherry_trees',
  ]);

  const pushModel = (modelId: EnvModelId, spec: PlacementSpec, lodTier?: ChunkLodTier) => {
    const tier: ChunkLodTier = lodTier ?? (FOREST_MODELS.has(modelId) ? 'forest' : 'near');
    const map =
      tier === 'horizon' ? horizonByModel : tier === 'forest' ? forestByModel : nearByModel;
    let list = map.get(modelId);
    if (!list) {
      list = [];
      map.set(modelId, list);
    }
    list.push(spec);
  };

  const isOffRoadSafe = (x: number, z: number, minPad = 12): boolean => {
    if (isPointInOceanOrWater(x, z)) return false;
    const surf = sampleOpenWorldSurface(x, z);
    if (surf.onRoad) return false;
    const groundY = getOpenWorldTerrainHeight(x, z);
    if (groundY < OPEN_WORLD_WATER_Y + 0.55) return false;

    const diag = minPad * 0.72;
    const probes: Array<[number, number]> = [
      [x + minPad, z],
      [x - minPad, z],
      [x, z + minPad],
      [x, z - minPad],
      [x + diag, z + diag],
      [x - diag, z - diag],
    ];
    for (let i = 0; i < probes.length; i++) {
      const px = probes[i][0];
      const pz = probes[i][1];
      if (isPointInOceanOrWater(px, pz)) return false;
      if (sampleOpenWorldSurface(px, pz).onRoad) return false;
    }
    return true;
  };

  const isSafeWaterBankSpot = (x: number, z: number, minRoadPad = 12): boolean => {
    if (Math.abs(x) > 3150 || Math.abs(z) > 3150) return false;
    const surf = sampleOpenWorldSurface(x, z);
    if (surf.onRoad) return false;
    const groundY = getOpenWorldTerrainHeight(x, z);
    if (groundY < OPEN_WORLD_WATER_Y - 0.55 || groundY > OPEN_WORLD_WATER_Y + 3.2) return false;
    const probes: Array<[number, number]> = [
      [x + minRoadPad, z],
      [x - minRoadPad, z],
      [x, z + minRoadPad],
      [x, z - minRoadPad],
    ];
    for (let i = 0; i < probes.length; i++) {
      if (sampleOpenWorldSurface(probes[i][0], probes[i][1]).onRoad) return false;
    }
    return true;
  };

  const rand = seededRandom(70007000);

  // A. North Alpine Snowy Mountain Rim & West Canyon Terracotta Ridge Perimeter
  for (let i = 0; i < 28; i++) {
    const t = (i / 27) * 2 - 1;
    const x = t * 3050;
    const z = -3160 - (i % 3) * 85;
    const y = getOpenWorldTerrainHeight(x, z) - 3.5;
    const s = 2.6 + rand() * 1.4;
    pushModel(
      'env_peak_cliff_mountain_rock',
      { x, y, z, rotY: (rand() - 0.5) * 0.5, scaleX: s, scaleY: s * 1.25, scaleZ: s },
      'horizon',
    );
    if (i % 2 === 0) {
      pushModel(
        'santa_cruz_ridgeline',
        { x: x * 0.94, y: y - 1.5, z: z + 210, rotY: 0.08, scaleX: 2.9, scaleY: 2.3, scaleZ: 2.8 },
        'horizon',
      );
    }
  }

  for (let i = 0; i < 22; i++) {
    const t = (i / 21) * 2 - 1;
    const x = -3210 - (i % 2) * 90;
    const z = -950 + t * 2050;
    const y = getOpenWorldTerrainHeight(x, z) - 3.0;
    const s = 2.3 + rand() * 1.2;
    pushModel(
      'env_peak_cliff_mountain_rock',
      { x, y, z, rotY: Math.PI * 0.5 + (rand() - 0.5) * 0.4, scaleX: s, scaleY: s * 1.15, scaleZ: s, tintHex: 0xd97757 },
      'horizon',
    );
  }

  // B. (1) ALPINE: Dense Redwood/Spruce/Oak Forest & Winding Forest Lanes
  const alpineZone = OPEN_WORLD_ZONES.find((z) => z.id === 'alpine')!;
  if (isOffRoadSafe(alpineZone.centerX, alpineZone.centerZ, 16)) {
    const hy = getOpenWorldTerrainHeight(alpineZone.centerX, alpineZone.centerZ);
    pushModel('campus_office_pavilion', { x: alpineZone.centerX, y: hy, z: alpineZone.centerZ, rotY: 0.35, scaleX: 1.25, scaleY: 1.25, scaleZ: 1.25 }, 'horizon');
    pushModel('campus_cafe_set', { x: alpineZone.centerX + 20, y: getOpenWorldTerrainHeight(alpineZone.centerX + 20, alpineZone.centerZ + 14), z: alpineZone.centerZ + 14, rotY: 0.35, scaleX: 1.1, scaleY: 1.1, scaleZ: 1.1 });
    pushModel('campus_planter_box', { x: alpineZone.centerX - 18, y: getOpenWorldTerrainHeight(alpineZone.centerX - 18, alpineZone.centerZ + 12), z: alpineZone.centerZ + 12, rotY: 0.35, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 });
  }
  const alpineLodges: Array<[number, number, EnvModelId, number]> = [
    [-460, -1880, 'campus_office_pavilion_v6', 0.4],
    [340, -1940, 'bay_view_canopy_pavilion', -0.45],
    [-220, -2420, 'campus_office_pavilion', 0.15],
  ];
  for (const [lx, lz, mid, rot] of alpineLodges) {
    if (!isOffRoadSafe(lx, lz, 16)) continue;
    pushModel(mid, { x: lx, y: getOpenWorldTerrainHeight(lx, lz), z: lz, rotY: rot, scaleX: 1.15, scaleY: 1.15, scaleZ: 1.15 }, 'horizon');
  }

  // Dense Alpine Forest canopy across mountain foothills & valleys (1,050 trees)
  for (let i = 0; i < 1050; i++) {
    const px = -1650 + rand() * 2550;
    const pz = -2950 + rand() * 2300;
    if (!isOffRoadSafe(px, pz, 9.5)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    if (py > 12.5) continue;
    const s = 0.85 + rand() * 0.72;
    const pick = i % 5;
    if (pick === 0 || pick === 1) {
      pushModel('tree_coast_redwood', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
    } else if (pick === 2 || pick === 3) {
      pushModel('env_spruce_trees', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
    } else {
      pushModel('tree_coast_live_oak', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
    }
  }

  // Thick forest walls directly flanking all 3 Alpine Forest Lanes
  const alpineLaneIds = new Set(['hw-alpine-forest-lanes', 'hw-alpine-east-trail', 'hw-alpine-timber-lane']);
  for (const hw of OPEN_WORLD_HIGHWAYS) {
    if (!alpineLaneIds.has(hw.spec.id)) continue;
    for (let i = 3; i < hw.samples.length - 3; i += 2) {
      const s = hw.samples[i];
      if (s.isBridge) continue;
      for (const side of [-1, 1] as const) {
        for (let row = 0; row < 2; row++) {
          const dist = hw.spec.roadWidth * 0.5 + 9.5 + row * 13 + rand() * 7;
          const px = s.x + s.nx * side * dist;
          const pz = s.z + s.nz * side * dist;
          if (!isOffRoadSafe(px, pz, 8.5)) continue;
          const py = getOpenWorldTerrainHeight(px, pz);
          const sc = 0.88 + rand() * 0.58;
          const id: EnvModelId = (i + row) % 3 === 0 ? 'tree_coast_redwood' : (i + row) % 3 === 1 ? 'env_spruce_trees' : 'tree_coast_live_oak';
          pushModel(id, { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: sc, scaleY: sc, scaleZ: sc });
        }
      }
    }
  }

  for (let i = 0; i < 88; i++) {
    const px = -1400 + rand() * 2150;
    const pz = -2750 + rand() * 1750;
    if (!isOffRoadSafe(px, pz, 8)) continue;
    const sc = 1.15 + rand() * 1.4;
    pushModel(i % 2 === 0 ? 'sierra_granite_boulder_a' : 'sierra_granite_boulder_b', {
      x: px,
      y: getOpenWorldTerrainHeight(px, pz),
      z: pz,
      rotY: rand() * Math.PI * 2,
      scaleX: sc,
      scaleY: sc,
      scaleZ: sc,
    });
  }

  // B2. CENTRAL RIVERSIDE / OLD CITY DISTRICT (`x: -550..620, z: -850..680`)
  const oldCityIds: EnvModelId[] = [
    'building_a',
    'campus_office_pavilion_v6',
    'campus_office_pavilion',
    'bay_view_canopy_pavilion',
    'gradient_canopy_building',
    'courtyard_landscape_berm',
  ];
  let oldCityCount = 0;
  for (let ox = -460; ox <= 540; ox += 78) {
    for (let oz = -820; oz <= 520; oz += 82) {
      const jx = ox + (rand() - 0.5) * 18;
      const jz = oz + (rand() - 0.5) * 18;
      if (!isOffRoadSafe(jx, jz, 15.5)) continue;
      const py = getOpenWorldTerrainHeight(jx, jz);
      const id = oldCityIds[oldCityCount % oldCityIds.length];
      oldCityCount++;
      const s = 0.92 + (oldCityCount % 3) * 0.14;
      pushModel(id, { x: jx, y: py, z: jz, rotY: (oldCityCount % 4) * (Math.PI * 0.5), scaleX: s, scaleY: s, scaleZ: s }, 'horizon');
    }
  }
  for (let i = 0; i < 260; i++) {
    const px = -650 + rand() * 1350;
    const pz = -950 + rand() * 1750;
    if (!isOffRoadSafe(px, pz, 9.5)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const s = 0.85 + rand() * 0.52;
    const id: EnvModelId = i % 3 === 0 ? 'tree_coast_live_oak' : i % 3 === 1 ? 'tree_coast_redwood' : 'env_spruce_trees';
    pushModel(id, { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
  }

  // C. (2) CANYON / DESERT: Terracotta Mesas, River Gorge & Overlook Scrub
  const sunsetZone = OPEN_WORLD_ZONES.find((z) => z.id === 'sunset')!;
  if (isOffRoadSafe(sunsetZone.centerX, sunsetZone.centerZ, 16)) {
    const cy = getOpenWorldTerrainHeight(sunsetZone.centerX, sunsetZone.centerZ);
    pushModel('courtyard_berm', { x: sunsetZone.centerX, y: cy, z: sunsetZone.centerZ, rotY: 0.6, scaleX: 2.0, scaleY: 1.5, scaleZ: 2.0, tintHex: 0xe29578 });
    pushModel('campus_market_umbrella', { x: sunsetZone.centerX + 16, y: getOpenWorldTerrainHeight(sunsetZone.centerX + 16, sunsetZone.centerZ + 10), z: sunsetZone.centerZ + 10, rotY: 0.4, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 });
  }
  for (let i = 0; i < 56; i++) {
    const px = -3020 + rand() * 2280;
    const pz = -980 + rand() * 2650;
    if (!isOffRoadSafe(px, pz, 22)) continue;
    const sc = 1.15 + rand() * 0.75;
    pushModel('env_peak_cliff_mountain_rock', {
      x: px,
      y: getOpenWorldTerrainHeight(px, pz) - 1.8,
      z: pz,
      rotY: rand() * Math.PI * 2,
      scaleX: sc,
      scaleY: sc * 1.12,
      scaleZ: sc,
      tintHex: i % 2 === 0 ? 0xd97757 : 0xc96b45,
    }, 'horizon');
  }
  for (let i = 0; i < 210; i++) {
    const px = -3020 + rand() * 2260;
    const pz = -950 + rand() * 2780;
    if (!isOffRoadSafe(px, pz, 9.5)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const s = 1.1 + rand() * 1.45;
    if (i % 3 === 0) {
      pushModel('shrub_coastal_cluster', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s, tintHex: 0xc28e5c });
    } else if (i % 5 === 0) {
      pushModel('ornamental_grass_plume', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s, tintHex: 0xd9a066 });
    } else {
      pushModel(i % 2 === 0 ? 'sierra_granite_boulder_a' : 'sierra_granite_boulder_b', {
        x: px,
        y: py,
        z: pz,
        rotY: rand() * Math.PI * 2,
        scaleX: s * 1.35,
        scaleY: s * 1.18,
        scaleZ: s * 1.35,
        tintHex: 0xc97b59,
      });
    }
  }

  // Desert Canyon Expedition Outposts (army tents + canyon watchtowers safely off-road)
  const desertOutposts: Array<[number, number, number]> = [
    [-2180, 140, 0.4],
    [-1560, 740, -0.55],
    [-2540, 920, 1.1],
    [-1120, -280, -0.8],
    [-2380, -340, 0.25],
  ];
  for (const [ox, oz, rot] of desertOutposts) {
    if (!isOffRoadSafe(ox, oz, 18)) continue;
    const oy = getOpenWorldTerrainHeight(ox, oz);
    pushModel('guard_tower', { x: ox, y: oy, z: oz, rotY: rot, scaleX: 1.05, scaleY: 1.05, scaleZ: 1.05 });
    const t1x = ox + Math.cos(rot) * 14;
    const t1z = oz - Math.sin(rot) * 14;
    if (isOffRoadSafe(t1x, t1z, 12)) {
      pushModel('army_tent', { x: t1x, y: getOpenWorldTerrainHeight(t1x, t1z), z: t1z, rotY: rot + 0.35, scaleX: 1.12, scaleY: 1.12, scaleZ: 1.12 });
    }
    const t2x = ox - Math.cos(rot) * 15;
    const t2z = oz + Math.sin(rot) * 15;
    if (isOffRoadSafe(t2x, t2z, 12)) {
      pushModel('army_tent', { x: t2x, y: getOpenWorldTerrainHeight(t2x, t2z), z: t2z, rotY: rot - 0.4, scaleX: 1.05, scaleY: 1.05, scaleZ: 1.05 });
    }
  }

  // Riverfront Stilt Cabins along the Alpine-Canyon River banks
  const riverChannel = OPEN_WORLD_WATER_CHANNELS[0];
  if (riverChannel) {
    for (let i = 1; i < riverChannel.points.length - 1; i++) {
      const a = riverChannel.points[i];
      const b = riverChannel.points[i + 1];
      const mx = (a.x + b.x) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      const segDx = b.x - a.x;
      const segDz = b.z - a.z;
      const segLen = Math.hypot(segDx, segDz) || 1;
      const nx = -segDz / segLen;
      const nz = segDx / segLen;
      const side = i % 2 === 0 ? 1 : -1;
      for (const bankDist of [riverChannel.halfWidth - 6, riverChannel.halfWidth + 8]) {
        const bx = mx + nx * side * bankDist;
        const bz = mz + nz * side * bankDist;
        if (!isSafeWaterBankSpot(bx, bz, 12)) continue;
        const by = getOpenWorldTerrainHeight(bx, bz);
        const faceWaterYaw = Math.atan2(-nx * side, -nz * side);
        pushModel('bayou_shack', { x: bx, y: by, z: bz, rotY: faceWaterYaw, scaleX: 1.08, scaleY: 1.08, scaleZ: 1.08 });
        break;
      }
    }
  }

  // D. (3) MARINA: Dense Orthogonal Metropolis City Grid & Waterfront Skyline
  const marinaZone = OPEN_WORLD_ZONES.find((z) => z.id === 'midnight')!;
  const towers: EnvModelId[] = ['skyscraper_a', 'skyscraper_b', 'skyscraper_c', 'building_a'];
  if (isOffRoadSafe(marinaZone.centerX, marinaZone.centerZ, 18)) {
    pushModel('gradient_canopy_building', { x: marinaZone.centerX, y: getOpenWorldTerrainHeight(marinaZone.centerX, marinaZone.centerZ), z: marinaZone.centerZ, rotY: Math.PI * 0.5, scaleX: 1.35, scaleY: 1.3, scaleZ: 1.35 }, 'horizon');
  }
  let cityIdx = 0;
  for (let bx = 460; bx <= 2260; bx += 82) {
    for (let bz = 300; bz <= 1640; bz += 84) {
      const px = bx + (rand() - 0.5) * 14;
      const pz = bz + (rand() - 0.5) * 14;
      if (!isOffRoadSafe(px, pz, 16)) continue;
      const py = getOpenWorldTerrainHeight(px, pz);
      const distCore = Math.hypot(px - 1180, pz - 980);
      const rot = (cityIdx % 4) * (Math.PI * 0.5);
      cityIdx++;
      if (cityIdx % 9 === 0) {
        pushModel('bay_view_canopy_pavilion', { x: px, y: py, z: pz, rotY: rot, scaleX: 1.15, scaleY: 1.15, scaleZ: 1.15 }, 'horizon');
      } else if (cityIdx % 11 === 0) {
        pushModel('campus_office_pavilion_v6', { x: px, y: py, z: pz, rotY: rot, scaleX: 1.15, scaleY: 1.15, scaleZ: 1.15 }, 'horizon');
      } else if (cityIdx % 13 === 0) {
        pushModel('gradient_canopy_building', { x: px, y: py, z: pz, rotY: rot, scaleX: 1.15, scaleY: 1.15, scaleZ: 1.15 }, 'horizon');
      } else {
        const s = 0.95 + (cityIdx % 3) * 0.18;
        const heightBoost = distCore < 560 ? 1.15 + (cityIdx % 4) * 0.18 : 0.88 + (cityIdx % 3) * 0.14;
        const model = distCore > 760 && cityIdx % 2 === 0 ? 'building_a' : towers[cityIdx % towers.length];
        pushModel(model, { x: px, y: py, z: pz, rotY: rot, scaleX: s, scaleY: s * heightBoost, scaleZ: s }, 'horizon');
      }
    }
  }
  for (let i = 0; i < 155; i++) {
    const px = 460 + rand() * 1760;
    const pz = 300 + rand() * 1360;
    if (!isOffRoadSafe(px, pz, 8.5)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const sc = 0.85 + rand() * 0.4;
    pushModel('tree_coast_live_oak', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: sc, scaleY: sc, scaleZ: sc });
  }
  for (let i = 0; i < 90; i++) {
    const px = 500 + rand() * 1680;
    const pz = 340 + rand() * 1280;
    if (!isOffRoadSafe(px, pz, 7.5)) continue;
    pushModel(i % 2 === 0 ? 'shrub_manicured_hedge' : 'campus_planter_box', {
      x: px,
      y: getOpenWorldTerrainHeight(px, pz),
      z: pz,
      rotY: (i % 4) * (Math.PI * 0.5),
      scaleX: 1.2,
      scaleY: 1.15,
      scaleZ: 1.2,
    });
  }

  // E. (4) COAST: Oceanfront Amphitheatre, Beachfront Resorts, Palms, Oaks, Flamingos & Pinwheels
  const coastZone = OPEN_WORLD_ZONES.find((z) => z.id === 'coastal')!;
  const amphX = 1150;
  const amphZ = 2120;
  if (isOffRoadSafe(amphX, amphZ, 18)) {
    pushModel('shoreline_amphitheatre', { x: amphX, y: getOpenWorldTerrainHeight(amphX, amphZ), z: amphZ, rotY: 0, scaleX: 1.25, scaleY: 1.2, scaleZ: 1.25 }, 'horizon');
  }
  const coastResorts: Array<[number, number, EnvModelId, number]> = [
    [820, 2040, 'bay_view_canopy_pavilion', 0],
    [1560, 1980, 'bay_view_canopy_pavilion', -0.25],
    [380, 1920, 'gradient_canopy_building', 0.15],
    [-120, 1980, 'campus_office_pavilion_v6', 0.1],
    [-640, 1960, 'bay_view_canopy_pavilion', -0.15],
    [1380, 1860, 'campus_office_pavilion_v6', 0.2],
    [1820, 1780, 'building_a', -0.35],
    [60, 1840, 'building_a', 0],
    [640, 1820, 'campus_office_pavilion', 0.1],
    [1040, 1860, 'building_a', -0.2],
  ];
  for (const [vx, vz, mid, rot] of coastResorts) {
    if (!isOffRoadSafe(vx, vz, 15)) continue;
    pushModel(mid, { x: vx, y: getOpenWorldTerrainHeight(vx, vz), z: vz, rotY: rot, scaleX: 1.15, scaleY: 1.15, scaleZ: 1.15 }, 'horizon');
  }
  for (let i = 0; i < 16; i++) {
    const px = -400 + i * 165;
    const pz = getSouthCoastShoreZ(px) - 70 - (i % 3) * 28;
    if (!isOffRoadSafe(px, pz, 8)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const id: EnvModelId = i % 3 === 0 ? 'campus_market_umbrella' : i % 3 === 1 ? 'campus_cafe_set' : 'campus_snack_cart';
    pushModel(id, { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 });
  }
  for (let i = 0; i < 8; i++) {
    const px = -120 + i * 290;
    const pz = getSouthCoastShoreZ(px) - 82;
    if (isOffRoadSafe(px, pz, 7)) {
      pushModel('pinwheel', { x: px, y: getOpenWorldTerrainHeight(px, pz), z: pz, rotY: i * 0.4, scaleX: 1.25, scaleY: 1.25, scaleZ: 1.25 });
    }
  }
  for (let i = 0; i < 280; i++) {
    const px = -1350 + rand() * 3550;
    const shoreZ = getSouthCoastShoreZ(px);
    const pz = shoreZ - 35 - rand() * 640;
    if (!isOffRoadSafe(px, pz, 9)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const s = 0.92 + rand() * 0.58;
    if (i % 3 === 0 || i % 3 === 1) {
      pushModel(i % 4 === 0 ? 'tree_coast_live_oak' : 'env_palm_tree', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
    } else {
      pushModel(i % 2 === 0 ? 'shrub_coastal_cluster' : 'ornamental_grass_plume', {
        x: px,
        y: py,
        z: pz,
        rotY: rand() * Math.PI * 2,
        scaleX: s * 1.2,
        scaleY: s * 1.2,
        scaleZ: s * 1.2,
      });
    }
  }
  for (let i = 0; i < 24; i++) {
    const px = -150 + rand() * 2050;
    const pz = getSouthCoastShoreZ(px) - 32 - rand() * 58;
    if (!isOffRoadSafe(px, pz, 4)) continue;
    pushModel('pink_flamingo', { x: px, y: getOpenWorldTerrainHeight(px, pz), z: pz, rotY: rand() * Math.PI * 2, scaleX: 1.35, scaleY: 1.35, scaleZ: 1.35 });
  }
  // Coastal Guard / Lifeguard Lookout Towers & Stilt Boathouses overlooking the South Ocean shoreline
  for (let i = 0; i < 6; i++) {
    const px = -380 + i * 440;
    const pz = getSouthCoastShoreZ(px) - 48;
    if (isOffRoadSafe(px, pz, 12)) {
      pushModel('guard_tower', { x: px, y: getOpenWorldTerrainHeight(px, pz), z: pz, rotY: 0, scaleX: 1.02, scaleY: 1.02, scaleZ: 1.02 });
    }
    const bx = px + 145;
    const bz = getSouthCoastShoreZ(bx) - 24;
    if (isSafeWaterBankSpot(bx, bz, 11)) {
      pushModel('bayou_shack', { x: bx, y: getOpenWorldTerrainHeight(bx, bz), z: bz, rotY: 0, scaleX: 1.05, scaleY: 1.05, scaleZ: 1.05 });
    }
  }
  if (isOffRoadSafe(coastZone.centerX + 40, coastZone.centerZ - 10, 12)) {
    pushModel('campus_snack_cart', { x: coastZone.centerX + 40, y: getOpenWorldTerrainHeight(coastZone.centerX + 40, coastZone.centerZ - 10), z: coastZone.centerZ - 10, rotY: 0.4, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 });
  }

  // F. (5) SAKURA: Temples & Courtyards Between Roads + Canal + Dense Cherry Blossom Groves
  const sakuraTemples: Array<[number, number, EnvModelId, number]> = [
    [1380, -1160, 'sakura_fantasy_architecture', 0.25],
    [1760, -1420, 'sakura_chinese_hall', -0.25],
    [1160, -1460, 'sakura_japanese_temple', 0.5],
    [1860, -860, 'sakura_chinese_architecture', -0.6],
    [1220, -760, 'sakura_chinese_hall', 0.3],
    [2080, -1380, 'sakura_japanese_temple', -0.4],
    [820, -1080, 'sakura_japanese_temple', 0.2],
    [860, -1460, 'sakura_chinese_hall', 0.45],
    [1520, -1680, 'sakura_fantasy_architecture', -0.15],
    [1640, -680, 'sakura_chinese_architecture', 0.55],
    [2180, -880, 'sakura_chinese_hall', -0.5],
    [1120, -540, 'sakura_japanese_temple', 0.1],
    [1940, -1720, 'sakura_chinese_architecture', -0.35],
    [1280, -1760, 'sakura_japanese_temple', 0.4],
    [1560, -1320, 'sakura_chinese_hall', -0.2],
    [2160, -540, 'sakura_fantasy_architecture', -0.45],
  ];
  for (const [tx, tz, tid, rot] of sakuraTemples) {
    if (!isOffRoadSafe(tx, tz, 18)) continue;
    const ty = getOpenWorldTerrainHeight(tx, tz);
    pushModel(tid, { x: tx, y: ty, z: tz, rotY: rot, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 }, 'horizon');
    if (isOffRoadSafe(tx + 24, tz + 18, 8)) {
      pushModel('sakura_drum', { x: tx + 24, y: getOpenWorldTerrainHeight(tx + 24, tz + 18), z: tz + 18, rotY: rot, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 });
    }
    if (isOffRoadSafe(tx - 24, tz + 16, 8)) {
      pushModel('sakura_statue', { x: tx - 24, y: getOpenWorldTerrainHeight(tx - 24, tz + 16), z: tz + 16, rotY: rot + 0.3, scaleX: 1.2, scaleY: 1.2, scaleZ: 1.2 });
    }
  }

  // Dense Sakura cherry blossom groves safely clear of roads & canals (340 groves + 140 pine/oak backdrop)
  for (let i = 0; i < 340; i++) {
    const px = 680 + rand() * 1720;
    const pz = -2050 + rand() * 1850;
    if (!isOffRoadSafe(px, pz, 12.5)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const s = 0.85 + rand() * 0.52;
    pushModel('sakura_cherry_trees', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
  }
  for (let i = 0; i < 140; i++) {
    const px = 640 + rand() * 1740;
    const pz = -2350 + rand() * 1950;
    if (!isOffRoadSafe(px, pz, 10)) continue;
    const py = getOpenWorldTerrainHeight(px, pz);
    const s = 0.9 + rand() * 0.5;
    pushModel(i % 2 === 0 ? 'env_spruce_trees' : 'tree_coast_live_oak', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: s, scaleY: s, scaleZ: s });
  }

  // Pagoda stone lanterns neatly aligned along all Sakura avenues
  const sakuraAvenueIds = new Set([
    'hw-sakura-temple-avenue',
    'hw-sakura-north-lane',
    'hw-sakura-west-street',
    'hw-sakura-east-street',
  ]);
  for (const hw of OPEN_WORLD_HIGHWAYS) {
    if (!sakuraAvenueIds.has(hw.spec.id)) continue;
    for (let i = 5; i < hw.samples.length - 5; i += 5) {
      const s = hw.samples[i];
      if (s.isBridge) continue;
      const side = i % 10 === 0 ? 1 : -1;
      const dist = hw.spec.roadWidth * 0.5 + 4.0;
      const lx = s.x + s.nx * side * dist;
      const lz = s.z + s.nz * side * dist;
      if (!isOffRoadSafe(lx, lz, 4)) continue;
      const rotY = Math.atan2(-s.nx * side, -s.nz * side);
      pushModel('sakura_lamp_pagoda', { x: lx, y: getOpenWorldTerrainHeight(lx, lz), z: lz, rotY, scaleX: 1, scaleY: 1, scaleZ: 1 });
    }
  }

  // G. Dense Two-Sided Corridor Scenery Across All Connecting Highways & Circuits
  for (const hw of OPEN_WORLD_HIGHWAYS) {
    if (alpineLaneIds.has(hw.spec.id) || sakuraAvenueIds.has(hw.spec.id)) continue;
    for (let i = 6; i < hw.samples.length - 6; i += 5) {
      const s = hw.samples[i];
      if (s.isBridge) continue;
      for (const side of [-1, 1] as const) {
        const dist = hw.spec.roadWidth * 0.5 + 16 + rand() * 24;
        const px = s.x + s.nx * side * dist;
        const pz = s.z + s.nz * side * dist;
        if (!isOffRoadSafe(px, pz, 10)) continue;
        const py = getOpenWorldTerrainHeight(px, pz);
        const scale = 0.92 + rand() * 0.45;
        const biome = hw.spec.to;
        if (biome === 'sakura') {
          pushModel(i % 2 === 0 ? 'sakura_cherry_trees' : 'sakura_lamp_pagoda', { x: px, y: py, z: pz, rotY: Math.atan2(-s.nx * side, -s.nz * side), scaleX: scale, scaleY: scale, scaleZ: scale });
        } else if (biome === 'coastal') {
          pushModel(i % 2 === 0 ? 'env_palm_tree' : 'tree_coast_live_oak', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: scale, scaleY: scale, scaleZ: scale });
        } else if (biome === 'sunset') {
          pushModel(i % 2 === 0 ? 'sierra_granite_boulder_a' : 'shrub_coastal_cluster', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: scale * 1.35, scaleY: scale * 1.35, scaleZ: scale * 1.35, tintHex: 0xc97b59 });
        } else if (biome === 'midnight') {
          pushModel(i % 3 === 0 ? 'building_a' : i % 3 === 1 ? 'tree_coast_live_oak' : 'courtyard_landscape_berm', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: scale, scaleY: scale, scaleZ: scale }, i % 3 === 0 ? 'horizon' : undefined);
        } else {
          pushModel(i % 2 === 0 ? 'tree_coast_redwood' : 'env_spruce_trees', { x: px, y: py, z: pz, rotY: rand() * Math.PI * 2, scaleX: scale, scaleY: scale, scaleZ: scale });
        }
      }
    }
  }

  for (const [modelId, list] of horizonByModel.entries()) {
    addChunkedInstancedModels({
      group,
      chunks: sceneryChunks,
      modelId,
      placements: list,
      lodTier: 'horizon',
      cityWindowMats,
    });
  }

  for (const [modelId, list] of forestByModel.entries()) {
    addChunkedInstancedModels({
      group,
      chunks: sceneryChunks,
      modelId,
      placements: list,
      lodTier: 'forest',
      rotorsOut: rotatingObjects,
    });
  }

  for (const [modelId, list] of nearByModel.entries()) {
    addChunkedInstancedModels({
      group,
      chunks: sceneryChunks,
      modelId,
      placements: list,
      chunkSize: 320,
      lodTier: 'near',
      lampBulbMats,
      cityWindowMats,
      rotorsOut: rotatingObjects,
    });
  }

  group.matrixAutoUpdate = false;

  const updateLod = (camX: number, camZ: number, maxDistance: number) => {
    const nearDist = Math.max(750, maxDistance * 4.2);
    const forestDist = Math.max(1350, maxDistance * 5.6);
    const horizonDist = 2750;
    for (let i = 0; i < sceneryChunks.length; i++) {
      const ch = sceneryChunks[i];
      const base =
        ch.lodTier === 'horizon'
          ? horizonDist
          : ch.lodTier === 'forest'
            ? forestDist
            : nearDist;
      const limit = base + ch.radius;
      const dx = ch.centerX - camX;
      const dz = ch.centerZ - camZ;
      ch.group.visible = dx * dx + dz * dz <= limit * limit;
    }
  };

  return {
    group,
    palette,
    obstacleMeshes: new Map(),
    weatherBindings: {
      theme: 'alpine',
      waters,
      terrainMat,
      roadMat,
      roadWeatherUniforms,
      boostMat: null,
      lampBulbMats,
      cityWindowMats,
      lightPostPositions: lightPostCoords,
      updateBiomeLandmarks: (dt: number) => {
        for (let i = 0; i < rotatingObjects.length; i++) {
          const item = rotatingObjects[i];
          item.obj.rotation.y += dt * item.speed;
          item.obj.updateMatrix();
        }
      },
    },
    updateLod,
    setLowDetailMode: () => {},
    setWaterRenderMode: (mode: WaterRenderMode) => {
      for (const w of waters) {
        w.setRenderMode(mode);
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const w of waters) w.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}
