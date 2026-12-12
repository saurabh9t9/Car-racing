import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export const DRACO_DECODER_PATH = '/draco/';
export const BASIS_TRANSCODER_PATH = '/basis/';

let sharedDracoLoader: DRACOLoader | null = null;
let sharedKtx2Loader: KTX2Loader | null = null;
let sharedKtx2Detected = false;
const activeGltfLoaders = new Set<GLTFLoader>();

function getSharedDracoLoader(): DRACOLoader {
  if (!sharedDracoLoader) {
    sharedDracoLoader = new DRACOLoader();
    sharedDracoLoader.setDecoderPath(DRACO_DECODER_PATH);
  }
  return sharedDracoLoader;
}

/**
 * Returns whether shared WebGL KTX2/Basis support has already been detected.
 */
export function isSharedKtx2Detected(): boolean {
  return sharedKtx2Detected;
}

/**
 * Initializes WebGL KTX2/Basis transcoder support once and attaches the shared
 * KTX2Loader to all registered GLTFLoader instances across the app.
 */
export function initSharedKtx2Support(renderer: THREE.WebGLRenderer | null | undefined): void {
  if (sharedKtx2Detected || !renderer) return;
  try {
    if (!sharedKtx2Loader) {
      sharedKtx2Loader = new KTX2Loader();
      sharedKtx2Loader.setTranscoderPath(BASIS_TRANSCODER_PATH);
    }
    sharedKtx2Loader.detectSupport(renderer);
    sharedKtx2Detected = true;
    for (const loader of activeGltfLoaders) {
      loader.setKTX2Loader(sharedKtx2Loader);
    }
  } catch {
    // Ignore if KTX2 feature detection fails on software/fallback contexts
  }
}

/**
 * Creates a GLTFLoader configured with the app-wide shared Meshopt, DRACO, and KTX2
 * decoders so WebAssembly worker pools are never duplicated across subsystems.
 */
export function createConfiguredGltfLoader(options?: { resourcePath?: string }): GLTFLoader {
  const loader = new GLTFLoader();
  if (options?.resourcePath) {
    loader.setResourcePath(options.resourcePath);
  }
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.setDRACOLoader(getSharedDracoLoader());
  if (sharedKtx2Loader && sharedKtx2Detected) {
    loader.setKTX2Loader(sharedKtx2Loader);
  }
  activeGltfLoaders.add(loader);
  return loader;
}

/**
 * Wraps an async operation with a deterministic timeout, cleaning up the timer
 * in both browser and Node environments.
 */
export function withPromiseTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => reject(new Error(`Timed out after ${ms}ms ${label}`)), ms)
        : setTimeout(() => reject(new Error(`Timed out after ${ms}ms ${label}`)), ms);
    const clear = () => {
      if (typeof window !== 'undefined') window.clearTimeout(timer);
      else clearTimeout(timer);
    };
    promise.then(
      (val) => {
        clear();
        resolve(val);
      },
      (err) => {
        clear();
        reject(err);
      },
    );
  });
}

/**
 * Unpacks any normalized, quantized, or interleaved BufferAttribute into a
 * canonical non-normalized Float32 BufferAttribute safe for mergeGeometries.
 */
export function toFloat32Attribute(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
): THREE.BufferAttribute {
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

export interface DisposeObjectOptions {
  /** Dispose standard PBR texture maps attached to disposed materials (default: false). */
  disposeTextures?: boolean;
  /** Include InstancedMesh and Points nodes in addition to standard Mesh nodes (default: false). */
  includePoints?: boolean;
  /** Optional predicate to skip an entire node (geometry + materials). */
  shouldSkipObject?: (obj: THREE.Object3D) => boolean;
  /** Optional predicate to skip disposing a geometry (e.g. shared cached prototype geometry). */
  shouldSkipGeometry?: (obj: THREE.Object3D, geometry: THREE.BufferGeometry) => boolean;
  /** Optional predicate to skip disposing a material (e.g. shared cached material). */
  shouldSkipMaterial?: (material: THREE.Material) => boolean;
}

const STANDARD_TEXTURE_SLOTS = [
  'map',
  'alphaMap',
  'emissiveMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
] as const;

/**
 * Safely traverses a Three.js Object3D subtree and disposes deduplicated geometries,
 * materials, and optionally attached textures while honoring shared-asset guards.
 */
export function disposeObject3D(root: THREE.Object3D, options: DisposeObjectOptions = {}): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  const disposedTextures = options.disposeTextures ? new Set<THREE.Texture>() : null;

  root.traverse((obj) => {
    const isMeshLike =
      (obj as THREE.Mesh).isMesh ||
      (obj as THREE.InstancedMesh).isInstancedMesh ||
      (options.includePoints && (obj as THREE.Points).isPoints);
    if (!isMeshLike) return;
    if (options.shouldSkipObject?.(obj)) return;

    const renderable = obj as THREE.Mesh;
    const geo = renderable.geometry;
    if (geo && !disposedGeos.has(geo) && !options.shouldSkipGeometry?.(obj, geo)) {
      disposedGeos.add(geo);
      geo.dispose();
    }

    const mats = Array.isArray(renderable.material)
      ? renderable.material
      : renderable.material
        ? [renderable.material]
        : [];
    for (const mat of mats) {
      if (!mat || disposedMats.has(mat) || options.shouldSkipMaterial?.(mat)) continue;
      disposedMats.add(mat);
      if (disposedTextures) {
        const record = mat as unknown as Record<string, unknown>;
        for (const slot of STANDARD_TEXTURE_SLOTS) {
          const tex = record[slot] as THREE.Texture | null | undefined;
          if (tex && typeof tex.dispose === 'function' && !disposedTextures.has(tex)) {
            disposedTextures.add(tex);
            tex.dispose();
          }
        }
      }
      mat.dispose();
    }
  });
}
