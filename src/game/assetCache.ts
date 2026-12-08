import { isValidGlbBuffer } from '../shared/glbValidation';
import {
  encodeModelUrlSegments,
  GAME_MODELS_BUCKET,
  getCandidateModelUrls,
  getSupabaseStoragePublicBaseUrl,
  normalizeModelRelativePath,
} from '../shared/modelUrls';
import { recordGlbDownload, recordGlbLoaded } from './performanceStats';

const ASSET_CACHE_DB_NAME = 'turbo-drifter-asset-cache-v8';
const ASSET_CACHE_DB_VERSION = 1;
const ASSET_CACHE_STORE = 'models';
const MODEL_CACHE_NAME = 'turbo-drifter-models-v8';

const LEGACY_CACHE_NAMES = [
  'turbo-drifter-models-v1',
  'turbo-drifter-models-v2',
  'turbo-drifter-models-v3',
  'turbo-drifter-models-v4',
  'turbo-drifter-models-v5',
  'turbo-drifter-models-v6',
  'turbo-drifter-models-v7',
];

export interface CachedModelResult {
  buffer: ArrayBuffer;
  relativePath: string;
  fromCdn: boolean;
}

const envSupabaseUrl =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_SUPABASE_URL || '';

let configuredCdnBaseUrl = getSupabaseStoragePublicBaseUrl(envSupabaseUrl, GAME_MODELS_BUCKET);
let cdnConfigFetchPromise: Promise<string> | null = null;
let legacyCachesPurged = false;
let persistentStorageRequested = false;
let openAssetDbPromise: Promise<IDBDatabase> | null = null;
let measuredNetworkMbps: number | null = null;

const inFlightFetches = new Map<string, Promise<CachedModelResult>>();
const inFlightProgressListeners = new Map<string, Set<(ratio: number) => void>>();

export function getMeasuredNetworkMbps(): number | null {
  return measuredNetworkMbps;
}

export function setModelCdnBaseUrl(url: string | undefined | null): void {
  const clean = (url ?? '').trim().replace(/\/+$/, '');
  if (clean && /^https?:\/\//i.test(clean)) {
    configuredCdnBaseUrl = clean;
  }
}

export function getModelCdnBaseUrl(): string {
  return configuredCdnBaseUrl;
}

export async function ensureModelCdnConfig(): Promise<string> {
  if (configuredCdnBaseUrl) return configuredCdnBaseUrl;
  if (cdnConfigFetchPromise) return cdnConfigFetchPromise;
  if (typeof fetch === 'undefined') return '';

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId =
    typeof window !== 'undefined' && controller
      ? window.setTimeout(() => controller.abort(), 1500)
      : null;

  cdnConfigFetchPromise = fetch('/api/models/config', {
    credentials: 'same-origin',
    ...(controller ? { signal: controller.signal } : {}),
  })
    .then(async (res) => {
      if (!res.ok) return '';
      const data = (await res.json()) as { cdnBaseUrl?: string };
      if (typeof data.cdnBaseUrl === 'string' && data.cdnBaseUrl.trim()) {
        setModelCdnBaseUrl(data.cdnBaseUrl);
      }
      return configuredCdnBaseUrl;
    })
    .catch(() => '')
    .finally(() => {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
      cdnConfigFetchPromise = null;
    });

  return cdnConfigFetchPromise;
}

export function purgeLegacyModelCaches(): void {
  if (legacyCachesPurged || typeof caches === 'undefined') return;
  legacyCachesPurged = true;
  for (const name of LEGACY_CACHE_NAMES) {
    void caches.delete(name).catch(() => {});
  }
}

export function ensurePersistentStorage(): void {
  if (persistentStorageRequested) return;
  persistentStorageRequested = true;
  try {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (storage && typeof storage.persist === 'function') {
      void storage.persist().catch(() => {});
    }
  } catch {
    // ignore
  }
}

function recordThroughputSample(bytes: number, elapsedMs: number): void {
  if (bytes < 40_000 || elapsedMs < 12) return;
  const mbps = (bytes * 8) / (elapsedMs * 1000);
  if (!Number.isFinite(mbps) || mbps <= 0) return;
  measuredNetworkMbps =
    measuredNetworkMbps === null ? mbps : measuredNetworkMbps * 0.4 + mbps * 0.6;
}

function openAssetDb(): Promise<IDBDatabase> {
  if (openAssetDbPromise) return openAssetDbPromise;
  openAssetDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(ASSET_CACHE_DB_NAME, ASSET_CACHE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ASSET_CACHE_STORE)) {
        db.createObjectStore(ASSET_CACHE_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        openAssetDbPromise = null;
      };
      db.onclose = () => {
        openAssetDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      openAssetDbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB asset cache'));
    };
  });
  return openAssetDbPromise;
}

async function readModelFromIdb(
  key: string,
  validateGlb: boolean,
): Promise<CachedModelResult | null> {
  try {
    const db = await openAssetDb();
    const record = await new Promise<{ buffer?: ArrayBuffer; fromCdn?: boolean } | null>((resolve) => {
      const tx = db.transaction(ASSET_CACHE_STORE, 'readonly');
      const req = tx.objectStore(ASSET_CACHE_STORE).get(key);
      req.onsuccess = () => {
        const res = req.result as { buffer?: ArrayBuffer; fromCdn?: boolean } | undefined;
        resolve(res ?? null);
      };
      req.onerror = () => resolve(null);
    });
    if (!record || !(record.buffer instanceof ArrayBuffer)) return null;
    if (validateGlb && !isValidGlbBuffer(record.buffer)) {
      await deleteModelFromIdb(key);
      return null;
    }
    return {
      buffer: record.buffer,
      relativePath: key,
      fromCdn: Boolean(record.fromCdn),
    };
  } catch {
    return null;
  }
}

async function deleteModelFromIdb(key: string): Promise<void> {
  try {
    const db = await openAssetDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(ASSET_CACHE_STORE, 'readwrite');
      tx.objectStore(ASSET_CACHE_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

function saveModelToIdb(key: string, buffer: ArrayBuffer, fromCdn: boolean): Promise<void> {
  if (buffer.byteLength === 0) return Promise.resolve();
  ensurePersistentStorage();
  return openAssetDb()
    .then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(ASSET_CACHE_STORE, 'readwrite');
          tx.objectStore(ASSET_CACHE_STORE).put({
            key,
            buffer: buffer.slice(0),
            fromCdn,
            savedAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        }),
    )
    .catch(() => {});
}

function getCacheApiRequestKey(relativePath: string): string {
  return `/_td-cache/${encodeModelUrlSegments(relativePath)}`;
}

function saveModelToCacheStorage(relativePath: string, buffer: ArrayBuffer): Promise<void> {
  if (buffer.byteLength === 0 || typeof caches === 'undefined') return Promise.resolve();
  return caches
    .open(MODEL_CACHE_NAME)
    .then((cache) =>
      cache.put(
        getCacheApiRequestKey(relativePath),
        new Response(buffer.slice(0), {
          headers: {
            'Content-Type': 'model/gltf-binary',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        }),
      ),
    )
    .catch(() => {});
}

async function streamModelResponse(
  url: string,
  cacheMode: RequestCache,
  validateGlb: boolean,
  onProgress: (ratio: number) => void,
): Promise<ArrayBuffer> {
  const t0 = performance.now();
  const isCrossOrigin = /^https?:\/\//i.test(url);
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(url, {
      cache: cacheMode,
      mode: isCrossOrigin ? 'cors' : 'same-origin',
      credentials: isCrossOrigin ? 'omit' : 'same-origin',
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} fetching ${url}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      throw new Error(`Unexpected HTML response (${contentType}) fetching ${url}`);
    }

    const headerLen = Number(res.headers.get('content-length') || '0');
    const expectedBytes = headerLen > 0 ? headerLen : 1_350_000;
    let buffer: ArrayBuffer;

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.byteLength;
          onProgress(Math.min(0.92, (received / Math.max(expectedBytes, received)) * 0.92));
        }
      }

      const merged = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      buffer = merged.buffer;
    } else {
      buffer = await res.arrayBuffer();
    }

    if (buffer.byteLength === 0 || (validateGlb && !isValidGlbBuffer(buffer))) {
      throw new Error(`Invalid binary GLB header received from ${url}`);
    }

    const elapsedMs = performance.now() - t0;
    recordThroughputSample(buffer.byteLength, elapsedMs);
    recordGlbDownload(url, buffer.byteLength, elapsedMs);
    return buffer;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

/**
 * Unified persistent 3D model fetcher with global in-flight deduplication:
 * 1. Checks IndexedDB (`turbo-drifter-asset-cache-v8`)
 * 2. Checks CacheStorage (`turbo-drifter-models-v8`)
 * 3. Fetches from Supabase Storage CDN (primary) -> falls back to local `/models/<path>`
 * 4. Writes once to IndexedDB + CacheStorage so subsequent loads are 0-network
 */
export async function fetchModelBufferWithSource(
  pathOrUrl: string,
  options?: {
    explicitCdnUrl?: string | null;
    validateGlb?: boolean;
    onProgress?: (ratio: number) => void;
  },
): Promise<CachedModelResult> {
  ensurePersistentStorage();
  purgeLegacyModelCaches();

  const validateGlb = options?.validateGlb !== false;
  const relativePath = normalizeModelRelativePath(pathOrUrl);

  if (options?.onProgress) {
    let listeners = inFlightProgressListeners.get(relativePath);
    if (!listeners) {
      listeners = new Set();
      inFlightProgressListeners.set(relativePath, listeners);
    }
    listeners.add(options.onProgress);
  }

  const emitProgress = (ratio: number) => {
    const listeners = inFlightProgressListeners.get(relativePath);
    if (!listeners) return;
    for (const listener of listeners) {
      listener(ratio);
    }
  };

  const existing = inFlightFetches.get(relativePath);
  if (existing) {
    return existing;
  }

  const work = (async (): Promise<CachedModelResult> => {
    // Ensure CDN base URL is discovered once before issuing network requests
    await ensureModelCdnConfig();

    // 1. IndexedDB hit
    const idbHit = await readModelFromIdb(relativePath, validateGlb);
    if (idbHit) {
      recordGlbLoaded(relativePath);
      emitProgress(0.95);
      return idbHit;
    }

    // 2. CacheStorage hit
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(MODEL_CACHE_NAME);
        const cacheKey = getCacheApiRequestKey(relativePath);
        const cached = await cache.match(cacheKey);
        if (cached) {
          emitProgress(0.85);
          const buf = await cached.arrayBuffer();
          if (buf.byteLength > 0 && (!validateGlb || isValidGlbBuffer(buf))) {
            recordGlbLoaded(relativePath);
            emitProgress(0.95);
            const fromCdn = Boolean(configuredCdnBaseUrl);
            void saveModelToIdb(relativePath, buf, fromCdn);
            return { buffer: buf, relativePath, fromCdn };
          }
          await cache.delete(cacheKey);
        }
      } catch {
        // Cache API blocked; continue to network
      }
    }

    // 3. Network: Supabase Storage CDN primary -> local `/models/<path>` fallback
    const { urls } = getCandidateModelUrls(
      relativePath,
      configuredCdnBaseUrl,
      options?.explicitCdnUrl,
    );
    const cacheModes: RequestCache[] = ['default', 'reload'];

    let buffer: ArrayBuffer | null = null;
    let fromCdn = false;
    let lastError: unknown = null;

    for (const candidateUrl of urls) {
      const candidateIsCdn = /^https?:\/\//i.test(candidateUrl);
      for (let attempt = 0; attempt < cacheModes.length; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => window.setTimeout(r, 250 * attempt));
        }
        try {
          buffer = await streamModelResponse(
            candidateUrl,
            cacheModes[attempt],
            validateGlb,
            emitProgress,
          );
          fromCdn = candidateIsCdn;
          break;
        } catch (err) {
          lastError = err;
          const status = (err as { status?: number })?.status;
          // On 404/403/400/429 or CDN CORS/network failure, immediately try the next candidate URL instead of hammering
          if (candidateIsCdn || status === 404 || status === 403 || status === 400 || status === 429) {
            break;
          }
        }
      }
      if (buffer) break;
    }

    if (!buffer) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`Failed to fetch valid GLB for ${relativePath}`);
    }

    emitProgress(0.95);

    // 4. Persist permanently across both tiers before resolving
    await Promise.all([
      saveModelToIdb(relativePath, buffer, fromCdn),
      saveModelToCacheStorage(relativePath, buffer),
    ]);

    return { buffer, relativePath, fromCdn };
  })().finally(() => {
    inFlightFetches.delete(relativePath);
    inFlightProgressListeners.delete(relativePath);
  });

  inFlightFetches.set(relativePath, work);
  return work;
}

export async function fetchModelBufferCached(
  pathOrUrl: string,
  options?: {
    explicitCdnUrl?: string | null;
    validateGlb?: boolean;
    onProgress?: (ratio: number) => void;
  },
): Promise<ArrayBuffer> {
  const result = await fetchModelBufferWithSource(pathOrUrl, options);
  return result.buffer;
}

export function getResourceBasePathForEnvModels(fromCdn: boolean): string {
  if (fromCdn && configuredCdnBaseUrl) {
    return `${configuredCdnBaseUrl}/env/`;
  }
  return '/models/env/';
}
