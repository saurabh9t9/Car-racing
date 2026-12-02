import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdmin, getSupabaseSecretKeyKind } from './supabase';
import {
  generateUniqueMapCode,
  normalizeMapCode,
  searchTracksByQuery,
  STARTER_TRACKS,
} from '../src/shared/trackMath';
import type {
  BuilderEnvironmentConfig,
  BuilderTrackConfig,
  CurbStyle,
  LocalOBB,
  ObstacleSpec,
  PublishedPlacedProp,
  TrackDefinition,
  TrackTheme,
} from '../src/shared/types';
import type { SavedProject } from '../src/trackBuilder/types/track';

let dataDir = path.resolve(process.cwd(), 'data');
let tracksFile = path.join(dataDir, 'tracks.json');
let objectStorageDir = path.resolve(dataDir, 'object-storage', 'tracks');

export interface TrackHeavyAssetPayload {
  builderTrack?: BuilderTrackConfig;
  builderEnvironment?: BuilderEnvironmentConfig;
  placedProps?: PublishedPlacedProp[];
}

interface StoredTrackRecord extends TrackDefinition {
  assetKey?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DRAFT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_TRACK_HEAVY_BYTES = 2_500_000;
const LEGACY_TRACK_PURGE_CUTOFF_MS = Date.parse('2026-11-30T12:00:00.000Z');

export class TrackValidationError extends Error {
  public readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'TrackValidationError';
  }
}

let cachedRecords: StoredTrackRecord[] | null = null;
const heavyAssetCache = new Map<string, TrackHeavyAssetPayload>();
let supabaseTracksReady = false;
let lastSchemaProbeAt = 0;
let lastSupabaseError: string | null = null;
let databaseTrackCount: number | null = null;

function isMissingSchemaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const msg = String(e.message || '');
  return (
    e.code === 'PGRST205' ||
    e.code === '42P01' ||
    /could not find the table|schema cache|does not exist/i.test(msg)
  );
}

export function getTrackStoreStatus(): {
  storage: 'supabase' | 'local';
  supabaseTracksReady: boolean;
  supabaseKeyKind: ReturnType<typeof getSupabaseSecretKeyKind>;
  databaseTracks: number | null;
  lastError: string | null;
} {
  return {
    storage: supabaseTracksReady ? 'supabase' : 'local',
    supabaseTracksReady,
    supabaseKeyKind: getSupabaseSecretKeyKind(),
    databaseTracks: databaseTrackCount,
    lastError: lastSupabaseError,
  };
}

export function resetStoreCacheForTests(customPaths?: {
  dataDir?: string;
  tracksFile?: string;
  objectStorageDir?: string;
}): void {
  cachedRecords = null;
  heavyAssetCache.clear();
  supabaseTracksReady = false;
  lastSchemaProbeAt = 0;
  lastSupabaseError = null;
  databaseTrackCount = null;
  dataDir = customPaths?.dataDir
    ? path.resolve(customPaths.dataDir)
    : path.resolve(process.cwd(), 'data');
  tracksFile = customPaths?.tracksFile
    ? path.resolve(customPaths.tracksFile)
    : path.join(dataDir, 'tracks.json');
  objectStorageDir = customPaths?.objectStorageDir
    ? path.resolve(customPaths.objectStorageDir)
    : path.resolve(dataDir, 'object-storage', 'tracks');
}

function sanitizeAssetKey(raw: string): string {
  const safe = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe || safe.length > 96) {
    throw new Error('Invalid object storage key');
  }
  return safe;
}

function resolveObjectAssetPath(assetKey: string): string {
  const safeKey = sanitizeAssetKey(assetKey);
  const baseDir = path.resolve(objectStorageDir);
  const resolved = path.resolve(baseDir, `${safeKey}.json.gz`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Object storage path traversal blocked');
  }
  return resolved;
}

function writeObjectAssetToDisk(assetKey: string, payload: TrackHeavyAssetPayload): void {
  const hasContent = Boolean(
    payload.builderTrack || payload.builderEnvironment || (payload.placedProps && payload.placedProps.length > 0),
  );
  if (!hasContent) return;
  const targetPath = resolveObjectAssetPath(assetKey);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 6 });
  fs.writeFileSync(targetPath, compressed);
}

function readObjectAssetFromDisk(assetKey: string): TrackHeavyAssetPayload | null {
  try {
    const targetPath = resolveObjectAssetPath(assetKey);
    if (!fs.existsSync(targetPath)) return null;
    const gz = fs.readFileSync(targetPath);
    const jsonText = zlib.gunzipSync(gz).toString('utf8');
    return JSON.parse(jsonText) as TrackHeavyAssetPayload;
  } catch {
    return null;
  }
}

function deleteObjectAssetFromDisk(assetKey: string | undefined): void {
  if (!assetKey) return;
  try {
    const targetPath = resolveObjectAssetPath(assetKey);
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
  } catch {
    // ignore cleanup failure
  }
}

function hasHeavyContent(payload?: TrackHeavyAssetPayload | null): payload is TrackHeavyAssetPayload {
  return Boolean(
    payload &&
      (payload.builderTrack ||
        payload.builderEnvironment ||
        (payload.placedProps && payload.placedProps.length > 0)),
  );
}

function stripHeavyFields(record: StoredTrackRecord): StoredTrackRecord {
  const {
    builderTrack: _bt,
    builderEnvironment: _be,
    placedProps: _pp,
    ...metadata
  } = record;
  return metadata;
}

function hydrateTrackRecord(record: StoredTrackRecord, hydrateAssets = true): TrackDefinition {
  if (!hydrateAssets || record.isBuiltIn) {
    return { ...record };
  }
  if (record.assetKey) {
    const cached = heavyAssetCache.get(record.assetKey);
    const asset = cached || (!getSupabaseAdmin() ? readObjectAssetFromDisk(record.assetKey) : null);
    if (asset) {
      if (!cached) heavyAssetCache.set(record.assetKey, asset);
      return {
        ...record,
        ...(asset.builderTrack ? { builderTrack: asset.builderTrack } : {}),
        ...(asset.builderEnvironment ? { builderEnvironment: asset.builderEnvironment } : {}),
        ...(asset.placedProps ? { placedProps: asset.placedProps } : {}),
      };
    }
  }
  return { ...record };
}

function toPublicTrackView(
  track: TrackDefinition,
  actor?: { creatorId?: string | null; isAdmin?: boolean },
): TrackDefinition {
  const effectiveOwner = track.ownerId || track.creatorId;
  const isOwner = Boolean(
    !track.isBuiltIn &&
      track.status !== 'deleted' &&
      (actor?.isAdmin || (actor?.creatorId && effectiveOwner && actor.creatorId === effectiveOwner)),
  );
  const { creatorId: _hiddenCreatorId, ownerId: _hiddenOwnerId, ...publicTrack } = track;
  return {
    ...publicTrack,
    isOwner,
  };
}

function saveIndexToDisk(records: StoredTrackRecord[]): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const indexRecords = records.map((r) => (r.isBuiltIn ? r : stripHeavyFields(r)));
    fs.writeFileSync(tracksFile, JSON.stringify(indexRecords, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist tracks:', err);
  }
}

function loadLocalDiskRecords(): { records: StoredTrackRecord[]; heavyByKey: Map<string, TrackHeavyAssetPayload> } {
  const byId = new Map<string, StoredTrackRecord>();
  const heavyByKey = new Map<string, TrackHeavyAssetPayload>();
  const usedCodes = new Set<string>();
  let dirtyMigration = false;

  for (const t of STARTER_TRACKS) {
    const starter: StoredTrackRecord = {
      ...t,
      version: t.version ?? 1,
      status: 'published',
    };
    byId.set(starter.id, starter);
    if (starter.mapCode) usedCodes.add(starter.mapCode.toUpperCase());
  }

  try {
    if (fs.existsSync(tracksFile)) {
      const raw = fs.readFileSync(tracksFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const rawItem of parsed) {
          if (!rawItem || typeof rawItem !== 'object' || rawItem.isBuiltIn || !rawItem.id) continue;
          if (byId.has(rawItem.id)) continue;

          const item = { ...(rawItem as StoredTrackRecord) };
          if (!item.mapCode || usedCodes.has(item.mapCode.toUpperCase())) {
            item.mapCode = generateUniqueMapCode(usedCodes);
            dirtyMigration = true;
          }
          usedCodes.add(item.mapCode.toUpperCase());

          if (typeof item.version !== 'number' || item.version < 1) {
            item.version = 1;
            dirtyMigration = true;
          }
          if (item.status !== 'published' && item.status !== 'deleted') {
            item.status = 'published';
            dirtyMigration = true;
          }
          if (typeof item.updatedAt !== 'number') {
            item.updatedAt = item.createdAt || Date.now();
            dirtyMigration = true;
          }
          if (typeof item.propCount !== 'number') {
            item.propCount = Array.isArray(item.placedProps) ? item.placedProps.length : 0;
            dirtyMigration = true;
          }

          const key = item.assetKey || sanitizeAssetKey(item.id);
          const hasInlineHeavy = Boolean(
            item.builderTrack || item.builderEnvironment || (item.placedProps && item.placedProps.length > 0),
          );
          if (hasInlineHeavy) {
            item.assetKey = key;
            const heavyPayload: TrackHeavyAssetPayload = {
              builderTrack: item.builderTrack,
              builderEnvironment: item.builderEnvironment,
              placedProps: item.placedProps,
            };
            heavyByKey.set(key, heavyPayload);
            if (!getSupabaseAdmin()) {
              writeObjectAssetToDisk(key, heavyPayload);
            }
            dirtyMigration = true;
          } else if (item.assetKey) {
            const diskHeavy = readObjectAssetFromDisk(item.assetKey);
            if (diskHeavy) heavyByKey.set(item.assetKey, diskHeavy);
          }

          byId.set(item.id, stripHeavyFields(item));
        }
      }
    }
  } catch (err) {
    console.warn('Track store load fallback:', err);
  }

  const records = Array.from(byId.values());
  if (!getSupabaseAdmin() && dirtyMigration) {
    saveIndexToDisk(records);
  }
  return { records, heavyByKey };
}

function ensureStore(): StoredTrackRecord[] {
  if (cachedRecords) return cachedRecords;
  const loaded = loadLocalDiskRecords();
  for (const [k, v] of loaded.heavyByKey.entries()) {
    heavyAssetCache.set(k, v);
  }
  cachedRecords = loaded.records;
  if (!getSupabaseAdmin() && !fs.existsSync(tracksFile)) {
    saveIndexToDisk(cachedRecords);
  }
  return cachedRecords;
}

function getStorageObjectPath(record: Pick<StoredTrackRecord, 'ownerId' | 'creatorId' | 'assetKey'>): string | null {
  if (!record.assetKey) return null;
  const effectiveOwner = record.ownerId || record.creatorId;
  const folder = effectiveOwner && UUID_RE.test(effectiveOwner) ? effectiveOwner : 'shared';
  return `${folder}/${record.assetKey}.json.gz`;
}

function mapSupabaseRowToRecord(row: Record<string, unknown>): StoredTrackRecord {
  return {
    id: String(row.id),
    mapCode: typeof row.map_code === 'string' ? row.map_code : undefined,
    version: typeof row.version === 'number' ? row.version : 1,
    status: row.status === 'deleted' ? 'deleted' : 'published',
    ownerId: typeof row.owner_id === 'string' ? row.owner_id : undefined,
    creatorId: typeof row.owner_id === 'string' ? row.owner_id : undefined,
    author: typeof row.author_name === 'string' ? row.author_name : 'Driver',
    name: typeof row.name === 'string' ? row.name : 'Custom Circuit',
    theme: (typeof row.theme === 'string' ? row.theme : 'alpine') as TrackTheme,
    roadWidth: typeof row.road_width === 'number' ? row.road_width : 18,
    controlPoints: Array.isArray(row.control_points)
      ? (row.control_points as Array<{ x: number; z: number }>)
      : [],
    boostPads: Array.isArray(row.boost_pads) ? (row.boost_pads as number[]) : [0.15, 0.55],
    obstacles: Array.isArray(row.obstacles) ? (row.obstacles as ObstacleSpec[]) : [],
    elevationScale: typeof row.elevation_scale === 'number' ? row.elevation_scale : undefined,
    curbStyle: sanitizeCurbStyle(row.curb_style),
    propCount: typeof row.prop_count === 'number' ? row.prop_count : 0,
    assetKey: typeof row.asset_key === 'string' ? row.asset_key : undefined,
    isBuiltIn: Boolean(row.is_built_in),
    createdAt: row.created_at ? new Date(String(row.created_at)).getTime() : Date.now(),
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).getTime() : Date.now(),
  };
}

async function persistTrackToSupabase(
  admin: SupabaseClient,
  record: StoredTrackRecord,
  heavy?: TrackHeavyAssetPayload,
): Promise<void> {
  if (record.isBuiltIn) return;
  const effectiveOwner = record.ownerId || record.creatorId;
  const validOwnerUuid = effectiveOwner && UUID_RE.test(effectiveOwner) ? effectiveOwner : null;

  const { error: upsertErr } = await admin.from('tracks').upsert(
    {
      id: record.id,
      map_code: record.mapCode || record.id,
      version: record.version ?? 1,
      status: record.status ?? 'published',
      owner_id: validOwnerUuid,
      author_name: record.author,
      name: record.name,
      theme: record.theme,
      road_width: record.roadWidth,
      control_points: record.controlPoints,
      boost_pads: record.boostPads,
      obstacles: record.obstacles ?? [],
      elevation_scale: record.elevationScale ?? null,
      curb_style: record.curbStyle ?? null,
      prop_count: record.propCount ?? 0,
      asset_key: record.assetKey ?? null,
      is_built_in: false,
      created_at: new Date(record.createdAt).toISOString(),
      updated_at: new Date(record.updatedAt ?? record.createdAt).toISOString(),
    },
    { onConflict: 'id' },
  );

  if (upsertErr) {
    throw new Error(upsertErr.message || 'Failed to persist track to Supabase.');
  }

  const objPath = getStorageObjectPath(record);
  if (!objPath) return;

  if (record.status === 'deleted') {
    await admin.storage.from('track-assets').remove([objPath]);
  } else if (hasHeavyContent(heavy)) {
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(heavy), 'utf8'), { level: 6 });
    const { error: uploadErr } = await admin.storage
      .from('track-assets')
      .upload(objPath, compressed, {
        contentType: 'application/gzip',
        upsert: true,
      });
    if (uploadErr) {
      throw new Error(uploadErr.message || 'Failed to upload track assets to Supabase Storage.');
    }
  }
}

async function downloadHeavyAssetFromSupabase(
  admin: SupabaseClient,
  record: StoredTrackRecord,
): Promise<TrackHeavyAssetPayload | null> {
  const objPath = getStorageObjectPath(record);
  if (!objPath) return null;
  try {
    const { data, error } = await admin.storage.from('track-assets').download(objPath);
    if (error || !data) return null;
    const buf = Buffer.from(await data.arrayBuffer());
    const text = zlib.gunzipSync(buf).toString('utf8');
    return JSON.parse(text) as TrackHeavyAssetPayload;
  } catch {
    return null;
  }
}

async function ensureTrackAssetsBucket(admin: SupabaseClient): Promise<void> {
  try {
    const storageApi = admin.storage as unknown as {
      getBucket?: (id: string) => Promise<{ error?: { message?: string } | null }>;
      createBucket?: (
        id: string,
        opts?: { public?: boolean; fileSizeLimit?: number; allowedMimeTypes?: string[] },
      ) => Promise<{ error?: { message?: string } | null }>;
    };
    if (typeof storageApi.getBucket !== 'function' || typeof storageApi.createBucket !== 'function') {
      return;
    }
    const existing = await storageApi.getBucket('track-assets');
    if (existing?.error) {
      await storageApi.createBucket('track-assets', {
        public: false,
        fileSizeLimit: 5242880,
        allowedMimeTypes: ['application/json', 'application/gzip', 'application/octet-stream'],
      });
    }
  } catch {
    // Non-fatal: bucket may already exist or require manual SQL creation
  }
}

/**
 * Initializes the track store from Supabase PostgreSQL & Storage when configured,
 * automatically migrating any legacy local community tracks into Supabase so Supabase
 * becomes the authoritative source of truth.
 */
export async function initializeTrackStore(): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    supabaseTracksReady = false;
    ensureStore();
    return;
  }

  lastSchemaProbeAt = Date.now();
  const byId = new Map<string, StoredTrackRecord>();
  for (const starter of STARTER_TRACKS) {
    byId.set(starter.id, {
      ...starter,
      version: starter.version ?? 1,
      status: 'published',
    });
  }

  try {
    const { data: rows, error } = await admin.from('tracks').select('*');
    if (error) {
      lastSupabaseError = `${error.code || 'DB_ERROR'}: ${error.message}`;
      if (isMissingSchemaError(error)) {
        supabaseTracksReady = false;
        ensureStore();
        return;
      }
      throw new Error(error.message);
    }

    supabaseTracksReady = true;
    lastSupabaseError = null;
    await ensureTrackAssetsBucket(admin);

    const dbRows = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
    const storagePathsToPurge: string[] = [];
    const recordsToHydrate: StoredTrackRecord[] = [];
    let remainingDbTracks = 0;
    for (const row of dbRows) {
      const rec = mapSupabaseRowToRecord(row);
      if (rec.isBuiltIn || rec.createdAt < LEGACY_TRACK_PURGE_CUTOFF_MS) {
        try {
          await admin.from('tracks').delete().eq('id', rec.id);
        } catch {
          // Ignore delete errors on mock clients or read-only schemas
        }
        const objPath = getStorageObjectPath(rec);
        if (objPath) storagePathsToPurge.push(objPath);
        continue;
      }
      remainingDbTracks++;
      if (byId.has(rec.id)) continue;
      byId.set(rec.id, stripHeavyFields(rec));
      if (rec.status !== 'deleted' && rec.assetKey) {
        recordsToHydrate.push(rec);
      }
    }
    const HYDRATE_BATCH_SIZE = 6;
    for (let i = 0; i < recordsToHydrate.length; i += HYDRATE_BATCH_SIZE) {
      const batch = recordsToHydrate.slice(i, i + HYDRATE_BATCH_SIZE);
      await Promise.all(
        batch.map(async (rec) => {
          const asset = await downloadHeavyAssetFromSupabase(admin, rec);
          if (asset && rec.assetKey) {
            heavyAssetCache.set(rec.assetKey, asset);
          }
        }),
      );
    }
    if (storagePathsToPurge.length > 0) {
      try {
        await admin.storage.from('track-assets').remove(storagePathsToPurge);
      } catch {
        // Non-fatal if bucket has no matching objects
      }
    }
    databaseTrackCount = remainingDbTracks;

    // One-time automatic migration of any existing legacy local community tracks into Supabase
    const local = loadLocalDiskRecords();
    for (const localRec of local.records) {
      if (localRec.isBuiltIn || localRec.status === 'deleted') continue;
      if (byId.has(localRec.id)) continue;
      const assetKey = localRec.assetKey || sanitizeAssetKey(localRec.id);
      const migrated: StoredTrackRecord = {
        ...localRec,
        assetKey,
      };
      const localHeavy = local.heavyByKey.get(assetKey) || readObjectAssetFromDisk(assetKey) || undefined;
      try {
        await persistTrackToSupabase(admin, migrated, localHeavy);
        byId.set(migrated.id, stripHeavyFields(migrated));
        if (localHeavy) heavyAssetCache.set(assetKey, localHeavy);
        if (databaseTrackCount !== null) databaseTrackCount += 1;
      } catch (migErr) {
        lastSupabaseError = `MIGRATION_ERROR(${migrated.id}): ${
          migErr instanceof Error ? migErr.message : String(migErr)
        }`;
      }
    }

    cachedRecords = Array.from(byId.values());
  } catch (err) {
    supabaseTracksReady = false;
    databaseTrackCount = null;
    lastSupabaseError = err instanceof Error ? err.message : String(err);
    if (!isMissingSchemaError(err)) {
      console.info(
        'Using local track cache (Supabase unavailable):',
        err instanceof Error ? err.message : String(err),
      );
    }
    ensureStore();
  }
}

export async function probeSupabaseTrackStoreIfNeeded(maxAgeMs = 15_000): Promise<void> {
  if (supabaseTracksReady) return;
  if (!getSupabaseAdmin()) return;
  if (Date.now() - lastSchemaProbeAt > maxAgeMs) {
    await initializeTrackStore();
  }
}

async function resolveReadySupabaseAdmin(): Promise<SupabaseClient | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;
  if (supabaseTracksReady) return admin;
  await probeSupabaseTrackStoreIfNeeded(15_000);
  return supabaseTracksReady ? admin : null;
}

export function listTracks(options?: {
  query?: string;
  scope?: 'all' | 'mine';
  creatorId?: string | null;
  isAdmin?: boolean;
  hydrateAssets?: boolean;
}): TrackDefinition[] {
  const records = ensureStore();
  const hydrateAssets = options?.hydrateAssets !== false;
  const scope = options?.scope ?? 'all';

  let active = records.filter((t) => t.status !== 'deleted');
  if (scope === 'mine') {
    active = active.filter((t) => {
      if (t.isBuiltIn) return false;
      if (options?.isAdmin) return true;
      const effectiveOwner = t.ownerId || t.creatorId;
      return Boolean(options?.creatorId && effectiveOwner === options.creatorId);
    });
  }

  let hydrated = active.map((record) =>
    toPublicTrackView(hydrateTrackRecord(record, hydrateAssets), {
      creatorId: options?.creatorId,
      isAdmin: options?.isAdmin,
    }),
  );

  if (options?.query && options.query.trim()) {
    hydrated = searchTracksByQuery(hydrated, options.query);
  }

  return hydrated.sort((a, b) => {
    if (a.isBuiltIn && !b.isBuiltIn) return -1;
    if (!a.isBuiltIn && b.isBuiltIn) return 1;
    return (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt);
  });
}

export function getTrackById(
  id: string,
  options?: { creatorId?: string | null; isAdmin?: boolean; hydrateAssets?: boolean },
): TrackDefinition | undefined {
  const record = ensureStore().find((t) => t.id === id && t.status !== 'deleted');
  if (!record) return undefined;
  const hydrated = hydrateTrackRecord(record, options?.hydrateAssets !== false);
  return toPublicTrackView(hydrated, options);
}

export function getTrackByMapCode(
  rawCode: string,
  options?: { creatorId?: string | null; isAdmin?: boolean; hydrateAssets?: boolean },
): TrackDefinition | undefined {
  const normalized = normalizeMapCode(rawCode);
  if (!normalized) return undefined;
  const record = ensureStore().find(
    (t) => t.status !== 'deleted' && (t.mapCode ?? '').toUpperCase() === normalized,
  );
  if (!record) return undefined;
  const hydrated = hydrateTrackRecord(record, options?.hydrateAssets !== false);
  return toPublicTrackView(hydrated, options);
}

function sanitizeCurbStyle(value: unknown): CurbStyle | undefined {
  if (value === 'red-white' || value === 'blue-white' || value === 'yellow-black' || value === 'none') {
    return value;
  }
  return undefined;
}

function sanitizeTuple3(arr: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(arr) || arr.length < 3) return fallback;
  const a = Number(arr[0]);
  const b = Number(arr[1]);
  const c = Number(arr[2]);
  return [
    Number.isFinite(a) ? a : fallback[0],
    Number.isFinite(b) ? b : fallback[1],
    Number.isFinite(c) ? c : fallback[2],
  ];
}

function sanitizePlacedProps(raw: unknown): PublishedPlacedProp[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: PublishedPlacedProp[] = [];
  for (let i = 0; i < Math.min(raw.length, 320); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (typeof p.assetId !== 'string' || !p.assetId) continue;
    const colliders: LocalOBB[] | undefined = Array.isArray(p.colliders)
      ? p.colliders
          .slice(0, 16)
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => ({
            offsetX: Number(c.offsetX) || 0,
            offsetZ: Number(c.offsetZ) || 0,
            halfW: Math.max(0.15, Math.min(200, Number(c.halfW) || 1)),
            halfD: Math.max(0.15, Math.min(200, Number(c.halfD) || 1)),
            minY: Number(c.minY) || 0,
            maxY: Number(c.maxY) || 2,
          }))
      : undefined;
    out.push({
      instanceId:
        typeof p.instanceId === 'string' && p.instanceId
          ? p.instanceId.slice(0, 64)
          : `prop-${i}`,
      assetId: p.assetId.slice(0, 80),
      name: typeof p.name === 'string' ? p.name.slice(0, 40) : 'Prop',
      position: sanitizeTuple3(p.position, [0, 0, 0]),
      rotation: sanitizeTuple3(p.rotation, [0, 0, 0]),
      scale: sanitizeTuple3(p.scale, [1, 1, 1]),
      allowOverlap: Boolean(p.allowOverlap),
      allowSink: Boolean(p.allowSink),
      solidPhysics: p.solidPhysics !== false,
      colliders,
    });
  }
  return out.length > 0 ? out : undefined;
}

export interface CommunityTrackInput {
  name: string;
  author: string;
  theme: TrackTheme;
  roadWidth: number;
  controlPoints: Array<{ x: number; z: number }>;
  boostPads: number[];
  obstacles?: ObstacleSpec[];
  elevationScale?: number;
  curbStyle?: CurbStyle;
  builderTrack?: BuilderTrackConfig;
  builderEnvironment?: BuilderEnvironmentConfig;
  placedProps?: PublishedPlacedProp[];
}

const ALLOWED_LIGHTING_PRESETS = new Set(['day', 'sunset', 'night', 'overcast', 'studio']);
const ALLOWED_BIOMES = new Set([
  'alpine',
  'sunset',
  'midnight',
  'coastal',
  'sakura',
  'gp-turf',
  'desert-canyon',
  'night-tarmac',
  'studio-concrete',
]);

function sanitizeBuilderTrack(raw: unknown): BuilderTrackConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const b = raw as Record<string, unknown>;
  if (!Array.isArray(b.points) || b.points.length < 4 || b.points.length > 160) {
    throw new TrackValidationError('builderTrack.points must contain between 4 and 160 points.');
  }
  const points = b.points.map((pt) => {
    if (!pt || typeof pt !== 'object') {
      throw new TrackValidationError('Invalid builderTrack point.');
    }
    const p = pt as Record<string, unknown>;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 2500 || Math.abs(y) > 2500) {
      throw new TrackValidationError('builderTrack point coordinates must be finite and within bounds.');
    }
    return { x, y };
  });
  const boostPads = Array.isArray(b.boostPads)
    ? b.boostPads
        .filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0 && t < 1)
        .slice(0, 8)
    : undefined;
  const width = Number.isFinite(Number(b.width)) ? Math.max(10, Math.min(24, Number(b.width))) : 18;
  const elevationScale = Number.isFinite(Number(b.elevationScale))
    ? Math.max(0, Math.min(12, Number(b.elevationScale)))
    : 0;
  const worldScale = Number.isFinite(Number(b.worldScale))
    ? Math.max(20, Math.min(500, Number(b.worldScale)))
    : 110;
  return {
    points,
    width,
    curbStyle: sanitizeCurbStyle(b.curbStyle) ?? 'red-white',
    elevationScale,
    worldScale,
    closed: b.closed !== false,
    ...(boostPads ? { boostPads } : {}),
  };
}

function sanitizeBuilderEnvironment(raw: unknown): BuilderEnvironmentConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const e = raw as Record<string, unknown>;
  const clampNum = (v: unknown, min: number, max: number, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
  };
  const lightingPreset =
    typeof e.lightingPreset === 'string' && ALLOWED_LIGHTING_PRESETS.has(e.lightingPreset)
      ? (e.lightingPreset as BuilderEnvironmentConfig['lightingPreset'])
      : 'day';
  const biome =
    typeof e.biome === 'string' && ALLOWED_BIOMES.has(e.biome)
      ? (e.biome as BuilderEnvironmentConfig['biome'])
      : 'alpine';
  return {
    lightingPreset,
    biome,
    sunAzimuth: clampNum(e.sunAzimuth, -360, 360, 45),
    sunElevation: clampNum(e.sunElevation, -90, 90, 45),
    exposure: clampNum(e.exposure, 0.2, 3, 1.05),
    fogDensity: clampNum(e.fogDensity, 0, 1, 0.002),
    ambientBoost: clampNum(e.ambientBoost, 0, 3, 1),
    floodlightsOn: Boolean(e.floodlightsOn),
    ...(e.showMountains !== undefined ? { showMountains: Boolean(e.showMountains) } : {}),
    ...(typeof e.mountainAssetId === 'string'
      ? { mountainAssetId: e.mountainAssetId.slice(0, 80) }
      : e.mountainAssetId === null
        ? { mountainAssetId: null }
        : {}),
    ...(e.mountainScale !== undefined ? { mountainScale: clampNum(e.mountainScale, 0.1, 20, 1) } : {}),
    ...(e.mountainDistance !== undefined
      ? { mountainDistance: clampNum(e.mountainDistance, 50, 2500, 350) }
      : {}),
  };
}

function sanitizeTrackPayload(
  trackId: string,
  input: CommunityTrackInput,
): {
  meta: Omit<
    StoredTrackRecord,
    'id' | 'mapCode' | 'version' | 'status' | 'createdAt' | 'updatedAt' | 'creatorId' | 'assetKey' | 'isBuiltIn'
  >;
  heavy: TrackHeavyAssetPayload;
} {
  if (!Array.isArray(input.controlPoints) || input.controlPoints.length < 4 || input.controlPoints.length > 160) {
    throw new TrackValidationError('Track must have between 4 and 160 control points.');
  }
  const controlPoints = input.controlPoints.map((p) => {
    if (!p || typeof p !== 'object') {
      throw new TrackValidationError('Invalid control point entry.');
    }
    const x = Number(p.x);
    const z = Number(p.z);
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > 2500 || Math.abs(z) > 2500) {
      throw new TrackValidationError('Control point coordinates must be finite numbers within [-2500, 2500].');
    }
    return { x, z };
  });

  const cleanName = String(input.name ?? '').trim().slice(0, 36) || 'Untitled Circuit';
  const cleanAuthor = String(input.author ?? '').trim().slice(0, 24) || 'Community Driver';
  const roadWidth = Math.max(10, Math.min(24, Number(input.roadWidth) || 18));
  const maxLat = roadWidth * 0.42;

  const cleanObstacles: ObstacleSpec[] = Array.isArray(input.obstacles)
    ? input.obstacles
        .slice(0, 16)
        .filter((o) => o && typeof o.t === 'number' && Number.isFinite(o.t) && typeof o.lateral === 'number' && Number.isFinite(o.lateral))
        .map((o, idx) => ({
          id: typeof o.id === 'string' && o.id ? o.id.slice(0, 32) : `${trackId}-obs-${idx}`,
          t: Math.max(0.05, Math.min(0.95, Number(o.t))),
          lateral: Math.max(-maxLat, Math.min(maxLat, Number(o.lateral))),
          kind:
            o.kind === 'barricade' || o.kind === 'tire_stack' || o.kind === 'cone_cluster'
              ? o.kind
              : 'barricade',
        }))
    : [];

  const elevationScale =
    typeof input.elevationScale === 'number' && Number.isFinite(input.elevationScale)
      ? Math.max(0, Math.min(12, Number(input.elevationScale)))
      : undefined;
  const curbStyle = sanitizeCurbStyle(input.curbStyle);
  const placedProps = sanitizePlacedProps(input.placedProps);
  const builderTrack = sanitizeBuilderTrack(input.builderTrack);
  const builderEnvironment = sanitizeBuilderEnvironment(input.builderEnvironment);

  const heavy: TrackHeavyAssetPayload = {
    ...(builderTrack ? { builderTrack } : {}),
    ...(builderEnvironment ? { builderEnvironment } : {}),
    ...(placedProps ? { placedProps } : {}),
  };

  if (Buffer.byteLength(JSON.stringify(heavy), 'utf8') > MAX_TRACK_HEAVY_BYTES) {
    throw new TrackValidationError('Track payload exceeds 2.5 MB limit.');
  }

  return {
    meta: {
      name: cleanName,
      author: cleanAuthor,
      theme: input.theme,
      roadWidth,
      controlPoints,
      boostPads: Array.isArray(input.boostPads)
        ? input.boostPads
            .filter((t) => typeof t === 'number' && Number.isFinite(t) && t >= 0 && t < 1)
            .slice(0, 8)
        : [0.15, 0.55],
      obstacles: cleanObstacles,
      propCount: placedProps?.length ?? 0,
      ...(elevationScale !== undefined ? { elevationScale } : {}),
      ...(curbStyle ? { curbStyle } : {}),
    },
    heavy,
  };
}

export async function createCommunityTrack(
  input: CommunityTrackInput,
  actor?: { creatorId?: string; ownerId?: string },
): Promise<TrackDefinition> {
  const records = ensureStore();
  const id = `trk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const existingCodes = records.map((t) => t.mapCode || '').filter(Boolean);
  const mapCode = generateUniqueMapCode(existingCodes);
  const assetKey = sanitizeAssetKey(id);
  const now = Date.now();
  const { meta, heavy } = sanitizeTrackPayload(id, input);

  const ownerUuid = actor?.ownerId || actor?.creatorId;
  const storedRecord: StoredTrackRecord = {
    id,
    mapCode,
    version: 1,
    status: 'published',
    createdAt: now,
    updatedAt: now,
    creatorId: ownerUuid,
    ownerId: ownerUuid,
    assetKey,
    isBuiltIn: false,
    ...meta,
  };

  const admin = await resolveReadySupabaseAdmin();
  let persistedToSupabase = false;
  if (admin) {
    try {
      await persistTrackToSupabase(admin, storedRecord, heavy);
      persistedToSupabase = true;
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
      supabaseTracksReady = false;
    }
  }
  if (!persistedToSupabase) {
    writeObjectAssetToDisk(assetKey, heavy);
  }

  if (hasHeavyContent(heavy)) {
    heavyAssetCache.set(assetKey, heavy);
  }

  if (persistedToSupabase && databaseTrackCount !== null) {
    databaseTrackCount += 1;
  }

  records.push(stripHeavyFields(storedRecord));
  if (!persistedToSupabase) {
    saveIndexToDisk(records);
  }

  return toPublicTrackView(
    {
      ...storedRecord,
      ...heavy,
    },
    { creatorId: ownerUuid, isAdmin: false },
  );
}

export async function updateCommunityTrack(
  id: string,
  actor: { creatorId: string | null; isAdmin: boolean },
  input: CommunityTrackInput,
): Promise<{ ok: true; track: TrackDefinition } | { ok: false; status: number; error: string }> {
  const records = ensureStore();
  const idx = records.findIndex((t) => t.id === id);
  if (idx === -1) {
    return { ok: false, status: 404, error: 'Track not found.' };
  }
  const existing = records[idx];
  if (existing.status === 'deleted') {
    return { ok: false, status: 404, error: 'Track has been deleted.' };
  }
  if (existing.isBuiltIn) {
    return { ok: false, status: 403, error: 'Official built-in tracks cannot be modified.' };
  }
  const effectiveOwner = existing.ownerId || existing.creatorId;
  const isOwner = Boolean(
    actor.isAdmin || (actor.creatorId && effectiveOwner && effectiveOwner === actor.creatorId),
  );
  if (!isOwner) {
    return { ok: false, status: 403, error: 'Only the original creator or an administrator can modify this track.' };
  }

  const nextVersion = (existing.version ?? 1) + 1;
  const assetKey = existing.assetKey || sanitizeAssetKey(existing.id);
  const { meta, heavy } = sanitizeTrackPayload(existing.id, input);

  const updatedRecord: StoredTrackRecord = {
    ...existing,
    ...meta,
    id: existing.id,
    mapCode: existing.mapCode || generateUniqueMapCode(records.map((r) => r.mapCode || '')),
    version: nextVersion,
    status: 'published',
    createdAt: existing.createdAt,
    updatedAt: Date.now(),
    creatorId: existing.creatorId,
    ownerId: existing.ownerId || existing.creatorId,
    assetKey,
    isBuiltIn: false,
  };

  const admin = await resolveReadySupabaseAdmin();
  let persistedToSupabase = false;
  if (admin) {
    try {
      await persistTrackToSupabase(admin, updatedRecord, heavy);
      persistedToSupabase = true;
    } catch (err) {
      if (isMissingSchemaError(err)) {
        supabaseTracksReady = false;
      } else {
        return {
          ok: false,
          status: 500,
          error: err instanceof Error ? err.message : 'Failed to update track in database.',
        };
      }
    }
  }
  if (!persistedToSupabase) {
    writeObjectAssetToDisk(assetKey, heavy);
  }

  if (hasHeavyContent(heavy)) {
    heavyAssetCache.set(assetKey, heavy);
  } else {
    heavyAssetCache.delete(assetKey);
  }

  records[idx] = stripHeavyFields(updatedRecord);
  if (!persistedToSupabase) {
    saveIndexToDisk(records);
  }

  return {
    ok: true,
    track: toPublicTrackView(
      {
        ...updatedRecord,
        ...heavy,
      },
      actor,
    ),
  };
}

export async function deleteCommunityTrack(
  id: string,
  actor: { creatorId: string | null; isAdmin: boolean },
): Promise<{ ok: true; id: string; mapCode?: string } | { ok: false; status: number; error: string }> {
  const records = ensureStore();
  const idx = records.findIndex((t) => t.id === id);
  if (idx === -1) {
    return { ok: false, status: 404, error: 'Track not found.' };
  }
  const existing = records[idx];
  if (existing.status === 'deleted') {
    return { ok: false, status: 404, error: 'Track is already deleted.' };
  }
  if (existing.isBuiltIn) {
    return { ok: false, status: 403, error: 'Official built-in tracks cannot be deleted.' };
  }
  const effectiveOwner = existing.ownerId || existing.creatorId;
  const isOwner = Boolean(
    actor.isAdmin || (actor.creatorId && effectiveOwner && effectiveOwner === actor.creatorId),
  );
  if (!isOwner) {
    return { ok: false, status: 403, error: 'Only the original creator or an administrator can delete this track.' };
  }

  const deletedRecord: StoredTrackRecord = {
    ...stripHeavyFields(existing),
    status: 'deleted',
    updatedAt: Date.now(),
  };

  const admin = await resolveReadySupabaseAdmin();
  let deletedFromSupabase = false;
  if (admin) {
    try {
      await persistTrackToSupabase(admin, deletedRecord);
      deletedFromSupabase = true;
    } catch (err) {
      if (isMissingSchemaError(err)) {
        supabaseTracksReady = false;
      } else {
        return {
          ok: false,
          status: 500,
          error: err instanceof Error ? err.message : 'Failed to delete track from database.',
        };
      }
    }
  }
  if (!deletedFromSupabase) {
    deleteObjectAssetFromDisk(existing.assetKey);
  }

  if (existing.assetKey) {
    heavyAssetCache.delete(existing.assetKey);
  }

  records[idx] = deletedRecord;
  if (!deletedFromSupabase) {
    saveIndexToDisk(records);
  }

  return { ok: true, id: existing.id, mapCode: existing.mapCode };
}

// --- Cloud Studio Drafts (Supabase `public.studio_drafts`) ---

export async function listUserStudioDrafts(ownerId: string): Promise<SavedProject[]> {
  const admin = getSupabaseAdmin();
  if (!admin || !UUID_RE.test(ownerId)) return [];

  const { data, error } = await admin
    .from('studio_drafts')
    .select('*')
    .eq('owner_id', ownerId)
    .order('updated_at', { ascending: false })
    .limit(20);

  if (error || !Array.isArray(data)) return [];
  return (data as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id),
    name: typeof row.name === 'string' ? row.name : 'Untitled Circuit',
    createdAt: row.created_at ? new Date(String(row.created_at)).getTime() : Date.now(),
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).getTime() : Date.now(),
    track: row.track as SavedProject['track'],
    environment: row.environment as SavedProject['environment'],
    props: Array.isArray(row.props) ? (row.props as SavedProject['props']) : [],
    ...(typeof row.source_track_id === 'string' ? { sourceTrackId: row.source_track_id } : {}),
    ...(typeof row.map_code === 'string' ? { mapCode: row.map_code } : {}),
    ...(typeof row.version === 'number' ? { version: row.version } : {}),
  }));
}

export async function upsertUserStudioDraft(
  ownerId: string,
  draft: SavedProject,
): Promise<{ ok: true; draft: SavedProject } | { ok: false; status: number; error: string }> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    return { ok: false, status: 503, error: 'Supabase database is not configured.' };
  }
  if (!UUID_RE.test(ownerId)) {
    return { ok: false, status: 400, error: 'Invalid owner identifier.' };
  }

  const cleanId = String(draft.id || `draft-${Date.now().toString(36)}`).trim();
  if (!DRAFT_ID_RE.test(cleanId)) {
    return { ok: false, status: 400, error: 'Invalid studio draft ID format.' };
  }
  const cleanName = String(draft.name || 'Untitled Circuit').trim().slice(0, 48) || 'Untitled Circuit';

  let sanitizedTrack: BuilderTrackConfig | undefined;
  let sanitizedEnv: BuilderEnvironmentConfig | undefined;
  let sanitizedProps: PublishedPlacedProp[] = [];
  try {
    sanitizedTrack = sanitizeBuilderTrack(draft.track);
    sanitizedEnv = sanitizeBuilderEnvironment(draft.environment);
    sanitizedProps = sanitizePlacedProps(draft.props) ?? [];
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: err instanceof Error ? err.message : 'Invalid studio draft payload.',
    };
  }
  if (!sanitizedTrack || !sanitizedEnv) {
    return { ok: false, status: 400, error: 'Studio draft requires valid track and environment data.' };
  }
  const serializedSize = Buffer.byteLength(
    JSON.stringify({ track: sanitizedTrack, environment: sanitizedEnv, props: sanitizedProps }),
    'utf8',
  );
  if (serializedSize > MAX_TRACK_HEAVY_BYTES) {
    return { ok: false, status: 400, error: 'Studio draft exceeds 2.5 MB size limit.' };
  }

  // Enforce ownership before updating or inserting to eliminate cross-user IDOR overwrites
  const { data: existing, error: lookupError } = await admin
    .from('studio_drafts')
    .select('id, owner_id')
    .eq('id', cleanId)
    .maybeSingle();

  if (lookupError) {
    return { ok: false, status: 500, error: lookupError.message || 'Could not verify studio draft ownership.' };
  }
  if (existing && String((existing as { owner_id?: string }).owner_id) !== ownerId) {
    return { ok: false, status: 403, error: 'You do not have permission to overwrite this studio draft.' };
  }

  const nowIso = new Date().toISOString();
  const rowPayload = {
    name: cleanName,
    track: sanitizedTrack,
    environment: sanitizedEnv,
    props: sanitizedProps,
    source_track_id: typeof draft.sourceTrackId === 'string' ? draft.sourceTrackId.slice(0, 80) : null,
    map_code: typeof draft.mapCode === 'string' ? draft.mapCode.slice(0, 24) : null,
    version: typeof draft.version === 'number' && Number.isFinite(draft.version) ? draft.version : null,
    updated_at: nowIso,
  };

  const { error } = existing
    ? await admin.from('studio_drafts').update(rowPayload).eq('id', cleanId).eq('owner_id', ownerId)
    : await admin.from('studio_drafts').insert({
        id: cleanId,
        owner_id: ownerId,
        ...rowPayload,
        created_at: new Date(draft.createdAt || Date.now()).toISOString(),
      });

  if (error) {
    return { ok: false, status: 500, error: error.message || 'Could not save cloud draft.' };
  }
  return {
    ok: true,
    draft: {
      ...draft,
      id: cleanId,
      name: cleanName,
      track: sanitizedTrack,
      environment: sanitizedEnv,
      props: sanitizedProps as SavedProject['props'],
      updatedAt: new Date(nowIso).getTime(),
    },
  };
}

export async function deleteUserStudioDraft(
  ownerId: string,
  draftId: string,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    return { ok: false, status: 503, error: 'Supabase database is not configured.' };
  }
  const cleanId = String(draftId || '').trim();
  if (!UUID_RE.test(ownerId) || !DRAFT_ID_RE.test(cleanId)) {
    return { ok: false, status: 400, error: 'Invalid draft deletion parameters.' };
  }
  const { error } = await admin
    .from('studio_drafts')
    .delete()
    .eq('id', cleanId)
    .eq('owner_id', ownerId);

  if (error) {
    return { ok: false, status: 500, error: error.message || 'Could not delete cloud draft.' };
  }
  return { ok: true };
}

/**
 * Permanently deletes all tracks, track storage objects, and studio drafts owned by `userId`.
 * Used when a user deletes their account from Profile settings.
 */
export async function deleteAllUserData(
  userId: string,
): Promise<{ deletedTrackCount: number }> {
  const records = ensureStore();
  const ownedTracks = records.filter(
    (t) => !t.isBuiltIn && ((t.ownerId && t.ownerId === userId) || t.creatorId === userId),
  );

  const assetKeysToRemove = new Set<string>();
  for (const t of ownedTracks) {
    assetKeysToRemove.add(t.assetKey || sanitizeAssetKey(t.id));
  }

  // Delete remote Supabase DB & Storage records BEFORE mutating in-memory/local cache
  // so partial failures surface cleanly without leaving orphaned database/storage artifacts.
  const admin = getSupabaseAdmin();
  if (admin && UUID_RE.test(userId)) {
    const { error: tracksErr } = await admin.from('tracks').delete().eq('owner_id', userId);
    if (tracksErr && !isMissingSchemaError(tracksErr)) {
      throw new Error(tracksErr.message || 'Failed to delete user tracks from database.');
    }

    const bucket = admin.storage.from('track-assets');
    const objectPaths = new Set<string>(
      Array.from(assetKeysToRemove).map((key) => `${userId}/${key}.json.gz`),
    );
    if (typeof (bucket as { list?: unknown }).list === 'function') {
      const listed = await (
        bucket as {
          list: (
            path?: string,
            opts?: { limit?: number },
          ) => Promise<{ data?: Array<{ name: string }> | null; error?: { message?: string } | null }>;
        }
      ).list(userId, { limit: 1000 });
      if (listed.error && !/not found/i.test(listed.error.message || '')) {
        throw new Error(listed.error.message || 'Failed to list user storage assets.');
      }
      for (const item of listed.data ?? []) {
        if (item?.name) objectPaths.add(`${userId}/${item.name}`);
      }
    }
    if (objectPaths.size > 0) {
      const { error: removeErr } = await bucket.remove(Array.from(objectPaths));
      if (removeErr && !/not found/i.test(removeErr.message || '')) {
        throw new Error(removeErr.message || 'Failed to remove user storage assets.');
      }
    }

    const { error: draftsErr } = await admin.from('studio_drafts').delete().eq('owner_id', userId);
    if (draftsErr && !isMissingSchemaError(draftsErr)) {
      throw new Error(draftsErr.message || 'Failed to delete user studio drafts from database.');
    }
  }

  for (const key of assetKeysToRemove) {
    heavyAssetCache.delete(key);
    deleteObjectAssetFromDisk(key);
  }

  if (ownedTracks.length > 0) {
    const ownedIds = new Set(ownedTracks.map((t) => t.id));
    cachedRecords = records.filter((t) => !ownedIds.has(t.id));
    if (!supabaseTracksReady) {
      saveIndexToDisk(cachedRecords);
    }
  }

  return { deletedTrackCount: ownedTracks.length };
}

