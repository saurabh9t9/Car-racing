import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdmin, getSupabaseUrl } from './supabase';
import {
  GAME_MODELS_BUCKET,
  getSupabaseStoragePublicBaseUrl,
} from '../src/shared/modelUrls';

const MODELS_ROOT = path.resolve(process.cwd(), 'public', 'models');
const MANIFEST_OBJECT_KEY = '_manifest.json';

const ALLOWED_EXTENSIONS = new Map<string, string>([
  ['.glb', 'model/gltf-binary'],
  ['.gltf', 'model/gltf+json'],
  ['.bin', 'application/octet-stream'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ktx2', 'application/octet-stream'],
]);

export interface LocalModelAssetFile {
  relativePath: string;
  fullPath: string;
  size: number;
  sha256: string;
  contentType: string;
}

export interface RemoteManifestEntry {
  size: number;
  sha256: string;
  updatedAt?: string;
}

export type RemoteModelsManifest = Record<string, RemoteManifestEntry>;

async function collectModelFiles(dir: string): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectModelFiles(fullPath)));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_EXTENSIONS.has(ext)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

export async function scanLocalModelAssets(modelsRoot = MODELS_ROOT): Promise<LocalModelAssetFile[]> {
  const fullPaths = await collectModelFiles(modelsRoot);
  const assets: LocalModelAssetFile[] = [];

  for (const fullPath of fullPaths.sort()) {
    const rel = path.relative(modelsRoot, fullPath).split(path.sep).join('/');
    if (!rel || rel === MANIFEST_OBJECT_KEY) continue;
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = ALLOWED_EXTENSIONS.get(ext) ?? 'application/octet-stream';
    const buf = await fsp.readFile(fullPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    assets.push({
      relativePath: rel,
      fullPath,
      size: buf.length,
      sha256,
      contentType,
    });
  }

  return assets;
}

/**
 * Pure manifest diffing helper: returns only assets that are missing or whose
 * size/SHA-256 differs from the stored Supabase manifest. Avoids redundant writes/egress.
 */
export function diffModelSyncManifest(
  localAssets: Pick<LocalModelAssetFile, 'relativePath' | 'size' | 'sha256'>[],
  remoteManifest: RemoteModelsManifest,
  force = false,
): Array<Pick<LocalModelAssetFile, 'relativePath' | 'size' | 'sha256'>> {
  if (force) return [...localAssets];
  return localAssets.filter((asset) => {
    const prev = remoteManifest[asset.relativePath];
    if (!prev) return true;
    return prev.size !== asset.size || prev.sha256 !== asset.sha256;
  });
}

async function ensureGameModelsBucket(admin: SupabaseClient): Promise<void> {
  const { data: bucket } = await admin.storage.getBucket(GAME_MODELS_BUCKET);
  if (bucket) return;

  const { error } = await admin.storage.createBucket(GAME_MODELS_BUCKET, {
    public: true,
    fileSizeLimit: 15_728_640,
    allowedMimeTypes: [
      'model/gltf-binary',
      'model/gltf+json',
      'image/png',
      'image/jpeg',
      'image/webp',
      'application/json',
      'application/octet-stream',
    ],
  });
  if (error && !/already exists/i.test(error.message || '')) {
    throw new Error(`Could not create "${GAME_MODELS_BUCKET}" bucket: ${error.message}`);
  }
}

async function readRemoteManifest(admin: SupabaseClient): Promise<RemoteModelsManifest> {
  try {
    const { data, error } = await admin.storage
      .from(GAME_MODELS_BUCKET)
      .download(MANIFEST_OBJECT_KEY);
    if (error || !data) return {};
    const text = await data.text();
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as RemoteModelsManifest) : {};
  } catch {
    return {};
  }
}

export interface SyncModelsResult {
  skipped: boolean;
  reason?: string;
  totalLocal: number;
  uploadedCount: number;
  unchangedCount: number;
  cdnBaseUrl: string;
  errors: Array<{ path: string; error: string }>;
}

let inFlightSync: Promise<SyncModelsResult> | null = null;

export async function syncModelsToSupabaseStorage(options?: {
  force?: boolean;
  dryRun?: boolean;
  clientOverride?: SupabaseClient | null;
}): Promise<SyncModelsResult> {
  if (inFlightSync && !options?.force && !options?.clientOverride) {
    return inFlightSync;
  }

  const run = async (): Promise<SyncModelsResult> => {
    const admin = options?.clientOverride !== undefined ? options.clientOverride : getSupabaseAdmin();
    const cdnBaseUrl = getSupabaseStoragePublicBaseUrl(getSupabaseUrl(), GAME_MODELS_BUCKET);

    if (!admin) {
      return {
        skipped: true,
        reason: 'Supabase secret/service-role credentials are not configured.',
        totalLocal: 0,
        uploadedCount: 0,
        unchangedCount: 0,
        cdnBaseUrl,
        errors: [],
      };
    }

    const localAssets = await scanLocalModelAssets();
    if (localAssets.length === 0) {
      return {
        skipped: false,
        totalLocal: 0,
        uploadedCount: 0,
        unchangedCount: 0,
        cdnBaseUrl,
        errors: [],
      };
    }

    if (!options?.dryRun) {
      await ensureGameModelsBucket(admin);
    }

    const remoteManifest = await readRemoteManifest(admin);
    const toUpload = diffModelSyncManifest(localAssets, remoteManifest, Boolean(options?.force));
    const unchangedCount = localAssets.length - toUpload.length;

    if (options?.dryRun || toUpload.length === 0) {
      return {
        skipped: false,
        totalLocal: localAssets.length,
        uploadedCount: 0,
        unchangedCount,
        cdnBaseUrl,
        errors: [],
      };
    }

    const fullByRel = new Map(localAssets.map((a) => [a.relativePath, a]));
    const nextManifest: RemoteModelsManifest = { ...remoteManifest };
    const errors: Array<{ path: string; error: string }> = [];
    let uploadedCount = 0;

    // Upload in small bounded batches (4 concurrent) to stay friendly to free-tier limits
    const CONCURRENCY = 4;
    for (let i = 0; i < toUpload.length; i += CONCURRENCY) {
      const batch = toUpload.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (item) => {
          const asset = fullByRel.get(item.relativePath);
          if (!asset) return;
          try {
            const buf = await fsp.readFile(asset.fullPath);
            const { error } = await admin.storage
              .from(GAME_MODELS_BUCKET)
              .upload(asset.relativePath, buf, {
                contentType: asset.contentType,
                cacheControl: '31536000',
                upsert: true,
              });
            if (error) {
              errors.push({ path: asset.relativePath, error: error.message });
              return;
            }
            uploadedCount += 1;
            nextManifest[asset.relativePath] = {
              size: asset.size,
              sha256: asset.sha256,
              updatedAt: new Date().toISOString(),
            };
          } catch (err) {
            errors.push({
              path: asset.relativePath,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }),
      );
    }

    if (uploadedCount > 0) {
      await admin.storage
        .from(GAME_MODELS_BUCKET)
        .upload(MANIFEST_OBJECT_KEY, Buffer.from(JSON.stringify(nextManifest, null, 2)), {
          contentType: 'application/json',
          cacheControl: '60',
          upsert: true,
        })
        .catch(() => {});
    }

    return {
      skipped: false,
      totalLocal: localAssets.length,
      uploadedCount,
      unchangedCount,
      cdnBaseUrl,
      errors,
    };
  };

  if (options?.clientOverride !== undefined || options?.dryRun) {
    return run();
  }

  inFlightSync = run().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}
