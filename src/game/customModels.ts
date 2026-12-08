import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  CAR_MODELS,
  collectStartupVehicleTargets,
  DEFAULT_MODEL_ID,
  getCarModelSpec,
} from '../shared/carCatalog';
import type { ProjectGlbCatalogItem, TrackTheme } from '../shared/types';
import {
  ensurePersistentStorage,
  fetchModelBufferCached,
  getMeasuredNetworkMbps,
  purgeLegacyModelCaches,
} from './assetCache';
import { getEnvironmentPreloadStepCount, preloadEnvironmentAssets } from './envAssets';
import {
  isBackgroundStreamingPaused,
  isBackgroundStreamingThrottled,
  recordGlbDownload,
  recordGlbLoaded,
  reportBackgroundFrameMs,
  setBackgroundStreamingPaused,
} from './performanceStats';
import {
  analyzeMeshNormalsAndWinding,
  classifyCarMaterialState,
  computeBodyReferenceDimensions,
  getCarMaterialFinishProfile,
  isFloorOrBackdropPlaneMesh,
  repairCarGeometryNormalsAndWinding,
} from '../shared/carGeometryRepair';
export {
  classifyCarMaterialState,
  isBackgroundStreamingPaused,
  isBackgroundStreamingThrottled,
  reportBackgroundFrameMs,
  setBackgroundStreamingPaused,
};

export type CustomAssetSlot = 'car' | 'env';

export interface StartupLoadProgress {
  percent: number;
}

export type NetworkTier = 'fast' | 'medium' | 'slow';

export interface NetworkProfile {
  tier: NetworkTier;
  saveData: boolean;
  measuredMbps: number | null;
}

interface NetworkInfoLike {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
}

interface StoredAssetRecord {
  slot: CustomAssetSlot;
  fileName: string;
  buffer: ArrayBuffer;
  updatedAt: number;
}

const DB_NAME = 'slipstream_custom_models_v1';
const DB_VERSION = 6;
const STORE_NAME = 'assets';
const FLEET_STORE_NAME = 'fleet_models';

let cachedCarProto: THREE.Group | null = null;
let cachedCarName: string | null = null;
let cachedEnvProto: THREE.Group | null = null;
let cachedEnvName: string | null = null;

// Cache for all race car .glb models keyed by modelId
const modelProtoCache = new Map<string, THREE.Group>();
const pendingModelLoads = new Map<string, Promise<THREE.Group | null>>();
const pendingProgressListeners = new Map<string, Set<(ratio: number) => void>>();

let sharedLoader: GLTFLoader | null = null;
let sharedKtx2Loader: KTX2Loader | null = null;
let sharedKtx2Detected = false;

export function initCustomModelKtx2Support(renderer: THREE.WebGLRenderer): void {
  if (sharedKtx2Detected) return;
  try {
    if (!sharedKtx2Loader) {
      sharedKtx2Loader = new KTX2Loader();
      sharedKtx2Loader.setTranscoderPath('/basis/');
    }
    sharedKtx2Loader.detectSupport(renderer);
    sharedKtx2Detected = true;
    if (sharedLoader) {
      sharedLoader.setKTX2Loader(sharedKtx2Loader);
    }
  } catch {
    // Ignore if KTX2 feature detection fails on software/fallback contexts
  }
}

function getNavigatorConnection(): NetworkInfoLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NetworkInfoLike;
    mozConnection?: NetworkInfoLike;
    webkitConnection?: NetworkInfoLike;
  };
  return nav.connection ?? nav.mozConnection ?? nav.webkitConnection ?? null;
}

export function getNetworkProfile(): NetworkProfile {
  const conn = getNavigatorConnection();
  const saveData = Boolean(conn?.saveData);
  const measuredMbps = getMeasuredNetworkMbps();
  const downlink = measuredMbps ?? conn?.downlink ?? null;
  const effectiveType = (conn?.effectiveType ?? '').toLowerCase();

  let tier: NetworkTier = 'fast';
  if (
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    (downlink !== null && downlink < 2.5)
  ) {
    tier = 'slow';
  } else if (effectiveType === '3g' || (downlink !== null && downlink < 10)) {
    tier = 'medium';
  }
  return {
    tier,
    saveData,
    measuredMbps,
  };
}

function withParseTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => reject(new Error(`Timed out after ${ms}ms parsing ${label}`)), ms)
        : setTimeout(() => reject(new Error(`Timed out after ${ms}ms parsing ${label}`)), ms);
    promise.then(
      (val) => {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
        else clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
        else clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function getSharedLoader(): GLTFLoader {
  if (!sharedLoader) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/');
    loader.setDRACOLoader(draco);
    if (sharedKtx2Loader && sharedKtx2Detected) {
      loader.setKTX2Loader(sharedKtx2Loader);
    }
    sharedLoader = loader;
  }
  return sharedLoader;
}

async function fetchModelBufferWithCache(
  url: string,
  onProgress: (ratio: number) => void,
): Promise<ArrayBuffer> {
  purgeLegacyModelCaches();
  return fetchModelBufferCached(url, {
    validateGlb: true,
    onProgress,
  });
}

let openDbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (openDbPromise) return openDbPromise;
  openDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slot' });
      }
      if (!db.objectStoreNames.contains(FLEET_STORE_NAME)) {
        db.createObjectStore(FLEET_STORE_NAME, { keyPath: 'url' });
      } else if (event.oldVersion < 6) {
        const store = req.transaction?.objectStore(FLEET_STORE_NAME);
        store?.clear();
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        openDbPromise = null;
      };
      db.onclose = () => {
        openDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      openDbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });
  return openDbPromise;
}

const _boundVertex = new THREE.Vector3();

function computeExactMeshWorldBounds(mesh: THREE.Mesh, out: THREE.Box3): void {
  out.makeEmpty();
  const geo = mesh.geometry;
  const pos = geo?.attributes?.position;
  if (!pos || pos.count === 0) return;

  for (let i = 0; i < pos.count; i++) {
    _boundVertex.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
    out.expandByPoint(_boundVertex);
  }
}

const JUNK_CAR_MESH_PATTERN =
  /(^|[_.\-\s])(bkgr|floor|flogo\d*|carshadow|shadow_plane|ground_plane|backdrop|lightflare\w*|generic_lightflares|lightglow\w*|wheel_blur|mclaren_f1gtr_wheel_blur|int_shild|int_shield)($|[_.\-\s])/i;

function dequantizeAndSanitizeCarMesh(mesh: THREE.Mesh): void {
  const geo = mesh.geometry;
  if (!geo?.attributes?.position || geo.attributes.position.count === 0) return;

  let positionChanged = false;
  for (const attrName of Object.keys(geo.attributes)) {
    const attr = geo.attributes[attrName];
    if (!attr) continue;
    const needsFloat32 =
      !(attr.array instanceof Float32Array) ||
      attr.normalized ||
      (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute;

    if (attrName === 'tangent') {
      const f32 = needsFloat32 ? toFloat32Attr(attr) : (attr as THREE.BufferAttribute);
      let badTangent = false;
      for (let i = 0; i < f32.count; i++) {
        const tx = f32.getX(i);
        const ty = f32.getY(i);
        const tz = f32.getZ(i);
        if (tx * tx + ty * ty + tz * tz < 1e-8) {
          badTangent = true;
          break;
        }
      }
      if (badTangent) {
        geo.deleteAttribute('tangent');
      } else if (needsFloat32) {
        geo.setAttribute('tangent', f32);
      }
      continue;
    }

    if (needsFloat32) {
      geo.setAttribute(attrName, toFloat32Attr(attr));
      if (attrName === 'position') positionChanged = true;
    }
  }

  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  if (mesh.matrixWorld.determinant() >= 0) {
    const repaired = repairCarGeometryNormalsAndWinding(geo);
    if (repaired.repaired) {
      mesh.geometry = repaired.geometry;
      geo.dispose();
    }
  }
  const activeGeo = mesh.geometry;
  if (positionChanged || !activeGeo.boundingBox) {
    activeGeo.computeBoundingBox();
  }
  if (positionChanged || !activeGeo.boundingSphere) {
    activeGeo.computeBoundingSphere();
  }
}

interface SampledTexturePixels {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

const texturePixelCache = new WeakMap<THREE.Texture, SampledTexturePixels | null>();
let alphaProbeCanvas: HTMLCanvasElement | null = null;
let alphaProbeCtx: CanvasRenderingContext2D | null = null;

function getSampledTexturePixels(tex: THREE.Texture | undefined): SampledTexturePixels | null {
  if (!tex?.image || typeof document === 'undefined') return null;
  if (texturePixelCache.has(tex)) return texturePixelCache.get(tex) ?? null;
  try {
    if (!alphaProbeCanvas) {
      alphaProbeCanvas = document.createElement('canvas');
      alphaProbeCanvas.width = 64;
      alphaProbeCanvas.height = 64;
      alphaProbeCtx = alphaProbeCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!alphaProbeCtx) {
      texturePixelCache.set(tex, null);
      return null;
    }
    alphaProbeCtx.imageSmoothingEnabled = false;
    const w = 64;
    const h = 64;
    alphaProbeCtx.clearRect(0, 0, w, h);
    alphaProbeCtx.drawImage(tex.image as CanvasImageSource, 0, 0, w, h);
    const imgData = alphaProbeCtx.getImageData(0, 0, w, h);
    const sampled: SampledTexturePixels = { w, h, data: imgData.data };
    texturePixelCache.set(tex, sampled);
    return sampled;
  } catch {
    texturePixelCache.set(tex, null);
    return null;
  }
}

function meshMapHasTranslucentAlpha(
  mesh: THREE.Mesh,
  tex: THREE.Texture | undefined,
): boolean | undefined {
  const pixels = getSampledTexturePixels(tex);
  if (!pixels || !tex) return undefined;
  const uvAttr =
    tex.channel === 1
      ? mesh.geometry?.attributes?.uv1 ?? mesh.geometry?.attributes?.uv
      : mesh.geometry?.attributes?.uv;

  if (uvAttr && uvAttr.count > 0) {
    const step = Math.max(1, Math.floor(uvAttr.count / 64));
    for (let i = 0; i < uvAttr.count; i += step) {
      let u = uvAttr.getX(i);
      let v = uvAttr.getY(i);
      u = ((u % 1) + 1) % 1;
      v = ((v % 1) + 1) % 1;
      const py = tex.flipY ? 1 - v : v;
      const px = Math.min(pixels.w - 1, Math.max(0, Math.floor(u * pixels.w)));
      const iy = Math.min(pixels.h - 1, Math.max(0, Math.floor(py * pixels.h)));
      const alpha = pixels.data[(iy * pixels.w + px) * 4 + 3];
      if (alpha < 245) return true;
    }
    return false;
  }

  for (let i = 3; i < pixels.data.length; i += 4) {
    if (pixels.data[i] < 245) return true;
  }
  return false;
}

function upgradeCarMaterialToPhysical(
  srcMat: THREE.Material,
  profile: ReturnType<typeof getCarMaterialFinishProfile>,
  isSoftwareGl: boolean,
): THREE.Material {
  const std = srcMat as THREE.MeshStandardMaterial & Partial<THREE.MeshPhysicalMaterial>;
  if (isSoftwareGl || profile.clearcoat <= 0) {
    if ('envMapIntensity' in std) {
      std.envMapIntensity = profile.envMapIntensity;
    }
    if ((std as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
      std.clearcoat = profile.clearcoat;
      std.clearcoatRoughness = profile.clearcoatRoughness;
    }
    srcMat.needsUpdate = true;
    return srcMat;
  }

  if ((std as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
    const phys = std as THREE.MeshPhysicalMaterial;
    phys.clearcoat = Math.max(phys.clearcoat ?? 0, profile.clearcoat);
    phys.clearcoatRoughness = Math.min(phys.clearcoatRoughness ?? 1, profile.clearcoatRoughness);
    phys.envMapIntensity = profile.envMapIntensity;
    phys.ior = profile.ior;
    phys.reflectivity = profile.reflectivity;
    phys.needsUpdate = true;
    return phys;
  }

  if (!std.isMeshStandardMaterial) {
    return srcMat;
  }

  const phys = new THREE.MeshPhysicalMaterial({
    name: std.name,
    color: std.color.clone(),
    map: std.map,
    lightMap: std.lightMap,
    lightMapIntensity: std.lightMapIntensity,
    aoMap: std.aoMap,
    aoMapIntensity: std.aoMapIntensity,
    emissive: std.emissive.clone(),
    emissiveIntensity: std.emissiveIntensity,
    emissiveMap: std.emissiveMap,
    bumpMap: std.bumpMap,
    bumpScale: std.bumpScale,
    normalMap: std.normalMap,
    normalMapType: std.normalMapType,
    normalScale: std.normalScale?.clone(),
    roughness: std.roughness,
    roughnessMap: std.roughnessMap,
    metalness: std.metalness,
    metalnessMap: std.metalnessMap,
    alphaMap: std.alphaMap,
    alphaTest: std.alphaTest,
    transparent: std.transparent,
    opacity: std.opacity,
    depthWrite: std.depthWrite,
    depthTest: std.depthTest,
    side: std.side,
    vertexColors: std.vertexColors,
    envMap: std.envMap,
    envMapIntensity: profile.envMapIntensity,
    clearcoat: profile.clearcoat,
    clearcoatRoughness: profile.clearcoatRoughness,
    ior: profile.ior,
    reflectivity: profile.reflectivity,
    flatShading: std.flatShading,
    wireframe: std.wireframe,
  });
  phys.userData = { ...std.userData, sharedCustomMat: true };
  return phys;
}

function stripFloorPlanesAndTuneMaterials(model: THREE.Object3D, isSoftwareGl: boolean): void {
  model.updateMatrixWorld(true);
  const meshBox = new THREE.Box3();
  const meshSize = new THREE.Vector3();
  const toStrip: THREE.Mesh[] = [];
  const candidateMeshes: Array<{ mesh: THREE.Mesh; size: THREE.Vector3; names: string }> = [];

  model.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
      const matNames = mats.map((mat) => mat?.name ?? '').join(' ');
      const combinedNames = `${m.name} ${matNames}`;
      const allZeroOpacity =
        mats.length > 0 && mats.every((mat) => mat && (mat.opacity ?? 1) <= 0.02);

      // Strip embedded diorama rings/backdrops/shadow planes/logos/lightflares/wheel-blur/zero-opacity junk
      if (
        allZeroOpacity ||
        /^(bkgr|floor|flogo|carshadow|ground|backdrop)/i.test(matNames.trim()) ||
        (JUNK_CAR_MESH_PATTERN.test(combinedNames) && !/cockpit_glow/i.test(combinedNames))
      ) {
        m.visible = false;
        m.userData.strippedFloor = true;
        toStrip.push(m);
        return;
      }

      meshSize.set(1, 1, 1);
      meshBox.makeEmpty();
      if (m.geometry) {
        computeExactMeshWorldBounds(m, meshBox);
        if (!meshBox.isEmpty()) {
          meshBox.getSize(meshSize);
        }
      }
      candidateMeshes.push({
        mesh: m,
        size: meshSize.clone(),
        names: combinedNames,
      });
    }
  });

  const { maxBodyHoriz, maxBodyHeight } = computeBodyReferenceDimensions(
    candidateMeshes.map((entry) => ({
      sizeX: entry.size.x,
      sizeY: entry.size.y,
      sizeZ: entry.size.z,
    })),
  );

  // Deduplicate upgraded materials per model instance so shared material buckets keep batching
  const upgradedMaterialCache = new Map<THREE.Material, THREE.Material>();

  for (const entry of candidateMeshes) {
    const m = entry.mesh;
    const s = entry.size;
    if (
      isFloorOrBackdropPlaneMesh({
        names: entry.names,
        sizeX: s.x,
        sizeY: s.y,
        sizeZ: s.z,
        maxBodyHoriz,
        maxBodyHeight,
      })
    ) {
      m.visible = false;
      m.userData.strippedFloor = true;
      toStrip.push(m);
      continue;
    }

    dequantizeAndSanitizeCarMesh(m);

    const scaledRadius = s.length() * 0.5;
    m.userData.rawBoundRadius = scaledRadius;
    m.castShadow = !isSoftwareGl && scaledRadius >= 0.25;
    m.receiveShadow = true;

    const processMat = (mat: THREE.Material): THREE.Material => {
      if (!mat) return mat;
      const existing = upgradedMaterialCache.get(mat);
      if (existing) return existing;

      mat.userData.sharedCustomMat = true;
      const std = mat as THREE.MeshPhysicalMaterial;
      const classified = classifyCarMaterialState({
        name: mat.name || '',
        transparent: Boolean(mat.transparent),
        opacity: mat.opacity ?? 1,
        hasMap: Boolean(std.map),
        metalness: typeof std.metalness === 'number' ? std.metalness : 0,
        roughness: typeof std.roughness === 'number' ? std.roughness : 0.5,
        transmission: typeof std.transmission === 'number' ? std.transmission : 0,
        mapHasTranslucentAlpha:
          mat.transparent && std.map ? meshMapHasTranslucentAlpha(m, std.map) : undefined,
      });

      if ('transmission' in std && std.transmission > 0) {
        std.transmission = 0;
      }

      const profile = getCarMaterialFinishProfile({
        name: mat.name || '',
        transparent: classified.transparent,
        roughness: classified.roughness,
        metalness: classified.metalness,
        hasMap: Boolean(std.map),
        hasRoughnessMap: Boolean(std.roughnessMap),
        hasMetalnessMap: Boolean(std.metalnessMap),
      });

      mat.transparent = classified.transparent;
      mat.depthWrite = classified.depthWrite;
      mat.opacity = classified.opacity;
      mat.alphaTest = Math.max(mat.alphaTest || 0, classified.alphaTest);
      if ('roughness' in std) std.roughness = profile.roughness;
      if ('metalness' in std) std.metalness = profile.metalness;

      const tuned = upgradeCarMaterialToPhysical(mat, profile, isSoftwareGl);
      upgradedMaterialCache.set(mat, tuned);
      if (tuned !== mat) {
        mat.dispose();
      }
      return tuned;
    };

    if (Array.isArray(m.material)) {
      m.material = m.material.map((mat) => processMat(mat));
    } else if (m.material) {
      m.material = processMat(m.material);
    }
  }

  for (const m of toStrip) {
    m.removeFromParent();
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) mat?.dispose();
  }
}

function computeVisibleBounds(root: THREE.Object3D, excludeTransparent = false): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const tempBox = new THREE.Box3();
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && obj.visible) {
      const m = obj as THREE.Mesh;
      if (excludeTransparent) {
        const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
        const isOnlyTransparent = mats.length > 0 && mats.every((mat) => Boolean(mat?.transparent));
        if (isOnlyTransparent) return;
      }
      if (m.geometry) {
        computeExactMeshWorldBounds(m, tempBox);
        if (!tempBox.isEmpty()) {
          box.union(tempBox);
        }
      }
    }
  });
  return box;
}

function normalizeModelGroup(
  sceneRoot: THREE.Object3D,
  targetLength: number,
  maxWidth: number,
  yawOffset = 0,
  isSoftwareGl = false,
): THREE.Group {
  const wrapper = new THREE.Group();
  const model = sceneRoot;

  stripFloorPlanesAndTuneMaterials(model, isSoftwareGl);

  if (yawOffset !== 0) {
    model.rotation.y += yawOffset;
  }

  let box = computeVisibleBounds(model);
  if (box.isEmpty()) {
    box = new THREE.Box3().setFromObject(model);
  }
  const size = new THREE.Vector3();
  box.getSize(size);

  // If car was exported along X rather than Z, rotate 90 degrees so longest horizontal axis aligns with Z
  if (size.x > size.z * 1.25) {
    model.rotation.y += Math.PI * 0.5;
    box = computeVisibleBounds(model);
    box.getSize(size);
  }

  const longestZ = Math.max(size.z, 0.001);
  const longestX = Math.max(size.x, 0.001);
  const scale = Math.min(targetLength / longestZ, maxWidth / longestX);

  model.scale.multiplyScalar(scale);

  let scaledBox = computeVisibleBounds(model, true);
  if (scaledBox.isEmpty()) {
    scaledBox = computeVisibleBounds(model, false);
  }
  if (scaledBox.isEmpty()) {
    scaledBox = new THREE.Box3().setFromObject(model);
  }
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);

  model.position.x -= scaledCenter.x;
  model.position.z -= scaledCenter.z;
  model.position.y -= scaledBox.min.y;

  model.updateMatrixWorld(true);
  model.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      const rawR = typeof m.userData.rawBoundRadius === 'number' ? m.userData.rawBoundRadius : 1.0;
      m.userData.boundRadius = rawR * scale;
      if (!isSoftwareGl) {
        m.castShadow = m.userData.boundRadius >= 0.22;
      }
    }
  });

  wrapper.add(model);
  batchCarStaticMeshes(wrapper, isSoftwareGl);
  return wrapper;
}

function toFloat32Attr(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const count = attr.count;
  const itemSize = attr.itemSize;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const base = i * itemSize;
    out[base] = attr.getX(i);
    if (itemSize > 1) out[base + 1] = attr.getY(i);
    if (itemSize > 2) out[base + 2] = attr.getZ(i);
    if (itemSize > 3) out[base + 3] = attr.getW(i);
  }
  return new THREE.BufferAttribute(out, itemSize, false);
}

function reverseNonIndexedWinding(geo: THREE.BufferGeometry): void {
  for (const attrName of Object.keys(geo.attributes)) {
    const attr = geo.attributes[attrName];
    if (!attr || !('array' in attr) || !(attr.array instanceof Float32Array)) continue;
    const itemSize = attr.itemSize;
    const arr = attr.array;
    const count = attr.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const i1 = (i + 1) * itemSize;
      const i2 = (i + 2) * itemSize;
      for (let k = 0; k < itemSize; k++) {
        const tmp = arr[i1 + k];
        arr[i1 + k] = arr[i2 + k];
        arr[i2 + k] = tmp;
      }
    }
    attr.needsUpdate = true;
  }
}

function normalizeCarGeometryForMerge(
  sourceGeo: THREE.BufferGeometry,
  worldMatrix: THREE.Matrix4,
  includeUv: boolean,
  includeUv1: boolean,
  includeColor: boolean,
): THREE.BufferGeometry | null {
  if (!sourceGeo.attributes?.position || sourceGeo.attributes.position.count === 0) return null;
  const geo = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  for (const attrName of Object.keys(geo.attributes)) {
    const attr = geo.attributes[attrName];
    if (
      attr &&
      (!(attr.array instanceof Float32Array) ||
        attr.normalized ||
        (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute)
    ) {
      geo.setAttribute(attrName, toFloat32Attr(attr));
    }
  }
  geo.applyMatrix4(worldMatrix);
  if (worldMatrix.determinant() < 0) {
    reverseNonIndexedWinding(geo);
  }
  const repairedRes = repairCarGeometryNormalsAndWinding(geo);
  const finalGeo = repairedRes.geometry;
  if (repairedRes.repaired) {
    geo.dispose();
  }
  const posCount = finalGeo.attributes.position.count;
  if (!finalGeo.attributes.normal) {
    finalGeo.computeVertexNormals();
  }
  if (includeUv && !finalGeo.attributes.uv) {
    finalGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  if (includeUv1 && !finalGeo.attributes.uv1) {
    finalGeo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  if (includeColor && !finalGeo.attributes.color) {
    const white = new Float32Array(posCount * 3);
    white.fill(1);
    finalGeo.setAttribute('color', new THREE.BufferAttribute(white, 3));
  }
  for (const attrName of Object.keys(finalGeo.attributes)) {
    const keep =
      attrName === 'position' ||
      attrName === 'normal' ||
      (includeUv && attrName === 'uv') ||
      (includeUv1 && attrName === 'uv1') ||
      (includeColor && attrName === 'color');
    if (!keep) {
      finalGeo.deleteAttribute(attrName);
    }
  }
  finalGeo.clearGroups();
  return finalGeo;
}

function batchCarStaticMeshes(wrapper: THREE.Group, isSoftwareGl: boolean): void {
  wrapper.updateMatrixWorld(true);
  const buckets = new Map<
    string,
    { material: THREE.Material; isSmall: boolean; meshes: THREE.Mesh[]; maxRadius: number }
  >();

  wrapper.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh || !obj.visible) return;
    const m = obj as THREE.Mesh;
    if (/wheel|tire|rim|tyre/i.test(m.name)) return;
    if (Array.isArray(m.material) || !m.material) return;
    if (m.geometry?.drawRange && m.geometry.drawRange.count !== Infinity) return;
    const radius = typeof m.userData.boundRadius === 'number' ? m.userData.boundRadius : 1.0;
    const isSmall = radius < 0.28;
    const key = `${m.material.uuid}:${isSmall ? 'S' : 'L'}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material: m.material, isSmall, meshes: [], maxRadius: radius };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(m);
    if (radius > bucket.maxRadius) bucket.maxRadius = radius;
  });

  for (const bucket of buckets.values()) {
    const mat = bucket.material as THREE.MeshPhysicalMaterial;
    if (bucket.meshes.length === 1) {
      const m = bucket.meshes[0];
      const diag = m.matrixWorld.determinant() < 0 ? null : analyzeMeshNormalsAndWinding(m.geometry);
      if (
        m.matrixWorld.determinant() < 0 ||
        diag?.needsFullNormalRepair ||
        diag?.needsWindingFlipOnly
      ) {
        const hasUv = Boolean(m.geometry?.attributes?.uv);
        const hasUv1 = Boolean(m.geometry?.attributes?.uv1);
        const hasColor = Boolean(mat.vertexColors);
        const baked = normalizeCarGeometryForMerge(m.geometry, m.matrixWorld, hasUv, hasUv1, hasColor);
        if (baked) {
          baked.computeBoundingBox();
          baked.computeBoundingSphere();
          const fixedMesh = new THREE.Mesh(baked, bucket.material);
          fixedMesh.name = m.name;
          fixedMesh.userData.boundRadius = m.userData.boundRadius;
          fixedMesh.castShadow = m.castShadow;
          fixedMesh.receiveShadow = m.receiveShadow;
          wrapper.add(fixedMesh);
          m.removeFromParent();
          m.geometry?.dispose();
        }
      }
      continue;
    }
    const includeUv = bucket.meshes.some((m) => Boolean(m.geometry.attributes.uv));
    const includeUv1 = bucket.meshes.some((m) => Boolean(m.geometry.attributes.uv1));
    const includeColor = Boolean(mat.vertexColors);
    const prepared: THREE.BufferGeometry[] = [];
    for (const m of bucket.meshes) {
      const g = normalizeCarGeometryForMerge(
        m.geometry,
        m.matrixWorld,
        includeUv,
        includeUv1,
        includeColor,
      );
      if (g) prepared.push(g);
    }
    if (prepared.length !== bucket.meshes.length) {
      for (const g of prepared) g.dispose();
      continue;
    }
    const merged = mergeGeometries(prepared, false);
    for (const g of prepared) g.dispose();
    if (!merged) continue;

    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    const mergedMesh = new THREE.Mesh(merged, bucket.material);
    mergedMesh.userData.boundRadius = bucket.isSmall ? 0.2 : Math.max(0.32, bucket.maxRadius);
    mergedMesh.castShadow = !isSoftwareGl && mergedMesh.userData.boundRadius >= 0.22;
    mergedMesh.receiveShadow = true;
    wrapper.add(mergedMesh);

    for (const oldMesh of bucket.meshes) {
      oldMesh.removeFromParent();
      oldMesh.geometry?.dispose();
    }
  }
}

export async function parseGlbAsset(
  slot: CustomAssetSlot,
  buffer: ArrayBuffer,
  isSoftwareGl = false,
): Promise<THREE.Group> {
  const loader = getSharedLoader();
  const gltf = await withParseTimeout(
    new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(buffer.slice(0), '', (res) => resolve(res), (err) => reject(err));
    }),
    20_000,
    `custom:${slot}`,
  );

  if (slot === 'car') {
    return normalizeModelGroup(gltf.scene, 4.6, 2.08, 0, isSoftwareGl);
  }
  return normalizeModelGroup(gltf.scene, 11.0, 11.0, 0, isSoftwareGl);
}

export function getCachedCarModelById(modelId?: string): THREE.Group | null {
  if (!modelId) return null;
  return modelProtoCache.get(modelId) ?? null;
}

export function preloadCarModelById(
  modelId: string,
  isSoftwareGl = false,
  onProgress?: (ratio: number) => void,
): Promise<THREE.Group | null> {
  const cached = modelProtoCache.get(modelId);
  if (cached) {
    onProgress?.(1);
    return Promise.resolve(cached);
  }

  if (onProgress) {
    let set = pendingProgressListeners.get(modelId);
    if (!set) {
      set = new Set();
      pendingProgressListeners.set(modelId, set);
    }
    set.add(onProgress);
  }

  const inFlight = pendingModelLoads.get(modelId);
  if (inFlight) return inFlight;

  const spec = getCarModelSpec(modelId);
  if (!spec) {
    onProgress?.(1);
    return Promise.resolve(null);
  }

  const notifyProgress = (ratio: number) => {
    const listeners = pendingProgressListeners.get(modelId);
    if (!listeners) return;
    for (const cb of listeners) cb(ratio);
  };

  const loader = getSharedLoader();
  const promise = (async (): Promise<THREE.Group | null> => {
    try {
      const buffer = await fetchModelBufferWithCache(spec.file, notifyProgress);
      const gltf = await withParseTimeout(
        new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          loader.parse(buffer, '', (res) => resolve(res), (err) => reject(err));
        }),
        20_000,
        spec.file,
      );
      const normalized = normalizeModelGroup(
        gltf.scene,
        4.6,
        2.08,
        spec.yawOffset ?? 0,
        isSoftwareGl,
      );
      modelProtoCache.set(modelId, normalized);
      notifyProgress(1);
      return normalized;
    } catch (err) {
      console.warn(`Failed to load car model ${spec.file}:`, err);
      notifyProgress(1);
      return null;
    } finally {
      pendingProgressListeners.delete(modelId);
      pendingModelLoads.delete(modelId);
    }
  })();

  pendingModelLoads.set(modelId, promise);
  return promise;
}

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'specularIntensityMap',
  'specularColorMap',
] as const;

export function warmUpModelTextures(proto: THREE.Object3D, renderer: THREE.WebGLRenderer): void {
  const maxAniso =
    typeof renderer.capabilities?.getMaxAnisotropy === 'function'
      ? Math.min(8, Math.max(1, renderer.capabilities.getMaxAnisotropy()))
      : 4;
  proto.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && obj.visible) {
      const m = obj as THREE.Mesh;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!mat) continue;
        const record = mat as unknown as Record<string, unknown>;
        for (const slot of TEXTURE_SLOTS) {
          const tex = record[slot] as THREE.Texture | undefined;
          if (tex && tex.isTexture && !tex.userData._gpuInited) {
            tex.userData._gpuInited = true;
            if ((tex.anisotropy ?? 1) < maxAniso) {
              tex.anisotropy = maxAniso;
              tex.needsUpdate = true;
            }
            renderer.initTexture(tex);
          }
        }
      }
    }
  });
}

async function fetchDiscoveredCatalogVehicles(): Promise<Array<{ id: string; glbUrl: string }>> {
  if (typeof fetch === 'undefined') return [];
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId =
    typeof window !== 'undefined' && controller
      ? window.setTimeout(() => controller.abort(), 1500)
      : null;
  try {
    const res = await fetch('/api/models/catalog', {
      credentials: 'same-origin',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: ProjectGlbCatalogItem[];
      models?: ProjectGlbCatalogItem[];
    };
    const items = Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.models)
        ? data.models
        : [];
    return items
      .filter((item) => item?.category === 'vehicles' && typeof item.glbUrl === 'string')
      .map((item) => ({ id: item.id, glbUrl: item.glbUrl }));
  } catch {
    return [];
  } finally {
    if (timeoutId !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
  }
}

export async function preloadStartupAssets(
  playerModelId: string | undefined,
  botFleetIds: readonly string[],
  isSoftwareGl: boolean,
  trackTheme: TrackTheme,
  onProgress: (info: StartupLoadProgress) => void,
  onModelReady?: (proto: THREE.Group) => void,
): Promise<string[]> {
  ensurePersistentStorage();
  const primaryId =
    playerModelId && getCarModelSpec(playerModelId) ? playerModelId : DEFAULT_MODEL_ID;
  const loadedIds: string[] = [];

  const discoveredVehicles = await fetchDiscoveredCatalogVehicles();
  const vehicleTargets = collectStartupVehicleTargets(primaryId, botFleetIds, discoveredVehicles);

  let envRatio = 0;
  let idbRatio = 0;
  const modelRatios = new Map<string, number>();
  let maxPct = 1;

  const emitPercent = (overridePct?: number) => {
    let modelsSum = 0;
    for (const target of vehicleTargets) {
      modelsSum += modelRatios.get(target.key) ?? 0;
    }
    const modelsRatio = vehicleTargets.length > 0 ? modelsSum / vehicleTargets.length : 1;
    const raw =
      overridePct ?? 1 + (envRatio * 0.14 + idbRatio * 0.04 + modelsRatio * 0.82) * 99;
    maxPct = Math.max(maxPct, Math.min(100, Math.round(raw)));
    onProgress({ percent: maxPct });
  };

  emitPercent(1);

  const loadAllCarModels = async () => {
    const concurrency = isSoftwareGl ? 2 : 4;
    let cursor = 0;

    const worker = async () => {
      while (cursor < vehicleTargets.length) {
        const target = vehicleTargets[cursor++];
        if (target.modelId) {
          const proto = await preloadCarModelById(target.modelId, isSoftwareGl, (ratio) => {
            modelRatios.set(target.key, ratio);
            emitPercent();
          });
          if (proto) {
            onModelReady?.(proto);
            loadedIds.push(target.modelId);
          }
        } else {
          try {
            await fetchModelBufferWithCache(target.file, (ratio) => {
              modelRatios.set(target.key, ratio);
              emitPercent();
            });
          } catch (err) {
            console.warn(`Failed to preload discovered car GLB ${target.file}:`, err);
          }
        }
        modelRatios.set(target.key, 1);
        emitPercent();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, vehicleTargets.length) }, () => worker()),
    );
  };

  await Promise.all([
    (async () => {
      let done = 0;
      await preloadEnvironmentAssets(trackTheme, () => {
        done += 1;
        envRatio = Math.min(1, done / getEnvironmentPreloadStepCount(trackTheme));
        emitPercent();
      });
      envRatio = 1;
      emitPercent();
    })(),
    (async () => {
      try {
        await withParseTimeout(hydrateCustomGlbAssets(), 10_000, 'custom-glb-cache');
        if (cachedCarProto) onModelReady?.(cachedCarProto);
      } catch {
        // Ignore slow/corrupt custom GLB hydration at startup
      }
      idbRatio = 1;
      emitPercent();
    })(),
    loadAllCarModels(),
  ]);

  emitPercent(100);
  return loadedIds;
}

function yieldForFrame(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    window.setTimeout(() => {
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(() => resolve(), { timeout: 350 });
      } else {
        resolve();
      }
    }, ms);
  });
}

export async function preloadRemainingFleetInBackground(
  alreadyLoadedIds: readonly string[],
  botFleetIds: readonly string[],
  isSoftwareGl: boolean,
  isDisposed: () => boolean,
  onModelReady?: (proto: THREE.Group, modelId: string) => void,
): Promise<void> {
  // Prioritize active race/title bot models first, then remaining Garage cars
  const orderedIds: string[] = [];
  for (const id of botFleetIds) {
    if (!alreadyLoadedIds.includes(id) && !orderedIds.includes(id)) orderedIds.push(id);
  }
  for (const spec of CAR_MODELS) {
    if (!alreadyLoadedIds.includes(spec.id) && !orderedIds.includes(spec.id)) {
      orderedIds.push(spec.id);
    }
  }

  let cursor = 0;
  while (cursor < orderedIds.length) {
    if (isDisposed()) return;
    const net = getNetworkProfile();

    // Pause background downloads during race or whenever recent frame time spiked above budget
    if (isBackgroundStreamingThrottled()) {
      await new Promise((r) => window.setTimeout(r, 320));
      continue;
    }

    const id = orderedIds[cursor++];
    const proto = await preloadCarModelById(id, isSoftwareGl);
    if (isDisposed()) return;
    if (proto) onModelReady?.(proto, id);

    if (isDisposed()) return;
    const delayMs = net.tier === 'slow' ? 500 : isSoftwareGl ? 220 : 240;
    await yieldForFrame(delayMs);
  }
}

export async function importCustomGlbFile(slot: CustomAssetSlot, file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const normalized = await parseGlbAsset(slot, buffer);

  if (slot === 'car') {
    cachedCarProto = normalized;
    cachedCarName = file.name;
  } else {
    cachedEnvProto = normalized;
    cachedEnvName = file.name;
  }

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({
        slot,
        fileName: file.name,
        buffer,
        updatedAt: Date.now(),
      } satisfies StoredAssetRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep in-memory even if IndexedDB is blocked
  }

  return file.name;
}

export async function removeCustomGlbAsset(slot: CustomAssetSlot): Promise<void> {
  if (slot === 'car') {
    cachedCarProto = null;
    cachedCarName = null;
  } else {
    cachedEnvProto = null;
    cachedEnvName = null;
  }

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(slot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function hydrateCustomGlbAssets(): Promise<{ carName: string | null; envName: string | null }> {
  try {
    const db = await openDb();
    const records = await new Promise<StoredAssetRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredAssetRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });

    for (const rec of records) {
      if (!rec?.buffer) continue;
      const normalized = await parseGlbAsset(rec.slot, rec.buffer);
      if (rec.slot === 'car') {
        cachedCarProto = normalized;
        cachedCarName = rec.fileName;
      } else if (rec.slot === 'env') {
        cachedEnvProto = normalized;
        cachedEnvName = rec.fileName;
      }
    }
  } catch {
    // ignore hydration errors
  }

  return { carName: cachedCarName, envName: cachedEnvName };
}

export function getCachedCustomCar(): { proto: THREE.Group | null; name: string | null } {
  return { proto: cachedCarProto, name: cachedCarName };
}

export function getCachedCustomEnv(): { proto: THREE.Group | null; name: string | null } {
  return { proto: cachedEnvProto, name: cachedEnvName };
}

export interface ImportedCustomGlbItem {
  key: string;
  slot: CustomAssetSlot;
  fileName: string;
  byteLength: number;
  updatedAt: number;
  thumbnailUrl: string | null;
}

const customThumbnailCache = new Map<string, string>();

function renderGlbThumbnailDataUrl(proto: THREE.Object3D, width = 220, height = 148): string | null {
  if (typeof document === 'undefined') return null;
  let renderer: THREE.WebGLRenderer | null = null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'low-power',
    });
    renderer.setSize(width, height, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    const hemi = new THREE.HemisphereLight(0xfff4e6, 0x1e293b, 1.45);
    const key = new THREE.DirectionalLight(0xffd6a5, 1.85);
    key.position.set(5, 7, 6);
    const rim = new THREE.DirectionalLight(0xff7a18, 0.9);
    rim.position.set(-5, 3, -4);
    scene.add(hemi, key, rim);

    const previewObj = proto.clone(true);
    scene.add(previewObj);
    previewObj.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(previewObj);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);

    const radius = Math.max(0.5, size.length() * 0.5);
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.05, Math.max(100, radius * 20));
    const dist = radius / Math.sin((36 * Math.PI) / 360);
    camera.position.set(center.x + dist * 0.72, center.y + dist * 0.42, center.z + dist * 0.78);
    camera.lookAt(center);

    renderer.render(scene, camera);
    const url = canvas.toDataURL('image/png');
    scene.remove(previewObj);
    return url;
  } catch {
    return null;
  } finally {
    if (renderer) {
      try {
        renderer.forceContextLoss();
      } catch {
        // ignore
      }
      renderer.dispose();
    }
  }
}

export async function listCustomGlbModels(): Promise<ImportedCustomGlbItem[]> {
  const items: ImportedCustomGlbItem[] = [];
  const seenKeys = new Set<string>();

  try {
    const db = await openDb();
    const records = await new Promise<Array<StoredAssetRecord & { key?: string }>>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as Array<StoredAssetRecord & { key?: string }>) ?? []);
      req.onerror = () => reject(req.error);
    });

    for (const rec of records) {
      if (!rec?.buffer) continue;
      const key = String(rec.slot ?? rec.key ?? rec.fileName);
      const slot: CustomAssetSlot = rec.slot === 'env' ? 'env' : 'car';
      seenKeys.add(key);

      let proto: THREE.Group | null =
        slot === 'car' && cachedCarName === rec.fileName && cachedCarProto
          ? cachedCarProto
          : slot === 'env' && cachedEnvName === rec.fileName && cachedEnvProto
            ? cachedEnvProto
            : null;

      if (!proto) {
        try {
          proto = await parseGlbAsset(slot, rec.buffer);
        } catch {
          proto = null;
        }
      }

      const cacheKey = `${key}:${rec.fileName}:${rec.updatedAt ?? 0}`;
      let thumbnailUrl = customThumbnailCache.get(cacheKey) ?? null;
      if (!thumbnailUrl && proto) {
        thumbnailUrl = renderGlbThumbnailDataUrl(proto);
        if (thumbnailUrl) {
          customThumbnailCache.set(cacheKey, thumbnailUrl);
        }
      }

      items.push({
        key,
        slot,
        fileName: rec.fileName || `${key}.glb`,
        byteLength: rec.buffer.byteLength,
        updatedAt: rec.updatedAt ?? 0,
        thumbnailUrl,
      });
    }
  } catch {
    // Fallback to in-memory cached assets if IndexedDB is unavailable
  }

  if (!seenKeys.has('car') && cachedCarProto && cachedCarName) {
    const cacheKey = `car:${cachedCarName}:mem`;
    let thumbnailUrl = customThumbnailCache.get(cacheKey) ?? null;
    if (!thumbnailUrl) {
      thumbnailUrl = renderGlbThumbnailDataUrl(cachedCarProto);
      if (thumbnailUrl) customThumbnailCache.set(cacheKey, thumbnailUrl);
    }
    items.push({
      key: 'car',
      slot: 'car',
      fileName: cachedCarName,
      byteLength: 0,
      updatedAt: 0,
      thumbnailUrl,
    });
  }

  if (!seenKeys.has('env') && cachedEnvProto && cachedEnvName) {
    const cacheKey = `env:${cachedEnvName}:mem`;
    let thumbnailUrl = customThumbnailCache.get(cacheKey) ?? null;
    if (!thumbnailUrl) {
      thumbnailUrl = renderGlbThumbnailDataUrl(cachedEnvProto);
      if (thumbnailUrl) customThumbnailCache.set(cacheKey, thumbnailUrl);
    }
    items.push({
      key: 'env',
      slot: 'env',
      fileName: cachedEnvName,
      byteLength: 0,
      updatedAt: 0,
      thumbnailUrl,
    });
  }

  return items;
}

export async function deleteCustomGlbModel(key: string): Promise<void> {
  if (key === 'car' || key === 'env') {
    await removeCustomGlbAsset(key);
  } else {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  }

  for (const cacheKey of Array.from(customThumbnailCache.keys())) {
    if (cacheKey.startsWith(`${key}:`)) {
      customThumbnailCache.delete(cacheKey);
    }
  }
}
