import * as THREE from 'three';
import type { BiomePreset, TrackConfig } from '../types/track';
import {
  createAsphaltRoughnessMap,
  createAsphaltTexture,
  createBoostPadTexture,
  createCurbTexture,
  createTerrainTexture,
} from './proceduralTextures';
import {
  buildTrackCurve3D,
  resolveTrackBoostPads,
  sampleTrackLUT,
  type TrackSample,
} from '../utils/spline';
import {
  createManagedWater,
  type ManagedWaterSurface,
} from '../../game/waterUtils';
import type { WaterRenderMode } from '../../shared/graphicsQuality';
import {
  computeSurfaceMetricsForTrack,
  getEmbankmentSkirtSpread,
  type TrackSurfaceMetrics,
} from './physicsColliders';

export interface BuiltTrackResult {
  group: THREE.Group;
  curve: THREE.CatmullRomCurve3;
  lut: TrackSample[];
  roadMesh: THREE.Mesh;
  terrainMesh: THREE.Mesh;
  surfaceMeshes: THREE.Mesh[];
  totalLength: number;
  surfaceSize: number;
  worldBoundaryRadius: number;
  trackExtent: number;
  updateWater?: (
    dt: number,
    sunDir?: THREE.Vector3,
    sunColor?: number | THREE.Color,
    fogColor?: number | THREE.Color,
    fogDensity?: number,
    skyColor?: number | THREE.Color,
  ) => void;
  dispose: () => void;
}

function buildRibbonGeometry(
  lut: TrackSample[],
  leftOffset: number,
  rightOffset: number,
  yOffset: number,
  uTile: number,
  vTilePerMeter: number,
  totalLength: number,
): THREE.BufferGeometry {
  const n = lut.length;
  const ringCount = n + 1;
  const positions = new Float32Array(ringCount * 2 * 3);
  const uvs = new Float32Array(ringCount * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const sample = lut[i % n];
    const p = sample.position;
    const r = sample.right;

    const lx = p.x + r.x * leftOffset;
    const ly = p.y + yOffset;
    const lz = p.z + r.z * leftOffset;

    const rx = p.x + r.x * rightOffset;
    const ry = p.y + yOffset;
    const rz = p.z + r.z * rightOffset;

    const baseV = i * 2;
    positions[baseV * 3 + 0] = lx;
    positions[baseV * 3 + 1] = ly;
    positions[baseV * 3 + 2] = lz;

    positions[(baseV + 1) * 3 + 0] = rx;
    positions[(baseV + 1) * 3 + 1] = ry;
    positions[(baseV + 1) * 3 + 2] = rz;

    const vCoord = (i / n) * totalLength * vTilePerMeter;
    uvs[baseV * 2 + 0] = 0;
    uvs[baseV * 2 + 1] = vCoord;
    uvs[(baseV + 1) * 2 + 0] = uTile;
    uvs[(baseV + 1) * 2 + 1] = vCoord;

    if (i < n) {
      const a = baseV;
      const b = baseV + 1;
      const c = baseV + 2;
      const d = baseV + 3;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function buildEmbankmentGeometry(lut: TrackSample[], halfWidth: number): THREE.BufferGeometry {
  const n = lut.length;
  const ringCount = n + 1;
  const positions = new Float32Array(ringCount * 4 * 3);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const s = lut[i % n];
    const p = s.position;
    const r = s.right;
    const base = i * 4;
    const skirtSpread = getEmbankmentSkirtSpread(p.y);
    const innerY = Math.max(-0.02, p.y + 0.04);

    const verts = [
      [p.x - r.x * (halfWidth + skirtSpread), -0.02, p.z - r.z * (halfWidth + skirtSpread)],
      [p.x - r.x * halfWidth, innerY, p.z - r.z * halfWidth],
      [p.x + r.x * halfWidth, innerY, p.z + r.z * halfWidth],
      [p.x + r.x * (halfWidth + skirtSpread), -0.02, p.z + r.z * (halfWidth + skirtSpread)],
    ];

    for (let k = 0; k < 4; k++) {
      positions[(base + k) * 3 + 0] = verts[k][0];
      positions[(base + k) * 3 + 1] = verts[k][1];
      positions[(base + k) * 3 + 2] = verts[k][2];
    }

    if (i < n) {
      indices.push(base + 0, base + 1, base + 4);
      indices.push(base + 1, base + 5, base + 4);
      indices.push(base + 2, base + 3, base + 6);
      indices.push(base + 3, base + 7, base + 6);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

export interface MountainOptions {
  showMountains?: boolean;
  mountainScale?: number;
  mountainDistance?: number;
  customMountainTemplate?: THREE.Group | null;
}

function getRidgeColorForBiome(biome: BiomePreset): number {
  switch (biome) {
    case 'alpine':
      return 0x2c4727;
    case 'gp-turf':
      return 0x243b20;
    case 'sunset':
      return 0x915836;
    case 'desert-canyon':
      return 0x855c3c;
    case 'coastal':
      return 0x4b6352;
    case 'sakura':
      return 0x4d3f59;
    case 'midnight':
    case 'night-tarmac':
      return 0x161b26;
    case 'studio-concrete':
    default:
      return 0x2b303a;
  }
}

function getShoulderColorForBiome(biome: BiomePreset): number {
  switch (biome) {
    case 'sunset':
    case 'desert-canyon':
      return 0x7c5b3e;
    case 'alpine':
    case 'gp-turf':
      return 0x454d40;
    case 'coastal':
      return 0x6b6754;
    case 'sakura':
      return 0x4f444c;
    default:
      return 0x262b34;
  }
}

function buildHorizonPerimeter(
  biome: BiomePreset,
  options: MountainOptions = {},
  surfaceMetrics?: TrackSurfaceMetrics,
): {
  group: THREE.Group;
  disposables: Array<{ dispose: () => void }>;
} {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  if (options.showMountains === false) {
    return { group, disposables };
  }

  const mScale = options.mountainScale ?? 1.0;
  const sliderRatio = (options.mountainDistance ?? 385) / 385;
  const baseDist = surfaceMetrics
    ? Math.round(
        THREE.MathUtils.clamp(
          surfaceMetrics.defaultMountainDistance * sliderRatio,
          surfaceMetrics.trackExtent + 28,
          surfaceMetrics.surfaceSize * 0.44,
        ),
      )
    : options.mountainDistance ?? 385;
  const distScale = THREE.MathUtils.clamp(baseDist / 385, 0.45, 2.4);
  const spreadSpan = Math.round(75 * distScale);
  const coneSpreadSpan = Math.round(110 * distScale);

  if (options.customMountainTemplate) {
    const template = options.customMountainTemplate;
    template.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(template);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const normFactor = (48 * distScale) / maxDim;

    const count = 32;
    const meshChildren: THREE.Mesh[] = [];
    template.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        meshChildren.push(child as THREE.Mesh);
      }
    });

    if (meshChildren.length === 1 && !Array.isArray(meshChildren[0].material)) {
      const m = meshChildren[0];
      m.geometry.userData.sharedEnvGeo = true;
      (m.material as THREE.Material).userData.sharedEnvMat = true;
      const inst = new THREE.InstancedMesh(m.geometry, m.material, count);
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.userData.sharedEnvGeo = true;

      const dummy = new THREE.Object3D();
      const combined = new THREE.Matrix4();
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.035;
        const dist = baseDist + ((i * 29) % Math.max(12, spreadSpan));
        const px = Math.cos(angle) * dist;
        const pz = Math.sin(angle) * dist;
        const variance = 0.85 + ((i * 19) % 10) * 0.075;
        const s = normFactor * mScale * variance;
        const yawJitter = (((i * 7) % 5) - 2) * 0.14;
        dummy.position.set(px, -size.y * s * 0.04, pz);
        dummy.rotation.set(0, Math.atan2(-px, -pz) + yawJitter, 0);
        dummy.scale.set(s * (1.12 + (i % 3) * 0.12), s, s * (1.0 + ((i + 1) % 3) * 0.12));
        dummy.updateMatrix();
        combined.multiplyMatrices(dummy.matrix, m.matrixWorld);
        inst.setMatrixAt(i, combined);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      group.add(inst);
    } else {
      for (let i = 0; i < count; i++) {
        const clone = template.clone(true);
        const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.035;
        const dist = baseDist + ((i * 29) % Math.max(12, spreadSpan));
        const px = Math.cos(angle) * dist;
        const pz = Math.sin(angle) * dist;
        const variance = 0.82 + ((i * 19) % 10) * 0.075;
        const s = normFactor * mScale * variance;
        const yawJitter = (((i * 7) % 5) - 2) * 0.14;
        clone.scale.set(s * (1.12 + (i % 3) * 0.12), s, s * (1.0 + ((i + 1) % 3) * 0.12));
        clone.position.set(px, -size.y * s * 0.04, pz);
        clone.rotation.set(0, Math.atan2(-px, -pz) + yawJitter, 0);
        group.add(clone);
      }
    }
    return { group, disposables };
  }

  const ridgeColor = getRidgeColorForBiome(biome);
  const ridgeMat = new THREE.MeshStandardMaterial({
    color: ridgeColor,
    roughness: 0.92,
    metalness: 0.02,
  });
  disposables.push(ridgeMat);

  const hillGeo = new THREE.ConeGeometry(1, 1, 7);
  disposables.push(hillGeo);
  const count = 42;
  const inst = new THREE.InstancedMesh(hillGeo, ridgeMat, count);
  inst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.04;
    const dist = baseDist + ((i * 37) % Math.max(16, coneSpreadSpan));
    const radius = (48 + ((i * 23) % 45)) * mScale * distScale;
    const height =
      (biome === 'studio-concrete' ? 4 + (i % 5) * 1.5 : 18 + ((i * 19) % 30)) *
      mScale *
      distScale;
    dummy.position.set(Math.cos(angle) * dist, height * 0.42 - 1, Math.sin(angle) * dist);
    dummy.rotation.set(0, angle, 0);
    dummy.scale.set(radius, height, radius * 0.78);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere();
  group.add(inst);

  return { group, disposables };
}

export function buildTrackSceneObjects(
  config: TrackConfig,
  biome: BiomePreset,
  maxAnisotropy: number,
  mountainOptions?: MountainOptions,
  isSoftwareGl = false,
  waterRenderMode: WaterRenderMode = isSoftwareGl ? 'lightweight-flow' : 'planar-reflective',
): BuiltTrackResult {
  const group = new THREE.Group();
  group.name = 'ApexTrackAssembly';
  const disposables: Array<{ dispose: () => void }> = [];
  let oceanWater: ManagedWaterSurface | null = null;

  const curve = buildTrackCurve3D(config);
  const totalLength = Math.max(40, curve.getLength());
  const segments = Math.min(360, Math.max(180, Math.round(totalLength * 0.6)));
  const lut = sampleTrackLUT(curve, segments);
  const halfW = config.width * 0.5;
  const curbWidth = config.curbStyle === 'none' ? 0 : 1.15;

  let maxTrackAxis = 20;
  for (let i = 0; i < lut.length; i++) {
    const p = lut[i].position;
    maxTrackAxis = Math.max(maxTrackAxis, Math.abs(p.x), Math.abs(p.z));
  }
  const trackExtent = maxTrackAxis + halfW + curbWidth + 12;
  const surfaceMetrics = computeSurfaceMetricsForTrack(totalLength, trackExtent);

  const isDarkTarmacBiome = biome === 'night-tarmac' || biome === 'midnight';

  // 1. Surrounding Terrain Plane sized dynamically from track length
  const terrainTex = createTerrainTexture(biome, maxAnisotropy, surfaceMetrics.surfaceSize);
  disposables.push(terrainTex);

  const terrainGeo = new THREE.PlaneGeometry(surfaceMetrics.surfaceSize, surfaceMetrics.surfaceSize);
  terrainGeo.rotateX(-Math.PI / 2);
  disposables.push(terrainGeo);

  const terrainMat = new THREE.MeshStandardMaterial({
    map: terrainTex,
    roughness: isDarkTarmacBiome ? 0.48 : 0.92,
    metalness: isDarkTarmacBiome ? 0.18 : 0.02,
  });
  disposables.push(terrainMat);

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.position.y = -0.02;
  terrainMesh.receiveShadow = true;
  terrainMesh.name = 'GroundTerrain';
  group.add(terrainMesh);

  // Coastal Ocean Rim using dual-mode ManagedWaterSurface (lightweight flow on Low/Medium, planar Water.js on High/Ultra)
  if (biome === 'coastal') {
    const oceanInner = Math.max(trackExtent + 35, surfaceMetrics.worldBoundaryRadius * 0.72);
    const oceanOuter = surfaceMetrics.surfaceSize * 0.72;
    const oceanGeo = new THREE.RingGeometry(oceanInner, oceanOuter, 48);
    oceanWater = createManagedWater(oceanGeo, {
      waterColor: 0x0c789e,
      sunColor: 0xfff5e4,
      distortionScale: 2.2,
      rippleSize: 2.4,
      alpha: 0.96,
      fog: true,
      isSoftwareGl,
      renderMode: waterRenderMode,
    });
    oceanWater.group.position.y = 0.012;
    group.add(oceanWater.group);
  }

  // 2. Track Embankment / Runoff Shoulder
  const shoulderGeo = buildEmbankmentGeometry(lut, halfW + curbWidth);
  disposables.push(shoulderGeo);
  const shoulderMat = new THREE.MeshStandardMaterial({
    color: getShoulderColorForBiome(biome),
    roughness: 0.95,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  disposables.push(shoulderMat);
  const shoulderMesh = new THREE.Mesh(shoulderGeo, shoulderMat);
  shoulderMesh.receiveShadow = true;
  group.add(shoulderMesh);

  // 3. Main Racing Asphalt Ribbon
  const asphaltTex = createAsphaltTexture(maxAnisotropy);
  const asphaltRough = createAsphaltRoughnessMap(maxAnisotropy);
  disposables.push(asphaltTex, asphaltRough);

  const roadGeo = buildRibbonGeometry(lut, -halfW, halfW, 0.08, 1, 0.085, totalLength);
  disposables.push(roadGeo);
  const roadMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    roughnessMap: asphaltRough,
    roughness: isDarkTarmacBiome ? 0.45 : 0.78,
    metalness: isDarkTarmacBiome ? 0.12 : 0.04,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  disposables.push(roadMat);

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  roadMesh.name = 'RaceAsphaltSurface';
  group.add(roadMesh);

  const surfaceMeshes: THREE.Mesh[] = [terrainMesh, shoulderMesh, roadMesh];

  // 4. Left & Right Apex Kerbs
  if (config.curbStyle !== 'none') {
    const curbTex = createCurbTexture(config.curbStyle, maxAnisotropy);
    disposables.push(curbTex);

    const curbMat = new THREE.MeshStandardMaterial({
      map: curbTex,
      roughness: 0.65,
      metalness: 0.05,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    disposables.push(curbMat);

    const leftCurbGeo = buildRibbonGeometry(
      lut,
      -(halfW + curbWidth),
      -halfW,
      0.1,
      1,
      0.18,
      totalLength,
    );
    const rightCurbGeo = buildRibbonGeometry(
      lut,
      halfW,
      halfW + curbWidth,
      0.1,
      1,
      0.18,
      totalLength,
    );
    disposables.push(leftCurbGeo, rightCurbGeo);

    const leftCurb = new THREE.Mesh(leftCurbGeo, curbMat);
    const rightCurb = new THREE.Mesh(rightCurbGeo, curbMat);
    leftCurb.receiveShadow = true;
    rightCurb.receiveShadow = true;
    group.add(leftCurb, rightCurb);
    surfaceMeshes.push(leftCurb, rightCurb);
  }

  // 4.5 Boost Pads along track spline (2 InstancedMeshes total)
  const boostPads = resolveTrackBoostPads(config);
  if (boostPads.length > 0) {
    const boostTex = createBoostPadTexture(maxAnisotropy);
    const boostMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      map: boostTex,
      emissive: 0x0ea5e9,
      emissiveMap: boostTex,
      emissiveIntensity: 1.35,
      roughness: 0.22,
      metalness: 0.15,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const padFrameMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.48,
      metalness: 0.45,
    });
    const frameGeo = new THREE.BoxGeometry(4.8, 0.06, 7.8);
    const coreGeo = new THREE.BoxGeometry(4.1, 0.09, 6.9);
    disposables.push(boostTex, boostMat, padFrameMat, frameGeo, coreGeo);

    const framesInst = new THREE.InstancedMesh(frameGeo, padFrameMat, boostPads.length);
    const coresInst = new THREE.InstancedMesh(coreGeo, boostMat, boostPads.length);
    framesInst.name = 'StudioBoostPadFrames';
    coresInst.name = 'StudioBoostPadCores';

    const dummy = new THREE.Object3D();
    const ds = Math.max(0.5, totalLength * 0.008);
    boostPads.forEach((padT, idx) => {
      const tWrapped = ((padT % 1) + 1) % 1;
      const tPrev = (((tWrapped - 0.004) % 1) + 1) % 1;
      const tNext = (((tWrapped + 0.004) % 1) + 1) % 1;
      const ps = curve.getPointAt(tWrapped);
      const tan = curve.getTangentAt(tWrapped).normalize();
      const pPrev = curve.getPointAt(tPrev);
      const pNext = curve.getPointAt(tNext);
      const pitch =
        config.elevationScale > 0.05 ? -Math.atan2(pNext.y - pPrev.y, ds) : 0;

      dummy.position.set(ps.x, ps.y + 0.095, ps.z);
      dummy.rotation.order = 'YXZ';
      dummy.rotation.set(pitch, Math.atan2(tan.x, tan.z), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      framesInst.setMatrixAt(idx, dummy.matrix);
      coresInst.setMatrixAt(idx, dummy.matrix);
    });

    framesInst.instanceMatrix.needsUpdate = true;
    coresInst.instanceMatrix.needsUpdate = true;
    framesInst.computeBoundingSphere();
    coresInst.computeBoundingSphere();
    group.add(framesInst, coresInst);
  }

  // 5. Natural Horizon Perimeter Hills
  const perimeter = buildHorizonPerimeter(biome, mountainOptions, surfaceMetrics);
  group.add(perimeter.group);
  disposables.push(...perimeter.disposables);

  const updateWater = oceanWater
    ? (
        dt: number,
        sunDir?: THREE.Vector3,
        sunColor?: number | THREE.Color,
        fogColor?: number | THREE.Color,
        fogDensity?: number,
        skyColor?: number | THREE.Color,
      ) => {
        if (!oceanWater) return;
        oceanWater.update({
          dt,
          waveSpeed: 0.75,
          sunDirection: sunDir,
          sunColor,
          fogColor,
          fogDensity,
          skyHorizonColor: skyColor,
          skyZenithColor: skyColor,
        });
      }
    : undefined;

  return {
    group,
    curve,
    lut,
    roadMesh,
    terrainMesh,
    surfaceMeshes,
    totalLength,
    surfaceSize: surfaceMetrics.surfaceSize,
    worldBoundaryRadius: surfaceMetrics.worldBoundaryRadius,
    trackExtent: surfaceMetrics.trackExtent,
    updateWater,
    dispose: () => {
      if (oceanWater) {
        oceanWater.dispose();
        oceanWater = null;
      }
      disposables.forEach((d) => d.dispose());
    },
  };
}
