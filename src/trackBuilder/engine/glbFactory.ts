import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { GLBAssetCatalogItem } from '../types/track';
import { extractLocalColliders } from './physicsColliders';
import type { ProjectGlbCatalogItem } from '../../shared/types';
import { getEnvModelOrientationFix } from '../../shared/envTransforms';
import {
  fetchModelBufferWithSource,
  getResourceBasePathForEnvModels,
  setModelCdnBaseUrl,
} from '../../game/assetCache';

/**
 * Helper to center a group on X/Z and place its lowest bounding-box point cleanly at y = 0.
 */
function normalizeGroupPivot(group: THREE.Group): void {
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return;
  const center = new THREE.Vector3();
  box.getCenter(center);
  const offsetX = -center.x;
  const offsetZ = -center.z;
  const offsetY = -box.min.y;
  group.children.forEach((child) => {
    child.position.x += offsetX;
    child.position.y += offsetY;
    child.position.z += offsetZ;
  });
  group.updateMatrixWorld(true);
}

const CUSTOM_STUDIO_GLB_DB = 'turbo_drifter_studio_custom_glbs_v1';
const CUSTOM_STUDIO_GLB_STORE = 'models';
const STUDIO_THUMB_DB = 'turbo_drifter_studio_thumbs_v1';
const STUDIO_THUMB_STORE = 'thumbs';

interface StoredCustomStudioGlb {
  id: string;
  name: string;
  fileName: string;
  glbBuffer: ArrayBuffer;
  thumbnailUrl: string;
  defaultScale: number;
  footprintRadius: number;
  createdAt: number;
}

function openStudioDb(name: string, storeName: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function listStoredCustomGlbs(): Promise<StoredCustomStudioGlb[]> {
  const db = await openStudioDb(CUSTOM_STUDIO_GLB_DB, CUSTOM_STUDIO_GLB_STORE);
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_STUDIO_GLB_STORE, 'readonly');
      const req = tx.objectStore(CUSTOM_STUDIO_GLB_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredCustomStudioGlb[]) : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    } finally {
      db.close();
    }
  });
}

async function saveStoredCustomGlb(entry: StoredCustomStudioGlb): Promise<void> {
  const db = await openStudioDb(CUSTOM_STUDIO_GLB_DB, CUSTOM_STUDIO_GLB_STORE);
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(CUSTOM_STUDIO_GLB_STORE, 'readwrite');
        tx.objectStore(CUSTOM_STUDIO_GLB_STORE).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          const err = tx.error;
          if (err?.name === 'QuotaExceededError') {
            reject(new Error('Browser storage quota exceeded. Remove older custom models to free space.'));
          } else {
            resolve();
          }
        };
      } catch (err) {
        if ((err as { name?: string })?.name === 'QuotaExceededError') {
          reject(new Error('Browser storage quota exceeded. Remove older custom models to free space.'));
        } else {
          resolve();
        }
      }
    });
  } finally {
    db.close();
  }
}

async function deleteStoredCustomGlb(id: string): Promise<void> {
  const db = await openStudioDb(CUSTOM_STUDIO_GLB_DB, CUSTOM_STUDIO_GLB_STORE);
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_STUDIO_GLB_STORE, 'readwrite');
      tx.objectStore(CUSTOM_STUDIO_GLB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

async function getCachedThumb(id: string): Promise<string | null> {
  const db = await openStudioDb(STUDIO_THUMB_DB, STUDIO_THUMB_STORE);
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STUDIO_THUMB_STORE, 'readonly');
      const req = tx.objectStore(STUDIO_THUMB_STORE).get(id);
      req.onsuccess = () => {
        const res = req.result as { id: string; url?: string } | undefined;
        resolve(res?.url ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}

async function putCachedThumb(id: string, url: string): Promise<void> {
  const db = await openStudioDb(STUDIO_THUMB_DB, STUDIO_THUMB_STORE);
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STUDIO_THUMB_STORE, 'readwrite');
      tx.objectStore(STUDIO_THUMB_STORE).put({ id, url });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

function normalizeParsedAssetScale(group: THREE.Group, category: GLBAssetCatalogItem['category']): void {
  normalizeGroupPivot(group);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return;
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);

  if (category === 'vehicles') {
    const scaleFactor = 4.6 / maxDim;
    group.scale.multiplyScalar(scaleFactor);
    normalizeGroupPivot(group);
    return;
  }

  // Keep project environment props at usable circuit scale if authored in cm/mm or huge scenes
  if (maxDim > 38) {
    const targetMax = category === 'structures' ? 18 : 10;
    group.scale.multiplyScalar(targetMax / maxDim);
    normalizeGroupPivot(group);
  } else if (maxDim < 0.75) {
    group.scale.multiplyScalar(2.4 / maxDim);
    normalizeGroupPivot(group);
  }
}

export class GLBAssetFactory {
  private exporter = new GLTFExporter();
  private loader = new GLTFLoader();
  private dracoLoader = new DRACOLoader();
  private ktx2Loader = new KTX2Loader();
  private ktx2Detected = false;
  private catalog: GLBAssetCatalogItem[] = [];
  private templateCache = new Map<string, THREE.Group>();
  private inFlightLoads = new Map<string, Promise<THREE.Group | null>>();
  private thumbQueue: Promise<void> = Promise.resolve();
  private thumbCtx: {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    pmremTex: THREE.Texture | null;
  } | null = null;
  private releaseEpoch = 0;
  private initialized = false;
  private initPromise: Promise<GLBAssetCatalogItem[]> | null = null;

  constructor() {
    this.dracoLoader.setDecoderPath('/draco/');
    this.loader.setDRACOLoader(this.dracoLoader);
    this.loader.setMeshoptDecoder(MeshoptDecoder);
    this.ktx2Loader.setTranscoderPath('/basis/');
  }

  private ensureKtx2Support(renderer: THREE.WebGLRenderer | null) {
    if (this.ktx2Detected || !renderer) return;
    try {
      this.ktx2Loader.detectSupport(renderer);
      this.loader.setKTX2Loader(this.ktx2Loader);
      this.ktx2Detected = true;
    } catch {
      // Ignore if KTX2 feature detection fails on software/fallback contexts
    }
  }

  private getSharedThumbContext(): {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    pmremTex: THREE.Texture | null;
  } | null {
    if (this.thumbCtx) return this.thumbCtx;
    try {
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
      renderer.setSize(160, 120);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      this.ensureKtx2Support(renderer);

      const scene = new THREE.Scene();
      let pmremTex: THREE.Texture | null = null;
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        pmremTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environment = pmremTex;
        pmrem.dispose();
      } catch {
        pmremTex = null;
      }

      const key = new THREE.DirectionalLight(0xfff5e4, 2.0);
      key.position.set(8, 12, 10);
      const hemi = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.85);
      scene.add(key, hemi);

      const camera = new THREE.PerspectiveCamera(36, 160 / 120, 0.1, 200);
      this.thumbCtx = { renderer, scene, camera, pmremTex };
      return this.thumbCtx;
    } catch {
      return null;
    }
  }

  private disposeSharedThumbContext(): void {
    const ctx = this.thumbCtx;
    if (!ctx) return;
    this.thumbCtx = null;
    try {
      ctx.scene.environment = null;
      ctx.pmremTex?.dispose();
      ctx.renderer.forceContextLoss();
      ctx.renderer.dispose();
    } catch {
      // ignore disposal failures
    }
  }

  async initialize(): Promise<GLBAssetCatalogItem[]> {
    if (this.initialized) {
      await this.refreshProjectCatalog(false);
      return this.catalog;
    }
    if (this.initPromise) return this.initPromise;

    const epoch = this.releaseEpoch;
    this.initPromise = (async () => {
      const customItems = await this.loadPersistedCustomItems();
      const projectItems = await this.fetchProjectCatalogItems();
      if (this.releaseEpoch !== epoch) {
        for (const item of customItems) {
          if (item.glbUrl.startsWith('blob:')) URL.revokeObjectURL(item.glbUrl);
        }
        return this.catalog;
      }
      this.catalog = [...customItems, ...projectItems];
      this.initialized = true;
      return this.catalog;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  private async loadPersistedCustomItems(): Promise<GLBAssetCatalogItem[]> {
    const stored = await listStoredCustomGlbs();
    const out: GLBAssetCatalogItem[] = [];
    for (const entry of stored.sort((a, b) => b.createdAt - a.createdAt)) {
      const blob = new Blob([entry.glbBuffer], { type: 'model/gltf-binary' });
      const glbUrl = URL.createObjectURL(blob);
      out.push({
        id: entry.id,
        name: entry.name,
        category: 'custom',
        description: 'Device-local compressed custom 3D model',
        fileName: entry.fileName,
        glbBuffer: entry.glbBuffer,
        glbUrl,
        thumbnailUrl: entry.thumbnailUrl,
        defaultScale: entry.defaultScale,
        footprintRadius: entry.footprintRadius,
        source: 'custom',
        compressed: true,
        sourceBytes: entry.glbBuffer.byteLength,
        optimizedBytes: entry.glbBuffer.byteLength,
        isCustom: true,
      });
    }
    return out;
  }

  private async fetchProjectCatalogItems(forceRefresh = false): Promise<GLBAssetCatalogItem[]> {
    try {
      const url = forceRefresh ? '/api/models/catalog?refresh=1' : '/api/models/catalog';
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = (await res.json()) as { models?: ProjectGlbCatalogItem[]; cdnBaseUrl?: string };
      if (data.cdnBaseUrl) {
        setModelCdnBaseUrl(data.cdnBaseUrl);
      }
      if (!Array.isArray(data.models)) return [];

      const items: GLBAssetCatalogItem[] = [];
      for (const m of data.models) {
        const cachedThumb = await getCachedThumb(m.id);
        items.push({
          id: m.id,
          name: m.name,
          category: m.category,
          description: m.description,
          fileName: m.fileName,
          glbUrl: m.glbUrl,
          optimizedUrl: m.optimizedUrl,
          cdnUrl: m.cdnUrl,
          thumbnailUrl: cachedThumb || '',
          defaultScale: m.defaultScale,
          footprintRadius: m.footprintRadius,
          source: 'project',
          compressed: m.compressed,
          sourceBytes: m.sourceBytes,
          optimizedBytes: m.optimizedBytes,
        });
      }
      return items;
    } catch {
      return [];
    }
  }

  async refreshProjectCatalog(forceRefresh = false): Promise<GLBAssetCatalogItem[]> {
    if (!this.initialized) return this.initialize();
    const freshProjectItems = await this.fetchProjectCatalogItems(forceRefresh);
    if (freshProjectItems.length === 0) return this.catalog;

    const existingThumbs = new Map<string, string>();
    for (const item of this.catalog) {
      if (item.thumbnailUrl) existingThumbs.set(item.id, item.thumbnailUrl);
    }
    const mergedProject = freshProjectItems.map((item) => ({
      ...item,
      thumbnailUrl: item.thumbnailUrl || existingThumbs.get(item.id) || '',
    }));

    const nonProject = this.catalog.filter((item) => item.source !== 'project');
    this.catalog = [...nonProject, ...mergedProject];
    return this.catalog;
  }

  getCatalog(): GLBAssetCatalogItem[] {
    return this.catalog;
  }

  getAssetMeta(assetId: string): GLBAssetCatalogItem | undefined {
    return this.catalog.find((c) => c.id === assetId);
  }

  async deleteCustomAsset(assetId: string): Promise<void> {
    await deleteStoredCustomGlb(assetId);
    this.templateCache.delete(assetId);
    this.catalog = this.catalog.filter((c) => c.id !== assetId);
  }

  /**
   * Downloads and caches all Track Studio GLB models when opening Studio,
   * pulling already-downloaded vehicles/map props from browser cache at ~0ms.
   */
  async preloadStudioCatalog(
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<GLBAssetCatalogItem[]> {
    const epoch = this.releaseEpoch;
    const items = await this.initialize();
    if (this.releaseEpoch !== epoch) return items;

    const projectItems = items.filter((item) => item.source === 'project');
    const total = projectItems.length;
    if (total === 0) {
      onProgress?.(1, 1);
      return items;
    }

    let loaded = 0;
    onProgress?.(0, total);
    let cursor = 0;
    const worker = async () => {
      while (cursor < projectItems.length) {
        if (this.releaseEpoch !== epoch) return;
        const item = projectItems[cursor++];
        try {
          await this.loadTemplateForAsset(item);
        } catch {
          // Ignore individual asset failure; item still renders fallback error cleanly if selected
        } finally {
          loaded += 1;
          if (this.releaseEpoch === epoch) {
            onProgress?.(loaded, total);
          }
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(4, total) }, () => worker()));
    return this.catalog;
  }

  /**
   * Releases Track Studio GPU memory (parsed Three.js meshes/textures, offscreen WebGL context,
   * and blob: URLs) on exit while keeping binary GLB files cached in IndexedDB & CacheStorage.
   */
  releaseStudioMemory(): void {
    this.releaseEpoch += 1;

    for (const group of this.templateCache.values()) {
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (!mat) continue;
          const std = mat as THREE.MeshStandardMaterial;
          for (const tex of [
            std.map,
            std.alphaMap,
            std.emissiveMap,
            std.normalMap,
            std.roughnessMap,
            std.metalnessMap,
            std.aoMap,
          ]) {
            tex?.dispose();
          }
          mat.dispose();
        }
      });
    }
    this.templateCache.clear();
    this.inFlightLoads.clear();

    for (const item of this.catalog) {
      if (item.glbUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(item.glbUrl);
        } catch {
          // ignore
        }
      }
    }
    this.catalog = [];
    this.initialized = false;
    this.initPromise = null;
    this.disposeSharedThumbContext();
  }

  private async loadTemplateForAsset(meta: GLBAssetCatalogItem): Promise<THREE.Group | null> {
    const cached = this.templateCache.get(meta.id);
    if (cached) return cached;

    const existingPromise = this.inFlightLoads.get(meta.id);
    if (existingPromise) return existingPromise;

    const epoch = this.releaseEpoch;
    const loadPromise = (async () => {
      try {
        let buffer = meta.glbBuffer;
        let resourcePath = '';
        if (!buffer) {
          const sourceUrl = meta.glbUrl || meta.optimizedUrl || '';
          if (!sourceUrl) return null;
          const fetched = await fetchModelBufferWithSource(sourceUrl, {
            explicitCdnUrl: meta.cdnUrl,
            validateGlb: false,
          });
          buffer = fetched.buffer;
          if (fetched.relativePath.startsWith('env/')) {
            resourcePath = getResourceBasePathForEnvModels(fetched.fromCdn);
          }
        }
        if (!buffer || buffer.byteLength === 0 || this.releaseEpoch !== epoch) return null;

        const parsed = await this.parseGLBBuffer(buffer, resourcePath);
        if (this.releaseEpoch !== epoch) return null;
        if (meta.source === 'project') {
          const fix = getEnvModelOrientationFix(meta.id || meta.glbUrl || '');
          if (fix && (fix.rotX !== 0 || fix.rotY !== 0 || fix.rotZ !== 0)) {
            const pivot = new THREE.Group();
            const children = [...parsed.children];
            for (const ch of children) pivot.add(ch);
            pivot.rotation.order = 'YXZ';
            pivot.rotation.set(fix.rotX, fix.rotY, fix.rotZ);
            parsed.add(pivot);
          }
          normalizeParsedAssetScale(parsed, meta.category);
          if (fix && fix.groundSinkRatio > 0) {
            const sinkBox = new THREE.Box3().setFromObject(parsed);
            const sinkSize = new THREE.Vector3();
            sinkBox.getSize(sinkSize);
            const drop = sinkSize.y * fix.groundSinkRatio;
            parsed.children.forEach((child) => {
              child.position.y -= drop;
            });
            parsed.updateMatrixWorld(true);
          }
        }
        extractLocalColliders(meta.id, parsed);
        this.templateCache.set(meta.id, parsed);
        return parsed;
      } catch {
        return null;
      } finally {
        this.inFlightLoads.delete(meta.id);
      }
    })();

    this.inFlightLoads.set(meta.id, loadPromise);
    return loadPromise;
  }

  /**
   * Lazily renders & caches a crisp 3D thumbnail for project GLBs on demand.
   */
  requestAssetThumbnail(assetId: string): Promise<string | null> {
    const meta = this.getAssetMeta(assetId);
    if (!meta) return Promise.resolve(null);
    if (meta.thumbnailUrl) return Promise.resolve(meta.thumbnailUrl);

    const task = this.thumbQueue.then(async () => {
      const current = this.getAssetMeta(assetId);
      if (!current) return null;
      if (current.thumbnailUrl) return current.thumbnailUrl;

      const stored = await getCachedThumb(assetId);
      if (stored) {
        current.thumbnailUrl = stored;
        return stored;
      }

      const template = await this.loadTemplateForAsset(current);
      if (!template) return null;

      const thumbCtx = this.getSharedThumbContext();
      if (!thumbCtx) return null;
      try {
        const dataUrl = this.renderModelThumbnail(
          template,
          thumbCtx.renderer,
          thumbCtx.scene,
          thumbCtx.camera,
        );
        current.thumbnailUrl = dataUrl;
        void putCachedThumb(assetId, dataUrl);
        return dataUrl;
      } catch {
        return null;
      }
    });

    this.thumbQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  /**
   * Returns a fresh clone of the GLB-parsed THREE.Group for scene placement.
   */
  async instantiateAsset(assetId: string): Promise<THREE.Group | null> {
    let meta = this.getAssetMeta(assetId);
    if (!meta && !this.initialized) {
      await this.initialize();
      meta = this.getAssetMeta(assetId);
    }

    const template =
      this.templateCache.get(assetId) ?? (meta ? await this.loadTemplateForAsset(meta) : null);
    if (!template) return null;

    const clone = template.clone(true);
    clone.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
    });
    return clone;
  }

  /**
   * Imports a user-supplied 3D model (.glb, .gltf, .obj, .stl, .fbx) from disk,
   * compresses/normalizes it to binary .glb, and persists it locally on this device.
   */
  async importCustomGLB(file: File): Promise<GLBAssetCatalogItem> {
    const MAX_CUSTOM_GLB_BYTES = 25 * 1024 * 1024;
    const MAX_CUSTOM_MESHES = 400;
    const MAX_CUSTOM_VERTICES = 500_000;

    if (file.size > MAX_CUSTOM_GLB_BYTES) {
      throw new Error(`"${file.name}" exceeds the 25 MB custom 3D model limit.`);
    }
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error(`"${file.name}" is empty`);
    }
    if (buffer.byteLength > MAX_CUSTOM_GLB_BYTES) {
      throw new Error(`"${file.name}" exceeds the 25 MB custom 3D model limit.`);
    }

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const headerBytes = new Uint8Array(buffer, 0, Math.min(32, buffer.byteLength));
    const headerText = new TextDecoder().decode(headerBytes).trimStart();
    const isGlbMagic =
      buffer.byteLength >= 4 &&
      headerBytes[0] === 0x67 &&
      headerBytes[1] === 0x6c &&
      headerBytes[2] === 0x54 &&
      headerBytes[3] === 0x46;

    if (!this.ktx2Detected) {
      let probeRenderer: THREE.WebGLRenderer | null = null;
      try {
        probeRenderer = new THREE.WebGLRenderer({ alpha: true });
        this.ensureKtx2Support(probeRenderer);
      } catch {
        // Ignore
      } finally {
        probeRenderer?.forceContextLoss();
        probeRenderer?.dispose();
      }
    }

    let parsed: THREE.Group;

    if (ext === 'obj' && !isGlbMagic) {
      const text = new TextDecoder().decode(buffer);
      parsed = new OBJLoader().parse(text);
    } else if (ext === 'stl' && !isGlbMagic) {
      const geo = new STLLoader().parse(buffer);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.65, metalness: 0.15 }),
      );
      parsed = new THREE.Group();
      parsed.add(mesh);
    } else if (ext === 'fbx' && !isGlbMagic) {
      parsed = new FBXLoader().parse(buffer, '');
    } else {
      if (!isGlbMagic && headerText.startsWith('{')) {
        try {
          const json = JSON.parse(new TextDecoder().decode(buffer)) as {
            buffers?: Array<{ uri?: string }>;
          };
          const hasExternalBin = json.buffers?.some(
            (b) => b.uri && !b.uri.startsWith('data:') && !b.uri.startsWith('blob:'),
          );
          if (hasExternalBin) {
            throw new Error(
              `"${file.name}" needs external .bin files — export as self-contained .glb`,
            );
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('external .bin')) {
            throw err;
          }
        }
      }
      parsed = await this.parseGLBBuffer(buffer);
    }

    let meshCount = 0;
    let totalVertices = 0;
    parsed.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshCount++;
        const mesh = obj as THREE.Mesh;
        totalVertices += mesh.geometry?.getAttribute('position')?.count ?? 0;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (mesh.geometry && !mesh.geometry.getAttribute('normal')) {
          mesh.geometry.computeVertexNormals();
        }
        if (!mesh.material) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xcbd5e1,
            roughness: 0.65,
            metalness: 0.1,
          });
        }
      }
    });
    if (meshCount === 0) {
      throw new Error(`No 3D meshes found in "${file.name}"`);
    }
    if (meshCount > MAX_CUSTOM_MESHES || totalVertices > MAX_CUSTOM_VERTICES) {
      throw new Error(
        `"${file.name}" is too complex (${meshCount} meshes, ${totalVertices.toLocaleString()} vertices). Max is ${MAX_CUSTOM_MESHES} meshes / ${MAX_CUSTOM_VERTICES.toLocaleString()} vertices.`,
      );
    }

    normalizeGroupPivot(parsed);

    // Compact/normalize to binary .glb when converting from OBJ/STL/FBX/JSON glTF or if exported GLB is smaller
    let compactBuffer = buffer;
    try {
      const exported = await this.exportGroupToGLB(parsed);
      if (!isGlbMagic || exported.byteLength < buffer.byteLength) {
        compactBuffer = exported;
      }
    } catch {
      // Keep original binary buffer if exporter fails on an exotic extension
    }

    const box = new THREE.Box3().setFromObject(parsed);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    let defaultScale = 1;
    if (maxDim > 22 || maxDim < 0.8) {
      defaultScale = Number((4.5 / maxDim).toFixed(3));
    }

    const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    extractLocalColliders(id, parsed);
    this.templateCache.set(id, parsed);

    const blob = new Blob([compactBuffer], { type: 'model/gltf-binary' });
    const glbUrl = URL.createObjectURL(blob);

    let thumbnailUrl = '';
    const thumbCtx = this.getSharedThumbContext();
    if (thumbCtx) {
      try {
        thumbnailUrl = this.renderModelThumbnail(
          parsed,
          thumbCtx.renderer,
          thumbCtx.scene,
          thumbCtx.camera,
        );
      } catch {
        thumbnailUrl = '';
      }
    }

    const cleanName =
      file.name.replace(/\.(glb|gltf|obj|stl|fbx)$/i, '').slice(0, 24) || 'Custom Model';
    const footprintRadius = Math.max(1.5, (maxDim * defaultScale) / 2);

    await saveStoredCustomGlb({
      id,
      name: cleanName,
      fileName: file.name,
      glbBuffer: compactBuffer,
      thumbnailUrl,
      defaultScale,
      footprintRadius,
      createdAt: Date.now(),
    });

    const item: GLBAssetCatalogItem = {
      id,
      name: cleanName,
      category: 'custom',
      description: 'Device-local compressed custom 3D model',
      fileName: file.name,
      glbBuffer: compactBuffer,
      glbUrl,
      thumbnailUrl,
      defaultScale,
      footprintRadius,
      source: 'custom',
      compressed: true,
      sourceBytes: buffer.byteLength,
      optimizedBytes: compactBuffer.byteLength,
      isCustom: true,
    };

    this.catalog = [item, ...this.catalog];
    return item;
  }

  /**
   * Exports any Three.js Object3D or full scene into a downloadable binary .glb file.
   */
  exportGroupToGLB(target: THREE.Object3D): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      this.exporter.parse(
        target,
        (result) => {
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else {
            const json = JSON.stringify(result);
            resolve(new TextEncoder().encode(json).buffer);
          }
        },
        (err) => reject(err),
        { binary: true },
      );
    });
  }

  private parseGLBBuffer(buffer: ArrayBuffer, resourcePath = ''): Promise<THREE.Group> {
    return new Promise((resolve, reject) => {
      try {
        this.loader.parse(
          buffer,
          resourcePath,
          (gltf) => {
            const sceneRoot = gltf.scene ?? gltf.scenes?.[0];
            if (!sceneRoot) {
              reject(new Error('No 3D scene found inside GLB/GLTF'));
              return;
            }
            const root = new THREE.Group();
            root.add(sceneRoot);
            root.traverse((obj) => {
              if ((obj as THREE.Mesh).isMesh) {
                const mesh = obj as THREE.Mesh;
                mesh.castShadow = true;
                mesh.receiveShadow = true;
              }
            });
            normalizeGroupPivot(root);
            resolve(root);
          },
          (error) => reject(error),
        );
      } catch (err) {
        reject(err);
      }
    });
  }

  private renderModelThumbnail(
    model: THREE.Group,
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): string {
    const clone = model.clone(true);
    scene.add(clone);

    const box = new THREE.Box3().setFromObject(clone);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const dist = maxDim * 1.65;

    camera.position.set(center.x + dist * 0.72, center.y + dist * 0.52, center.z + dist * 0.82);
    camera.lookAt(center);
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    scene.remove(clone);
    return dataUrl;
  }
}

export const glbFactory = new GLBAssetFactory();

